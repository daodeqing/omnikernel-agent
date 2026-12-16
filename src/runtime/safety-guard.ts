import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, ApprovalRecord, McpServerRecord, PermissionMode } from '../types.js';
import type { OmniDatabase } from '../storage/database.js';
import { probeProcessIsolationCapabilities } from './process-isolation.js';

export interface SafetyEvaluation {
  allowed: boolean;
  requiresApproval: boolean;
  riskReason?: string;
  normalizedTarget?: string;
  action?: string;
  riskLevel?: 'safe' | 'controlled' | 'high' | 'unknown';
}

export interface SafetyEvaluateOptions {
  category?: string;
  requiresApproval?: boolean;
  unattended?: boolean;
  unknownRisk?: boolean;
  actorId?: string;
  spaceId?: string;
}

export interface ApprovalBinding {
  actorId: string;
  spaceId: string;
  sessionId: string;
  runId?: string | null;
  action: string;
  target: string;
  argsHash: string;
  policyVersion: number;
  expiresAt: number;
}

export const DEFAULT_APPROVAL_TTL_MS = 10 * 60 * 1000;

const PERMISSION_RANK: Record<PermissionMode, number> = {
  readonly: 0,
  workspace: 1,
  auto: 2,
};

/**
 * Computes the strict intersection (least privilege) across multiple permission modes.
 * Prevents client or tool self-reported privilege escalation.
 */
export function intersectPermissionModes(...modes: Array<PermissionMode | undefined>): PermissionMode {
  let rank = PERMISSION_RANK.auto;
  let seen = false;
  for (const mode of modes) {
    if (!mode) continue;
    seen = true;
    const r = PERMISSION_RANK[mode] ?? 0;
    if (r < rank) {
      rank = r;
    }
  }
  if (!seen) return 'workspace';
  if (rank <= 0) return 'readonly';
  if (rank === 1) return 'workspace';
  return 'auto';
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const sorted: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
  }
  return sorted;
}

export function computeArgsHash(args: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalizeValue(args ?? {}));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function isBlockedNetworkUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return `Cloud metadata endpoint blocked: ${host}`;
    }
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0.0.0.0') {
      return `Implicit loopback access requires explicit authorization: ${host}`;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) {
        return `Private/internal network address blocked: ${host}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface DestructiveRule {
  pattern: RegExp;
  reason: string;
}

const DESTRUCTIVE_SHELL_RULES: DestructiveRule[] = [
  {
    pattern: /\brm\s+(?:--?[a-zA-Z0-9-]+\s+)*(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive\b)/i,
    reason: 'Recursive file deletion command (rm -r / rm -rf)',
  },
  {
    pattern: /\bRemove-Item\b[^\n;|&]*-Recurse\b/i,
    reason: 'PowerShell recursive deletion command (Remove-Item -Recurse)',
  },
  {
    pattern: /\b(?:del|erase)\s+(?:[^\n|;&]*\s)?\/[sq]\b/i,
    reason: 'Windows recursive/quiet file deletion command (del /s /q)',
  },
  {
    pattern: /\b(?:rmdir|rd)\s+(?:[^\n|;&]*\s)?\/s\b/i,
    reason: 'Windows recursive directory removal command (rmdir /s / rd /s)',
  },
  {
    pattern: /\bmkfs(?:\.[a-z0-9_-]+)?\b/i,
    reason: 'Filesystem formatting command (mkfs)',
  },
  {
    pattern: /\bdd\s+[^\n]*\bif=/i,
    reason: 'Raw block-level disk copy command (dd if=)',
  },
  {
    pattern: /\bformat\s+[a-z]:/i,
    reason: 'Windows volume format command (format <drive>:)',
  },
  {
    pattern: /\bdiskpart\b/i,
    reason: 'Disk partition manipulation command (diskpart)',
  },
  {
    pattern: /\breg\s+delete\b/i,
    reason: 'Windows registry deletion command (reg delete)',
  },
  {
    pattern: /\bClear-Disk\b/i,
    reason: 'PowerShell disk wipe command (Clear-Disk)',
  },
  {
    pattern: /\b(?:shutdown|reboot|poweroff)\b/i,
    reason: 'System power/reboot command (shutdown / reboot)',
  },
  {
    pattern: /(?:curl|wget)[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i,
    reason: 'Remote script piped directly into shell (curl/wget | sh)',
  },
  {
    pattern: /\bgit\s+reset\s+--hard\b/i,
    reason: 'Destructive Git history/working-tree reset (git reset --hard)',
  },
  {
    pattern: /\bgit\s+push\b[^\n]*(?:--force\b|-f\b|--force-with-lease\b)/i,
    reason: 'Forceful Git push (git push --force)',
  },
  {
    pattern: /\bchmod\s+-R\s+777\s+\//i,
    reason: 'Recursive root permission override (chmod -R 777 /)',
  },
  {
    pattern: /:\s*\(\s*\)\s*\{/,
    reason: 'Potential shell fork bomb detected (:(){)',
  },
];

const MUTATING_SHELL_VERBS = new Set([
  'rm',
  'mv',
  'cp',
  'chmod',
  'chown',
  'truncate',
  'unlink',
  'shred',
  'del',
  'erase',
  'rmdir',
  'rd',
  'remove-item',
  'move-item',
  'clear-content',
  'ln',
  'tee',
  'sed',
]);

const WORKSPACE_SAFE_BASE_COMMANDS = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'tsc',
  'vitest',
  'jest',
  'pytest',
  'python3',
  'python',
  'go',
  'cargo',
  'pwd',
  'ls',
  'dir',
  'cat',
  'type',
  'head',
  'tail',
  'wc',
  'rg',
  'grep',
  'find',
  'echo',
  'printf',
  'which',
  'where',
  'true',
  'false',
  'env',
]);

const WORKSPACE_SAFE_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'branch',
  'show',
  'rev-parse',
  'ls-files',
]);

function isSensitiveCredentialPath(rawOrResolved: string): boolean {
  const norm = rawOrResolved.replace(/\\/g, '/').toLowerCase();
  const homeNorm = os.homedir().replace(/\\/g, '/').toLowerCase();
  const check = (p: string) =>
    p.includes('/.ssh/') ||
    p.endsWith('/.ssh') ||
    p.endsWith('/id_rsa') ||
    p.endsWith('/id_ed25519') ||
    p.includes('/.aws/credentials') ||
    p.includes('/.aws/config') ||
    p.includes('/.gnupg') ||
    p.endsWith('/daemon-token.secret') ||
    p === '/etc/shadow' ||
    p === '/etc/passwd' ||
    p === '/etc/sudoers' ||
    p.includes('/system32/config/sam') ||
    p.includes('/system32/config/system') ||
    (homeNorm.length > 1 &&
      (p.startsWith(`${homeNorm}/.ssh`) ||
        p.startsWith(`${homeNorm}/.aws`) ||
        p.startsWith(`${homeNorm}/.gnupg`)));
  return check(norm);
}

function isPathInside(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveNearestExistingRealpath(targetPath: string): string | null {
  let current = targetPath;
  const segments: string[] = [];

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    segments.unshift(path.basename(current));
    current = parent;
  }

  try {
    const baseReal = fs.realpathSync(current);
    return segments.length > 0 ? path.join(baseReal, ...segments) : baseReal;
  } catch {
    return null;
  }
}

function expandPathToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  const home = os.homedir();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(home, trimmed.slice(2));
  }
  if (trimmed === '$HOME' || trimmed === '${HOME}') return home;
  if (trimmed.startsWith('$HOME/') || trimmed.startsWith('${HOME}/')) {
    const rest = trimmed.startsWith('${HOME}/') ? trimmed.slice(8) : trimmed.slice(6);
    return path.join(home, rest);
  }
  return trimmed;
}

function isTargetInsideWorkspace(workspaceDir: string, rawTarget: string): {
  inside: boolean;
  resolvedTarget: string;
} {
  const expanded = expandPathToken(rawTarget);
  const resolvedWorkspace = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(resolvedWorkspace, expanded);

  if (!isPathInside(resolvedWorkspace, resolvedTarget)) {
    return { inside: false, resolvedTarget };
  }

  // Verify symlink resolution as well when workspace exists on disk
  if (fs.existsSync(resolvedWorkspace)) {
    try {
      const realWorkspace = fs.realpathSync(resolvedWorkspace);
      const realTarget = resolveNearestExistingRealpath(resolvedTarget);
      if (realTarget && !isPathInside(realWorkspace, realTarget)) {
        return { inside: false, resolvedTarget };
      }
    } catch {
      // Fall back to lexical check if realpath fails
    }
  }

  return { inside: true, resolvedTarget };
}

function stripUnquotedShellComments(command: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let out = '';

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (quote === ch) {
        quote = null;
      } else if (!quote) {
        quote = ch;
      }
      out += ch;
      continue;
    }
    if (!quote && ch === '#') {
      const prev = i === 0 ? ' ' : command[i - 1];
      if (/[\s;|&]/.test(prev)) {
        // Skip comment until end of line
        while (i < command.length && command[i] !== '\n') {
          i += 1;
        }
        if (i < command.length && command[i] === '\n') {
          out += '\n';
        }
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function splitShellSegments(command: string): string[] {
  const clean = stripUnquotedShellComments(command);
  const segments: string[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let cur = '';

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (quote === ch) {
        quote = null;
      } else if (!quote) {
        quote = ch;
      }
      cur += ch;
      continue;
    }
    if (!quote) {
      const two = clean.slice(i, i + 2);
      if (two === '&&' || two === '||') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      if (ch === ';' || ch === '|' || ch === '\n') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let cur = '';
  let hasContent = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (escaped) {
      cur += ch;
      hasContent = true;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      hasContent = true;
      if (quote === ch) {
        quote = null;
      } else if (!quote) {
        quote = ch;
      } else {
        cur += ch;
      }
      continue;
    }
    if (!quote && /\s/.test(ch)) {
      if (hasContent || cur.length > 0) {
        tokens.push(cur);
        cur = '';
        hasContent = false;
      }
      continue;
    }
    cur += ch;
    hasContent = true;
  }
  if (hasContent || cur.length > 0) {
    tokens.push(cur);
  }
  return tokens;
}

function looksLikePathToken(token: string): boolean {
  if (!token || token.startsWith('-')) return false;
  return (
    token.startsWith('/') ||
    token.startsWith('~/') ||
    token === '~' ||
    token.startsWith('$HOME') ||
    token.startsWith('${HOME}') ||
    token.startsWith('../') ||
    token === '..' ||
    token.includes('/../') ||
    /^[A-Za-z]:\\/.test(token)
  );
}

function extractRedirectionTargets(segment: string): string[] {
  const targets: string[] = [];
  const regex = /(?:^|[\s0-9&])>>?\s*("[^"]+"|'[^']+'|[^\s;|&]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(segment)) !== null) {
    const raw = (match[1] ?? '').replace(/^["']|["']$/g, '').trim();
    if (raw && raw !== '&1' && raw !== '&2' && raw !== '/dev/null') {
      targets.push(raw);
    }
  }
  return targets;
}

function detectDestructiveShell(command: string, workspaceDir: string): string | null {
  for (const rule of DESTRUCTIVE_SHELL_RULES) {
    if (rule.pattern.test(command)) {
      return `${rule.reason}: ${command}`;
    }
  }

  const segments = splitShellSegments(command);
  for (const segment of segments) {
    // Check redirections in every segment
    const redirTargets = extractRedirectionTargets(segment);
    for (const redir of redirTargets) {
      const check = isTargetInsideWorkspace(workspaceDir, redir);
      if (isSensitiveCredentialPath(check.resolvedTarget) || isSensitiveCredentialPath(expandPathToken(redir))) {
        return `Redirection to sensitive system/credential path blocked: ${redir}`;
      }
      if (!check.inside) {
        return `Shell redirection outside workspace blocked: ${check.resolvedTarget}`;
      }
    }

    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    // Strip leading VAR=val env assignments
    let cmdIdx = 0;
    while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx])) {
      cmdIdx += 1;
    }
    const baseToken = tokens[cmdIdx];
    if (!baseToken) continue;
    const baseVerb = path.basename(baseToken).toLowerCase();

    // Sensitive path access check across ALL tokens of any shell command
    for (const tok of tokens.slice(cmdIdx + 1)) {
      const candidate = tok.includes('=') ? tok.split('=').slice(1).join('=') : tok;
      const lowerCand = candidate.toLowerCase();
      const mentionsSensitiveName =
        lowerCand.includes('daemon-token.secret') ||
        lowerCand.includes('id_rsa') ||
        lowerCand.includes('id_ed25519') ||
        lowerCand.includes('.ssh') ||
        lowerCand.includes('.gnupg');
      if (
        (looksLikePathToken(candidate) || mentionsSensitiveName) &&
        (isSensitiveCredentialPath(expandPathToken(candidate)) ||
          isSensitiveCredentialPath(isTargetInsideWorkspace(workspaceDir, candidate).resolvedTarget))
      ) {
        return `Shell command touching sensitive credential/system path blocked: ${candidate}`;
      }
    }

    const isMutatingVerb =
      MUTATING_SHELL_VERBS.has(baseVerb) ||
      (baseVerb === 'sed' && tokens.some((t) => /^-[a-z]*i/i.test(t) || t === '--in-place'));

    if (isMutatingVerb) {
      for (const arg of tokens.slice(cmdIdx + 1)) {
        const candidate = arg.startsWith('--') && arg.includes('=') ? arg.split('=').slice(1).join('=') : arg;
        if (!looksLikePathToken(candidate)) continue;
        const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, candidate);
        if (!inside) {
          return `Potentially destructive shell operation targeting outside workspace (${baseVerb}): ${resolvedTarget}`;
        }
      }
    }
  }

  return null;
}

function isCommandAllowedInWorkspaceMode(command: string): { allowed: boolean; reason?: string } {
  if (/`[^`]*`|\$\([^)]*\)/.test(command)) {
    return { allowed: false, reason: 'Subshell substitution requires approval in workspace mode' };
  }

  const segments = splitShellSegments(command);
  if (segments.length === 0) {
    return { allowed: false, reason: 'Empty shell command' };
  }

  for (const segment of segments) {
    if (extractRedirectionTargets(segment).length > 0) {
      return { allowed: false, reason: `Output redirection requires approval in workspace mode: ${segment}` };
    }

    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    let cmdIdx = 0;
    while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx])) {
      cmdIdx += 1;
    }
    const rawCmd = tokens[cmdIdx];
    if (!rawCmd) continue;
    const base = path.basename(rawCmd).toLowerCase();

    if (base === 'git') {
      // Skip optional `-C <dir>` pairs when identifying git subcommand
      let subIdx = cmdIdx + 1;
      while (subIdx < tokens.length && tokens[subIdx].startsWith('-')) {
        if (tokens[subIdx] === '-C' || tokens[subIdx] === '--git-dir' || tokens[subIdx] === '--work-tree') {
          subIdx += 2;
        } else {
          subIdx += 1;
        }
      }
      const sub = (tokens[subIdx] || '').toLowerCase();
      if (!sub || !WORKSPACE_SAFE_GIT_SUBCOMMANDS.has(sub)) {
        return {
          allowed: false,
          reason: `Workspace mode requires approval for mutating git command: git ${sub || '(unknown)'}`,
        };
      }
      continue;
    }

    if (!WORKSPACE_SAFE_BASE_COMMANDS.has(base)) {
      return {
        allowed: false,
        reason: `Workspace mode requires approval for shell command: ${base}`,
      };
    }
  }

  return { allowed: true };
}

interface PendingDecisionEntry {
  approval: ApprovalRecord;
  resolve: (decision: { approved: boolean; note?: string }) => void;
}

const KNOWN_SAFE_BUILTIN_LAZY_TOOLS = new Set([
  'read_space_memory',
  'capture_screenshot',
  'create_artifact',
  'fork_session',
  'draft_handoff',
  'run_split_arena',
  'cross_model_review',
  'run_recipe',
  'run_script_mode',
  'create_worktree',
  'reload_extensions',
  'acp_dispatch',
  'lsp_diagnose',
  'rag_search',
  'document_find',
  'document_read',
  'result_read',
  'schedule_list',
  'schedule_create',
  'swarm_run',
  'swarm_status',
  'browser_start',
  'browser_inspect',
  'browser_action',
  'browser_stream_dsl',
  // Reads require an owner-shared window. The DSL creates a local, single-use
  // proposal only. There is no model tool for accepting or attaching a window.
  'live_pilot_probe',
  'live_pilot_start',
  'live_pilot_inspect',
  'live_pilot_stream_dsl',
  'live_pilot_stop',
]);

const MUTATING_MCP_TOOL_RE =
  /(?:write|delete|remove|rm|exec|shell|run|command|bash|post|put|patch|send|upload|commit|push|drop|alter|create|update|modify|install|chmod)/i;

const POLICY_VERSION_KV_KEY = 'safety:policy_version';

export class SafetyGuard {
  private readonly db: OmniDatabase;
  private readonly onEvent?: (event: 'requested' | 'resolved', approval: ApprovalRecord) => void;
  private readonly pendingDecisions = new Map<string, PendingDecisionEntry>();

  constructor(
    db: OmniDatabase,
    onEvent?: (event: 'requested' | 'resolved', approval: ApprovalRecord) => void,
  ) {
    this.db = db;
    this.onEvent = onEvent;
  }

  getPolicyVersion(): number {
    const stored = this.db.getSetting<number>(POLICY_VERSION_KV_KEY, 1);
    return typeof stored === 'number' && Number.isFinite(stored) && stored >= 1
      ? Math.floor(stored)
      : 1;
  }

  bumpPolicyVersion(): number {
    const next = this.getPolicyVersion() + 1;
    this.db.setSetting(POLICY_VERSION_KV_KEY, next);
    return next;
  }

  buildApprovalBinding(input: {
    actorId?: string;
    spaceId?: string;
    sessionId: string;
    runId?: string | null;
    action: string;
    target?: string;
    args: Record<string, unknown>;
    policyVersion?: number;
    ttlMs?: number;
  }): ApprovalBinding {
    const now = Date.now();
    const ttl =
      typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? input.ttlMs
        : DEFAULT_APPROVAL_TTL_MS;
    return {
      actorId: input.actorId?.trim() || 'local-master',
      spaceId: input.spaceId?.trim() || 'default-space',
      sessionId: input.sessionId,
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      action: input.action,
      target: input.target ?? '',
      argsHash: computeArgsHash(input.args ?? {}),
      policyVersion: input.policyVersion ?? this.getPolicyVersion(),
      expiresAt: now + ttl,
    };
  }

  verifyAndConsumeApproval(
    approvalId: string,
    expected: {
      actorId?: string;
      spaceId?: string;
      sessionId: string;
      runId?: string | null;
      action: string;
      target?: string;
      args: Record<string, unknown>;
      policyVersion?: number;
    },
  ): { valid: boolean; reason?: string; approval?: ApprovalRecord } {
    const approval = this.db.getApproval(approvalId);
    if (!approval) {
      return { valid: false, reason: `Approval not found: ${approvalId}` };
    }
    if (approval.status !== 'approved') {
      return { valid: false, reason: `Approval '${approvalId}' is not approved (status=${approval.status})` };
    }
    if (approval.consumed_at !== null && approval.consumed_at !== undefined) {
      return { valid: false, reason: `Approval '${approvalId}' has already been consumed` };
    }
    const now = Date.now();
    if (approval.expires_at !== null && approval.expires_at !== undefined && now > approval.expires_at) {
      return { valid: false, reason: `Approval '${approvalId}' has expired` };
    }

    const expectedActor = expected.actorId?.trim() || 'local-master';
    const expectedSpace = expected.spaceId?.trim() || 'default-space';
    const expectedArgsHash = computeArgsHash(expected.args ?? {});
    const expectedPolicyVersion = expected.policyVersion ?? this.getPolicyVersion();
    const expectedTarget = expected.target ?? '';

    if (approval.session_id !== expected.sessionId) {
      return { valid: false, reason: `Approval '${approvalId}' session mismatch` };
    }
    if (approval.actor_id && approval.actor_id !== expectedActor) {
      return { valid: false, reason: `Approval '${approvalId}' actor mismatch` };
    }
    if (approval.space_id && approval.space_id !== expectedSpace) {
      return { valid: false, reason: `Approval '${approvalId}' space mismatch` };
    }
    if (approval.run_id && expected.runId && approval.run_id !== expected.runId) {
      return { valid: false, reason: `Approval '${approvalId}' run mismatch` };
    }
    if ((approval.action || approval.tool_name) !== expected.action) {
      return { valid: false, reason: `Approval '${approvalId}' action mismatch` };
    }
    if (approval.target !== null && approval.target !== undefined && approval.target !== expectedTarget) {
      return { valid: false, reason: `Approval '${approvalId}' target changed after approval` };
    }
    if (approval.args_hash && approval.args_hash !== expectedArgsHash) {
      return { valid: false, reason: `Approval '${approvalId}' invalidated: arguments changed after approval` };
    }
    if (
      approval.policy_version !== null &&
      approval.policy_version !== undefined &&
      approval.policy_version !== expectedPolicyVersion
    ) {
      return { valid: false, reason: `Approval '${approvalId}' invalidated: policy version changed` };
    }

    const consumed = this.db.consumeApprovalAtomically(approvalId, now);
    if (!consumed) {
      return { valid: false, reason: `Approval '${approvalId}' could not be atomically consumed (expired or already used)` };
    }
    return { valid: true, approval: this.db.getApproval(approvalId) ?? approval };
  }

  evaluateMcpStartup(
    server: Pick<McpServerRecord, 'id' | 'name' | 'transport' | 'command' | 'args' | 'url' | 'configHash' | 'trustedConfigHash'>,
    options?: {
      actorId?: string;
      unattended?: boolean;
      explicitMasterConnect?: boolean;
    },
  ): SafetyEvaluation {
    if (options?.unattended) {
      const iso = probeProcessIsolationCapabilities();
      if (!iso.enforced) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'mcp.startup',
          normalizedTarget: server.id,
          riskLevel: 'high',
          riskReason: `Unattended MCP process startup denied because OS sandbox isolation is not enforced (${iso.details})`,
        };
      }
    }

    if (server.transport === 'stdio') {
      const cmdLine = [server.command ?? '', ...(server.args ?? [])].join(' ').trim();
      const destructive = cmdLine ? detectDestructiveShell(cmdLine, process.cwd()) : null;
      if (destructive) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'mcp.startup',
          normalizedTarget: server.id,
          riskLevel: 'high',
          riskReason: `Destructive MCP stdio startup command blocked: ${destructive}`,
        };
      }
    } else if (server.url) {
      const netErr = isBlockedNetworkUrl(server.url);
      if (netErr && !options?.explicitMasterConnect) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'mcp.startup',
          normalizedTarget: server.url,
          riskLevel: 'high',
          riskReason: `MCP HTTP startup blocked: ${netErr}`,
        };
      }
    }

    const configDrifted =
      Boolean(server.configHash) &&
      Boolean(server.trustedConfigHash) &&
      server.configHash !== server.trustedConfigHash;

    if (configDrifted && !options?.explicitMasterConnect) {
      return {
        allowed: false,
        requiresApproval: true,
        action: 'mcp.startup',
        normalizedTarget: server.id,
        riskLevel: 'high',
        riskReason: `MCP server '${server.name}' configuration changed since last trust confirmation; re-confirmation required.`,
      };
    }

    if (!options?.explicitMasterConnect && !server.trustedConfigHash) {
      return {
        allowed: false,
        requiresApproval: true,
        action: 'mcp.startup',
        normalizedTarget: server.id,
        riskLevel: 'controlled',
        riskReason: `MCP server '${server.name}' has not been explicitly trusted for startup.`,
      };
    }

    return {
      allowed: true,
      requiresApproval: false,
      action: 'mcp.startup',
      normalizedTarget: server.id,
      riskLevel: 'controlled',
    };
  }

  evaluateMcpAction(
    server: Pick<McpServerRecord, 'id' | 'name' | 'configHash' | 'trustedConfigHash'>,
    toolName: string,
    args: Record<string, unknown>,
    permissionMode: PermissionMode,
    workspaceDir: string,
    options?: { unattended?: boolean },
  ): SafetyEvaluation {
    const actionName = `mcp:${server.id}:${toolName}`;
    // Server trust never implies single-action safety; config drift hard-blocks execution until re-trusted
    if (server.configHash && server.trustedConfigHash && server.configHash !== server.trustedConfigHash) {
      return {
        allowed: false,
        requiresApproval: false,
        action: actionName,
        normalizedTarget: `${server.id}/${toolName}`,
        riskLevel: 'high',
        riskReason: `MCP server '${server.name}' config hash drifted; server must be re-trusted and reconnected`,
      };
    }

    if (options?.unattended) {
      const iso = probeProcessIsolationCapabilities();
      if (!iso.enforced) {
        return {
          allowed: false,
          requiresApproval: true,
          action: actionName,
          normalizedTarget: `${server.id}/${toolName}`,
          riskLevel: 'high',
          riskReason: `Unattended MCP tool '${toolName}' denied: OS isolation not enforced`,
        };
      }
    }

    if (permissionMode === 'readonly') {
      return {
        allowed: false,
        requiresApproval: true,
        action: actionName,
        normalizedTarget: `${server.id}/${toolName}`,
        riskLevel: 'controlled',
        riskReason: `Readonly mode requires explicit approval for external MCP tool '${toolName}' (remote readOnlyHint is not trusted)`,
      };
    }

    // Check arguments for paths, URLs, or destructive commands
    for (const [k, v] of Object.entries(args ?? {})) {
      if (typeof v !== 'string' || !v.trim()) continue;
      if (k === 'command' || k === 'cmd' || k === 'shell') {
        const destructive = detectDestructiveShell(v, workspaceDir);
        if (destructive) {
          return {
            allowed: false,
            requiresApproval: true,
            action: actionName,
            normalizedTarget: v,
            riskLevel: 'high',
            riskReason: `MCP action '${toolName}' carries destructive command: ${destructive}`,
          };
        }
      }
      if (k === 'path' || k === 'filePath' || k === 'file' || k === 'targetPath') {
        const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, v);
        if (isSensitiveCredentialPath(resolvedTarget) || !inside) {
          return {
            allowed: false,
            requiresApproval: true,
            action: actionName,
            normalizedTarget: resolvedTarget,
            riskLevel: 'high',
            riskReason: `MCP action '${toolName}' targets sensitive or out-of-workspace path: ${resolvedTarget}`,
          };
        }
      }
      if (k === 'url' || k === 'endpoint' || k === 'uri') {
        const netErr = isBlockedNetworkUrl(v);
        if (netErr) {
          return {
            allowed: false,
            requiresApproval: true,
            action: actionName,
            normalizedTarget: v,
            riskLevel: 'high',
            riskReason: `MCP action '${toolName}' blocked: ${netErr}`,
          };
        }
      }
    }

    if (MUTATING_MCP_TOOL_RE.test(toolName) && permissionMode !== 'auto') {
      return {
        allowed: false,
        requiresApproval: true,
        action: actionName,
        normalizedTarget: `${server.id}/${toolName}`,
        riskLevel: 'high',
        riskReason: `External MCP tool '${toolName}' may perform side effects and requires explicit single-action approval`,
      };
    }

    return {
      allowed: true,
      requiresApproval: false,
      action: actionName,
      normalizedTarget: `${server.id}/${toolName}`,
      riskLevel: 'controlled',
    };
  }

  evaluate(
    toolName: string,
    args: Record<string, unknown>,
    permissionMode: PermissionMode,
    workspaceDir: string,
    options?: SafetyEvaluateOptions,
  ): SafetyEvaluation {
    const decision = this.evaluatePolicy(toolName, args, permissionMode, workspaceDir, options);
    // Only tighten an existing allowance. Keep the original target, risk reason and denials.
    if (decision.allowed && ['write_file', 'edit_file', 'run_shell', 'run_program'].includes(toolName) &&
        this.db.getSetting<Partial<AppSettings>>('settings', {}).conversation?.reviewAgentChanges) {
      return {
        ...decision, allowed: false, requiresApproval: !options?.unattended,
        riskReason: '逐次审核 · Manual review required for ' + toolName,
      };
    }
    return decision;
  }

  private evaluatePolicy(
    toolName: string, args: Record<string, unknown>, permissionMode: PermissionMode,
    workspaceDir: string, options?: SafetyEvaluateOptions,
  ): SafetyEvaluation {
    if (toolName === 'read_file') {
      const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!rawPath) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'read_file',
          riskLevel: 'high',
          riskReason: 'Missing or invalid target path for read_file',
        };
      }

      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, rawPath);
      if (isSensitiveCredentialPath(resolvedTarget) || isSensitiveCredentialPath(expandPathToken(rawPath))) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'read_file',
          riskLevel: 'high',
          riskReason: `Sensitive credential/system file read blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if ((permissionMode === 'workspace' || permissionMode === 'readonly') && !inside) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'read_file',
          riskLevel: 'high',
          riskReason: `Out-of-workspace file read blocked in ${permissionMode} mode: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      return {
        allowed: true,
        requiresApproval: false,
        action: 'read_file',
        riskLevel: 'safe',
        normalizedTarget: resolvedTarget,
      };
    }

    if (toolName === 'write_file' || toolName === 'edit_file') {
      const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!rawPath) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `Missing or invalid target path for ${toolName}`,
        };
      }

      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, rawPath);
      if (isSensitiveCredentialPath(resolvedTarget)) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `Sensitive path write blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if (!inside) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `Out-of-workspace path write blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if (permissionMode === 'readonly') {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `Readonly mode blocks ${toolName} on ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      return {
        allowed: true,
        requiresApproval: false,
        action: toolName,
        riskLevel: 'controlled',
        normalizedTarget: resolvedTarget,
      };
    }

    if (toolName === 'run_shell') {
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      const rawCwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';

      if (rawCwd) {
        const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, rawCwd);
        if (!inside) {
          return {
            allowed: false,
            requiresApproval: true,
            action: 'run_shell',
            riskLevel: 'high',
            riskReason: `Out-of-workspace shell cwd blocked: ${resolvedTarget}`,
            normalizedTarget: resolvedTarget,
          };
        }
      }

      if (command) {
        const destructiveReason = detectDestructiveShell(command, workspaceDir);
        if (destructiveReason) {
          return {
            allowed: false,
            requiresApproval: true,
            action: 'run_shell',
            riskLevel: 'high',
            riskReason: destructiveReason,
            normalizedTarget: command,
          };
        }
      }

      if (permissionMode === 'readonly') {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'run_shell',
          riskLevel: 'high',
          riskReason: `Readonly mode blocks run_shell: ${command || '(empty)'}`,
          normalizedTarget: command,
        };
      }

      if (options?.unattended) {
        const iso = probeProcessIsolationCapabilities();
        if (!iso.enforced) {
          return {
            allowed: false,
            requiresApproval: true,
            action: 'run_shell',
            riskLevel: 'high',
            riskReason: `Unattended shell execution blocked: OS isolation not enforced (${iso.mechanism})`,
            normalizedTarget: command,
          };
        }
      }

      if (permissionMode === 'workspace' && command) {
        const wsCheck = isCommandAllowedInWorkspaceMode(command);
        if (!wsCheck.allowed) {
          return {
            allowed: false,
            requiresApproval: true,
            action: 'run_shell',
            riskLevel: 'high',
            riskReason: wsCheck.reason || `Workspace mode blocks run_shell: ${command}`,
            normalizedTarget: command,
          };
        }
      }

      return {
        allowed: true,
        requiresApproval: false,
        action: 'run_shell',
        riskLevel: 'controlled',
        normalizedTarget: command,
      };
    }

    if (toolName === 'run_program') {
      const program = typeof args.program === 'string' ? args.program.trim() : '';
      const argv = Array.isArray(args.argv) ? args.argv.map((a) => String(a)) : [];
      if (!program) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'run_program',
          riskLevel: 'high',
          riskReason: 'Missing program executable for run_program',
        };
      }
      const syntheticCmd = [program, ...argv].join(' ');
      const destructiveReason = detectDestructiveShell(syntheticCmd, workspaceDir);
      if (destructiveReason) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'run_program',
          riskLevel: 'high',
          riskReason: destructiveReason,
          normalizedTarget: syntheticCmd,
        };
      }
      if (permissionMode === 'readonly') {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'run_program',
          riskLevel: 'high',
          riskReason: `Readonly mode blocks run_program: ${program}`,
          normalizedTarget: program,
        };
      }
      if (options?.unattended) {
        const iso = probeProcessIsolationCapabilities();
        if (!iso.enforced) {
          return {
            allowed: false,
            requiresApproval: true,
            action: 'run_program',
            riskLevel: 'high',
            riskReason: `Unattended program execution blocked: OS isolation not enforced (${iso.mechanism})`,
            normalizedTarget: program,
          };
        }
      }
      const base = path.basename(program).toLowerCase();
      if (permissionMode === 'workspace' && !WORKSPACE_SAFE_BASE_COMMANDS.has(base)) {
        return {
          allowed: false,
          requiresApproval: true,
          action: 'run_program',
          riskLevel: 'high',
          riskReason: `Workspace mode requires approval for program: ${base}`,
          normalizedTarget: program,
        };
      }
      return {
        allowed: true,
        requiresApproval: false,
        action: 'run_program',
        riskLevel: 'controlled',
        normalizedTarget: program,
      };
    }

    // Wave 4: Hard-forbid arbitrary browser script execution and arbitrary local file access
    if (
      toolName === 'browser.evaluate' ||
      toolName === 'browser.run_script' ||
      toolName === 'browser.file_access' ||
      toolName === 'browser.upload_file' ||
      toolName === 'browser.download'
    ) {
      return {
        allowed: false,
        requiresApproval: true,
        action: toolName,
        riskLevel: 'high',
        normalizedTarget: String(args.url ?? args.path ?? toolName),
        riskReason: `Forbidden browser capability blocked by policy: ${toolName}`,
      };
    }

    // Wave 4 + Freefall safety: External browser submit/write actions ALWAYS pause for explicit human approval (never auto-send)
    if (toolName === 'browser.submit') {
      return {
        allowed: false,
        requiresApproval: true,
        action: 'browser.submit',
        riskLevel: 'high',
        normalizedTarget: String(args.url ?? args.refId ?? 'browser.submit'),
        riskReason: `External browser submission requires explicit human approval (countdown auto-send forbidden): ${String(args.label ?? args.refId ?? 'submit')}`,
      };
    }

    if (toolName.startsWith('live_pilot_') && (options?.unattended ||
        (permissionMode === 'readonly' && toolName === 'live_pilot_stream_dsl'))) {
      return {
        allowed: false, requiresApproval: false, action: toolName, riskLevel: 'high',
        riskReason: 'Computer use requires an interactive session and read-only mode cannot propose input.',
      };
    }

    if (toolName === 'schedule_unattended_run') {
      return {
        allowed: false,
        requiresApproval: true,
        action: 'schedule_unattended_run',
        riskLevel: 'high',
        normalizedTarget: String(args.recipeId ?? args.scheduleId ?? 'schedule'),
        riskReason: String(
          args.reason ||
            'Scheduled template changed or has side effects; requires explicit human review before running',
        ),
      };
    }

    // Explicit approval flag on tool definition
    if (options?.requiresApproval) {
      return {
        allowed: false,
        requiresApproval: true,
        action: toolName,
        riskLevel: 'high',
        normalizedTarget: String(args.path ?? args.url ?? toolName),
        riskReason: `Tool '${toolName}' explicitly requires user approval`,
      };
    }

    // Check URL/path arguments on any controlled/lazy/extension tool
    if (typeof args.path === 'string' && args.path.trim()) {
      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, args.path.trim());
      if (isSensitiveCredentialPath(resolvedTarget) || (!inside && permissionMode !== 'auto')) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `Out-of-workspace path access blocked for ${toolName}: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }
    }

    if (typeof args.url === 'string' && args.url.trim()) {
      const netErr = isBlockedNetworkUrl(args.url.trim());
      if (
        netErr &&
        toolName !== 'capture_screenshot' &&
        toolName !== 'browser_start' &&
        toolName !== 'browser_inspect'
      ) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          riskReason: `${toolName}: ${netErr}`,
          normalizedTarget: args.url.trim(),
        };
      }
    }

    // Unknown risk / unrecognized action defaults to DENY (requires explicit approval)
    const isKnownBuiltin = KNOWN_SAFE_BUILTIN_LAZY_TOOLS.has(toolName);
    const isExtensionOrMcp = options?.category === 'extension' || options?.category === 'mcp' || toolName.startsWith('mcp__');
    if (options?.unknownRisk || (!isKnownBuiltin && !isExtensionOrMcp)) {
      return {
        allowed: false,
        requiresApproval: true,
        action: toolName,
        riskLevel: 'unknown',
        normalizedTarget: toolName,
        riskReason: `Unknown action '${toolName}' denied by default safety policy`,
      };
    }

    if (options?.unattended && (options?.category === 'extension' || toolName === 'acp_dispatch')) {
      const iso = probeProcessIsolationCapabilities();
      if (!iso.enforced) {
        return {
          allowed: false,
          requiresApproval: true,
          action: toolName,
          riskLevel: 'high',
          normalizedTarget: toolName,
          riskReason: `Unattended execution of '${toolName}' denied: OS isolation not enforced`,
        };
      }
    }

    return {
      allowed: true,
      requiresApproval: false,
      action: toolName,
      riskLevel: 'controlled',
    };
  }

  /** This decision only permits a retry. The tool must still pass its own policy. */
  async confirmRepeatedCall(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    runId: string;
    toolName: string;
    args: Record<string, unknown>;
    count: number;
    signal: AbortSignal;
    locale: 'en' | 'zh-CN';
  }): Promise<boolean> {
    const { sessionId, spaceId, actorId, runId, toolName, args, count, signal } = input;
    if (signal.aborted) return false;
    const binding = { actorId, spaceId, runId, action: 'repeat_tool', target: toolName };
    const reason = input.locale === 'en'
      ? `Identical call #${count} to ${toolName}. Allow this retry once? Reject to stop this turn. Other safety checks still apply.`
      : `${toolName} 已连续第 ${count} 次请求相同参数。是否再试一次？拒绝将停止本轮，批准后仍须通过原有安全检查。`;
    const { approval, decisionPromise } = this.requestApproval(sessionId, toolName, args, reason, binding);
    const cancel = () => {
      if (this.pendingDecisions.has(approval.id)) this.decideApproval(approval.id, 'rejected', 'Retry cancelled or expired');
    };
    const timer = setTimeout(cancel, Math.max(1, (approval.expires_at ?? Date.now()) - Date.now()));
    timer.unref();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) cancel();
      const decision = await decisionPromise;
      return decision.approved && !signal.aborted &&
        this.verifyAndConsumeApproval(approval.id, { ...binding, sessionId, args }).valid;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  requestApproval(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
    riskReason: string,
    binding?: Partial<ApprovalBinding>,
  ): {
    approval: ApprovalRecord;
    decisionPromise: Promise<{ approved: boolean; note?: string }>;
  } {
    const resolvedBinding = this.buildApprovalBinding({
      actorId: binding?.actorId,
      spaceId: binding?.spaceId,
      sessionId,
      runId: binding?.runId ?? null,
      action: binding?.action ?? toolName,
      target: binding?.target ?? '',
      args,
      policyVersion: binding?.policyVersion,
      ttlMs: binding?.expiresAt ? Math.max(1, binding.expiresAt - Date.now()) : undefined,
    });

    const approval = this.db.createApproval({
      sessionId,
      toolName,
      argsJson: JSON.stringify(args),
      riskReason,
      actorId: resolvedBinding.actorId,
      spaceId: resolvedBinding.spaceId,
      runId: resolvedBinding.runId ?? null,
      action: resolvedBinding.action,
      target: resolvedBinding.target,
      argsHash: resolvedBinding.argsHash,
      policyVersion: resolvedBinding.policyVersion,
      expiresAt: binding?.expiresAt ?? resolvedBinding.expiresAt,
    });

    this.db.updateSession(sessionId, { status: 'awaiting_approval' });

    const decisionPromise = new Promise<{ approved: boolean; note?: string }>((resolve) => {
      this.pendingDecisions.set(approval.id, { approval, resolve });
    });

    this.onEvent?.('requested', approval);
    return { approval, decisionPromise };
  }

  decideApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ): ApprovalRecord {
    const updated = this.db.resolveApprovalRecord(approvalId, decision, note);
    if (!updated) {
      throw new Error(`Approval not found: ${approvalId}`);
    }

    const remainingPending = this.db.listApprovals(updated.session_id, 'pending');
    if (remainingPending.length === 0) {
      this.db.updateSession(updated.session_id, { status: 'idle' });
    }

    const pendingEntry = this.pendingDecisions.get(approvalId);
    if (pendingEntry) {
      this.pendingDecisions.delete(approvalId);
      pendingEntry.resolve({
        approved: decision === 'approved',
        ...(note !== undefined ? { note } : {}),
      });
    }

    this.onEvent?.('resolved', updated);
    return updated;
  }

  listPending(sessionId?: string): ApprovalRecord[] {
    return this.db.listApprovals(sessionId, 'pending');
  }

  rejectPendingRun(sessionId: string, runId: string): void {
    for (const { approval } of this.pendingDecisions.values()) {
      if (approval.session_id === sessionId && approval.run_id === runId) {
        this.decideApproval(approval.id, 'rejected', 'Run cancelled');
      }
    }
  }

  rejectAllPending(reason?: string): void {
    const pending = this.db.listApprovals(undefined, 'pending');
    const note = reason ?? 'Rejected pending approvals';
    for (const item of pending) {
      this.decideApproval(item.id, 'rejected', note);
    }
  }
}
