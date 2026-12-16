import {
  type CompleteChatRequest, type CompleteChatResponse, extractMessageText,
  safeParseToolArguments, StreamInterruptedError,
} from './provider-types.js';
import { supportsReasoningEffort } from '../conversation-preferences.js';

type WireItem = Record<string, unknown>;
function items(value: unknown): WireItem[] {
  return Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : [];
}

// Keep the tool invocation and its encrypted reasoning on the originating endpoint and turn.
// Local history stores the ordinary messages and tool results, not provider-managed conversations.
export function buildResponsesPayload(
  req: CompleteChatRequest, model: string, stream: boolean, tools: unknown[] | undefined, scope: string,
): Record<string, unknown> {
  const replay = req.persistent?.prepare(req.messages);
  const input: WireItem[] = [...(replay?.history ?? [])];
  for (const msg of replay?.messages ?? req.messages) {
    if (msg.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: msg.tool_call_id, output: extractMessageText(msg.content) });
      continue;
    }
    if (msg.content) {
      input.push({
        role: msg.role,
        content: typeof msg.content === 'string' ? msg.content : msg.content.map((part) =>
          part.type === 'image_url' ? { type: 'input_image', image_url: part.image_url.url, detail: 'auto' }
            : { type: 'input_text', text: part.text }),
      });
    }
    for (const call of msg.tool_calls ?? []) {
      input.push(...items(req.responseContext?.get(scope + call.id)));
      input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
    }
  }
  const payload: WireItem = { model, input, stream, store: false, max_output_tokens: req.maxTokens ?? 4096 };
  if (req.serviceTier) payload.service_tier = req.serviceTier;
  if (tools?.length) {
    payload.tools = items(tools).map((tool) => ({
      type: 'function', ...(tool.function as WireItem), strict: false,
    }));
  }
  if (req.persistent) {
    payload.include = ['reasoning.encrypted_content'];
    payload.tools = [...items(payload.tools), { type: 'clock' }];
    payload.reasoning = { experimental: { persistent: { deadline: '24h' } } };
  } else if (req.reasoningEffort && req.reasoningEffort !== 'default' && supportsReasoningEffort(model, req.reasoningEffort)) {
    payload.reasoning = { effort: req.reasoningEffort };
  }
  if (req.reasoningSummary === 'auto' && supportsReasoningEffort(model)) {
    payload.reasoning = { ...(payload.reasoning as WireItem | undefined), summary: 'auto' };
  }
  return payload;
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export async function readResponses(
  response: Response, model: string, gatewayId: string, req: CompleteChatRequest, scope: string, payload: WireItem,
): Promise<CompleteChatResponse> {
  let final: WireItem | undefined;
  let streamed = '';
  let summary = '';
  const showSummary = req.reasoningSummary === 'auto' && supportsReasoningEffort(model);
  const event = (line: string) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    const chunk = JSON.parse(raw) as WireItem;
    if (chunk.type === 'response.output_text.delta' || chunk.type === 'response.refusal.delta') {
      if (typeof chunk.delta === 'string') {
        streamed += chunk.delta;
        req.onDelta?.({ text: chunk.delta });
      }
    } else if (showSummary && chunk.type === 'response.reasoning_summary_text.delta' && typeof chunk.delta === 'string') {
      summary += chunk.delta;
      req.onDelta?.({ reasoning: chunk.delta });
    } else if (chunk.type === 'response.completed' || chunk.type === 'response.incomplete') {
      final = chunk.response as WireItem;
    } else if (chunk.type === 'error' || chunk.type === 'response.failed') {
      throw new Error('Provider indicated a failed response');
    }
  };
  try {
    if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
      const decoder = new TextDecoder();
      let buffer = '';
      const reader = response.body.getReader();
      try {
        while (!final) {
          const { done, value } = await reader.read();
          if (done) { event(buffer + decoder.decode()); break; }
          const lines = (buffer + decoder.decode(value, { stream: true })).split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) event(line);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } else {
      final = await response.json() as WireItem;
    }
    if (!final || (final.status !== 'completed' && final.status !== 'incomplete')) {
      throw new Error('No terminal response');
    }
    const output = items(final.output);
    const text = output.filter((item) => item.type === 'message')
      .flatMap((item) => items(item.content))
      .map((part) => String(part.text ?? part.refusal ?? '')).join('');
    if (showSummary && !summary) {
      summary = output.filter(row => row.type === 'reasoning').flatMap(row => items(row.summary))
        .filter(part => part.type === 'summary_text' && typeof part.text === 'string').map(part => part.text).join('\n');
      if (summary) req.onDelta?.({ reasoning: summary });
    }
    if (!streamed && text) req.onDelta?.({ text });
    const usage = final.usage as WireItem | undefined;
    const details = usage?.input_tokens_details as WireItem | undefined;
    const toolCalls: CompleteChatResponse['toolCalls'] = [];
    // Never execute partially generated arguments.
    if (final.status === 'completed') {
      const encrypted = output.filter((v) => v.type === 'reasoning' && typeof v.encrypted_content === 'string');
      for (const item of output) {
        if (item.type !== 'function_call') continue;
        if (typeof item.call_id !== 'string' || !item.call_id || typeof item.name !== 'string' ||
            typeof item.arguments !== 'string' || (item.status && item.status !== 'completed')) {
          throw new Error('Malformed function call');
        }
        const args = safeParseToolArguments(item.arguments);
        if ('_raw' in args) throw new Error('Incomplete function arguments');
        if (!req.persistent && !toolCalls.length && encrypted.length) req.responseContext?.set(scope + item.call_id, encrypted);
        toolCalls.push({ id: item.call_id, name: item.name, arguments: args, rawArguments: item.arguments });
      }
    }
    const stopped = final.status === 'incomplete'
      ? (final.incomplete_details as WireItem | undefined)?.reason === 'reasoning_deadline_exceeded'
        ? 'reasoning_deadline_exceeded' : 'length'
      : req.persistent?.accept(items(payload.input), output, toolCalls.map(call => call.id));
    return {
      content: text || streamed, toolCalls: stopped ? [] : toolCalls, gatewayId, ...(summary && { reasoningContent: summary }),
      modelUsed: typeof final.model === 'string' ? final.model : model,
      promptTokens: tokenCount(usage?.input_tokens), completionTokens: tokenCount(usage?.output_tokens),
      cachedTokens: tokenCount(details?.cached_tokens),
      finishReason: stopped ?? (toolCalls.length ? 'tool_calls' : 'stop'),
    };
  } catch {
    // Never repeat a billable request after a successful HTTP response with incomplete data.
    throw new StreamInterruptedError('Responses stream failed or closed before completion', {
      partialDelivered: !!(streamed || summary), unknownUsage: true,
    });
  }
}
