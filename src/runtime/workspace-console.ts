import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceConsoleSessionInfo } from '../types.js';

const MAX_CONSOLE_SESSIONS = 4;
const RING_BUFFER_MAX_BYTES = 64 * 1024;
const MAX_DETECTED_URLS = 8;
const MAX_STDERR_LINES = 24;

export interface ConsoleStreamPacket {
  type: 'output' | 'url_detected' | 'exit';
  consoleId: string;
  stream?: 'stdout' | 'stderr' | 'system';
  data?: string;
  url?: string;
  exitCode?: number | null;
  timestamp: number;
}

interface InternalConsoleSession {
  id: string;
  sessionId: string;
  cwd: string;
  shell: string;
  child: ChildProcessWithoutNullStreams;
  running: boolean;
  exitCode: number | null;
  createdAt: number;
  ringBuffer: string;
  detectedUrls: string[];
  stderrLines: string[];
  subscribers: Set<(packet: ConsoleStreamPacket) => void>;
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[a-zA-Z]/g;
const LOCAL_DEV_URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(\/[^\s'"`<>)]*)?/gi;

export function normalizeLocalDevUrl(rawUrl: string): string | null {
  try {
    const cleaned = rawUrl.trim().replace(/[.,;:!?)]+$/, '');
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '0.0.0.0' && host !== '::1' && host !== '[::1]') {
      return null;
    }
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const targetHost = host === '0.0.0.0' || host === '::1' || host === '[::1]' ? '127.0.0.1' : host;
    return `${parsed.protocol}//${targetHost}:${port}${parsed.pathname || '/'}${parsed.search || ''}`;
  } catch {
    return null;
  }
}

function resolveShellCommand(): { command: string; args: string[]; label: string } {
  if (process.platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'],
      label: 'powershell.exe',
    };
  }
  const preferred = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/bash';
  if (fs.existsSync(preferred)) {
    return {
      command: preferred,
      args: [],
      label: path.basename(preferred),
    };
  }
  return {
    command: '/bin/sh',
    args: [],
    label: 'sh',
  };
}

export class WorkspaceConsoleManager {
  private readonly sessions = new Map<string, InternalConsoleSession>();

  private toPublicInfo(s: InternalConsoleSession): WorkspaceConsoleSessionInfo {
    return {
      id: s.id,
      cwd: s.cwd,
      shell: s.shell,
      running: s.running,
      exitCode: s.exitCode,
      createdAt: s.createdAt,
      detectedUrls: [...s.detectedUrls],
      mode: 'streaming-shell',
    };
  }

  list(sessionId?: string): WorkspaceConsoleSessionInfo[] {
    const out: WorkspaceConsoleSessionInfo[] = [];
    for (const s of this.sessions.values()) {
      if (sessionId && s.sessionId !== sessionId) continue;
      out.push(this.toPublicInfo(s));
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  getInfo(consoleId: string): WorkspaceConsoleSessionInfo | null {
    const s = this.sessions.get(consoleId);
    return s ? this.toPublicInfo(s) : null;
  }

  getOwnerSessionId(consoleId: string): string | null {
    return this.sessions.get(consoleId)?.sessionId ?? null;
  }

  getReplayBuffer(consoleId: string): string {
    return this.sessions.get(consoleId)?.ringBuffer ?? '';
  }

  getLastErrorSnippet(consoleId: string): string {
    const s = this.sessions.get(consoleId);
    if (!s) return '';
    return s.stderrLines.join('\n').trim();
  }

  spawnSession(input: {
    sessionId: string;
    cwd: string;
    initialCommand?: string;
  }): WorkspaceConsoleSessionInfo {
    // Reap dead sessions if over limit, or reject if 4 live sessions already exist
    let liveCount = 0;
    for (const s of this.sessions.values()) {
      if (s.running) liveCount += 1;
    }
    if (liveCount >= MAX_CONSOLE_SESSIONS) {
      throw new Error(`Maximum concurrent workspace consoles (${MAX_CONSOLE_SESSIONS}) reached. Stop one first.`);
    }

    const resolvedCwd = path.resolve(input.cwd);
    if (!fs.existsSync(resolvedCwd)) {
      throw new Error(`Workspace directory does not exist: ${resolvedCwd}`);
    }

    const { command, args, label } = resolveShellCommand();
    const id = `console_${crypto.randomUUID().slice(0, 8)}`;

    const child = spawn(command, args, {
      cwd: resolvedCwd,
      env: {
        ...process.env,
        FORCE_COLOR: '1',
        TERM: 'xterm-256color',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const record: InternalConsoleSession = {
      id,
      sessionId: input.sessionId,
      cwd: resolvedCwd,
      shell: label,
      child,
      running: true,
      exitCode: null,
      createdAt: Date.now(),
      ringBuffer: '',
      detectedUrls: [],
      stderrLines: [],
      subscribers: new Set(),
    };

    const appendOutput = (stream: 'stdout' | 'stderr' | 'system', chunk: string) => {
      if (!chunk) return;
      record.ringBuffer += chunk;
      if (record.ringBuffer.length > RING_BUFFER_MAX_BYTES) {
        record.ringBuffer = record.ringBuffer.slice(record.ringBuffer.length - RING_BUFFER_MAX_BYTES);
      }

      const plain = chunk.replace(ANSI_ESCAPE_RE, '');
      if (stream === 'stderr' || /(?:error|exception|failed|EADDRINUSE|SyntaxError|TypeError)/i.test(plain)) {
        const lines = plain
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length > 0) {
          record.stderrLines.push(...lines);
          if (record.stderrLines.length > MAX_STDERR_LINES) {
            record.stderrLines.splice(0, record.stderrLines.length - MAX_STDERR_LINES);
          }
        }
      }

      // Scan for local Dev Server URLs (http://localhost:<port>, http://127.0.0.1:<port>)
      LOCAL_DEV_URL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = LOCAL_DEV_URL_RE.exec(plain)) !== null) {
        const normalized = normalizeLocalDevUrl(match[0]);
        if (normalized && !record.detectedUrls.includes(normalized)) {
          record.detectedUrls.push(normalized);
          if (record.detectedUrls.length > MAX_DETECTED_URLS) {
            record.detectedUrls.shift();
          }
          const urlPacket: ConsoleStreamPacket = {
            type: 'url_detected',
            consoleId: id,
            url: normalized,
            timestamp: Date.now(),
          };
          for (const sub of record.subscribers) sub(urlPacket);
        }
      }

      const packet: ConsoleStreamPacket = {
        type: 'output',
        consoleId: id,
        stream,
        data: chunk,
        timestamp: Date.now(),
      };
      for (const sub of record.subscribers) sub(packet);
    };

    appendOutput(
      'system',
      `[OmniKernel Workspace Console (${label}, streaming-shell)] cwd=${resolvedCwd}\r\n`,
    );

    child.stdout.on('data', (buf: Buffer) => {
      appendOutput('stdout', buf.toString('utf8'));
    });

    child.stderr.on('data', (buf: Buffer) => {
      appendOutput('stderr', buf.toString('utf8'));
    });

    child.on('error', (err) => {
      appendOutput('stderr', `\r\n[console error] ${err.message}\r\n`);
    });

    child.on('close', (code) => {
      record.running = false;
      record.exitCode = typeof code === 'number' ? code : -1;
      appendOutput('system', `\r\n[process exited with code ${record.exitCode}]\r\n`);
      const exitPacket: ConsoleStreamPacket = {
        type: 'exit',
        consoleId: id,
        exitCode: record.exitCode,
        timestamp: Date.now(),
      };
      for (const sub of record.subscribers) sub(exitPacket);
    });

    this.sessions.set(id, record);

    if (input.initialCommand && input.initialCommand.trim()) {
      this.write(id, `${input.initialCommand.trim()}\n`);
    }

    return this.toPublicInfo(record);
  }

  write(consoleId: string, data: string): boolean {
    const s = this.sessions.get(consoleId);
    if (!s || !s.running || !s.child.stdin.writable) {
      return false;
    }
    try {
      s.child.stdin.write(data);
      return true;
    } catch {
      return false;
    }
  }

  subscribe(consoleId: string, listener: (packet: ConsoleStreamPacket) => void): () => void {
    const s = this.sessions.get(consoleId);
    if (!s) return () => {};
    s.subscribers.add(listener);
    return () => {
      s.subscribers.delete(listener);
    };
  }

  kill(consoleId: string, remove = true): boolean {
    const s = this.sessions.get(consoleId);
    if (!s) return false;
    if (s.running) {
      try {
        s.child.kill('SIGTERM');
        const timer = setTimeout(() => {
          if (s.running) {
            try {
              s.child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 1200);
        timer.unref();
      } catch {
        // ignore
      }
    }
    if (remove) {
      this.sessions.delete(consoleId);
    }
    return true;
  }

  shutdownAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.kill(id, true);
    }
  }
}
