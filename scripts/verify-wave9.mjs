#!/usr/bin/env node
// Real front end, daemon, SQLite, approval queue, MCP transport and filesystem.
// Only synthetic credentials are used. Official API traffic is intercepted before the network.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-w9-'));
const dataDir = path.join(root, 'data');
const workspaceDir = path.join(root, 'workspace');
for (const dir of [dataDir, workspaceDir]) fs.mkdirSync(dir);
const daemon = createDaemonServer({ port: 0, host: '127.0.0.1', dataDir, workspaceDir });
const originalFetch = globalThis.fetch;
const sid = 'default-session';
const key = randomUUID(), other = randomUUID();
const model = 'gpt-5.4-mini';
const gatewayId = 'w9';
const audioRequests = [];
const posted = [], probes = [], rpcCalls = [], responses = [], replies = [];
const cfg = '/api/settings';
let base, provider, browser, unpause, page;
const auth = (req) => req.headers.authorization === 'Bearer ' + key ? 1 :
  req.headers.authorization === 'Bearer ' + other ? 2 : 0;
const tool = (name, args) => ({
  id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const json = (res, result, code = 200) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
};
const fixture = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.url?.endsWith('/audio/transcriptions')) {
    const bytes = Buffer.concat(chunks);
    audioRequests.push({ path: req.url, credential: auth(req), wav: bytes.indexOf('RIFF'), language: bytes.includes('fr\r\n') });
    if (req.url.startsWith('/deny-stt/')) return json(res, { message: 'Echo ' + key }, 401);
    if (req.url.startsWith('/move-stt/')) {
      res.writeHead(307, { Location: '/elsewhere/audio/transcriptions' });
      return res.end();
    }
    return json(res, { text: 'Transcribed in desktop fixture' });
  }
  const data = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  if (req.url === '/mcp') {
    const send = (result) => json(res, { jsonrpc: '2.0', id: data.id ?? 1, result });
    if (data.method === 'initialize') return send({
      protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'local-search', version: '1' },
    });
    if (data.method === 'tools/list') return send({ tools: [{
      name: 'find_notes', description: 'Search test notes', inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    }] });
    if (data.method === 'tools/call') {
      rpcCalls.push(data.params);
      return send({ content: [{ type: 'text', text: JSON.stringify({ results: [
        { url: 'https://example.org/note', title: 'Unique MCP result', snippet: data.params.arguments.query },
      ] }) }] });
    }
    return send({});
  }
  if (req.url?.endsWith('/models')) {
    probes.push({ path: req.url, credential: auth(req) });
    if (req.url === '/echo/models') return json(res, { data: [{ id: model }, { id: 'echo: ' + other }] });
    if (req.url === '/denied/models') return json(res, { error: 'Echo ' + other }, 401);
    return json(res, { data: [{ id: model }, { id: 'custom-mini-local' }] });
  }
  if (!req.url?.endsWith('/chat/completions')) return json(res, {}, 404);
  posted.push({ ...data, path: req.url, credential: auth(req) });
  const next = replies.shift() ?? {};
  if (next.httpError) return json(res, { error: 'Echo ' + key }, next.httpError);
  if (next.invalid) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{'); }
  const usage = { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } };
  const answer = { role: 'assistant', content: next.tool ? null : next.empty ? '' : next.text ?? ('Desktop fixture answer ' + posted.length),
    ...(next.tool ? { tool_calls: [next.tool] } : {}) };
  if (next.pause) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
      model: data.model, choices: [{ delta, finish_reason }], usage,
    }) + '\n\n');
    if (next.thinking) send({ reasoning_content: next.thinking }, null);
    send({ content: next.fragment ?? 'Waiting on fixture ' }, null);
    await new Promise((resolve) => { unpause = resolve; });
    unpause = undefined;
    send({ content: 'finished' }, 'stop');
    return res.end('data: [DONE]\n\n');
  }
  return json(res, { model: data.model, choices: [{ message: answer, finish_reason: next.finish ?? (next.tool ? 'tool_calls' : 'stop') }],
    ...(next.noUsage ? {} : { usage }) });
});

async function until(fn, description, timeout = 12000) {
  const stop = Date.now() + timeout;
  do {
    const result = await fn();
    if (result) return result;
    await delay(30);
  } while (Date.now() < stop);
  throw new Error('Timed out waiting for ' + description);
}

async function api(route, body, method = body === undefined ? 'GET' : 'POST', expected = 200, token = daemon.token) {
  const res = await originalFetch(base + route, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, method,
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(14000),
  });
  const text = await res.text();
  assert.ok(!text.includes(key) && !text.includes(other), 'secret appeared in ' + route);
  assert.equal(res.status, expected, route + ': ' + text.slice(0, 200));
  return JSON.parse(text);
}
const put = (url, body, status = 200) => api(url, body, 'PUT', status);
const save = (conversation) => put(cfg, { conversation });
const select = (id, modelId = model) => put('/api/routing', { chat: { gatewayId: id, modelId } });
const send = (content, session = sid, extra = {}) => api('/api/sessions/' + session + '/send', { content, ...extra });
const idle = (session = sid) => until(() => !daemon.agentLoop.isRunning(session), 'idle');
const newChat = async () => (await api('/api/sessions', { permissionMode: 'auto' }, 'POST', 201)).id;
const pending = (session) => until(() => daemon.safetyGuard.listPending(session)[0], 'single-use approval');
const decide = (record, decision) => api('/api/approvals/' + record.id + '/decide', { decision });
const last = () => posted.at(-1);
const route = (url, secret = key) => ({ id: gatewayId, name: 'Test provider', baseUrl: url, protocol: 'openai',
  apiKeys: [secret], enabled: true, models: [model] });
const request = (modelId = model, extra = {}) => daemon.roleRequestService.executeRoleRequest({
  role: 'chat', gatewayId, modelId, stream: false, messages: [{ role: 'user', content: 'test' }], ...extra,
});

async function contracts() {
  const boot = await api('/api/bootstrap');
  assert.ok(boot.coldStart.totalTokens > 0 && boot.coldStart.totalTokens < 1400);
  assert.equal(boot.settings.telemetry, false);
  const defaultPrefs = boot.settings.conversation;
  assert.equal(boot.settings.desktop.blockKeyPaste, true);
  for (const bad of [null, [], { blockKeyPaste: 1 }, { wideChat: 'wide' }, { collapseCode: [] },
    { followReplies: 1 }, { broadcast: 'false' }, { chatFontSize: 500 }, { showThinking: 1 },
    { notifyApproval: 'always' }, { notifyCompletion: [] }, { systemNotices: 1 }, { extra: true }]) {
    await put(cfg, { desktop: bad, locale: 'en' }, 400);
  }
  assert.deepEqual((await put(cfg, { desktop: { broadcast: true } })).desktop, { ...boot.settings.desktop, broadcast: true });
  const merged = await put(cfg, { desktop: { notifyApproval: true } });
  assert.deepEqual(merged.desktop, { ...boot.settings.desktop, broadcast: true, notifyApproval: true });
  await put(cfg, { desktop: boot.settings.desktop });
  assert.equal((await api(cfg)).locale, 'zh-CN');
  console.log('PASS 9.16  desktop preference validation, partial updates and privacy defaults');
  await api(cfg, undefined, 'GET', 401, 'invalid');
  const rejected = await originalFetch(base + cfg, { headers: { Authorization: 'Bearer ' + daemon.token, Origin: 'https://example.org' } });
  assert.equal(rejected.status, 403);
  for (const broken of [{ maxOutputTokens: 0 }, { maxOutputTokens: 64.5 }, { compactAtTokens: 99 },
    { style: 'auto-upgrade' }, { instructionsEnabled: 'yes' }, { memoryTools: 0 }, { instructions: 'a'.repeat(1501) }, { reasoningEffort: 'infinite' }]) {
    await put(cfg, { conversation: broken, locale: 'en' }, 400);
  }
  assert.deepEqual((await api(cfg)).conversation, defaultPrefs);
  assert.equal((await api(cfg)).locale, 'zh-CN');
  await put(cfg, { dailyBudgetUsd: 0.0000001 }, 400);
  const current = route(provider + '/original');
  const view = (await put('/api/gateways', { gateways: [current] })).gateways[0];
  await select(gatewayId);
  assert.equal(view.savedKeyCount, 1);
  assert.deepEqual(view.apiKeys, []);
  const draft = route(provider + '/next', other);
  const probe = await api('/api/gateways/models', { gateways: [draft] });
  assert.deepEqual(probe.models, [model, 'custom-mini-local']);
  assert.deepEqual(probes.pop(), { path: '/next/models', credential: 2 });
  assert.deepEqual((await api(cfg)).gateways, [view]);
  const moved = { ...view, baseUrl: provider + '/moved' };
  await api('/api/gateways/models', { gateways: [moved] }, 'POST', 400);
  await put(cfg, { gateways: [moved], dailyBudgetUsd: 777 }, 400);
  assert.notEqual((await api(cfg)).dailyBudgetUsd, 777);
  assert.equal(probes.length, 0);
  await api('/api/gateways/models', { gateways: [view] });
  assert.equal(probes.pop().credential, 1);
  const fail = await api('/api/gateways/models', { gateways: [route(provider + '/denied', other)] });
  assert.match(fail.endpoints[0].lastError, /401/);
  const echo = await api('/api/gateways/models', { gateways: [route(provider + '/echo', other)] });
  assert.deepEqual(echo.models, [model]);
  assert.deepEqual(echo.endpoints[0].models, [model]);
  assert.equal(probes.pop().path, '/echo/models');
  console.log('PASS 9.1  validation, Origin, Bearer, cold start, saved-key binding, isolated draft probes, HTTP errors');

  await put(cfg, { strictBudget: true, dailyBudgetUsd: 0.000001 });
  await assert.rejects(request(), { code: 'DAILY_BUDGET_EXCEEDED' });
  await put(cfg, { dailyBudgetUsd: 10 });
  await assert.rejects(request('custom-mini-local', { strictBudget: false }), { code: 'PRICING_UNKNOWN' });
  assert.equal(posted.length, 0);
  await put('/api/pricing', { customPricing: { 'custom-mini-local': { inputUsdPerMillion: 4, outputUsdPerMillion: 10 } } });
  const existingRates = (await api('/api/pricing')).customPricing;
  assert.deepEqual((await api(cfg)).customPricing, existingRates);
  for (const bad of [null, [], { broken: { input: '', output: 1 } }, { invalid: { input: -1, output: 0 } },
    { empty: { input: 0, output: 0.0000001 } }, { invalid: { input: 1, output: 1, cachedInput: -5 } }]) {
    await put('/api/pricing', { customPricing: bad }, 400);
    await put(cfg, { customPricing: bad, dailyBudgetUsd: 0 }, 400);
  }
  assert.equal((await api(cfg)).dailyBudgetUsd, 10);
  assert.deepEqual((await api(cfg)).customPricing, existingRates);
  await save({ maxOutputTokens: 320, reasoningEffort: 'medium' });
  const priced = await request('custom-mini-local', { maxTokens: 2000 });
  assert.equal(priced.actualMicroUsd, 680);
  assert.equal(last().max_tokens, 320);
  assert.equal(last().reasoning_effort, undefined);
  const result = await request(model, { temperature: 0.3, maxTokens: 123 });
  assert.equal(last().max_completion_tokens, 123);
  assert.equal(last().reasoning_effort, 'medium');
  assert.equal(last().temperature, undefined);
  assert.equal(result.actualMicroUsd, 174);
  assert.equal(result.actualMicroUsd < result.reservedMicroUsd, true);
  replies.push({ noUsage: true });
  const uncertain = await request();
  assert.equal(daemon.db.getTodayMicroUsdSummary().needsReconcileMicroUsd, uncertain.reservedMicroUsd);
  console.log('PASS 9.2  no requests over budget, no name guessing, real rates and caps, missing usage held');

  await put('/api/gateways', { gateways: [route('https://api.openai.com/v1/responses')] });
  const responsesId = 'gpt-6-luna';
  await select(gatewayId, responsesId);
  const conversation = await newChat();
  fs.writeFileSync(path.join(workspaceDir, 'note.txt'), 'OFFLINE-CONTENTS');
  const seenText = [];
  const unsubscribe = daemon.streamBuffer.subscribe((event) => {
    if (event.sessionId === conversation && event.type === 'text.delta') seenText.push(event.payload.delta);
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    responses.push(body);
    const turn = responses.length;
    const usage = { input_tokens: 101, output_tokens: 3, input_tokens_details: { cached_tokens: 1 } };
    const call = { type: 'function_call', name: 'read_file', arguments: '{"path":"note.txt"}', call_id: 'call_01', status: 'completed' };
    const output = turn === 1 ? [{ type: 'reasoning', encrypted_content: 'TEST-ENCRYPTED-ITEM', summary: [] }, call]
      : [{ type: 'message', content: [{ type: 'output_text', text: 'Response done' }] }];
    const response = { status: 'completed', output, usage, model: responsesId };
    if (!body.stream) return Response.json(response);
    const chunks = turn === 1 ? [] : [{ type: 'response.output_text.delta', delta: 'Response done' }];
    chunks.push({ type: 'response.completed', response });
    return new Response(chunks.map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    await send('read fixture', conversation);
    await idle(conversation);
    assert.equal(responses.length, 2);
    assert.equal(responses[0].store, false);
    assert.equal(responses[0].reasoning.effort, 'medium');
    assert.equal(responses[0].max_output_tokens, 320);
    assert.ok(responses[0].tools.some((t) => t.name === 'read_file' && t.type === 'function'));
    assert.deepEqual(responses[1].input.slice(-3).map((v) => v.type), ['reasoning', 'function_call', 'function_call_output']);
    assert.match(responses[1].input.at(-1).output, /OFFLINE-CONTENTS/);
    assert.equal(seenText.join(''), 'Response done');
    assert.doesNotMatch(JSON.stringify(daemon.sessionTree.getAncestryChain(conversation)), /TEST-ENCRYPTED-ITEM/);
    const single = await request(responsesId);
    assert.equal(single.response.content, 'Response done');
    assert.equal(single.response.cachedTokens, 1);
    assert.doesNotMatch(JSON.stringify(responses.at(-1)), /TEST-ENCRYPTED-ITEM/);
  } finally {
    globalThis.fetch = originalFetch;
    unsubscribe();
  }
  console.log('PASS 9.3  Responses SSE + JSON, no storage, streamed deltas, scoped reasoning replay & real read_file');
  await put('/api/gateways', { gateways: [current] });
  await select(gatewayId);
  return defaultPrefs;
}

async function actions(defaultPrefs) {
  const chat = await newChat();
  await save({ ...defaultPrefs, instructions: 'PREFERENCE-SAMPLE', style: 'concise', compactAtTokens: 2048,
    reviewAgentChanges: true, reasoningEffort: 'low' });
  await send('begin', chat);
  await idle(chat);
  assert.match(last().messages[1].content, /Lead with the answer.*|PREFERENCE-SAMPLE/);
  assert.match(last().messages[1].content, /PREFERENCE-SAMPLE/);
  assert.equal(last().messages[1].role, 'user');
  assert.equal(last().messages.at(-1).content, 'begin');
  assert.doesNotMatch(JSON.stringify(daemon.sessionTree.getAncestryChain(chat)), /PREFERENCE-SAMPLE/);
  await send('/btw scoped', chat);
  assert.doesNotMatch(JSON.stringify(last()), /PREFERENCE-SAMPLE/);
  assert.equal(last().max_completion_tokens, 1024);
  const filename = 'review.txt';
  const file = path.join(workspaceDir, filename);
  fs.writeFileSync(file, 'before');
  const write = tool('write_file', { path: filename, content: 'approved change' });
  for (const [decision, action] of [
    ['rejected', write], ['approved', write], ['cancel', tool('run_shell', { command: 'echo safe' })],
  ]) {
    const prior = fs.readFileSync(file, 'utf8');
    replies.push({ tool: action });
    await send('check ' + decision, chat);
    const entry = await pending(chat);
    assert.match(entry.risk_reason, /Manual review/);
    assert.equal(fs.readFileSync(file, 'utf8'), prior);
    if (decision === 'cancel') await api('/api/sessions/' + chat + '/abort', {});
    else await decide(entry, decision);
    await idle(chat);
    assert.equal(daemon.safetyGuard.listPending(chat).length, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), decision === 'approved' ? 'approved change' : prior);
    if (decision === 'approved') assert.ok(daemon.db.getApproval(entry.id).consumed_at);
  }
  for (const [name, args] of [['edit_file', { path: filename }], ['run_program', { program: 'node' }]]) {
    const evaluation = daemon.safetyGuard.evaluate(name, args, 'auto', workspaceDir);
    assert.equal(evaluation.allowed, false);
    assert.equal(evaluation.requiresApproval, true);
  }
  assert.equal(daemon.safetyGuard.evaluate('write_file', { path: filename }, 'auto', workspaceDir, { unattended: true }).allowed, false);
  await save({ reviewAgentChanges: false });
  replies.push({ tool: tool('write_file', { path: filename, content: 'automatic' }) });
  await send('normal policy', chat);
  await idle(chat);
  assert.equal(fs.readFileSync(file, 'utf8'), 'automatic');
  assert.equal(daemon.safetyGuard.evaluate('write_file', { path: filename }, 'readonly', workspaceDir).allowed, false);
  replies.push({ tool: tool('write_file', { path: filename, content: 'never' }), finish: 'length' });
  await send('partial function', chat);
  await idle(chat);
  assert.equal(fs.readFileSync(file, 'utf8'), 'automatic');
  assert.match(daemon.sessionTree.getAncestryChain(chat).at(-1).content, /输出上限|Output limit/);
  console.log('PASS 9.4  scoped style, no persisted instructions, side question isolation, refuse/approve/cancel, truncation safety');

  const compact = await newChat();
  for (let i = 0; i < 14; i++) daemon.sessionTree.appendMessage({
    sessionId: compact, role: i % 2 ? 'assistant' : 'user', content: 'note' + i + ' ' + 'abcd'.repeat(280),
  });
  await send('keep latest', compact);
  await idle(compact);
  assert.match(JSON.stringify(last().messages), /Compacted Context Summary/);
  assert.equal(last().messages.at(-1).content, 'keep latest');
  await save({ compactAtTokens: 76800, instructions: '', style: 'default' });
  await send('full history', compact);
  await idle(compact);
  assert.doesNotMatch(JSON.stringify(last()), /PREFERENCE-SAMPLE|Compacted Context Summary/);
  assert.equal(last().messages.length, 18);
  const original = daemon.sessionTree.getAncestryChain(compact);
  const boundary = await send('/compact', compact);
  assert.equal(boundary.compacted, true);
  assert.ok(boundary.afterTokens < boundary.beforeTokens);
  await send('after manual fold', compact);
  await idle(compact);
  assert.equal(last().messages.at(-1).content, 'after manual fold');
  assert.ok(last().messages.length < 18);
  assert.match(JSON.stringify(last().messages), /Compacted Context Summary/);
  assert.doesNotMatch(JSON.stringify(last().messages), /已完成上下文压缩|Context compacted/);
  assert.deepEqual(daemon.sessionTree.getAncestryChain(compact).slice(0, original.length), original);
  daemon.db.updateSession(compact, { active_leaf_id: original.at(-1).id });
  await send('alternate branch', compact);
  await idle(compact);
  assert.doesNotMatch(JSON.stringify(last()), /Compacted Context Summary|after manual fold/);
  assert.equal(last().messages.length, 20);
  const empty = await newChat();
  assert.equal((await send('/compact', empty)).compacted, false);
  await send('short history', empty);
  await idle(empty);
  assert.equal(last().messages.length, 2);
  console.log('PASS 9.5  automatic and manual compaction on wire, no-op, original history and sibling branches preserved');

  const mem = await newChat();
  const space = daemon.db.getSession(mem).space_id;
  await api('/api/spaces/' + space, { memoryBankMd: 'PRIVATE-MEMORY-NOTE' }, 'PATCH');
  const names = ['read_space_memory', 'memory_search', 'memory_propose'];
  for (const name of names) assert.equal(daemon.toolRegistry.activateToolForSession(mem, name), true);
  replies.push({ tool: tool('read_space_memory', {}) });
  await send('memory allowed', mem);
  await idle(mem);
  assert.match(JSON.stringify(last().messages), /PRIVATE-MEMORY-NOTE/);
  const hidden = async (opts) => {
    const before = posted.length;
    replies.push({ tool: tool('tool_search', { query: 'memory' }) }, { tool: tool('read_space_memory', {}) });
    await send('no memory this time', mem, opts);
    await idle(mem);
    const seq = posted.slice(before);
    assert.equal(seq.length, 3);
    for (const req of seq) {
      assert.ok(!req.tools.some((t) => names.includes(t.function.name)));
      assert.doesNotMatch(JSON.stringify(req.messages), /PRIVATE-MEMORY-NOTE/);
    }
    assert.ok(!JSON.parse(seq[1].messages.at(-1).content).activated.some((t) => names.includes(t.name)));
    assert.match(seq[2].messages.at(-1).content, /Memory tools disabled/);
    assert.match(daemon.sessionTree.getAncestryChain(mem).filter((m) => m.role === 'tool').at(-1).content,
      /Memory tools disabled/, 'actual memory call refused before masking the history');
  };
  await hidden({ memoryDisabled: true });
  await send('memory back', mem);
  await idle(mem);
  assert.ok(last().tools.some((t) => t.function.name === 'read_space_memory'));
  await save({ memoryTools: false });
  await hidden({ memoryDisabled: false });
  await save({ memoryTools: true });
  replies.push({ pause: true });
  await send('hold queue', mem);
  await until(() => unpause, 'first task paused');
  const queued = await send('with attachment', mem, { mode: 'inject', memoryDisabled: true,
    attachments: [{ name: 'sample.txt', mimeType: 'text/plain', size: 12, textContent: 'QUEUED-FILE-BODY' }] });
  assert.equal(queued.mode, 'queue');
  assert.doesNotMatch(JSON.stringify(await api('/api/sessions/' + mem + '/queue')), /QUEUED-FILE-BODY/);
  unpause();
  await until(() => JSON.stringify(last()).includes('QUEUED-FILE-BODY'), 'queued attachment reaches next request');
  await idle(mem);
  assert.doesNotMatch(JSON.stringify(last()), /PRIVATE-MEMORY-NOTE/);
  await save(defaultPrefs);
  console.log('PASS 9.6  memory discovery, execution, history filtering, turn reset, queued attachments and private queue metadata');
}

async function routingAndSpeech() {
  const main = route(provider + '/original');
  const second = { ...route(provider + '/alternative', other), id: 'second' };
  const options = async (list) => put('/api/gateways', { gateways: list });
  const prev = posted.length;
  await options([main, { ...second, enabled: false }]);
  await assert.rejects(request(model, { gatewayId: 'second' }), { code: 'MODEL_UNCONFIGURED' });
  await assert.rejects(request('second/' + model), { code: 'MODEL_UNCONFIGURED' });
  await assert.rejects(request('whisper-1'), { code: 'MODEL_UNCONFIGURED' });
  await options([main, second]);
  await select('');
  assert.equal((await api('/api/routing')).chat.gatewayId, undefined);
  await assert.rejects(request(model, { gatewayId: undefined }), { code: 'MODEL_UNCONFIGURED' });
  assert.equal(posted.length, prev);
  await select(gatewayId);
  const chatCheck = '/api/gateways/check-chat';
  const target = { gatewayId, baseUrl: main.baseUrl, modelId: model };
  await options([{ ...main, apiKeys: [key, other] }, second]);
  await api(chatCheck, { ...target, baseUrl: second.baseUrl }, 'POST', 409);
  await api(chatCheck, { ...target, modelId: 'different' }, 'POST', 409);
  await api(chatCheck, target, 'POST', 401, 'wrong');
  await put(cfg, { dailyBudgetUsd: 0.000001, strictBudget: true });
  await api(chatCheck, target, 'POST', 402);
  assert.equal(posted.length, prev);
  await put(cfg, { dailyBudgetUsd: 10 });
  for (const httpError of [401, 403, 404, 429, 503]) {
    const count = posted.length;
    replies.push({ httpError });
    assert.match(JSON.stringify(await api(chatCheck, target, 'POST', 422)), new RegExp('HTTP ' + httpError));
    assert.equal(posted.length, count + 1);
    assert.equal(last().credential, 1);
    assert.equal(last().path, '/original/chat/completions');
  }
  for (const item of [{ empty: true }, { finish: 'length' }, { invalid: true }, { tool: tool('read_file', { path: 'anything' }) }]) {
    const count = posted.length;
    replies.push(item);
    await api(chatCheck, target, 'POST', 422);
    assert.equal(posted.length, count + 1);
  }
  const result = await api(chatCheck, { ...target, messages: ['ignored'], maxTokens: 99999 });
  assert.ok(result.ok && result.estimatedUsd > 0 && result.latencyMs > 0);
  assert.equal(result.promptTokens, 120);
  assert.equal(result.completionTokens, 20);
  assert.doesNotMatch(JSON.stringify(result), /Desktop fixture/);
  assert.deepEqual(last().messages, [{ role: 'user', content: 'Reply with only OK.' }]);
  assert.equal(last().max_completion_tokens, 128);
  assert.equal(last().tools, undefined);
  await options([main, second]);
  console.log('PASS 9.14  saved route, single attempt, privacy, budget preflight, usage and unusable chat responses');
  await request('second/' + model);
  assert.equal(last().path, '/alternative/chat/completions');
  assert.equal(last().model, model);
  await put('/api/routing', { reviewer: { gatewayId: 'second', modelId: model } });
  await put('/api/routing', { reviewer: { gatewayId: '', modelId: model } });
  await request(model, { role: 'reviewer', gatewayId: undefined });
  assert.equal(last().path, '/original/chat/completions');
  await put('/api/routing', { reviewer: { gatewayId: '', modelId: '' } });
  await options([{ ...main, baseUrl: 'https://api.openai.com', models: ['whisper-1', model] }]);
  await select(gatewayId, '');
  assert.throws(() => daemon.roleRequestService.resolveLockedTarget({ role: 'chat' }), { code: 'MODEL_UNCONFIGURED' });
  const observed = [];
  globalThis.fetch = async (url, init) => {
    observed.push(String(url));
    assert.ok(!JSON.stringify(init).includes(key));
    return Response.json({ data: [{ id: model }] });
  };
  try {
    await options([{ ...main, id: 'default-8317', baseUrl: 'https://api.openai.com' }]);
    const discovered = await api('/api/gateways/discover', { autoAssign: false });
    const ids = discovered.endpoints.map((e) => e.id);
    assert.equal(ids.length, new Set(ids).size);
    assert.deepEqual(ids.sort(), ['default-8317', 'ollama-11434']);
    assert.ok(observed.length && observed.every((u) => u.startsWith('http://127.0.0.1:11434/')));
  } finally {
    globalThis.fetch = originalFetch;
  }
  await select(gatewayId);
  await options([main, { ...second, enabled: false }]);
  await api('/api/genes/voice_input', { enabled: true }, 'PATCH');
  const sample = { audioBase64: Buffer.from('fixture data').toString('base64'), mimeType: 'audio/wav' };
  const stt = '/api/voice/transcribe';
  for (const sttGatewayId of ['second', 'missing', '']) {
    await put('/api/voice/config', { provider: 'openai_stt', sttGatewayId });
    assert.equal((await api('/api/voice/status')).adapters.openaiStt.configured, false);
    assert.equal((await api(stt, sample, 'POST', 422)).code, 'STT_GATEWAY_UNCONFIGURED');
  }
  assert.equal(audioRequests.length, 0);
  await put('/api/voice/config', { sttGatewayId: gatewayId });
  for (const sub of ['/deny-stt', '/move-stt']) {
    await options([route(provider + sub), second]);
    assert.equal((await api(stt, sample, 'POST', 502)).code, 'STT_UPSTREAM_ERROR');
  }
  assert.deepEqual(audioRequests.map((r) => r.path), ['/deny-stt/audio/transcriptions', '/move-stt/audio/transcriptions']);
  const captureVersion = (await api('/api/voice/status')).configVersion;
  await options([main]);
  assert.equal((await api(stt, { ...sample, configVersion: captureVersion }, 'POST', 409)).code, 'VOICE_CONFIG_CHANGED');
  assert.equal(audioRequests.length, 2);
  await put('/api/voice/config', { provider: 'web_speech', sttGatewayId: '' });
  await api('/api/genes/voice_input', { enabled: false }, 'PATCH');
  console.log('PASS 9.10  pinned and inherited gateway, duplicate IDs, no implicit remote model, isolated speech and redirects');
}

async function boundedTasks(defaultPrefs) {
  for (const bad of [{ sideQuestionContext: 1 }, { swarmConcurrency: 0 }, { swarmConcurrency: 3 },
    { swarmTurns: '2' }, { swarmTurns: 1.5 }, { swarmTurns: 7 }]) {
    await put(cfg, { conversation: bad }, 400);
  }
  const chat = await newChat();
  await send('BRANCH-ONLY-MARKER', chat);
  await idle(chat);
  const before = daemon.sessionTree.getAncestryChain(chat).length;
  const first = await send('/btw check branch', chat);
  assert.ok(first.sideAnswer.includedMessages > 0);
  assert.match(JSON.stringify(last()), /BRANCH-ONLY-MARKER/);
  await save({ sideQuestionContext: false, swarmConcurrency: 1, swarmTurns: 1, maxOutputTokens: 128 });
  replies.push({ finish: 'length' });
  const alone = await send('/btw private aside', chat);
  assert.equal(alone.sideAnswer.includedMessages, 0);
  assert.equal(alone.sideAnswer.truncated, true);
  assert.equal(last().messages.length, 2);
  assert.equal(last().messages.at(-1).content, 'private aside');
  assert.doesNotMatch(JSON.stringify(last()), /BRANCH-ONLY-MARKER/);
  assert.equal(daemon.sessionTree.getAncestryChain(chat).length, before);
  console.log('PASS 9.19  /btw branch context switch enforced before model call, truncation marked, no history write');
  await api('/api/genes/swarm_readonly', { enabled: true }, 'PATCH');
  const batch = {
    sessionId: chat, goal: 'Read-only limited tasks', maxConcurrency: 2, maxTurnsPerAgent: 6, budgetMicroUsd: 100000,
    tasks: ['first', 'second'].map(name => ({ title: name, prompt: name, modelRole: 'chat', gatewayId, modelId: model, maxTurns: 6 })),
  };
  const startCount = posted.length;
  replies.push({ pause: true }, { tool: tool('read_file', { path: 'not-created.txt' }) });
  const run = api('/api/swarm', batch, 'POST', 201);
  await until(() => unpause, 'first worker paused');
  await delay(100);
  const state = await api('/api/swarm');
  assert.equal(state.activeWorkers, 1);
  assert.equal(posted.length, startCount + 1);
  unpause();
  const result = await run;
  assert.equal(result.swarm.max_concurrency, 1);
  assert.equal(result.swarm.max_turns_per_agent, 1);
  assert.equal(result.tasks.length, 2);
  assert.ok(result.tasks.every(task => task.max_turns === 1 && task.turns_used === 1));
  assert.equal(posted.length, startCount + 2);
  assert.ok(posted.slice(startCount).every(req => req.max_completion_tokens === 128));
  assert.ok(result.swarm.spent_micro_usd > 0 && !result.swarm.held_micro_usd);
  const denied = await api('/api/swarm', { ...batch, budgetMicroUsd: 1 }, 'POST', 201);
  assert.equal(denied.swarm.status, 'budget_exhausted');
  assert.equal(posted.length, startCount + 2);
  replies.push({ noUsage: true });
  const unreported = await api('/api/swarm', { ...batch, tasks: batch.tasks.slice(0, 1) }, 'POST', 201);
  assert.ok(unreported.swarm.held_micro_usd > 0);
  await save(defaultPrefs);
  console.log('PASS 9.20  two real subtasks, one worker, per-agent cap, no extra calls, insufficient budget and missing usage');
}

async function desktop(defaultPrefs) {
  const executablePath = process.env.CHROME_PATH ?? chromium.executablePath();
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [], external = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => {
    if (/^https?:/.test(req.url()) && !req.url().startsWith(base + '/')) external.push(new URL(req.url()).origin);
  });
  const input = page.getByTestId('message-composer');
  const dialog = page.locator('[role=dialog]').filter({ has: page.locator('[data-settings-tab]') });
  const open = async () => {
    await page.getByTestId('open-settings').click();
    await dialog.locator('[data-settings-panel=providers]').waitFor();
  };
  const tab = async (id) => {
    await dialog.locator('[data-settings-tab=' + id + ']').click();
    await dialog.locator('[data-settings-panel=' + id + ']').waitFor();
  };
  const submit = async () => {
    await dialog.locator('button[type=submit]').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const cancel = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  };
  const refresh = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await input.waitFor();
  };
  const pref = (key) => dialog.locator('[data-pref=' + key + ']');
  const screenshot = async (name) => {
    if (!process.env.OMNIKERNEL_WAVE9_SCREENSHOT_DIR) return;
    const dir = process.env.OMNIKERNEL_WAVE9_SCREENSHOT_DIR;
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, name + '.png') });
  };
  const layout = async (width) => {
    await page.setViewportSize({ width, height: width <= 959 ? 760 : 900 });
    await page.evaluate(() => new Promise((finish) => requestAnimationFrame(() => requestAnimationFrame(finish))));
    const failures = await page.evaluate(() => {
      const nodes = [document.documentElement, document.body, ...document.querySelectorAll('[role=dialog], [data-settings-panel], [role=dialog] [role=tablist], fieldset, [data-gateway]')];
      return nodes.filter((node) => node.scrollWidth > node.clientWidth)
        .map((node) => node.tagName + ' ' + (node.scrollWidth - node.clientWidth));
    });
    assert.deepEqual(failures, [], 'overflow at ' + width + ': ' + failures);
  };
  await page.goto(base + '/?token=' + encodeURIComponent(daemon.token), { waitUntil: 'networkidle' });
  await input.waitFor();
  await open();
  const url = dialog.getByTestId('gateway-url');
  const password = dialog.getByTestId('gateway-key').first();
  assert.equal(await password.inputValue(), '');
  assert.equal(await password.getAttribute('type'), 'password');
  await url.fill(provider + '/draft');
  await password.fill(other);
  await dialog.getByTestId('probe-drafts').click();
  await dialog.getByTestId('gateway-chat-model').waitFor();
  assert.deepEqual(probes.at(-1), { path: '/draft/models', credential: 2 });
  assert.equal(await password.inputValue(), other);
  assert.equal((await api(cfg)).gateways[0].baseUrl, provider + '/original');
  await cancel();
  await open();
  assert.equal(await url.inputValue(), provider + '/original');
  assert.equal(await password.inputValue(), '');
  await url.fill(provider + '/final');
  await password.fill(other);
  await dialog.getByTestId('probe-drafts').click();
  await dialog.getByTestId('gateway-chat-model').selectOption(model);
  await tab('conversation');
  await pref('style').selectOption('stepByStep');
  await pref('instructions').fill('ALWAYS-W9');
  await pref('reasoningEffort').selectOption('high');
  await pref('maxOutputTokens').fill('256');
  await pref('compactAtTokens').fill('4000');
  await pref('busySendMode').selectOption('queue');
  await pref('reviewAgentChanges').check();
  await pref('memoryTools').uncheck();
  for (const width of [1440, 1280, 1024, 960, 959, 768, 720, 719, 640, 600]) {
    await layout(width);
    if ([1440, 600].includes(width)) await screenshot('conversation-' + width);
  }
  await tab('safety');
  await dialog.getByTestId('settings-budget').fill('0');
  await submit();
  await refresh();
  assert.equal((await api(cfg)).dailyBudgetUsd, 0);
  await open();
  assert.equal(await url.inputValue(), provider + '/final');
  assert.equal(await password.inputValue(), '');
  for (const id of ['providers', 'routing', 'integrations', 'capabilities', 'safety', 'diagnostics', 'conversation']) {
    await tab(id);
    await layout(600);
  }
  assert.equal(await pref('instructions').inputValue(), 'ALWAYS-W9');
  assert.equal(await pref('compactAtTokens').inputValue(), '4000');
  assert.equal(await pref('reviewAgentChanges').isChecked(), true);
  assert.equal(await pref('memoryTools').isChecked(), false);
  await cancel();
  const cache = await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('omnikernel-cache-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const get = req.result.transaction('bootstrap').objectStore('bootstrap').get('latest');
      get.onsuccess = () => { resolve(JSON.stringify(get.result)); req.result.close(); };
      get.onerror = () => reject(get.error);
    };
  }));
  assert.ok(cache && !cache.includes(other) && !cache.includes(key) && !cache.includes('ALWAYS-W9'));
  const type = async (value, keystroke = 'Enter') => { await input.fill(value); await input.press(keystroke); };
  const before = posted.length;
  replies.push({ pause: true });
  await type('desktop turn');
  await until(() => unpause, 'desktop first stream');
  assert.equal(last().credential, 2);
  assert.equal(last().path, '/final/chat/completions');
  assert.equal(last().max_completion_tokens, 256);
  assert.equal(last().reasoning_effort, 'high');
  assert.match(last().messages[1].content, /ordered steps/);
  assert.match(last().messages[1].content, /ALWAYS-W9/);
  await until(async () => (await input.getAttribute('placeholder'))?.includes('排到下一轮'), 'running queue preference');
  await type('queued through enter');
  await until(() => daemon.agentLoop.getQueueState(sid).queued.length === 1, 'real pending queue');
  await type('immediate steer', 'Alt+Enter');
  await until(() => daemon.agentLoop.getQueueState(sid).steeringCount === 1, 'alternate steer');
  assert.equal(posted.length, before + 1);
  unpause();
  await until(() => posted.length >= before + 3, 'steering then queued dispatch');
  await idle();
  assert.equal(posted[before + 1].messages.at(-1).content, 'immediate steer');
  assert.equal(posted[before + 2].messages.at(-1).content, 'queued through enter');
  await open();
  await tab('conversation');
  await dialog.getByTestId('reset-conversation').click();
  await tab('safety');
  await dialog.getByTestId('settings-budget').fill('2.50');
  await submit();
  assert.deepEqual((await api(cfg)).conversation, defaultPrefs);
  await refresh();
  await type('reset test');
  await until(() => last().messages.at(-1).content === 'reset test', 'reset applied to wire');
  assert.equal(last().max_completion_tokens, 4096);
  assert.equal(last().reasoning_effort, undefined);
  assert.doesNotMatch(JSON.stringify(last()), /ALWAYS-W9/);
  await idle();
  console.log('PASS 9.7  Chromium save/reload/reset, key replacement and cancellation, IndexedDB, queue and Alt+Enter, 600–1440px');

  const mcp = await api('/api/mcp/servers', { name: 'Desktop search', transport: 'http', url: provider + '/mcp' }, 'POST', 201);
  const mcpId = mcp.server?.id || mcp.id;
  await api('/api/mcp/servers/' + mcpId + '/connect', {});
  await layout(1440);
  await open();
  await tab('capabilities');
  await dialog.getByTestId('settings-web-search-mode').selectOption('mcp');
  await dialog.getByTestId('settings-search-mcp-server').fill(mcpId);
  await dialog.getByTestId('settings-search-mcp-tool').fill('find_notes');
  await submit();
  const found = await api('/api/research/search', { query: 'a desktop question' });
  assert.equal(found.results[0].title, 'Unique MCP result');
  assert.equal(rpcCalls[0].name, 'find_notes');
  assert.equal(rpcCalls[0].arguments.query, 'a desktop question');
  // Simulate a partial outage on refresh. Saving other settings must not erase this group.
  const searchConfig = '**/api/research/search-config';
  let overwritten = 0;
  await page.route(searchConfig, async (req) => {
    if (req.request().method() !== 'GET') overwritten++;
    await req.fulfill({ status: 503, json: { error: 'Temporary test outage' } });
  });
  await open();
  await tab('capabilities');
  await dialog.getByRole('alert').filter({ hasText: 'search' }).waitFor();
  assert.equal(await dialog.getByTestId('settings-web-search-mode').isDisabled(), true);
  await tab('conversation');
  await pref('style').selectOption('technical');
  await submit();
  await page.unroute(searchConfig);
  assert.equal(overwritten, 0);
  assert.equal((await api('/api/research/search-config')).config.mcpToolName, 'find_notes');
  assert.equal((await api(cfg)).conversation.style, 'technical');
  await open();
  await tab('capabilities');
  await dialog.getByTestId('settings-search-mcp-tool').waitFor();
  assert.equal(await dialog.getByTestId('settings-search-mcp-tool').inputValue(), 'find_notes');
  await cancel();
  console.log('PASS 9.8  saved MCP name reached real HTTP tools/call, partial settings outage preserved source, no external UI traffic');

  const extraModel = 'local/desktop-extra';
  const unchanged = (await api('/api/pricing')).customPricing;
  const countBefore = posted.length;
  await assert.rejects(request(extraModel), { code: 'PRICING_UNKNOWN' });
  assert.equal(posted.length, countBefore);
  const rates = dialog.getByTestId('pricing-editor');
  const showPrices = async () => {
    await open();
    await tab('safety');
    await rates.locator('summary').click();
  };
  await showPrices();
  await dialog.getByTestId('price-add').click();
  const row = rates.locator('[data-price-row]').last();
  await row.locator('[data-price=model]').fill(extraModel);
  await row.locator('[data-price=input]').fill('3');
  await dialog.locator('button[type=submit]').click();
  await dialog.getByRole('alert').filter({ hasText: '模型 ID' }).waitFor();
  assert.deepEqual((await api('/api/pricing')).customPricing, unchanged);
  await row.locator('[data-price=output]').fill('6');
  await row.locator('[data-price=cache]').fill('0.5');
  for (const width of [800, 799, 600]) await layout(width);
  await rates.scrollIntoViewIfNeeded();
  await dialog.getByRole('alert').filter({ hasText: '模型 ID' }).waitFor({ state: 'hidden' });
  await screenshot('pricing-600');
  await submit();
  await refresh();
  assert.deepEqual((await api('/api/pricing')).customPricing, {
    ...unchanged, [extraModel]: { inputUsdPerMillion: 3, outputUsdPerMillion: 6, cachedInputUsdPerMillion: 0.5 },
  });
  const charged = await request(extraModel);
  assert.equal(charged.actualMicroUsd, 110 * 3 + 10 * 0.5 + 20 * 6);
  await showPrices();
  assert.equal(await row.locator('[data-price=cache]').inputValue(), '0.5');
  await row.locator('[data-price=delete]').click();
  await submit();
  assert.deepEqual((await api('/api/pricing')).customPricing, unchanged);
  await assert.rejects(request(extraModel), { code: 'PRICING_UNKNOWN' });
  assert.equal(posted.length, countBefore + 1);
  console.log('PASS 9.9  custom pricing in Chromium, precise cache charge, validation, deletion and strict preflight');

  await layout(1440);
  await open();
  await tab('routing');
  await dialog.locator('[data-role-gateway=reviewer]').selectOption(gatewayId);
  await dialog.locator('[data-role-model=reviewer]').fill(model);
  await submit();
  assert.equal((await api('/api/routing')).reviewer.gatewayId, gatewayId);
  await open();
  await tab('routing');
  await dialog.locator('[data-role-gateway=reviewer]').selectOption('');
  await submit();
  await refresh();
  assert.equal((await api('/api/routing')).reviewer.gatewayId, undefined);
  const pick = page.getByTestId('session-model');
  await pick.selectOption('custom-mini-local');
  await until(() => daemon.db.getSession(sid).model_id === 'custom-mini-local', 'session overrides default');
  await type('one fixed session model');
  await until(() => last().model === 'custom-mini-local', 'session model changed');
  await idle();
  await pick.selectOption('');
  await until(() => !daemon.db.getSession(sid).model_id, 'session follows default');
  await type('restore default');
  await until(() => last().model === model, 'default model restored');
  await idle();
  console.log('PASS 9.11  role inheritance and changing then unpinning a session model in the composer');

  const voiceChoice = async (backend) => {
    await open();
    await tab('capabilities');
    await dialog.getByTestId('settings-voice-enabled-toggle').check();
    await dialog.getByTestId('settings-voice-provider').selectOption(backend);
    await dialog.getByTestId('settings-voice-language').fill('fr-FR');
  };
  await voiceChoice('openai_stt');
  await dialog.getByTestId('settings-voice-gateway').selectOption(gatewayId);
  await submit();
  await refresh();
  const previousCalls = posted.length;
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const get = media.getUserMedia.bind(media);
    window.capturedTracks = [];
    media.getUserMedia = async (params) => {
      const stream = await get(params);
      window.capturedTracks.push(...stream.getAudioTracks());
      return stream;
    };
  });
  const mic = page.getByTestId('voice-dictation-btn');
  const record = async (expected) => {
    await input.fill('draft');
    await mic.click();
    await until(async () => await mic.getAttribute('data-voice-phase') === 'recording', 'recording');
    await delay(680);
    await mic.click();
    await until(async () => (await input.inputValue()).includes(expected), 'dictation reached draft');
    assert.equal(await input.inputValue(), 'draft ' + expected);
    assert.equal(await page.evaluate(() => window.capturedTracks.every((track) => track.readyState === 'ended')), true);
    assert.equal(posted.length, previousCalls);
  };
  await record('Transcribed in desktop fixture');
  assert.equal(audioRequests.at(-1).path, '/final/audio/transcriptions');
  assert.equal(audioRequests.at(-1).credential, 2);
  assert.ok(audioRequests.at(-1).wav > 0 && audioRequests.at(-1).language);
  const sent = audioRequests.length;
  const program = path.join(root, 'whisper-test.mjs');
  fs.writeFileSync(program, `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv;
const wav = fs.readFileSync(args[args.indexOf('-f') + 1]);
if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt32LE(24) !== 16000 ||
    wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 || wav.length <= 44 ||
    args[args.indexOf('-l') + 1] !== 'fr') process.exit(4);
process.stdout.write('Offline WAV verified');
`, { mode: 0o755 });
  await voiceChoice('whisper_cpp');
  await dialog.getByTestId('settings-whisper-program').fill(program);
  await submit();
  await record('Offline WAV verified');
  assert.equal((await api('/api/voice/status')).residualAudioFiles, 0);
  await voiceChoice('web_speech');
  await submit();
  await page.evaluate(() => {
    window.SpeechRecognition = class {
      start() {
        this.onresult({ results: [[{ transcript: 'browser ' + this.lang }]] });
        this.onend();
      }
    };
  });
  await input.fill('draft');
  await mic.press('Enter');
  await until(async () => (await input.inputValue()) === 'draft browser fr-FR', 'browser language');
  assert.equal(audioRequests.length, sent);
  assert.equal(posted.length, previousCalls);
  assert.equal(await page.evaluate(() => window.capturedTracks.length), 2);
  await open();
  await tab('capabilities');
  await dialog.getByTestId('settings-voice-enabled-toggle').uncheck();
  await submit();
  await mic.waitFor({ state: 'hidden' });
  console.log('PASS 9.12  virtual microphone, PCM WAV, local process, chosen gateway and browser language, no auto-send');

  await open();
  const beforeTest = posted.length;
  const beforeHistory = daemon.sessionTree.getAncestryChain(sid).length;
  const testChat = dialog.getByTestId('check-chat');
  await testChat.click();
  await dialog.getByTestId('gateway-notice').filter({ hasText: '已收到文本回复' }).waitFor();
  assert.equal(posted.length, beforeTest + 1);
  assert.equal(last().credential, 2);
  assert.equal(last().path, '/final/chat/completions');
  assert.deepEqual(last().messages, [{ role: 'user', content: 'Reply with only OK.' }]);
  assert.equal(last().max_completion_tokens, 128);
  assert.equal(last().tools, undefined);
  assert.equal(daemon.sessionTree.getAncestryChain(sid).length, beforeHistory);
  await layout(600);
  await screenshot('gateway-check-600');
  await url.fill(provider + '/draft');
  assert.ok(await testChat.isDisabled());
  assert.equal(await dialog.getByTestId('gateway-notice').count(), 0);
  await cancel();
  await layout(1440);
  console.log('PASS 9.15  trial message from settings uses saved credentials, excludes history, instructions and tools');

  const startCmd = posted.length;
  const beforeCmd = daemon.sessionTree.getAncestryChain(sid).length;
  for (const [cmd, target] of [['/model', 'routing'], ['/effort', 'conversation'], ['/settings', 'providers'], ['/permissions', 'safety']]) {
    await type(cmd);
    await dialog.locator('[data-settings-panel=' + target + ']').waitFor();
    if (target === 'safety') {
      await dialog.getByTestId('settings-locale-select').selectOption('en');
      assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
    }
    await cancel();
    assert.equal(await input.inputValue(), '');
  }
  assert.equal((await api(cfg)).locale, 'zh-CN');
  await type('/effort turbo');
  await page.getByTestId('command-notice').filter({ hasText: '/effort' }).waitFor();
  assert.equal(await input.inputValue(), '/effort turbo');
  assert.equal((await api(cfg)).conversation.reasoningEffort, 'default');
  await type('/effort low');
  await page.getByTestId('command-notice').filter({ hasText: '已设为低' }).waitFor();
  assert.equal((await api(cfg)).conversation.style, 'technical');
  assert.equal(daemon.sessionTree.getAncestryChain(sid).length, beforeCmd);
  assert.equal(posted.length, startCmd);
  await refresh();
  await type('reasoning on');
  await until(() => posted.length === startCmd + 1, 'effort low applies');
  await idle();
  assert.equal(last().reasoning_effort, 'low');
  await type('/effort default');
  await page.getByTestId('command-notice').filter({ hasText: '模型默认' }).waitFor();
  await type('/honest on');
  await until(async () => await page.getByTestId('honest-mode-chip').getAttribute('aria-pressed') === 'true', 'honesty on');
  await type('/strict off');
  await until(async () => await page.getByTestId('honest-mode-chip').getAttribute('aria-pressed') === 'false', 'honesty off');
  await type('reasoning default');
  await until(() => posted.length === startCmd + 2, 'effort cleared');
  await idle();
  assert.equal(last().reasoning_effort, undefined);
  assert.doesNotMatch(JSON.stringify(last()), /\/effort|\/model|\/permissions|\/settings/);
  await open();
  await tab('safety');
  await dialog.getByTestId('settings-locale-select').selectOption('en');
  await submit();
  await refresh();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await open();
  await tab('conversation');
  await layout(600);
  await screenshot('english-conversation-600');
  await cancel();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.13  desktop commands, effort persistence, rejection, no model traffic, honest chip, locale save/cancel');

  const desktopPref = key => dialog.locator('[data-desktop=' + key + ']');
  const taskAlert = page.getByTestId('task-alert');
  const normal = (await api(cfg)).desktop;
  await put(cfg, { locale: 'zh-CN', conversation: { reviewAgentChanges: true } });
  await refresh();
  await type('/desktop');
  await desktopPref('broadcast').check();
  await layout(600);
  await screenshot('broadcast-settings-600');
  await layout(1440);
  await screenshot('broadcast-settings-1440');
  await desktopPref('chatFontSize').selectOption('18');
  await cancel();
  assert.deepEqual((await api(cfg)).desktop, normal);
  await page.addInitScript(() => {
    window.demoNotices = [];
    window.permissionsRequested = 0;
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() {
        window.permissionsRequested++;
        return (this.permission = 'granted');
      }
      constructor(name, options) { window.demoNotices.push({ name, options }); }
      close() {}
    };
  });
  await refresh();
  await type('/desktop');
  await desktopPref('chatFontSize').selectOption('18');
  await desktopPref('notifyCompletion').check();
  await desktopPref('notifyApproval').check();
  assert.equal(await page.evaluate(() => window.permissionsRequested), 0);
  await dialog.getByTestId('check-notices').click();
  await desktopPref('systemNotices').waitFor();
  assert.equal(await page.evaluate(() => window.permissionsRequested), 1);
  assert.equal(await dialog.getByTestId('font-preview').evaluate(n => getComputedStyle(n).fontSize), '18px');
  for (const width of [1440, 1280, 1024, 960, 959, 768, 720, 719, 640, 600]) {
    await layout(width);
    if ([600, 1440].includes(width)) await screenshot('desktop-' + width);
  }
  await submit();
  const savedDesktop = (await api(cfg)).desktop;
  assert.deepEqual(savedDesktop, { ...normal, chatFontSize: 18, notifyApproval: true, notifyCompletion: true, systemNotices: true });
  await refresh();
  await page.evaluate(() => {
    window.Notification.permission = 'granted';
    document.hasFocus = () => false;
  });
  assert.equal(await input.evaluate(n => getComputedStyle(n).fontSize), '18px');
  const reasoning = 'SYNTHETIC-REASONING-SUMMARY';
  const live = page.locator('[data-branch-message=live]');
  replies.push({ pause: true, thinking: reasoning });
  await type('test visible summary');
  await until(() => unpause, 'reasoning pause');
  await live.locator('details').filter({ hasText: reasoning }).waitFor();
  await live.locator('summary').click();
  await live.getByText(reasoning).waitFor();
  unpause();
  await idle();
  await taskAlert.filter({ hasText: '本轮回答已完成' }).waitFor();
  assert.equal(await page.evaluate(() => window.demoNotices.at(-1).options.body), '本轮回答已完成');
  assert.match(await page.title(), /本轮回答已完成/);
  await taskAlert.locator('button').click();
  const letter = page.locator('[data-branch-message] .omni-markdown p').filter({ hasText: 'test visible summary' });
  await letter.waitFor();
  assert.equal(await letter.evaluate(n => getComputedStyle(n).fontSize), '18px');
  await open();
  await tab('desktop');
  await desktopPref('showThinking').uncheck();
  await submit();
  replies.push({ pause: true, thinking: reasoning });
  await type('test hidden summary');
  await until(() => unpause, 'reasoning hidden');
  await live.getByText('Waiting on fixture').waitFor();
  assert.doesNotMatch(await live.textContent(), /SYNTHETIC-REASONING/);
  unpause();
  await idle();
  const protectedPath = 'private-approval-document.txt';
  const change = tool('write_file', { path: protectedPath, content: 'Do not expose this argument' });
  replies.push({ tool: change });
  await type('test awaiting approval');
  await pending(sid);
  await taskAlert.filter({ hasText: '有操作等待你确认' }).waitFor();
  assert.equal(await page.evaluate(() => window.demoNotices.at(-1).options.body), '有操作等待你确认');
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.demoNotices)), /private-approval|test awaiting|argument/);
  await api('/api/sessions/' + sid + '/abort', {});
  await idle();
  await page.getByTestId('approval-banner').waitFor({ state: 'hidden' });
  await taskAlert.locator('button').click();
  console.log('PASS 9.17  chat and composer font, actual streaming summaries, window notice, title and simulated notification permission');

  // Protect old history and drafts, synthetic keys and addresses, partial SSE,
  // approval arguments and billing before, during and after a reload.
  const protectedView = page.getByTestId('broadcast-view');
  const demoInput = page.getByTestId('broadcast-input');
  const demoHistory = page.getByTestId('broadcast-history');
  const hidden = ['demo@example.org', '203.0.113.18', '2001:db8::1', 'private-demo-user',
    'sk-' + 'example-only-'.repeat(4), 'ghp_' + 'PLACEHOLDER'.repeat(3), '123.45', 'token-to-hide'];
  const example = hidden.slice(0, 3).join(' ') + ' /home/private-demo-user/code\n' +
    hidden.slice(4, 6).join(' ') + ' $123.45 api_key=token-to-hide';
  const checkScreen = async () => {
    const screen = await page.evaluate(() => document.body.innerHTML + [...document.querySelectorAll('input,textarea')].map(el => el.value).join(' '));
    for (const sample of [...hidden, 'UNSENT-DRAFT', 'private-approval-document', 'Do not expose', provider, 'Test provider']) {
      assert.ok(!screen.includes(sample), 'sensitive data reached the broadcast DOM');
    }
    assert.equal(await page.locator('iframe,[data-testid=open-settings],[data-testid=approval-banner],[data-testid=task-alert]').count(), 0);
  };
  replies.push({ text: 'PREVIOUS-TEXT ' + example });
  await type('Previous message');
  await until(() => last().messages.at(-1).content === 'Previous message', 'pre-broadcast request');
  await idle();
  await page.locator('[data-branch-message]').filter({ hasText: 'PREVIOUS-TEXT' }).first().waitFor();
  await input.fill('UNSENT-DRAFT');
  await open();
  await tab('desktop');
  await desktopPref('broadcast').check();
  await submit();
  await protectedView.waitFor();
  assert.equal((await api(cfg)).desktop.broadcast, true);
  await checkScreen();
  assert.doesNotMatch(await protectedView.innerText(), /PREVIOUS-TEXT/);
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+,');
  await demoHistory.click();
  await protectedView.getByText(/PREVIOUS-TEXT/).first().waitFor();
  await checkScreen();
  await demoHistory.click();
  await page.addInitScript(() => {
    window.revealed = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid=message-composer],[data-testid=open-settings]') ||
          document.body?.textContent.includes('PREVIOUS-TEXT')) window.revealed = true;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await demoInput.waitFor();
  assert.equal(await page.evaluate(() => window.revealed), false);
  await checkScreen();
  await demoInput.fill('Prompt ');
  await demoInput.evaluate((element, content) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', content);
    const event = new ClipboardEvent('paste', { clipboardData, cancelable: true, bubbles: true });
    if (element.dispatchEvent(event)) throw new Error('Raw paste was not intercepted.');
  }, example);
  const draft = await demoInput.inputValue();
  assert.match(draft, /^Prompt .*•••/);
  for (const sample of hidden) assert.ok(!draft.includes(sample));
  await checkScreen();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await demoInput.press('Control+a');
  assert.ok(await demoInput.evaluate(n => new Promise(resolve => requestAnimationFrame(() =>
    resolve(n.selectionStart === 0 && n.selectionEnd === n.value.length)))), 'paste moved the selection');
  await demoInput.press('Control+c');
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r', ''), draft);
  const sentBeforeBroadcast = posted.length;
  replies.push({ pause: true, fragment: 'STREAM-SECRET ' + example });
  await demoInput.press('Enter');
  await until(() => unpause, 'shielded stream');
  assert.equal(posted.length, sentBeforeBroadcast + 1);
  assert.equal(last().messages.at(-1).content, draft.trim());
  await page.getByTestId('broadcast-status').waitFor();
  assert.doesNotMatch(await protectedView.innerText(), /STREAM-SECRET/);
  await checkScreen();
  unpause();
  await idle();
  await protectedView.getByText(/STREAM-SECRET/).first().waitFor();
  await checkScreen();
  assert.ok(daemon.sessionTree.getAncestryChain(sid).some(item => item.content.includes('PREVIOUS-TEXT') && item.content.includes(hidden[1])));
  assert.equal(await page.evaluate(() => window.demoNotices.length), 0);
  assert.doesNotMatch(await page.title(), /本轮回答|等待你确认/);
  for (const width of [1440, 1024, 959, 720, 600]) {
    await layout(width);
    if (width === 600 || width === 1440) await screenshot('broadcast-' + width);
  }
  await demoInput.fill('/clear');
  await demoInput.press('Enter');
  assert.ok(await page.getByTestId('broadcast-send').isDisabled());
  assert.equal(posted.length, sentBeforeBroadcast + 1);
  replies.push({ tool: change });
  await demoInput.fill('Check approval while sharing');
  await demoInput.press('Enter');
  await pending(sid);
  await page.getByTestId('broadcast-status').filter({ hasText: '需要审批' }).waitFor();
  await checkScreen();
  await page.getByTestId('broadcast-stop').click();
  await idle();
  assert.equal(daemon.safetyGuard.listPending(sid).length, 0);
  assert.ok(!fs.existsSync(path.join(workspaceDir, protectedPath)));
  await page.getByTestId('broadcast-exit').click();
  await page.getByTestId('broadcast-cancel').click();
  await checkScreen();
  await page.getByTestId('broadcast-exit').click();
  await page.getByTestId('broadcast-confirm').click();
  await input.waitFor();
  assert.equal((await api(cfg)).desktop.broadcast, false);
  await until(async () => (await input.inputValue()) === 'UNSENT-DRAFT', 'restored private draft');
  await open();
  await tab('desktop');
  await dialog.getByTestId('desktop-reset').click();
  await submit();
  assert.deepEqual((await api(cfg)).desktop, normal);
  await refresh();
  assert.equal(await input.evaluate(n => getComputedStyle(n).fontSize), '14px');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.18  desktop shield, paste and copy, history, reload, stream, safe stop, two-step exit, restore draft and reset');

  const beforeSearch = posted.length;
  await open();
  const finder = dialog.getByTestId('settings-search');
  const focused = async (selector) => until(() => page.evaluate(s => document.activeElement?.matches(s), selector), 'focus ' + selector);
  const choose = async (query, selector) => {
    await page.keyboard.press('Control+f');
    await focused('[data-testid=settings-search]');
    await finder.fill(query);
    await finder.press('Enter');
    await focused(selector);
  };
  await finder.fill('NEVER-FOUND');
  assert.equal(await dialog.getByRole('option').filter({ hasText: 'NEVER-FOUND' }).count(), 0);
  await finder.press('Escape');
  assert.ok(await dialog.isVisible());
  await finder.fill('通知');
  await layout(600);
  await screenshot('settings-search-600');
  await finder.press('ArrowDown');
  await finder.press('Enter');
  await focused('[data-desktop=notifyApproval]');
  await choose('屏幕共享', '[data-desktop=broadcast]');
  assert.equal(await desktopPref('broadcast').isChecked(), false);
  await choose('API key', '[data-testid=gateway-key]');
  assert.equal(await password.inputValue(), '');
  await choose('模型价格', '[data-testid=pricing-editor] summary');
  assert.equal(await dialog.getByTestId('pricing-editor').evaluate(el => el.open), true);
  await choose('whisper', '[data-testid=settings-voice-enabled-toggle]');
  await choose('ctrl enter', '[data-testid=settings-modified-enter]');
  await choose('临时侧问', '[data-pref=sideQuestionContext]');
  await pref('sideQuestionContext').uncheck();
  await choose('并发', '[data-pref=swarmConcurrency]');
  await pref('swarmConcurrency').fill('1');
  await pref('swarmTurns').fill('2');
  await choose('自定义指令', '[data-pref=instructions]');
  await pref('instructions').fill('MY PRIVATE DRAFT');
  await choose('字号', '[data-desktop=chatFontSize]');
  await choose('自定义指令', '[data-pref=instructions]');
  assert.equal(await pref('instructions').inputValue(), 'MY PRIVATE DRAFT');
  await pref('instructions').fill('');
  await submit();
  assert.equal(posted.length, beforeSearch);
  const resulting = (await api(cfg)).conversation;
  assert.equal(resulting.sideQuestionContext, false);
  assert.equal(resulting.swarmConcurrency, 1);
  assert.equal(resulting.swarmTurns, 2);
  await refresh();
  await input.fill('/btw new question only');
  await page.getByText(/仅发送本次问题/).first().waitFor();
  await input.press('Enter');
  await page.getByTestId('side-question').filter({ hasText: /tokens/ }).waitFor();
  assert.doesNotMatch(await page.getByTestId('side-question').innerText(), /引用/);
  assert.equal(last().messages.length, 2);
  await input.press('Escape');
  await layout(1440);
  await page.keyboard.press('Control+k');
  await page.locator('[role="dialog"] input').fill('本地计划调度');
  await page.keyboard.press('Enter');
  await page.getByTestId('automation-tab-swarm').click();
  const swarm = page.getByTestId('swarm-panel');
  await swarm.filter({ hasText: '最多 1 个并发任务' }).waitFor();
  assert.match(await swarm.textContent(), /最多调用 2 次模型/);
  await swarm.locator('textarea').first().fill('sample only');
  for (const amount of ['', '0', '-0.05', '12', '0.0001']) {
    await swarm.getByTestId('swarm-budget').fill(amount);
    assert.ok(await swarm.getByTestId('swarm-run').isDisabled());
  }
  await swarm.getByTestId('swarm-budget').fill('0.10');
  assert.ok(await swarm.getByTestId('swarm-run').isEnabled());
  assert.equal(posted.length, beforeSearch + 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.21  bilingual settings search, keyboard and focus, draft survival, /btw and limits, invalid budgets blocked');

  await refresh();
  await layout(600);
  const beforePaste = posted.length;
  const fakeCredential = 'sk-' + 'fixture-only-'.repeat(4);
  const paste = async (target, text) => {
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await target.focus();
    await target.press('Control+v');
  };
  await input.fill('keep this');
  await paste(input, 'header ' + fakeCredential + ' footer');
  await page.getByTestId('key-paste-warning').waitFor();
  assert.equal(await input.inputValue(), 'keep this');
  await input.press('End');
  await paste(input, ' ordinary@example.org');
  await until(async () => (await input.inputValue()) === 'keep this ordinary@example.org', 'ordinary paste allowed');
  await page.getByTestId('key-paste-warning').waitFor({ state: 'hidden' });
  await open();
  await paste(password, fakeCredential);
  await until(async () => (await password.inputValue()) === fakeCredential, 'password entry allowed');
  await cancel();
  await open();
  assert.equal(await password.inputValue(), '');
  await tab('conversation');
  await paste(pref('instructions'), '-----BEGIN PRIVATE KEY-----');
  await dialog.getByTestId('key-paste-warning').waitFor();
  assert.equal(await pref('instructions').inputValue(), '');
  await choose('粘贴拦截', '[data-desktop=blockKeyPaste]');
  await desktopPref('blockKeyPaste').uncheck();
  await submit();
  await refresh();
  assert.equal((await api(cfg)).desktop.blockKeyPaste, false);
  await input.fill('');
  await paste(input, fakeCredential);
  await until(async () => (await input.inputValue()) === fakeCredential, 'user explicitly disabled the guard');
  await refresh();
  assert.equal(await input.inputValue(), '');
  const drafts = await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('omnikernel-cache-v1');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const read = req.result.transaction('drafts').objectStore('drafts').getAll();
      read.onsuccess = () => { resolve(JSON.stringify(read.result)); req.result.close(); };
      read.onerror = () => reject(read.error);
    };
  }));
  assert.ok(!drafts.includes(fakeCredential));
  await open();
  await tab('desktop');
  await desktopPref('blockKeyPaste').check();
  await submit();
  await refresh();
  await paste(input, 'Authorization: Bearer ' + 'sample-test-'.repeat(3));
  await page.getByTestId('key-paste-warning').waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(posted.length, beforePaste);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.22  real clipboard: block or allow, safe draft cache, password exception, custom instructions, restart');

  await open();
  const demoToggle = dialog.getByTestId('toggle-playground');
  const realGateways = await dialog.locator('[data-gateway]').count();
  await demoToggle.click();
  const findDemo = async () => (await api(cfg)).gateways.find(g => g.baseUrl === 'omnikernel://playground');
  const demo = await until(findDemo, 'demo enabled');
  await until(async () => await demoToggle.isEnabled(), 'offline switch idle');
  await put(cfg, { gateways: [{ ...demo, apiKeys: [fakeCredential] }] }, 400);
  await refresh();
  await open();
  assert.equal(await dialog.locator('[data-gateway]').count(), realGateways);
  assert.equal(await dialog.locator('[data-gateway=local-playground]').count(), 0);
  await submit();
  assert.ok(await findDemo());
  await open();
  await demoToggle.click();
  await until(async () => !(await findDemo()), 'demo disabled');
  await refresh();
  assert.equal(posted.length, beforePaste);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.23  offline demo switch, no credential or residency form, reject credential writes, ordinary settings save');

  await layout(1440);
  const viewport = page.getByTestId('chat-viewport');
  const column = page.getByTestId('chat-column');
  const atBottom = () => viewport.evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight <= 2);
  const jump = page.getByTestId('jump-latest');
  const position = () => viewport.evaluate(n => n.scrollTop);
  await until(atBottom, 'initial navigation');
  assert.equal(await column.evaluate(n => n.clientWidth), 780);
  await open();
  await choose('宽屏', '[data-desktop=wideChat]');
  await desktopPref('wideChat').check();
  await desktopPref('followReplies').uncheck();
  await desktopPref('collapseCode').check();
  await submit();
  await refresh();
  await until(async () => (await column.evaluate(n => n.clientWidth)) > 780, 'wide column rendered');
  await until(atBottom, 'initial history with follow off');
  const originalTop = await position();
  const paragraph = 'Reading the first paragraph should not move the page.\n'.repeat(55);
  replies.push({ pause: true, fragment: paragraph });
  await type('do not auto scroll');
  await until(() => unpause, 'long response fixture');
  await live.getByText(/Reading the first/).first().waitFor();
  await jump.waitFor();
  assert.ok(Math.abs((await position()) - originalTop) < 4, 'generation moved the reading position');
  unpause();
  await idle();
  await live.waitFor({ state: 'detached' });
  assert.equal(await atBottom(), false);
  await jump.click();
  await until(atBottom, 'manual jump');
  assert.equal(await jump.isVisible(), false);
  await open();
  await choose('自动滚动', '[data-desktop=followReplies]');
  await desktopPref('followReplies').check();
  await submit();
  await refresh();
  await until(atBottom, 'history after enabling follow');
  replies.push({ pause: true, fragment: 'Keeping up with the stream.\n'.repeat(50) });
  await type('auto follow on');
  await until(() => unpause, 'follow on fixture');
  await live.getByText(/Keeping up/).first().waitFor();
  await until(atBottom, 'follow live text');
  await viewport.evaluate(n => { n.scrollTop = 100; });
  await jump.waitFor();
  unpause();
  await idle();
  await live.waitFor({ state: 'detached' });
  assert.ok(Math.abs((await position()) - 100) < 4, 'scrolling up must pause follow');
  await jump.click();
  await until(atBottom, 'resume following');
  console.log('PASS 9.24  real column width, follow toggle on streaming text, pause on scroll up and manual jump');

  const content = 'const mark = "MATCH_INSIDE_CODE";\n' + 'x'.repeat(160);
  const fence = String.fromCharCode(96).repeat(3);
  replies.push({ text: 'Code sample\n\n' + fence + 'typescript\n' + content + '\n' + fence });
  await type('show a code example');
  const block = page.getByTestId('code-block').filter({ hasText: 'MATCH_INSIDE_CODE' });
  await block.waitFor();
  await idle();
  const code = block.locator('pre');
  assert.equal(await code.isVisible(), false);
  await until(atBottom, 'following resumed');
  await block.getByTestId('copy-code').click();
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r', ''), content);
  assert.equal(await code.isVisible(), false);
  await block.locator('summary').click();
  assert.equal(await code.isVisible(), true);
  for (const width of [600, 719, 768, 959, 960, 1024, 1280, 1440]) {
    await layout(width);
    assert.ok(await viewport.evaluate(n => n.scrollWidth <= n.clientWidth), 'code overflow at ' + width);
  }
  await block.locator('summary').click();
  assert.equal(await code.isVisible(), false);
  await page.keyboard.press('Control+f');
  const branchSearch = page.getByTestId('conversation-search').locator('input');
  await branchSearch.fill('MATCH_INSIDE_CODE');
  await code.waitFor();
  await branchSearch.press('Escape');
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true, value: async () => { throw new Error('fixture: denied'); },
    });
  });
  await block.getByTestId('copy-code').click();
  await block.getByText('复制失败').waitFor();
  await refresh();
  await block.waitFor();
  assert.equal(await code.isVisible(), false);
  await open();
  await choose('代码折叠', '[data-desktop=collapseCode]');
  await dialog.getByTestId('desktop-reset').click();
  await submit();
  await code.waitFor();
  assert.equal(await column.evaluate(n => n.clientWidth), 780);
  assert.deepEqual((await api(cfg)).desktop, normal);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.25  folded code, copy success and rejection, reveal search hit, width range, reload and reset');

  await open();
  await tab('conversation');
  await pref('style').selectOption('technical');
  await pref('instructions').fill('PRESERVED-INSTRUCTION');
  await pref('instructionsEnabled').uncheck();
  await submit();
  await refresh();
  const paused = (await api(cfg)).conversation;
  assert.equal(paused.instructions, 'PRESERVED-INSTRUCTION');
  assert.equal(paused.instructionsEnabled, false);
  const instructionTurn = async (label) => {
    await type(label);
    await until(() => last().messages.at(-1).content === label, label);
    await idle();
    return JSON.stringify(last().messages);
  };
  const without = await instructionTurn('personalization off');
  assert.match(without, /precise technical terminology/);
  assert.doesNotMatch(without, /PRESERVED-INSTRUCTION/);
  await open();
  await choose('暂停指令', '[data-pref=instructionsEnabled]');
  assert.equal(await pref('instructions').inputValue(), 'PRESERVED-INSTRUCTION');
  await pref('instructionsEnabled').check();
  await submit();
  assert.match(await instructionTurn('personalization on'), /PRESERVED-INSTRUCTION/);
  await open();
  await tab('desktop');
  await desktopPref('broadcast').check();
  await submit();
  await demoInput.fill('private instructions excluded');
  await demoInput.press('Enter');
  await until(() => last().messages.at(-1).content === 'private instructions excluded', 'broadcast personalization');
  await idle();
  assert.doesNotMatch(JSON.stringify(last().messages), /PRESERVED-INSTRUCTION/);
  assert.equal((await api(cfg)).conversation.instructionsEnabled, true);
  await page.getByTestId('broadcast-exit').click();
  await page.getByTestId('broadcast-confirm').click();
  await input.waitFor();
  assert.match(await instructionTurn('after broadcast'), /PRESERVED-INSTRUCTION/);
  await open();
  await tab('conversation');
  await dialog.getByTestId('reset-conversation').click();
  await submit();
  assert.deepEqual((await api(cfg)).conversation, defaultPrefs);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.26  personal instructions paused and resumed, style retained, omitted throughout broadcast');

  // Assert the actual field reached by Enter. Searching must not activate a
  // toggle, probe a server, spend a token or discard unsaved edits.
  const destinations = [
    ['主播模式', 'Broadcast mode', '[data-desktop=broadcast]'],
    ['对话正文字号', 'Chat text size', '[data-desktop=chatFontSize]'],
    ['宽屏对话', 'Wide chat', '[data-desktop=wideChat]'],
    ['自动滚动', 'Follow replies', '[data-desktop=followReplies]'],
    ['默认折叠代码块', 'Collapse code blocks', '[data-desktop=collapseCode]'],
    ['显示思考摘要', 'Reasoning summaries', '[data-desktop=showThinking]'],
    ['回答完成或出错时提醒', 'Completion and error alerts', '[data-desktop=notifyCompletion]'],
    ['审批提醒', 'Approval alerts', '[data-desktop=notifyApproval]'],
    ['回答风格', 'Response style', '[data-pref=style]'],
    ['自定义指令', 'Custom instructions', '[data-pref=instructions]'],
    ['暂停或启用自定义指令', 'Enable custom instructions', '[data-pref=instructionsEnabled]'],
    ['忙时发送方式', 'Send while busy', '[data-pref=busySendMode]'],
    ['推理强度', 'Reasoning effort', '[data-pref=reasoningEffort]'],
    ['单次输出上限', 'Output token limit', '[data-pref=maxOutputTokens]'],
    ['自动压缩阈值', 'Context compaction', '[data-pref=compactAtTokens]'],
    ['逐次审核文件修改和命令', 'Review file changes and commands', '[data-pref=reviewAgentChanges]'],
    ['模型记忆工具', 'Memory tools', '[data-pref=memoryTools]'],
    ['临时侧问引用当前分支', 'Side question context', '[data-pref=sideQuestionContext]'],
    ['子代理并发上限', 'Concurrent agents', '[data-pref=swarmConcurrency]'],
    ['每个子代理调用次数', 'Model calls per agent', '[data-pref=swarmTurns]'],
    ['模型接口地址', 'Gateway URL', '[data-testid=gateway-url]'],
    ['模型密钥', 'API keys', '[data-testid=gateway-key]'],
    ['阻止粘贴密钥', 'Block credential pastes', '[data-desktop=blockKeyPaste]'],
    ['探测模型列表', 'Probe model catalog', '[data-testid=probe-drafts]'],
    ['试发一条', 'Send test message', '[data-testid=check-chat]'],
    ['离线演示', 'Offline demo', '[data-testid=toggle-playground]'],
    ['本地模型驻留', 'Local models', '[data-testid=ttl-provider]'],
    ['模型分工与默认对话模型', 'Model routing', '[data-role-model=chat]'],
    ['审查模型', 'Review model', '[data-role-model=reviewer]'],
    ['文档解析', 'Document parser', '[data-testid=settings-doc-parser-mode]'],
    ['联网搜索源', 'Web search source', '[data-testid=settings-web-search-mode]'],
    ['语音输入', 'Voice input', '[data-testid=settings-voice-enabled-toggle]'],
    ['MCP 应用', 'MCP Apps', '[data-testid=settings-mcp-apps-toggle]'],
    ['消息通道', 'IM bridge', '[data-testid=settings-im-bridge-toggle]'],
    ['A2A 集成', 'A2A bridge', '[data-testid=settings-a2a-bridge-toggle]'],
    ['新会话默认权限', 'Default permissions', '[data-default-permission]'],
    ['主题与外观', 'Theme and appearance', '[data-testid=settings-theme]'],
    ['界面语言', 'Language', '[data-testid=settings-locale-select]'],
    ['发送快捷键', 'Send shortcut', '[data-testid=settings-modified-enter]'],
    ['每日预算', 'Daily budget', '[data-testid=settings-budget]'],
    ['严格预算', 'Strict budget', '[data-testid=settings-strict-budget-toggle]'],
    ['自定义模型价格', 'Custom model prices', '[data-testid=pricing-editor] summary'],
    ['默认求真模式', 'Honesty by default', '[data-testid=settings-default-honest-toggle]'],
    ['发送前脱敏', 'Redact before sending', '[data-testid=settings-redaction]'],
    ['运行日志', 'Runtime logs', '[data-testid=settings-log-query]'],
  ];
  const countBeforeFind = posted.length;
  const probeCount = probes.length;
  await page.setViewportSize({ width: 600, height: 540 });
  await open();
  for (const [zh, en, selector] of destinations) {
    for (const query of [zh, en]) {
      await choose(query, selector);
      const inView = await page.evaluate(() => {
        const field = document.activeElement;
        const bounds = field.getBoundingClientRect();
        return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth
          && field.getClientRects().length > 0 && document.documentElement.scrollWidth <= innerWidth;
      });
      assert.ok(inView, 'setting not visible at minimum window size: ' + query);
    }
  }
  await choose('API key', '[data-testid=gateway-key]');
  await url.first().fill(provider + '/pending');
  await choose('试发一条', '[data-testid=check-chat-guide]');
  assert.ok(await testChat.isDisabled());
  assert.equal(await url.first().inputValue(), provider + '/pending');
  await tab('routing');
  await dialog.locator('[data-role-model=chat]').fill('');
  await choose('试发一条', '[data-testid=check-chat-guide]');
  assert.equal(await testChat.count(), 0);
  await cancel();
  assert.equal(posted.length, countBeforeFind);
  assert.equal(probes.length, probeCount);
  assert.deepEqual((await api(cfg)).desktop, normal);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS 9.27  all', destinations.length, 'settings destinations in both languages at 600x540, including chat test prerequisites');
}

try {
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  provider = 'http://127.0.0.1:' + fixture.address().port;
  const { port } = await daemon.start();
  base = 'http://127.0.0.1:' + port;
  const defaults = await contracts();
  await actions(defaults);
  await routingAndSpeech();
  await boundedTasks(defaults);
  if (!process.argv.includes('--service-only')) await desktop(defaults);
  console.log('Wave 9 verified');
} catch (err) {
  console.error('WAVE 9 FAILED', err);
  if (page) console.error('Visible alerts', await page.locator('[role=alert]').allTextContents().catch(() => []));
  process.exitCode = 1;
} finally {
  globalThis.fetch = originalFetch;
  unpause?.();
  await browser?.close();
  await daemon.stop();
  fixture.closeAllConnections();
  fixture.close();
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
}
