import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalRecord, PermissionMode } from '../types.js';
import type { OmniDatabase } from '../storage/database.js';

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

  evaluate(
    toolName: string,
    args: Record<string, unknown>,
    permissionMode: PermissionMode,
    workspaceDir: string,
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
      if (isSensitiveCredentialPath(resolvedTarget) || isSensitiveCredentialPath(expandPathToken(rawPath))) {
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
      if (isSensitiveCredentialPath(resolvedTarget)) {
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
        const wsCheck = isCommandAllowedInWorkspaceMode(command);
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

    // Other extension/tool paths: verify inside workspace when a path arg is supplied
    if (typeof args.path === 'string' && args.path.trim()) {
      const { inside, resolvedTarget } = isTargetInsideWorkspace(workspaceDir, args.path.trim());
      if (isSensitiveCredentialPath(resolvedTarget) || (!inside && permissionMode !== 'auto')) {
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
