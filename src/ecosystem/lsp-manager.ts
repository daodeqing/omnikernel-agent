import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { LspDiagnostic, LspStatus } from '../types.js';

const DEFAULT_IDLE_SLEEP_MS = 180_000; // 3 minutes

/**
 * Isolated child-process TypeScript LSP stdio server using Content-Length JSON-RPC framing.
 * Executed via `node --input-type=module` only when LspManager wakes on demand, so the
 * daemon bundle never statically imports `typescript` (~9 MB) and sleeping consumes 0 MB.
 */
const CHILD_LSP_WORKER_SOURCE = `
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const searchBases = process.argv.slice(1).filter(Boolean);
let tsMod = null;
for (const base of [...searchBases, process.cwd()]) {
  try {
    const req = createRequire(path.join(path.resolve(base), 'package.json'));
    tsMod = req('typescript');
    if (tsMod) break;
  } catch {
    // Try direct node_modules path
  }
  const directPath = path.join(path.resolve(base), 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (fs.existsSync(directPath)) {
    try {
      const req = createRequire(import.meta.url);
      tsMod = req(directPath);
      if (tsMod) break;
    } catch {
      // Continue search
    }
  }
}

function sendFrame(obj) {
  const json = JSON.stringify(obj);
  const byteLen = Buffer.byteLength(json, 'utf8');
  process.stdout.write('Content-Length: ' + byteLen + '\\r\\n\\r\\n' + json);
}

function mapSeverity(category) {
  if (!tsMod) return 'error';
  switch (category) {
    case tsMod.DiagnosticCategory.Error: return 'error';
    case tsMod.DiagnosticCategory.Warning: return 'warning';
    case tsMod.DiagnosticCategory.Suggestion: return 'hint';
    default: return 'info';
  }
}

function findTsConfig(filePath, workspaceDir) {
  let dir = path.dirname(filePath);
  const stopDir = workspaceDir ? path.resolve(workspaceDir) : path.parse(dir).root;
  while (dir) {
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (dir === stopDir || dir === path.dirname(dir)) {
      break;
    }
    dir = path.dirname(dir);
  }
  return null;
}

function diagnoseFile(filePath, workspaceDir) {
  const resolvedFile = path.resolve(filePath);
  if (!fs.existsSync(resolvedFile)) {
    throw new Error('File not found: ' + resolvedFile);
  }

  if (resolvedFile.toLowerCase().endsWith('.json')) {
    const raw = fs.readFileSync(resolvedFile, 'utf8');
    try {
      JSON.parse(raw);
      return [];
    } catch (err) {
      return [{
        filePath: resolvedFile,
        line: 1,
        column: 1,
        severity: 'error',
        message: err && err.message ? err.message : String(err),
        source: 'json',
        code: 'JSON_PARSE',
      }];
    }
  }

  if (!tsMod) {
    throw new Error('TypeScript compiler package not found in workspace or runtime node_modules');
  }

  let compilerOptions = {
    target: tsMod.ScriptTarget.ES2022,
    module: tsMod.ModuleKind.NodeNext,
    moduleResolution: tsMod.ModuleResolutionKind.NodeNext,
    strict: true,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
  };

  const tsconfigPath = findTsConfig(resolvedFile, workspaceDir);
  if (tsconfigPath) {
    try {
      const cfgFile = tsMod.readConfigFile(tsconfigPath, tsMod.sys.readFile);
      if (cfgFile && !cfgFile.error && cfgFile.config) {
        const parsed = tsMod.parseJsonConfigFileContent(
          cfgFile.config,
          tsMod.sys,
          path.dirname(tsconfigPath),
        );
        if (parsed && parsed.options) {
          compilerOptions = {
            ...parsed.options,
            noEmit: true,
            skipLibCheck: true,
          };
        }
      }
    } catch {
      // Use fallback compilerOptions
    }
  }

  const baseHost = tsMod.createCompilerHost(compilerOptions, true);
  if (!globalThis.__omniTsLibCache) {
    globalThis.__omniTsLibCache = new Map();
  }
  const libCache = globalThis.__omniTsLibCache;
  const origGetSourceFile = baseHost.getSourceFile.bind(baseHost);
  baseHost.getSourceFile = (fileName, languageVersion, onError, shouldCreateNew) => {
    const norm = path.resolve(fileName);
    if (norm.includes(path.sep + 'typescript' + path.sep + 'lib' + path.sep) && norm.endsWith('.d.ts')) {
      const cacheKey = languageVersion + ':' + norm;
      const cached = libCache.get(cacheKey);
      if (cached) return cached;
      const loaded = origGetSourceFile(fileName, languageVersion, onError, shouldCreateNew);
      if (loaded) libCache.set(cacheKey, loaded);
      return loaded;
    }
    return origGetSourceFile(fileName, languageVersion, onError, shouldCreateNew);
  };

  const program = tsMod.createProgram([resolvedFile], compilerOptions, baseHost);
  const sourceFile = program.getSourceFile(resolvedFile);
  if (!sourceFile) {
    return [];
  }

  const allDiags = [
    ...program.getSyntacticDiagnostics(sourceFile),
    ...program.getSemanticDiagnostics(sourceFile),
  ];

  return allDiags.map((d) => {
    const start = typeof d.start === 'number'
      ? sourceFile.getLineAndCharacterOfPosition(d.start)
      : { line: 0, character: 0 };
    const end = typeof d.start === 'number' && typeof d.length === 'number'
      ? sourceFile.getLineAndCharacterOfPosition(d.start + d.length)
      : start;
    return {
      filePath: resolvedFile,
      line: start.line + 1,
      column: start.character + 1,
      endLine: end.line + 1,
      endColumn: end.character + 1,
      severity: mapSeverity(d.category),
      message: tsMod.flattenDiagnosticMessageText(d.messageText, '\\n'),
      source: 'typescript',
      code: d.code,
    };
  });
}

let rawBuf = Buffer.alloc(0);

function processFrames() {
  while (true) {
    const headerEnd = rawBuf.indexOf('\\r\\n\\r\\n');
    if (headerEnd === -1) break;
    const headerStr = rawBuf.slice(0, headerEnd).toString('ascii');
    const lenMatch = /Content-Length:\\s*(\\d+)/i.exec(headerStr);
    if (!lenMatch) {
      rawBuf = rawBuf.slice(headerEnd + 4);
      continue;
    }
    const contentLength = Number(lenMatch[1]);
    const bodyStart = headerEnd + 4;
    if (rawBuf.length < bodyStart + contentLength) {
      break;
    }
    const bodyBuf = rawBuf.slice(bodyStart, bodyStart + contentLength);
    rawBuf = rawBuf.slice(bodyStart + contentLength);

    let msg;
    try {
      msg = JSON.parse(bodyBuf.toString('utf8'));
    } catch {
      continue;
    }

    if (msg.method === 'initialize') {
      sendFrame({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          capabilities: { textDocumentSync: 1, diagnosticProvider: true },
          memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
        },
      });
    } else if (msg.method === 'omnikernel/diagnose') {
      try {
        const p = msg.params || {};
        const diagnostics = diagnoseFile(p.filePath, p.workspaceDir);
        sendFrame({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            diagnostics,
            memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
          },
        });
      } catch (err) {
        sendFrame({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err && err.message ? err.message : String(err) },
        });
      }
    } else if (msg.method === 'shutdown') {
      sendFrame({ jsonrpc: '2.0', id: msg.id, result: null });
    } else if (msg.method === 'exit') {
      process.exit(0);
    }
  }
}

process.stdin.on('data', (chunk) => {
  rawBuf = Buffer.concat([rawBuf, chunk]);
  processFrames();
});
process.stdin.on('end', () => process.exit(0));
`;

export interface LspManagerOptions {
  workspaceDir?: string;
  idleSleepMs?: number;
}

export interface DiagnoseResult {
  diagnostics: LspDiagnostic[];
  formatted: string;
  status: LspStatus;
}

interface PendingLspRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class LspManager {
  private readonly defaultWorkspaceDir: string;
  private readonly explicitIdleSleepMs?: number;

  private state: LspStatus['state'] = 'sleeping';
  private worker: ChildProcessWithoutNullStreams | null = null;
  private wakePromise: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private inFlightCount = 0;
  private lastUsedAt = 0;
  private memoryMb = 0;
  private nextRequestId = 1;
  private readBuffer = Buffer.alloc(0);
  private readonly pending = new Map<number, PendingLspRequest>();

  constructor(options: LspManagerOptions = {}) {
    this.defaultWorkspaceDir = options.workspaceDir
      ? path.resolve(options.workspaceDir)
      : process.cwd();
    if (
      typeof options.idleSleepMs === 'number' &&
      Number.isFinite(options.idleSleepMs) &&
      options.idleSleepMs > 0
    ) {
      this.explicitIdleSleepMs = Math.floor(options.idleSleepMs);
    }
  }

  private getIdleSleepMs(): number {
    if (this.explicitIdleSleepMs !== undefined) {
      return this.explicitIdleSleepMs;
    }
    const envRaw = process.env.OMNIKERNEL_LSP_IDLE_MS;
    if (envRaw && envRaw.trim()) {
      const parsed = Number(envRaw.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.floor(parsed);
      }
    }
    return DEFAULT_IDLE_SLEEP_MS;
  }

  getStatus(): LspStatus {
    const idleSleepMs = this.getIdleSleepMs();
    if (this.state === 'sleeping' || !this.worker || this.worker.exitCode !== null) {
      return {
        active: false,
        state: this.state === 'error' ? 'error' : 'sleeping',
        servers: [],
        totalMemoryMb: 0,
      };
    }

    return {
      active: this.state === 'ready' || this.state === 'starting',
      state: this.state,
      servers: [
        {
          language: 'typescript',
          command: 'node (typescript-lsp-stdio)',
          ...(this.worker.pid ? { pid: this.worker.pid } : {}),
          memoryMb: this.memoryMb,
          lastUsedAt: this.lastUsedAt,
          idleSleepMs,
        },
      ],
      totalMemoryMb: this.memoryMb,
    };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (this.inFlightCount > 0) {
      return;
    }
    const idleSleepMs = this.getIdleSleepMs();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlightCount === 0) {
        void this.sleep();
      }
    }, idleSleepMs);
    this.idleTimer.unref?.();
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      this.pending.delete(id);
      req.reject(err);
    }
  }

  private processIncomingFrames(): void {
    while (true) {
      const headerEnd = this.readBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        break;
      }
      const headerStr = this.readBuffer.subarray(0, headerEnd).toString('ascii');
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!lenMatch) {
        this.readBuffer = this.readBuffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(lenMatch[1]);
      const bodyStart = headerEnd + 4;
      if (this.readBuffer.length < bodyStart + contentLength) {
        break;
      }

      const bodyBuf = this.readBuffer.subarray(bodyStart, bodyStart + contentLength);
      this.readBuffer = this.readBuffer.subarray(bodyStart + contentLength);

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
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
      }
    }
  }

  private sendRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.worker || !this.worker.stdin.writable) {
        reject(new Error(`LSP worker is not running for ${method}`));
        return;
      }

      const id = this.nextRequestId;
      this.nextRequestId += 1;

      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      const json = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      const byteLen = Buffer.byteLength(json, 'utf8');
      const frame = `Content-Length: ${byteLen}\r\n\r\n${json}`;
      this.worker.stdin.write(frame, 'utf8');
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.worker || !this.worker.stdin.writable) {
      return;
    }
    const json = JSON.stringify({ jsonrpc: '2.0', method, params });
    const byteLen = Buffer.byteLength(json, 'utf8');
    this.worker.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
  }

  private async ensureAwake(workspaceDir: string): Promise<void> {
    if (this.state === 'ready' && this.worker && this.worker.exitCode === null) {
      return;
    }
    if (this.wakePromise) {
      return this.wakePromise;
    }

    this.wakePromise = (async () => {
      this.state = 'starting';
      this.readBuffer = Buffer.alloc(0);

      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', CHILD_LSP_WORKER_SOURCE, workspaceDir, this.defaultWorkspaceDir, process.cwd()],
        {
          cwd: workspaceDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: process.env,
        },
      );

      this.worker = child;

      child.stdout.on('data', (chunk: Buffer) => {
        this.readBuffer = Buffer.concat([this.readBuffer, chunk]);
        this.processIncomingFrames();
      });

      child.on('error', (err) => {
        this.state = 'error';
        this.rejectAllPending(err);
      });

      child.on('exit', () => {
        if (this.worker === child) {
          this.worker = null;
          this.state = 'sleeping';
          this.memoryMb = 0;
          this.rejectAllPending(new Error('LSP worker exited'));
        }
      });

      try {
        const initRes = (await this.sendRpc('initialize', {
          processId: process.pid,
          rootUri: null,
          capabilities: {},
        })) as Record<string, unknown> | undefined;

        this.sendNotification('initialized', {});
        this.lastUsedAt = Date.now();
        this.memoryMb =
          initRes && typeof initRes.memoryMb === 'number' ? initRes.memoryMb : 32;
        this.state = 'ready';
      } catch (err) {
        this.state = 'error';
        await this.sleep();
        throw err;
      }
    })();

    try {
      await this.wakePromise;
    } finally {
      this.wakePromise = null;
    }
  }

  async diagnose(filePath: string, workspaceDir?: string): Promise<DiagnoseResult> {
    const resolvedWorkspace = workspaceDir
      ? path.resolve(workspaceDir)
      : this.defaultWorkspaceDir;
    const resolvedFile = path.resolve(resolvedWorkspace, filePath);

    if (!fs.existsSync(resolvedFile)) {
      throw new Error(`File not found for LSP diagnosis: ${resolvedFile}`);
    }

    this.inFlightCount += 1;
    this.clearIdleTimer();

    try {
      await this.ensureAwake(resolvedWorkspace);
      this.lastUsedAt = Date.now();

      const response = (await this.sendRpc('omnikernel/diagnose', {
        filePath: resolvedFile,
        workspaceDir: resolvedWorkspace,
      })) as { diagnostics?: LspDiagnostic[]; memoryMb?: number };

      this.lastUsedAt = Date.now();
      if (typeof response?.memoryMb === 'number') {
        this.memoryMb = response.memoryMb;
      }

      const diagnostics = Array.isArray(response?.diagnostics) ? response.diagnostics : [];
      const formatted = this.formatDiagnosticsForAgent(diagnostics);

      return {
        diagnostics,
        formatted,
        status: this.getStatus(),
      };
    } finally {
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (this.inFlightCount === 0 && this.state === 'ready') {
        this.resetIdleTimer();
      }
    }
  }

  formatDiagnosticsForAgent(diagnostics: LspDiagnostic[]): string {
    if (!diagnostics || diagnostics.length === 0) {
      return 'No LSP diagnostics found.';
    }
    return diagnostics
      .map((d) => {
        const codePart = d.code !== undefined ? ` (TS${d.code})` : '';
        return `[${d.severity.toUpperCase()}] ${d.filePath}:${d.line}:${d.column}${codePart}: ${d.message}`;
      })
      .join('\n');
  }

  async sleep(): Promise<LspStatus> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const child = this.worker;
    this.worker = null;
    this.state = 'sleeping';
    this.memoryMb = 0;
    this.readBuffer = Buffer.alloc(0);
    this.rejectAllPending(new Error('LSP worker entered sleep mode'));

    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 400);

        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });

        try {
          if (child.stdin.writable) {
            const exitJson = JSON.stringify({ jsonrpc: '2.0', method: 'exit', params: {} });
            child.stdin.write(
              `Content-Length: ${Buffer.byteLength(exitJson, 'utf8')}\r\n\r\n${exitJson}`,
            );
            child.stdin.end();
          }
          child.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    return this.getStatus();
  }
}
