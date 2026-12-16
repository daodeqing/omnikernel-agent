import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatMessagePayload } from '../../providers/provider-types.js';
import { RoleRequestError } from '../../providers/role-request-service.js';
import { PiiRedactor } from '../../runtime/pii-redactor.js';
import { assertMasterPrincipal, type DaemonRouteContext, HttpRequestError, readJsonBody, sendJson } from './context.js';

// The transcript exists only in the open dialog. The backend accepts a bounded
// alternating text history, never a session, tool call, attachment or instruction.
export async function temporaryChat(ctx: DaemonRouteContext, req: IncomingMessage, res: ServerResponse) {
  assertMasterPrincipal(req, 'Temporary chat');
  res.setHeader('Cache-Control', 'no-store');
  const body = await readJsonBody(req);
  const settings = ctx.getAppSettings();
  const route = settings.modelRouting.chat;
  const endpoint = settings.gateways.find(g => g.id === route.gatewayId && g.enabled);
  const en = settings.locale === 'en';
  if (!endpoint || !route.modelId || body.gatewayId !== endpoint.id || body.modelId !== route.modelId ||
      body.baseUrl !== endpoint.baseUrl || settings.desktop?.broadcast) {
    throw new HttpRequestError(409, en ? 'Check the selected chat gateway and model before continuing.' : '请核对已保存的对话网关和模型后再试。');
  }
  if (!Array.isArray(body.messages) || body.messages.length > 13 || body.messages.length % 2 !== 1) {
    throw new HttpRequestError(400, 'Expected up to six text turns and a question');
  }
  const redactor = settings.piiRedaction && ctx.geneCatalog.isEnabled('pii_redactor') ? new PiiRedactor() : null;
  const messages: ChatMessagePayload[] = [];
  let size = 0;
  for (const item of body.messages) {
    const role = messages.length % 2 === 0 ? 'user' : 'assistant';
    if (!item || item.role !== role || typeof item.content !== 'string' || !item.content.trim() ||
        Object.keys(item).some(k => k !== 'role' && k !== 'content') ||
        (role === 'user' && item.content.length > 4000) || (size += item.content.length) > 24000) {
      throw new HttpRequestError(400, 'Invalid or oversized temporary message');
    }
    messages.push({ role, content: redactor?.redact(item.content).redacted ?? item.content });
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    const locked = ctx.roleRequestService.resolveLockedTarget({ role: 'chat', allowPlayground: true });
    if (locked.gatewayId !== endpoint.id || locked.modelId !== route.modelId) {
      throw new HttpRequestError(409, 'Temporary chat route changed');
    }
    const result = await ctx.roleRequestService.executeRoleRequest({
      role: 'chat', stepId: 'temporary_chat', sessionId: null, gatewayId: endpoint.id, modelId: route.modelId,
      messages, tools: [], stream: false, maxTokens: 2048, locale: settings.locale,
      allowPlayground: true, singleAttempt: true, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
    });
    if (res.destroyed) return;
    if (result.response.toolCalls.length || !result.response.content.trim()) {
      throw new HttpRequestError(422, en ? 'No text reply. No tools ran.' : '没有收到文本回答，未运行工具。');
    }
    sendJson(res, 200, {
      text: redactor?.restore(result.response.content) ?? result.response.content, model: result.modelUsed,
      truncated: result.response.finishReason === 'length', estimatedUsd: result.estimatedUsd,
      budget: ctx.roleRequestService.getBudgetStatus(),
    });
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof HttpRequestError) throw error;
    const code = error instanceof RoleRequestError ? error.code : 'GATEWAY_FAILED';
    const budget = code === 'DAILY_BUDGET_EXCEEDED' || code === 'PRICING_UNKNOWN';
    throw new HttpRequestError(budget ? 402 : 502, code + (budget
      ? en ? ' · Check pricing and the daily limit.' : ' · 请检查价格与每日预算。'
      : en ? ' · Check gateway settings.' : ' · 请核对模型接口。'));
  } finally {
    res.off('close', cancel);
  }
}
