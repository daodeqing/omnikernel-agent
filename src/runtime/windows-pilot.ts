import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { detectRustHelperBinary } from './pty-manager.js';
import type { DesktopControl, DesktopSnapshot, DesktopWindow } from '../types.js';

interface Result {
  ok: boolean;
  error?: string;
  controls?: DesktopControl[];
  windows?: DesktopWindow[];
  verified?: boolean;
}

function command(data: Record<string, unknown>) {
  const helper = process.platform === 'win32' && detectRustHelperBinary();
  if (!helper) throw new Error('UIA_UNAVAILABLE');
  const token = randomBytes(32).toString('hex');
  const input = JSON.stringify({ type: 'auth', token }) + '\n' + JSON.stringify(data) + '\n';
  // No daemon bearer, unrelated gateway keys or personal environment in this helper.
  const env = { SystemRoot: process.env.SystemRoot, OMNIKERNEL_PTY_HANDSHAKE: token };
  return { helper, input, env };
}

function decode(output: string): Result {
  let result: Result;
  try { result = JSON.parse(output); } catch { throw new Error('UIA_UNAVAILABLE'); }
  if (!result.ok) throw new Error(result.error || 'UIA_UNAVAILABLE');
  return result;
}

function query(mode: 'windows' | 'probe'): Result {
  const { helper, input, env } = command({ mode });
  const res = spawnSync(helper, ['--desktop-uia'], {
    input, env, windowsHide: true, timeout: 2500, encoding: 'utf8', maxBuffer: 256 * 1024,
  });
  if (res.status !== 0) throw new Error('UIA_UNAVAILABLE');
  return decode(res.stdout);
}

export function hasWindowsDriver() {
  try { return query('probe').ok; } catch { return false; }
}

export function listWindows() {
  return query('windows').windows ?? [];
}

// Never block stop/approval handling behind a UI Automation provider.
async function run(data: Record<string, unknown>, signal: AbortSignal): Promise<Result> {
  const { helper, input, env } = command(data);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(helper, ['--desktop-uia'], {
      env, windowsHide: true, signal, timeout: 10_000, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 512 * 1024) child.kill();
    });
    child.once('error', () => reject(new Error('UIA_STOPPED')));
    child.stdin.once('error', () => reject(new Error('UIA_UNAVAILABLE')));
    child.once('close', code => {
      if (code !== 0 || signal.aborted) return reject(new Error('UIA_STOPPED'));
      try { resolve(decode(output)); } catch (e) { reject(e); }
    });
    child.stdin.end(input);
  });
}

export class WindowsPilot {
  readonly expiresAt = Date.now() + 10 * 60_000;
  private readonly abort = new AbortController();
  private controls: DesktopControl[] = [];
  private proposal: DesktopSnapshot['proposal'] = null;
  private busy = false;
  private readonly expiry: ReturnType<typeof setTimeout>;

  constructor(readonly target: DesktopWindow, readonly shareWithAgent: boolean, onExpired: () => void) {
    this.expiry = setTimeout(() => { this.stop(); onExpired(); }, this.expiresAt - Date.now());
    this.expiry.unref();
  }

  stop() {
    clearTimeout(this.expiry);
    this.abort.abort();
    this.controls = [];
    this.proposal = null;
  }

  private assertActive() {
    if (this.abort.signal.aborted || Date.now() >= this.expiresAt) throw new Error('WINDOW_ACCESS_EXPIRED');
  }

  get reviewPending() {
    return !!this.proposal && !this.abort.signal.aborted && Date.now() < this.proposal.expiresAt;
  }

  snapshot(): DesktopSnapshot {
    this.assertActive();
    if (this.proposal && Date.now() >= this.proposal.expiresAt) this.proposal = null;
    return { controls: this.controls, proposal: this.proposal, shareWithAgent: this.shareWithAgent, expiresAt: this.expiresAt };
  }

  private async read() {
    const result = await run({ mode: 'inspect', window: this.target.id }, this.abort.signal);
    this.assertActive();
    this.controls = result.controls ?? [];
    if (this.proposal && !this.controls.some(c => JSON.stringify(c) === JSON.stringify(this.proposal?.control))) {
      this.proposal = null;
    }
    return this.snapshot();
  }

  async inspect(): Promise<DesktopSnapshot> {
    this.assertActive();
    if (this.busy) throw new Error('WINDOW_BUSY');
    this.busy = true;
    try {
      return await this.read();
    } catch (error) {
      this.controls = [];
      this.proposal = null;
      throw error;
    } finally { this.busy = false; }
  }

  propose(id: string, text: string | undefined, fromAgent: boolean) {
    if (this.busy || this.snapshot().proposal) throw new Error('WINDOW_BUSY');
    if (fromAgent && !this.shareWithAgent) throw new Error('WINDOW_PRIVATE');
    const control = this.controls.find(c => c.id === id);
    if (!control || control.kind === 'read') throw new Error('CONTROL_UNAVAILABLE');
    if (control.kind === 'append') {
      if (!text || Buffer.byteLength(text) > 512 || /[\p{Cc}\p{Cf}]|password|token|secret|sk-|密钥|密码|验证码/iu.test(text)) {
        throw new Error('TEXT_NOT_ALLOWED');
      }
    } else if (text !== undefined) throw new Error('INVALID_ACTION');
    this.proposal = { id: randomUUID(), control, text, fromAgent, expiresAt: Date.now() + 60_000 };
    return this.snapshot();
  }

  async decide(id: string, accept: boolean) {
    const request = this.snapshot().proposal;
    if (!request || request.id !== id || this.busy) throw new Error('PROPOSAL_EXPIRED');
    this.proposal = null; // consume before the first await, no replay or automatic retry
    if (!accept) return { status: 'rejected', snapshot: this.snapshot() };
    this.busy = true;
    const before = this.controls.filter(c => c.kind === 'read');
    this.controls = [];
    try {
      const result = await run({
        mode: 'act', window: this.target.id, control: request.control, text: request.text,
      }, this.abort.signal);
      if (request.control.kind === 'invoke') await new Promise(r => setTimeout(r, 150));
      let verified = !!result.verified;
      try {
        await this.read();
        if (request.control.kind === 'invoke') {
          verified = before.some(previous => this.controls.some(current => current.kind === 'read' &&
            current.id === previous.id && current.value !== previous.value));
        }
      } catch {
        // An input may have been delivered before the app closed. Never repeat it.
        this.assertActive();
      }
      return { status: verified ? 'verified' : 'unconfirmed', snapshot: this.snapshot() };
    } finally { this.busy = false; }
  }
}
