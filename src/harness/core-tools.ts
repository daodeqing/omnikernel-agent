import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import type { OmniDatabase } from '../storage/database.js';
import type { SessionTree } from '../storage/session-tree.js';
import type { PermissionMode, ToolCall, ToolDefinition, ToolResult } from '../types.js';

export const CORE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'read_file',
    description: 'Read UTF-8 file lines.',
    core: true,
    category: 'core',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        startLine: { type: 'number', description: '1-based start line' },
        endLine: { type: 'number', description: '1-based end line' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Write full file content (creates checkpoint).',
    core: true,
    category: 'core',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        content: { type: 'string', description: 'Full file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace exact target text in file (creates checkpoint).',
    core: true,
    category: 'core',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        target: { type: 'string', description: 'Exact text to match' },
        replacement: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'run_shell',
    description: 'Run shell command in workspace.',
    core: true,
    category: 'core',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command' },
        cwd: { type: 'string', description: 'Working directory' },
        timeoutMs: { type: 'number', description: 'Timeout ms (default 30000)' },
      },
      required: ['command'],
    },
  },
];

export interface CoreExecutionContext {
  sessionId: string;
  workspaceDir: string;
  permissionMode: PermissionMode;
  messageId?: string;
  actorId?: string;
  spaceId?: string;
  runId?: string;
  invocationSource?: 'model' | 'manual' | 'recipe';
  requireActivation?: boolean;
  memoryDisabled?: boolean;
  unattended?: boolean;
  approvalId?: string;
  policyVersion?: number;
  emitOutput?: (chunk: string) => void;
}

const MAX_READ_CHARS = 80_000;
const MAX_SHELL_OUTPUT_CHARS = 64_000;
const DEFAULT_SHELL_TIMEOUT_MS = 30_000;

export type AutoDiagnoseFn = (
  filePath: string,
  workspaceDir: string,
) => Promise<string | null>;

export class CoreToolExecutor {
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly safetyGuard: SafetyGuard;
  private autoDiagnose?: AutoDiagnoseFn;

  constructor(deps: {
    db: OmniDatabase;
    sessionTree: SessionTree;
    safetyGuard: SafetyGuard;
  }) {
    this.db = deps.db;
    this.sessionTree = deps.sessionTree;
    this.safetyGuard = deps.safetyGuard;
  }

  setAutoDiagnose(fn: AutoDiagnoseFn): void {
    this.autoDiagnose = fn;
  }

  async authorizeControlledTool(
    toolName: string,
    args: Record<string, unknown>,
    ctx: CoreExecutionContext,
    opts?: { category?: string; requiresApproval?: boolean; unknownRisk?: boolean },
  ): Promise<{ allowed: boolean; approvalId?: string; reason?: string }> {
    const session = this.db.getSession(ctx.sessionId);
    const spaceId = ctx.spaceId || session?.space_id || 'default-space';
    const actorId = ctx.actorId || 'local-master';
    const evaluation = this.safetyGuard.evaluate(
      toolName,
      args,
      ctx.permissionMode,
      ctx.workspaceDir,
      {
        category: opts?.category,
        requiresApproval: opts?.requiresApproval,
        unknownRisk: opts?.unknownRisk,
        unattended: ctx.unattended,
        actorId,
        spaceId,
      },
    );

    if (evaluation.allowed) {
      return { allowed: true };
    }

    const action = evaluation.action || toolName;
    const target = evaluation.normalizedTarget ?? '';

    // If caller supplied an existing pre-approved approvalId, strictly verify binding & single-use consumption!
    if (ctx.approvalId) {
      const check = this.safetyGuard.verifyAndConsumeApproval(ctx.approvalId, {
        actorId,
        spaceId,
        sessionId: ctx.sessionId,
        runId: ctx.runId ?? null,
        action,
        target,
        args,
        policyVersion: ctx.policyVersion,
      });
      if (check.valid) {
        return { allowed: true, approvalId: ctx.approvalId };
      }
      return {
        allowed: false,
        approvalId: ctx.approvalId,
        reason: check.reason || `Approval '${ctx.approvalId}' is invalid for final arguments`,
      };
    }

    if (ctx.unattended || !evaluation.requiresApproval) {
      return {
        allowed: false,
        reason: evaluation.riskReason || `Tool '${toolName}' blocked by SafetyGuard`,
      };
    }

    const reason = evaluation.riskReason || `Tool ${toolName} requires explicit approval`;
    const { approval, decisionPromise } = this.safetyGuard.requestApproval(
      ctx.sessionId,
      toolName,
      args,
      reason,
      {
        actorId,
        spaceId,
        runId: ctx.runId ?? null,
        action,
        target,
      },
    );
    const decision = await decisionPromise;
    if (!decision.approved) {
      return {
        allowed: false,
        approvalId: approval.id,
        reason: `Blocked by SafetyGuard (${approval.id}): ${reason}${decision.note ? ` — ${decision.note}` : ''}`,
      };
    }

    const consumed = this.safetyGuard.verifyAndConsumeApproval(approval.id, {
      actorId,
      spaceId,
      sessionId: ctx.sessionId,
      runId: ctx.runId ?? null,
      action,
      target,
      args,
      policyVersion: approval.policy_version ?? undefined,
    });
    if (!consumed.valid) {
      return {
        allowed: false,
        approvalId: approval.id,
        reason: consumed.reason || `Approval '${approval.id}' invalidated before execution`,
      };
    }
    return { allowed: true, approvalId: approval.id };
  }

  async execute(call: ToolCall, ctx: CoreExecutionContext): Promise<ToolResult> {
    const args = call.arguments ?? {};

    switch (call.name) {
      case 'read_file':
      case 'write_file':
      case 'edit_file':
      case 'run_shell': {
        const auth = await this.authorizeControlledTool(call.name, args, ctx);
        if (!auth.allowed) {
          return {
            toolCallId: call.id,
            name: call.name,
            ok: false,
            blocked: true,
            ...(auth.approvalId ? { approvalId: auth.approvalId } : {}),
            output: '',
            error: auth.reason || `Tool ${call.name} blocked by SafetyGuard`,
          };
        }

        if (call.name === 'read_file') {
          return this.executeReadFile(call.id, args, ctx);
        }
        if (call.name === 'write_file') {
          return this.executeWriteFile(call.id, args, ctx);
        }
        if (call.name === 'edit_file') {
          return this.executeEditFile(call.id, args, ctx);
        }
        return this.executeRunShell(call.id, args, ctx);
      }
      default:
        return {
          toolCallId: call.id,
          name: call.name,
          ok: false,
          output: '',
          error: `Unknown core tool: ${call.name}`,
        };
    }
  }

  private async executeReadFile(
    toolCallId: string,
    args: Record<string, unknown>,
    ctx: CoreExecutionContext,
  ): Promise<ToolResult> {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    if (!rawPath) {
      return {
        toolCallId,
        name: 'read_file',
        ok: false,
        output: '',
        error: 'Missing required argument: path',
      };
    }

    const evalRead = this.safetyGuard.evaluate(
      'read_file',
      args,
      ctx.permissionMode,
      ctx.workspaceDir,
    );
    if (!evalRead.allowed) {
      return {
        toolCallId,
        name: 'read_file',
        ok: false,
        blocked: true,
        output: '',
        error: evalRead.riskReason || 'Read blocked by SafetyGuard',
      };
    }

    const targetPath = path.resolve(ctx.workspaceDir, rawPath);
    try {
      const stat = await fs.promises.stat(targetPath);
      if (stat.isDirectory()) {
        const entries = await fs.promises.readdir(targetPath, { withFileTypes: true });
        const listing = entries
          .slice(0, 200)
          .map((e) => `${e.isDirectory() ? '[dir]' : '[file]'} ${e.name}`)
          .join('\n');
        return {
          toolCallId,
          name: 'read_file',
          ok: true,
          output: listing,
          metadata: { filePath: targetPath, isDirectory: true },
        };
      }

      const raw = await fs.promises.readFile(targetPath, 'utf8');
      const lines = raw.split(/\r?\n/);
      const startLine =
        typeof args.startLine === 'number' && args.startLine >= 1
          ? Math.floor(args.startLine)
          : 1;
      const endLine =
        typeof args.endLine === 'number' && args.endLine >= startLine
          ? Math.min(lines.length, Math.floor(args.endLine))
          : lines.length;

      let output = lines.slice(startLine - 1, endLine).join('\n');
      if (output.length > MAX_READ_CHARS) {
        output = `${output.slice(0, MAX_READ_CHARS)}\n...[truncated at ${MAX_READ_CHARS} chars]`;
      }

      return {
        toolCallId,
        name: 'read_file',
        ok: true,
        output,
        metadata: {
          filePath: targetPath,
          totalLines: lines.length,
          startLine,
          endLine,
        },
      };
    } catch (error) {
      return {
        toolCallId,
        name: 'read_file',
        ok: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async executeWriteFile(
    toolCallId: string,
    args: Record<string, unknown>,
    ctx: CoreExecutionContext,
  ): Promise<ToolResult> {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : undefined;
    if (!rawPath || content === undefined) {
      return {
        toolCallId,
        name: 'write_file',
        ok: false,
        output: '',
        error: 'Missing required arguments: path and content',
      };
    }

    const targetPath = path.resolve(ctx.workspaceDir, rawPath);
    try {
      const existedBefore = fs.existsSync(targetPath);
      const previousContent = existedBefore
        ? await fs.promises.readFile(targetPath, 'utf8')
        : null;

      const checkpoint = this.sessionTree.saveCheckpoint({
        sessionId: ctx.sessionId,
        messageId: ctx.messageId ?? null,
        filePath: targetPath,
        existedBefore,
        previousContent,
        newContent: content,
      });

      await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.promises.writeFile(targetPath, content, 'utf8');

      let diagNote = '';
      if (this.autoDiagnose && /\.(?:[cm]?tsx?|[cm]?jsx?|json|py|go|rs)$/i.test(targetPath)) {
        const diagResult = await this.autoDiagnose(targetPath, ctx.workspaceDir).catch(() => null);
        if (diagResult) {
          diagNote = `\n\n${diagResult}`;
        }
      }

      return {
        toolCallId,
        name: 'write_file',
        ok: true,
        output: `Wrote ${targetPath} (${content.length} bytes)${diagNote}`,
        checkpointId: checkpoint.id,
        metadata: { filePath: targetPath, existedBefore },
      };
    } catch (error) {
      return {
        toolCallId,
        name: 'write_file',
        ok: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async executeEditFile(
    toolCallId: string,
    args: Record<string, unknown>,
    ctx: CoreExecutionContext,
  ): Promise<ToolResult> {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const target = typeof args.target === 'string' ? args.target : undefined;
    const replacement = typeof args.replacement === 'string' ? args.replacement : undefined;

    if (!rawPath || target === undefined || replacement === undefined) {
      return {
        toolCallId,
        name: 'edit_file',
        ok: false,
        output: '',
        error: 'Missing required arguments: path, target, replacement',
      };
    }

    const targetPath = path.resolve(ctx.workspaceDir, rawPath);
    try {
      if (!fs.existsSync(targetPath)) {
        return {
          toolCallId,
          name: 'edit_file',
          ok: false,
          output: '',
          error: `File not found: ${targetPath}`,
        };
      }

      const previousContent = await fs.promises.readFile(targetPath, 'utf8');
      let matchIdx = previousContent.indexOf(target);
      let effectiveTarget = target;
      let effectiveReplacement = replacement;

      if (matchIdx === -1 && previousContent.includes('\r\n') && target.includes('\n')) {
        const crlfTarget = target.replace(/\r?\n/g, '\r\n');
        matchIdx = previousContent.indexOf(crlfTarget);
        if (matchIdx !== -1) {
          effectiveTarget = crlfTarget;
          effectiveReplacement = replacement.replace(/\r?\n/g, '\r\n');
        }
      }

      if (matchIdx === -1) {
        return {
          toolCallId,
          name: 'edit_file',
          ok: false,
          output: '',
          error: `Target text not found in ${targetPath}`,
        };
      }

      const newContent =
        previousContent.slice(0, matchIdx) +
        effectiveReplacement +
        previousContent.slice(matchIdx + effectiveTarget.length);

      const checkpoint = this.sessionTree.saveCheckpoint({
        sessionId: ctx.sessionId,
        messageId: ctx.messageId ?? null,
        filePath: targetPath,
        existedBefore: true,
        previousContent,
        newContent,
      });

      await fs.promises.writeFile(targetPath, newContent, 'utf8');

      let diagNote = '';
      if (this.autoDiagnose && /\.(?:[cm]?tsx?|[cm]?jsx?|json|py|go|rs)$/i.test(targetPath)) {
        const diagResult = await this.autoDiagnose(targetPath, ctx.workspaceDir).catch(() => null);
        if (diagResult) {
          diagNote = `\n\n${diagResult}`;
        }
      }

      return {
        toolCallId,
        name: 'edit_file',
        ok: true,
        output: `Edited ${targetPath}${diagNote}`,
        checkpointId: checkpoint.id,
        metadata: { filePath: targetPath },
      };
    } catch (error) {
      return {
        toolCallId,
        name: 'edit_file',
        ok: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async executeRunShell(
    toolCallId: string,
    args: Record<string, unknown>,
    ctx: CoreExecutionContext,
  ): Promise<ToolResult> {
    const command = typeof args.command === 'string' ? args.command : '';
    if (!command.trim()) {
      return {
        toolCallId,
        name: 'run_shell',
        ok: false,
        output: '',
        error: 'Missing required argument: command',
      };
    }

    const rawCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : '';
    const cwd = rawCwd ? path.resolve(ctx.workspaceDir, rawCwd) : path.resolve(ctx.workspaceDir);
    const timeoutMs =
      typeof args.timeoutMs === 'number' && args.timeoutMs > 0
        ? Math.min(Math.floor(args.timeoutMs), 300_000)
        : DEFAULT_SHELL_TIMEOUT_MS;

    const sessionRecord = this.db.getSession(ctx.sessionId);
    void sessionRecord;

    const startedAt = Date.now();
    const isWin = process.platform === 'win32';
    const shellExe = isWin
      ? 'powershell.exe'
      : fs.existsSync('/bin/bash')
        ? '/bin/bash'
        : '/bin/sh';
    const shellArgs = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['-c', command];

    return new Promise<ToolResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;

      let child;
      try {
        child = spawn(shellExe, shellArgs, {
          cwd,
          windowsHide: true,
          env: process.env,
        });
      } catch (error) {
        resolve({
          toolCallId,
          name: 'run_shell',
          ok: false,
          output: '',
          exitCode: 1,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }, 1500).unref();
        } catch {
          // ignore
        }
      }, timeoutMs);

      const appendChunk = (target: 'stdout' | 'stderr', chunk: Buffer) => {
        const text = chunk.toString('utf8');
        if (ctx.emitOutput) {
          ctx.emitOutput(text);
        }
        if (target === 'stdout') {
          if (stdout.length < MAX_SHELL_OUTPUT_CHARS) {
            stdout += text.slice(0, MAX_SHELL_OUTPUT_CHARS - stdout.length);
          }
        } else if (stderr.length < MAX_SHELL_OUTPUT_CHARS) {
          stderr += text.slice(0, MAX_SHELL_OUTPUT_CHARS - stderr.length);
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => appendChunk('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => appendChunk('stderr', chunk));

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          toolCallId,
          name: 'run_shell',
          ok: false,
          output: [stdout, stderr].filter(Boolean).join('\n'),
          exitCode: 1,
          durationMs: Date.now() - startedAt,
          error: err.message,
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const durationMs = Date.now() - startedAt;
        const exitCode = code ?? (timedOut ? 124 : 1);
        const combined =
          stdout && stderr
            ? `${stdout.trimEnd()}\n[stderr]\n${stderr.trimEnd()}`
            : (stdout || stderr).trimEnd();
        const ok = !timedOut && exitCode === 0;
        resolve({
          toolCallId,
          name: 'run_shell',
          ok,
          output: combined,
          exitCode,
          durationMs,
          ...(timedOut
            ? { error: `Command timed out after ${timeoutMs}ms` }
            : exitCode !== 0
              ? { error: `Command exited with code ${exitCode}` }
              : {}),
        });
      });
    });
  }
}
