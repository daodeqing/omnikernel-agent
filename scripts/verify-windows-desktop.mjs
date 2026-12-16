#!/usr/bin/env node
// Only the disposable Windows release runner starts the packaged WebView2.
// The debug port and isolated profile belong to this child, never to a release.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run in the Windows release job');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Use a disposable Windows runner');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-webview-'));
const app = path.join(root, 'Portable Agent');
const data = path.join(root, 'data');
const workspace = path.join(root, 'workspace');
const zip = path.resolve(import.meta.dirname, '../src-tauri/target/release/bundle/OmniKernel-Agent-windows-x64-portable.zip');
const loopback = '127.0.0.1';
const requests = [];
const provider = http.createServer(async (req, res) => {
  if (req.url?.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
  }
  if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(body);
  const usage = { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 };
  const answer = { model: body.model, usage };
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ...answer, choices: [{ message: { role: 'assistant', content: 'Portable aside' }, finish_reason: 'stop' }] }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [delta, finish_reason] of [[{ content: 'Desktop reply' }, null], [{}, 'stop']]) {
    res.write('data: ' + JSON.stringify({ ...answer, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
});

const freePort = async () => {
  const socket = net.createServer();
  await new Promise((resolve) => socket.listen(0, loopback, resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
};
let child;
let browser;
async function waitForReady(label, check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    assert.equal(child.exitCode, null, 'Desktop exited before ' + label);
    if (await check()) return;
    await delay(200);
  }
  if (label === 'WebView2') {
    console.log('WebView2 created its profile:', fs.existsSync(path.join(root, 'webview')));
  }
  throw new Error('Timed out waiting for ' + label);
}
const ready = (url) => fetch(url, { signal: AbortSignal.timeout(750) }).then((r) => r.ok, () => false);

try {
  execFileSync('7z.exe', ['x', '-y', '-o' + app, zip], { windowsHide: true, stdio: 'ignore' });
  fs.mkdirSync(workspace);
  for (const file of ['index.js', 'lib/coreBundle.js', 'lib/utilsBundle.js', 'LICENSE', 'NOTICE']) {
    assert.ok(fs.statSync(path.join(app, 'browser-runtime', file)).size > 0);
  }
  await new Promise((resolve) => provider.listen(0, loopback, resolve));
  const port = await freePort();
  const debug = Number(process.argv[2]);
  assert.ok(Number.isInteger(debug) && debug > 1024 && debug <= 65535);
  assert.notEqual(debug, port);
  const base = 'http://' + loopback + ':' + port;
  const endpoint = 'http://' + loopback + ':' + debug;
  const system = path.join(process.env.SystemRoot, 'System32');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^OMNIKERNEL_|^NODE_|^WEBVIEW2_|^PATH$/i.test(key)) delete env[key];
  }
  child = spawn(path.join(app, 'omnikernel-agent.exe'), [], {
    cwd: app, windowsHide: true, stdio: 'ignore',
    env: {
      ...env, PATH: [system, path.join(system, 'WindowsPowerShell', 'v1.0')].join(';'),
      OMNIKERNEL_PORT: String(port),
      // Test the extended drive paths returned by Windows resource APIs.
      // Leave the daemon and sidecars themselves on automatic discovery.
      OMNIKERNEL_WORKSPACE_DIR: path.toNamespacedPath(workspace),
      OMNIKERNEL_DATA_DIR: path.toNamespacedPath(data),
      OMNIKERNEL_DEFAULT_GATEWAY_URL: 'http://' + loopback + ':' + provider.address().port + '/v1',
      OMNIKERNEL_DEFAULT_API_KEY: randomUUID(),
      // Scope Playwright to this disposable child. Non-elevated WebView2 hosts may
      // read the per-process option instead of the runner's per-executable policy.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + debug,
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview'),
    },
  });
  await waitForReady('packaged daemon', () => ready(base + '/healthz'));
  assert.equal((await fetch(base + '/api/bootstrap')).status, 401);
  const token = fs.readFileSync(path.join(data, 'daemon-token.secret'), 'utf8').trim();
  const headers = { Authorization: 'Bearer ' + token };
  const boot = await (await fetch(base + '/api/bootstrap', { headers })).json();
  assert.ok(boot.coldStart.totalTokens > 0 && boot.coldStart.totalTokens < 1400);
  const cap = await (await fetch(base + '/api/pty/capabilities', { headers })).json();
  assert.equal(cap.preferredBackend, 'rust_portable_pty');
  assert.ok(fs.readFileSync(path.join(data, 'daemon.log'), 'utf8').toLowerCase().includes(path.join(app, 'omnikernel-node.exe').toLowerCase()));
  console.log('PASS ZIP desktop boots with bundled Node, Rust PTY and authenticated daemon', boot.coldStart.totalTokens);

  await waitForReady('WebView2', () => ready(endpoint + '/json/version'));
  browser = await chromium.connectOverCDP(endpoint);
  const webview = () => browser.contexts().flatMap((ctx) => ctx.pages())
    .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()));
  await waitForReady('Tauri webview page', webview);
  const page = webview();
  console.log('Connected to packaged Tauri page');
  page.setDefaultTimeout(12000);
  const input = page.getByTestId('message-composer');
  await input.waitFor();
  assert.ok(await page.evaluate(() => window.__OMNIKERNEL_DAEMON__?.managedByTauri === true));
  await page.getByTestId('open-settings').click();
  await page.getByTestId('probe-drafts').click();
  await page.getByTestId('gateway-chat-model').first().selectOption('gpt-4o-mini');
  await page.locator('[data-settings-tab=conversation]').click();
  await page.locator('[data-pref=instructions]').fill('WEBVIEW-INSTRUCTIONS');
  await page.locator('[data-pref=style]').selectOption('concise');
  await page.locator('[data-pref=maxOutputTokens]').fill('256');
  await page.locator('[data-settings-tab=safety]').click();
  // Read the actual WebView2 registration state. Leave the runner's startup preferences untouched.
  await page.getByTestId('launch-at-login').waitFor();
  assert.equal(await page.getByTestId('launch-at-login').isChecked(),
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:autostart|is_enabled')));
  await page.getByTestId('settings-modified-enter').check();
  await page.locator('[role=dialog] button[type=submit]').click();
  await page.locator('[role=dialog]').waitFor({ state: 'hidden' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await input.waitFor();
  assert.equal(await input.getAttribute('aria-keyshortcuts'), 'Control+Enter Meta+Enter');
  await input.fill('portable-question');
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'portable-question\n');
  assert.equal(requests.length, 0);
  await input.press('Control+Enter');
  await page.locator('[data-branch-message]').filter({ hasText: 'Desktop reply' }).first().waitFor();
  assert.equal(requests[0].messages.at(-1).content, 'portable-question');
  assert.match(requests[0].messages[1].content, /WEBVIEW-INSTRUCTIONS/);
  assert.match(requests[0].messages[1].content, /Lead with the answer/);
  assert.equal(requests[0].max_tokens, 256);
  assert.ok(boot.settings.gateways.every((gateway) => gateway.apiKeys.length === 0));
  console.log('PASS packaged WebView2: redacted gateway list, persisted instructions, style and output cap on real request');
  await page.keyboard.press('Control+f');
  const query = page.getByTestId('conversation-search').locator('input');
  await query.fill('portable-question');
  await page.locator('[data-search-hit]').filter({ hasText: 'portable-question' }).waitFor();
  await query.press('Escape');
  await input.fill('/btw portable-side');
  await input.press('Control+Enter');
  await page.getByTestId('side-question').getByText(/Portable aside/).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].messages.at(-1).content, 'portable-side');
  assert.equal(requests[1].tools?.length ?? 0, 0);
  assert.doesNotMatch(JSON.stringify(requests[1]), /WEBVIEW-INSTRUCTIONS/);
  assert.equal(await page.locator('[data-branch-message]').filter({ hasText: 'Portable aside' }).count(), 0);
  console.log('PASS actual Windows WebView2: saved key binding, real send, find, /btw isolated from the main branch');

  await page.getByTestId('open-settings').click();
  await page.getByTestId('check-chat').click();
  await page.getByTestId('gateway-notice').filter({ hasText: /已收到文本回复|Received text/ }).waitFor();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].max_tokens, 128);
  assert.deepEqual(requests[2].messages, [{ role: 'user', content: 'Reply with only OK.' }]);
  assert.equal(requests[2].tools?.length ?? 0, 0);
  const search = page.getByTestId('settings-search');
  await search.fill('直播');
  await search.press('Enter');
  await page.locator('[data-desktop=chatFontSize]').selectOption('16');
  await page.locator('[data-desktop=broadcast]').check();
  await page.locator('[role=dialog] button[type=submit]').click();
  const demo = page.getByTestId('broadcast-input');
  await demo.waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await demo.waitFor();
  assert.equal(await input.count(), 0);
  assert.equal(await demo.evaluate(n => getComputedStyle(n).fontSize), '16px');
  assert.doesNotMatch(await page.locator('body').innerText(), /portable-question|WEBVIEW-INSTRUCTIONS/);
  await demo.fill('Share demo@example.org 203.0.113.71');
  assert.doesNotMatch(await demo.inputValue(), /demo@|203\.0\.113/);
  await demo.press('Enter');
  assert.equal(requests.length, 3);
  await demo.press('Control+Enter');
  await page.getByTestId('broadcast-view').getByText('Desktop reply', { exact: true }).waitFor();
  assert.equal(requests.length, 4);
  assert.match(requests[3].messages.at(-1).content, /^Share .*•••/);
  assert.doesNotMatch(requests[3].messages.at(-1).content, /demo@|203\.0\.113/);
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /WEBVIEW-INSTRUCTIONS/);
  await page.getByTestId('broadcast-exit').click();
  await page.getByTestId('broadcast-confirm').click();
  await input.waitFor();
  assert.equal(await input.evaluate(n => getComputedStyle(n).fontSize), '16px');
  console.log('PASS packaged Windows WebView2: saved-model test, search, broadcast restart, masked send and confirmed exit');

  await page.getByTestId('open-settings').click();
  // This is the first settings open after the broadcast reload. Wait for the lazy module to mount.
  await page.getByTestId('settings-search').waitFor();
  assert.equal(await page.locator('[data-settings-tab]').count(), 9);
  assert.equal(await page.locator('.settings-navigation [data-page]').count(), 17);
  await page.locator('[data-settings-tab=shortcuts]').click();
  await page.locator('[data-shortcut=temporary]').selectOption('Alt+7');
  await page.locator('[data-settings-tab=desktop]').click();
  await page.locator('[data-desktop=highContrast]').check();
  await page.locator('[role=dialog] button[type=submit]').click();
  await page.locator('[role=dialog]').waitFor({ state: 'hidden' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await input.waitFor();
  await page.locator('[data-contrast=more]').waitFor();
  await page.keyboard.press('Alt+7');
  const question = page.getByTestId('temporary-input');
  await question.fill('portable-temporary');
  await question.press('Control+Enter');
  await page.getByTestId('temporary-message').getByText('Portable aside').waitFor();
  assert.equal(requests.length, 5);
  assert.deepEqual(requests[4].messages, [{ role: 'user', content: 'portable-temporary' }]);
  assert.equal(requests[4].tools?.length ?? 0, 0);
  await page.getByTestId('temporary-close').click();
  await page.getByTestId('temporary-discard').click();
  await page.getByTestId('temporary-chat').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-branch-message]').filter({ hasText: 'portable-temporary' }).count(), 0);
  console.log('PASS portable WebView2: shortcut, contrast and a private turn on the saved model');
} finally {
  await browser?.close().catch(() => {});
  if (child?.pid && child.exitCode === null) {
    // The tray keeps the desktop resident. Stop only this test's process tree.
    execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  }
  provider.closeAllConnections();
  provider.close();
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
