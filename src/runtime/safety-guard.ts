import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalRecord, PermissionMode } from '../types.js';
import type { OmniDatabase } from '../storage/database.js';

/**
 * Cowork-class defense-in-depth SafetyGuard.
 *
 * Security boundary note (honest engineering):
 * - This module enforces strict workspace path boundaries, sensitive-path blocks,
 *   recursive shell-wrapper inspection (modeled on openai/codex), and a minimal
 *   read-only shell allowlist in `workspace` mode.
 * - Arbitrary script runners (`node`, `python`, `npm`, `npx`, `find`, `cat`, `env`)
 *   are NEVER auto-allowed in `workspace` mode and NEVER eligible for blanket
 *   session-prefix allowlisting (preventing `write_file("package.json") -> npm test`
 *   prompt-injection bypasses).
 * - Full non-interactive execution isolation for arbitrary code requires an OS-level
 *   sandbox (Linux bwrap/Landlock, macOS Seatbelt, Windows AppContainer).
 */

export interface SafetyEvaluation {
  allowed: boolean;
  requiresApproval: boolean;
  riskReason?: string;
  normalizedTarget?: string;
}

interface DestructiveRule {
  pattern: RegExp;
  reason: string;
}

const MAX_WRAPPER_DEPTH = 8;

const DESTRUCTIVE_SHELL_RULES: DestructiveRule[] = [
  {
    pattern: /\brm\s+(?:--?[a-zA-Z0-9-]+\s+)*(?:-[a-zA-Z]*[rf][a-zA-Z]*|--recursive\b|--force\b)/i,
    reason: 'Destructive file deletion command (rm -r / rm -f)',
  },
  {
    pattern: /\bRemove-Item\b[^\n;|&]*(?:-Recurse|-Force)\b/i,
    reason: 'PowerShell destructive deletion command (Remove-Item -Recurse/-Force)',
  },
  {
    pattern: /\b(?:del|erase)\s+(?:[^\n|;&]*\s)?\/[sqf]\b/i,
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
    pattern: /\bfind\b[^\n;|&]*(?:-delete\b|-exec\b|-execdir\b)/i,
    reason: 'Destructive or arbitrary-execution find invocation (find -delete/-exec)',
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

/**
 * Strictly side-effect-free read-only commands allowed in `workspace` mode
 * (after verifying all path arguments stay inside workspaceDir).
 * Arbitrary code executors (node/python/npm/npx/go/cargo), file dumpers (cat/head/tail/find),
 * and env dumpers (env/printenv) are intentionally EXCLUDED.
 */
const WORKSPACE_SAFE_BASE_COMMANDS = new Set([
  'pwd',
  'ls',
  'dir',
  'wc',
  'rg',
  'grep',
  'echo',
  'printf',
  'which',
  'where',
  'true',
  'false',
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

const GIT_BRANCH_MUTATING_FLAGS = new Set([
  '-d',
  '-D',
  '--delete',
  '-m',
  '-M',
  '--move',
  '-c',
  '-C',
  '--copy',
  '-f',
  '--force',
  '--set-upstream-to',
  '--unset-upstream',
]);

const NEVER_SESSION_ALLOWLIST_BINARIES = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python',
  'python3',
  'pip',
  'pip3',
  'sh',
  'bash',
  'zsh',
  'dash',
  'cmd',
  'powershell',
  'pwsh',
  'sudo',
  'env',
  'printenv',
  'eval',
  'exec',
  'find',
  'xargs',
  'curl',
  'wget',
]);

const SHELL_WRAPPER_BINARIES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

function normalizeExecutableName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || raw;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, '');
}

function isSensitiveCredentialPath(rawOrResolved: string, isOutsideWorkspace = false): boolean {
  const norm = rawOrResolved.replace(/\\/g, '/').toLowerCase();
  const baseName = norm.split('/').pop() || '';
  const homeNorm = os.homedir().replace(/\\/g, '/').toLowerCase();

  if (
    norm.includes('/.ssh/') ||
    norm.endsWith('/.ssh') ||
    baseName === 'id_rsa' ||
    baseName === 'id_ed25519' ||
    baseName === 'id_ecdsa' ||
    norm.includes('/.aws/credentials') ||
    norm.includes('/.aws/config') ||
    norm.includes('/.gnupg') ||
    norm.endsWith('/.netrc') ||
    norm.endsWith('/.npmrc') ||
    norm.endsWith('/daemon-token.secret') ||
    norm === '/etc/shadow' ||
    norm === '/etc/passwd' ||
    norm === '/etc/sudoers' ||
    norm.includes('/system32/config/sam') ||
    norm.includes('/system32/config/system') ||
    (homeNorm.length > 1 &&
      (norm.startsWith(`${homeNorm}/.ssh`) ||
        norm.startsWith(`${homeNorm}/.aws`) ||
        norm.startsWith(`${homeNorm}/.gnupg`)))
  ) {
    return true;
  }

  if (isOutsideWorkspace && (baseName === '.env' || baseName.startsWith('.env.'))) {
    return true;
  }

  return false;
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
  if (trimmed === '$HOME' || trimmed === '${HOME}' || trimmed.toUpperCase() === '%USERPROFILE%') {
    return home;
  }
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
      if (quote === ch) quote = null;
      else if (!quote) quote = ch;
      out += ch;
      continue;
    }
    if (!quote && ch === '#') {
      const prev = i === 0 ? ' ' : command[i - 1];
      if (/[\s;|&]/.test(prev)) {
        while (i < command.length && command[i] !== '\n') i += 1;
        if (i < command.length && command[i] === '\n') out += '\n';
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
      if (quote === ch) quote = null;
      else if (!quote) quote = ch;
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
      if (quote === ch) quote = null;
      else if (!quote) quote = ch;
      else cur += ch;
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
  if (hasContent || cur.length > 0) tokens.push(cur);
  return tokens;
}

function looksLikePathToken(token: string): boolean {
  if (!token || token.startsWith('-')) return false;
  if (/^https?:\/\//i.test(token)) return false;
  return (
    token.startsWith('/') ||
    token.startsWith('~/') ||
    token === '~' ||
    token.startsWith('$HOME') ||
    token.startsWith('${HOME}') ||
    token.toUpperCase().startsWith('%USERPROFILE%') ||
    token.startsWith('../') ||
    token.startsWith('..\\') ||
    token === '..' ||
    token.includes('/../') ||
    token.includes('\\..\\') ||
    /^[A-Za-z]:[\\/]/.test(token)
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

/**
 * Unwrap nested shell wrappers (`sudo`, `env`, `sh -c`, `bash -lc`, `powershell -Command`, `cmd /c`)
 * following openai/codex fail-closed bounded wrapper recursion.
 */
function unwrapNestedCommand(tokens: string[]): { innerCommand: string } | { innerTokens: string[] } | null {
  if (tokens.length === 0) return null;
  const verb = normalizeExecutableName(tokens[0]);

  if (verb === 'sudo') {
    let idx = 1;
    while (idx < tokens.length && tokens[idx].startsWith('-')) {
      if (tokens[idx] === '-u' || tokens[idx] === '-g' || tokens[idx] === '-C') idx += 2;
      else idx += 1;
    }
    return idx < tokens.length ? { innerTokens: tokens.slice(idx) } : null;
  }

  if (verb === 'env') {
    let idx = 1;
    while (idx < tokens.length) {
      const arg = tokens[idx];
      if (arg === '--') {
        idx += 1;
        break;
      }
      if (arg === '-i' || arg === '--ignore-environment' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
        idx += 1;
        continue;
      }
      if (arg === '-u' || arg === '--unset') {
        idx += 2;
        continue;
      }
      break;
    }
    return idx < tokens.length ? { innerTokens: tokens.slice(idx) } : null;
  }

  if (SHELL_WRAPPER_BINARIES.has(verb)) {
    for (let i = 1; i < tokens.length - 1; i += 1) {
      if (/^-[a-z]*c[a-z]*$/i.test(tokens[i])) {
        return { innerCommand: tokens[i + 1] };
      }
    }
  }

  if (verb === 'cmd') {
    for (let i = 1; i < tokens.length - 1; i += 1) {
      if (/^\/[ck]$/i.test(tokens[i])) {
        return { innerCommand: tokens.slice(i + 1).join(' ') };
      }
    }
  }

  if (verb === 'powershell' || verb === 'pwsh') {
    for (let i = 1; i < tokens.length - 1; i += 1) {
      if (/^-(?:c|command|encodedcommand)$/i.test(tokens[i])) {
        return { innerCommand: tokens.slice(i + 1).join(' ') };
      }
    }
  }

  return null;
}

function detectDestructiveShell(command: string, workspaceDir: string, depth = 0): string | null {
  if (depth > MAX_WRAPPER_DEPTH) {
    return 'Deeply nested command wrapper depth limit exceeded (fail-closed)';
  }

  for (const rule of DESTRUCTIVE_SHELL_RULES) {
    if (rule.pattern.test(command)) {
      return `${rule.reason}: ${command}`;
    }
  }

  const segments = splitShellSegments(command);
  for (const segment of segments) {
    const redirTargets = extractRedirectionTargets(segment);
    for (const redir of redirTargets) {
      const check = isTargetInsideWorkspace(workspaceDir, redir);
      if (
        isSensitiveCredentialPath(check.resolvedTarget, !check.inside) ||
        isSensitiveCredentialPath(expandPathToken(redir), !check.inside)
      ) {
        return `Redirection to sensitive system/credential path blocked: ${redir}`;
      }
      if (!check.inside) {
        return `Shell redirection outside workspace blocked: ${check.resolvedTarget}`;
      }
    }

    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    let cmdIdx = 0;
    while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx])) {
      cmdIdx += 1;
    }
    const sliced = tokens.slice(cmdIdx);
    if (sliced.length === 0) continue;

    const baseVerb = normalizeExecutableName(sliced[0]);

    const unwrapped = unwrapNestedCommand(sliced);
    if (unwrapped) {
      const innerStr =
        'innerCommand' in unwrapped ? unwrapped.innerCommand : unwrapped.innerTokens.join(' ');
      const innerHit = detectDestructiveShell(innerStr, workspaceDir, depth + 1);
      if (innerHit) return innerHit;
    }

    // Sensitive path check across ALL tokens of any shell command
    for (const tok of sliced.slice(1)) {
      const candidate = tok.includes('=') ? tok.split('=').slice(1).join('=') : tok;
      const lowerCand = candidate.toLowerCase();
      const mentionsSensitiveName =
        lowerCand.includes('daemon-token.secret') ||
        lowerCand.includes('id_rsa') ||
        lowerCand.includes('id_ed25519') ||
        lowerCand.includes('.ssh') ||
        lowerCand.includes('.gnupg') ||
        lowerCand.includes('.aws/credentials');
      const wsCheck = isTargetInsideWorkspace(workspaceDir, candidate);
      if (
        (looksLikePathToken(candidate) || mentionsSensitiveName) &&
        (isSensitiveCredentialPath(expandPathToken(candidate), !wsCheck.inside) ||
          isSensitiveCredentialPath(wsCheck.resolvedTarget, !wsCheck.inside))
      ) {
        return `Shell command touching sensitive credential/system path blocked: ${candidate}`;
      }
    }

    const isMutatingVerb =
      MUTATING_SHELL_VERBS.has(baseVerb) ||
      (baseVerb === 'sed' && sliced.some((t) => /^-[a-z]*i/i.test(t) || t === '--in-place'));

    if (isMutatingVerb) {
      for (const arg of sliced.slice(1)) {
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

function isCommandAllowedInWorkspaceMode(
  command: string,
  workspaceDir: string,
  sessionExactAllowlist?: Set<string>,
): { allowed: boolean; reason?: string } {
  if (/`[^`]*`|\$\([^)]*\)/.test(command)) {
    return { allowed: false, reason: 'Subshell substitution requires approval in workspace mode' };
  }

  const normalizedCommand = command.trim().replace(/\s+/g, ' ');
  if (sessionExactAllowlist?.has(normalizedCommand)) {
    return { allowed: true };
  }

  const segments = splitShellSegments(command);
  if (segments.length === 0) {
    return { allowed: false, reason: 'Empty shell command' };
  }

  for (const segment of segments) {
    if (extractRedirectionTargets(segment).length > 0) {
      return {
        allowed: false,
        reason: `Output redirection requires approval in workspace mode: ${segment}`,
      };
    }

    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    let cmdIdx = 0;
    while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx])) {
      cmdIdx += 1;
    }
    const sliced = tokens.slice(cmdIdx);
    if (sliced.length === 0) continue;

    const base = normalizeExecutableName(sliced[0]);

    // Check EVERY path-like argument in workspace mode (prevents out-of-workspace reads via rg/ls/git -C/etc.)
    for (const arg of sliced.slice(1)) {
      const candidate = arg.startsWith('--') && arg.includes('=') ? arg.split('=').slice(1).join('=') : arg;
      if (!looksLikePathToken(candidate)) continue;
      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, candidate);
      if (!inside) {
        return {
          allowed: false,
          reason: `Workspace mode requires approval for out-of-workspace path argument: ${resolvedTarget}`,
        };
      }
    }

    if (base === 'git') {
      let subIdx = 1;
      while (subIdx < sliced.length && sliced[subIdx].startsWith('-')) {
        const flag = sliced[subIdx];
        if (flag === '-c' || flag.startsWith('-c=')) {
          return {
            allowed: false,
            reason: 'Workspace mode requires approval for git -c config override',
          };
        }
        if (flag === '-C' || flag === '--git-dir' || flag === '--work-tree') {
          const dirArg = sliced[subIdx + 1];
          if (dirArg) {
            const check = isTargetInsideWorkspace(workspaceDir, dirArg);
            if (!check.inside) {
              return {
                allowed: false,
                reason: `Workspace mode blocks git directory outside workspace: ${check.resolvedTarget}`,
              };
            }
          }
          subIdx += 2;
        } else {
          subIdx += 1;
        }
      }
      const sub = (sliced[subIdx] || '').toLowerCase();
      if (!sub || !WORKSPACE_SAFE_GIT_SUBCOMMANDS.has(sub)) {
        return {
          allowed: false,
          reason: `Workspace mode requires approval for mutating git command: git ${sub || '(unknown)'}`,
        };
      }
      if (sub === 'branch') {
        const branchArgs = sliced.slice(subIdx + 1);
        const hasMutating = branchArgs.some(
          (arg) =>
            GIT_BRANCH_MUTATING_FLAGS.has(arg) ||
            (!arg.startsWith('-') && !branchArgs.includes('--list') && !branchArgs.includes('-l')),
        );
        if (hasMutating) {
          return {
            allowed: false,
            reason: 'Workspace mode requires approval for mutating git branch command',
          };
        }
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

export class SafetyGuard {
  private readonly db: OmniDatabase;
  private readonly onEvent?: (event: 'requested' | 'resolved', approval: ApprovalRecord) => void;
  private readonly pendingDecisions = new Map<string, PendingDecisionEntry>();
  private readonly sessionExactAllowlist = new Map<string, Set<string>>();

  constructor(
    db: OmniDatabase,
    onEvent?: (event: 'requested' | 'resolved', approval: ApprovalRecord) => void,
  ) {
    this.db = db;
    this.onEvent = onEvent;
  }

  /**
   * Remember an EXACT single-segment non-script command for the current session only.
   * Refuses arbitrary code/script runners (node/npm/python/sh/etc.) and chained commands
   * to prevent prompt-injection bypasses via `write_file("package.json")`.
   */
  rememberExactSessionCommand(sessionId: string, command: string, workspaceDir: string): boolean {
    const normalized = command.trim().replace(/\s+/g, ' ');
    if (!normalized) return false;
    if (/[;|&`\n<>]|\$\(/.test(normalized)) return false;
    if (detectDestructiveShell(normalized, workspaceDir)) return false;

    const tokens = tokenizeShellSegment(normalized);
    if (tokens.length === 0) return false;
    const base = normalizeExecutableName(tokens[0]);
    if (NEVER_SESSION_ALLOWLIST_BINARIES.has(base)) return false;

    for (const arg of tokens.slice(1)) {
      const candidate = arg.startsWith('--') && arg.includes('=') ? arg.split('=').slice(1).join('=') : arg;
      if (looksLikePathToken(candidate) && !isTargetInsideWorkspace(workspaceDir, candidate).inside) {
        return false;
      }
    }

    let set = this.sessionExactAllowlist.get(sessionId);
    if (!set) {
      set = new Set<string>();
      this.sessionExactAllowlist.set(sessionId, set);
    }
    set.add(normalized);
    return true;
  }

  clearSessionAllowlist(sessionId: string): void {
    this.sessionExactAllowlist.delete(sessionId);
  }

  evaluate(
    toolName: string,
    args: Record<string, unknown>,
    permissionMode: PermissionMode,
    workspaceDir: string,
    sessionId?: string,
  ): SafetyEvaluation {
    if (toolName === 'read_file') {
      const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!rawPath) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: 'Missing or invalid target path for read_file',
        };
      }

      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, rawPath);
      if (
        isSensitiveCredentialPath(resolvedTarget, !inside) ||
        isSensitiveCredentialPath(expandPathToken(rawPath), !inside)
      ) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Sensitive credential/system file read blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if ((permissionMode === 'workspace' || permissionMode === 'readonly') && !inside) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Out-of-workspace file read blocked in ${permissionMode} mode: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      return {
        allowed: true,
        requiresApproval: false,
        normalizedTarget: resolvedTarget,
      };
    }

    if (toolName === 'write_file' || toolName === 'edit_file') {
      const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!rawPath) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Missing or invalid target path for ${toolName}`,
        };
      }

      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, rawPath);
      if (isSensitiveCredentialPath(resolvedTarget, !inside)) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Sensitive path write blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if (!inside) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Out-of-workspace path write blocked: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      if (permissionMode === 'readonly') {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Readonly mode blocks ${toolName} on ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }

      return {
        allowed: true,
        requiresApproval: false,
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
            riskReason: destructiveReason,
            normalizedTarget: command,
          };
        }
      }

      if (permissionMode === 'readonly') {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Readonly mode blocks run_shell: ${command || '(empty)'}`,
          normalizedTarget: command,
        };
      }

      if (permissionMode === 'workspace' && command) {
        const exactAllow = sessionId ? this.sessionExactAllowlist.get(sessionId) : undefined;
        const wsCheck = isCommandAllowedInWorkspaceMode(command, workspaceDir, exactAllow);
        if (!wsCheck.allowed) {
          return {
            allowed: false,
            requiresApproval: true,
            riskReason: wsCheck.reason || `Workspace mode blocks run_shell: ${command}`,
            normalizedTarget: command,
          };
        }
      }

      return {
        allowed: true,
        requiresApproval: false,
        normalizedTarget: command,
      };
    }

    if (typeof args.path === 'string' && args.path.trim()) {
      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, args.path.trim());
      if (isSensitiveCredentialPath(resolvedTarget, !inside) || (!inside && permissionMode !== 'auto')) {
        return {
          allowed: false,
          requiresApproval: true,
          riskReason: `Out-of-workspace path access blocked for ${toolName}: ${resolvedTarget}`,
          normalizedTarget: resolvedTarget,
        };
      }
      return {
        allowed: true,
        requiresApproval: false,
        normalizedTarget: resolvedTarget,
      };
    }

    return {
      allowed: true,
      requiresApproval: false,
    };
  }

  requestApproval(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
    riskReason: string,
  ): {
    approval: ApprovalRecord;
    decisionPromise: Promise<{ approved: boolean; note?: string }>;
  } {
    const approval = this.db.createApproval({
      sessionId,
      toolName,
      argsJson: JSON.stringify(args),
      riskReason,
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

  rejectAllPending(reason?: string): void {
    const pending = this.db.listApprovals(undefined, 'pending');
    const note = reason ?? 'Rejected pending approvals';
    for (const item of pending) {
      this.decideApproval(item.id, 'rejected', note);
    }
  }
}
