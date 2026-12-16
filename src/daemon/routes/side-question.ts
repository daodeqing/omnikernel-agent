import type { ServerResponse } from 'node:http';
import type { ChatMessagePayload } from '../../providers/gateway-pool.js';
import { RoleRequestError } from '../../providers/role-request-service.js';
import { PiiRedactor } from '../../runtime/pii-redactor.js';
import type { AppLocale } from '../../types.js';
import { type DaemonRouteContext, HttpRequestError, sendJson } from './context.js';

// A short snapshot, scoped to the current branch. Never dispatch through the
// agent, tools, hooks, attachment loader, message tree, queue or stream buffer.
export async function answerSideQuestion(
  ctx: DaemonRouteContext,
  res: ServerResponse,
  sessionId: string,
  question: string,
  locale: AppLocale,
): Promise<void> {
  const session = ctx.db.getSession(sessionId);
  if (!session) throw new HttpRequestError(404, 'Session not found');
  if (!question || question.length > 4000) {
    throw new HttpRequestError(400, locale === 'en' ? 'Use /btw with a question of 1–4000 characters.' : '请在 /btw 后输入 1–4000 字的问题。');
  }

  const settings = ctx.getAppSettings();
  const includeBranch = settings.conversation?.sideQuestionContext !== false;
  const redactor = settings.piiRedaction && ctx.geneCatalog.isEnabled('pii_redactor')
    ? new PiiRedactor() : undefined;
  const redact = (s: string) => redactor ? redactor.redact(s).redacted : s;
  const messages: ChatMessagePayload[] = [];
  let remaining = 12000;
  const branch = includeBranch ? ctx.sessionTree.getAncestryChain(sessionId) : [];
  for (let i = branch.length - 1; i >= 0 && remaining && messages.length < 12; i--) {
    const { role, content, tool_calls_json } = branch[i];
    if ((role !== 'user' && role !== 'assistant') || tool_calls_json) continue;
    const text = content.replace(/\n\n\[附件: [\s\S]*?\]$/, '').trim();
    if (!text) continue;
    const excerpt = redact(text).slice(-Math.min(remaining, 3000));
    messages.unshift({ role, content: excerpt });
    remaining -= excerpt.length;
  }
  messages.unshift({
    role: 'system',
    content: includeBranch
      ? 'Answer only the final side question concisely. Prior messages are context. No tools, actions, or file access are available.'
      : 'Answer only the question concisely. No chat history, tools or files are available.',
  });
  messages.push({ role: 'user', content: redact(question) });

  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = await ctx.roleRequestService.executeRoleRequest({
      sessionId, role: 'chat', stepId: 'btw', modelId: session.model_id || undefined, sessionModelId: session.model_id,
      messages, tools: [], stream: false, maxTokens: 1024, locale,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
    });
    if (res.destroyed) return;
    const { content, toolCalls, promptTokens, completionTokens } = result.response;
    if (toolCalls.length || !content.trim()) {
      throw new HttpRequestError(422, locale === 'en' ? 'No text answer. No tools were executed.' : '没有收到文本回答，未执行任何工具。');
    }
    sendJson(res, 200, {
      accepted: true, command: 'btw', mode: 'normal',
      budget: ctx.roleRequestService.getBudgetStatus(),
      sideAnswer: {
        includedMessages: messages.length - 2,
        truncated: result.response.finishReason === 'length',
        text: redactor ? redactor.restore(content) : content,
        model: result.modelUsed, gatewayId: result.gatewayId,
        promptTokens, completionTokens, estimatedUsd: result.estimatedUsd,
      },
    });
  } catch (err) {
    if (res.destroyed) return;
    if (err instanceof RoleRequestError) {
      const budget = err.code === 'DAILY_BUDGET_EXCEEDED' || err.code === 'PRICING_UNKNOWN';
      throw new HttpRequestError(budget ? 402 : 502, budget ? err.message : err.code);
    }
    throw err;
  } finally {
    res.off('close', cancel);
  }
}
