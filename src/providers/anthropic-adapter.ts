import type { ToolCall } from '../types.js';
import {
  type ChatContentPart,
  type CompleteChatRequest,
  type CompleteChatResponse,
  type RawToolCallAccum,
  StreamInterruptedError,
  extractMessageText,
  safeParseToolArguments,
} from './provider-types.js';

export function formatAnthropicTool(tool: unknown): Record<string, unknown> | null {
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

export function buildAnthropicPayload(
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
        typeof msg.content === 'string' ? msg.content : extractMessageText(msg.content);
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
        typeof msg.content === 'string' ? msg.content : extractMessageText(msg.content);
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

  // Prompt Caching breakpoint: cache stable prior conversation prefix on penultimate turn
  if (anthropicMessages.length >= 2) {
    const penultimate = anthropicMessages[anthropicMessages.length - 2];
    if (penultimate && penultimate.content.length > 0) {
      const lastBlockIdx = penultimate.content.length - 1;
      penultimate.content[lastBlockIdx] = {
        ...penultimate.content[lastBlockIdx],
        cache_control: { type: 'ephemeral' },
      };
    }
  }

  const anthropicTools =
    Array.isArray(req.tools) && req.tools.length > 0
      ? req.tools
          .map((t) => formatAnthropicTool(t))
          .filter((t): t is Record<string, unknown> => Boolean(t && t.name))
      : undefined;

  if (anthropicTools && anthropicTools.length > 0) {
    const lastIdx = anthropicTools.length - 1;
    anthropicTools[lastIdx] = {
      ...anthropicTools[lastIdx],
      cache_control: { type: 'ephemeral' },
    };
  }

  const payload: Record<string, unknown> = {
    model,
    max_tokens: typeof req.maxTokens === 'number' ? req.maxTokens : 4096,
    messages: anthropicMessages,
    stream: wantStream,
  };

  if (typeof req.temperature === 'number') {
    payload.temperature = req.temperature;
  }

  const systemPrompt = systemParts.join('\n\n');
  if (systemPrompt) {
    payload.system = [
      {
        type: 'text',
        text: systemPrompt,
        cache_control: { type: 'ephemeral' },
      },
    ];
  }
  if (anthropicTools && anthropicTools.length > 0) {
    payload.tools = anthropicTools;
  }

  return payload;
}

export function parseAnthropicJsonCompletion(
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

export async function parseAnthropicSseOrJsonStream(
  response: Response,
  fallbackModel: string,
  gatewayId: string,
  onDelta?: (d: { text?: string; reasoning?: string }) => void,
): Promise<CompleteChatResponse> {
  if (!response.body) {
    const text = await response.text();
    if (text.trim().startsWith('{')) {
      return parseAnthropicJsonCompletion(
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
  let sawMessageStop = false;
  let sawAnyDelta = false;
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
      sawMessageStop = true;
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
      throw new StreamInterruptedError(`Anthropic stream error: ${msg}`, {
        partialDelivered: sawAnyDelta,
        unknownUsage: completionTokens === 0,
      });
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
        sawAnyDelta = true;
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
        sawAnyDelta = true;
        onDelta?.({ text: block.text });
      } else if (
        block.type === 'thinking' &&
        typeof block.thinking === 'string' &&
        block.thinking.length > 0
      ) {
        reasoningContent += block.thinking;
        sawAnyDelta = true;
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
        sawAnyDelta = true;
        onDelta?.({ text: delta.text });
      } else if (
        delta.type === 'thinking_delta' &&
        typeof delta.thinking === 'string' &&
        delta.thinking.length > 0
      ) {
        reasoningContent += delta.thinking;
        sawAnyDelta = true;
        onDelta?.({ reasoning: delta.thinking });
      } else if (
        delta.type === 'input_json_delta' &&
        typeof delta.partial_json === 'string'
      ) {
        sawAnyDelta = true;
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
      sawMessageStop = true;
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
  } catch (err) {
    if (err instanceof StreamInterruptedError) {
      throw err;
    }
    throw new StreamInterruptedError(
      `Anthropic SSE stream read interrupted: ${err instanceof Error ? err.message : String(err)}`,
      {
        partialDelivered: sawAnyDelta,
        unknownUsage: completionTokens === 0,
      },
    );
  } finally {
    reader.releaseLock();
  }

  if (detectedJson && !sawSseLine) {
    const json = JSON.parse(rawNonSseBody.trim()) as Record<string, unknown>;
    return parseAnthropicJsonCompletion(json, fallbackModel, gatewayId, onDelta);
  }

  if (lineBuffer.trim()) {
    processLine(lineBuffer);
  }

  if (sawSseLine && !sawMessageStop && !finishReason) {
    throw new StreamInterruptedError(
      'Anthropic SSE stream closed before message_stop or stop_reason',
      {
        partialDelivered: sawAnyDelta,
        unknownUsage: completionTokens === 0,
      },
    );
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
