#!/usr/bin/env node
/**
 * OmniKernel Agent — Idempotent Tauri v2 Node.js 24 Sidecar Staging Script
 *
 * Stages the Node.js (>= 24, with native `node:sqlite`) binary into
 * `src-tauri/binaries/omnikernel-node-<target_triple>[.exe]` so Tauri bundles
 * a zero-dependency runtime alongside the native desktop executable.
 *
 * Note: `src-tauri/binaries/` is gitignored (~120 MB platform binary) and populated
 * cleanly before a native build. The locked Rust PTY helper is staged alongside it.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const BINARIES_DIR = path.join(REPO_ROOT, 'src-tauri', 'binaries');

function parseArgTarget(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' && argv[i + 1]) {
      return argv[i + 1].trim();
    }
    if (arg.startsWith('--target=')) {
      return arg.slice('--target='.length).trim();
    }
  }
  return '';
}

function detectHostTripleFallback() {
  const { platform, arch } = process;
  if (platform === 'win32') {
    return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  }
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (platform === 'linux') {
    return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  }
  throw new Error(`Unsupported platform/arch for Node sidecar: ${platform}/${arch}`);
}

function resolveTargetTriple() {
  const cliTarget = parseArgTarget(process.argv.slice(2));
  if (cliTarget) return cliTarget;

  const envTarget = (
    process.env.TAURI_ENV_TARGET_TRIPLE ||
    process.env.CARGO_BUILD_TARGET ||
    ''
  ).trim();
  if (envTarget) return envTarget;

  try {
    const rustcInfo = execFileSync('rustc', ['-vV'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const hostMatch = rustcInfo.match(/^host:\s*(\S+)/m);
    if (hostMatch?.[1]) {
      return hostMatch[1].trim();
    }
  } catch {
    // rustc may not be installed when running pure JS prep
  }

  return detectHostTripleFallback();
}

function resolveSourceNodeBinary() {
  const candidate = (process.env.OMNIKERNEL_NODE_BINARY || process.execPath || '').trim();
  if (!candidate || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    throw new Error(`Unable to locate source Node.js binary: ${candidate || '(empty)'}`);
  }
  return candidate;
}

function verifyNode24WithSqlite(nodePath) {
  let version = '';
  try {
    version = execFileSync(
      nodePath,
      ['-e', "import('node:sqlite').then(() => console.log(process.versions.node))"],
      {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Source Node binary "${nodePath}" failed Node 24 + native node:sqlite check: ${msg}`,
    );
  }

  const major = Number(version.split('.')[0]);
  if (!Number.isFinite(major) || major < 24) {
    throw new Error(`Node.js >= 24.0.0 with node:sqlite is required, found v${version} at ${nodePath}`);
  }
  return version;
}

function checksum(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function stage(source, destPath) {
  const hash = checksum(source);
  const current = fs.existsSync(destPath) && checksum(destPath) === hash;
  if (!current) fs.copyFileSync(source, destPath);
  if (process.platform !== 'win32') fs.chmodSync(destPath, 0o755);
  if (checksum(destPath) !== hash) throw new Error('Sidecar copy mismatch: ' + destPath);
  console.log('[prepare-sidecar]', current ? 'Up-to-date' : 'Staged', path.basename(destPath), hash);
}

// Ship only Playwright's Chromium driver, its runtime data and legal notices.
// Keep browsers, credentials, profiles, installer scripts and developer UIs out.
function stageBrowserRuntime() {
  const src = path.join(REPO_ROOT, 'node_modules', 'playwright-core');
  const out = path.join(REPO_ROOT, 'dist', 'browser-runtime');
  const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  const version = read(path.join(src, 'package.json')).version;
  if (version !== read(path.join(REPO_ROOT, 'package-lock.json')).packages['node_modules/playwright-core'].version) {
    throw new Error('Install the locked playwright-core version before staging.');
  }
  const files = ['index.js', 'package.json', 'browsers.json', 'LICENSE', 'NOTICE', 'ThirdPartyNotices.txt',
    ...fs.readdirSync(path.join(src, 'lib'), { withFileTypes: true })
      .filter(f => f.isFile() && /\.(js|LICENSE|wasm)$/.test(f.name)).map(f => 'lib/' + f.name)];
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'lib'), { recursive: true });
  for (const file of files) fs.copyFileSync(path.join(src, file), path.join(out, file));
  console.log('[prepare-sidecar] Chromium driver', version, files.length, 'files');
}

function main() {
  const target = resolveTargetTriple();
  if (!/^[a-zA-Z0-9_.-]+$/.test(target) || target.includes('..')) throw new Error('Invalid target triple');
  const host = detectHostTripleFallback();
  if (target !== host && (!process.env.OMNIKERNEL_NODE_BINARY || !process.env.OMNIKERNEL_PTY_HELPER_BIN)) {
    throw new Error('For a non-host target, supply both target-specific binaries explicitly.');
  }
  const srcNode = resolveSourceNodeBinary();
  stageBrowserRuntime();
  console.log('[prepare-sidecar] Node', verifyNode24WithSqlite(srcNode), 'with native SQLite');
  const ext = target.includes('windows') ? '.exe' : '';
  const manifest = path.join(REPO_ROOT, 'src-pty-helper', 'Cargo.toml');
  const targetDir = path.join(REPO_ROOT, 'src-pty-helper', 'target');
  let helper = process.env.OMNIKERNEL_PTY_HELPER_BIN?.trim();
  if (!helper) {
    execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', manifest, '--target-dir', targetDir], {
      cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true,
    });
    helper = path.join(targetDir, process.env.CARGO_BUILD_TARGET ? target : '', 'release', 'omnikernel-pty-helper' + ext);
  }
  if (!path.isAbsolute(helper) || !fs.statSync(helper).isFile()) throw new Error('Invalid PTY helper path');
  fs.mkdirSync(BINARIES_DIR, { recursive: true });
  stage(srcNode, path.join(BINARIES_DIR, 'omnikernel-node-' + target + ext));
  stage(helper, path.join(BINARIES_DIR, 'omnikernel-pty-helper-' + target + ext));
}

main();
