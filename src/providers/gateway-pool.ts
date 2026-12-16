import { chatCandidate } from '../model-selection.js';
import { type CustomPricingMap, standardRate } from '../model-pricing.js';
import { buildResponsesPayload, readResponses } from './responses-adapter.js';
import type { AppConfig } from '../config.js';
import type { OmniDatabase } from '../storage/database.js';
import type { GatewayEndpoint, GatewayProtocol } from '../types.js';
import {
  buildAnthropicPayload,
  parseAnthropicJsonCompletion,
  parseAnthropicSseOrJsonStream,
} from './anthropic-adapter.js';
import {
  buildOpenAiPayload,
  formatOpenAiTool,
  parseOpenAiJsonCompletion,
  parseOpenAiSseOrJsonStream,
} from './openai-adapter.js';
import {
  PLAYGROUND_BASE_URL,
  PLAYGROUND_MODELS,
  completePlaygroundChat,
} from './playground-provider.js';
import {
  type ChatContentPart,
  type ChatMessagePayload,
  type CompleteChatRequest,
  type CompleteChatResponse,
  StreamInterruptedError,
} from './provider-types.js';

export { PLAYGROUND_BASE_URL, PLAYGROUND_MODELS, StreamInterruptedError };
export type { ChatContentPart, ChatMessagePayload, CompleteChatRequest, CompleteChatResponse };

export interface ProbedModelInfo {
  id: string;
  gatewayId: string;
  gatewayName: string;
  latencyMs?: number;
}

export interface ProbeModelsResult {
  endpoints: GatewayEndpoint[];
  models: ProbedModelInfo[];
}

const GATEWAYS_KV_KEY = 'gateways';
export const PRICING_VERSION = '2026-12-w9';

export type { CustomPricingMap } from '../model-pricing.js';

export interface ModelPricing {
  known: boolean;
  pricingVersion: string;
  /** Integer micro-USD per 1,000,000 input tokens ($1.00 = 1_000_000 micro-USD) */
  inputMicroPerMillion: number;
  /** Integer micro-USD per 1,000,000 output tokens */
  outputMicroPerMillion: number;
  /** Integer micro-USD per 1,000,000 cached input tokens */
  cachedInputMicroPerMillion: number;
}

export function resolveModelPricing(
  modelId: string,
  customPricing?: CustomPricingMap,
): ModelPricing {
  const trimmed = (modelId || '').trim();
  const lower = trimmed.toLowerCase();

  if (customPricing && trimmed && Object.hasOwn(customPricing, trimmed)) {
    const c = customPricing[trimmed];
    const inMicro = Math.max(0, Math.round(c.inputUsdPerMillion * 1_000_000));
    const outMicro = Math.max(0, Math.round(c.outputUsdPerMillion * 1_000_000));
    const cachedMicro =
      typeof c.cachedInputUsdPerMillion === 'number'
        ? Math.max(0, Math.round(c.cachedInputUsdPerMillion * 1_000_000))
        : inMicro;
    return {
      known: true,
      pricingVersion: PRICING_VERSION,
      inputMicroPerMillion: inMicro,
      outputMicroPerMillion: outMicro,
      cachedInputMicroPerMillion: cachedMicro,
    };
  }

  const rate = standardRate(trimmed);
  const demo = (PLAYGROUND_MODELS as readonly string[]).includes(lower);
  const known = demo || Boolean(rate);
  const [inputUsd, outputUsd, cachedUsd] = rate ?? (demo ? [0, 0, 0] : [1.5, 6, 1.5]);
  const inputMicro = Math.round(inputUsd * 1_000_000);
  const outputMicro = Math.round(outputUsd * 1_000_000);
  return {
    known,
    pricingVersion: PRICING_VERSION,
    inputMicroPerMillion: inputMicro,
    outputMicroPerMillion: outputMicro,
    cachedInputMicroPerMillion: Math.round(cachedUsd * 1_000_000),
  };
}

export function computeUsageMicroUsd(
  pricing: ModelPricing,
  promptTokens: number,
  completionTokens: number,
  cachedTokens = 0,
): number {
  const safePrompt = Math.max(0, Math.floor(promptTokens || 0));
  const safeCompletion = Math.max(0, Math.floor(completionTokens || 0));
  const safeCached = Math.min(safePrompt, Math.max(0, Math.floor(cachedTokens || 0)));
  const uncachedPrompt = Math.max(0, safePrompt - safeCached);

  const micro =
    (uncachedPrompt * pricing.inputMicroPerMillion +
      safeCached * pricing.cachedInputMicroPerMillion +
      safeCompletion * pricing.outputMicroPerMillion) /
    1_000_000;
  return Math.max(0, Math.ceil(micro));
}

/**
 * Rough transparent price estimation (USD) per 1M tokens when gateway does not report cost.
 * Zero hidden markups: purely local telemetry-free heuristic for daily budget guardrails.
 */
export function estimateUsageUsd(
  modelId: string,
  promptTokens: number,
  completionTokens: number,
  cachedTokens = 0,
): number {
  const pricing = resolveModelPricing(modelId);
  const uncachedPrompt = Math.max(0, promptTokens - cachedTokens);
  const cachedPromptCost = (cachedTokens / 1_000_000) * (pricing.cachedInputMicroPerMillion / 1_000_000);
  const promptCost = (uncachedPrompt / 1_000_000) * (pricing.inputMicroPerMillion / 1_000_000);
  const completionCost = (completionTokens / 1_000_000) * (pricing.outputMicroPerMillion / 1_000_000);
  return Number((promptCost + cachedPromptCost + completionCost).toFixed(6));
}

export function isLoopbackGatewayUrl(baseUrl: string): boolean {
  if (baseUrl === PLAYGROUND_BASE_URL) return true;
  try {
    const u = new URL(baseUrl);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

function normalizeBaseUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '');
  // Do not append /v1 to private gateways or reinterpret their custom routes.
  if (/^https:\/\/api\.openai\.com(?::443)?(?:\/v1)?(?:\/(?:models|chat\/completions|responses))?$/i.test(clean)) {
    return 'https://api.openai.com/v1';
  }
  return clean;
}

export function normalizeAnthropicBaseUrl(url: string): string {
  let clean = normalizeBaseUrl(url);
  if (clean.endsWith('/messages')) {
    clean = clean.slice(0, -'/messages'.length);
  }
  if (/\/v1$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1`;
}

export function resolveEndpointProtocol(
  ep: Pick<GatewayEndpoint, 'baseUrl' | 'protocol'>,
  apiKey = '',
): GatewayProtocol {
  if (ep.protocol === 'anthropic' || ep.protocol === 'openai' || ep.protocol === 'responses') {
    return ep.protocol;
  }
  const lowerUrl = (ep.baseUrl || '').toLowerCase();
  if (lowerUrl.includes('anthropic.com') || apiKey.trim().startsWith('sk-ant-')) {
    return 'anthropic';
  }
  return 'openai';
}

export class GatewayDraftError extends Error {}
class InvalidGatewayRequest extends Error {}

function cleanError(message: string, keys: string[]): string {
  let result = message;
  for (const key of keys) {
    if (key) result = result.replaceAll(key, '[redacted]');
  }
  return result.replace(/\bsk-[a-z0-9_-]+/gi, '[redacted]').slice(0, 240);
}

// A broken provider may echo its Authorization header in a successful /models
// response. Filter before persisting, displaying, or auto-selecting an ID.
function safeModelId(id: unknown, keys: string[]): id is string {
  return typeof id === 'string' && id.trim().length > 0 &&
    !keys.some(key => key && (id === key || (key.length >= 12 && id.includes(key))));
}

export function publicGateways(gateways: GatewayEndpoint[]): GatewayEndpoint[] {
  return gateways.map((ep) => ({
    ...ep, apiKeys: [], savedKeyCount: ep.apiKeys.length,
    ...(ep.models ? { models: ep.models.filter(id => safeModelId(id, ep.apiKeys)) } : {}),
    ...(ep.lastError ? { lastError: cleanError(ep.lastError, ep.apiKeys) } : {}),
  }));
}

export class GatewayPool {
  private readonly db: OmniDatabase;
  private readonly config: AppConfig;
  private volatileKeys = new Map<string, string[]>();

  private keyScope(ep: GatewayEndpoint): string {
    return JSON.stringify([ep.id, ep.protocol, ep.baseUrl]);
  }

  constructor(db: OmniDatabase, config: AppConfig) {
    this.db = db;
    this.config = config;
    this.ensureSeeded();
  }

  private buildDefaultGateways(): GatewayEndpoint[] {
    const defaultKey = this.config.defaultApiKey?.trim() || '';
    const primaryUrl = normalizeBaseUrl(this.config.defaultGatewayUrl || 'http://127.0.0.1:8317/v1');

    const gateways: GatewayEndpoint[] = [
      {
        id: 'default-8317',
        name: 'Local CLIProxyAPI (8317)',
        baseUrl: primaryUrl,
        apiKeys: defaultKey ? [defaultKey] : [],
        enabled: true,
        models: [],
      },
    ];

    const fallbacks = Array.isArray(this.config.fallbackGatewayUrls)
      ? this.config.fallbackGatewayUrls
      : [];

    fallbacks.forEach((rawUrl, index) => {
      const normalized = normalizeBaseUrl(rawUrl);
      if (!URL.canParse(normalized) || !URL.canParse(primaryUrl)) return;
      gateways.push({
        id: `fallback-${index + 1}`,
        name: `Fallback Gateway ${index + 1}`,
        baseUrl: normalized,
        apiKeys: defaultKey && /^https?:\/\//i.test(normalized) && new URL(normalized).origin === new URL(primaryUrl).origin
          ? [defaultKey] : [],
        enabled: true,
        models: [],
      });
    });

    return gateways;
  }

  private ensureSeeded(): void {
    const existing = this.db.getSetting<GatewayEndpoint[] | null>(GATEWAYS_KV_KEY, null);
    if (existing === null) {
      this.db.setSetting(GATEWAYS_KV_KEY, this.buildDefaultGateways());
    }
  }

  getGateways(): GatewayEndpoint[] {
    const stored = this.db.getSetting<GatewayEndpoint[] | null>(GATEWAYS_KV_KEY, null);
    if (stored === null) {
      const seeded = this.buildDefaultGateways();
      this.db.setSetting(GATEWAYS_KV_KEY, seeded);
      return seeded;
    }
    return stored.map((ep) => ({
      ...ep,
      baseUrl: normalizeBaseUrl(ep.baseUrl),
      apiKeys: ep.sessionKeys ? [...(this.volatileKeys.get(this.keyScope(ep)) ?? [])]
        : ep.id === 'default-8317' && ep.baseUrl === 'http://127.0.0.1:8317/v1' &&
          ep.apiKeys?.length === 1 && ep.apiKeys[0] === 'sk-local-gateway' ? []
        : Array.isArray(ep.apiKeys) ? [...ep.apiKeys] : [],
      models: Array.isArray(ep.models) ? ep.models.filter(id => safeModelId(id, ep.apiKeys ?? [])) : [],
    }));
  }

  // A blank password box retains credentials only for the endpoint it came from.
  // Never forward saved credentials after a URL, protocol or identity change.
  resolveDrafts(drafts: GatewayEndpoint[]): GatewayEndpoint[] {
    const existing = this.getGateways();
    const ids = new Set<string>();
    return drafts.map((ep, idx) => {
      if (!ep || typeof ep.baseUrl !== 'string' || (ep.id != null && typeof ep.id !== 'string')) {
        throw new GatewayDraftError('Invalid gateway');
      }
      const id = ep.id?.trim() || 'gateway-' + (idx + 1);
      if (ids.has(id)) throw new GatewayDraftError('Duplicate gateway identifier');
      ids.add(id);
      if (ep.protocol !== undefined && !['openai', 'responses', 'anthropic'].includes(ep.protocol)) {
        throw new GatewayDraftError('Unsupported gateway protocol');
      }
      if (ep.sessionKeys !== undefined && typeof ep.sessionKeys !== 'boolean') throw new GatewayDraftError('Invalid key storage option');
      const normalized = normalizeBaseUrl(ep.baseUrl);
      const baseUrl = ep.protocol === 'responses' ? normalized.replace(/\/responses$/i, '') : normalized;
      if (baseUrl !== PLAYGROUND_BASE_URL && (baseUrl || ep.enabled)) {
        let url: URL;
        try { url = new URL(baseUrl); } catch { throw new GatewayDraftError('Invalid gateway URL'); }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
          throw new GatewayDraftError('Use an HTTP(S) base URL without credentials, query or fragment.');
        }
        if (url.hostname === 'api.openai.com' && url.protocol !== 'https:') throw new GatewayDraftError('OpenAI requires HTTPS.');
      }
      const old = existing.find((other) => other.id === id);
      let apiKeys = Array.isArray(ep.apiKeys) ? ep.apiKeys.filter((k) => typeof k === 'string').map((k) => k.trim()).filter(Boolean) : [];
      if (baseUrl === PLAYGROUND_BASE_URL && (id !== 'local-playground' || old?.baseUrl !== baseUrl || apiKeys.length)) {
        throw new GatewayDraftError('离线演示请使用专用开关，无需密钥。 Use the offline demo switch without credentials.');
      }
      if (ep.savedKeyCount && !apiKeys.length) {
        if (!old || old.baseUrl !== baseUrl || old.protocol !== ep.protocol || old.apiKeys.length !== ep.savedKeyCount) {
          throw new GatewayDraftError('网关已变化，请重新输入或明确清除密钥。 Gateway changed. Re-enter or explicitly clear keys.');
        }
        if (old.sessionKeys && !ep.sessionKeys) {
          throw new GatewayDraftError('Re-enter keys to store them on disk. 请重新输入密钥后再保存到本机。');
        }
        apiKeys = old.apiKeys;
      }
      return { ...ep, id, baseUrl, apiKeys };
    });
  }

  saveGateways(gateways: GatewayEndpoint[]): GatewayEndpoint[] {
    const normalized: GatewayEndpoint[] = gateways.map((ep, idx) => ({
      id: ep.id?.trim() || `gateway-${idx + 1}`,
      name: ep.name?.trim() || ep.id?.trim() || `Gateway ${idx + 1}`,
      baseUrl: normalizeBaseUrl(ep.baseUrl || ''),
      ...(ep.sessionKeys ? { sessionKeys: true } : {}),
      ...(ep.protocol === 'anthropic' || ep.protocol === 'openai' || ep.protocol === 'responses'
        ? { protocol: ep.protocol }
        : {}),
      apiKeys: Array.isArray(ep.apiKeys)
        ? ep.apiKeys.map((k) => k.trim()).filter((k) => k.length > 0)
        : [],
      enabled: Boolean(ep.enabled),
      models: Array.isArray(ep.models) ? ep.models.filter(id => safeModelId(id, ep.apiKeys)) : [],
      ...(typeof ep.latencyMs === 'number' ? { latencyMs: ep.latencyMs } : {}),
      ...(ep.lastError ? { lastError: cleanError(ep.lastError, ep.apiKeys) } : {}),
      ...(ep.ttlProvider === 'lmstudio' || ep.ttlProvider === 'ollama' || ep.ttlProvider === 'none'
        ? { ttlProvider: ep.ttlProvider }
        : {}),
      ...(typeof ep.defaultTtlSeconds === 'number' &&
      Number.isFinite(ep.defaultTtlSeconds) &&
      ep.defaultTtlSeconds >= 0
        ? { defaultTtlSeconds: Math.round(ep.defaultTtlSeconds) }
        : {}),
    }));
    const volatile = new Map<string, string[]>();
    const persistent = normalized.map((ep) => {
      if (!ep.sessionKeys) return ep;
      volatile.set(this.keyScope(ep), [...ep.apiKeys]);
      return { ...ep, apiKeys: [] };
    });
    this.db.setSetting(GATEWAYS_KV_KEY, persistent);
    this.volatileKeys = volatile;
    return normalized;
  }

  async probeModels(drafts?: GatewayEndpoint[]): Promise<ProbeModelsResult> {
    const gateways = drafts ?? this.getGateways();
    const allModels: ProbedModelInfo[] = [];
    const seen = new Set<string>();

    const updated = await Promise.all(
      gateways.map(async (ep) => {
        if (!ep.enabled || !ep.baseUrl) {
          return ep;
        }
        if (ep.baseUrl === PLAYGROUND_BASE_URL) {
          const modelIds = ep.models && ep.models.length > 0 ? ep.models : [...PLAYGROUND_MODELS];
          for (const modelId of modelIds) {
            const dedupeKey = `${ep.id}::${modelId}`;
            if (!seen.has(dedupeKey)) {
              seen.add(dedupeKey);
              allModels.push({
                id: modelId,
                gatewayId: ep.id,
                gatewayName: ep.name,
                latencyMs: 1,
              });
            }
          }
          const nextEp: GatewayEndpoint = {
            ...ep,
            models: modelIds,
            latencyMs: 1,
          };
          delete nextEp.lastError;
          return nextEp;
        }

        const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];
        let lastErr: string | undefined;

        for (const key of keys) {
          const startedAt = Date.now();
          try {
            const protocol = resolveEndpointProtocol(ep, key);
            const headers: Record<string, string> = {};
            let modelsUrl = `${normalizeBaseUrl(ep.baseUrl)}/models`;
            if (protocol === 'anthropic') {
              modelsUrl = `${normalizeAnthropicBaseUrl(ep.baseUrl)}/models`;
              headers['anthropic-version'] = '2023-06-01';
              if (key) {
                headers['x-api-key'] = key;
              }
            } else if (key) {
              headers.Authorization = `Bearer ${key}`;
            }

            const res = await fetch(modelsUrl, {
              method: 'GET',
              redirect: 'error',
              headers,
              signal: AbortSignal.timeout(4000),
            });
            const latencyMs = Math.max(1, Date.now() - startedAt);
            if (!res.ok) {
              await res.body?.cancel().catch(() => {});
              lastErr = 'HTTP ' + res.status + (res.status === 401 ? ' · Check API key' : res.status === 403 ? ' · Access denied' : res.status === 429 ? ' · Rate limit or quota' : '');
              if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
                continue;
              }
              break;
            }

            const payload = (await res.json()) as {
              data?: Array<{ id?: string }>;
              models?: Array<{ id?: string } | string>;
            };

            const rawList = Array.isArray(payload?.data)
              ? payload.data
              : Array.isArray(payload?.models)
                ? payload.models
                : Array.isArray(payload)
                  ? (payload as Array<{ id?: string } | string>)
                  : [];

            const modelIds = rawList
              .map((item) => (typeof item === 'string' ? item : item?.id))
              .filter((id): id is string => safeModelId(id, keys));

            for (const modelId of modelIds) {
              const dedupeKey = `${ep.id}::${modelId}`;
              if (!seen.has(dedupeKey)) {
                seen.add(dedupeKey);
                allModels.push({
                  id: modelId,
                  gatewayId: ep.id,
                  gatewayName: ep.name,
                  latencyMs,
                });
              }
            }

            const nextEp: GatewayEndpoint = {
              ...ep,
              models: modelIds,
              latencyMs,
            };
            delete nextEp.lastError;
            return nextEp;
          } catch (error) {
            lastErr = cleanError(error instanceof Error ? error.message : String(error), keys);
          }
        }

        return {
          ...ep,
          latencyMs: undefined,
          models: [],
          lastError: lastErr || 'Failed to probe gateway',
        };
      }),
    );

    // A draft probe never writes. A slow background probe must not restore stale settings.
    const saved = !drafts && JSON.stringify(this.getGateways()) === JSON.stringify(gateways)
      ? this.saveGateways(updated) : updated;
    return {
      endpoints: saved,
      models: allModels,
    };
  }

  async discoverLocalGateways(): Promise<{
    endpoints: GatewayEndpoint[];
    models: ProbedModelInfo[];
    discoveredProviders: string[];
  }> {
    const existing = this.getGateways();
    const candidateSpecs: Array<{ id: string; name: string; baseUrl: string; key: string }> = [
      {
        id: 'default-8317',
        name: 'Local CLIProxyAPI (8317)',
        baseUrl: 'http://127.0.0.1:8317/v1',
        key: '',
      },
      {
        id: 'ollama-11434',
        name: 'Local Ollama (11434)',
        baseUrl: 'http://127.0.0.1:11434/v1',
        key: 'ollama',
      },
    ];

    const discoveredProviders: string[] = [];
    const nextGateways = [...existing];

    for (const spec of candidateSpecs) {
      const normalized = normalizeBaseUrl(spec.baseUrl);
      const already = nextGateways.find((g) => normalizeBaseUrl(g.baseUrl) === normalized);
      if (already || nextGateways.some((g) => g.id === spec.id)) continue;
      try {
        const res = await fetch(`${normalized}/models`, {
          method: 'GET',
          headers: spec.key ? { Authorization: `Bearer ${spec.key}` } : {},
          redirect: 'error',
          signal: AbortSignal.timeout(700),
        });
        await res.body?.cancel().catch(() => {});
        if (res.ok || (spec.id === 'default-8317' && res.status === 401)) {
          nextGateways.push({
            id: spec.id,
            name: spec.name,
            baseUrl: normalized,
            apiKeys: spec.key ? [spec.key] : [],
            enabled: true,
            models: [],
          });
        }
      } catch {
        // Not running locally; ignore cleanly
      }
    }

    const local = nextGateways.filter((ep) => isLoopbackGatewayUrl(ep.baseUrl) && ep.baseUrl !== PLAYGROUND_BASE_URL);
    const probed = await this.probeModels(local);
    const latest = this.getGateways();
    // Never restore outdated endpoints or assign a model against a stale discovery.
    if (JSON.stringify(existing) !== JSON.stringify(latest)) {
      return { endpoints: latest, models: [], discoveredProviders: [] };
    }
    const found = new Map(probed.endpoints.map((ep) => [ep.id, ep]));
    probed.endpoints = this.saveGateways(nextGateways
      .filter((ep) => existing.includes(ep) || (found.get(ep.id)?.models?.length ?? 0) > 0)
      .map((ep) => found.get(ep.id) ?? ep));
    for (const ep of probed.endpoints) {
      if (isLoopbackGatewayUrl(ep.baseUrl) && ep.baseUrl !== PLAYGROUND_BASE_URL && !ep.lastError && ep.enabled && ep.models && ep.models.length > 0) {
        if (!discoveredProviders.includes(ep.name)) {
          discoveredProviders.push(ep.name);
        }
      }
    }

    return {
      endpoints: probed.endpoints,
      models: probed.models,
      discoveredProviders,
    };
  }

  async completeChat(req: CompleteChatRequest): Promise<CompleteChatResponse> {
    const allGateways = this.getGateways();
    const enabledGateways = allGateways.filter((g) => g.enabled && g.baseUrl.length > 0);
    if (enabledGateways.length === 0) {
      throw new Error('No enabled gateway endpoints configured');
    }

    let requestedGatewayId = req.gatewayId?.trim() || undefined;
    let effectiveModel = req.model?.trim() || '';
    let hasExplicitPrefixGateway = req.pinGateway === true;

    // Support explicit "<gatewayId>/<modelId>" prefix ONLY when prefix matches a configured gateway id
    if (!req.pinGateway && effectiveModel.includes('/')) {
      const slashIdx = effectiveModel.indexOf('/');
      const maybeGw = effectiveModel.slice(0, slashIdx);
      if (allGateways.some((g) => g.id === maybeGw)) {
        requestedGatewayId = maybeGw;
        hasExplicitPrefixGateway = true;
        effectiveModel = effectiveModel.slice(slashIdx + 1);
      }
    }

    if (effectiveModel.startsWith('omnikernel-playground')) {
      const pgGw = enabledGateways.find((g) => g.baseUrl === PLAYGROUND_BASE_URL);
      if (pgGw) {
        requestedGatewayId = pgGw.id;
        hasExplicitPrefixGateway = true;
      }
    }

    if (requestedGatewayId && !enabledGateways.some((g) => g.id === requestedGatewayId)) {
      throw new Error('Selected gateway unavailable. Choose an enabled gateway in Settings.');
    }
    if (!hasExplicitPrefixGateway && effectiveModel) {
      const currentTarget = requestedGatewayId
        ? enabledGateways.find((g) => g.id === requestedGatewayId)
        : undefined;
      const targetHasProbedMismatch =
        !currentTarget ||
        (Array.isArray(currentTarget.models) &&
          currentTarget.models.length > 0 &&
          !currentTarget.models.includes(effectiveModel));
      if (targetHasProbedMismatch) {
        const affinityGw = enabledGateways.find(
          (g) => Array.isArray(g.models) && g.models.includes(effectiveModel),
        );
        if (affinityGw) {
          requestedGatewayId = affinityGw.id;
        }
      }
    }

    const orderedGateways = requestedGatewayId
      ? hasExplicitPrefixGateway
        ? enabledGateways.filter((g) => g.id === requestedGatewayId)
        : [
            ...enabledGateways.filter((g) => g.id === requestedGatewayId),
            ...enabledGateways.filter((g) => g.id !== requestedGatewayId),
          ]
      : enabledGateways;

    const primaryGateway = requestedGatewayId
      ? enabledGateways.find((g) => g.id === requestedGatewayId)
      : orderedGateways[0];
    if (primaryGateway?.sessionKeys && !primaryGateway.apiKeys.length) {
      throw new Error('Session key missing. 请在模型接口中重新输入本次运行的密钥。');
    }
    const primaryIsLoopback = primaryGateway ? isLoopbackGatewayUrl(primaryGateway.baseUrl) : null;

    const attemptErrors: string[] = [];
    const wantStream = req.stream !== false;
    const formattedTools =
      Array.isArray(req.tools) && req.tools.length > 0
        ? req.tools.map((t) => formatOpenAiTool(t))
        : undefined;

    for (const ep of orderedGateways) {
      if (ep.sessionKeys && !ep.apiKeys.length) continue;
      if (ep.baseUrl === PLAYGROUND_BASE_URL) {
        // Never allow silent fallback to playground when caller explicitly asks for a real model
        if (effectiveModel && !effectiveModel.startsWith('omnikernel-playground')) {
          attemptErrors.push(
            `Skipped offline demo gateway "${ep.id}" for explicit model "${effectiveModel}"`,
          );
          continue;
        }
        const modelToUse = effectiveModel || ep.models?.[0] || PLAYGROUND_MODELS[0];
        const parsed = await completePlaygroundChat(req, ep.id, modelToUse, formattedTools);
        this.recordEndpointStatus(ep.id, 18, undefined);
        return parsed;
      }

      const isFallbackGateway = Boolean(requestedGatewayId && ep.id !== requestedGatewayId);
      if (isFallbackGateway && primaryIsLoopback !== null) {
        const epIsLoopback = isLoopbackGatewayUrl(ep.baseUrl);
        if (epIsLoopback !== primaryIsLoopback) {
          attemptErrors.push(
            `Skipped fallback gateway "${ep.id}": egress boundary mismatch (primary loopback=${primaryIsLoopback}, fallback loopback=${epIsLoopback})`,
          );
          continue;
        }
      }
      if (
        isFallbackGateway &&
        effectiveModel &&
        Array.isArray(ep.models) &&
        ep.models.length > 0 &&
        !ep.models.includes(effectiveModel)
      ) {
        attemptErrors.push(
          `Skipped fallback gateway "${ep.id}": model "${effectiveModel}" not in probed catalog`,
        );
        continue;
      }

      const modelToUse = effectiveModel || (isLoopbackGatewayUrl(ep.baseUrl) && ep.models?.find(chatCandidate)) || '';
      if (!modelToUse) {
        const reason = `No model configured for gateway "${ep.name}". Probe models or specify a model ID in Settings.`;
        attemptErrors.push(`${ep.id}: ${reason}`);
        this.recordEndpointStatus(ep.id, 1, reason);
        continue;
      }

      const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];

      const attempts = req.singleAttempt ? 1 : keys.length;
      for (let keyIndex = 0; keyIndex < attempts; keyIndex += 1) {
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const apiKey = keys[keyIndex] ?? '';
        const protocol = resolveEndpointProtocol(ep, apiKey);

        const official = ep.baseUrl === 'https://api.openai.com/v1';
        const responses = protocol === 'responses' ||
          (official && protocol === 'openai' && /^(?:gpt-6\b|.*-codex\b|codex-)/i.test(modelToUse));
        req.persistent?.checkDestination(ep, modelToUse, responses);
        const scope = ep.id + '/' + modelToUse + '/';
        let url: string;
        let headers: Record<string, string>;
        let payload: Record<string, unknown>;

        if (protocol === 'anthropic') {
          url = `${normalizeAnthropicBaseUrl(ep.baseUrl)}/messages`;
          headers = {
            'Content-Type': 'application/json',
            'anthropic-version': '2023-06-01',
          };
          if (apiKey) {
            headers['x-api-key'] = apiKey;
          }
          payload = buildAnthropicPayload(req, modelToUse, wantStream);
        } else {
          url = normalizeBaseUrl(ep.baseUrl) + (responses ? '/responses' : '/chat/completions');
          headers = {
            'Content-Type': 'application/json',
          };
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          payload = responses
            ? buildResponsesPayload(req, modelToUse, wantStream, formattedTools, scope)
            : buildOpenAiPayload(req, modelToUse, wantStream, formattedTools, official);
        }

        const startedAt = Date.now();
        let deliveredPartialOutput = false;
        let accepted = false;
        const wrappedOnDelta = req.onDelta
          ? (d: { text?: string; reasoning?: string }) => {
              if (d.text || d.reasoning) {
                deliveredPartialOutput = true;
              }
              req.onDelta!(d);
            }
          : undefined;

        try {
          const response = await fetch(url, {
            method: 'POST',
            redirect: 'error',
            headers,
            body: JSON.stringify(payload),
            signal: req.signal,
          });

          if (!response.ok) {
            const errBody = await response.text().catch(() => '');
            const reason = `${ep.id}#key${keyIndex + 1} HTTP ${response.status}` +
              (req.singleAttempt ? '' : ': ' + cleanError(errBody, keys).slice(0, 200));
            attemptErrors.push(reason);
            this.recordEndpointStatus(ep.id, Date.now() - startedAt, reason);

            if (
              response.status === 429 ||
              response.status === 408 ||
              response.status === 401 ||
              response.status === 403 ||
              response.status === 404 ||
              response.status >= 500
            ) {
              continue;
            }
            // A bad request stays bad with the next key.
            throw new InvalidGatewayRequest(reason);
          }

          accepted = true;
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          let parsed: CompleteChatResponse;

          if (responses) {
            parsed = await readResponses(response, modelToUse, ep.id, { ...req, onDelta: wrappedOnDelta }, scope, payload);
          } else if (protocol === 'anthropic') {
            if (!wantStream || contentType.includes('application/json')) {
              const json = (await response.json()) as Record<string, unknown>;
              parsed = parseAnthropicJsonCompletion(json, modelToUse, ep.id, wrappedOnDelta);
            } else {
              parsed = await parseAnthropicSseOrJsonStream(
                response,
                modelToUse,
                ep.id,
                wrappedOnDelta,
              );
            }
          } else if (!wantStream || contentType.includes('application/json')) {
            const json = (await response.json()) as Record<string, unknown>;
            parsed = parseOpenAiJsonCompletion(json, modelToUse, ep.id, wrappedOnDelta);
          } else {
            parsed = await parseOpenAiSseOrJsonStream(response, modelToUse, ep.id, wrappedOnDelta);
          }

          this.recordEndpointStatus(ep.id, Date.now() - startedAt, undefined);
          return parsed;
        } catch (error) {
          if (error instanceof InvalidGatewayRequest) throw error;
          if (accepted && !(error instanceof StreamInterruptedError)) {
            // The provider already accepted the request. A decoding failure is not
            // grounds to charge another key or to release the budget reservation.
            throw new StreamInterruptedError('Provider response could not be completed', {
              partialDelivered: deliveredPartialOutput, unknownUsage: true,
            });
          }
          if (req.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
            if (deliveredPartialOutput) {
              throw new StreamInterruptedError('Stream aborted after partial output delivery', {
                partialDelivered: true,
                unknownUsage: true,
              });
            }
            throw error;
          }
          // NEVER silently retry once stream started / interrupted or partial output was delivered!
          if (error instanceof StreamInterruptedError || deliveredPartialOutput) {
            const msg = cleanError(error instanceof Error ? error.message : String(error), keys);
            this.recordEndpointStatus(ep.id, Date.now() - startedAt, msg);
            if (error instanceof StreamInterruptedError) {
              throw error;
            }
            throw new StreamInterruptedError(msg, {
              partialDelivered: true,
              unknownUsage: true,
            });
          }
          const msg = cleanError(error instanceof Error ? error.message : String(error), keys);
          if (!attemptErrors.some((e) => e.endsWith(msg))) {
            attemptErrors.push(`${ep.id}#key${keyIndex + 1} ${msg}`);
          }
          this.recordEndpointStatus(ep.id, Date.now() - startedAt, msg);
          continue;
        }
      }
    }

    throw new Error(
      `All gateway attempts failed (${attemptErrors.length}): ${attemptErrors.join(' | ')}`,
    );
  }

  private recordEndpointStatus(gatewayId: string, latencyMs: number, lastError?: string): void {
    try {
      const current = this.getGateways();
      let changed = false;
      const next = current.map((ep) => {
        if (ep.id !== gatewayId) return ep;
        changed = true;
        const updated: GatewayEndpoint = {
          ...ep,
          latencyMs: Math.max(1, latencyMs),
        };
        if (lastError) {
          updated.lastError = lastError;
        } else {
          delete updated.lastError;
        }
        return updated;
      });
      if (changed) {
        this.saveGateways(next);
      }
    } catch {
      // Non-fatal metadata update
    }
  }
}
