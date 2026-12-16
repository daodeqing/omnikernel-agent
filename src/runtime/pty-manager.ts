import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OmniDatabase } from '../storage/database.js';
import type {
  PermissionMode,
  PtyBackendKind,
  PtyChunkRecord,
  PtyReconnectResult,
  PtySessionRecord,
  PtySessionView,
  StreamEventType,
} from '../types.js';
import type { SafetyGuard } from './safety-guard.js';

const PASSWORD_PROMPT_RE =
  /(?:password|passphrase|passcode|enter\s+pin|one-time\s+code|verification\s+code|密码|口令)\s*[:：]\s*$/i;

// Built-in independent Python 3 OS PTY helper (zero Node C++ addons).
// Authenticates via OMNIKERNEL_PTY_HANDSHAKE over private stdin/stdout pipe,
// opens a real kernel PTY with TIOCSWINSZ resize, SIGINT, and termios ECHO detection.
const PYTHON_PTY_HELPER_SCRIPT = `
import base64, errno, fcntl, hmac, json, os, pty, select, signal, struct, sys, termios, threading

expected = os.environ.get("OMNIKERNEL_PTY_HANDSHAKE", "")
if len(expected) < 16:
    sys.exit(2)

out_lock = threading.Lock()
def emit(obj):
    with out_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
        sys.stdout.flush()

first = sys.stdin.readline()
try:
    auth = json.loads(first)
except Exception:
    sys.exit(1)

if auth.get("type") != "auth" or not hmac.compare_digest(str(auth.get("token", "")), expected):
    emit({"type": "error", "message": "Unauthorized PTY IPC handshake"})
    sys.exit(1)

master_fd = None
child_pid = None
closed = False

def set_winsize(fd, cols, rows):
    c = max(20, min(400, int(cols)))
    r = max(5, min(120, int(rows)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))

def is_echo_disabled(fd):
    try:
        attrs = termios.tcgetattr(fd)
        lflag = attrs[3]
        # Only treat as kernel password mode when canonical input is active and ECHO is off
        # (avoids false positives from interactive readline/raw line editors where ICANON is off).
        return bool(lflag & termios.ICANON) and not bool(lflag & termios.ECHO)
    except Exception:
        return False

def reader_loop(fd, pid):
    global closed
    try:
        while not closed:
            rlist, _, _ = select.select([fd], [], [], 0.05)
            if fd in rlist:
                try:
                    data = os.read(fd, 4096)
                except OSError as e:
                    if e.errno in (errno.EIO, errno.EBADF):
                        break
                    raise
                if not data:
                    break
                emit({
                    "type": "output",
                    "dataBase64": base64.b64encode(data).decode("ascii"),
                    "echoDisabled": is_echo_disabled(fd),
                })
            try:
                wpid, status = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    code = os.waitstatus_to_exitcode(status)
                    emit({"type": "exit", "exitCode": int(code)})
                    closed = True
                    return
            except ChildProcessError:
                emit({"type": "exit", "exitCode": 0})
                closed = True
                return
    finally:
        if not closed:
            try:
                _, status = os.waitpid(pid, 0)
                code = os.waitstatus_to_exitcode(status)
            except Exception:
                code = 0
            emit({"type": "exit", "exitCode": int(code)})
            closed = True

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception as e:
        emit({"type": "error", "message": f"Invalid frame: {e}"})
        continue

    t = req.get("type")
    if t == "spawn":
        shell = req.get("shell") or os.environ.get("SHELL") or "/bin/sh"
        cwd = req.get("cwd") or os.getcwd()
        cols = int(req.get("cols") or 80)
        rows = int(req.get("rows") or 24)
        pid, fd = pty.fork()
        if pid == 0:
            try:
                os.chdir(cwd)
            except Exception:
                pass
            env = dict(os.environ)
            env.pop("OMNIKERNEL_PTY_HANDSHAKE", None)
            env["TERM"] = "xterm-256color"
            env.setdefault("LANG", "C.UTF-8")
            env.setdefault("LC_ALL", "C.UTF-8")
            argv = [shell]
            if os.path.basename(shell) in ("bash", "sh", "zsh"):
                argv.append("-i")
            os.execvpe(shell, argv, env)
        else:
            master_fd = fd
            child_pid = pid
            try:
                set_winsize(master_fd, cols, rows)
            except Exception:
                pass
            emit({"type": "ready", "version": "0.1.0", "backend": "python_pty_helper", "pid": pid})
            th = threading.Thread(target=reader_loop, args=(master_fd, child_pid), daemon=True)
            th.start()
    elif t == "write":
        if master_fd is not None and not closed:
            raw = base64.b64decode(req.get("dataBase64", ""))
            try:
                os.write(master_fd, raw)
            except OSError:
                pass
    elif t == "resize":
        if master_fd is not None and not closed:
            try:
                set_winsize(master_fd, req.get("cols", 80), req.get("rows", 24))
                if child_pid:
                    try:
                        pgrp = os.tcgetpgrp(master_fd)
                        os.killpg(pgrp, signal.SIGWINCH)
                    except Exception:
                        os.kill(child_pid, signal.SIGWINCH)
            except Exception:
                pass
    elif t == "signal":
        sig_name = str(req.get("signal", "SIGINT")).upper()
        if master_fd is not None and not closed:
            if sig_name == "SIGINT":
                try:
                    attrs = termios.tcgetattr(master_fd)
                    isig_on = bool(attrs[3] & termios.ISIG)
                except Exception:
                    isig_on = True
                if isig_on:
                    try:
                        os.write(master_fd, b"\\x03")
                    except OSError:
                        pass
                else:
                    try:
                        pgrp = os.tcgetpgrp(master_fd)
                        os.killpg(pgrp, signal.SIGINT)
                    except Exception:
                        if child_pid:
                            try:
                                os.kill(child_pid, signal.SIGINT)
                            except Exception:
                                pass
            elif child_pid:
                try:
                    os.killpg(os.getpgid(child_pid), signal.SIGTERM)
                except Exception:
                    try:
                        os.kill(child_pid, signal.SIGTERM)
                    except Exception:
                        pass
    elif t == "close":
        closed = True
        if child_pid:
            try:
                os.killpg(os.getpgid(child_pid), signal.SIGTERM)
            except Exception:
                try:
                    os.kill(child_pid, signal.SIGTERM)
                except Exception:
                    pass
        break
`;

interface QueuedAgentCommand {
  id: string;
  command: string;
  actorId: string;
  permissionMode: PermissionMode;
  workspaceDir: string;
  enqueuedAt: number;
  resolve: (res: PtyAgentSendResult) => void;
}

interface ActivePtyProcess {
  ptyId: string;
  child: ChildProcess;
  backend: PtyBackendKind;
  lineBuffer: string;
  ready: boolean;
  readyResolve?: () => void;
  readyReject?: (err: Error) => void;
  pendingAgentQueue: QueuedAgentCommand[];
  drainingAgentQueue: boolean;
  recentSecrets: Array<{ value: string; expiresAt: number }>;
  tailText: string;
  decoder: TextDecoder;
  cursorProbe?: string;
}

export class PtyError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PtyError';
    this.status = status;
    this.code = code;
  }
}

export interface PtyAgentSendResult {
  ok: boolean;
  ptyId: string;
  sent: boolean;
  blocked?: boolean;
  awaitingApproval?: boolean;
  approvalId?: string;
  code?: string;
  reason?: string;
  seq?: number;
}

function clampCols(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 80;
  return Math.max(20, Math.min(400, Math.round(n)));
}

function clampRows(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 24;
  return Math.max(5, Math.min(120, Math.round(n)));
}

function hasDisallowedRawControlBytes(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Allow printable chars, space, tab (0x09). Reject ESC (0x1b), Ctrl+C (0x03), NUL, CR/LF embedded injection, etc.
    if (code < 0x20 && code !== 0x09) {
      return true;
    }
    if (code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function detectRustHelperBinary(): string | null {
  const envBin = process.env.OMNIKERNEL_PTY_HELPER_BIN?.trim();
  if (envBin && path.isAbsolute(envBin) && fs.statSync(envBin, { throwIfNoEntry: false })?.isFile()) {
    return envBin;
  }
  const exe = process.platform === 'win32' ? '.exe' : '';
  // Resolve relative to our code, never the project opened by the user.
  const here = import.meta.dirname;
  const binary = `omnikernel-pty-helper${exe}`;
  const candidates = [path.join(here, binary)];
  const developmentRoot = path.basename(here) === 'dist' ? path.dirname(here)
    : path.basename(here) === 'runtime' ? path.resolve(here, '../..') : undefined;
  if (developmentRoot && fs.existsSync(path.join(developmentRoot, 'src-pty-helper', 'Cargo.toml'))) {
    candidates.push(path.join(developmentRoot, 'src-pty-helper', 'target', 'release', binary));
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function hasPython3Pty(): boolean {
  if (process.platform === 'win32') return false;
  try {
    const res = spawnSync('python3', ['-c', 'import pty, termios, fcntl'], {
      stdio: 'ignore',
      timeout: 2000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function defaultShellPath(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC || 'powershell.exe';
  }
  if (fs.existsSync('/bin/bash')) return '/bin/bash';
  return process.env.SHELL || '/bin/sh';
}

export class PtyManager {
  private readonly db: OmniDatabase;
  private readonly safetyGuard: SafetyGuard;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  readonly daemonInstanceId: string;
  private readonly active = new Map<string, ActivePtyProcess>();
  private readonly rustHelperPath: string | null;
  private readonly pythonPtyAvailable: boolean;

  constructor(deps: {
    db: OmniDatabase;
    safetyGuard: SafetyGuard;
    emitEvent: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.safetyGuard = deps.safetyGuard;
    this.emitEvent = deps.emitEvent;
    this.daemonInstanceId = `daemon_${process.pid}_${crypto.randomBytes(6).toString('hex')}`;
    this.rustHelperPath = detectRustHelperBinary();
    this.pythonPtyAvailable = hasPython3Pty();

    // Any previously alive PTY from an earlier daemon process is strictly read-only history now.
    this.db.markStalePtySessionsHistoryOnly(this.daemonInstanceId);
  }

  getCapabilities(): {
    preferredBackend: PtyBackendKind;
    rustPortablePtyAvailable: boolean;
    pythonPtyHelperAvailable: boolean;
    nodeNativeAddonsUsed: false;
  } {
    const preferredBackend: PtyBackendKind = this.rustHelperPath
      ? 'rust_portable_pty'
      : this.pythonPtyAvailable
        ? 'python_pty_helper'
        : 'controlled_pipe';
    return {
      preferredBackend,
      rustPortablePtyAvailable: Boolean(this.rustHelperPath),
      pythonPtyHelperAvailable: this.pythonPtyAvailable,
      nodeNativeAddonsUsed: false,
    };
  }

  private toView(rec: PtySessionRecord): PtySessionView {
    const live = this.active.get(rec.pty_id);
    const daemonRestarted = rec.daemon_instance_id !== this.daemonInstanceId;
    const historyOnly = rec.status === 'history_only' || (daemonRestarted && !live);
    const processAlive = !historyOnly && rec.status === 'alive' && Boolean(live);
    return {
      ptyId: rec.pty_id,
      sessionId: rec.session_id,
      spaceId: rec.space_id,
      cwd: rec.cwd,
      shell: rec.shell,
      cols: rec.cols,
      rows: rec.rows,
      backend: rec.backend,
      status: historyOnly ? 'history_only' : processAlive ? 'alive' : 'exited',
      processAlive,
      historyOnly,
      daemonRestarted,
      exitCode: rec.exit_code,
      humanTakeover: rec.human_takeover === 1,
      takeoverReason: rec.takeover_reason,
      passwordPromptActive: rec.password_prompt_active === 1,
      queuedAgentInputCount: live ? live.pendingAgentQueue.length : 0,
      lastSeq: rec.last_seq,
      createdAt: rec.created_at,
      updatedAt: rec.updated_at,
      closedAt: rec.closed_at,
    };
  }

  listSessions(filter: { sessionId?: string; spaceId?: string; limit?: number } = {}): PtySessionView[] {
    return this.db.listPtySessions(filter).map((rec) => this.toView(rec));
  }

  getSession(ptyId: string): PtySessionView | undefined {
    const rec = this.db.getPtySession(ptyId);
    return rec ? this.toView(rec) : undefined;
  }

  async createSession(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    cwd: string;
    shell?: string;
    cols?: number;
    rows?: number;
  }): Promise<PtySessionView> {
    const ptyId = `pty_${crypto.randomBytes(6).toString('hex')}`;
    const cwd = path.resolve(input.cwd || process.cwd());
    const shell = input.shell?.trim() || defaultShellPath();
    const cols = clampCols(input.cols);
    const rows = clampRows(input.rows);
    const now = Date.now();
    const handshakeToken = crypto.randomBytes(32).toString('hex');
    const childEnv = { ...process.env };
    for (const key of Object.keys(childEnv)) {
      if (/^OMNIKERNEL_(?:PTY_HANDSHAKE|DAEMON_TOKEN|DEFAULT_API_KEY)$/i.test(key)) delete childEnv[key];
    }

    let backend: PtyBackendKind;
    let child: ChildProcess;

    if (this.rustHelperPath) {
      backend = 'rust_portable_pty';
      child = spawn(this.rustHelperPath, [], {
        cwd,
        windowsHide: true,
        env: { ...childEnv, OMNIKERNEL_PTY_HANDSHAKE: handshakeToken },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else if (this.pythonPtyAvailable) {
      backend = 'python_pty_helper';
      child = spawn('python3', ['-u', '-c', PYTHON_PTY_HELPER_SCRIPT], {
        cwd,
        windowsHide: true,
        env: { ...childEnv, OMNIKERNEL_PTY_HANDSHAKE: handshakeToken },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      backend = 'controlled_pipe';
      const args = process.platform === 'win32' && /^(?:powershell|pwsh)(?:\.exe)?$/i.test(path.basename(shell))
        ? ['-NoLogo', '-NoProfile'] : [];
      child = spawn(shell, args, {
        cwd,
        windowsHide: true,
        env: { ...childEnv, TERM: 'xterm-256color' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }

    const rec: PtySessionRecord = {
      pty_id: ptyId,
      session_id: input.sessionId,
      space_id: input.spaceId,
      actor_id: input.actorId,
      cwd,
      shell,
      cols,
      rows,
      backend,
      status: 'alive',
      exit_code: null,
      daemon_instance_id: this.daemonInstanceId,
      human_takeover: 0,
      takeover_reason: null,
      password_prompt_active: 0,
      last_seq: 0,
      created_at: now,
      updated_at: now,
      closed_at: null,
    };
    this.db.insertPtySession(rec);

    const proc: ActivePtyProcess = {
      ptyId,
      child,
      backend,
      lineBuffer: '',
      ready: backend === 'controlled_pipe',
      pendingAgentQueue: [],
      drainingAgentQueue: false,
      recentSecrets: [],
      tailText: '',
      decoder: new TextDecoder(),
      // portable-pty requests an initial cursor position on ConPTY before it accepts input.
      cursorProbe: process.platform === 'win32' && backend === 'rust_portable_pty' ? '' : undefined,
    };
    this.active.set(ptyId, proc);

    if (backend === 'controlled_pipe') {
      const handlePipeChunk = (chunk: Buffer) => {
        this.handleOutputBytes(ptyId, chunk, false);
      };
      child.stdout?.on('data', handlePipeChunk);
      child.stderr?.on('data', handlePipeChunk);
      child.on('exit', (code) => {
        this.handleProcessExit(ptyId, code ?? 0);
      });
    } else {
      const readyPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('PTY helper handshake timed out'));
        }, 6000);
        proc.readyResolve = () => {
          clearTimeout(timer);
          resolve();
        };
        proc.readyReject = (err: Error) => {
          clearTimeout(timer);
          reject(err);
        };
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        proc.lineBuffer += chunk;
        let nl = proc.lineBuffer.indexOf('\n');
        while (nl !== -1) {
          const line = proc.lineBuffer.slice(0, nl).trim();
          proc.lineBuffer = proc.lineBuffer.slice(nl + 1);
          if (line) {
            this.handleHelperFrame(ptyId, line);
          }
          nl = proc.lineBuffer.indexOf('\n');
        }
      });

      child.on('exit', (code) => {
        if (!proc.ready) {
          proc.readyReject?.(new Error(`PTY helper exited early with code ${code ?? -1}`));
        }
        this.handleProcessExit(ptyId, code ?? 0);
      });

      this.writeHelperFrame(proc, { type: 'auth', token: handshakeToken });
      this.writeHelperFrame(proc, { type: 'spawn', shell, cwd, cols, rows });
      await readyPromise;
    }

    const view = this.toView(this.db.getPtySession(ptyId) ?? rec);
    this.emitEvent(input.sessionId, 'pty.updated', { pty: view });
    return view;
  }

  private writeHelperFrame(proc: ActivePtyProcess, frame: Record<string, unknown>): void {
    if (!proc.child.stdin || proc.child.stdin.destroyed) return;
    proc.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private handleHelperFrame(ptyId: string, line: string): void {
    const proc = this.active.get(ptyId);
    if (!proc) return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(frame.type || '');
    if (type === 'ready') {
      if (proc.cursorProbe !== undefined) return;
      proc.ready = true;
      proc.readyResolve?.();
      return;
    }
    if (type === 'output') {
      const b64 = typeof frame.dataBase64 === 'string' ? frame.dataBase64 : '';
      const echoDisabled = frame.echoDisabled === true;
      if (b64) {
        this.handleOutputBytes(ptyId, Buffer.from(b64, 'base64'), echoDisabled);
      }
      return;
    }
    if (type === 'exit') {
      const exitCode = typeof frame.exitCode === 'number' ? frame.exitCode : 0;
      this.handleProcessExit(ptyId, exitCode);
      return;
    }
    if (type === 'error') {
      const msg = typeof frame.message === 'string' ? frame.message : 'PTY helper error';
      if (!proc.ready) {
        proc.readyReject?.(new Error(msg));
      }
    }
  }

  private scrubRecentSecrets(proc: ActivePtyProcess, rawText: string): { text: string; redacted: boolean } {
    const now = Date.now();
    proc.recentSecrets = proc.recentSecrets.filter((s) => s.expiresAt > now && s.value.length > 0);
    let out = rawText;
    let redacted = false;
    for (const secret of proc.recentSecrets) {
      if (out.includes(secret.value)) {
        out = out.split(secret.value).join('••••••••');
        redacted = true;
      }
    }
    return { text: out, redacted };
  }

  private handleOutputBytes(ptyId: string, buf: Buffer, echoDisabled: boolean): void {
    const proc = this.active.get(ptyId);
    const rec = this.db.getPtySession(ptyId);
    if (!proc || !rec) return;

    let rawText = proc.decoder.decode(buf, { stream: true });
    if (proc.cursorProbe !== undefined) {
      rawText = proc.cursorProbe + rawText;
      const request = '\x1b[6n';
      if (rawText.length < request.length && request.startsWith(rawText)) {
        proc.cursorProbe = rawText;
        return;
      }
      proc.cursorProbe = undefined;
      if (rawText.startsWith(request)) {
        this.writeRawBytesToPty(proc, Buffer.from('\x1b[1;1R'));
        rawText = rawText.slice(request.length);
      }
      proc.ready = true;
      proc.readyResolve?.();
    }
    if (!rawText) return;
    const scrubbed = this.scrubRecentSecrets(proc, rawText);
    proc.tailText = (proc.tailText + scrubbed.text).slice(-512);

    // Strip ANSI escapes before checking password prompt heuristic
    const plainTail = proc.tailText.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd();
    const promptActive = echoDisabled || PASSWORD_PROMPT_RE.test(plainTail);

    if ((promptActive ? 1 : 0) !== rec.password_prompt_active) {
      this.db.updatePtySession(ptyId, { password_prompt_active: promptActive ? 1 : 0 });
    }

    const chunk = this.db.appendPtyChunk({
      ptyId,
      direction: 'output',
      text: scrubbed.text,
      redacted: scrubbed.redacted,
    });

    this.emitEvent(rec.session_id, 'pty.output', {
      ptyId,
      seq: chunk.seq,
      direction: chunk.direction,
      text: chunk.text,
      redacted: chunk.redacted === 1,
      passwordPromptActive: promptActive,
    });
  }

  private handleProcessExit(ptyId: string, exitCode: number): void {
    const proc = this.active.get(ptyId);
    if (proc) {
      this.clearPendingAgentQueue(proc, 'PTY_EXITED', 'PTY process exited');
      this.active.delete(ptyId);
    }
    const rec = this.db.getPtySession(ptyId);
    if (!rec || rec.status === 'history_only') return;
    const updated = this.db.updatePtySession(ptyId, {
      status: 'exited',
      exit_code: exitCode,
      password_prompt_active: 0,
      closed_at: Date.now(),
    });
    if (updated) {
      this.emitEvent(updated.session_id, 'pty.exited', {
        ptyId,
        exitCode,
        pty: this.toView(updated),
      });
    }
  }

  private clearPendingAgentQueue(proc: ActivePtyProcess, code: string, reason: string): number {
    const count = proc.pendingAgentQueue.length;
    while (proc.pendingAgentQueue.length > 0) {
      const item = proc.pendingAgentQueue.shift();
      if (item) {
        item.resolve({
          ok: false,
          ptyId: proc.ptyId,
          sent: false,
          blocked: true,
          code,
          reason,
        });
      }
    }
    return count;
  }

  private assertWritableLivePty(ptyId: string): { rec: PtySessionRecord; proc: ActivePtyProcess } {
    const rec = this.db.getPtySession(ptyId);
    if (!rec) {
      throw new PtyError(404, 'PTY_NOT_FOUND', `PTY session not found: ${ptyId}`);
    }
    if (rec.status === 'history_only' || rec.daemon_instance_id !== this.daemonInstanceId) {
      throw new PtyError(
        409,
        'PTY_HISTORY_ONLY',
        'PTY session belongs to a prior daemon instance and is read-only history',
      );
    }
    const proc = this.active.get(ptyId);
    if (!proc || rec.status !== 'alive') {
      throw new PtyError(409, 'PTY_EXITED', 'PTY process has already exited');
    }
    return { rec, proc };
  }

  private writeRawBytesToPty(proc: ActivePtyProcess, bytes: Buffer): void {
    if (proc.backend === 'controlled_pipe') {
      if (proc.child.stdin && !proc.child.stdin.destroyed) {
        proc.child.stdin.write(bytes);
      }
      return;
    }
    this.writeHelperFrame(proc, {
      type: 'write',
      dataBase64: bytes.toString('base64'),
    });
  }

  /**
   * Reconnects to an existing PTY by sequence number.
   * Strictly read-only replay: NEVER writes replayed history back to PTY stdin.
   */
  reconnect(ptyId: string, afterSeq = 0, limit = 500): PtyReconnectResult {
    const rec = this.db.getPtySession(ptyId);
    if (!rec) {
      throw new PtyError(404, 'PTY_NOT_FOUND', `PTY session not found: ${ptyId}`);
    }
    const view = this.toView(rec);
    const chunks: PtyChunkRecord[] = this.db.listPtyChunks(ptyId, afterSeq, limit);
    return {
      session: view,
      chunks,
      replayed: true,
      wroteToPty: false,
      processAlive: view.processAlive,
      historyOnly: view.historyOnly,
      daemonRestarted: view.daemonRestarted,
      lastSeq: view.lastSeq,
    };
  }

  resize(ptyId: string, cols: number, rows: number): PtySessionView {
    const { rec, proc } = this.assertWritableLivePty(ptyId);
    const nextCols = clampCols(cols);
    const nextRows = clampRows(rows);
    if (proc.backend !== 'controlled_pipe') {
      this.writeHelperFrame(proc, { type: 'resize', cols: nextCols, rows: nextRows });
    }
    const updated = this.db.updatePtySession(ptyId, { cols: nextCols, rows: nextRows }) ?? rec;
    const view = this.toView(updated);
    this.emitEvent(rec.session_id, 'pty.updated', { pty: view });
    return view;
  }

  sendSignal(ptyId: string, signal: 'SIGINT' | 'SIGTERM' = 'SIGINT'): PtySessionView {
    const { rec, proc } = this.assertWritableLivePty(ptyId);
    if (proc.backend === 'controlled_pipe') {
      if (signal === 'SIGINT') {
        try {
          proc.child.kill('SIGINT');
        } catch {
          // ignore
        }
      } else {
        try {
          proc.child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    } else {
      this.writeHelperFrame(proc, { type: 'signal', signal });
    }
    this.db.appendPtyChunk({
      ptyId,
      direction: 'system',
      text: `[signal:${signal}]`,
      redacted: false,
    });
    const updated = this.db.getPtySession(ptyId) ?? rec;
    const view = this.toView(updated);
    this.emitEvent(rec.session_id, 'pty.updated', { pty: view, signal });
    return view;
  }

  setTakeover(
    ptyId: string,
    active: boolean,
    reason?: string,
  ): { session: PtySessionView; clearedAgentQueueCount: number } {
    const rec = this.db.getPtySession(ptyId);
    if (!rec) {
      throw new PtyError(404, 'PTY_NOT_FOUND', `PTY session not found: ${ptyId}`);
    }
    let clearedAgentQueueCount = 0;
    const proc = this.active.get(ptyId);
    if (active && proc) {
      clearedAgentQueueCount = this.clearPendingAgentQueue(
        proc,
        'AGENT_BLOCKED_BY_TAKEOVER',
        reason || 'Human operator took over interactive PTY',
      );
    }
    const updated =
      this.db.updatePtySession(ptyId, {
        human_takeover: active ? 1 : 0,
        takeover_reason: active ? reason || 'Human takeover active' : null,
      }) ?? rec;
    const view = this.toView(updated);
    this.emitEvent(rec.session_id, 'pty.takeover', {
      ptyId,
      humanTakeover: active,
      clearedAgentQueueCount,
      pty: view,
    });
    return { session: view, clearedAgentQueueCount };
  }

  sendHumanInput(
    ptyId: string,
    data: string,
    options: { sensitive?: boolean } = {},
  ): { ok: true; seq: number; redacted: boolean; passwordPromptActive: boolean } {
    const { rec, proc } = this.assertWritableLivePty(ptyId);
    const isSensitive = Boolean(options.sensitive) || rec.password_prompt_active === 1;

    if (isSensitive) {
      const secretCore = data.replace(/[\r\n]+$/g, '');
      if (secretCore.length > 0) {
        proc.recentSecrets.push({ value: secretCore, expiresAt: Date.now() + 4000 });
      }
    }

    const input = process.platform === 'win32' && proc.backend === 'rust_portable_pty'
      ? data.replace(/\r?\n/g, '\r') : data;
    this.writeRawBytesToPty(proc, Buffer.from(input, 'utf8'));

    const storedText = isSensitive ? '••••••••\n' : data;
    const chunk = this.db.appendPtyChunk({
      ptyId,
      direction: 'input',
      text: storedText,
      redacted: isSensitive,
    });

    if (isSensitive && /[\r\n]/.test(data)) {
      // Clear password prompt indicator after submitting password line
      proc.tailText = '';
      this.db.updatePtySession(ptyId, { password_prompt_active: 0 });
    }

    return {
      ok: true,
      seq: chunk.seq,
      redacted: isSensitive,
      passwordPromptActive: isSensitive,
    };
  }

  /**
   * Queues a pending agent command without immediately executing it (useful for takeover queue-clearing tests
   * or serialized agent command dispatch).
   */
  enqueueAgentCommand(input: {
    ptyId: string;
    command: string;
    actorId: string;
    permissionMode: PermissionMode;
    workspaceDir: string;
    delayMs?: number;
  }): Promise<PtyAgentSendResult> {
    const { rec, proc } = this.assertWritableLivePty(input.ptyId);
    if (rec.human_takeover === 1) {
      return Promise.resolve({
        ok: false,
        ptyId: input.ptyId,
        sent: false,
        blocked: true,
        code: 'AGENT_BLOCKED_BY_TAKEOVER',
        reason: 'Human takeover is active; agent input is blocked',
      });
    }
    return new Promise<PtyAgentSendResult>((resolve) => {
      const item: QueuedAgentCommand = {
        id: `ptyq_${crypto.randomBytes(4).toString('hex')}`,
        command: input.command,
        actorId: input.actorId,
        permissionMode: input.permissionMode,
        workspaceDir: input.workspaceDir,
        enqueuedAt: Date.now(),
        resolve,
      };
      proc.pendingAgentQueue.push(item);
      if (input.delayMs && input.delayMs > 0) {
        const timer = setTimeout(() => {
          void this.drainAgentQueue(proc);
        }, input.delayMs);
        timer.unref?.();
      } else {
        void this.drainAgentQueue(proc);
      }
    });
  }

  private async drainAgentQueue(proc: ActivePtyProcess): Promise<void> {
    if (proc.drainingAgentQueue) return;
    proc.drainingAgentQueue = true;
    try {
      while (proc.pendingAgentQueue.length > 0) {
        const rec = this.db.getPtySession(proc.ptyId);
        if (!rec || rec.status !== 'alive') {
          this.clearPendingAgentQueue(proc, 'PTY_EXITED', 'PTY no longer alive');
          break;
        }
        if (rec.human_takeover === 1) {
          this.clearPendingAgentQueue(proc, 'AGENT_BLOCKED_BY_TAKEOVER', 'Human takeover active');
          break;
        }
        const item = proc.pendingAgentQueue.shift();
        if (!item) break;
        const result = await this.sendAgentCommand({
          ptyId: proc.ptyId,
          command: item.command,
          actorId: item.actorId,
          permissionMode: item.permissionMode,
          workspaceDir: item.workspaceDir,
          waitForApproval: false,
        });
        item.resolve(result);
      }
    } finally {
      proc.drainingAgentQueue = false;
    }
  }

  /**
   * Sends an agent command to a live PTY.
   * HARD INVARIANTS:
   * - Rejects raw bytes / control sequences (`RAW_BYTES_DENIED_FOR_AGENT`)
   * - Rejects during human takeover (`AGENT_BLOCKED_BY_TAKEOVER`)
   * - Rejects during password prompts (`PASSWORD_PROMPT_HUMAN_ONLY`)
   * - Enforces SafetyGuard evaluation & approval before writing to PTY
   */
  async sendAgentCommand(input: {
    ptyId: string;
    command: string;
    rawBytes?: boolean;
    actorId: string;
    permissionMode: PermissionMode;
    workspaceDir: string;
    waitForApproval?: boolean;
  }): Promise<PtyAgentSendResult> {
    const { rec, proc } = this.assertWritableLivePty(input.ptyId);

    if (rec.human_takeover === 1) {
      return {
        ok: false,
        ptyId: input.ptyId,
        sent: false,
        blocked: true,
        code: 'AGENT_BLOCKED_BY_TAKEOVER',
        reason: 'Human takeover is active; agent cannot write to PTY',
      };
    }

    if (rec.password_prompt_active === 1) {
      return {
        ok: false,
        ptyId: input.ptyId,
        sent: false,
        blocked: true,
        code: 'PASSWORD_PROMPT_HUMAN_ONLY',
        reason: 'Password prompt active; only human operator may enter credentials',
      };
    }

    const trimmed = input.command.replace(/\r?\n$/, '');
    if (input.rawBytes || !trimmed.trim() || hasDisallowedRawControlBytes(trimmed)) {
      return {
        ok: false,
        ptyId: input.ptyId,
        sent: false,
        blocked: true,
        code: 'RAW_BYTES_DENIED_FOR_AGENT',
        reason:
          'Agent is only permitted to submit complete, SafetyGuard-approved commands (raw bytes and control sequences are forbidden)',
      };
    }

    const evaluation = this.safetyGuard.evaluate(
      'run_shell',
      { command: trimmed, cwd: rec.cwd },
      input.permissionMode,
      input.workspaceDir,
      { actorId: input.actorId, spaceId: rec.space_id },
    );

    if (!evaluation.allowed && !evaluation.requiresApproval) {
      return {
        ok: false,
        ptyId: input.ptyId,
        sent: false,
        blocked: true,
        code: 'SAFETY_GUARD_DENIED',
        reason: evaluation.riskReason || 'Blocked by SafetyGuard',
      };
    }

    if (evaluation.requiresApproval) {
      const { approval, decisionPromise } = this.safetyGuard.requestApproval(
        rec.session_id,
        'pty_exec',
        { ptyId: input.ptyId, command: trimmed, cwd: rec.cwd },
        evaluation.riskReason || `PTY agent command requires approval: ${trimmed}`,
        {
          spaceId: rec.space_id,
          actorId: input.actorId,
          action: 'pty.exec',
          target: rec.cwd,
        },
      );

      if (input.waitForApproval === false) {
        decisionPromise.catch(() => {});
        return {
          ok: false,
          ptyId: input.ptyId,
          sent: false,
          blocked: true,
          awaitingApproval: true,
          approvalId: approval.id,
          code: 'APPROVAL_REQUIRED',
          reason: evaluation.riskReason || 'PTY command requires explicit SafetyGuard approval',
        };
      }

      const decision = await decisionPromise;
      if (!decision.approved) {
        return {
          ok: false,
          ptyId: input.ptyId,
          sent: false,
          blocked: true,
          code: 'APPROVAL_REJECTED',
          reason: decision.note || 'User rejected PTY command',
        };
      }

      // Re-check takeover & liveness after awaiting approval
      const latest = this.db.getPtySession(input.ptyId);
      if (!latest || latest.status !== 'alive' || latest.human_takeover === 1) {
        return {
          ok: false,
          ptyId: input.ptyId,
          sent: false,
          blocked: true,
          code: 'AGENT_BLOCKED_BY_TAKEOVER',
          reason: 'PTY state changed while waiting for approval',
        };
      }
    }

    const lineToSend = trimmed + (process.platform === 'win32' && proc.backend === 'rust_portable_pty' ? '\r' : '\n');
    this.writeRawBytesToPty(proc, Buffer.from(lineToSend, 'utf8'));
    const chunk = this.db.appendPtyChunk({
      ptyId: input.ptyId,
      direction: 'input',
      text: lineToSend,
      redacted: false,
    });
    return {
      ok: true,
      ptyId: input.ptyId,
      sent: true,
      seq: chunk.seq,
    };
  }

  async closeSession(ptyId: string): Promise<PtySessionView> {
    const rec = this.db.getPtySession(ptyId);
    if (!rec) {
      throw new PtyError(404, 'PTY_NOT_FOUND', `PTY session not found: ${ptyId}`);
    }
    const proc = this.active.get(ptyId);
    if (proc) {
      this.clearPendingAgentQueue(proc, 'PTY_CLOSED', 'PTY session closed');
      await new Promise<void>((resolve) => {
        if (proc.child.exitCode !== null || proc.child.signalCode !== null) return resolve();
        const timer = setTimeout(() => {
          try {
            proc.child.kill('SIGKILL');
          } catch {
            // Already exited.
          }
          resolve();
        }, 1500);
        proc.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        // The helper must close its PTY before exiting. Terminating it as
        // soon as we send "close" can strand the shell in its working folder.
        if (proc.backend === 'controlled_pipe') {
          proc.child.kill('SIGTERM');
        } else {
          this.writeHelperFrame(proc, { type: 'close' });
          proc.child.stdin?.end();
        }
      });
      this.active.delete(ptyId);
    }
    const nextStatus = rec.status === 'history_only' ? 'history_only' : 'exited';
    const updated =
      this.db.updatePtySession(ptyId, {
        status: nextStatus,
        exit_code: rec.exit_code ?? 0,
        password_prompt_active: 0,
        closed_at: rec.closed_at ?? Date.now(),
      }) ?? rec;
    const view = this.toView(updated);
    this.emitEvent(rec.session_id, 'pty.exited', { ptyId, pty: view });
    return view;
  }

  async shutdownAll(): Promise<void> {
    const ids = Array.from(this.active.keys());
    await Promise.all(ids.map((id) => this.closeSession(id).catch(() => {})));
  }
}
