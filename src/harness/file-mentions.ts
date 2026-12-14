import fs from 'node:fs';
import path from 'node:path';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import type { FileMentionAttachment, PermissionMode, SkippedFileMention } from '../types.js';

const MAX_SINGLE_FILE_BYTES = 48 * 1024;
const MAX_TOTAL_MENTION_BYTES = 128 * 1024;
const MAX_MENTIONS_PER_TURN = 10;

export interface ResolveFileMentionsInput {
  content: string;
  explicitMentions?: string[];
  workspaceDir: string;
  permissionMode: PermissionMode;
  safetyGuard: SafetyGuard;
  sessionId?: string;
}

export interface ResolveFileMentionsResult {
  /** Persisted to messages.content for deterministic multi-turn memory & Prompt Cache prefix stability */
  modelContent: string;
  /** Original clean user text rendered in chat UI bubbles via meta_json */
  displayContent: string;
  attachments: FileMentionAttachment[];
  skipped: SkippedFileMention[];
}

function normalizeCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .replace(/^["'`(<[]+/, '')
    .replace(/["'`),.;:!?\]]+$/, '')
    .replace(/\\/g, '/');
}

function isLikelyTraversalOrDotfile(token: string): boolean {
  return (
    token.startsWith('../') ||
    token.includes('/../') ||
    token === '..' ||
    /^\.env($|\.)/i.test(path.basename(token)) ||
    /(?:^|\/)(?:\.ssh|daemon-token\.secret|id_rsa|id_ed25519)/i.test(token)
  );
}

function extractInlineMentionTokens(content: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  // Match @token preceded by start-of-string or whitespace/opening punctuation (never emails like user@gmail.com)
  const re = /(?:^|[\s(\[{'"`])@([^\s@()[\]{}<>"'`]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const cleaned = normalizeCandidate(m[1] ?? '');
    if (!cleaned || cleaned.length > 260) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    found.push(cleaned);
  }
  return found;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 512);
  for (let i = 0; i < checkLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function isBlockedSecretMention(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (base === '.env.example' || base === '.env.sample' || base === '.env.template') {
    return false;
  }
  return (
    base === '.env' ||
    base.startsWith('.env.') ||
    base === 'daemon-token.secret' ||
    base === 'id_rsa' ||
    base === 'id_ed25519' ||
    base === '.npmrc' ||
    base === '.netrc' ||
    base.endsWith('.pem') ||
    base.endsWith('.key')
  );
}

export function resolveFileMentions(input: ResolveFileMentionsInput): ResolveFileMentionsResult {
  const workspaceRoot = path.resolve(input.workspaceDir);
  const explicitList = Array.isArray(input.explicitMentions)
    ? input.explicitMentions
        .map((p) => normalizeCandidate(String(p || '')))
        .filter((p) => p.length > 0)
    : [];
  const inlineList = extractInlineMentionTokens(input.content);

  const candidates: Array<{ rawPath: string; explicit: boolean }> = [];
  const seen = new Set<string>();

  for (const p of explicitList) {
    if (!seen.has(p)) {
      seen.add(p);
      candidates.push({ rawPath: p, explicit: true });
    }
  }
  for (const p of inlineList) {
    if (!seen.has(p)) {
      seen.add(p);
      candidates.push({ rawPath: p, explicit: false });
    }
  }

  const attachments: FileMentionAttachment[] = [];
  const skipped: SkippedFileMention[] = [];
  const blocks: string[] = [];
  let totalBytes = 0;

  for (const cand of candidates) {
    if (attachments.length >= MAX_MENTIONS_PER_TURN) {
      if (cand.explicit) {
        skipped.push({ path: cand.rawPath, reason: 'Exceeded maximum files per turn (10)' });
      }
      continue;
    }

    const resolved = path.isAbsolute(cand.rawPath)
      ? path.resolve(cand.rawPath)
      : path.resolve(workspaceRoot, cand.rawPath);

    // For inline @tokens (e.g. @types/node, @xterm/xterm, @Component), silently ignore if
    // the file does NOT exist on disk AND it's not an explicit traversal/secret probe.
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(resolved);
    } catch {
      stat = null;
    }

    if (!cand.explicit && !stat && !isLikelyTraversalOrDotfile(cand.rawPath)) {
      continue;
    }

    // Security check through SafetyGuard (enforces workspace boundary & sensitive files like .ssh / daemon-token.secret)
    if (isBlockedSecretMention(cand.rawPath) || isBlockedSecretMention(resolved)) {
      skipped.push({
        path: cand.rawPath,
        reason: 'Sensitive secret/env file blocked from automatic @file prompt injection',
      });
      continue;
    }

    const evalRes = input.safetyGuard.evaluate(
      'read_file',
      { path: cand.rawPath },
      input.permissionMode,
      workspaceRoot,
      input.sessionId,
    );
    if (!evalRes.allowed) {
      skipped.push({
        path: cand.rawPath,
        reason: evalRes.riskReason || 'Blocked by SafetyGuard',
      });
      continue;
    }

    if (!stat) {
      if (cand.explicit) {
        skipped.push({ path: cand.rawPath, reason: 'File not found in workspace' });
      }
      continue;
    }
    if (!stat.isFile()) {
      if (cand.explicit) {
        skipped.push({ path: cand.rawPath, reason: 'Path is not a regular file' });
      }
      continue;
    }

    const remainingBudget = MAX_TOTAL_MENTION_BYTES - totalBytes;
    if (remainingBudget <= 256) {
      skipped.push({ path: cand.rawPath, reason: 'Total attachment context budget (128 KB) reached' });
      continue;
    }

    try {
      const rawBuf = fs.readFileSync(resolved);
      if (isBinaryBuffer(rawBuf)) {
        skipped.push({ path: cand.rawPath, reason: 'Binary file skipped' });
        continue;
      }

      const byteLimit = Math.min(MAX_SINGLE_FILE_BYTES, remainingBudget);
      const truncated = rawBuf.length > byteLimit;
      const sliceBuf = truncated ? rawBuf.subarray(0, byteLimit) : rawBuf;
      let text = sliceBuf.toString('utf8');
      if (truncated) {
        text += `\n... [truncated at ${byteLimit} bytes of ${rawBuf.length} total bytes]`;
      }

      const relPath = path.relative(workspaceRoot, resolved).replace(/\\/g, '/') || cand.rawPath;
      const usedBytes = Buffer.byteLength(text, 'utf8');
      totalBytes += usedBytes;
      const estimatedTokens = Math.max(1, Math.ceil(usedBytes / 4));

      attachments.push({
        path: relPath,
        bytes: usedBytes,
        estimatedTokens,
        truncated,
      });

      blocks.push(`<file_content path="${relPath.replace(/"/g, '&quot;')}">\n${text}\n</file_content>`);
    } catch (err) {
      if (cand.explicit) {
        skipped.push({
          path: cand.rawPath,
          reason: err instanceof Error ? err.message : 'Failed to read file',
        });
      }
    }
  }

  if (blocks.length === 0) {
    return {
      modelContent: input.content,
      displayContent: input.content,
      attachments,
      skipped,
    };
  }

  const separator = input.content.trim().length > 0 ? '\n\n' : '';
  return {
    modelContent: `${input.content}${separator}${blocks.join('\n\n')}`,
    displayContent: input.content,
    attachments,
    skipped,
  };
}
