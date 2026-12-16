#!/usr/bin/env node
// Collect the result from the real Win32 application as well as the UIA provider.
// No other window is attached. This test uses no desktop screenshots or real keys.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

if (process.platform !== 'win32') {
  console.log('SKIP Windows UI Automation on', process.platform);
  process.exit(0);
}

const repo = path.resolve(import.meta.dirname, '..');
const helper = path.join(repo, 'src-pty-helper');
execFileSync('cargo', ['build', '--locked', '--release', '--example', 'desktop_fixture',
  '--manifest-path', path.join(helper, 'Cargo.toml'), '--target-dir', path.join(helper, 'target')], {
  stdio: 'inherit', windowsHide: true,
});
const binary = process.argv.includes('--release')
  ? path.join(repo, 'src-tauri/target/release/omnikernel-pty-helper.exe')
  : path.join(helper, 'target/release/omnikernel-pty-helper.exe');
assert.ok(fs.statSync(binary).isFile());
process.env.OMNIKERNEL_PTY_HELPER_BIN = binary;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-selected-window-'));
const server = createDaemonServer({ host: '127.0.0.1', port: 0, workspaceDir: root, dataDir: path.join(root, 'data') });
const fixture = spawn(path.join(helper, 'target/release/examples/desktop_fixture.exe'), [], {
  cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
});
let observed, browser;
createInterface({ input: fixture.stdout }).on('line', line => { observed = JSON.parse(line); });
async function verify(predicate, label) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await delay(50);
  }
  throw new Error(label);
}
try {
  const { port, token } = await server.start();
  const base = 'http://127.0.0.1:' + port + '/api/';
  const sessionId = 'default-session';
  const call = async (route, body, status = 200, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + route, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, route + ' ' + (result.error ?? response.status));
    return result;
  };
  const lp = 'live-pilot/';
  await verify(() => !!observed, 'Fixture not ready');
  assert.equal((await fetch(base + lp + 'windows')).status, 401);
  await call(lp + 'windows', undefined, 403);
  await call('genes/live_pilot', { enabled: true }, 200, 'PATCH');
  const capabilities = (await call(lp + 'capabilities')).capabilities;
  assert.equal(capabilities.effectiveMode, 'selected_window', capabilities.reason);
  const target = (await call(lp + 'windows')).windows.find(w => w.title === observed.title && w.app === 'desktop_fixture.exe');
  assert.ok(target, 'Expected the visible test application');
  const input = { sessionId, lockedWindowId: target.id };
  await call(lp + 'sessions', input, 403);
  const attach = async shareWithAgent => (await call(lp + 'sessions',
    { ...input, ownerSelected: true, shareWithAgent }, 201)).pilot.pilotSessionId;
  const first = await attach(false);
  const prefix = id => lp + 'sessions/' + id + '/';
  const snap = await call(prefix(first) + 'inspect', {});
  assert.equal(snap.controls.length, 2);
  assert.ok(!JSON.stringify(snap).includes('hidden-fixture-value'));
  await assert.rejects(server.livePilotBridge.agentInspect(sessionId), /share/);
  const text = snap.controls.find(c => c.kind === 'append');
  const check = snap.controls.find(c => c.kind === 'toggle');
  assert.equal(text.value, 'Note ');
  assert.equal(check.value, 'off');
  await call(prefix(first) + 'propose', { controlId: '0,0' }, 409);
  await call(prefix(first) + 'propose', { controlId: text.id, text: 'password' }, 409);
  const edit = { controlId: text.id, text: 'verified 你好' };
  const reject = (await call(prefix(first) + 'propose', edit)).proposal;
  await call(prefix(first) + 'decide', { id: reject.id, accept: false });
  const pending = (await call(prefix(first) + 'propose', edit)).proposal;
  assert.equal(observed.note, 'Note ');
  await call(prefix(first) + 'decide', { id: reject.id, accept: true }, 409);
  const accepted = await call(prefix(first) + 'decide', { id: pending.id, accept: true });
  assert.equal(accepted.status, 'verified');
  await verify(() => observed.note === 'Note verified 你好', 'Application did not observe the appended text');
  await call(prefix(first) + 'decide', { id: pending.id, accept: true }, 409);
  const next = await attach(true);
  await call(prefix(first) + 'inspect', {}, 403);
  const agent = await server.livePilotBridge.agentInspect(sessionId);
  assert.equal(agent.pilotSessionId, next);
  assert.throws(() => server.livePilotBridge.agentPropose('another-session', next, 'click ' + check.id));
  assert.throws(() => server.livePilotBridge.agentPropose(sessionId, next, 'click 9,7'));
  const proposed = server.livePilotBridge.agentPropose(sessionId, next, 'click ' + check.id);
  assert.equal(proposed.executed, false);
  assert.equal(observed.checked, false);
  const review = (await call(prefix(next) + 'snapshot', {})).proposal;
  assert.equal(review.fromAgent, true);
  const toggled = await call(prefix(next) + 'decide', { id: review.id, accept: true });
  assert.equal(toggled.status, 'verified');
  await verify(() => observed.checked, 'Application did not observe a checkbox change');
  assert.equal(observed.note, 'Note verified 你好');
  const noAction = (await call(prefix(next) + 'propose', { controlId: check.id })).proposal;
  await call(prefix(next) + 'emergency-stop', { reason: 'Test stop' });
  await call(prefix(next) + 'decide', { id: noAction.id, accept: true }, 403);
  await call(prefix(next) + 'resume', {}, 409);
  await assert.rejects(server.livePilotBridge.agentInspect(sessionId));
  const log = await call(prefix(first) + 'audit');
  assert.ok(log.audit.some(row => row.status === 'verified'));
  assert.ok(!JSON.stringify(log).includes('verified 你好'));
  assert.equal(observed.checked, true);
  // The user-facing path must be able to operate the *same* Win32 controls.
  // Only select the exact fixture instance. Never record desktop/window lists.
  await call('settings', { locale: 'zh-CN' }, 200, 'PUT');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? chromium.executablePath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 600, height: 680 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const id = name => page.getByTestId(name);
  await page.goto(base.slice(0, -4) + '?token=' + encodeURIComponent(token), { waitUntil: 'networkidle' });
  const composer = id('message-composer');
  await composer.fill('/computer');
  await composer.press('Escape');
  await composer.press('Enter');
  await id('window-list').click();
  await id('window-select').selectOption(target.id);
  assert.equal(await id('window-share').isChecked(), false);
  await id('window-attach').click();
  await id('desktop-access').waitFor();
  await id('window-element').waitFor();
  const uiPilot = (await call(lp + 'sessions')).sessions.find(p => p.state === 'ready');
  assert.ok(uiPilot && uiPilot.sessionId === sessionId);
  const controls = (await call(prefix(uiPilot.pilotSessionId) + 'snapshot', {})).controls;
  const editId = controls.find(c => c.kind === 'append').id;
  assert.ok(!(await id('window-control').innerText()).includes('hidden-fixture-value'));
  await assert.rejects(server.livePilotBridge.agentInspect(sessionId), /share/);
  const reviewText = async line => {
    await id('window-element').selectOption(editId);
    await id('window-text').fill(line);
    await id('window-propose').click();
    await id('window-review').getByText(line, { exact: true }).waitFor();
    assert.equal(await id('window-control').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  };
  await reviewText('拒绝这次输入');
  await id('window-deny').click();
  await id('window-notice').filter({ hasText: '已拒绝' }).waitFor();
  assert.equal(observed.note, 'Note verified 你好');
  await reviewText(' 通过界面');
  assert.equal(observed.note, 'Note verified 你好');
  await id('window-accept').click();
  await id('window-notice').filter({ hasText: '已读回' }).waitFor();
  await verify(() => observed.note === 'Note verified 你好 通过界面', 'UI change not observed by Win32');
  await id('window-inspect').click();
  await id('window-control').getByText(observed.note, { exact: true }).last().waitFor();
  await reviewText('急停后不应执行');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await id('desktop-access').waitFor({ state: 'hidden' });
  assert.equal((await call(lp + 'sessions')).sessions.find(p => p.pilotSessionId === uiPilot.pilotSessionId)?.state, 'emergency_stopped');
  assert.equal(observed.note, 'Note verified 你好 通过界面');
  assert.deepEqual(errors, []);
  console.log('PASS Desktop UI: /computer, local-only attachment, decline, accept, native readback and double Esc at 600px');

  // Exercise discovery, the model's *actual* registry path and local human
  // review, without using a paid model or bypassing any approval.
  const agentId = await attach(true);
  const run = (name, args, overrides = {}) => server.toolRegistry.executeTool(sessionId,
    { id: 'fixture_' + name, name, arguments: args },
    { sessionId, workspaceDir: root, permissionMode: 'workspace', invocationSource: 'model', ...overrides });
  assert.equal((await run('live_pilot_inspect', {})).blocked, true);
  const discovered = await run('tool_search', { query: '电脑控制' });
  assert.ok(discovered.metadata.names.includes('live_pilot_inspect'));
  assert.ok(discovered.metadata.names.includes('live_pilot_stream_dsl'));
  assert.equal((await run('live_pilot_inspect', {}, { unattended: true })).blocked, true);
  const modelView = await run('live_pilot_inspect', {});
  assert.ok(modelView.ok, modelView.error);
  const modelSnap = JSON.parse(modelView.output);
  assert.equal(modelSnap.pilotSessionId, agentId);
  assert.ok(!modelView.output.includes('hidden-fixture-value'));
  const suggestion = { pilotSessionId: agentId, dslText: 'click ' + modelSnap.controls.find(c => c.kind === 'toggle').id };
  assert.equal((await run('live_pilot_stream_dsl', suggestion, { permissionMode: 'readonly' })).blocked, true);
  const modelProposal = await run('live_pilot_stream_dsl', suggestion);
  assert.equal(JSON.parse(modelProposal.output).executed, false);
  assert.equal(observed.checked, true);
  await id('desktop-access').filter({ hasText: '等待确认' }).waitFor();
  await id('desktop-access').getByText('电脑操作等待确认').click();
  await id('window-review').filter({ hasText: '模型提议' }).waitFor();
  await id('window-deny').click();
  await id('window-notice').filter({ hasText: '已拒绝' }).waitFor();
  assert.equal(observed.checked, true);
  assert.ok((await run('live_pilot_stream_dsl', suggestion)).ok);
  await id('window-accept').click();
  await id('window-notice').filter({ hasText: '已读回' }).waitFor();
  await verify(() => !observed.checked, 'Approved proposal not observed by the application');
  await id('window-emergency-stop').click();
  await id('desktop-access').waitFor({ state: 'hidden' });
  assert.equal((await run('live_pilot_inspect', {})).ok, false);
  assert.deepEqual(errors, []);
  await browser.close();
  browser = undefined;
  console.log('PASS tool_search, inspected user grant, single reviewed proposal, denial, approval, readback and mouse stop');
  const shared = await attach(true);
  await server.livePilotBridge.agentInspect(sessionId);
  await call('settings', { desktop: { broadcast: true } }, 200, 'PUT');
  await assert.rejects(server.livePilotBridge.agentInspect(sessionId));
  await call(lp + 'windows', undefined, 403);
  await call(lp + 'sessions', { ...input, ownerSelected: true }, 403);
  await call('settings', { desktop: { broadcast: false } }, 200, 'PUT');
  assert.ok(!(await call(lp + 'sessions')).sessions.some(p => p.pilotSessionId === shared && p.state === 'ready'));
  await call('genes/live_pilot', { enabled: false }, 200, 'PATCH');
  await call(lp + 'windows', undefined, 403);
  console.log('PASS Windows UIA: separate Win32 app confirmed text + checkbox. Password excluded, no input before review, replay/other sessions/stop blocked.');
} finally {
  await browser?.close();
  if (fixture.exitCode === null) {
    fixture.stdin.end();
    await Promise.race([once(fixture, 'exit'), delay(3000, undefined, { ref: false })]);
    if (fixture.exitCode === null) fixture.kill();
  }
  await server.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
