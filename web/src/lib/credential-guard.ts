// High-confidence formats only. Never keep a copy, fingerprint or preview.
export function containsCredential(text: string) {
  return /(?:\b(?:sk-|rk-|sess-|github_pat_|gh[pousr]_|xox[baprs]-)[a-z\d_.-]{18,}|\bAIza[a-z\d_-]{30,}|\b(?:AKIA|ASIA)[A-Z\d]{16}\b|\bbearer[ \t]+[a-z\d_.+/~=-]{16,}|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----)/i.test(text)
    || /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|密钥)["']?[ \t]*[:=：][ \t]*["']?[a-z\d_.+/~=-]{20,}/i.test(text);
}
