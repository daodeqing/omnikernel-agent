import { supportsReasoningEffort } from '../conversation-preferences.js';
import type { ToolCall, ToolDefinition } from '../types.js';
import {
  type CompleteChatRequest,
  type CompleteChatResponse,
  type RawToolCallAccum,
  StreamInterruptedError,
  safeParseToolArguments,
} from './provider-types.js';

export function formatOpenAiTool(tool: unknown): unknown {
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

export function buildOpenAiPayload(
  req: CompleteChatRequest,
  model: string,
  wantStream: boolean,
  formattedTools?: unknown[],
  official = false,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model,
    messages: req.messages,
    stream: wantStream,
  };
  if (wantStream) {
    payload.stream_options = { include_usage: true };
  }
  if (formattedTools) {
    payload.tools = formattedTools;
  }
  const reasoning = supportsReasoningEffort(model);
  if (req.serviceTier) payload.service_tier = req.serviceTier;
  if (req.reasoningEffort && supportsReasoningEffort(model, req.reasoningEffort)) {
    payload.reasoning_effort = req.reasoningEffort;
  }
  if (typeof req.temperature === 'number' && !reasoning) {
    payload.temperature = req.temperature;
  }
  if (typeof req.maxTokens === 'number') {
    payload[official || reasoning ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens;
  }
  return payload;
}

export function parseOpenAiJsonCompletion(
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

export async function parseOpenAiSseOrJsonStream(
  response: Response,
  fallbackModel: string,
  gatewayId: string,
  onDelta?: (d: { text?: string; reasoning?: string }) => void,
): Promise<CompleteChatResponse> {
  if (!response.body) {
    const text = await response.text();
    if (text.trim().startsWith('{')) {
      return parseOpenAiJsonCompletion(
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
  let sawDoneMarker = false;
  let sawAnyDelta = false;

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
      sawDoneMarker = true;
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
      sawAnyDelta = true;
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
      sawAnyDelta = true;
      onDelta?.({ reasoning: reasoningPiece });
    }

    if (Array.isArray(delta.tool_calls)) {
      sawAnyDelta = true;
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
  } catch (err) {
    if (err instanceof StreamInterruptedError) {
      throw err;
    }
    throw new StreamInterruptedError(
      `OpenAI SSE stream read interrupted: ${err instanceof Error ? err.message : String(err)}`,
      {
        partialDelivered: sawAnyDelta,
        unknownUsage: promptTokens === 0 && completionTokens === 0,
      },
    );
  } finally {
    reader.releaseLock();
  }

  if (detectedJson && !sawSseLine) {
    const json = JSON.parse(rawNonSseBody.trim()) as Record<string, unknown>;
    return parseOpenAiJsonCompletion(json, fallbackModel, gatewayId, onDelta);
  }

  if (lineBuffer.trim()) {
    processLine(lineBuffer);
  }

  if (sawSseLine && !sawDoneMarker && !finishReason) {
    throw new StreamInterruptedError(
      'OpenAI SSE stream closed before [DONE] or finish_reason',
      {
        partialDelivered: sawAnyDelta,
        unknownUsage: promptTokens === 0 && completionTokens === 0,
      },
    );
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
