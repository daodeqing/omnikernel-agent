import type { AppConfig } from '../config.js';
import type { OmniDatabase } from '../storage/database.js';
import type { GatewayEndpoint, GatewayProtocol, ToolCall, ToolDefinition } from '../types.js';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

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

export interface CompleteChatRequest {
  model?: string;
  messages: ChatMessagePayload[];
  tools?: unknown[];
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  gatewayId?: string;
  onDelta?: (d: { text?: string; reasoning?: string }) => void;
  signal?: AbortSignal;
}

export interface CompleteChatResponse {
  content: string;
  reasoningContent?: string;
  toolCalls: ToolCall[];
  modelUsed: string;
  gatewayId: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  finishReason?: string;
}

interface RawToolCallAccum {
  id: string;
  name: string;
  rawArguments: string;
  initialInput?: Record<string, unknown>;
}

const GATEWAYS_KV_KEY = 'gateways';

export const PLAYGROUND_BASE_URL = 'omnikernel://playground';
export const PLAYGROUND_MODELS = [
  'omnikernel-playground',
  'omnikernel-playground-fast',
  'omnikernel-playground-judge',
];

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
  const lower = (modelId || '').toLowerCase();
  let inputPerMillion = 1.5;
  let outputPerMillion = 6.0;

  if (
    lower.includes('playground') ||
    lower.includes('ollama') ||
    lower.includes('local') ||
    lower.includes('llama')
  ) {
    inputPerMillion = 0;
    outputPerMillion = 0;
  } else if (lower.includes('opus')) {
    inputPerMillion = 15.0;
    outputPerMillion = 75.0;
  } else if (lower.includes('sonnet') || lower.includes('claude')) {
    inputPerMillion = 3.0;
    outputPerMillion = 15.0;
  } else if (lower.includes('haiku') || lower.includes('mini') || lower.includes('flash')) {
    inputPerMillion = 0.25;
    outputPerMillion = 1.0;
  } else if (lower.includes('gpt-4o') || lower.includes('gpt-5') || lower.includes('o3') || lower.includes('o1')) {
    inputPerMillion = 2.5;
    outputPerMillion = 10.0;
  } else if (lower.includes('deepseek') || lower.includes('qwen')) {
    inputPerMillion = 0.3;
    outputPerMillion = 1.2;
  }

  const uncachedPrompt = Math.max(0, promptTokens - cachedTokens);
  const cachedPromptCost = (cachedTokens / 1_000_000) * (inputPerMillion * 0.1);
  const promptCost = (uncachedPrompt / 1_000_000) * inputPerMillion;
  const completionCost = (completionTokens / 1_000_000) * outputPerMillion;
  return Number((promptCost + cachedPromptCost + completionCost).toFixed(6));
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

function formatOpenAiTool(tool: unknown): unknown {
  if (!tool || typeof tool !== 'object') {
    return tool;
  }
  const obj = tool as Record<string, unknown>;
  if (obj.type === 'function' && obj.function) {
    return obj;
  }
  const def = tool as ToolDefinition;
  return {
    type: 'function',
    function: {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    },
  };
}

function formatAnthropicTool(tool: unknown): Record<string, unknown> | null {
  if (!tool || typeof tool !== 'object') {
    return null;
  }
  const obj = tool as Record<string, unknown>;
  if (obj.type === 'function' && obj.function && typeof obj.function === 'object') {
    const fn = obj.function as Record<string, unknown>;
    return {
      name: String(fn.name ?? ''),
      description: typeof fn.description === 'string' ? fn.description : '',
      input_schema:
        fn.parameters && typeof fn.parameters === 'object'
          ? fn.parameters
          : { type: 'object', properties: {} },
    };
  }
  if (typeof obj.name === 'string') {
    return {
      name: obj.name,
      description: typeof obj.description === 'string' ? obj.description : '',
      input_schema:
        obj.input_schema && typeof obj.input_schema === 'object'
          ? obj.input_schema
          : obj.parameters && typeof obj.parameters === 'object'
            ? obj.parameters
            : { type: 'object', properties: {} },
    };
  }
  return null;
}

function safeParseToolArguments(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { _raw: trimmed };
  }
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
      ? [
          ...enabledGateways.filter((g) => g.id === requestedGatewayId),
          ...enabledGateways.filter((g) => g.id !== requestedGatewayId),
        ]
      : enabledGateways;

    const attemptErrors: string[] = [];
    const wantStream = req.stream !== false;
    const formattedTools =
      Array.isArray(req.tools) && req.tools.length > 0
        ? req.tools.map((t) => formatOpenAiTool(t))
        : undefined;

    for (const ep of orderedGateways) {
      if (ep.baseUrl === PLAYGROUND_BASE_URL) {
        const modelToUse = effectiveModel || ep.models?.[0] || PLAYGROUND_MODELS[0];
        const parsed = await this.completePlaygroundChat(req, ep.id, modelToUse, formattedTools);
        this.recordEndpointStatus(ep.id, 18, undefined);
        return parsed;
      }

      const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];

      for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const apiKey = keys[keyIndex] ?? '';
        const protocol = resolveEndpointProtocol(ep, apiKey);
        const modelToUse =
          effectiveModel ||
          ep.models?.[0] ||
          (protocol === 'anthropic' ? 'claude-sonnet-4-20250514' : 'gpt-4o');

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
          payload = this.buildAnthropicPayload(req, modelToUse, wantStream);
        } else {
          url = `${normalizeBaseUrl(ep.baseUrl)}/chat/completions`;
          headers = {
            'Content-Type': 'application/json',
          };
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          payload = {
            model: modelToUse,
            messages: req.messages,
            stream: wantStream,
          };
          if (wantStream) {
            payload.stream_options = { include_usage: true };
          }
          if (formattedTools) {
            payload.tools = formattedTools;
          }
          if (typeof req.temperature === 'number') {
            payload.temperature = req.temperature;
          }
          if (typeof req.maxTokens === 'number') {
            payload.max_tokens = req.maxTokens;
          }
        }

        const startedAt = Date.now();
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
              parsed = this.parseAnthropicJsonCompletion(json, modelToUse, ep.id, req.onDelta);
            } else {
              parsed = await this.parseAnthropicSseOrJsonStream(
                response,
                modelToUse,
                ep.id,
                req.onDelta,
              );
            }
          } else if (!wantStream || contentType.includes('application/json')) {
            const json = (await response.json()) as Record<string, unknown>;
            parsed = this.parseJsonCompletion(json, modelToUse, ep.id, req.onDelta);
          } else {
            parsed = await this.parseSseOrJsonStream(response, modelToUse, ep.id, req.onDelta);
          }

          this.recordEndpointStatus(ep.id, Date.now() - startedAt, undefined);
          return parsed;
        } catch (error) {
          if (req.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
            throw error;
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

  private extractMessageText(content: ChatMessagePayload['content']): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part.type === 'text' ? part.text : `[image:${part.image_url.url.slice(0, 48)}]`))
        .join('\n');
    }
    return '';
  }

  private async completePlaygroundChat(
    req: CompleteChatRequest,
    gatewayId: string,
    modelUsed: string,
    formattedTools?: unknown[],
  ): Promise<CompleteChatResponse> {
    const sleep = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (req.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = setTimeout(resolve, ms);
        req.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });

    const streamChunks = async (text: string, thinking?: string) => {
      if (thinking && req.onDelta) {
        req.onDelta({ reasoning: thinking });
        await sleep(16);
      }
      const parts = text.match(/[\s\S]{1,24}/g) ?? [text];
      for (const piece of parts) {
        if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        req.onDelta?.({ text: piece });
        await sleep(14);
      }
    };

    const availableToolNames = new Set(
      (formattedTools ?? [])
        .map((t) => {
          const obj = t as Record<string, unknown>;
          const fn = obj.function as Record<string, unknown> | undefined;
          return typeof fn?.name === 'string' ? fn.name : typeof obj.name === 'string' ? obj.name : '';
        })
        .filter(Boolean),
    );

    const lastMsg = req.messages[req.messages.length - 1];
    const userMsgs = req.messages.filter((m) => m.role === 'user');
    const lastUserText = userMsgs.length > 0 ? this.extractMessageText(userMsgs[userMsgs.length - 1].content) : '';
    const sysText = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => this.extractMessageText(m.content))
      .join('\n');

    const promptTokens = Math.max(48, Math.ceil((sysText.length + lastUserText.length) / 3.5));

    // Handle structured orchestrator JSON tasks (Plan, Monitor Judge, Cross-Model /review)
    if (lastUserText.includes('winnerCandidateId') || sysText.includes('Monitor Judge')) {
      const jsonOut = JSON.stringify({
        winnerCandidateId: 'cand_1',
        summary: '自动裁判已完成对比评估：候选 A 结构更清晰、步骤可执行且引用准确。',
        scores: [
          {
            candidateId: 'cand_1',
            accuracy: 9,
            hallucinationRisk: 'low',
            codeQuality: 9,
            overallScore: 92,
            notes: '条理清晰，边界与验证条件完整。',
          },
          {
            candidateId: 'cand_2',
            accuracy: 8,
            hallucinationRisk: 'low',
            codeQuality: 8,
            overallScore: 84,
            notes: '表达简洁，部分验证细节略简化。',
          },
        ],
      });
      await streamChunks(jsonOut);
      return {
        content: jsonOut,
        toolCalls: [],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: Math.ceil(jsonOut.length / 3.5),
        cachedTokens: 0,
        finishReason: 'stop',
      };
    }

    if (lastUserText.includes('"verdict"') || sysText.includes('code reviewer')) {
      const reviewJson = JSON.stringify({
        verdict: 'comment',
        summary: '代码审查完成：核心改动结构稳健，建议补充边界输入校验与单元测试覆盖。',
        findings: [
          {
            severity: 'info',
            message: '建议在提交前确认新增文件的错误处理分支与回滚 Checkpoint 状态。',
            suggestion: '点击下方按钮发送修复或补充断言指令。',
          },
        ],
      });
      await streamChunks(reviewJson);
      return {
        content: reviewJson,
        toolCalls: [],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: Math.ceil(reviewJson.length / 3.5),
        cachedTokens: 0,
        finishReason: 'stop',
      };
    }

    if (sysText.includes('architect') && (sysText.includes('"steps"') || lastUserText.includes('"steps"'))) {
      const wantsEn = sysText.includes('clear English');
      const planJson = JSON.stringify(
        wantsEn
          ? {
              title: `Execution Plan: ${lastUserText.slice(0, 48)}`,
              summary: 'Step-by-step plan ready for inline review and execution.',
              steps: [
                {
                  id: 'step-1',
                  title: 'Inspect relevant modules and contracts',
                  description: 'Verify interfaces and workspace constraints before editing',
                },
                {
                  id: 'step-2',
                  title: 'Implement edits with file checkpoints',
                  description: 'Apply clean changes while preserving one-click undo snapshots',
                },
                {
                  id: 'step-3',
                  title: 'Verify diagnostics and preview output',
                  description: 'Confirm build checks pass cleanly',
                },
              ],
            }
          : {
              title: `实施方案：${lastUserText.slice(0, 40)}`,
              summary: '分步推进实施：先核对上下文边界，再完成改动与效果验证。',
              steps: [
                { id: 'step-1', title: '确认目标需求与模块边界', description: '检查相关文件与接口约定' },
                { id: 'step-2', title: '实施核心改动并保留快照', description: '创建文件快照以便随时一键撤销' },
                { id: 'step-3', title: '运行代码检查与效果确认', description: '确认构建通过与交互正常' },
              ],
            },
      );
      await streamChunks(planJson);
      return {
        content: planJson,
        toolCalls: [],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: Math.ceil(planJson.length / 3.5),
        cachedTokens: 0,
        finishReason: 'stop',
      };
    }

    // Handle post-tool follow-up step
    if (lastMsg?.role === 'tool') {
      const toolOut = this.extractMessageText(lastMsg.content);
      if (toolOut.includes('create_artifact') && availableToolNames.has('create_artifact') && !toolOut.includes('artifactId')) {
        const artifactHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>OmniKernel Interactive Canvas</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f14;color:#e6edf3;font-family:system-ui,sans-serif}.card{width:min(420px,90vw);padding:20px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:#141821;box-shadow:0 20px 50px rgba(0,0,0,.45)}h1{margin:0 0 8px;font-size:18px;color:#58a6ff}p{margin:0 0 14px;font-size:13px;color:#8b949e}button{padding:8px 14px;border-radius:8px;border:1px solid #58a6ff;background:rgba(88,166,255,.16);color:#e6edf3;cursor:pointer;font-weight:600}.score{font-size:28px;font-weight:700;margin:12px 0;font-variant-numeric:tabular-nums}</style></head><body><div class="card"><h1>交互微应用预览画布</h1><p>已在安全沙盒中实时渲染。点击下方按钮测试交互状态：</p><div class="score" id="count">0</div><button id="btn">触发脉冲 +1</button></div><script>let n=0;const c=document.getElementById('count');document.getElementById('btn').onclick=()=>{n+=1;c.textContent=String(n);};</script></body></html>`;
        const callArgs = JSON.stringify({
          title: 'Interactive Pulse Card',
          category: 'web',
          stepCaption: '交互沙盒演示画布',
          html: artifactHtml,
        });
        return {
          content: '',
          reasoningContent: '已按需启用画布工具，正在生成交互式预览页面...',
          toolCalls: [
            {
              id: `pg_art_${Date.now().toString(36)}`,
              name: 'create_artifact',
              arguments: JSON.parse(callArgs),
              rawArguments: callArgs,
            },
          ],
          modelUsed,
          gatewayId,
          promptTokens,
          completionTokens: 48,
          cachedTokens: 0,
          finishReason: 'tool_calls',
        };
      }

      const summary = '操作已执行完成，结果已更新至当前工作区与右侧检视面板。';
      await streamChunks(summary, '整理执行结果并生成简洁结论...');
      return {
        content: summary,
        reasoningContent: '整理执行结果并生成简洁结论...',
        toolCalls: [],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: Math.ceil(summary.length / 3.5),
        cachedTokens: 16,
        finishReason: 'stop',
      };
    }

    const lowerPrompt = lastUserText.toLowerCase();

    // Trigger real SafetyGuard approval banner when requested
    if (lowerPrompt.includes('rm -rf') || lowerPrompt.includes('危险') || lowerPrompt.includes('审批')) {
      const cmdArgs = JSON.stringify({ command: 'rm -rf /tmp/omnikernel-playground-demo' });
      return {
        content: '',
        reasoningContent: '检测到需要安全拦截确认的高风险命令，已转入审批队列...',
        toolCalls: [
          {
            id: `pg_shell_${Date.now().toString(36)}`,
            name: 'run_shell',
            arguments: { command: 'rm -rf /tmp/omnikernel-playground-demo' },
            rawArguments: cmdArgs,
          },
        ],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: 28,
        cachedTokens: 0,
        finishReason: 'tool_calls',
      };
    }

    // Trigger Visual Sandbox Artifact creation (via on-demand create_artifact)
    if (
      lowerPrompt.includes('网站') ||
      lowerPrompt.includes('小游戏') ||
      lowerPrompt.includes('海报') ||
      lowerPrompt.includes('画布') ||
      lowerPrompt.includes('create_artifact') ||
      lowerPrompt.includes('交互')
    ) {
      if (!availableToolNames.has('create_artifact') && availableToolNames.has('tool_search')) {
        const searchArgs = JSON.stringify({ query: 'create_artifact', limit: 3 });
        return {
          content: '',
          reasoningContent: '按需检索并加载画布生成工具...',
          toolCalls: [
            {
              id: `pg_search_${Date.now().toString(36)}`,
              name: 'tool_search',
              arguments: { query: 'create_artifact', limit: 3 },
              rawArguments: searchArgs,
            },
          ],
          modelUsed,
          gatewayId,
          promptTokens,
          completionTokens: 24,
          cachedTokens: 0,
          finishReason: 'tool_calls',
        };
      }
    }

    // Trigger real Workspace Checkpoint & Diff when requested
    if (lowerPrompt.includes('checkpoint') || lowerPrompt.includes('diff') || lowerPrompt.includes('写文件')) {
      const writeArgs = JSON.stringify({
        path: 'playground-demo.md',
        content: `# 演示文档\n\nGenerated at ${new Date().toISOString()}\nPrompt: ${lastUserText.slice(0, 120)}\n`,
      });
      return {
        content: '',
        reasoningContent: '在工作区内写入演示文件并保存回滚快照...',
        toolCalls: [
          {
            id: `pg_write_${Date.now().toString(36)}`,
            name: 'write_file',
            arguments: JSON.parse(writeArgs),
            rawArguments: writeArgs,
          },
        ],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: 32,
        cachedTokens: 0,
        finishReason: 'tool_calls',
      };
    }

    const displayPrompt =
      lastUserText
        .split(/\r?\n/)[0]
        ?.replace(/\*\*+/g, '')
        .trim()
        .slice(0, 120) || '空指令';
    const hasAttachedContext = lastUserText.includes('--- Attached File:') || lastUserText.includes('[附件:');
    const reply = [
      `### 本地离线演练回复 (\`${modelUsed}\`)`,
      '',
      `已收到请求：**${displayPrompt}**`,
      ...(hasAttachedContext ? ['', '- **附件解析**：已读取随消息附带的本地文件或图片上下文。'] : []),
      '',
      '- **当前状态**：正处于零费用离线模拟模式，可用于本地交互体验。接入真实模型后即可处理实际代码工程任务。',
      '- **试试以下指令**：',
      '  1. 发送「**做一个交互网站画布**」体验右侧实时预览画布与截屏对比；',
      '  2. 发送「**写文件测试 Diff**」体验代码变更对比与一键撤销；',
      '  3. 发送「**测试危险命令 rm -rf**」体验高危操作安全拦截确认；',
      '  4. 点击顶部设置图标接入本地模型服务或配置 API 密钥。',
    ].join('\n');

    await streamChunks(reply, '分析指令并组织简洁响应...');
    return {
      content: reply,
      reasoningContent: '分析指令并组织简洁响应...',
      toolCalls: [],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: Math.ceil(reply.length / 3.5),
      cachedTokens: 24,
      finishReason: 'stop',
    };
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

  private parseJsonCompletion(
    data: Record<string, unknown>,
    fallbackModel: string,
    gatewayId: string,
    onDelta?: (d: { text?: string; reasoning?: string }) => void,
  ): CompleteChatResponse {
    const modelUsed = typeof data.model === 'string' && data.model ? data.model : fallbackModel;
    const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
    const choice = choices[0] ?? {};
    const message = (choice.message as Record<string, unknown> | undefined) ?? {};

    const content = typeof message.content === 'string' ? message.content : '';
    const reasoningRaw =
      typeof message.reasoning_content === 'string'
        ? message.reasoning_content
        : typeof message.reasoning === 'string'
          ? message.reasoning
          : '';

    if (reasoningRaw && onDelta) {
      onDelta({ reasoning: reasoningRaw });
    }
    if (content && onDelta) {
      onDelta({ text: content });
    }

    const rawToolCalls = Array.isArray(message.tool_calls)
      ? (message.tool_calls as Array<Record<string, unknown>>)
      : [];
    const toolCalls: ToolCall[] = rawToolCalls.map((tc, idx) => {
      const fn = (tc.function as Record<string, unknown> | undefined) ?? {};
      const rawArgs = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
      return {
        id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${idx + 1}`,
        name: typeof fn.name === 'string' ? fn.name : '',
        arguments: safeParseToolArguments(rawArgs),
        rawArguments: rawArgs,
      };
    });

    const usage = (data.usage as Record<string, unknown> | undefined) ?? {};
    const promptDetails = (usage.prompt_tokens_details as Record<string, unknown> | undefined) ?? {};
    const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0;
    const completionTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;
    const cachedTokens =
      typeof promptDetails.cached_tokens === 'number'
        ? promptDetails.cached_tokens
        : typeof usage.cached_tokens === 'number'
          ? usage.cached_tokens
          : 0;
    const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined;

    return {
      content,
      ...(reasoningRaw ? { reasoningContent: reasoningRaw } : {}),
      toolCalls,
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens,
      cachedTokens,
      ...(finishReason ? { finishReason } : {}),
    };
  }

  private async parseSseOrJsonStream(
    response: Response,
    fallbackModel: string,
    gatewayId: string,
    onDelta?: (d: { text?: string; reasoning?: string }) => void,
  ): Promise<CompleteChatResponse> {
    if (!response.body) {
      const text = await response.text();
      if (text.trim().startsWith('{')) {
        return this.parseJsonCompletion(
          JSON.parse(text) as Record<string, unknown>,
          fallbackModel,
          gatewayId,
          onDelta,
        );
      }
      return {
        content: text,
        toolCalls: [],
        modelUsed: fallbackModel,
        gatewayId,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let rawNonSseBody = '';
    let detectedJson = false;
    let sawSseLine = false;

    let content = '';
    let reasoningContent = '';
    let modelUsed = fallbackModel;
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;
    let finishReason: string | undefined;
    const toolAccum = new Map<number, RawToolCallAccum>();

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim();
      if (!line) return false;

      if (!sawSseLine && !line.startsWith('data:') && !line.startsWith(':') && !line.startsWith('event:') && line.startsWith('{')) {
        detectedJson = true;
        return false;
      }

      if (line.startsWith(':') || line.startsWith('event:') || line.startsWith('id:') || line.startsWith('retry:')) {
        sawSseLine = true;
        return false;
      }

      if (!line.startsWith('data:')) {
        return false;
      }

      sawSseLine = true;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return false;
      if (dataStr === '[DONE]') {
        return true;
      }

      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return false;
      }

      if (typeof chunk.model === 'string' && chunk.model) {
        modelUsed = chunk.model;
      }

      if (chunk.usage && typeof chunk.usage === 'object') {
        const usage = chunk.usage as Record<string, unknown>;
        const details = (usage.prompt_tokens_details as Record<string, unknown> | undefined) ?? {};
        if (typeof usage.prompt_tokens === 'number') promptTokens = usage.prompt_tokens;
        if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
        if (typeof details.cached_tokens === 'number') {
          cachedTokens = details.cached_tokens;
        } else if (typeof usage.cached_tokens === 'number') {
          cachedTokens = usage.cached_tokens;
        }
      }

      const choices = Array.isArray(chunk.choices)
        ? (chunk.choices as Array<Record<string, unknown>>)
        : [];
      const choice = choices[0];
      if (!choice) return false;

      if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = (choice.delta as Record<string, unknown> | undefined) ??
        (choice.message as Record<string, unknown> | undefined);
      if (!delta) return false;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        onDelta?.({ text: delta.content });
      }

      const reasoningPiece =
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';
      if (reasoningPiece.length > 0) {
        reasoningContent += reasoningPiece;
        onDelta?.({ reasoning: reasoningPiece });
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const rawTc of delta.tool_calls as Array<Record<string, unknown>>) {
          const idx = typeof rawTc.index === 'number' ? rawTc.index : 0;
          const existing = toolAccum.get(idx) ?? {
            id: typeof rawTc.id === 'string' && rawTc.id ? rawTc.id : `call_${idx + 1}`,
            name: '',
            rawArguments: '',
          };
          if (typeof rawTc.id === 'string' && rawTc.id) {
            existing.id = rawTc.id;
          }
          const fn = (rawTc.function as Record<string, unknown> | undefined) ?? {};
          if (typeof fn.name === 'string' && fn.name) {
            existing.name += fn.name;
          }
          if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
            existing.rawArguments += fn.arguments;
          }
          toolAccum.set(idx, existing);
        }
      }

      return false;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          const tail = decoder.decode();
          if (tail) {
            rawNonSseBody += tail;
            lineBuffer += tail;
          }
          break;
        }
        const chunkText = decoder.decode(value, { stream: true });
        rawNonSseBody += chunkText;
        lineBuffer += chunkText;

        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        let finished = false;
        for (const line of lines) {
          if (processLine(line)) {
            finished = true;
            break;
          }
          if (detectedJson) {
            break;
          }
        }
        if (finished) {
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (detectedJson && !sawSseLine) {
      const json = JSON.parse(rawNonSseBody.trim()) as Record<string, unknown>;
      return this.parseJsonCompletion(json, fallbackModel, gatewayId, onDelta);
    }

    if (lineBuffer.trim()) {
      processLine(lineBuffer);
    }

    const toolCalls: ToolCall[] = [...toolAccum.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, acc]) => ({
        id: acc.id,
        name: acc.name,
        arguments: safeParseToolArguments(acc.rawArguments),
        rawArguments: acc.rawArguments,
      }));

    return {
      content,
      ...(reasoningContent ? { reasoningContent } : {}),
      toolCalls,
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens,
      cachedTokens,
      ...(finishReason ? { finishReason } : {}),
    };
  }

  private buildAnthropicPayload(
    req: CompleteChatRequest,
    model: string,
    wantStream: boolean,
  ): Record<string, unknown> {
    const systemParts: string[] = [];
    const anthropicMessages: Array<{
      role: 'user' | 'assistant';
      content: Array<Record<string, unknown>>;
    }> = [];

    const appendMessageBlocks = (
      role: 'user' | 'assistant',
      blocks: Array<Record<string, unknown>>,
    ) => {
      if (blocks.length === 0) return;
      const last = anthropicMessages[anthropicMessages.length - 1];
      if (last && last.role === role) {
        last.content.push(...blocks);
      } else {
        anthropicMessages.push({ role, content: [...blocks] });
      }
    };

    const convertContentParts = (parts: ChatContentPart[]): Array<Record<string, unknown>> => {
      const blocks: Array<Record<string, unknown>> = [];
      for (const part of parts) {
        if (part.type === 'text') {
          if (part.text) {
            blocks.push({ type: 'text', text: part.text });
          }
        } else if (part.type === 'image_url') {
          const imgUrl = part.image_url?.url || '';
          const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(imgUrl);
          if (dataMatch) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: dataMatch[1].trim(),
                data: dataMatch[2].replace(/\s+/g, ''),
              },
            });
          } else if (/^https?:\/\//i.test(imgUrl)) {
            blocks.push({
              type: 'image',
              source: {
                type: 'url',
                url: imgUrl,
              },
            });
          }
        }
      }
      return blocks;
    };

    for (const msg of req.messages) {
      if (msg.role === 'system') {
        const sysText =
          typeof msg.content === 'string' ? msg.content : this.extractMessageText(msg.content);
        if (sysText.trim()) {
          systemParts.push(sysText.trim());
        }
        continue;
      }

      if (msg.role === 'user') {
        if (typeof msg.content === 'string') {
          appendMessageBlocks('user', [{ type: 'text', text: msg.content || ' ' }]);
        } else if (Array.isArray(msg.content)) {
          const blocks = convertContentParts(msg.content);
          appendMessageBlocks('user', blocks.length > 0 ? blocks : [{ type: 'text', text: ' ' }]);
        }
        continue;
      }

      if (msg.role === 'assistant') {
        const blocks: Array<Record<string, unknown>> = [];
        if (typeof msg.content === 'string' && msg.content.length > 0) {
          blocks.push({ type: 'text', text: msg.content });
        } else if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part.type === 'text' && part.text) {
              blocks.push({ type: 'text', text: part.text });
            }
          }
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.function.name,
              input: safeParseToolArguments(tc.function.arguments),
            });
          }
        }
        appendMessageBlocks('assistant', blocks);
        continue;
      }

      if (msg.role === 'tool') {
        const toolOut =
          typeof msg.content === 'string' ? msg.content : this.extractMessageText(msg.content);
        appendMessageBlocks('user', [
          {
            type: 'tool_result',
            tool_use_id: msg.tool_call_id || 'tool_call',
            content: toolOut,
          },
        ]);
      }
    }

    if (anthropicMessages.length === 0) {
      anthropicMessages.push({
        role: 'user',
        content: [{ type: 'text', text: ' ' }],
      });
    }

    const anthropicTools =
      Array.isArray(req.tools) && req.tools.length > 0
        ? req.tools
            .map((t) => formatAnthropicTool(t))
            .filter((t): t is Record<string, unknown> => Boolean(t && t.name))
        : undefined;

    const payload: Record<string, unknown> = {
      model,
      max_tokens: typeof req.maxTokens === 'number' ? req.maxTokens : 4096,
      messages: anthropicMessages,
      stream: wantStream,
    };

    const systemPrompt = systemParts.join('\n\n');
    if (systemPrompt) {
      payload.system = systemPrompt;
    }
    if (anthropicTools && anthropicTools.length > 0) {
      payload.tools = anthropicTools;
    }
    if (typeof req.temperature === 'number') {
      payload.temperature = req.temperature;
    }

    return payload;
  }

  private parseAnthropicJsonCompletion(
    data: Record<string, unknown>,
    fallbackModel: string,
    gatewayId: string,
    onDelta?: (d: { text?: string; reasoning?: string }) => void,
  ): CompleteChatResponse {
    const modelUsed = typeof data.model === 'string' && data.model ? data.model : fallbackModel;
    const blocks = Array.isArray(data.content)
      ? (data.content as Array<Record<string, unknown>>)
      : [];

    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    const toolCalls: ToolCall[] = [];

    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text);
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        thinkingParts.push(block.thinking);
      } else if (block.type === 'tool_use') {
        const args =
          block.input && typeof block.input === 'object' && !Array.isArray(block.input)
            ? (block.input as Record<string, unknown>)
            : {};
        const rawArguments = JSON.stringify(args);
        toolCalls.push({
          id:
            typeof block.id === 'string' && block.id
              ? block.id
              : `toolu_${toolCalls.length + 1}`,
          name: typeof block.name === 'string' ? block.name : '',
          arguments: args,
          rawArguments,
        });
      }
    }

    const content = textParts.join('');
    const reasoningRaw = thinkingParts.join('');

    if (reasoningRaw && onDelta) {
      onDelta({ reasoning: reasoningRaw });
    }
    if (content && onDelta) {
      onDelta({ text: content });
    }

    const usage = (data.usage as Record<string, unknown> | undefined) ?? {};
    const baseIn = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
    const cacheRead =
      typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0;
    const cacheCreate =
      typeof usage.cache_creation_input_tokens === 'number'
        ? usage.cache_creation_input_tokens
        : 0;
    const promptTokens = baseIn + cacheRead + cacheCreate;
    const completionTokens = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
    const cachedTokens = cacheRead;

    const rawStop = typeof data.stop_reason === 'string' ? data.stop_reason : undefined;
    const finishReason =
      rawStop === 'tool_use' ? 'tool_calls' : rawStop === 'end_turn' ? 'stop' : rawStop;

    return {
      content,
      ...(reasoningRaw ? { reasoningContent: reasoningRaw } : {}),
      toolCalls,
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens,
      cachedTokens,
      ...(finishReason ? { finishReason } : {}),
    };
  }

  private async parseAnthropicSseOrJsonStream(
    response: Response,
    fallbackModel: string,
    gatewayId: string,
    onDelta?: (d: { text?: string; reasoning?: string }) => void,
  ): Promise<CompleteChatResponse> {
    if (!response.body) {
      const text = await response.text();
      if (text.trim().startsWith('{')) {
        return this.parseAnthropicJsonCompletion(
          JSON.parse(text) as Record<string, unknown>,
          fallbackModel,
          gatewayId,
          onDelta,
        );
      }
      return {
        content: text,
        toolCalls: [],
        modelUsed: fallbackModel,
        gatewayId,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let rawNonSseBody = '';
    let detectedJson = false;
    let sawSseLine = false;
    let currentEventName = '';

    let content = '';
    let reasoningContent = '';
    let modelUsed = fallbackModel;
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;
    let finishReason: string | undefined;
    const toolAccum = new Map<number, RawToolCallAccum>();

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim();
      if (!line) {
        currentEventName = '';
        return false;
      }

      if (
        !sawSseLine &&
        !line.startsWith('data:') &&
        !line.startsWith(':') &&
        !line.startsWith('event:') &&
        line.startsWith('{')
      ) {
        detectedJson = true;
        return false;
      }

      if (line.startsWith('event:')) {
        sawSseLine = true;
        currentEventName = line.slice(6).trim();
        return false;
      }

      if (line.startsWith(':') || line.startsWith('id:') || line.startsWith('retry:')) {
        sawSseLine = true;
        return false;
      }

      if (!line.startsWith('data:')) {
        return false;
      }

      sawSseLine = true;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return false;
      if (dataStr === '[DONE]') {
        return true;
      }

      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return false;
      }

      const eventType =
        (typeof chunk.type === 'string' && chunk.type ? chunk.type : currentEventName) || '';
      currentEventName = '';

      if (eventType === 'ping' || eventType === 'content_block_stop') {
        return false;
      }

      if (eventType === 'error') {
        const errObj = (chunk.error as Record<string, unknown> | undefined) ?? chunk;
        const msg =
          typeof errObj.message === 'string' ? errObj.message : JSON.stringify(errObj);
        throw new Error(`Anthropic stream error: ${msg}`);
      }

      if (eventType === 'message_start') {
        const message = (chunk.message as Record<string, unknown> | undefined) ?? {};
        if (typeof message.model === 'string' && message.model) {
          modelUsed = message.model;
        }
        if (message.usage && typeof message.usage === 'object') {
          const u = message.usage as Record<string, unknown>;
          const baseIn = typeof u.input_tokens === 'number' ? u.input_tokens : 0;
          const cacheRead =
            typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : 0;
          const cacheCreate =
            typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0;
          promptTokens = baseIn + cacheRead + cacheCreate;
          cachedTokens = cacheRead;
          if (typeof u.output_tokens === 'number') {
            completionTokens = u.output_tokens;
          }
        }
        return false;
      }

      if (eventType === 'content_block_start') {
        const index = typeof chunk.index === 'number' ? chunk.index : 0;
        const block = chunk.content_block as Record<string, unknown> | undefined;
        if (!block || typeof block !== 'object') return false;

        if (block.type === 'tool_use') {
          const initialInput =
            block.input &&
            typeof block.input === 'object' &&
            !Array.isArray(block.input) &&
            Object.keys(block.input as Record<string, unknown>).length > 0
              ? (block.input as Record<string, unknown>)
              : undefined;
          toolAccum.set(index, {
            id: typeof block.id === 'string' && block.id ? block.id : `toolu_${index + 1}`,
            name: typeof block.name === 'string' ? block.name : '',
            rawArguments: '',
            ...(initialInput ? { initialInput } : {}),
          });
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          content += block.text;
          onDelta?.({ text: block.text });
        } else if (
          block.type === 'thinking' &&
          typeof block.thinking === 'string' &&
          block.thinking.length > 0
        ) {
          reasoningContent += block.thinking;
          onDelta?.({ reasoning: block.thinking });
        }
        return false;
      }

      if (eventType === 'content_block_delta') {
        const index = typeof chunk.index === 'number' ? chunk.index : 0;
        const delta = chunk.delta as Record<string, unknown> | undefined;
        if (!delta || typeof delta !== 'object') return false;

        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
          content += delta.text;
          onDelta?.({ text: delta.text });
        } else if (
          delta.type === 'thinking_delta' &&
          typeof delta.thinking === 'string' &&
          delta.thinking.length > 0
        ) {
          reasoningContent += delta.thinking;
          onDelta?.({ reasoning: delta.thinking });
        } else if (
          delta.type === 'input_json_delta' &&
          typeof delta.partial_json === 'string'
        ) {
          const existing = toolAccum.get(index) ?? {
            id: `toolu_${index + 1}`,
            name: '',
            rawArguments: '',
          };
          existing.rawArguments += delta.partial_json;
          toolAccum.set(index, existing);
        }
        return false;
      }

      if (eventType === 'message_delta') {
        const delta = chunk.delta as Record<string, unknown> | undefined;
        if (delta && typeof delta.stop_reason === 'string' && delta.stop_reason) {
          finishReason =
            delta.stop_reason === 'tool_use'
              ? 'tool_calls'
              : delta.stop_reason === 'end_turn'
                ? 'stop'
                : delta.stop_reason;
        }
        if (chunk.usage && typeof chunk.usage === 'object') {
          const u = chunk.usage as Record<string, unknown>;
          if (typeof u.output_tokens === 'number') {
            completionTokens = u.output_tokens;
          }
          if (typeof u.input_tokens === 'number' && u.input_tokens > 0) {
            const cacheRead =
              typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : cachedTokens;
            const cacheCreate =
              typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0;
            promptTokens = u.input_tokens + cacheRead + cacheCreate;
            cachedTokens = cacheRead;
          }
        }
        return false;
      }

      if (eventType === 'message_stop') {
        return true;
      }

      return false;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          const tail = decoder.decode();
          if (tail) {
            rawNonSseBody += tail;
            lineBuffer += tail;
          }
          break;
        }
        const chunkText = decoder.decode(value, { stream: true });
        rawNonSseBody += chunkText;
        lineBuffer += chunkText;

        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        let finished = false;
        for (const line of lines) {
          if (processLine(line)) {
            finished = true;
            break;
          }
          if (detectedJson) {
            break;
          }
        }
        if (finished) {
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (detectedJson && !sawSseLine) {
      const json = JSON.parse(rawNonSseBody.trim()) as Record<string, unknown>;
      return this.parseAnthropicJsonCompletion(json, fallbackModel, gatewayId, onDelta);
    }

    if (lineBuffer.trim()) {
      processLine(lineBuffer);
    }

    const toolCalls: ToolCall[] = [...toolAccum.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, acc]) => {
        if (!acc.rawArguments.trim() && acc.initialInput) {
          return {
            id: acc.id,
            name: acc.name,
            arguments: acc.initialInput,
            rawArguments: JSON.stringify(acc.initialInput),
          };
        }
        return {
          id: acc.id,
          name: acc.name,
          arguments: safeParseToolArguments(acc.rawArguments),
          rawArguments: acc.rawArguments,
        };
      });

    return {
      content,
      ...(reasoningContent ? { reasoningContent } : {}),
      toolCalls,
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens,
      cachedTokens,
      ...(finishReason ? { finishReason } : {}),
    };
  }
}
