#!/usr/bin/env node
// Run the exact bundled daemon under the bundled runtime from a fresh directory
// with no checkout, system Node dependency, application state or browser profile.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const release = process.argv.includes('--release');
const bin = path.join(repo, 'src-tauri', release ? 'target/release' : 'binaries');
const ext = process.platform === 'win32' ? '.exe' : '';
const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8', windowsHide: true }).match(/^host: (\S+)/m)?.[1];
assert.ok(host);
const suffix = (release ? '' : '-' + host) + ext;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-payload-'));
const app = path.join(root, 'app');
const hash = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const native = ['omnikernel-node', 'omnikernel-pty-helper'];

try {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'src-tauri/tauri.conf.json'), 'utf8'));
  assert.deepEqual(manifest.bundle.externalBin, native.map((n) => 'binaries/' + n));
  const archPackage = fs.readFileSync(path.join(repo, 'packaging/arch/PKGBUILD'), 'utf8');
  assert.equal(archPackage.match(/^pkgver=([^\s]+)$/m)?.[1], manifest.version, 'Set the Omarchy package to the desktop version');
  for (const name of ['package.json', 'web/package.json', 'package-lock.json', 'web/package-lock.json']) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo, name), 'utf8')).version, manifest.version);
  }
  for (const crate of ['src-pty-helper', 'src-tauri']) {
    const toml = fs.readFileSync(path.join(repo, crate, 'Cargo.toml'), 'utf8');
    assert.equal(toml.match(/^version\s*=\s*"([^"]+)"/m)?.[1], manifest.version, crate);
  }
  fs.mkdirSync(app);
  for (const name of native) {
    const source = path.join(bin, name + suffix);
    const dest = path.join(app, name + ext);
    assert.ok(fs.statSync(source).size > 0);
    fs.copyFileSync(source, dest);
    if (!ext) fs.chmodSync(dest, 0o755);
    if (release) assert.equal(hash(dest), hash(path.join(repo, 'src-tauri/binaries', name + '-' + host + ext)));
    console.log(name, hash(dest));
  }
  const daemonSource = path.join(repo, 'dist/daemon.mjs');
  const webSource = path.join(repo, 'web/dist');
  fs.copyFileSync(daemonSource, path.join(app, 'daemon.mjs'));
  fs.cpSync(webSource, path.join(app, 'web-dist'), { recursive: true });
  const driver = path.join(repo, 'dist/browser-runtime');
  assert.equal(manifest.bundle.resources['../dist/browser-runtime'], 'browser-runtime');
  fs.cpSync(release ? path.join(bin, 'browser-runtime') : driver, path.join(app, 'browser-runtime'), { recursive: true });
  for (const file of fs.readdirSync(driver, { recursive: true })) {
    const source = path.join(driver, file);
    if (fs.statSync(source).isFile()) assert.equal(hash(path.join(app, 'browser-runtime', file)), hash(source), file);
  }
  if (release) {
    assert.equal(hash(path.join(bin, 'daemon.mjs')), hash(daemonSource));
    for (const file of fs.readdirSync(webSource, { recursive: true })) {
      if (fs.statSync(path.join(webSource, file)).isFile()) {
        assert.equal(hash(path.join(bin, 'web-dist', file)), hash(path.join(webSource, file)), file);
      }
    }
  }
  const probe = `
    import assert from 'node:assert/strict';
    import path from 'node:path';
    import { createDaemonServer } from './daemon.mjs';
    import { createServer } from 'node:http';
    const page = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<input id="note" aria-label="Local note"><button type="button" onclick="this.textContent=document.getElementById(&quot;note&quot;).value">Show note</button>');
    });
    await new Promise(r => page.listen(0, '127.0.0.1', r));
    const server = createDaemonServer({ host: '127.0.0.1', port: 0, dataDir: path.resolve('data'), workspaceDir: process.cwd() });
    try {
      const { token, port } = await server.start();
      const base = 'http://127.0.0.1:' + port;
      const headers = { Authorization: 'Bearer ' + token };
      assert.equal((await fetch(base + '/api/bootstrap')).status, 401);
      const boot = await (await fetch(base + '/api/bootstrap', { headers })).json();
      assert.ok(boot.coldStart.totalTokens > 0 && boot.coldStart.totalTokens < 1400);
      const cap = await (await fetch(base + '/api/pty/capabilities', { headers })).json();
      assert.equal(cap.preferredBackend, 'rust_portable_pty');
      const created = await fetch(base + '/api/pty/sessions', { method: 'POST', headers, body: '{}' });
      assert.equal(created.status, 201);
      assert.ok((await created.json()).pty.processAlive);
      const mobile = await (await fetch(base + '/mobile')).text();
      assert.match(mobile, /\\/assets\\//);
      const call = async (route, body, method = body ? 'POST' : 'GET') => {
        const response = await fetch(base + '/api/' + route, { method, headers, body: JSON.stringify(body) });
        const result = await response.json();
        assert.ok(response.ok && result.ok !== false, route + ' ' + (result.error || response.status));
        return result;
      };
      await call('genes/controlled_browser', { enabled: true }, 'PATCH');
      const capabilities = await call('browser/capabilities');
      assert.ok(capabilities.available && capabilities.driverAvailable, 'Chrome executable or packaged driver missing');
      if (process.env.OMNIKERNEL_CHROME_PATH?.trim()) {
        assert.equal(capabilities.browserBinary, process.env.OMNIKERNEL_CHROME_PATH.trim());
      }
      const { session } = await call('browser/sessions', { url: 'http://127.0.0.1:' + page.address().port });
      const prefix = 'browser/sessions/' + session.browserSessionId;
      assert.ok(session.isolatedContext && !session.daemonTokenExposed);
      for (const [action, name] of [['type', 'Local note'], ['click', 'Show note']]) {
        const { snapshot } = await call(prefix + '/inspect', {});
        const el = snapshot.elements.find(e => e.name === name);
        assert.ok(el, name);
        const result = await call(prefix + '/action', { ...el, action, text: 'Driver works' });
        assert.equal(result.ok, true);
      }
      const { snapshot } = await call(prefix + '/inspect', {});
      assert.ok(snapshot.elements.some(el => el.name === 'Driver works'));
      await call(prefix, undefined, 'DELETE');
      console.log('Packaged isolated Chromium: type, click and read-back OK');
      console.log('Isolated payload OK', process.version, cap.preferredBackend, boot.coldStart.totalTokens);
    } finally { page.close(); await server.stop(); }
  `;
  const env = { ...process.env, OMNIKERNEL_WEB_DIST_DIR: path.join(app, 'web-dist') };
  for (const key of ['OMNIKERNEL_PTY_HELPER_BIN', 'OMNIKERNEL_DAEMON_TOKEN', 'OMNIKERNEL_DEFAULT_API_KEY']) delete env[key];
  // The child already prints its assertion. Propagate its status directly:
  // rethrowing execFileSync would print the entire inline program a second time.
  const result = spawnSync(path.join(app, 'omnikernel-node' + ext), ['--input-type=module', '-e', probe], {
    cwd: app, windowsHide: true, env, timeout: 60000, stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.error || result.status !== 0) {
    console.error('Isolated desktop check failed:', result.error?.code ?? result.signal ?? result.status);
    process.exitCode = result.status || 1;
  }
} finally {
  if (!process.env.OMNIKERNEL_KEEP_TEST_OUTPUT) fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
