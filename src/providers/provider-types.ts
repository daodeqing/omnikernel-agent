import type { AppLocale, ReasoningEffort, ToolCall } from '../types.js';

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

export interface CompleteChatRequest {
  model?: string;
  messages: ChatMessagePayload[];
  tools?: unknown[];
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  serviceTier?: 'fast' | 'default';
  reasoningSummary?: 'off' | 'auto';
  /** Kept in memory only for a single reasoning/tool loop. Never serialized to other providers. */
  responseContext?: Map<string, unknown[]>;
  persistent?: import('./persistent-turn.js').PersistentTurn;
  gatewayId?: string;
  /** A manually selected endpoint can rotate its own keys, but cannot change destinations. */
  pinGateway?: boolean;
  /** One explicitly requested connectivity check. No secondary keys or retries. */
  singleAttempt?: boolean;
  locale?: AppLocale;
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

export interface RawToolCallAccum {
  id: string;
  name: string;
  rawArguments: string;
  initialInput?: Record<string, unknown>;
}

export function extractMessageText(content: ChatMessagePayload['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part.type === 'text' ? part.text : `[image:${part.image_url.url.slice(0, 48)}]`))
      .join('\n');
  }
  return '';
}

export class StreamInterruptedError extends Error {
  readonly code = 'STREAM_INTERRUPTED';
  readonly partialDelivered: boolean;
  readonly unknownUsage: boolean;

  constructor(
    message: string,
    opts?: { partialDelivered?: boolean; unknownUsage?: boolean },
  ) {
    super(message);
    this.name = 'StreamInterruptedError';
    this.partialDelivered = Boolean(opts?.partialDelivered);
    this.unknownUsage = opts?.unknownUsage !== false;
  }
}

export class GatewayAttemptError extends Error {
  readonly code: string;
  readonly definitePreSend: boolean;
  readonly httpStatus?: number;

  constructor(
    message: string,
    opts?: { code?: string; definitePreSend?: boolean; httpStatus?: number },
  ) {
    super(message);
    this.name = 'GatewayAttemptError';
    this.code = opts?.code ?? 'GATEWAY_ERROR';
    this.definitePreSend = opts?.definitePreSend ?? true;
    this.httpStatus = opts?.httpStatus;
  }
}

export function safeParseToolArguments(raw: string): Record<string, unknown> {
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
