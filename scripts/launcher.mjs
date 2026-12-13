#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trimStart()
      : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let rawValue = line.slice(eqIndex + 1).trim();
    if (!rawValue) {
      result[key] = '';
      continue;
    }
    const q = rawValue[0];
    if (q === '"' || q === "'") {
      const end = rawValue.indexOf(q, 1);
      const inner = end > 0 ? rawValue.slice(1, end) : rawValue.slice(1);
      result[key] =
        q === '"'
          ? inner
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, '\r')
              .replace(/\\t/g, '\t')
              .replace(/\\"/g, '"')
              .replace(/\\\\/g, '\\')
          : inner;
    } else {
      const hashIdx = rawValue.indexOf(' #');
      if (hashIdx !== -1) rawValue = rawValue.slice(0, hashIdx).trimEnd();
      result[key] = rawValue;
    }
  }
  return result;
}

function loadEnvMap() {
  const envPath = path.join(REPO_ROOT, '.env');
  let dotEnv = {};
  try {
    if (fs.existsSync(envPath)) {
      dotEnv = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
    }
  } catch {
    // ignore unreadable .env
  }
  return { ...dotEnv, ...process.env };
}

function parseArgs(argv) {
  const opts = {
    dev: false,
    daemonOnly: false,
    host: undefined,
    port: undefined,
    dataDir: undefined,
    urlPath: '/',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dev') opts.dev = true;
    else if (arg === '--daemon-only' || arg === '--no-browser') opts.daemonOnly = true;
    else if (arg === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (arg === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (arg === '--data-dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (arg === '--path' && argv[i + 1]) opts.urlPath = argv[++i];
  }
  return opts;
}

async function isHealthy(connectHost, port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://${connectHost}:${port}/healthz`, {
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealth(connectHost, port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isHealthy(connectHost, port)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function readDaemonToken(dataDir, envMap, timeoutMs = 5000) {
  const explicit = envMap.OMNIKERNEL_DAEMON_TOKEN?.trim();
  if (explicit) return explicit;

  const secretPath = path.join(dataDir, 'daemon-token.secret');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(secretPath)) {
        const val = fs.readFileSync(secretPath, 'utf8').trim();
        if (val.length > 0) return val;
      }
    } catch {
      // retry until daemon finishes writing
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return '';
}

function findExecutableOnPath(candidates) {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const name of candidates) {
    for (const dir of dirs) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          if (process.platform !== 'win32') {
            fs.accessSync(full, fs.constants.X_OK);
          }
          return full;
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

function getLanIpv4Addresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

function isWaylandOrHyprland() {
  if (process.platform !== 'linux') return false;
  const wayland = Boolean(process.env.WAYLAND_DISPLAY);
  const desktop = (process.env.XDG_CURRENT_DESKTOP || '').toLowerCase();
  const sessionType = (process.env.XDG_SESSION_TYPE || '').toLowerCase();
  return wayland || desktop.includes('hyprland') || sessionType === 'wayland';
}

function openFramelessAppWindow(targetUrl) {
  const platform = process.platform;

  if (platform === 'linux') {
    const waylandFlags = isWaylandOrHyprland()
      ? ['--ozone-platform=wayland', '--enable-features=UseOzonePlatform']
      : [];

    const candidates = [
      'google-chrome',
      'google-chrome-stable',
      'chromium',
      'chromium-browser',
      'brave',
      'brave-browser',
      'microsoft-edge',
      'microsoft-edge-stable',
    ];
    const bin = findExecutableOnPath(candidates);
    if (bin) {
      const child = spawn(
        bin,
        [...waylandFlags, `--app=${targetUrl}`, '--class=omnikernel-agent'],
        { detached: true, stdio: 'ignore' },
      );
      child.unref();
      return { launched: true, browser: bin, wayland: waylandFlags.length > 0 };
    }

    const xdgOpen = findExecutableOnPath(['xdg-open']);
    if (xdgOpen) {
      const child = spawn(xdgOpen, [targetUrl], { detached: true, stdio: 'ignore' });
      child.unref();
      return { launched: true, browser: 'xdg-open', wayland: false };
    }
    return { launched: false, browser: null, wayland: false };
  }

  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';
    const winCandidates = [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      localAppData ? path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') : '',
    ].filter(Boolean);

    const exe =
      winCandidates.find((p) => fs.existsSync(p)) ||
      findExecutableOnPath(['msedge.exe', 'chrome.exe', 'brave.exe']);

    if (exe) {
      const child = spawn(exe, [`--app=${targetUrl}`], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { launched: true, browser: exe, wayland: false };
    }

    const child = spawn('cmd.exe', ['/c', 'start', '""', targetUrl], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { launched: true, browser: 'default-shell', wayland: false };
  }

  if (platform === 'darwin') {
    const macCandidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
    const bin = macCandidates.find((p) => fs.existsSync(p));
    if (bin) {
      const child = spawn(bin, [`--app=${targetUrl}`], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { launched: true, browser: bin, wayland: false };
    }

    const child = spawn('open', [targetUrl], { detached: true, stdio: 'ignore' });
    child.unref();
    return { launched: true, browser: 'open', wayland: false };
  }

  return { launched: false, browser: null, wayland: false };
}

function startDaemonDetached({ dev, host, port, dataDir, envMap }) {
  const childEnv = {
    ...envMap,
    OMNIKERNEL_HOST: host,
    OMNIKERNEL_PORT: String(port),
    OMNIKERNEL_DATA_DIR: dataDir,
  };

  if (dev) {
    const localTsx = path.join(
      REPO_ROOT,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
    );
    const tsEntry = path.join(REPO_ROOT, 'src', 'daemon', 'index.ts');
    if (fs.existsSync(localTsx)) {
      const child = spawn(localTsx, [tsEntry], {
        cwd: REPO_ROOT,
        env: childEnv,
        detached: true,
        stdio: 'ignore',
        shell: process.platform === 'win32',
      });
      child.unref();
      return 'dev (tsx)';
    }
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const child = spawn(npxCmd, ['tsx', tsEntry], {
      cwd: REPO_ROOT,
      env: childEnv,
      detached: true,
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
    child.unref();
    return 'dev (npx tsx)';
  }

  const distEntry = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
  if (!fs.existsSync(distEntry)) {
    throw new Error(
      `Missing ${distEntry}. Run "npm run build" first or pass "--dev".`,
    );
  }

  const child = spawn(process.execPath, [distEntry], {
    cwd: REPO_ROOT,
    env: childEnv,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return 'dist/daemon.mjs';
}

async function fetchPairingInfo(connectHost, port, token) {
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://${connectHost}:${port}/api/mobile/pairing`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const envMap = loadEnvMap();

  const host = opts.host || envMap.OMNIKERNEL_HOST?.trim() || '127.0.0.1';
  const port =
    opts.port !== undefined && Number.isInteger(opts.port)
      ? opts.port
      : Number(envMap.OMNIKERNEL_PORT || 18700);
  const dataDir = path.resolve(
    REPO_ROOT,
    opts.dataDir || envMap.OMNIKERNEL_DATA_DIR?.trim() || './.omnikernel-data',
  );

  const connectHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

  let alreadyRunning = await isHealthy(connectHost, port);
  if (!alreadyRunning) {
    const modeLabel = startDaemonDetached({
      dev: opts.dev,
      host,
      port,
      dataDir,
      envMap,
    });
    console.log(`[omnikernel] Starting daemon (${modeLabel}) on http://${host}:${port} ...`);
    const ok = await waitForHealth(connectHost, port, 25000);
    if (!ok) {
      console.error(
        `[omnikernel] Daemon failed to pass /healthz within 25s at http://${connectHost}:${port}/healthz`,
      );
      process.exit(1);
    }
  } else {
    console.log(`[omnikernel] Reusing healthy daemon at http://${connectHost}:${port}`);
  }

  const token = await readDaemonToken(dataDir, envMap);
  const cleanPath = opts.urlPath.startsWith('/') ? opts.urlPath : `/${opts.urlPath}`;
  const appUrl = token
    ? `http://${connectHost}:${port}${cleanPath}?token=${encodeURIComponent(token)}`
    : `http://${connectHost}:${port}${cleanPath}`;

  console.log(`[omnikernel] Desktop URL: ${appUrl}`);

  const pairing = await fetchPairingInfo(connectHost, port, token);
  const lanAddrs = getLanIpv4Addresses();
  if (pairing && pairing.url) {
    const hint = pairing.allowedLan
      ? '(LAN remote enabled)'
      : '(Enable "LAN Remote" in Settings to allow mobile devices)';
    console.log(`[omnikernel] Mobile Pairing URL: ${pairing.url} ${hint}`);
  } else if (lanAddrs.length > 0 && token) {
    console.log(
      `[omnikernel] LAN Mobile Hint: http://${lanAddrs[0]}:${port}/mobile?token=${token}`,
    );
  }

  if (opts.daemonOnly) {
    console.log('[omnikernel] --daemon-only set; skipping browser window launch.');
    return;
  }

  const launchResult = openFramelessAppWindow(appUrl);
  if (launchResult.launched) {
    console.log(
      `[omnikernel] Opened frameless window via ${launchResult.browser}${launchResult.wayland ? ' (Wayland/Ozone)' : ''}`,
    );
  } else {
    console.log('[omnikernel] No graphical browser found; open the Desktop URL manually.');
  }
}

main().catch((err) => {
  console.error('[omnikernel] Launcher error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
