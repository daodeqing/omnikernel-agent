import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PermissionMode } from './types.js';

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  workspaceDir: string;
  defaultGatewayUrl: string;
  defaultApiKey: string;
  fallbackGatewayUrls: string[];
  defaultPermissionMode: PermissionMode;
  dailyBudgetUsd: number;
  piiRedaction: boolean;
  telemetry: false;
  allowLanRemote: boolean;
  omarchyThemePath: string;
  daemonToken?: string;
}

/**
 * Zero-dependency .env parser supporting comments, `export KEY=VALUE`,
 * single/double quotes, and escaped newlines in double-quoted values.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const line = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trimStart()
      : trimmed;

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    let rawValue = line.slice(eqIndex + 1).trim();
    if (!rawValue) {
      result[key] = '';
      continue;
    }

    const quoteChar = rawValue[0];
    if (quoteChar === '"' || quoteChar === "'") {
      const endQuoteIdx = findClosingQuote(rawValue, quoteChar);
      const inner = endQuoteIdx > 0 ? rawValue.slice(1, endQuoteIdx) : rawValue.slice(1);
      if (quoteChar === '"') {
        result[key] = inner
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      } else {
        result[key] = inner;
      }
      continue;
    }

    // Strip unquoted inline comments (`VALUE # comment`)
    const hashIdx = rawValue.indexOf(' #');
    if (hashIdx !== -1) {
      rawValue = rawValue.slice(0, hashIdx).trimEnd();
    }
    result[key] = rawValue;
  }

  return result;
}

function findClosingQuote(text: string, quoteChar: string): number {
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === '\\' && quoteChar === '"') {
      i += 1;
      continue;
    }
    if (text[i] === quoteChar) {
      return i;
    }
  }
  return -1;
}

function readDotEnvFromCwd(cwd: string): Record<string, string> {
  const envPath = path.join(cwd, '.env');
  try {
    if (!fs.existsSync(envPath)) {
      return {};
    }
    const content = fs.readFileSync(envPath, 'utf8');
    return parseDotEnv(content);
  } catch {
    return {};
  }
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return fallback;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value.trim());
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

function parseNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value.trim());
  if (Number.isFinite(parsed) && parsed >= 0) {
    return parsed;
  }
  return fallback;
}

function parsePermissionMode(value: string | undefined, fallback: PermissionMode): PermissionMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'readonly' || normalized === 'workspace' || normalized === 'auto') {
    return normalized;
  }
  return fallback;
}

function parseCsvUrls(value: string | undefined): string[] {
  if (!value || !value.trim()) {
    return [];
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Loads OmniKernel runtime configuration from `.env` (in cwd, without overwriting explicit
 * `process.env` values), `process.env`, and optional programmatic overrides.
 */
export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cwd = process.cwd();
  const dotEnv = readDotEnvFromCwd(cwd);

  const mergedEnv: Record<string, string | undefined> = { ...dotEnv };
  for (const [key, val] of Object.entries(process.env)) {
    if (val !== undefined) {
      mergedEnv[key] = val;
    }
  }

  const workspaceDir = path.resolve(
    overrides.workspaceDir ??
      (mergedEnv.OMNIKERNEL_WORKSPACE_DIR?.trim() || cwd),
  );

  const dataDir = path.resolve(
    overrides.dataDir ??
      (mergedEnv.OMNIKERNEL_DATA_DIR?.trim() || './.omnikernel-data'),
  );

  const envToken = mergedEnv.OMNIKERNEL_DAEMON_TOKEN?.trim();
  const resolvedToken = overrides.daemonToken?.trim() || (envToken ? envToken : undefined);

  const defaultOmarchyPath = path.join(
    os.homedir(),
    '.config/omarchy/current/theme/colors.toml',
  );

  const host =
    overrides.host ??
    (mergedEnv.OMNIKERNEL_HOST?.trim() || '127.0.0.1');

  const port =
    overrides.port !== undefined
      ? overrides.port
      : parsePort(mergedEnv.OMNIKERNEL_PORT, 18700);

  const defaultGatewayUrl =
    overrides.defaultGatewayUrl ??
    (mergedEnv.OMNIKERNEL_DEFAULT_GATEWAY_URL?.trim() || 'http://127.0.0.1:8317/v1');

  const defaultApiKey =
    overrides.defaultApiKey ??
    (mergedEnv.OMNIKERNEL_DEFAULT_API_KEY?.trim() || 'sk-local-gateway');

  const fallbackGatewayUrls =
    overrides.fallbackGatewayUrls ??
    parseCsvUrls(mergedEnv.OMNIKERNEL_FALLBACK_GATEWAY_URLS);

  const defaultPermissionMode =
    overrides.defaultPermissionMode ??
    parsePermissionMode(mergedEnv.OMNIKERNEL_DEFAULT_PERMISSION_MODE, 'workspace');

  const dailyBudgetUsd =
    overrides.dailyBudgetUsd !== undefined
      ? overrides.dailyBudgetUsd
      : parseNumber(mergedEnv.OMNIKERNEL_DAILY_BUDGET_USD, 10.0);

  const piiRedaction =
    overrides.piiRedaction !== undefined
      ? overrides.piiRedaction
      : parseBool(mergedEnv.OMNIKERNEL_PII_REDACTION, false);

  const allowLanRemote =
    overrides.allowLanRemote !== undefined
      ? overrides.allowLanRemote
      : parseBool(mergedEnv.OMNIKERNEL_ALLOW_LAN_REMOTE, false);

  const omarchyThemePath =
    overrides.omarchyThemePath ??
    (mergedEnv.OMNIKERNEL_OMARCHY_THEME_PATH?.trim() || defaultOmarchyPath);

  return {
    host,
    port,
    dataDir,
    workspaceDir,
    defaultGatewayUrl,
    defaultApiKey,
    fallbackGatewayUrls,
    defaultPermissionMode,
    dailyBudgetUsd,
    piiRedaction,
    telemetry: false as const,
    allowLanRemote,
    omarchyThemePath,
    ...(resolvedToken ? { daemonToken: resolvedToken } : {}),
  };
}

/**
 * Resolves the 256-bit Bearer token used by the Daemon HTTP/WS API:
 * 1. Explicit token argument if non-empty
 * 2. `process.env.OMNIKERNEL_DAEMON_TOKEN` if non-empty
 * 3. Persisted secret at `${dataDir}/daemon-token.secret` (created with 0o600 on POSIX if missing)
 */
export function ensureDaemonToken(dataDir: string, explicitToken?: string): string {
  const direct = explicitToken?.trim();
  if (direct) {
    return direct;
  }

  const envToken = process.env.OMNIKERNEL_DAEMON_TOKEN?.trim();
  if (envToken) {
    return envToken;
  }

  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });

  const secretPath = path.join(resolvedDir, 'daemon-token.secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length > 0) {
      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(secretPath, 0o600);
        } catch {
          // Best-effort permission enforcement on POSIX
        }
      }
      return existing;
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretPath, `${token}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length > 0) {
        return existing;
      }
      fs.writeFileSync(secretPath, `${token}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } else {
      throw error;
    }
  }

  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(secretPath, 0o600);
    } catch {
      // Best-effort permission enforcement on POSIX
    }
  }

  return token;
}
