import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

const SECRET_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /Bearer\s+[A-Za-z0-9._-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}/g, replacement: 'sk-[REDACTED]' },
  { regex: /\bgh[pousr]_[A-Za-z0-9_]{16,}/g, replacement: 'gh_[REDACTED]' },
  { regex: /[^\s'"]*daemon-token\.secret\b/gi, replacement: '[redacted:daemon-token.secret]' },
  { regex: /([?&]token=)[^&\s]+/gi, replacement: '$1[REDACTED]' },
];

export function sanitizeLogMessage(raw: string): string {
  let out = raw;
  for (const { regex, replacement } of SECRET_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

export function formatLogLine(level: LogLevel, args: unknown[]): string {
  const joined = args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.stack || arg.message;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ')
    .replace(/\r?\n/g, ' \\n ')
    .trim();
  return `[${new Date().toISOString()}] [${level}] ${sanitizeLogMessage(joined)}\n`;
}

let installedLogPath: string | null = null;

export function attachDaemonLogFile(dataDir: string): void {
  if (process.env.OMNIKERNEL_DAEMON_LOG_MANAGED === '1') {
    return;
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const logPath = path.join(dataDir, 'daemon.log');
    if (installedLogPath === logPath) {
      return;
    }
    installedLogPath = logPath;

    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const content = fs.readFileSync(logPath, 'utf8');
      fs.writeFileSync(logPath, content.slice(-512 * 1024), 'utf8');
    }

    const writeLine = (level: LogLevel, args: unknown[]) => {
      try {
        fs.appendFileSync(logPath, formatLogLine(level, args), 'utf8');
      } catch {
        // Non-fatal log write failure
      }
    };

    const origLog = console.log.bind(console);
    const origWarn = console.warn.bind(console);
    const origErr = console.error.bind(console);

    console.log = (...args: unknown[]) => {
      origLog(...args);
      writeLine('INFO', args);
    };
    console.warn = (...args: unknown[]) => {
      origWarn(...args);
      writeLine('WARN', args);
    };
    console.error = (...args: unknown[]) => {
      origErr(...args);
      writeLine('ERROR', args);
    };
  } catch {
    // Non-fatal logger setup error
  }
}
