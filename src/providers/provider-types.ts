import type { AppLocale, ToolCall } from '../types.js';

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
  gatewayId?: string;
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
