import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OmniDatabase } from '../storage/database.js';
import type { AcpWorkerInfo } from '../types.js';

const execFileAsync = promisify(execFile);

const ACP_WORKERS_KV_KEY = 'acp_workers';
const DEFAULT_PROMPT_TIMEOUT_MS = 30_000;

interface BuiltinAcpSpec {
  id: string;
  name: string;
  provider: AcpWorkerInfo['provider'];
  protocol: 'acp' | 'cli';
  command: string;
  args: string[];
}

const BUILTIN_ACP_WORKERS: BuiltinAcpSpec[] = [
  {
    id: 'acp-claude-code',
    name: 'Claude Code CLI',
    provider: 'claude-code',
    protocol: 'cli',
    command: 'claude',
    args: ['-p'],
  },
  {
    id: 'acp-codex',
    name: 'OpenAI Codex CLI',
    provider: 'codex',
    protocol: 'cli',
    command: 'codex',
    args: ['exec'],
  },
  {
    id: 'acp-opencode',
    name: 'OpenCode CLI',
    provider: 'opencode',
    protocol: 'acp',
    command: 'opencode',
    args: ['acp'],
  },
  {
    id: 'acp-gemini',
    name: 'Gemini CLI',
    provider: 'gemini',
    protocol: 'acp',
    command: 'gemini',
    args: ['--experimental-acp'],
  },
];

export interface RegisterAcpWorkerInput {
  id?: string;
  name: string;
  provider?: AcpWorkerInfo['provider'];
  protocol?: 'acp' | 'cli';
  command: string;
  args?: string[];
}

export interface AcpPromptOptions {
  sessionId?: string;
  workspaceDir?: string;
  timeoutMs?: number;
  onNotification?: (method: string, params: Record<string, unknown>) => void;
}

export interface AcpPromptResult {
  workerId: string;
  sessionId: string;
  output: string;
  notifications: Array<{ method: string; params: Record<string, unknown> }>;
  rawResult?: unknown;
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveCommandExecutable(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) {
    return null;
  }

  if (
    path.isAbsolute(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    return isExecutableFile(trimmed) ? path.resolve(trimmed) : null;
  }

  const rawPath = process.env.PATH || '';
  if (!rawPath) {
    return null;
  }

  const pathExts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean)
      : [''];

  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of pathExts) {
      const hasExt =
        process.platform === 'win32' &&
        ext &&
        trimmed.toLowerCase().endsWith(ext.toLowerCase());
      const candidate = path.join(dir, hasExt ? trimmed : `${trimmed}${ext}`);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

async function probeCliVersion(executable: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, ['--version'], {
      timeout: 1500,
      windowsHide: true,
    });
    const combined = (stdout || stderr || '').trim();
    if (!combined) {
      return undefined;
    }
    return combined.split(/\r?\n/)[0]?.slice(0, 80);
  } catch {
    return undefined;
  }
}

function extractTextFromNotification(params: Record<string, unknown>): string {
  if (typeof params.delta === 'string') {
    return params.delta;
  }
  if (typeof params.text === 'string') {
    return params.text;
  }
  if (typeof params.chunk === 'string') {
    return params.chunk;
  }
  const update = params.update;
  if (update && typeof update === 'object' && !Array.isArray(update)) {
    const u = update as Record<string, unknown>;
    if (typeof u.text === 'string') {
      return u.text;
    }
    const content = u.content;
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      const c = content as Record<string, unknown>;
      if (typeof c.text === 'string') {
        return c.text;
      }
    }
  }
  if (typeof params.content === 'string') {
    return params.content;
  }
  return '';
}

function extractTextFromResult(result: unknown): string {
  if (typeof result === 'string') {
    return result;
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return '';
  }
  const obj = result as Record<string, unknown>;
  if (typeof obj.output === 'string') {
    return obj.output;
  }
  if (typeof obj.text === 'string') {
    return obj.text;
  }
  if (typeof obj.content === 'string') {
    return obj.content;
  }
  if (Array.isArray(obj.content)) {
    return obj.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
          return String((part as Record<string, unknown>).text);
        }
        return '';
      })
      .join('');
  }
  return '';
}

export class AcpManager {
  private readonly db: OmniDatabase;
  private readonly activeProcesses = new Map<string, ChildProcessWithoutNullStreams>();

  constructor(db: OmniDatabase) {
    this.db = db;
    this.ensureSeeded();
  }

  private ensureSeeded(): void {
    const saved = this.db.getSetting<AcpWorkerInfo[] | null>(ACP_WORKERS_KV_KEY, null);
    if (Array.isArray(saved) && saved.length > 0) {
      let mutated = false;
      const migrated = saved.map((w) => {
        const builtin = BUILTIN_ACP_WORKERS.find((b) => b.id === w.id);
        if (!builtin) return w;
        const nextProtocol = w.protocol ?? builtin.protocol;
        const hasStaleAcpFlag =
          builtin.protocol === 'cli' &&
          Array.isArray(w.args) &&
          w.args.length === 1 &&
          w.args[0] === '--acp';
        if (nextProtocol !== w.protocol || hasStaleAcpFlag) {
          mutated = true;
          return {
            ...w,
            protocol: builtin.protocol,
            ...(hasStaleAcpFlag ? { args: [...builtin.args] } : {}),
          };
        }
        return w;
      });
      if (mutated) {
        this.saveWorkers(migrated);
      }
      return;
    }

    const now = Date.now();
    const initial: AcpWorkerInfo[] = BUILTIN_ACP_WORKERS.map((spec) => {
      const resolved = resolveCommandExecutable(spec.command);
      const available = Boolean(resolved);
      return {
        id: spec.id,
        name: spec.name,
        provider: spec.provider,
        protocol: spec.protocol,
        command: spec.command,
        args: [...spec.args],
        available,
        status: available ? 'idle' : 'unavailable',
        lastCheckedAt: now,
      };
    });
    this.db.setSetting(ACP_WORKERS_KV_KEY, initial);
  }

  private loadWorkers(): AcpWorkerInfo[] {
    const raw = this.db.getSetting<AcpWorkerInfo[]>(ACP_WORKERS_KV_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw.map((w) => {
      const builtin = BUILTIN_ACP_WORKERS.find((b) => b.id === w.id);
      return {
        ...w,
        protocol: w.protocol ?? builtin?.protocol ?? 'acp',
      };
    });
  }

  private saveWorkers(workers: AcpWorkerInfo[]): void {
    this.db.setSetting(ACP_WORKERS_KV_KEY, workers);
  }

  listWorkers(): AcpWorkerInfo[] {
    return this.loadWorkers().map((w) => ({
      ...w,
      ...(w.args ? { args: [...w.args] } : {}),
    }));
  }

  async detectWorkers(): Promise<AcpWorkerInfo[]> {
    const existing = this.loadWorkers();
    const byId = new Map<string, AcpWorkerInfo>();
    for (const worker of existing) {
      byId.set(worker.id, { ...worker });
    }

    for (const spec of BUILTIN_ACP_WORKERS) {
      if (!byId.has(spec.id)) {
        byId.set(spec.id, {
          id: spec.id,
          name: spec.name,
          provider: spec.provider,
          protocol: spec.protocol,
          command: spec.command,
          args: [...spec.args],
          available: false,
          status: 'unavailable',
        });
      }
    }

    const now = Date.now();
    const updatedList: AcpWorkerInfo[] = [];

    for (const worker of byId.values()) {
      const exe = resolveCommandExecutable(worker.command);
      const available = Boolean(exe);
      let version = worker.version;
      if (available && exe && !worker.args?.some((a) => a.endsWith('.js') || a.endsWith('.mjs'))) {
        // Avoid probing arbitrary script worker commands with `--version` unless standard CLI
        const isBuiltin = BUILTIN_ACP_WORKERS.some((b) => b.id === worker.id);
        if (isBuiltin) {
          version = await probeCliVersion(exe);
        }
      }

      const isRunning = this.activeProcesses.has(worker.id);
      updatedList.push({
        ...worker,
        available,
        ...(version ? { version } : {}),
        status: isRunning ? 'running' : available ? 'idle' : 'unavailable',
        lastCheckedAt: now,
      });
    }

    this.saveWorkers(updatedList);
    return this.listWorkers();
  }

  registerWorker(input: RegisterAcpWorkerInput): AcpWorkerInfo {
    const name = input.name.trim();
    const command = input.command.trim();
    if (!name || !command) {
      throw new Error('ACP worker requires non-empty name and command');
    }

    const id = input.id?.trim() || `acp-${crypto.randomUUID().slice(0, 8)}`;
    const exe = resolveCommandExecutable(command);
    const available = Boolean(exe);

    const record: AcpWorkerInfo = {
      id,
      name,
      provider: input.provider ?? 'custom',
      protocol: input.protocol === 'cli' ? 'cli' : 'acp',
      command,
      args: Array.isArray(input.args) ? input.args.map(String) : [],
      available,
      status: available ? 'idle' : 'unavailable',
      lastCheckedAt: Date.now(),
    };

    const existing = this.loadWorkers().filter((w) => w.id !== id);
    existing.push(record);
    this.saveWorkers(existing);

    return { ...record, ...(record.args ? { args: [...record.args] } : {}) };
  }

  removeWorker(id: string): boolean {
    const proc = this.activeProcesses.get(id);
    if (proc) {
      this.activeProcesses.delete(id);
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
    }

    const existing = this.loadWorkers();
    const filtered = existing.filter((w) => w.id !== id);
    if (filtered.length === existing.length) {
      return false;
    }
    this.saveWorkers(filtered);
    return true;
  }

  private updateWorkerStatus(
    id: string,
    patch: Partial<Pick<AcpWorkerInfo, 'status' | 'activeSessionId' | 'available'>>,
  ): void {
    const workers = this.loadWorkers();
    const idx = workers.findIndex((w) => w.id === id);
    if (idx === -1) return;
    workers[idx] = {
      ...workers[idx],
      ...patch,
    };
    this.saveWorkers(workers);
  }

  private async runCliWorkerPrompt(
    worker: AcpWorkerInfo,
    exe: string,
    prompt: string,
    cwd: string,
    timeoutMs: number,
    options: AcpPromptOptions,
  ): Promise<AcpPromptResult> {
    const args = [...(worker.args ?? []), prompt];
    const child = spawn(exe, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    }) as unknown as ChildProcessWithoutNullStreams;
    this.activeProcesses.set(worker.id, child);

    return await new Promise<AcpPromptResult>((resolve, reject) => {
      let stdoutText = '';
      let stderrText = '';
      const notifications: Array<{ method: string; params: Record<string, unknown> }> = [];

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        this.updateWorkerStatus(worker.id, { status: 'error', activeSessionId: undefined });
        reject(new Error(`CLI worker "${worker.name}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdoutText += text;
        const params = { text };
        notifications.push({ method: 'cli/output', params });
        options.onNotification?.('cli/output', params);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrText.length < 32_000) {
          stderrText += chunk.toString('utf8');
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcesses.delete(worker.id);
        this.updateWorkerStatus(worker.id, { status: 'error', activeSessionId: undefined });
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.activeProcesses.delete(worker.id);
        if (code !== 0) {
          this.updateWorkerStatus(worker.id, { status: 'error', activeSessionId: undefined });
          reject(
            new Error(
              `CLI worker "${worker.name}" exited with code ${code ?? 'null'}${
                stderrText.trim() ? `: ${stderrText.trim().slice(0, 400)}` : ''
              }`,
            ),
          );
          return;
        }
        this.updateWorkerStatus(worker.id, { status: 'idle', activeSessionId: undefined });
        resolve({
          workerId: worker.id,
          sessionId: options.sessionId || `cli-sess-${crypto.randomUUID().slice(0, 8)}`,
          output: (stdoutText || stderrText).trim(),
          notifications,
        });
      });
    });
  }

  async promptWorker(
    workerId: string,
    prompt: string,
    options: AcpPromptOptions = {},
  ): Promise<AcpPromptResult> {
    const workers = this.loadWorkers();
    const worker =
      workers.find((w) => w.id === workerId) ??
      workers.find((w) => w.provider === workerId);
    if (!worker) {
      throw new Error(`ACP worker not found: ${workerId}`);
    }

    const exe = resolveCommandExecutable(worker.command);
    if (!exe) {
      this.updateWorkerStatus(worker.id, { available: false, status: 'unavailable' });
      throw new Error(`ACP worker "${worker.name}" command not found: ${worker.command}`);
    }

    const timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : DEFAULT_PROMPT_TIMEOUT_MS;
    const cwd = options.workspaceDir ? path.resolve(options.workspaceDir) : process.cwd();

    this.updateWorkerStatus(worker.id, {
      available: true,
      status: 'running',
      ...(options.sessionId ? { activeSessionId: options.sessionId } : {}),
    });

    if (worker.protocol === 'cli') {
      return this.runCliWorkerPrompt(worker, exe, prompt, cwd, timeoutMs, options);
    }

    const child = spawn(exe, worker.args ?? [], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    });
    this.activeProcesses.set(worker.id, child);

    let nextId = 1;
    let buffer = '';
    let stderrText = '';
    const notifications: Array<{ method: string; params: Record<string, unknown> }> = [];
    const streamedTextChunks: string[] = [];

    const pending = new Map<
      number,
      { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
    >();

    const rejectAllPending = (err: Error) => {
      for (const [id, entry] of pending.entries()) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(err);
      }
    };

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error && typeof msg.error === 'object') {
          const errObj = msg.error as Record<string, unknown>;
          entry.reject(
            new Error(
              typeof errObj.message === 'string'
                ? errObj.message
                : JSON.stringify(msg.error),
            ),
          );
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (typeof msg.method === 'string') {
        const params =
          msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
            ? (msg.params as Record<string, unknown>)
            : {};
        notifications.push({ method: msg.method, params });
        options.onNotification?.(msg.method, params);
        const text = extractTextFromNotification(params);
        if (text) {
          streamedTextChunks.push(text);
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        handleLine(line);
        nlIdx = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 32_000) {
        stderrText += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      rejectAllPending(err);
    });

    child.on('close', (code) => {
      if (buffer.trim()) {
        handleLine(buffer);
        buffer = '';
      }
      if (pending.size > 0) {
        rejectAllPending(
          new Error(
            `ACP worker exited unexpectedly (code ${code ?? 'null'})${stderrText ? `: ${stderrText.trim()}` : ''}`,
          ),
        );
      }
    });

    const sendRequest = (
      method: string,
      params: Record<string, unknown>,
      reqTimeoutMs = timeoutMs,
    ): Promise<unknown> => {
      return new Promise((resolve, reject) => {
        if (!child.stdin.writable) {
          reject(new Error(`ACP worker stdin closed before ${method}`));
          return;
        }
        const id = nextId;
        nextId += 1;

        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`ACP request "${method}" timed out after ${reqTimeoutMs}ms`));
        }, reqTimeoutMs);

        pending.set(id, { resolve, reject, timer });
        const frame = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
        child.stdin.write(frame, 'utf8');
      });
    };

    try {
      await sendRequest('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'omnikernel-agent', version: '0.1.0' },
        capabilities: {},
      });

      const sessionRes = (await sendRequest('session/new', {
        cwd,
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      })) as Record<string, unknown> | undefined;

      const acpSessionId =
        (sessionRes && typeof sessionRes.sessionId === 'string' && sessionRes.sessionId) ||
        (sessionRes && typeof sessionRes.id === 'string' && sessionRes.id) ||
        options.sessionId ||
        `acp-sess-${crypto.randomUUID().slice(0, 8)}`;

      const promptRes = await sendRequest('session/prompt', {
        sessionId: acpSessionId,
        prompt,
        content: [{ type: 'text', text: prompt }],
      });

      const resultText = extractTextFromResult(promptRes);
      const output = resultText || streamedTextChunks.join('');

      try {
        await sendRequest('shutdown', {}, 1500);
      } catch {
        // Worker may exit immediately on shutdown
      }

      this.updateWorkerStatus(worker.id, { status: 'idle', activeSessionId: undefined });
      return {
        workerId: worker.id,
        sessionId: acpSessionId,
        output,
        notifications,
        rawResult: promptRes,
      };
    } catch (error) {
      this.updateWorkerStatus(worker.id, { status: 'error', activeSessionId: undefined });
      throw error;
    } finally {
      this.activeProcesses.delete(worker.id);
      try {
        child.stdin.end();
      } catch {
        // Ignore
      }
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill('SIGKILL');
              } catch {
                // Ignore
              }
            }
          }, 500).unref();
        } catch {
          // Ignore
        }
      }
    }
  }

  async stopAll(): Promise<void> {
    const entries = Array.from(this.activeProcesses.entries());
    this.activeProcesses.clear();

    await Promise.all(
      entries.map(
        ([id, proc]) =>
          new Promise<void>((resolve) => {
            this.updateWorkerStatus(id, { status: 'idle', activeSessionId: undefined });
            if (proc.exitCode !== null || proc.killed) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              try {
                proc.kill('SIGKILL');
              } catch {
                // Ignore
              }
              resolve();
            }, 600);
            proc.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            try {
              if (proc.stdin.writable) {
                proc.stdin.write(
                  `${JSON.stringify({ jsonrpc: '2.0', id: 9999, method: 'shutdown', params: {} })}\n`,
                );
                proc.stdin.end();
              }
              proc.kill('SIGTERM');
            } catch {
              clearTimeout(timer);
              resolve();
            }
          }),
      ),
    );
  }
}
