import type { AppConfig } from '../config.js';
import type { OmniDatabase } from '../storage/database.js';
import type { GatewayEndpoint, ToolCall, ToolDefinition } from '../types.js';

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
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
}

const GATEWAYS_KV_KEY = 'gateways';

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

  if (lower.includes('opus')) {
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
  } else if (lower.includes('ollama') || lower.includes('local') || lower.includes('llama')) {
    inputPerMillion = 0;
    outputPerMillion = 0;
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
        const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];
        let lastErr: string | undefined;

        for (const key of keys) {
          const startedAt = Date.now();
          try {
            const headers: Record<string, string> = {};
            if (key) {
              headers.Authorization = `Bearer ${key}`;
            }
            const res = await fetch(`${normalizeBaseUrl(ep.baseUrl)}/models`, {
              method: 'GET',
              headers,
              signal: AbortSignal.timeout(6000),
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

  async completeChat(req: CompleteChatRequest): Promise<CompleteChatResponse> {
    const allGateways = this.getGateways();
    const enabledGateways = allGateways.filter((g) => g.enabled && g.baseUrl.length > 0);
    if (enabledGateways.length === 0) {
      throw new Error('No enabled gateway endpoints configured');
    }

    let requestedGatewayId = req.gatewayId?.trim() || undefined;
    let effectiveModel = req.model?.trim() || '';

    // Support explicit "<gatewayId>/<modelId>" prefix ONLY when prefix matches a configured gateway id
    if (effectiveModel.includes('/')) {
      const slashIdx = effectiveModel.indexOf('/');
      const maybeGw = effectiveModel.slice(0, slashIdx);
      if (enabledGateways.some((g) => g.id === maybeGw)) {
        requestedGatewayId = requestedGatewayId || maybeGw;
        effectiveModel = effectiveModel.slice(slashIdx + 1);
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
      const keys = ep.apiKeys.length > 0 ? ep.apiKeys : [''];
      const modelToUse = effectiveModel || ep.models?.[0] || 'gpt-4o';

      for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
        if (req.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const apiKey = keys[keyIndex] ?? '';
        const url = `${normalizeBaseUrl(ep.baseUrl)}/chat/completions`;
        const payload: Record<string, unknown> = {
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

        const startedAt = Date.now();
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
          };
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }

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

          if (!wantStream || contentType.includes('application/json')) {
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
}
