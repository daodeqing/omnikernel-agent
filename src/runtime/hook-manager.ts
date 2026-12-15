import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentHookManager } from '../harness/agent-loop.js';
import type { OmniDatabase } from '../storage/database.js';
import type { HookContext, HookDecision, HookDefinition, HookLayer } from '../types.js';
import { ScriptSandbox } from './script-sandbox.js';

const HOOKS_KV_KEY = 'hooks';
const DEFAULT_HOOK_TIMEOUT_MS = 10_000;

export type BuiltinHookHandler = (
  ctx: HookContext,
  hook: HookDefinition,
) => Promise<Partial<HookDecision> | void> | Partial<HookDecision> | void;

export interface HookManagerOptions {
  scriptSandbox?: ScriptSandbox;
  builtinHandlers?: Record<string, BuiltinHookHandler>;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function normalizeHookDefinition(raw: unknown, fallbackIdPrefix = 'hook'): HookDefinition | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const layer = raw.layer;
  if (layer !== 'PreToolUse' && layer !== 'PostToolUse' && layer !== 'TurnEnd') {
    return null;
  }
  const type = raw.type;
  if (type !== 'shell' && type !== 'http' && type !== 'builtin' && type !== 'script') {
    return null;
  }
  const target = typeof raw.target === 'string' ? raw.target.trim() : '';
  if (!target) {
    return null;
  }

  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : `${layer}-${type}`;
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `${fallbackIdPrefix}-${crypto.createHash('sha1').update(`${layer}:${type}:${name}:${target}`).digest('hex').slice(0, 8)}`;

  return {
    id,
    name,
    layer,
    ...(typeof raw.matcher === 'string' && raw.matcher.trim()
      ? { matcher: raw.matcher.trim() }
      : {}),
    type,
    target,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    ...(typeof raw.timeoutMs === 'number' && raw.timeoutMs > 0
      ? { timeoutMs: Math.floor(raw.timeoutMs) }
      : {}),
    ...(typeof raw.failOpen === 'boolean' ? { failOpen: raw.failOpen } : {}),
  };
}

function matchesHookPattern(matcher: string | undefined, ctx: HookContext): boolean {
  if (!matcher || !matcher.trim() || matcher.trim() === '*') {
    return true;
  }

  const candidate =
    ctx.layer === 'TurnEnd' ? (ctx.turnOutput ?? 'TurnEnd') : (ctx.toolName ?? '');

  const trimmed = matcher.trim();
  if (trimmed.startsWith('/') && trimmed.endsWith('/') && trimmed.length > 2) {
    try {
      const regex = new RegExp(trimmed.slice(1, -1));
      return regex.test(candidate);
    } catch {
      return false;
    }
  }

  const parts = trimmed
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part === '*') {
      return true;
    }
    if (part.includes('*')) {
      const escaped = part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      if (new RegExp(`^${escaped}$`).test(candidate)) {
        return true;
      }
    } else if (candidate === part) {
      return true;
    }
  }

  return false;
}

function parseJsonDecision(text: string): Partial<HookDecision> | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  const tryParse = (raw: string): Partial<HookDecision> | null => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isPlainObject(parsed)) {
        return null;
      }
      const out: Partial<HookDecision> = {};
      if (typeof parsed.allow === 'boolean') {
        out.allow = parsed.allow;
      }
      if (typeof parsed.reason === 'string') {
        out.reason = parsed.reason;
      }
      if (isPlainObject(parsed.modifiedArgs)) {
        out.modifiedArgs = parsed.modifiedArgs;
      }
      if (typeof parsed.injectedNote === 'string') {
        out.injectedNote = parsed.injectedNote;
      }
      return out;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct) {
    return direct;
  }

  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('{') && line.endsWith('}')) {
      const parsed = tryParse(line);
      if (parsed) {
        return parsed;
      }
    }
  }

  return null;
}

export class HookManager implements AgentHookManager {
  private readonly db: OmniDatabase;
  private readonly defaultWorkspaceDir?: string;
  private readonly scriptSandbox: ScriptSandbox;
  private readonly builtinHandlers = new Map<string, BuiltinHookHandler>();

  constructor(
    db: OmniDatabase,
    workspaceDir?: string,
    options: HookManagerOptions = {},
  ) {
    this.db = db;
    this.defaultWorkspaceDir = workspaceDir ? path.resolve(workspaceDir) : undefined;
    this.scriptSandbox = options.scriptSandbox ?? new ScriptSandbox();

    this.registerDefaultBuiltins();
    if (options.builtinHandlers) {
      for (const [key, handler] of Object.entries(options.builtinHandlers)) {
        this.builtinHandlers.set(key, handler);
      }
    }
  }

  private registerDefaultBuiltins(): void {
    this.builtinHandlers.set('noop', () => ({ allow: true }));
    this.builtinHandlers.set('block-empty-shell', (ctx) => {
      if (ctx.toolName === 'run_shell') {
        const cmd = typeof ctx.toolArgs?.command === 'string' ? ctx.toolArgs.command.trim() : '';
        if (!cmd) {
          return { allow: false, reason: 'Empty shell command blocked by builtin hook' };
        }
      }
      return { allow: true };
    });
  }

  registerBuiltin(target: string, handler: BuiltinHookHandler): void {
    this.builtinHandlers.set(target, handler);
  }

  getHooks(): HookDefinition[] {
    const raw = this.db.getSetting<unknown[]>(HOOKS_KV_KEY, []);
    if (!Array.isArray(raw)) {
      return [];
    }
    const list: HookDefinition[] = [];
    for (const item of raw) {
      const normalized = normalizeHookDefinition(item, 'kv');
      if (normalized) {
        list.push(normalized);
      }
    }
    return list;
  }

  saveHooks(hooks: HookDefinition[]): HookDefinition[] {
    const cleaned: HookDefinition[] = [];
    for (const item of hooks) {
      const normalized = normalizeHookDefinition(item, 'kv');
      if (normalized) {
        cleaned.push(normalized);
      }
    }
    this.db.setSetting(HOOKS_KV_KEY, cleaned);
    return cleaned.map((h) => ({ ...h }));
  }

  addHook(hook: Omit<HookDefinition, 'id'> & { id?: string }): HookDefinition {
    const normalized = normalizeHookDefinition(hook, 'hook');
    if (!normalized) {
      throw new Error('Invalid hook definition');
    }
    const current = this.getHooks().filter((h) => h.id !== normalized.id);
    current.push(normalized);
    this.saveHooks(current);
    return { ...normalized };
  }

  upsertHook(hook: HookDefinition): HookDefinition {
    return this.addHook(hook);
  }

  removeHook(id: string): boolean {
    const current = this.getHooks();
    const filtered = current.filter((h) => h.id !== id);
    if (filtered.length === current.length) {
      return false;
    }
    this.saveHooks(filtered);
    return true;
  }

  setHookEnabled(id: string, enabled: boolean): HookDefinition | undefined {
    const current = this.getHooks();
    const idx = current.findIndex((h) => h.id === id);
    if (idx === -1) {
      return undefined;
    }
    current[idx] = { ...current[idx], enabled: Boolean(enabled) };
    this.saveHooks(current);
    return { ...current[idx] };
  }

  loadWorkspaceHooks(workspaceDir?: string): HookDefinition[] {
    const resolvedDir = workspaceDir
      ? path.resolve(workspaceDir)
      : this.defaultWorkspaceDir;
    if (!resolvedDir) {
      return [];
    }

    const hooksFile = path.join(resolvedDir, '.omnikernel', 'hooks.json');
    if (!fs.existsSync(hooksFile)) {
      return [];
    }

    try {
      const content = fs.readFileSync(hooksFile, 'utf8');
      const parsed = JSON.parse(content) as unknown;
      const entries = Array.isArray(parsed)
        ? parsed
        : isPlainObject(parsed) && Array.isArray(parsed.hooks)
          ? parsed.hooks
          : [];

      const result: HookDefinition[] = [];
      for (const entry of entries) {
        const normalized = normalizeHookDefinition(entry, 'ws');
        if (normalized) {
          result.push(normalized);
        }
      }
      return result;
    } catch {
      return [];
    }
  }

  listHooks(workspaceDir?: string): HookDefinition[] {
    const byId = new Map<string, HookDefinition>();
    for (const hook of this.getHooks()) {
      byId.set(hook.id, hook);
    }

    const dirs = new Set<string>();
    if (this.defaultWorkspaceDir) {
      dirs.add(this.defaultWorkspaceDir);
    }
    if (workspaceDir) {
      dirs.add(path.resolve(workspaceDir));
    }

    for (const dir of dirs) {
      for (const hook of this.loadWorkspaceHooks(dir)) {
        if (!byId.has(hook.id)) {
          byId.set(hook.id, hook);
        }
      }
    }

    return Array.from(byId.values()).map((h) => ({ ...h }));
  }

  async runHooks(layer: HookLayer, ctx: HookContext): Promise<HookDecision> {
    const hooks = this.listHooks(ctx.workspaceDir).filter(
      (h) => h.enabled && h.layer === layer && matchesHookPattern(h.matcher, ctx),
    );

    if (hooks.length === 0) {
      return { allow: true };
    }

    let currentCtx: HookContext = { ...ctx };
    let latestModifiedArgs: Record<string, unknown> | undefined;
    const notes: string[] = [];

    for (const hook of hooks) {
      const outcome = await this.executeSingleHook(hook, currentCtx);
      if (outcome.injectedNote) {
        notes.push(outcome.injectedNote);
      }

      if (!outcome.allow) {
        return {
          allow: false,
          reason: outcome.reason || `Blocked by hook "${hook.name}"`,
          hookId: hook.id,
          ...(notes.length > 0 ? { injectedNote: notes.join('\n') } : {}),
        };
      }

      if (outcome.modifiedArgs) {
        latestModifiedArgs = outcome.modifiedArgs;
        currentCtx = {
          ...currentCtx,
          toolArgs: outcome.modifiedArgs,
        };
      }
    }

    return {
      allow: true,
      ...(latestModifiedArgs ? { modifiedArgs: latestModifiedArgs } : {}),
      ...(notes.length > 0 ? { injectedNote: notes.join('\n') } : {}),
    };
  }

  private async executeSingleHook(
    hook: HookDefinition,
    ctx: HookContext,
  ): Promise<HookDecision> {
    const timeoutMs = hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;

    switch (hook.type) {
      case 'shell':
        return this.executeShellHook(hook, ctx, timeoutMs);
      case 'http':
        return this.executeHttpHook(hook, ctx, timeoutMs);
      case 'builtin':
        return this.executeBuiltinHook(hook, ctx);
      case 'script':
        return this.executeScriptHook(hook, ctx, timeoutMs);
      default:
        return { allow: true };
    }
  }

  private executeShellHook(
    hook: HookDefinition,
    ctx: HookContext,
    timeoutMs: number,
  ): Promise<HookDecision> {
    const cwd = ctx.workspaceDir ? path.resolve(ctx.workspaceDir) : process.cwd();
    const isWin = process.platform === 'win32';
    const shellExe = isWin
      ? 'powershell.exe'
      : fs.existsSync('/bin/bash')
        ? '/bin/bash'
        : '/bin/sh';
    const shellArgs = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', hook.target]
      : ['-c', hook.target];

    return new Promise<HookDecision>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;

      let child;
      try {
        child = spawn(shellExe, shellArgs, {
          cwd,
          windowsHide: true,
          env: {
            ...process.env,
            OMNIKERNEL_HOOK_EVENT: ctx.layer,
            OMNIKERNEL_HOOK_ID: hook.id,
            OMNIKERNEL_SESSION_ID: ctx.sessionId,
            OMNIKERNEL_WORKSPACE_DIR: cwd,
            ...(ctx.toolName ? { OMNIKERNEL_TOOL_NAME: ctx.toolName } : {}),
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (hook.failOpen) {
          resolve({ allow: true });
        } else {
          resolve({ allow: false, reason: msg, hookId: hook.id });
        }
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < 64_000) {
          stdout += chunk.toString('utf8');
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 64_000) {
          stderr += chunk.toString('utf8');
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (hook.failOpen) {
          resolve({ allow: true });
        } else {
          resolve({ allow: false, reason: err.message, hookId: hook.id });
        }
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const exitCode = code ?? (timedOut ? 124 : 1);
        const parsed = parseJsonDecision(stdout);

        if (timedOut || exitCode !== 0) {
          if (hook.failOpen && parsed?.allow !== false) {
            resolve({
              allow: true,
              ...(parsed?.modifiedArgs ? { modifiedArgs: parsed.modifiedArgs } : {}),
              ...(parsed?.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
            });
            return;
          }
          const reason =
            parsed?.reason ||
            stderr.trim() ||
            stdout.trim() ||
            (timedOut
              ? `Hook "${hook.name}" timed out after ${timeoutMs}ms`
              : `Hook "${hook.name}" exited with code ${exitCode}`);
          resolve({
            allow: false,
            reason,
            hookId: hook.id,
            ...(parsed?.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
          });
          return;
        }

        if (parsed && parsed.allow === false) {
          resolve({
            allow: false,
            reason: parsed.reason || `Blocked by hook "${hook.name}"`,
            hookId: hook.id,
            ...(parsed.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
          });
          return;
        }

        resolve({
          allow: true,
          ...(parsed?.reason ? { reason: parsed.reason } : {}),
          ...(parsed?.modifiedArgs ? { modifiedArgs: parsed.modifiedArgs } : {}),
          ...(parsed?.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
        });
      });

      try {
        child.stdin?.write(JSON.stringify(ctx));
        child.stdin?.end();
      } catch {
        // Ignore broken pipe if hook script exits immediately without reading stdin
      }
    });
  }

  private async executeHttpHook(
    hook: HookDefinition,
    ctx: HookContext,
    timeoutMs: number,
  ): Promise<HookDecision> {
    try {
      const response = await fetch(hook.target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-OmniKernel-Hook-Event': ctx.layer,
          'X-OmniKernel-Hook-Id': hook.id,
        },
        body: JSON.stringify(ctx),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const bodyText = await response.text();
      const parsed = parseJsonDecision(bodyText);

      if (!response.ok) {
        if (hook.failOpen && parsed?.allow !== false) {
          return { allow: true };
        }
        return {
          allow: false,
          reason:
            parsed?.reason ||
            `HTTP hook "${hook.name}" responded with HTTP ${response.status}`,
          hookId: hook.id,
        };
      }

      if (parsed && parsed.allow === false) {
        return {
          allow: false,
          reason: parsed.reason || `Blocked by HTTP hook "${hook.name}"`,
          hookId: hook.id,
          ...(parsed.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
        };
      }

      return {
        allow: true,
        ...(parsed?.reason ? { reason: parsed.reason } : {}),
        ...(parsed?.modifiedArgs ? { modifiedArgs: parsed.modifiedArgs } : {}),
        ...(parsed?.injectedNote ? { injectedNote: parsed.injectedNote } : {}),
      };
    } catch (error) {
      if (hook.failOpen) {
        return { allow: true };
      }
      return {
        allow: false,
        reason: error instanceof Error ? error.message : String(error),
        hookId: hook.id,
      };
    }
  }

  private async executeBuiltinHook(
    hook: HookDefinition,
    ctx: HookContext,
  ): Promise<HookDecision> {
    const handler = this.builtinHandlers.get(hook.target);
    if (!handler) {
      if (hook.failOpen) {
        return { allow: true };
      }
      return {
        allow: false,
        reason: `Unknown builtin hook target: ${hook.target}`,
        hookId: hook.id,
      };
    }

    try {
      const result = await handler(ctx, hook);
      if (!result) {
        return { allow: true };
      }
      if (result.allow === false) {
        return {
          allow: false,
          reason: result.reason || `Blocked by builtin hook "${hook.name}"`,
          hookId: hook.id,
          ...(result.injectedNote ? { injectedNote: result.injectedNote } : {}),
        };
      }
      return {
        allow: true,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(result.modifiedArgs ? { modifiedArgs: result.modifiedArgs } : {}),
        ...(result.injectedNote ? { injectedNote: result.injectedNote } : {}),
      };
    } catch (error) {
      if (hook.failOpen) {
        return { allow: true };
      }
      return {
        allow: false,
        reason: error instanceof Error ? error.message : String(error),
        hookId: hook.id,
      };
    }
  }

  private async executeScriptHook(
    hook: HookDefinition,
    ctx: HookContext,
    timeoutMs: number,
  ): Promise<HookDecision> {
    let code = hook.target;
    if (
      (hook.target.endsWith('.js') || hook.target.endsWith('.mjs')) &&
      ctx.workspaceDir
    ) {
      const candidatePath = path.resolve(ctx.workspaceDir, hook.target);
      if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
        code = fs.readFileSync(candidatePath, 'utf8');
      }
    }

    const res = await this.scriptSandbox.runScript({
      code,
      timeoutMs,
      toolsBridge: {
        getContext: () => ctx,
      },
    });

    if (!res.ok) {
      if (hook.failOpen) {
        return { allow: true };
      }
      return {
        allow: false,
        reason: res.error || `Script hook "${hook.name}" failed`,
        hookId: hook.id,
      };
    }

    if (isPlainObject(res.result)) {
      const out = res.result;
      if (out.allow === false) {
        return {
          allow: false,
          reason:
            typeof out.reason === 'string'
              ? out.reason
              : `Blocked by script hook "${hook.name}"`,
          hookId: hook.id,
          ...(typeof out.injectedNote === 'string' ? { injectedNote: out.injectedNote } : {}),
        };
      }
      return {
        allow: true,
        ...(typeof out.reason === 'string' ? { reason: out.reason } : {}),
        ...(isPlainObject(out.modifiedArgs) ? { modifiedArgs: out.modifiedArgs } : {}),
        ...(typeof out.injectedNote === 'string' ? { injectedNote: out.injectedNote } : {}),
      };
    }

    return { allow: true };
  }
}
