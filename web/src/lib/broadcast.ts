import { PiiRedactor } from '../../../src/runtime/pii-redactor';

// Screen text is one way. Unlike transport redaction, no restoration map is
// shared between renders. Render the result as plain text, never as HTML.
const hidden = '[•••]';
export function broadcastText(input: string): string {
  if (!input) return '';
  if (input.length > 150_000) return hidden;
  const first = input
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/gi, hidden)
    .replace(/(?:https?|wss?|file|ftp):\/\/[^\s<>"'，。]+/gi, hidden)
    .replace(/(?:\b[A-Z]:[\\/]|\\\\|\/(?:home|Users|root)\/)[^\n"'<>|，。]+/gi, hidden)
    .replace(/(?:\b(?:authorization|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret|cookie|token|passwd)|密钥|密码|口令)["']?\s*[:=：]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,，;；]+)/gi, hidden)
    .replace(/(?:\bbearer\s+|\b(?:sk-|rk-|sess-|github_pat_|gh[pousr]_|xox[baprs]-|AKIA|AIza))[a-z\d_.+/~=-]+/gi, hidden)
    .replace(/(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)*/g, hidden)
    .replace(/(?:[\da-f]{0,4}:){2,7}[\da-f:.]*(?:%[\w.-]+)?/gi, hidden)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, hidden)
    .replace(/(?:[$¥€£￥]\s*|(?:USD|CNY|EUR)\s*)[\d,.]+|[\d,.]+\s*(?:USD|CNY|EUR|美元|元钱|人民币)/gi, hidden)
    .replace(/\b(?:\d[ -]?){13,19}\b/g, hidden)
    .replace(/[\w.~+/=-]{40,}/g, hidden);
  return new PiiRedactor().redact(first).redacted.replace(/\[\[PII_[A-Z]+_\d+\]\]/g, hidden);
}
