import { PLAYGROUND_BASE_URL } from '../model-selection.js';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  GatewayEndpoint,
  LocalModelGatewayView,
  LocalModelInstanceView,
  LocalModelLifecycleStatus,
} from '../types.js';
import type { GatewayPool } from './gateway-pool.js';

const OWNED_MODELS_KV_KEY = 'local_model_owned_instances';
const DEFAULT_TTL_SECONDS = 3600; // 60 minutes (matches LM Studio JIT default)

interface PersistedOwnedRecord {
  instanceKey: string;
  gatewayId: string;
  provider: 'lmstudio' | 'ollama';
  modelId: string;
  upstreamInstanceId?: string;
  ttlSeconds: number;
  loadCount: number;
  reuseCount: number;
  loadedAt: number;
  lastUsedAt: number;
  evictAt: number;
  state: 'loading' | 'ready' | 'queued' | 'idle_evicted';
}

export class LocalModelLifecycleError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'LocalModelLifecycleError';
    this.status = status;
    this.code = code;
  }
}

function normalizeRootUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

/**
 * Explicitly determines whether a gateway declares residency/TTL control support.
 * Plain 8317 / generic OpenAI / Anthropic endpoints return null so they NEVER receive
 * proprietary TTL parameters and remain hidden in the local residency UI.
 */
export function resolveTtlProvider(ep: GatewayEndpoint): 'lmstudio' | 'ollama' | null {
  if (!ep.enabled || !ep.baseUrl || ep.baseUrl === PLAYGROUND_BASE_URL) {
    return null;
  }
  if (ep.ttlProvider === 'lmstudio' || ep.ttlProvider === 'ollama') {
    return ep.ttlProvider;
  }
  if (ep.ttlProvider === 'none') {
    return null;
  }
  // Never assume 8317 supports TTL. Only recognize explicit LM Studio / Ollama default ports if unlabelled.
  try {
    const parsed = new URL(ep.baseUrl);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (!isLocal) return null;
    if (parsed.port === '1234' || /lm\s*studio/i.test(ep.name)) return 'lmstudio';
    if (parsed.port === '11434' || /\bollama\b/i.test(ep.name)) return 'ollama';
  } catch {
    return null;
  }
  return null;
}

export class LocalModelLifecycleManager {
  private readonly db: OmniDatabase;
  private readonly gatewayPool: GatewayPool;
  private readonly geneCatalog: GeneCatalog;
  private readonly owned = new Map<string, PersistedOwnedRecord>();
  private readonly externalSeen = new Map<
    string,
    { gatewayId: string; provider: 'lmstudio' | 'ollama'; modelId: string; upstreamInstanceId?: string; loadedAt: number }
  >();
  private readonly waitQueues = new Map<string, number>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(deps: {
    db: OmniDatabase;
    gatewayPool: GatewayPool;
    geneCatalog: GeneCatalog;
  }) {
    this.db = deps.db;
    this.gatewayPool = deps.gatewayPool;
    this.geneCatalog = deps.geneCatalog;
    this.loadOwnedState();
  }

  private loadOwnedState(): void {
    const saved = this.db.getSetting<PersistedOwnedRecord[]>(OWNED_MODELS_KV_KEY, []);
    if (!Array.isArray(saved)) return;
    for (const rec of saved) {
      if (rec && rec.instanceKey && rec.gatewayId && rec.modelId) {
        this.owned.set(rec.instanceKey, rec);
      }
    }
  }

  private persistOwnedState(): void {
    this.db.setSetting(OWNED_MODELS_KV_KEY, Array.from(this.owned.values()));
  }

  startSweepLoop(intervalMs = 15_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      if (this.geneCatalog.isEnabled('local_model_lifecycle') && this.owned.size > 0) {
        void this.sweepExpiredOwnedModels().catch(() => {});
      }
    }, Math.max(500, intervalMs));
    this.sweepTimer.unref?.();
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private makeKey(gatewayId: string, modelId: string): string {
    return `${gatewayId}::${modelId}`;
  }

  private buildAuthHeaders(ep: GatewayEndpoint): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = ep.apiKeys?.[0]?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  }

  private async queryUpstreamLoaded(
    ep: GatewayEndpoint,
    provider: 'lmstudio' | 'ollama',
  ): Promise<{
    reachable: boolean;
    models: Array<{ modelId: string; state: 'loading' | 'ready'; instanceId?: string; ttlSeconds?: number }>;
    error?: string;
  }> {
    const root = normalizeRootUrl(ep.baseUrl);
    const headers = this.buildAuthHeaders(ep);
    try {
      if (provider === 'lmstudio') {
        const res = await fetch(`${root}/api/v0/models`, {
          headers,
          signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) {
          return { reachable: false, models: [], error: `HTTP ${res.status}` };
        }
        const json = (await res.json()) as {
          data?: Array<{
            id?: string;
            state?: string;
            instance_id?: string;
            ttl?: number;
          }>;
        };
        const items = Array.isArray(json.data) ? json.data : [];
        const loaded = items
          .filter((m) => m.id && (m.state === 'loaded' || m.state === 'loading' || m.state === 'ready'))
          .map((m) => ({
            modelId: String(m.id),
            state: (m.state === 'loading' ? 'loading' : 'ready') as 'loading' | 'ready',
            instanceId: m.instance_id ? String(m.instance_id) : undefined,
            ttlSeconds: typeof m.ttl === 'number' ? m.ttl : undefined,
          }));
        return { reachable: true, models: loaded };
      }

      // Ollama /api/ps
      const res = await fetch(`${root}/api/ps`, {
        headers,
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        return { reachable: false, models: [], error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as {
        models?: Array<{ name?: string; model?: string; digest?: string }>;
      };
      const items = Array.isArray(json.models) ? json.models : [];
      const loaded = items
        .filter((m) => m.name || m.model)
        .map((m) => ({
          modelId: String(m.name || m.model),
          state: 'ready' as const,
          instanceId: m.digest ? String(m.digest).slice(0, 12) : undefined,
        }));
      return { reachable: true, models: loaded };
    } catch (err) {
      return {
        reachable: false,
        models: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getStatus(nowMs = Date.now()): Promise<LocalModelLifecycleStatus> {
    const enabled = this.geneCatalog.isEnabled('local_model_lifecycle');
    const gateways = this.gatewayPool.getGateways();
    const supportedGateways: LocalModelGatewayView[] = [];
    const hiddenUnsupportedGatewayIds: string[] = [];

    let ownedCount = 0;
    let externalCount = 0;

    for (const ep of gateways) {
      const provider = resolveTtlProvider(ep);
      if (!provider) {
        hiddenUnsupportedGatewayIds.push(ep.id);
        continue;
      }

      const defaultTtl = ep.defaultTtlSeconds ?? DEFAULT_TTL_SECONDS;
      const live = enabled
        ? await this.queryUpstreamLoaded(ep, provider)
        : { reachable: false, models: [] };

      const instances: LocalModelInstanceView[] = [];
      const seenKeys = new Set<string>();

      for (const up of live.models) {
        const key = this.makeKey(ep.id, up.modelId);
        seenKeys.add(key);
        const ownedRec = this.owned.get(key);
        if (ownedRec && ownedRec.state !== 'idle_evicted') {
          const remaining = Math.max(0, Math.ceil((ownedRec.evictAt - nowMs) / 1000));
          ownedCount += 1;
          instances.push({
            instanceKey: key,
            gatewayId: ep.id,
            gatewayName: ep.name,
            provider,
            modelId: up.modelId,
            upstreamInstanceId: up.instanceId ?? ownedRec.upstreamInstanceId,
            state: up.state,
            owner: 'omnikernel',
            ttlSeconds: ownedRec.ttlSeconds,
            loadCount: ownedRec.loadCount,
            reuseCount: ownedRec.reuseCount,
            waitQueueLength: this.waitQueues.get(key) ?? 0,
            loadedAt: ownedRec.loadedAt,
            lastUsedAt: ownedRec.lastUsedAt,
            evictAt: ownedRec.evictAt,
            idleRemainingSec: remaining,
          });
        } else {
          // Tracked strictly as external — OmniKernel will NEVER evict it!
          if (!this.externalSeen.has(key)) {
            this.externalSeen.set(key, {
              gatewayId: ep.id,
              provider,
              modelId: up.modelId,
              upstreamInstanceId: up.instanceId,
              loadedAt: nowMs,
            });
          }
          const ext = this.externalSeen.get(key)!;
          externalCount += 1;
          instances.push({
            instanceKey: key,
            gatewayId: ep.id,
            gatewayName: ep.name,
            provider,
            modelId: up.modelId,
            upstreamInstanceId: up.instanceId ?? ext.upstreamInstanceId,
            state: up.state,
            owner: 'external',
            ttlSeconds: up.ttlSeconds ?? defaultTtl,
            loadCount: 0,
            reuseCount: 0,
            waitQueueLength: 0,
            loadedAt: ext.loadedAt,
            lastUsedAt: nowMs,
            evictAt: null,
            idleRemainingSec: null,
          });
        }
      }

      // Include any recently evicted OmniKernel-owned entries for visibility
      for (const rec of this.owned.values()) {
        if (rec.gatewayId !== ep.id || seenKeys.has(rec.instanceKey)) continue;
        instances.push({
          instanceKey: rec.instanceKey,
          gatewayId: ep.id,
          gatewayName: ep.name,
          provider,
          modelId: rec.modelId,
          upstreamInstanceId: rec.upstreamInstanceId,
          state: rec.state,
          owner: 'omnikernel',
          ttlSeconds: rec.ttlSeconds,
          loadCount: rec.loadCount,
          reuseCount: rec.reuseCount,
          waitQueueLength: this.waitQueues.get(rec.instanceKey) ?? 0,
          loadedAt: rec.loadedAt,
          lastUsedAt: rec.lastUsedAt,
          evictAt: rec.state === 'idle_evicted' ? null : rec.evictAt,
          idleRemainingSec:
            rec.state === 'idle_evicted' ? 0 : Math.max(0, Math.ceil((rec.evictAt - nowMs) / 1000)),
        });
      }

      supportedGateways.push({
        gatewayId: ep.id,
        gatewayName: ep.name,
        baseUrl: ep.baseUrl,
        provider,
        supportsResidencyControl: true,
        defaultTtlSeconds: defaultTtl,
        reachable: live.reachable,
        instances,
        ...(live.error ? { error: live.error } : {}),
      });
    }

    return {
      enabled,
      supportedGateways,
      hiddenUnsupportedGatewayIds,
      ownedInstanceCount: ownedCount,
      externalInstanceCount: externalCount,
    };
  }

  /**
   * Loads a local model on an explicitly TTL-capable gateway or reuses an already loaded
   * OmniKernel-owned instance without double-loading. Never claims ownership of external instances.
   */
  async ensureModelLoaded(input: {
    gatewayId: string;
    modelId: string;
    ttlSeconds?: number;
    nowMs?: number;
  }): Promise<{
    instance: LocalModelInstanceView;
    reused: boolean;
    loadedFresh: boolean;
  }> {
    if (!this.geneCatalog.isEnabled('local_model_lifecycle')) {
      throw new LocalModelLifecycleError(
        403,
        'CAPABILITY_DISABLED',
        'Capability disabled: local_model_lifecycle',
      );
    }

    const ep = this.gatewayPool.getGateways().find((g) => g.id === input.gatewayId);
    if (!ep) {
      throw new LocalModelLifecycleError(404, 'GATEWAY_NOT_FOUND', `Gateway not found: ${input.gatewayId}`);
    }
    const provider = resolveTtlProvider(ep);
    if (!provider) {
      throw new LocalModelLifecycleError(
        400,
        'TTL_UNSUPPORTED_GATEWAY',
        `Gateway '${ep.name}' does not declare local model residency/TTL support (never sending proprietary TTL params)`,
      );
    }

    const now = input.nowMs ?? Date.now();
    const ttlSeconds = Math.max(
      1,
      Math.min(86400, Math.round(input.ttlSeconds ?? ep.defaultTtlSeconds ?? DEFAULT_TTL_SECONDS)),
    );
    const key = this.makeKey(ep.id, input.modelId);

    // Check upstream first to avoid double-loading AND to detect external client ownership
    const upstream = await this.queryUpstreamLoaded(ep, provider);
    const liveMatch = upstream.models.find((m) => m.modelId === input.modelId);
    const existingOwned = this.owned.get(key);

    if (liveMatch && existingOwned && existingOwned.state !== 'idle_evicted') {
      existingOwned.reuseCount += 1;
      existingOwned.lastUsedAt = now;
      existingOwned.ttlSeconds = ttlSeconds;
      existingOwned.evictAt = now + ttlSeconds * 1000;
      existingOwned.state = 'ready';
      this.persistOwnedState();
      return {
        reused: true,
        loadedFresh: false,
        instance: {
          instanceKey: key,
          gatewayId: ep.id,
          gatewayName: ep.name,
          provider,
          modelId: input.modelId,
          upstreamInstanceId: liveMatch.instanceId ?? existingOwned.upstreamInstanceId,
          state: 'ready',
          owner: 'omnikernel',
          ttlSeconds,
          loadCount: existingOwned.loadCount,
          reuseCount: existingOwned.reuseCount,
          waitQueueLength: 0,
          loadedAt: existingOwned.loadedAt,
          lastUsedAt: existingOwned.lastUsedAt,
          evictAt: existingOwned.evictAt,
          idleRemainingSec: ttlSeconds,
        },
      };
    }

    if (liveMatch && (!existingOwned || existingOwned.state === 'idle_evicted')) {
      // Loaded externally before us — reuse passively WITHOUT claiming ownership or evicting it!
      return {
        reused: true,
        loadedFresh: false,
        instance: {
          instanceKey: key,
          gatewayId: ep.id,
          gatewayName: ep.name,
          provider,
          modelId: input.modelId,
          upstreamInstanceId: liveMatch.instanceId,
          state: liveMatch.state,
          owner: 'external',
          ttlSeconds: liveMatch.ttlSeconds ?? ttlSeconds,
          loadCount: 0,
          reuseCount: 1,
          waitQueueLength: 0,
          loadedAt: now,
          lastUsedAt: now,
          evictAt: null,
          idleRemainingSec: null,
        },
      };
    }

    // Load fresh on upstream and record OmniKernel ownership
    this.waitQueues.set(key, (this.waitQueues.get(key) ?? 0) + 1);
    const root = normalizeRootUrl(ep.baseUrl);
    const headers = this.buildAuthHeaders(ep);
    let upstreamInstanceId: string | undefined;

    try {
      if (provider === 'lmstudio') {
        const res = await fetch(`${root}/api/v0/models/load`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model: input.modelId, ttl: ttlSeconds }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new LocalModelLifecycleError(
            502,
            'UPSTREAM_LOAD_FAILED',
            `LM Studio load failed: HTTP ${res.status}`,
          );
        }
        const json = (await res.json().catch(() => ({}))) as { instance_id?: string };
        upstreamInstanceId = json.instance_id ? String(json.instance_id) : `lms_${Date.now().toString(36)}`;
      } else {
        const res = await fetch(`${root}/api/generate`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.modelId,
            prompt: '',
            stream: false,
            keep_alive: `${ttlSeconds}s`,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new LocalModelLifecycleError(
            502,
            'UPSTREAM_LOAD_FAILED',
            `Ollama load failed: HTTP ${res.status}`,
          );
        }
        upstreamInstanceId = `ollama_${Date.now().toString(36)}`;
      }
    } finally {
      this.waitQueues.set(key, Math.max(0, (this.waitQueues.get(key) ?? 1) - 1));
    }

    const prevLoads = existingOwned?.loadCount ?? 0;
    const rec: PersistedOwnedRecord = {
      instanceKey: key,
      gatewayId: ep.id,
      provider,
      modelId: input.modelId,
      upstreamInstanceId,
      ttlSeconds,
      loadCount: prevLoads + 1,
      reuseCount: existingOwned?.reuseCount ?? 0,
      loadedAt: now,
      lastUsedAt: now,
      evictAt: now + ttlSeconds * 1000,
      state: 'ready',
    };
    this.owned.set(key, rec);
    this.persistOwnedState();

    return {
      reused: false,
      loadedFresh: true,
      instance: {
        instanceKey: key,
        gatewayId: ep.id,
        gatewayName: ep.name,
        provider,
        modelId: input.modelId,
        upstreamInstanceId,
        state: 'ready',
        owner: 'omnikernel',
        ttlSeconds,
        loadCount: rec.loadCount,
        reuseCount: rec.reuseCount,
        waitQueueLength: 0,
        loadedAt: rec.loadedAt,
        lastUsedAt: rec.lastUsedAt,
        evictAt: rec.evictAt,
        idleRemainingSec: ttlSeconds,
      },
    };
  }

  updateTtl(input: { gatewayId: string; modelId?: string; ttlSeconds: number; nowMs?: number }): {
    updated: number;
    ttlSeconds: number;
  } {
    if (!this.geneCatalog.isEnabled('local_model_lifecycle')) {
      throw new LocalModelLifecycleError(
        403,
        'CAPABILITY_DISABLED',
        'Capability disabled: local_model_lifecycle',
      );
    }
    const ep = this.gatewayPool.getGateways().find((g) => g.id === input.gatewayId);
    if (!ep) {
      throw new LocalModelLifecycleError(404, 'GATEWAY_NOT_FOUND', `Gateway not found: ${input.gatewayId}`);
    }
    if (!resolveTtlProvider(ep)) {
      throw new LocalModelLifecycleError(
        400,
        'TTL_UNSUPPORTED_GATEWAY',
        `Gateway '${ep.name}' does not support local residency TTL control`,
      );
    }

    const ttlSeconds = Math.max(1, Math.min(86400, Math.round(input.ttlSeconds)));
    const now = input.nowMs ?? Date.now();
    let updated = 0;

    if (input.modelId) {
      const key = this.makeKey(input.gatewayId, input.modelId);
      const rec = this.owned.get(key);
      if (rec && rec.state !== 'idle_evicted') {
        rec.ttlSeconds = ttlSeconds;
        rec.evictAt = rec.lastUsedAt + ttlSeconds * 1000;
        updated += 1;
      }
    } else {
      const allGws = this.gatewayPool.getGateways().map((g) =>
        g.id === input.gatewayId ? { ...g, defaultTtlSeconds: ttlSeconds } : g,
      );
      this.gatewayPool.saveGateways(allGws);
      for (const rec of this.owned.values()) {
        if (rec.gatewayId === input.gatewayId && rec.state !== 'idle_evicted') {
          rec.ttlSeconds = ttlSeconds;
          rec.evictAt = Math.max(now, rec.lastUsedAt + ttlSeconds * 1000);
          updated += 1;
        }
      }
    }

    this.persistOwnedState();
    return { updated, ttlSeconds };
  }

  /**
   * Evicts a model ONLY if owned by THIS OmniKernel client.
   * HARD INVARIANT: Never evicts instances loaded by other external clients.
   */
  async evictOwnedModel(input: {
    gatewayId: string;
    modelId: string;
  }): Promise<{ evicted: boolean; owner: 'omnikernel' | 'external'; reason?: string }> {
    if (!this.geneCatalog.isEnabled('local_model_lifecycle')) {
      throw new LocalModelLifecycleError(
        403,
        'CAPABILITY_DISABLED',
        'Capability disabled: local_model_lifecycle',
      );
    }

    const key = this.makeKey(input.gatewayId, input.modelId);
    const ownedRec = this.owned.get(key);
    if (!ownedRec || ownedRec.state === 'idle_evicted') {
      throw new LocalModelLifecycleError(
        403,
        'EXTERNAL_INSTANCE_PROTECTED',
        `Refusing to evict '${input.modelId}' on '${input.gatewayId}': instance is not owned by this OmniKernel client`,
      );
    }

    const ep = this.gatewayPool.getGateways().find((g) => g.id === input.gatewayId);
    if (!ep) {
      ownedRec.state = 'idle_evicted';
      this.persistOwnedState();
      return { evicted: true, owner: 'omnikernel' };
    }
    const provider = resolveTtlProvider(ep);
    if (!provider) {
      throw new LocalModelLifecycleError(400, 'TTL_UNSUPPORTED_GATEWAY', 'Gateway does not support TTL eviction');
    }

    const root = normalizeRootUrl(ep.baseUrl);
    const headers = this.buildAuthHeaders(ep);
    if (provider === 'lmstudio') {
      await fetch(`${root}/api/v0/models/unload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: input.modelId,
          ...(ownedRec.upstreamInstanceId ? { instance_id: ownedRec.upstreamInstanceId } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    } else {
      await fetch(`${root}/api/generate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: input.modelId, prompt: '', keep_alive: 0 }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }

    ownedRec.state = 'idle_evicted';
    this.persistOwnedState();
    return { evicted: true, owner: 'omnikernel' };
  }

  /**
   * Checks all OmniKernel-owned models and evicts ONLY those past their idle TTL.
   * External client instances are completely untouched.
   */
  async sweepExpiredOwnedModels(nowMs = Date.now()): Promise<{
    evictedKeys: string[];
    skippedExternalCount: number;
  }> {
    const evictedKeys: string[] = [];
    for (const rec of this.owned.values()) {
      if (rec.state !== 'ready') continue;
      if (nowMs >= rec.evictAt) {
        try {
          await this.evictOwnedModel({ gatewayId: rec.gatewayId, modelId: rec.modelId });
          evictedKeys.push(rec.instanceKey);
        } catch {
          // ignore transient upstream errors
        }
      }
    }
    return {
      evictedKeys,
      skippedExternalCount: this.externalSeen.size,
    };
  }
}
