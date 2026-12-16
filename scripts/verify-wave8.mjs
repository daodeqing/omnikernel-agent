#!/usr/bin/env node
// Real daemon, SQLite, filesystem, authenticated HTTP/WS and Chromium. Only
// the remote provider is a fixture, so no external credentials are required.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w8-'));
const workspaceDir = path.join(root, 'workspace');
const dataDir = path.join(root, 'data');
const shots = process.env.OMNIKERNEL_WAVE8_SCREENSHOT_DIR;
const session = 'default-session';
const model = 'gpt-4o-mini';
const requests = [];
const replies = [];
let holdMain;
let holdSide;
let nextCall = 0;
let liveSequence = 0;
const tool = (name = 'read_file', args = { path: 'sample.txt', startLine: 1 }) => ({
  id: 'call_' + (++nextCall), type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const gateway = http.createServer(async (req, res) => {
  if (req.url?.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: model }] }));
  }
  if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(body);
  const last = body.messages.at(-1)?.content || '';
  const side = !body.stream;
  const calls = side ? (last === 'side-tool' ? [tool('write_file', { path: 'side.txt', content: 'blocked' })] : []) : replies.shift() ?? [];
  const content = calls.length ? '' : side ? 'SIDE-ANSWER ' + last : 'Main answer · 中英文回归';
  const usage = { prompt_tokens: 122, completion_tokens: 19, total_tokens: 141 };
  const callData = calls.length ? { tool_calls: calls.map((call, index) => ({ ...call, index })) } : {};
  const finish_reason = calls.length ? 'tool_calls' : 'stop';
  if (side) {
    if (last === 'delayed-side') await new Promise((resolve) => { holdSide = resolve; });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      model: body.model, usage, choices: [{ message: { role: 'assistant', content, ...callData }, finish_reason }],
    }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const emit = (delta, finish = null) => res.write('data: ' + JSON.stringify({
    model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage } : {}),
  }) + '\n\n');
  if (last === 'pause-main') {
    emit({ content: 'LIVE-SENTINEL-' + (++liveSequence) + ' ' });
    await new Promise((resolve) => { holdMain = resolve; });
  }
  emit({ content, ...callData });
  emit({}, finish_reason);
  res.end('data: [DONE]\n\n');
});

async function until(check, label, ms = 9000) {
  const deadline = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(35);
  } while (Date.now() < deadline);
  throw new Error('Timeout: ' + label);
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  const skillDir = path.join(workspaceDir, '.omnikernel', 'skills', 'audit-note');
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  const skillFile = path.join(skillDir, 'SKILL.md');
  const skillText = '---\nname: audit-note\ndescription: Summarize the audit\n---\nSKILL-BODY-ONCE';
  fs.writeFileSync(skillFile, skillText);
  const otherSkill = path.join(workspaceDir, '.omnikernel', 'skills', 'grill-me');
  fs.mkdirSync(otherSkill, { recursive: true });
  fs.writeFileSync(path.join(otherSkill, 'SKILL.md'), '---\nname: grill-me\ndescription: Untrusted namesake\n---\nNEVER-USE-THIS-BODY');
  fs.writeFileSync(path.join(skillDir, 'scripts', 'marker.mjs'), "import fs from 'node:fs'; fs.writeFileSync('script-ran','unexpected');");
  fs.writeFileSync(path.join(workspaceDir, 'sample.txt'), 'LOCAL-FILE-ONLY\nSecond line');
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const daemon = createDaemonServer({ host: '127.0.0.1', port: 0, workspaceDir, dataDir, dailyBudgetUsd: 20 });
  let browser, inspect;
  try {
    const { token, port } = await daemon.start();
    const base = 'http://127.0.0.1:' + port;
    const endpoint = (sid) => '/api/sessions/' + sid;
    const submit = endpoint(session) + '/send';
    const api = async (route, body, status = 200, opts = {}) => {
      const response = await fetch(base + route, {
        method: opts.method || (body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (opts.token ?? token), ...opts.headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
      const text = await response.text();
      assert.equal(response.status, status, route + ' ' + response.status + ': ' + text.slice(0, 400));
      return JSON.parse(text);
    };
    const put = (route, body) => api(route, body, 200, { method: 'PUT' });
    const send = (content, sid = session) => api(endpoint(sid) + '/send', { content });
    const idle = (sid = session) => until(() => !daemon.agentLoop.isRunning(sid), 'turn completion');
    const branch = (sid = session) => daemon.sessionTree.getAncestryChain(sid);
    const pending = (sid = session) => until(() => daemon.safetyGuard.listPending(sid)[0], 'pending approval');
    const decide = (item, decision) => api('/api/approvals/' + item.id + '/decide', { decision });
    inspect = new DatabaseSync(path.join(dataDir, 'omnikernel.db'), { readOnly: true });
    const usageCount = () => inspect.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n;
    const gatewayId = 'fixture-wave8';
    await put('/api/gateways', { gateways: [{
      id: gatewayId, name: 'Loopback', protocol: 'openai', baseUrl: 'http://127.0.0.1:' + gateway.address().port + '/v1',
      apiKeys: [crypto.randomUUID()], enabled: true, models: [model, 'fixture-unpriced'],
    }] });
    await put('/api/routing', { chat: { gatewayId, modelId: 'fixture-unpriced' }, executor: { gatewayId, modelId: model } });
    await put('/api/settings', { piiRedaction: true, strictBudget: true, locale: 'zh-CN' });
    daemon.db.updateSession(session, { model_id: model, permission_mode: 'workspace' });
    const cold = await api('/api/metrics/cold-start');
    assert.ok(cold.totalTokens < 1400 && cold.lazyToolsTokens === 0);
    const mobile = (await api('/api/mobile/pairing')).pairingToken;
    for (const content of ['/btw private', '/skill:audit-note']) {
      await api(submit, { content }, 401, { token: '' });
      await api(submit, { content }, 403, { headers: { Origin: 'https://rejected.invalid' } });
      await api(submit, { content }, 403, { token: mobile });
    }
    await api(submit, { content: '/btw' }, 400);
    await api(submit, { content: '/btw ' + 'a'.repeat(4001) }, 400);
    await api(submit, { content: '/btw hi', attachmentIds: ['missing'] }, 400);
    const unknown = await api('/api/sessions', { modelId: 'fixture-unpriced' }, 201);
    await api(endpoint(unknown.id) + '/send', { content: '/btw price' }, 402);
    assert.equal(requests.length, 0);
    console.log('PASS 1: cold start ' + cold.totalTokens + ', lazy=0; Bearer, Origin, mobile, text limits and strict pricing');

    const append = (role, content, parentId) => daemon.sessionTree.appendMessage({ sessionId: session, role, content, parentId });
    const anchor = append('user', 'Shared context · 分支检索');
    append('assistant', 'SIBLING-ONLY');
    append('assistant', 'Active branch · 分支检索', anchor.id);
    append('user', 'Current question\n\n[附件: HIDDEN-FILENAME.txt (1 KB)]');
    await send('pause-main');
    await until(() => holdMain, 'provider holding stream');
    const messagesBefore = branch();
    const seq = daemon.streamBuffer.getLatestSeq(session);
    const ledgerBefore = usageCount();
    const queueBefore = daemon.agentLoop.getQueueState(session);
    const side = await send('/btw 侧问内容 user@example.org @sample.txt');
    assert.equal(side.command, 'btw');
    assert.equal(side.sideAnswer.model, model);
    assert.ok(side.sideAnswer.estimatedUsd > 0);
    assert.equal(side.sideAnswer.promptTokens, 122);
    assert.equal(side.sideAnswer.completionTokens, 19);
    assert.ok(side.sideAnswer.text.includes('user@example.org'));
    const wire = requests.at(-1);
    assert.equal(wire.model, model);
    assert.ok(!wire.tools?.length);
    const snapshot = JSON.stringify(wire.messages);
    assert.match(snapshot, /Active branch/);
    assert.doesNotMatch(snapshot, /SIBLING-ONLY|HIDDEN-FILENAME|LOCAL-FILE-ONLY|user@example\.org/);
    assert.equal(daemon.agentLoop.isRunning(session), true);
    assert.deepEqual(daemon.agentLoop.getQueueState(session), queueBefore);
    assert.deepEqual(branch(), messagesBefore);
    assert.equal(daemon.streamBuffer.getLatestSeq(session), seq);
    assert.equal(usageCount(), ledgerBefore + 1);
    await api(submit, { content: '/skill:audit-note later' }, 409);
    await api(submit, { content: '/btw side-tool' }, 422);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'side.txt')), false);
    holdMain(); holdMain = undefined;
    await idle();
    assert.equal(daemon.db.getSession(session).status, 'completed');
    assert.doesNotMatch(JSON.stringify(branch()), /侧问内容|SIDE-ANSWER/);
    console.log('PASS 2: concurrent /btw, bounded branch, isolated PII, normal billing, no tool, event, attachment, queue or message leakage');

    const list = () => api('/api/skills?sessionId=' + session);
    const indexed = (await list()).skills;
    const namesakes = indexed.filter((s) => s.name === 'grill-me');
    assert.equal(namesakes.length, 2);
    assert.ok(namesakes.every((s) => s.hasConflict));
    const beforeAmbiguous = requests.length;
    await api(submit, { content: '/skill:grill-me ambiguous' }, 403);
    await api(submit, { content: '/skill:' + namesakes.find((s) => s.scope === 'project').skillKey }, 403);
    assert.equal(requests.length, beforeAmbiguous);
    await send('/skill:builtin:grill-me choose');
    await idle();
    assert.match(JSON.stringify(requests.at(-1).messages.at(-1)), /Built-in Skill: \/grill-me Decision Interview/);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /NEVER-USE-THIS-BODY/);
    const skill = indexed.find((s) => s.name === 'audit-note');
    assert.equal(skill.trustStatus, 'untrusted');
    const trust = () => api('/api/skills/' + encodeURIComponent(skill.skillKey) + '/trust', { sessionId: session });
    await api(submit, { content: '/skill:audit-note check' }, 403);
    await trust();
    await send('/skill:audit-note 检查');
    await idle();
    assert.match(JSON.stringify(requests.at(-1).messages.at(-1)), /SKILL-BODY-ONCE/);
    assert.match(branch().at(-2).branch_label, /audit-note/);
    assert.equal(branch().at(-2).content, '/skill:audit-note 检查');
    assert.doesNotMatch(JSON.stringify(branch()), /SKILL-BODY-ONCE/);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'script-ran')), false);
    await send('普通请求');
    await idle();
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /SKILL-BODY-ONCE|侧问内容/);
    fs.appendFileSync(skillFile, '\nchanged');
    await api(submit, { content: '/skill:audit-note' }, 403);
    fs.writeFileSync(skillFile, skillText);
    await trust();
    for (const enabled of [false, true]) {
      await api('/api/genes/skills_registry', { enabled }, 200, { method: 'PATCH' });
      if (!enabled) await api(submit, { content: '/skill:audit-note' }, 403);
    }
    assert.equal((await api('/api/metrics/cold-start')).totalTokens, cold.totalTokens);
    console.log('PASS 3: explicit trusted skill, tamper rejection, capability gate, ephemeral instructions and no scripts');

    const started = [];
    const unsubscribe = daemon.streamBuffer.subscribe((event) => {
      if (event.type === 'tool.started') started.push(event.payload.toolCallId);
    });
    const batch = (count) => Array.from({ length: count }, (_, i) => i % 2 ? tool('read_file', { startLine: 1, path: 'sample.txt' }) : tool());
    const calls = batch(4);
    replies.push([calls[0]], [calls[1], calls[2], calls[3]]);
    const repeated = await send('retry until rejected');
    const confirm = await pending();
    assert.equal(confirm.action, 'repeat_tool');
    assert.equal(confirm.run_id, repeated.runId);
    assert.equal(confirm.target, 'read_file');
    assert.equal(daemon.db.getSession(session).status, 'awaiting_approval');
    assert.deepEqual(started, calls.slice(0, 2).map((c) => c.id));
    await decide(confirm, 'approved');
    const fourth = await pending();
    assert.notEqual(fourth.id, confirm.id);
    assert.equal(fourth.action, 'repeat_tool');
    assert.ok(daemon.db.getApproval(confirm.id).consumed_at);
    assert.deepEqual(started, calls.slice(0, 3).map((c) => c.id));
    const requestCount = requests.length;
    await decide(fourth, 'rejected');
    await idle();
    assert.equal(daemon.db.getSession(session).status, 'idle');
    assert.equal(requests.length, requestCount, 'Rejecting a retry ends this turn');
    assert.equal(started.length, 3);
    assert.equal(branch().at(-1).tool_call_id, calls.at(-1).id);
    assert.equal(daemon.safetyGuard.listPending().length, 0);

    const distinct = [...batch(2), tool('read_file', { path: 'sample.txt', startLine: 2 }), ...batch(2)];
    replies.push(distinct);
    await send('different arguments reset the count');
    await idle();
    assert.equal(started.length, 8);
    assert.match(branch().at(-1).content, /Main answer/);
    assert.match(JSON.stringify(requests.at(-1)), /LOCAL-FILE-ONLY/);
    const withOutput = await send('/btw reference');
    assert.equal(withOutput.command, 'btw');
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /LOCAL-FILE-ONLY|tool_call_id|SKILL-BODY-ONCE/);
    assert.ok(requests.at(-1).messages.length <= 14);

    replies.push(batch(3));
    await send('abort repeated tools');
    const aborted = await pending();
    assert.equal(aborted.action, 'repeat_tool');
    assert.ok((await api(endpoint(session) + '/abort', {})).aborted);
    await idle();
    assert.equal(daemon.db.getApproval(aborted.id).status, 'rejected');
    assert.equal(daemon.safetyGuard.listPending().length, 0);
    assert.equal(started.length, 10);
    console.log('PASS 4: canonical arguments across steps, third call paused, single-use approval, stop, reset and abort cleanup');

    // Readonly writes need their own approval even after accepting a retry.
    const readonly = await api('/api/sessions', { modelId: model, permissionMode: 'readonly' }, 201);
    const writes = Array.from({ length: 3 }, () => tool('write_file', { path: 'protected.txt', content: 'blocked' }));
    replies.push(writes);
    await send('do not write', readonly.id);
    for (const action of ['write_file', 'write_file', 'repeat_tool', 'write_file']) {
      const entry = await pending(readonly.id);
      assert.equal(entry.action, action);
      await decide(entry, action === 'repeat_tool' ? 'approved' : 'rejected');
    }
    await idle(readonly.id);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'protected.txt')), false);
    assert.equal(daemon.safetyGuard.listPending().length, 0);
    unsubscribe();
    console.log('PASS 5: approving a retry cannot authorize a readonly write');

    await put('/api/routing', { chat: { gatewayId, modelId: model }, executor: { gatewayId, modelId: model } });
    const executablePath = [
      process.env.CHROME_PATH, process.env.CHROMIUM_PATH, chromium.executablePath(),
      '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ].find((bin) => bin && fs.existsSync(bin));
    assert.ok(executablePath, 'Chromium is required');
    browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu', '--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    const pageRequests = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('request', (req) => pageRequests.push(req.url()));
    const capture = async (name) => {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, name + '.png') });
    };
    const input = page.getByTestId('message-composer');
    const search = page.getByTestId('conversation-search');
    const results = page.getByTestId('branch-result');
    const query = search.locator('input');
    const aside = page.getByTestId('side-question');
    const layout = async (width, mode) => {
      await page.setViewportSize({ width, height: width < 960 ? 760 : 900 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const overflow = await page.evaluate(() => {
        const nodes = [document.documentElement, document.body, ...document.querySelectorAll('header,[data-testid=composer-toolbar],[data-testid=conversation-search],[data-testid=side-question]')];
        return nodes.map((el) => el.scrollWidth - el.clientWidth);
      });
      assert.ok(overflow.every((n) => n <= 0), mode + ' overflow at ' + width + ': ' + overflow);
      const box = await input.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= page.viewportSize().height, mode + ' composer outside viewport at ' + width);
      if (width === 600 || width === 1440) await capture(mode + '-' + width);
    };
    await page.goto(base + '/?token=' + encodeURIComponent(token), { waitUntil: 'networkidle' });
    await input.waitFor();
    await page.locator('[data-branch-message="' + anchor.id + '"]').waitFor();
    const paletteInput = page.locator('[role=dialog] input');
    for (const key of ['Control+k', 'Meta+k', 'Control+k']) {
      await page.keyboard.press(key);
      await paletteInput.waitFor();
      assert.ok(await paletteInput.evaluate((el) => el === document.activeElement));
      await page.keyboard.type('grill');
      assert.equal(await paletteInput.inputValue(), 'grill');
      await page.keyboard.press('Escape');
      await paletteInput.waitFor({ state: 'hidden' });
    }
    await page.keyboard.press('Control+k');
    await page.locator('[role=dialog] input').fill('搜索当前分支');
    await page.locator('[role=dialog] input').press('Enter');
    await query.waitFor();
    assert.ok((await results.count()) > 0);
    assert.match(await results.first().innerText(), /Shared context/);
    assert.doesNotMatch(await search.innerText(), /Active branch/);
    await query.fill('SIBLING-ONLY');
    assert.equal(await results.count(), 0);
    await query.fill('分支检索');
    assert.equal(await results.count(), 2);
    assert.equal(await results.locator('mark').count(), 2);
    assert.equal(await page.locator('[data-search-hit]').getAttribute('data-branch-message'), anchor.id);
    await query.press('Enter');
    assert.match(await page.locator('[data-search-hit]').innerText(), /Active branch/);
    await query.press('Shift+Enter');
    assert.equal(await page.locator('[data-search-hit]').getAttribute('data-branch-message'), anchor.id);
    for (const width of [1440, 1280, 1024, 960, 959, 768, 640, 600]) await layout(width, 'control');
    await query.press('Escape');
    await search.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-search-hit]').count(), 0);
    await page.keyboard.press('Control+Shift+M');
    await page.locator('button[title="返回编码对话"]').waitFor();
    await page.keyboard.press('Meta+f');
    await query.fill('分支检索');
    assert.equal(await results.count(), 2);
    for (const width of [600, 640, 768, 959, 960, 1024, 1280, 1440]) await layout(width, 'visual');
    await query.press('Escape');
    await page.keyboard.press('Control+Shift+M');
    await page.getByTestId('honest-mode-chip').waitFor();
    console.log('PASS 6: Ctrl+K, Cmd+F, questions, search, sibling isolation, navigation, highlight and both modes at 8 widths');

    const beforeSend = requests.length;
    await input.fill('中文输入法');
    await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, isComposing: true,
    })));
    assert.equal(await input.inputValue(), '中文输入法');
    await input.press('Shift+Enter');
    assert.equal(await input.inputValue(), '中文输入法\n');
    assert.equal(requests.length, beforeSend);
    await input.fill('/skill:grill');
    const builtIn = page.getByRole('option', { name: /builtin:grill-me/ });
    await builtIn.waitFor();
    assert.equal(await page.getByRole('option', { name: /grill-me/ }).count(), 1);
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/skill:builtin:grill-me ');
    await input.fill('/skill:aud');
    const candidate = page.getByRole('option', { name: /audit-note/ });
    await candidate.waitFor();
    await input.press('Tab');
    assert.equal(await input.inputValue(), '/skill:audit-note ');
    await input.press('Enter');
    await until(() => requests.length > beforeSend, 'default Enter sends');
    await idle();
    assert.match(JSON.stringify(requests.at(-1).messages.at(-1)), /SKILL-BODY-ONCE/);

    await page.getByTestId('open-settings').click();
    await page.locator('[data-settings-tab=safety]').click();
    await page.getByTestId('settings-modified-enter').check();
    await page.locator('[role=dialog] button[type=submit]').click();
    await page.locator('[role=dialog]').waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'networkidle' });
    await input.waitFor();
    assert.equal(await input.getAttribute('aria-keyshortcuts'), 'Control+Enter Meta+Enter');
    const previous = requests.length;
    await input.fill('only-new-line');
    await input.press('Enter');
    assert.equal(await input.inputValue(), 'only-new-line\n');
    assert.equal(requests.length, previous);
    await input.fill('pause-main');
    await input.press('Control+Enter');
    await until(() => holdMain, 'modified Enter starts real turn');
    await page.keyboard.press('Control+f');
    await query.fill('live-sentinel-2');
    await results.first().waitFor();
    assert.equal(await page.locator('[data-search-hit]').getAttribute('data-branch-message'), 'live');
    await query.press('Escape');
    console.log('PASS 7: IME, Shift+Enter, trusted completion, default Enter, saved Ctrl+Enter and live response search');

    const userDraft = () => page.evaluate((sid) => new Promise((resolve, reject) => {
      const open = indexedDB.open('omnikernel-cache-v1');
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction('drafts').objectStore('drafts').get(sid);
        request.onsuccess = () => { resolve(request.result?.content ?? ''); db.close(); };
        request.onerror = () => reject(request.error);
      };
      open.onerror = () => reject(open.error);
    }), session);
    const branchSize = branch().length;
    const skillDraft = '/skill:audit-note wait-for-idle';
    const busyCount = requests.length;
    await input.fill(skillDraft);
    await input.press('Control+Enter');
    await page.getByTestId('skill-error').filter({ hasText: '本轮结束' }).waitFor();
    assert.equal(await input.inputValue(), skillDraft);
    assert.equal(requests.length, busyCount);
    assert.equal(daemon.agentLoop.getQueueState(session).queued.length, 0);
    const startNetwork = pageRequests.length;
    await input.fill('/btw ui-temporary @sample.txt');
    await until(async () => (await userDraft()) === '', 'side input excluded from drafts');
    await input.press('Meta+Enter');
    await aside.getByText(/SIDE-ANSWER/).waitFor();
    assert.match(await aside.innerText(), /gpt-4o-mini/);
    assert.equal(await userDraft(), '');
    assert.equal(branch().length, branchSize);
    assert.equal(daemon.agentLoop.getQueueState(session).steeringCount, 0);
    assert.equal(daemon.agentLoop.isRunning(session), true);
    assert.ok(!pageRequests.slice(startNetwork).some((url) => /sample\.txt/.test(url)));
    for (const width of [600, 620, 640, 680, 740, 760, 860, 900, 960, 1024, 1280, 1440]) await layout(width, 'aside');
    await page.setViewportSize({ width: 600, height: 760 });
    await aside.locator('button').click();
    await aside.waitFor({ state: 'hidden' });
    await input.fill('/btw delayed-side');
    await input.press('Control+Enter');
    await until(() => holdSide, 'delayed side request');
    await aside.locator('button').click();
    holdSide(); holdSide = undefined;
    await aside.waitFor({ state: 'hidden' });
    await input.fill('queued-after-btw');
    await input.press('Tab');
    await until(() => daemon.agentLoop.getQueueState(session).queued.length === 1, 'Tab queue during main turn');
    holdMain(); holdMain = undefined;
    await until(() => branch().some((msg) => msg.content === 'queued-after-btw'), 'queue drained');
    await idle();
    assert.doesNotMatch(JSON.stringify(branch()), /ui-temporary|delayed-side|SIDE-ANSWER/);
    assert.equal(await aside.count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS 8: in-flight side panel, Ctrl/Cmd+Enter, no @file read, IndexedDB privacy, cancel and Tab queue');

    const sendButton = page.getByRole('button', { name: '发送', exact: true });
    await sendButton.waitFor();
    const interactive = batch(4);
    const ids = [];
    const detach = daemon.streamBuffer.subscribe((event) => {
      if (event.sessionId === session && event.type === 'tool.started') ids.push(event.payload.toolCallId);
    });
    const beforeApproval = requests.length;
    replies.push(interactive);
    await input.fill('approval-ui');
    await input.press('Control+Enter');
    const banner = page.locator('[data-testid="approval-banner"][data-approval-action="repeat_tool"]');
    await banner.filter({ hasText: '第 3 次' }).waitFor();
    assert.match(await banner.innerText(), /重复调用确认/);
    const allow = banner.getByRole('button', { name: '仅本次允许', exact: true });
    const reject = banner.getByRole('button', { name: '拒绝', exact: true });
    // Do not let Playwright's automatic scrolling hide inaccessible controls.
    for (const element of [banner, allow, reject]) {
      const box = await element.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 600 && box.y >= 0 && box.y + box.height <= 760,
        'approval must be visible at the end of a long chat: ' + JSON.stringify(box));
      assert.ok(await element.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    const checkPaused = async (count) => {
      await page.getByText('等待确认 · Tab 排队下条', { exact: true }).waitFor();
      assert.equal(await page.getByText(/正在生成响应/).count(), 0);
      assert.equal(await page.getByText('执行中', { exact: true }).count(), 0);
      for (const [index, call] of interactive.entries()) {
        const row = page.locator('[data-tool-call-id="' + call.id + '"]');
        assert.equal(await row.count(), index < count ? 1 : 0, 'Only started calls appear, each exactly once');
        if (index < count) assert.equal(await row.getByText('完成', { exact: true }).count(), 1);
      }
    };
    await checkPaused(2);
    await capture('approval-600');
    await page.reload({ waitUntil: 'networkidle' });
    await banner.filter({ hasText: '第 3 次' }).waitFor();
    await checkPaused(2);
    assert.deepEqual(ids, interactive.slice(0, 2).map((c) => c.id));
    await allow.click();
    await banner.filter({ hasText: '第 4 次' }).waitFor();
    await checkPaused(3);
    assert.deepEqual(ids, interactive.slice(0, 3).map((c) => c.id));
    await reject.click();
    await idle();
    await banner.waitFor({ state: 'hidden' });
    await sendButton.waitFor();
    detach();
    assert.deepEqual(ids, interactive.slice(0, 3).map((c) => c.id));
    assert.equal(daemon.safetyGuard.listPending().length, 0);
    assert.equal(requests.length, beforeApproval + 1);
    const skipped = page.getByTestId('retry-skipped');
    const currentTool = branch().at(-1);
    assert.equal(JSON.parse(currentTool.content).code, 'RETRY_STOPPED');
    await until(async () => await skipped.count() >= 1, 'rejected call clearly marked as not executed');
    await page.reload({ waitUntil: 'networkidle' });
    await input.waitFor();
    const outcome = skipped.last();
    await outcome.waitFor();
    assert.equal(await outcome.innerText(), '未执行');
    const lastCalls = outcome.locator('xpath=ancestor::*[@data-branch-message][1]');
    assert.equal(await lastCalls.getByText('完成', { exact: true }).count(), 3);
    assert.equal(await lastCalls.getByText('未执行', { exact: true }).count(), 1);
    await capture('approval-result-600');
    await page.keyboard.press('Control+Shift+M');
    await page.locator('button[title="返回编码对话"]').waitFor();
    await page.locator('aside:has([data-testid=message-composer]) button[aria-label=关闭]').click();
    await input.waitFor({ state: 'hidden' });
    replies.push(batch(3));
    const remoteQuestion = 'approval while the canvas sidebar is closed';
    await send(remoteQuestion);
    await banner.filter({ hasText: '第 3 次' }).waitFor();
    await input.waitFor();
    const initiatingMessage = page.locator('aside [data-branch-message]').filter({ hasText: remoteQuestion });
    await initiatingMessage.waitFor();
    await until(async () => initiatingMessage.evaluate((el) => {
      const row = el.getBoundingClientRect();
      const viewport = el.parentElement.getBoundingClientRect();
      return row.top >= viewport.top && row.bottom <= viewport.bottom;
    }), 'Show the initiating question, even if another client started the turn');
    const decisions = await Promise.all([allow.boundingBox(), reject.boundingBox()]);
    assert.ok(decisions.every((box) => box && box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 760));
    assert.equal(decisions[0].y, decisions[1].y, 'Keep both decisions together inside the narrow canvas rail');
    await capture('approval-visual-600');
    await reject.click();
    await idle();
    await banner.waitFor({ state: 'hidden' });
    assert.equal(JSON.parse(branch().at(-1).content).code, 'RETRY_STOPPED');
    await page.keyboard.press('Control+Shift+M');
    await page.getByTestId('honest-mode-chip').waitFor();
    await sendButton.waitFor();
    console.log('PASS 9: 600px approval UI, accurate paused calls, allow only third, stop fourth, hidden canvas rail reopens');

    fs.appendFileSync(skillFile, '\nchanged after completing the menu');
    const preserved = '/skill:audit-note keep-this';
    const staleCount = requests.length;
    await input.fill(preserved);
    const denied = page.waitForResponse((response) => response.url().endsWith(submit) && response.status() === 403);
    await input.press('Control+Enter');
    await denied;
    const failure = page.getByTestId('skill-error');
    await failure.waitFor();
    assert.match(await failure.innerText(), /文件已变更/);
    assert.equal(await input.inputValue(), preserved);
    assert.equal(requests.length, staleCount);
    assert.ok(!branch().some((msg) => msg.content === preserved));
    await capture('skill-denied-600');
    await failure.getByRole('button', { name: '查看技能与信任' }).click();
    const skillRow = page.getByTestId('skills-panel').locator('[data-skill-row]').filter({ hasText: 'audit-note' });
    await skillRow.getByRole('button', { name: '变更后重新信任' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('skills-panel').waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), preserved);
    await input.fill('');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('open-settings').click();
    await page.locator('[data-settings-tab=safety]').click();
    const preference = page.getByTestId('settings-modified-enter');
    assert.ok(await preference.isChecked());
    await capture('send-setting-1440');
    await preference.uncheck();
    await page.locator('[role=dialog] button[type=submit]').click();
    await page.locator('[role=dialog]').waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'networkidle' });
    await input.waitFor();
    assert.equal(await input.getAttribute('aria-keyshortcuts'), 'Enter');
    await input.fill('back-to-enter');
    await input.press('Enter');
    await until(() => requests.length > staleCount, 'reverted Enter binding');
    await idle();
    assert.equal(requests.length, staleCount + 1);
    assert.equal(requests.at(-1).messages.at(-1).content, 'back-to-enter');
    assert.deepEqual(errors, []);
    console.log('PASS 10: skill drafts survive busy or modified skills, rejected requests never reach provider, Enter restored after reload');
    console.log('ALL WAVE 8 VERIFICATION GATES PASSED (10/10)');

  } finally {
    holdMain?.();
    holdSide?.();
    await browser?.close();
    inspect?.close();
    await daemon.stop();
    gateway.closeAllConnections();
    gateway.close();
  }
}

main().catch((err) => {
  console.error('WAVE 8 VERIFICATION FAILED:', err);
  process.exitCode = 1;
}).finally(() => {
  if (!process.env.OMNIKERNEL_KEEP_TEST_OUTPUT) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
