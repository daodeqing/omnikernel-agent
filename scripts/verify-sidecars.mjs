#!/usr/bin/env node
// Run the exact bundled daemon under the bundled runtime from a fresh directory
// with no checkout, system Node dependency, application state or browser profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  for (const name of ['package.json', 'web/package.json', 'package-lock.json', 'web/package-lock.json']) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo, name), 'utf8')).version, manifest.version);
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
      console.log('Isolated payload OK', process.version, cap.preferredBackend, boot.coldStart.totalTokens);
    } finally { await server.stop(); }
  `;
  const env = { ...process.env, OMNIKERNEL_WEB_DIST_DIR: path.join(app, 'web-dist') };
  for (const key of ['OMNIKERNEL_PTY_HELPER_BIN', 'OMNIKERNEL_DAEMON_TOKEN', 'OMNIKERNEL_DEFAULT_API_KEY']) delete env[key];
  execFileSync(path.join(app, 'omnikernel-node' + ext), ['--input-type=module', '-e', probe], {
    cwd: app, windowsHide: true, env, timeout: 30000, stdio: 'inherit',
  });
} finally {
  if (!process.env.OMNIKERNEL_KEEP_TEST_OUTPUT) fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
