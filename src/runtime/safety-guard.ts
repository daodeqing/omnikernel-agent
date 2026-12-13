import fs from 'node:fs';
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

const DESTRUCTIVE_VERB_PATTERN =
  /\b(?:rm|mv|cp|chmod|chown|truncate|unlink|shred|del|erase|rmdir|rd|Remove-Item|Move-Item|Clear-Content)\b/i;

const OUTSIDE_SYSTEM_TARGET_PATTERN =
  /(?:^|[\s"'=])(?:\/(?:etc|usr|var|boot|root|sys|proc|dev|bin|sbin|lib|home)?(?:\/|\s|$)|[A-Za-z]:\\(?:Windows|Program Files|Users|System32)?(?:\\|\s|$))/i;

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

function isTargetInsideWorkspace(workspaceDir: string, rawTarget: string): {
  inside: boolean;
  resolvedTarget: string;
} {
  const resolvedWorkspace = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(resolvedWorkspace, rawTarget);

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

function detectDestructiveShell(command: string, workspaceDir: string): string | null {
  for (const rule of DESTRUCTIVE_SHELL_RULES) {
    if (rule.pattern.test(command)) {
      return `${rule.reason}: ${command}`;
    }
  }

  // Check for destructive commands targeting critical system roots outside workspace
  if (DESTRUCTIVE_VERB_PATTERN.test(command) && OUTSIDE_SYSTEM_TARGET_PATTERN.test(command)) {
    const resolvedWs = path.resolve(workspaceDir);
    // Avoid flagging commands that only reference paths inside workspaceDir
    const mentionsWorkspace = command.includes(resolvedWs);
    if (!mentionsWorkspace) {
      return `Potentially destructive shell operation targeting system/external path: ${command}`;
    }
  }

  // Direct disk/root output redirection (`> /dev/sda`, `> /etc/passwd`, `> C:\Windows\...`)
  if (/(?:^|[^>])>\s*(?:\/dev\/|\/etc\/|\/boot\/|[A-Za-z]:\\Windows\\)/i.test(command)) {
    return `Direct redirection to protected system path: ${command}`;
  }

  return null;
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

      return {
        allowed: true,
        requiresApproval: false,
        normalizedTarget: command,
      };
    }

    // read_file and other non-destructive tools
    if (typeof args.path === 'string' && args.path.trim()) {
      const resolvedTarget = path.resolve(path.resolve(workspaceDir), args.path.trim());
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
