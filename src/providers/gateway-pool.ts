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
export const PRICING_VERSION = '2026-12-w1';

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

export type CustomPricingMap = Record<
  string,
  { inputUsdPerMillion: number; outputUsdPerMillion: number; cachedInputUsdPerMillion?: number }
>;

export function resolveModelPricing(
  modelId: string,
  customPricing?: CustomPricingMap,
): ModelPricing {
  const trimmed = (modelId || '').trim();
  const lower = trimmed.toLowerCase();

  if (customPricing && trimmed && customPricing[trimmed]) {
    const c = customPricing[trimmed];
    const inMicro = Math.max(0, Math.round(c.inputUsdPerMillion * 1_000_000));
    const outMicro = Math.max(0, Math.round(c.outputUsdPerMillion * 1_000_000));
    const cachedMicro =
      typeof c.cachedInputUsdPerMillion === 'number'
        ? Math.max(0, Math.round(c.cachedInputUsdPerMillion * 1_000_000))
        : Math.round(inMicro * 0.1);
    return {
      known: true,
      pricingVersion: PRICING_VERSION,
      inputMicroPerMillion: inMicro,
      outputMicroPerMillion: outMicro,
      cachedInputMicroPerMillion: cachedMicro,
    };
  }

  let known = true;
  let inputUsd = 1.5;
  let outputUsd = 6.0;

  if (
    lower.includes('playground') ||
    lower.includes('ollama') ||
    lower.includes('local') ||
    lower.includes('llama')
  ) {
    inputUsd = 0;
    outputUsd = 0;
  } else if (lower.includes('opus')) {
    inputUsd = 15.0;
    outputUsd = 75.0;
  } else if (lower.includes('sonnet') || lower.includes('claude')) {
    inputUsd = 3.0;
    outputUsd = 15.0;
  } else if (lower.includes('haiku') || lower.includes('mini') || lower.includes('flash')) {
    inputUsd = 0.25;
    outputUsd = 1.0;
  } else if (
    lower.includes('gpt-4o') ||
    lower.includes('gpt-5') ||
    lower.includes('o3') ||
    lower.includes('o1')
  ) {
    inputUsd = 2.5;
    outputUsd = 10.0;
  } else if (lower.includes('deepseek') || lower.includes('qwen')) {
    inputUsd = 0.3;
    outputUsd = 1.2;
  } else if (lower.includes('gemini')) {
    inputUsd = 1.25;
    outputUsd = 5.0;
  } else {
    known = false;
  }

  const inputMicro = Math.round(inputUsd * 1_000_000);
  const outputMicro = Math.round(outputUsd * 1_000_000);
  return {
    known,
    pricingVersion: PRICING_VERSION,
    inputMicroPerMillion: inputMicro,
    outputMicroPerMillion: outputMicro,
    cachedInputMicroPerMillion: Math.round(inputMicro * 0.1),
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

function isLoopbackGatewayUrl(baseUrl: string): boolean {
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
  return url.trim().replace(/\/+$/, '');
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
  if (ep.protocol === 'anthropic' || ep.protocol === 'openai') {
    return ep.protocol;
  }
  const lowerUrl = (ep.baseUrl || '').toLowerCase();
  if (lowerUrl.includes('anthropic.com') || apiKey.trim().startsWith('sk-ant-')) {
    return 'anthropic';
  }
  return 'openai';
}

export class GatewayPool {
  private readonly db: OmniDatabase;
  private readonly config: AppConfig;

  constructor(db: OmniDatabase, config: AppConfig) {
    this.db = db;
    this.config = config;
    this.ensureSeeded();
  }

  private buildDefaultGateways(): GatewayEndpoint[] {
    const defaultKey = this.config.defaultApiKey?.trim() || 'sk-local-gateway';
    const primaryUrl = normalizeBaseUrl(this.config.defaultGatewayUrl || 'http://127.0.0.1:8317/v1');

    const gateways: GatewayEndpoint[] = [
      {
        id: 'default-8317',
        name: 'Local CLIProxyAPI (8317)',
        baseUrl: primaryUrl,
        apiKeys: [defaultKey],
        enabled: true,
        models: [],
      },
    ];

    const fallbacks = Array.isArray(this.config.fallbackGatewayUrls)
      ? this.config.fallbackGatewayUrls
      : [];

    fallbacks.forEach((rawUrl, index) => {
      const normalized = normalizeBaseUrl(rawUrl);
      if (!normalized) return;
      gateways.push({
        id: `fallback-${index + 1}`,
        name: `Fallback Gateway ${index + 1}`,
        baseUrl: normalized,
        apiKeys: [defaultKey],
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
      apiKeys: Array.isArray(ep.apiKeys) ? [...ep.apiKeys] : [],
      models: Array.isArray(ep.models) ? [...ep.models] : [],
    }));
  }

  saveGateways(gateways: GatewayEndpoint[]): GatewayEndpoint[] {
    const normalized: GatewayEndpoint[] = gateways.map((ep, idx) => ({
      id: ep.id?.trim() || `gateway-${idx + 1}`,
      name: ep.name?.trim() || ep.id?.trim() || `Gateway ${idx + 1}`,
      baseUrl: normalizeBaseUrl(ep.baseUrl || ''),
      ...(ep.protocol === 'anthropic' || ep.protocol === 'openai'
        ? { protocol: ep.protocol }
        : {}),
      apiKeys: Array.isArray(ep.apiKeys)
        ? ep.apiKeys.map((k) => k.trim()).filter((k) => k.length > 0)
        : [],
      enabled: Boolean(ep.enabled),
      models: Array.isArray(ep.models) ? [...ep.models] : [],
      ...(typeof ep.latencyMs === 'number' ? { latencyMs: ep.latencyMs } : {}),
      ...(ep.lastError ? { lastError: ep.lastError } : {}),
      ...(ep.ttlProvider === 'lmstudio' || ep.ttlProvider === 'ollama' || ep.ttlProvider === 'none'
        ? { ttlProvider: ep.ttlProvider }
        : {}),
      ...(typeof ep.defaultTtlSeconds === 'number' &&
      Number.isFinite(ep.defaultTtlSeconds) &&
      ep.defaultTtlSeconds >= 0
        ? { defaultTtlSeconds: Math.round(ep.defaultTtlSeconds) }
        : {}),
    }));
    this.db.setSetting(GATEWAYS_KV_KEY, normalized);
    return normalized;
  }

  async probeModels(): Promise<ProbeModelsResult> {
    const gateways = this.getGateways();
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
              headers,
              signal: AbortSignal.timeout(4000),
            });
            const latencyMs = Math.max(1, Date.now() - startedAt);
            if (!res.ok) {
              const errText = await res.text().catch(() => '');
              lastErr = `HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`;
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
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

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
            lastErr = error instanceof Error ? error.message : String(error);
          }
        }

        return {
          ...ep,
          lastError: lastErr || 'Failed to probe gateway',
        };
      }),
    );

    const saved = this.saveGateways(updated);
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
        key: this.config.defaultApiKey || 'sk-local-gateway',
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
      if (already) continue;
      try {
        const res = await fetch(`${normalized}/models`, {
          method: 'GET',
          headers: spec.key ? { Authorization: `Bearer ${spec.key}` } : {},
          signal: AbortSignal.timeout(700),
        });
        if (res.ok) {
          nextGateways.push({
            id: spec.id,
            name: spec.name,
            baseUrl: normalized,
            apiKeys: [spec.key],
            enabled: true,
            models: [],
          });
          discoveredProviders.push(spec.name);
        }
      } catch {
        // Not running locally; ignore cleanly
      }
    }

    if (discoveredProviders.length > 0) {
      this.saveGateways(nextGateways);
    }

    const probed = await this.probeModels();
    for (const ep of probed.endpoints) {
      if (!ep.lastError && ep.enabled && ep.models && ep.models.length > 0) {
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
    let hasExplicitPrefixGateway = false;

    // Support explicit "<gatewayId>/<modelId>" prefix ONLY when prefix matches a configured gateway id
    if (effectiveModel.includes('/')) {
      const slashIdx = effectiveModel.indexOf('/');
      const maybeGw = effectiveModel.slice(0, slashIdx);
      if (enabledGateways.some((g) => g.id === maybeGw)) {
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
    const primaryIsLoopback = primaryGateway ? isLoopbackGatewayUrl(primaryGateway.baseUrl) : null;

    const attemptErrors: string[] = [];
    const wantStream = req.stream !== false;
    const formattedTools =
      Array.isArray(req.tools) && req.tools.length > 0
        ? req.tools.map((t) => formatOpenAiTool(t))
        : undefined;

    for (const ep of orderedGateways) {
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

      const modelToUse = effectiveModel || ep.models?.[0] || '';
      if (!modelToUse) {
        const reason = `No model configured for gateway "${ep.name}". Probe models or specify a model ID in Settings.`;
        attemptErrors.push(`${ep.id}: ${reason}`);
        this.recordEndpointStatus(ep.id, 1, reason);
        continue;
      }

      const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];

      for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const apiKey = keys[keyIndex] ?? '';
        const protocol = resolveEndpointProtocol(ep, apiKey);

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
          url = `${normalizeBaseUrl(ep.baseUrl)}/chat/completions`;
          headers = {
            'Content-Type': 'application/json',
          };
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          payload = buildOpenAiPayload(req, modelToUse, wantStream, formattedTools);
        }

        const startedAt = Date.now();
        let deliveredPartialOutput = false;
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
            headers,
            body: JSON.stringify(payload),
            signal: req.signal,
          });

          if (!response.ok) {
            const errBody = await response.text().catch(() => '');
            const reason = `${ep.id}#key${keyIndex + 1} HTTP ${response.status}: ${errBody.slice(0, 200)}`;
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
            throw new Error(reason);
          }

          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          let parsed: CompleteChatResponse;

          if (protocol === 'anthropic') {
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
            const msg = error instanceof Error ? error.message : String(error);
            this.recordEndpointStatus(ep.id, Date.now() - startedAt, msg);
            if (error instanceof StreamInterruptedError) {
              throw error;
            }
            throw new StreamInterruptedError(msg, {
              partialDelivered: true,
              unknownUsage: true,
            });
          }
          const msg = error instanceof Error ? error.message : String(error);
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
        this.db.setSetting(GATEWAYS_KV_KEY, next);
      }
    } catch {
      // Non-fatal metadata update
    }
  }
}
