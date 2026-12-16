#!/usr/bin/env node
/**
 * OmniKernel Agent — Zero-Dependency Standalone Desktop App Verification
 *
 * Verifies that the compiled Tauri v2 release executable (`omnikernel-agent`),
 * bundled Node 24 sidecar (`omnikernel-node`), bundled `daemon.mjs`, and
 * bundled `web-dist/` work completely standalone from an isolated temp directory
 * with NO repository files, NO `node` on PATH, CWD `/`, and a brand-new `HOME`.
 * Also verifies the built Debian (`.deb`) package declares zero `nodejs` dependency.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const RELEASE_DIR = path.join(REPO_ROOT, 'src-tauri', 'target', 'release');
const DEB_BUNDLE_DIR = path.join(RELEASE_DIR, 'bundle', 'deb');

const DEFAULT_PORT = 18700;
const BASE_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(step, total, title) {
  console.log(`\n[${step}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

async function isPortFree(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function waitForHealth(url, { timeoutMs = 20_000, getOutput } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok === true) {
          return body;
        }
      }
    } catch {
      // retry until daemon listens
    }
    await sleep(100);
  }
  const extra = getOutput ? `\nCaptured process output:\n${getOutput()}` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}/healthz${extra}`);
}

async function run() {
  const totalSteps = 8;

  // ---------------------------------------------------------------------------
  logStep(1, totalSteps, 'Verify compiled release binary, Node 24 sidecar, daemon.mjs, web-dist & .deb');
  // ---------------------------------------------------------------------------
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'omnikernel-agent.exe' : 'omnikernel-agent';
  const sidecarName = isWin ? 'omnikernel-node.exe' : 'omnikernel-node';

  const relExe = path.join(RELEASE_DIR, exeName);
  const relSidecar = path.join(RELEASE_DIR, sidecarName);
  const helperName = 'omnikernel-pty-helper' + (isWin ? '.exe' : '');
  const relHelper = path.join(RELEASE_DIR, helperName);
  assert.ok(fs.statSync(relHelper).size > 0, 'Missing PTY helper');
  const relDaemon = path.join(RELEASE_DIR, 'daemon.mjs');
  const relWebDist = path.join(RELEASE_DIR, 'web-dist');

  assert.ok(fs.existsSync(relExe), `Missing release binary: ${relExe}`);
  assert.ok(fs.existsSync(relSidecar), `Missing bundled sidecar binary: ${relSidecar}`);
  assert.ok(fs.existsSync(relDaemon), `Missing bundled daemon resource: ${relDaemon}`);
  assert.ok(
    fs.existsSync(path.join(relWebDist, 'index.html')),
    `Missing bundled web-dist/index.html resource: ${relWebDist}`,
  );

  assert.ok(fs.existsSync(DEB_BUNDLE_DIR), `Missing deb bundle directory: ${DEB_BUNDLE_DIR}`);
  const debFiles = fs.readdirSync(DEB_BUNDLE_DIR).filter((f) => f.endsWith('.deb'));
  assert.ok(debFiles.length > 0, `No .deb package found in ${DEB_BUNDLE_DIR}`);
  const debPath = path.join(DEB_BUNDLE_DIR, debFiles[0]);
  logPass(`Release assets + ${debFiles[0]} verified in ${path.relative(REPO_ROOT, RELEASE_DIR)}`);

  // ---------------------------------------------------------------------------
  logStep(2, totalSteps, 'Inspect .deb contents and Depends (must have ZERO nodejs runtime dependency)');
  // ---------------------------------------------------------------------------
  const debContents = execFileSync('dpkg-deb', ['-c', debPath], { encoding: 'utf8' });
  assert.match(debContents, /omnikernel-agent/, '.deb missing omnikernel-agent binary');
  assert.match(debContents, /omnikernel-pty-helper/, '.deb missing PTY helper');
  assert.match(debContents, /omnikernel-node/, '.deb missing bundled omnikernel-node sidecar');
  assert.match(debContents, /daemon\.mjs/, '.deb missing bundled daemon.mjs');
  assert.match(debContents, /browser-runtime\/index\.js/, '.deb missing controlled browser driver');
  assert.match(debContents, /web-dist\/index\.html/, '.deb missing bundled web-dist/index.html');

  const debDepends = execFileSync('dpkg-deb', ['-f', debPath, 'Depends'], {
    encoding: 'utf8',
  }).trim();
  assert.ok(
    !/\bnodejs\b/i.test(debDepends),
    `.deb Depends must NOT require nodejs, got: ${debDepends}`,
  );
  logPass(`.deb bundles sidecar + web-dist cleanly; Depends="${debDepends}" (0 nodejs dep)`);

  // ---------------------------------------------------------------------------
  logStep(3, totalSteps, 'Stage isolated standalone app outside repo (zero repo files, clean HOME)');
  // ---------------------------------------------------------------------------
  const portFree = await isPortFree('127.0.0.1', DEFAULT_PORT);
  assert.ok(
    portFree,
    `Port ${DEFAULT_PORT} is already in use; stop existing daemon before standalone test.`,
  );

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-standalone-'));
  const isolatedAppDir = path.join(tempRoot, 'app');
  const freshHome = path.join(tempRoot, 'home');
  fs.mkdirSync(isolatedAppDir, { recursive: true });
  fs.mkdirSync(freshHome, { recursive: true });

  const isoExe = path.join(isolatedAppDir, exeName);
  const isoSidecar = path.join(isolatedAppDir, sidecarName);
  const isoDaemon = path.join(isolatedAppDir, 'daemon.mjs');
  const isoWebDist = path.join(isolatedAppDir, 'web-dist');

  fs.copyFileSync(relExe, isoExe);
  fs.copyFileSync(relSidecar, isoSidecar);
  fs.copyFileSync(relHelper, path.join(isolatedAppDir, helperName));
  fs.copyFileSync(relDaemon, isoDaemon);
  fs.cpSync(relWebDist, isoWebDist, { recursive: true });
  fs.cpSync(path.join(RELEASE_DIR, 'browser-runtime'), path.join(isolatedAppDir, 'browser-runtime'), { recursive: true });
  if (!isWin) {
    fs.chmodSync(isoExe, 0o755);
    fs.chmodSync(isoSidecar, 0o755);
  }
  logPass(`Isolated standalone folder ready at ${isolatedAppDir}`);

  let child = null;
  let capturedOutput = '';

  try {
    // -------------------------------------------------------------------------
    logStep(4, totalSteps, 'Boot standalone app from CWD="/" with PATH="/usr/bin:/bin" (no system node)');
    // -------------------------------------------------------------------------
    const cleanPath = '/usr/bin:/bin';
    const hasXvfbRun = fs.existsSync('/usr/bin/xvfb-run');
    const cleanEnv = {
      HOME: freshHome,
      USER: process.env.USER || 'antigravity',
      PATH: cleanPath,
      LANG: 'C.UTF-8',
      ...(process.env.DBUS_SESSION_BUS_ADDRESS
        ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
        : {}),
      ...(!hasXvfbRun && process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
    };

    const spawnCmd = hasXvfbRun ? '/usr/bin/xvfb-run' : isoExe;
    const spawnArgs = hasXvfbRun ? ['-a', isoExe] : [];

    child = spawn(spawnCmd, spawnArgs, {
      cwd: '/',
      env: cleanEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (chunk) => {
      capturedOutput += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      capturedOutput += chunk.toString('utf8');
    });

    const health = await waitForHealth(BASE_URL, {
      timeoutMs: 20_000,
      getOutput: () => capturedOutput,
    });
    assert.equal(health.ok, true, 'Expected /healthz ok=true');
    logPass(`Standalone desktop app booted daemon at ${BASE_URL} with clean PATH`);

    // -------------------------------------------------------------------------
    logStep(5, totalSteps, 'Verify daemon.log proves bundled omnikernel-node (Node 24) & 0600 secret');
    // -------------------------------------------------------------------------
    const dataDir = path.join(freshHome, '.local', 'share', 'dev.omnikernel.agent');
    const tokenPath = path.join(dataDir, 'daemon-token.secret');
    const logPath = path.join(dataDir, 'daemon.log');

    assert.ok(fs.existsSync(tokenPath), `Missing daemon-token.secret at ${tokenPath}`);
    const tokenStat = fs.statSync(tokenPath);
    assert.equal(
      tokenStat.mode & 0o777,
      0o600,
      `Expected 0600 permissions on token secret, got ${(tokenStat.mode & 0o777).toString(8)}`,
    );
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    assert.ok(token.length >= 32, 'Expected non-empty 256-bit token in daemon-token.secret');

    // Wait briefly to ensure log buffer flushed
    let daemonLog = '';
    for (let i = 0; i < 20; i += 1) {
      if (fs.existsSync(logPath)) {
        daemonLog = fs.readFileSync(logPath, 'utf8');
        if (daemonLog.includes('[omnikernel-daemon] Runtime:')) break;
      }
      await sleep(50);
    }

    assert.match(
      daemonLog,
      /\[omnikernel-daemon\] Runtime:\s*Node\s+24\./,
      `Expected Node 24 runtime line in daemon.log, got:\n${daemonLog}`,
    );
    assert.ok(
      daemonLog.includes(isoSidecar),
      `Expected daemon.log runtime path to be bundled sidecar "${isoSidecar}", got:\n${daemonLog}`,
    );
    logPass(`Verified sidecar runtime in daemon.log (${isoSidecar}) and 0600 secret`);

    // -------------------------------------------------------------------------
    logStep(6, totalSteps, 'Verify 401 auth gate, <1400 token cold start & safe ~/OmniKernelWorkspace');
    // -------------------------------------------------------------------------
    const unauthRes = await fetch(`${BASE_URL}/api/bootstrap`);
    assert.equal(unauthRes.status, 401, 'Unauthenticated /api/bootstrap must return 401');

    const authRes = await fetch(`${BASE_URL}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authRes.status, 200, 'Authenticated /api/bootstrap must return 200');
    const boot = await authRes.json();
    const pty = await fetch(`${BASE_URL}/api/pty/capabilities`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal((await pty.json()).preferredBackend, 'rust_portable_pty');

    assert.ok(
      boot.coldStart?.totalTokens > 0 && boot.coldStart.totalTokens < 1400,
      `Expected coldStart tokens in (0, 1400), got ${boot.coldStart?.totalTokens}`,
    );

    const expectedWorkspace = path.join(freshHome, 'OmniKernelWorkspace');
    const actualWorkspace = boot.spaces?.[0]?.workspace_path;
    assert.equal(
      actualWorkspace,
      expectedWorkspace,
      `Expected safe default workspace "${expectedWorkspace}", got "${actualWorkspace}"`,
    );
    assert.ok(fs.existsSync(expectedWorkspace), 'Expected ~/OmniKernelWorkspace to exist');
    const probeFile = path.join(expectedWorkspace, '.write-probe');
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    logPass(
      `Auth gate (401->200), coldStart=${boot.coldStart.totalTokens} tokens, writable workspace=${expectedWorkspace}`,
    );

    // -------------------------------------------------------------------------
    logStep(7, totalSteps, 'Verify standalone /mobile HTML serves bundled Vite assets from web-dist');
    // -------------------------------------------------------------------------
    const mobileRes = await fetch(`${BASE_URL}/mobile`);
    assert.equal(mobileRes.status, 200, 'Expected GET /mobile -> 200');
    const mobileHtml = await mobileRes.text();
    assert.ok(
      mobileHtml.includes('/assets/') && !mobileHtml.includes('has not been built yet'),
      'Expected bundled web-dist Vite assets on /mobile instead of fallback notice',
    );
    logPass('GET /mobile serves bundled Vite assets without a repo checkout');

    // -------------------------------------------------------------------------
    logStep(8, totalSteps, 'Verify clean shutdown (no orphaned daemon)');
    // -------------------------------------------------------------------------
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        if (child?.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });

    // Wait up to 3s for daemon port to close cleanly
    let freed = false;
    for (let i = 0; i < 30; i += 1) {
      if (await isPortFree('127.0.0.1', DEFAULT_PORT)) {
        freed = true;
        break;
      }
      await sleep(100);
    }
    assert.ok(freed, `Expected port ${DEFAULT_PORT} to be released after clean shutdown`);
    logPass('Standalone app & daemon shut down cleanly and released port 18700');

    console.log('\nALL 8 ZERO-DEPENDENCY STANDALONE APP VERIFICATION GATES PASSED!');
  } finally {
    if (child && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nSTANDALONE APP VERIFICATION FAILED:', err);
  process.exit(1);
});
