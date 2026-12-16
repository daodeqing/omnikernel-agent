#!/usr/bin/env node
// The model is a real HTTP loopback fixture, never an external account. The UI,
// browser, Skills, Responses transport, auth, accounting and SQLite are real.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-desktop-'));
const dataDir = path.join(root, 'data');
const workspaceDir = path.join(root, 'workspace');
const folder = path.join(workspaceDir, '.agents', 'skills');
const skillPath = path.join(folder, 'sample-skill', 'SKILL.md');
const other = path.join(workspaceDir, '.claude', 'skills');
fs.mkdirSync(path.dirname(skillPath), { recursive: true });
fs.mkdirSync(other, { recursive: true });
const antigravity = path.join(workspaceDir, '.gemini', 'config', 'skills');
fs.mkdirSync(antigravity, { recursive: true });
fs.mkdirSync(dataDir);
const skillText = '---\nname: sample-skill\ndescription: Format the sample note\n---\nSKILL_INSTRUCTION_FIRST';
fs.writeFileSync(skillPath, skillText);
const key = randomUUID(), question = 'TEMPORARY_' + randomUUID().replaceAll('-', '');
const model = 'gpt-6.3-astra';
const reply = 'PRIVATE_REPLY_' + randomUUID().replaceAll('-', '');
const sid = 'default-session';
const route = '/api/sessions/' + sid + '/send';
const calls = [], probes = [], errors = [], external = [];
let server, origin, browser, page, provider, fixtureHits = 0, next = 'answer';
const start = async () => {
  server = createDaemonServer({ port: 0, host: '127.0.0.1', workspaceDir, dataDir, defaultApiKey: '', defaultGatewayUrl: 'http://127.0.0.1:8317/v1' });
  const { port } = await server.start();
  origin = 'http://127.0.0.1:' + port;
};
const send = (res, payload, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
};
const fixture = http.createServer(async (req, res) => {
  if (req.url === '/page') {
    fixtureHits++;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>Local demo</title><button type="button" onclick="this.textContent=&quot;Changed locally&quot;">Show example</button>' +
      '<input id="note" aria-label="Note"><button type="button" onclick="this.textContent=document.getElementById(&quot;note&quot;).value">Preview note</button>' +
      '<input type="password" aria-label="Private field">');
    return;
  }
  const authorized = req.headers.authorization === 'Bearer ' + key;
  if (req.url === '/v1/models') {
    probes.push(authorized);
    return authorized ? send(res, { data: [{ id: model }, { id: 'text-embedding-3-small' }] })
      : send(res, { error: 'Forbidden' }, 401);
  }
  if (req.url !== '/v1/responses') return send(res, {}, 404);
  if (!authorized) return send(res, {}, 401);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  calls.push(payload);
  const mode = next;
  next = 'answer';
  if (mode === 'reject') return send(res, { message: JSON.stringify(payload.input) }, 400);
  const value = JSON.stringify(payload.input).includes(question) ? reply : 'OK from desktop';
  const output = mode === 'tool' ? [{ type: 'function_call', name: 'read_file', call_id: 'call_sample',
    arguments: JSON.stringify({ path: 'fixture.txt' }), status: 'completed' }]
    : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] }];
  const response = { status: 'completed', model: payload.model, output, usage: { input_tokens: 20, output_tokens: 7 } };
  if (!payload.stream) return send(res, response);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (mode !== 'tool') res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: value }) + '\n\n');
  res.end('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n');
});
async function request(url, body, status = 200, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(origin + url, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + server.token },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  const json = await response.json();
  assert.equal(response.status, status, method + ' ' + url + ' ' + response.status + ' ' + (json.code ?? ''));
  assert.ok(!JSON.stringify(json).includes(key), 'credential in client response');
  return json;
}
const put = (url, body, status = 200) => request(url, body, status, 'PUT');
const settings = () => request('/api/settings');
const branch = () => server.sessionTree.getAncestryChain(sid);
const idle = async () => {
  for (let n = 0; n < 300; n++) {
    if (!server.agentLoop.isRunning(sid)) return;
    await delay(50);
  }
  throw new Error('Agent still running');
};
function privateDataCheck() {
  for (const file of fs.readdirSync(dataDir, { recursive: true })) {
    const target = path.join(dataDir, file);
    if (!fs.statSync(target).isFile()) continue;
    const bytes = fs.readFileSync(target);
    for (const secret of [key, question, reply]) assert.equal(bytes.includes(Buffer.from(secret)), false, 'private data persisted in ' + file);
  }
}

async function layout(name, widths = [600, 768, 959, 960, 1200, 1440]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 600 ? 540 : width <= 959 ? 760 : 900 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const surface = { tools: 'settings-open-skills', appearance: 'settings-theme', skills: 'use-skill', browser: 'browser-stop-btn', selection: 'browser-act', computer: 'live-pilot-panel',
      ecpa: 'gateway-url', shortcuts: 'shortcut-settings', temporary: 'temporary-input' }[name];
    const target = page.getByTestId(surface).first();
    await target.waitFor({ state: 'visible' });
    await target.scrollIntoViewIfNeeded();
    const painted = await target.evaluate(element => {
      const r = element.getBoundingClientRect();
      const center = document.elementFromPoint(r.left + r.width / 2, Math.min(r.bottom - 1, Math.max(1, r.top + Math.min(r.height / 2, 55))));
      return r.width > 0 && r.height > 0 && center !== null && element.contains(center);
    });
    assert.ok(painted, name + ' surface not reachable at ' + width);
    if (name === 'skills' || name === 'browser') {
      const inspector = page.locator('[data-inspector-layout]');
      assert.equal(await inspector.count(), 1);
      assert.equal(await inspector.getAttribute('data-inspector-layout'), width < 960 ? 'drawer' : 'desktop');
    }
    const overflow = await page.evaluate(() => [
      document.documentElement, document.body,
      ...document.querySelectorAll('dialog[open],[role=dialog],[data-settings-panel],[data-gateway],fieldset,[data-testid=skills-panel],[data-testid=window-control],[data-testid=controlled-browser-panel],[data-testid=inspector-tabs],[data-testid=canvas-toolbar],[data-testid=browser-touch-stage],[data-testid=shortcut-settings]'),
    ].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => (el.dataset.testid || el.tagName) + ':' + (el.scrollWidth - el.clientWidth)));
    assert.deepEqual(overflow, [], name + ' overflow @ ' + width + ' ' + overflow.join(', '));
    const dir = process.env.OMNIKERNEL_WAVE10_SCREENSHOT_DIR;
    if (dir && (width === 600 || width === 1440)) {
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, name + '-' + width + '.png') });
    }
  }
}

async function verify() {
  const cold = await request('/api/metrics/cold-start');
  assert.ok(cold.totalTokens < 1400 && cold.lazyToolsTokens === 0);
  assert.equal((await fetch(origin + '/api/temporary-chat', { method: 'POST' })).status, 401);
  assert.equal((await fetch(origin + '/api/temporary-chat', { method: 'POST',
    headers: { Origin: 'https://example.invalid', Authorization: 'Bearer ' + server.token } })).status, 403);
  await put('/api/settings', { desktop: { highContrast: 'no' } }, 400);
  await put('/api/settings', { desktop: { shortcuts: { settings: 'Ctrl+K' } } }, 400);
  await put('/api/settings', { desktop: { shortcuts: { temporary: 'Alt+1' } } }, 400);
  await put('/api/settings', { desktop: { shortcuts: { unknown: 'Alt+5' } } }, 400);
  await put('/api/settings', { locale: 'zh-CN', piiRedaction: false, strictBudget: false,
    conversation: { instructions: 'USER_PERSONAL_INSTRUCTION', instructionsEnabled: true } });
  const missing = await request('/api/skills/directories?sessionId=' + sid);
  assert.ok(missing.choices.some(d => d.scope === 'project' && d.path === folder));
  assert.ok(missing.choices.some(d => d.scope === 'project' && d.path === other));
  assert.ok(missing.choices.some(d => d.scope === 'project' && d.path === antigravity));
  assert.ok(!(await request('/api/skills?sessionId=' + sid)).skills.some(s => s.name === 'sample-skill'));
  console.log('PASS 10.1 Auth, Origin, cold start', cold.totalTokens, 'tokens, shortcut validation, no silent skill trust');

  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? chromium.executablePath(), headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) external.push(new URL(r.url()).origin); });
  const id = name => page.getByTestId(name);
  const input = id('message-composer');
  const dialog = page.locator('[role="dialog"]').filter({ has: page.locator('[data-settings-tab]') });
  const open = async () => {
    await id('open-settings').click();
    await dialog.locator('[data-settings-panel=providers]').waitFor();
  };
  const save = async () => {
    await dialog.locator('button[type=submit]').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const command = async value => {
    await input.fill(value);
    await input.press('Escape');
    await input.press('Enter');
  };
  const load = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await input.waitFor();
  };
  await page.goto(origin + '/?token=' + encodeURIComponent(server.token), { waitUntil: 'networkidle' });
  await input.waitFor();
  await open();
  // Move on to the address within one frame, as can happen with a fast paste.
  // A late focus callback must never divert a URL into the password box.
  const focus = await id('ecpa-preset').evaluate(async button => {
    button.click();
    await Promise.resolve();
    const address = document.querySelector('[data-testid=gateway-url]');
    const first = document.activeElement?.getAttribute('data-testid');
    address.focus();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return [first, document.activeElement === address];
  });
  assert.deepEqual(focus, ['gateway-key', true], 'preset must yield focus to a subsequent edit');
  await id('ecpa-preset').click();
  assert.equal(await id('gateway-url').first().inputValue(), 'http://127.0.0.1:8317/v1');
  assert.equal(await id('gateway-protocol').first().inputValue(), 'responses');
  assert.ok(await id('session-keys').first().isChecked());
  assert.equal(await id('gateway-url').count(), 1, 'preset must reuse existing 8317 row');
  assert.equal(probes.length, 0);
  assert.equal(calls.length, 0);
  const baseUrl = provider + '/v1';
  await id('gateway-url').first().fill(baseUrl + '/responses');
  assert.equal(await id('gateway-url').first().inputValue(), baseUrl + '/responses', 'probe must target the isolated provider');
  assert.ok(!(await id('gateway-key').first().inputValue()), 'the credential field must still be empty');
  const [catalog] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/gateways/models' && r.request().method() === 'POST'),
    id('probe-drafts').click(),
  ]);
  assert.equal(catalog.status(), 200, 'the local service must return a catalog result');
  const endpoint = (await catalog.json()).endpoints[0];
  assert.equal(endpoint.baseUrl, baseUrl);
  assert.match(endpoint.lastError, /HTTP 401/, 'unauthenticated catalog error missing from response');
  await dialog.getByText(/HTTP 401/).first().waitFor();
  assert.deepEqual(probes, [false]);
  assert.equal(calls.length, 0);
  await id('gateway-key').first().fill(key);
  await id('probe-drafts').click();
  await id('gateway-chat-model').waitFor();
  assert.deepEqual(probes, [false, true]);
  assert.equal(await id('gateway-chat-model').locator('option').count(), 2);
  await id('gateway-chat-model').selectOption(model);
  await layout('ecpa');
  await save();
  const saved = (await settings()).gateways[0];
  assert.equal(saved.protocol, 'responses');
  assert.equal(saved.baseUrl, baseUrl);
  assert.equal(saved.savedKeyCount, 1);
  assert.equal(saved.sessionKeys, true);
  assert.deepEqual(saved.apiKeys, []);
  for (const patch of [{ protocol: 'openai' }, { baseUrl: provider + '/elsewhere' }, { sessionKeys: false }]) {
    await put('/api/gateways', { gateways: [{ ...saved, ...patch }] }, 400);
  }
  await open();
  await id('check-chat').click();
  await id('gateway-notice').waitFor();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, model);
  assert.equal(calls[0].store, false);
  assert.equal(calls[0].max_output_tokens, 128);
  assert.equal(calls[0].tools, undefined);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  console.log('PASS 10.2 ECPA preset, 401 then catalog, explicit model, Responses test, RAM key and route boundaries');

  fs.writeFileSync(path.join(workspaceDir, 'fixture.txt'), 'VERIFIED_TOOL_CONTENT');
  next = 'tool';
  await request(route, { content: 'Read the sample file.' });
  await idle();
  assert.ok(calls.some(call => call.stream && call.tools?.some(tool => tool.name === 'read_file')));
  assert.ok(calls.some(call => call.input.some(item => item.type === 'function_call_output' && item.call_id === 'call_sample' &&
    item.output.includes('VERIFIED_TOOL_CONTENT'))));
  assert.equal(branch().at(-1).role, 'assistant');
  console.log('PASS 10.3 Responses SSE, actual file read, tool result and final answer');

  await load();
  const count = calls.length;
  await command('/keybindings');
  const temporaryKey = dialog.locator('[data-shortcut=temporary]');
  await temporaryKey.waitFor();
  assert.equal(await temporaryKey.locator('option[value="Alt+1"]').isDisabled(), true);
  await temporaryKey.selectOption('Alt+7');
  await dialog.locator('[data-shortcut=skills]').selectOption('Alt+8');
  await dialog.locator('[data-shortcut=mode]').selectOption('');
  await layout('shortcuts');
  await save();
  await load();
  await page.keyboard.press('Control+Shift+m');
  await input.waitFor();
  assert.equal((await settings()).desktop.shortcuts.temporary, 'Alt+7');
  assert.equal((await settings()).desktop.shortcuts.mode, '');
  assert.equal(await page.locator('header [title*="Ctrl+Shift+M"]').count(), 0);
  await input.fill('ORIGINAL_DRAFT_ONLY');
  await page.keyboard.press('Alt+7');
  const temporary = id('temporary-chat');
  await temporary.waitFor();
  assert.equal(calls.length, count);
  const originalBranch = JSON.stringify(branch());
  const db = new DatabaseSync(path.join(dataDir, 'omnikernel.db'), { readOnly: true });
  const usage = () => db.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n;
  try {
    const charged = usage();
    await id('temporary-input').fill(question);
    await id('temporary-send').click();
    await id('temporary-message').nth(1).waitFor();
    await id('temporary-input').fill('What was the previous question?');
    await id('temporary-send').click();
    await id('temporary-message').nth(3).waitFor();
    assert.equal(calls.length, count + 2);
    assert.equal(usage(), charged + 2);
    const history = calls.at(-1);
    assert.deepEqual(history.input.map(m => m.role), ['user', 'assistant', 'user']);
    assert.equal(history.input[0].content, question);
    assert.equal(history.input[1].content, reply);
    assert.ok(!JSON.stringify(history).includes('USER_PERSONAL_INSTRUCTION'));
    assert.ok(!JSON.stringify(history).includes('ORIGINAL_DRAFT_ONLY'));
    assert.equal(history.tools, undefined);
    assert.equal(history.store, false);
    assert.equal(JSON.stringify(branch()), originalBranch);
    await layout('temporary');
    await id('temporary-close').click();
    await id('temporary-discard').click();
    assert.equal(await input.inputValue(), 'ORIGINAL_DRAFT_ONLY');
    const stores = await context.storageState({ indexedDB: true });
    for (const secret of [question, reply, key]) assert.ok(!JSON.stringify(stores).includes(secret), 'private data in browser storage');
    await command('/temporary');
    await temporary.waitFor();
    assert.equal(await id('temporary-message').count(), 0);
    await id('temporary-close').click();
    const req = { baseUrl, gatewayId: saved.id, modelId: model, messages: [{ role: 'user', content: question }] };
    await request('/api/temporary-chat', { ...req, messages: [{ role: 'system', content: 'not allowed' }] }, 400);
    await request('/api/temporary-chat', { ...req, baseUrl: provider + '/moved' }, 409);
    assert.equal(calls.length, count + 2);
    next = 'reject';
    await request('/api/temporary-chat', req, 502);
    assert.equal(calls.length, count + 3);
    privateDataCheck();
  } finally { db.close(); }
  console.log('PASS 10.4 Changed shortcuts survive reload. Two-turn temporary chat bills usage without saving transcript, including provider rejection');

  const tab = name => dialog.locator('[data-settings-tab=' + name + ']');
  const search = async (query, selector) => {
    await id('settings-search').fill(query);
    await id('settings-search').press('Enter');
    await page.waitForFunction(selector => document.activeElement.matches(selector), selector);
  };
  await open();
  assert.deepEqual(await dialog.getByRole('tab').allTextContents(),
    ['常规', '外观', '快捷键', '对话', '服务商', '模型', '工具', '连接器', '日志']);
  await tab('providers').press('Home');
  await tab('safety').press('ArrowDown');
  await id('settings-theme').waitFor();
  await id('settings-theme').selectOption('system');
  await dialog.locator('[data-desktop=highContrast]').check();
  await layout('appearance');
  await search('模型分工', '[data-role-model=chat]');
  await search('桌面与隐私', '[data-desktop=broadcast]');
  await search('能力与工具源', '[data-testid=settings-doc-parser-mode]');
  await search('集成与通道', '[data-testid=settings-im-bridge-toggle]');
  await search('Alt+8', '[data-shortcut=skills]');
  await search('电脑控制 快捷键', '[data-shortcut=computer]');
  await search('快捷键', '[data-shortcut=mode]');
  await save();
  await load();
  assert.equal((await settings()).themeMode, 'system');
  assert.equal((await settings()).desktop.highContrast, true);
  assert.equal((await settings()).desktop.shortcuts.skills, 'Alt+8');
  const lights = async scheme => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme);
    return input.evaluate(el => getComputedStyle(el).getPropertyValue('--bg-canvas').trim());
  };
  const dark = await lights('dark');
  const light = await lights('light');
  assert.notEqual(dark, light);
  const muted = () => input.evaluate(el => getComputedStyle(el).getPropertyValue('--fg-muted').trim());
  const contrast = await muted();
  await open();
  await tab('desktop').click();
  await id('desktop-reset').click();
  await id('settings-theme').selectOption('light');
  await save();
  await page.emulateMedia({ colorScheme: 'dark' });
  await load();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.notEqual(await muted(), contrast);
  assert.equal((await settings()).desktop.shortcuts.skills, 'Alt+8');
  await open();
  await tab('desktop').click();
  await id('settings-theme').selectOption('dark');
  await save();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(calls.length, count + 3);
  console.log('PASS 10.5 Real system theme updates, fixed theme, contrast, keyboard navigation, old search terms and scoped reset');

  await page.keyboard.press('Alt+8');
  await id('skills-panel').waitFor();
  await id('skill-directories').locator('summary').click();
  const project = id('add-known-root').filter({ hasText: /^.* · \.agents\/skills$/ });
  await project.click();
  await id('skill-filter').fill('sample-skill');
  const row = page.locator('[data-skill-row]').filter({ hasText: 'sample-skill' });
  await row.waitFor();
  assert.equal(await row.getByTestId('trust-reviewed').isDisabled(), true);
  const info = async () => (await request('/api/skills?sessionId=' + sid)).skills.find(s => s.name === 'sample-skill');
  const untrusted = await info();
  const apiRoot = '/api/skills/' + encodeURIComponent(untrusted.skillKey);
  await request(apiRoot + '/body?sessionId=' + sid, undefined, 403);
  await row.getByTestId('review-skill').click();
  await id('skill-review').waitFor();
  assert.ok((await id('skill-review').textContent()).includes('SKILL_INSTRUCTION_FIRST'));
  assert.equal((await info()).trustStatus, 'untrusted');
  fs.appendFileSync(skillPath, '\nREVISED_BY_OWNER');
  await request(apiRoot + '/trust', { expectedHash: untrusted.contentHash, sessionId: sid }, 400);
  await request(route, { content: '/skill:sample-skill premature' }, 403);
  await id('skills-panel').getByRole('button', { name: '重新扫描技能' }).click();
  await row.getByTestId('trust-reviewed').waitFor();
  await row.getByTestId('review-skill').click();
  await row.getByText(/REVISED_BY_OWNER/).waitFor();
  await row.getByTestId('trust-reviewed').click();
  await row.getByTestId('use-skill').waitFor();
  await layout('skills');
  assert.equal(await id('skill-filter').inputValue(), 'sample-skill');
  await input.fill('Check a note');
  await row.getByTestId('use-skill').click();
  assert.equal(await input.inputValue(), '/skill:' + untrusted.skillKey + ' Check a note');
  const before = calls.length;
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid=message-composer]').value === '');
  await idle();
  assert.equal(calls.length, before + 1);
  assert.ok(JSON.stringify(calls.at(-1).input).includes('REVISED_BY_OWNER'));
  await request(route, { content: 'Next separate turn' });
  await idle();
  assert.ok(!JSON.stringify(calls.at(-1).input).includes('REVISED_BY_OWNER'));
  fs.appendFileSync(skillPath, '\nCHANGED_AGAIN');
  await request(route, { content: '/skill:sample-skill repeat' }, 403);
  assert.equal((await info()).trustStatus, 'trust_stale');
  await command('/skills');
  await id('skills-panel').waitFor();
  if (!await id('skill-source').first().isVisible()) await id('skill-directories').locator('summary').click();
  await id('skill-source').first().getByRole('button').click();
  await id('skill-source').first().waitFor({ state: 'hidden' });
  assert.equal(await info(), undefined);
  assert.ok(fs.existsSync(skillPath));
  await id('skill-folder').fill(path.join(root, 'missing-directory'));
  await id('skill-add').click();
  await id('skill-directories').getByRole('alert').waitFor();
  console.log('PASS 10.6 Skills: project discovery, plain preview, stale trust blocked, one-turn insertion, refresh, removal and missing path');

  await load();
  const noCalls = calls.length;
  await request('/api/genes/controlled_browser', { enabled: false }, 200, 'PATCH');
  await load();
  await open();
  await search('电脑操控', '[data-testid=settings-open-computer]');
  await search('技能目录', '[data-testid=settings-open-skills]');
  await layout('tools');
  await id('settings-open-skills').click();
  await id('skills-panel').waitFor();
  await open();
  await search('网页', '[data-testid=settings-open-browser]');
  await id('settings-open-browser').filter({ hasText: '启用并打开' }).click();
  await id('controlled-browser-panel').waitFor();
  assert.equal((await request('/api/browser/capabilities')).enabled, true);
  await load();
  await command('/browser');
  await id('controlled-browser-panel').waitFor();
  await id('browser-diagnostics').waitFor();
  const panel = id('controlled-browser-panel');
  await panel.getByLabel('授权目标地址').fill(provider + '/page');
  await id('browser-start-btn').click();
  await id('browser-touch-stage').waitFor();
  assert.ok(fixtureHits > 0);
  const sessions = (await request('/api/browser/sessions')).sessions;
  const current = sessions.find(s => s.sessionId === sid && s.state !== 'closed');
  assert.ok(current.isolatedContext && !current.daemonTokenExposed);
  const prefix = '/api/browser/sessions/' + current.browserSessionId;
  const element = name => id('browser-element').filter({ hasText: name });
  const browserTool = (name, args, sessionId = sid) => server.toolRegistry.executeTool(sessionId,
    { id: 'demo_' + name, name, arguments: args },
    { invocationSource: 'model', permissionMode: 'workspace', sessionId, workspaceDir });
  const browserArgs = { browserSessionId: current.browserSessionId };
  const discovered = await browserTool('tool_search', { query: '浏览器' });
  assert.ok(discovered.metadata.names.includes('browser_action'));
  assert.ok(discovered.metadata.names.includes('browser_inspect'));
  await browserTool('tool_search', { query: '浏览器' }, 'other-chat');
  assert.ok((await browserTool('browser_inspect', browserArgs, 'other-chat')).blocked);
  const agentSeen = JSON.parse((await browserTool('browser_inspect', browserArgs)).output);
  const preview = agentSeen.elements.find(c => c.name === 'Preview note');
  assert.ok(preview);
  await element('Private field').click();
  await id('browser-protected').waitFor();
  assert.equal(await id('browser-act').count(), 0);
  await element('Note').filter({ hasText: 'textbox' }).click();
  await id('browser-field').fill('Real input via GUI');
  await layout('selection', [600, 959, 1440]);
  await id('browser-act').click();
  await id('browser-act').waitFor({ state: 'hidden' });
  await element('Preview note').click();
  await id('browser-act').click();
  await element('Real input via GUI').waitFor();
  const actual = (await request(prefix + '/inspect', {})).snapshot.elements;
  assert.ok(actual.some(c => c.name === 'Real input via GUI' && c.role === 'button'));
  const stale = await browserTool('browser_action', {
    ...browserArgs, action: 'click', refId: preview.refId, tabId: preview.tabId,
    frameId: preview.frameId, docVersion: preview.docVersion,
  });
  assert.equal(stale.ok, false);
  assert.equal(JSON.parse(stale.output).code, 'STALE_ELEMENT_REF');
  const control = actual.find(c => c.name === 'Show example');
  assert.ok(control);
  assert.ok(!await panel.getByLabel('让模型检查', { exact: false }).isChecked());
  await id('browser-dsl').fill('click ' + control.refId + '\ndone "ok"');
  const stream = page.waitForResponse(res => res.url().endsWith(prefix + '/stream-dsl'));
  await panel.getByRole('button', { name: '逐行执行' }).click();
  const result = await (await stream).json();
  assert.ok(result.ok, 'Browser DSL should execute the real button');
  assert.ok((await request(prefix + '/inspect', {})).snapshot.elements.some(c => c.name === 'Changed locally'));
  const latest = JSON.parse((await browserTool('browser_inspect', browserArgs)).output);
  const note = latest.elements.find(c => c.name === 'Note');
  const show = latest.elements.find(c => c.name === 'Real input via GUI');
  const perform = (item, action, text) => browserTool('browser_action', {
    ...browserArgs, action, text, refId: item.refId, tabId: item.tabId, frameId: item.frameId, docVersion: item.docVersion,
  });
  await element('Changed locally').click();
  await id('browser-act').waitFor();
  assert.ok((await perform(note, 'type', 'Verified via model tool')).ok);
  assert.ok((await perform(show, 'click')).ok);
  await id('browser-act').click();
  await panel.getByText(/网页已变化，未执行操作/).waitFor();
  await element('Verified via model tool').waitFor();
  await layout('browser');
  assert.ok((await id('browser-dsl').inputValue()).includes(control.refId));
  await page.setViewportSize({ width: 600, height: 540 });
  await id('browser-stop-btn').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await id('browser-state-badge').filter({ hasText: '已急停' }).waitFor();
  assert.ok((await request('/api/browser/sessions')).sessions.some(s => s.browserSessionId === current.browserSessionId &&
    s.state === 'emergency_stopped' && s.queuedActionCount === 0));
  await panel.getByRole('button', { name: '结束' }).click();
  await id('browser-start-btn').waitFor();
  assert.equal(calls.length, noCalls);
  await open();
  await tab('capabilities').click();
  await id('settings-open-computer').click();
  await id('live-pilot-panel').waitFor();
  await load();
  await command('/computer');
  await id('live-pilot-panel').waitFor();
  await id('enable-pilot').click();
  await id('enable-pilot').waitFor({ state: 'hidden' });
  const caps = (await request('/api/live-pilot/capabilities')).capabilities;
  if (caps.effectiveMode === 'selected_window') await id('window-list').waitFor();
  else assert.equal(await id('window-attach').count(), 0);
  await layout('computer');
  assert.equal(calls.length, noCalls);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 10.7 Chromium actions through the UI and tool registry, stale selections blocked, no inference. Computer panel reflects native availability. Layout 600–1440.');
  await browser.close();
  browser = undefined;
  await server.stop();
  privateDataCheck();
  await start();
  const restored = (await settings()).gateways.find(g => g.id === saved.id);
  assert.ok(restored.sessionKeys);
  assert.equal(restored.savedKeyCount, 0);
  assert.equal(restored.protocol, 'responses');
  await request('/api/temporary-chat', { baseUrl, gatewayId: saved.id, modelId: model, messages: [{ role: 'user', content: 'No key' }] }, 502);
  assert.equal(calls.length, noCalls);
  privateDataCheck();
  console.log('PASS 10.8 Fresh daemon, no retained session key or private transcript, no fallback to another provider');
}

try {
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  provider = 'http://127.0.0.1:' + fixture.address().port;
  await start();
  await verify();
  console.log('Wave 10 verified');
} catch (error) {
  console.error('Wave 10 failed:', String(error.stack ?? error).replaceAll(key, '[fixture]').replaceAll(server.token, '[local]'));
  if (page && !page.isClosed()) {
    const dir = process.env.OMNIKERNEL_WAVE10_SCREENSHOT_DIR;
    if (dir && fs.existsSync(dir)) await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {});
    console.error('Page errors:', errors.map(e => e.slice(0, 160)));
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.stop();
  fixture.closeAllConnections();
  fixture.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
