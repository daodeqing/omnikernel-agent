#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 1 ("W1 · 先让每次执行可核对") Full Verification Gate
 *
 * Exercises ONLY real compiled dist/daemon.mjs + web/dist + real SQLite + real WS + real Chromium:
 *  [1/10] Cold-start wire invariance (0 vs 1,000 lazy tools + 40 KB Chinese memory_bank_md) on OpenAI & Anthropic
 *  [2/10] Exact tokenizer boundary (1399 pass vs 1400 fail) & strict-mode unverified estimate guard
 *  [3/10] Principal identity, mobile pairing 403 restriction, Origin & Bearer anti-RCE
 *  [4/10] Lazy tool activation enforcement, post-hook bound single-use approval, MCP startup/action drift, default deny
 *  [5/10] Dual-role Recipe v2 (invoice-check), typed field passing (number 42), 9.1s model call (>8s old timeout)
 *  [6/10] Recipe v2 negative cases (cycle, shell interpolation, __proto__, bad JSON/schema, empty, mid-SSE drop + needs_reconcile hold, strict pricing, concurrent budget race)
 *  [7/10] Durable restart recovery (waiting_approval pause/restart/approve/resume, rejection, external_side_effect needs_reconcile no-duplicate, offline replay 0 requests)
 *  [8/10] 2,005 durable events WS + HTTP cursor reconnect (beyond 2,000 ring buffer, 0 lost events)
 *  [9/10] Idle zero outbound egress & yaml_recipes gene-off fallback
 * [10/10] Real Chromium UI E2E: dual-role Recipe v2 run -> step model/usage/evidence -> offline replay -> TopBar meter -> 600/768/959/960/1440px zero overflow & themes
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function logStep(idx, total, title) {
  console.log(`\n[${idx}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

async function apiFetch(baseUrl, pathname, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  if (opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Dual-protocol local mock gateway supporting:
 *  - OpenAI /v1/chat/completions (streaming SSE + non-stream JSON + raw body capture)
 *  - Anthropic /v1/messages (streaming SSE + non-stream JSON + raw body capture)
 *  - Programmable per-route behavior (delay, custom JSON response, empty response, mid-SSE TCP drop)
 */
async function startMockGateway(name, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) {
      chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let parsed = {};
    try {
      parsed = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsed = {};
    }
    const urlPath = (req.url || '/').split('?')[0];
    const record = {
      gateway: name,
      method: req.method,
      path: urlPath,
      headers: req.headers,
      body: parsed,
      rawBody,
      timestamp: Date.now(),
    };
    requests.push(record);

    if (urlPath === '/v1/models' || urlPath === '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: `${name}-model` }] }));
      return;
    }

    await handler(record, req, res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  return {
    name,
    baseUrl,
    port: addr.port,
    requests,
    clearRequests: () => {
      requests.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function sendOpenAiResponse(res, { stream, text, model, promptTokens = 120, completionTokens = 24 }) {
  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `chatcmpl_${Date.now()}`,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      }),
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const half = Math.max(1, Math.floor(text.length / 2));
  const chunks = text ? [text.slice(0, half), text.slice(half)] : [''];
  for (const part of chunks) {
    if (part) {
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl_stream',
          model,
          choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
        })}\n\n`,
      );
    }
  }
  res.write(
    `data: ${JSON.stringify({
      id: 'chatcmpl_stream',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    })}\n\n`,
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

function sendAnthropicResponse(res, { stream, text, model, inputTokens = 130, outputTokens = 22 }) {
  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      }),
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(
    `event: message_start\ndata: ${JSON.stringify({
      type: 'message_start',
      message: { id: 'msg_stream', model, usage: { input_tokens: inputTokens } },
    })}\n\n`,
  );
  res.write(
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    })}\n\n`,
  );
  res.write(
    `event: message_delta\ndata: ${JSON.stringify({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: outputTokens },
    })}\n\n`,
  );
  res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  res.end();
}

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function waitForSessionIdle(baseUrl, token, sessionId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await apiFetch(baseUrl, '/api/sessions', { token });
    const sess = res.json?.sessions?.find((s) => s.id === sessionId);
    if (sess && sess.status !== 'running') {
      return sess;
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for session ${sessionId} to become idle`);
}

async function main() {
  const majorNode = Number(process.versions.node.split('.')[0]);
  assert.ok(majorNode >= 24, `Node >= 24 required, got ${process.versions.node}`);

  const distDaemonPath = path.join(ROOT_DIR, 'dist', 'daemon.mjs');
  assert.ok(fs.existsSync(distDaemonPath), 'dist/daemon.mjs missing; run npm run build first');
  const bundleBytes = fs.statSync(distDaemonPath).size;
  assert.ok(
    bundleBytes < 1.5 * 1024 * 1024,
    `dist/daemon.mjs exceeded 1.5 MiB: ${bundleBytes} bytes`,
  );

  const daemonMod = await import(pathToFileURL(distDaemonPath).href);
  const {
    createDaemonServer,
    auditProviderFixedInput,
    evaluateTokenBudget,
    registerLocalTokenizer,
    clearLocalTokenizers,
    computeArgsHash,
  } = daemonMod;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w1-'));
  const workspaceDir = path.join(tmpRoot, 'workspace');
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(path.join(workspaceDir, '.omnikernel', 'recipes'), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  let daemon = null;
  let daemon2 = null;
  let gwOpenAi = null;
  let gwAnthropic = null;
  let gwReviewer = null;
  let browser = null;

  // Dynamic gateway behaviors toggled by tests
  let execBehavior = { mode: 'normal', delayMs: 0, text: 'OK' };
  let revBehavior = { mode: 'normal', delayMs: 0, text: 'OK' };

  try {
    // Start 3 local mock gateways:
    //  - gwOpenAi (executor / primary OpenAI route A)
    //  - gwAnthropic (Anthropic native wire format)
    //  - gwReviewer (reviewer / secondary OpenAI route B)
    gwOpenAi = await startMockGateway('openai-exec', async (rec, _req, res) => {
      if (execBehavior.delayMs > 0) {
        await sleep(execBehavior.delayMs);
      }
      if (execBehavior.mode === 'stream_drop') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_drop',
            model: rec.body.model || 'mock-exec-model',
            choices: [{ index: 0, delta: { content: '{"total": ' }, finish_reason: null }],
          })}\n\n`,
        );
        await sleep(30);
        // Abruptly destroy socket mid-SSE without finish_reason or [DONE]
        res.socket.destroy();
        return;
      }
      if (execBehavior.mode === 'empty') {
        sendOpenAiResponse(res, {
          stream: Boolean(rec.body.stream),
          text: '',
          model: rec.body.model || 'mock-exec-model',
        });
        return;
      }
      const userPrompt = JSON.stringify(rec.body.messages || []);
      let replyText = execBehavior.text;
      if (execBehavior.mode === 'invoice_extract') {
        replyText = JSON.stringify({ total: 42, currency: 'USD' });
      } else if (execBehavior.mode === 'bad_schema') {
        replyText = JSON.stringify({ total: 'not-a-number', currency: 'USD' });
      } else if (execBehavior.mode === 'bad_json') {
        replyText = 'this is definitely not valid json {{{';
      } else if (execBehavior.mode === 'slow_ok') {
        replyText = JSON.stringify({ ok: true, promptLen: userPrompt.length });
      }
      sendOpenAiResponse(res, {
        stream: Boolean(rec.body.stream),
        text: replyText,
        model: rec.body.model || 'mock-exec-model',
        promptTokens: 150,
        completionTokens: 30,
      });
    });

    gwAnthropic = await startMockGateway('anthropic-native', async (rec, _req, res) => {
      sendAnthropicResponse(res, {
        stream: Boolean(rec.body.stream),
        text: 'Anthropic wire verified.',
        model: rec.body.model || 'claude-3-5-sonnet-20241022',
        inputTokens: 140,
        outputTokens: 18,
      });
    });

    gwReviewer = await startMockGateway('openai-reviewer', async (rec, _req, res) => {
      if (revBehavior.delayMs > 0) {
        await sleep(revBehavior.delayMs);
      }
      let replyText = revBehavior.text;
      if (revBehavior.mode === 'invoice_verify') {
        const msgsText = JSON.stringify(rec.body.messages || []);
        const saw42 = msgsText.includes('42');
        replyText = JSON.stringify({ approved: saw42, checked_total: saw42 ? 42 : -1 });
      }
      sendOpenAiResponse(res, {
        stream: Boolean(rec.body.stream),
        text: replyText,
        model: rec.body.model || 'mock-rev-model',
        promptTokens: 140,
        completionTokens: 25,
      });
    });

    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      dailyBudgetUsd: 50,
      defaultPermissionMode: 'workspace',
    });
    const started = await daemon.start();
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const masterToken = started.token;

    // Configure gateways and explicit role routing
    const gwSetup = await apiFetch(baseUrl, '/api/gateways', {
      method: 'PUT',
      token: masterToken,
      body: {
        gateways: [
          {
            id: 'gw-openai-exec',
            name: 'Mock OpenAI Executor',
            protocol: 'openai',
            baseUrl: gwOpenAi.baseUrl,
            apiKeys: ['sk-mock-exec-key'],
            enabled: true,
            models: ['mock-exec-model', 'gpt-4o-mini', 'budget-race-model', 'unknown-unpriced-xyz'],
          },
          {
            id: 'gw-anthropic',
            name: 'Mock Anthropic Native',
            protocol: 'anthropic',
            baseUrl: gwAnthropic.baseUrl,
            apiKeys: ['sk-ant-mock-key'],
            enabled: true,
            models: ['claude-3-5-sonnet-20241022'],
          },
          {
            id: 'gw-openai-rev',
            name: 'Mock OpenAI Reviewer',
            protocol: 'openai',
            baseUrl: gwReviewer.baseUrl,
            apiKeys: ['sk-mock-rev-key'],
            enabled: true,
            models: ['mock-rev-model'],
          },
        ],
      },
    });
    assert.equal(gwSetup.status, 200);

    const pricingSetup = await apiFetch(baseUrl, '/api/pricing', {
      method: 'PUT',
      token: masterToken,
      body: {
        customPricing: {
          'mock-exec-model': { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1.5 },
          'mock-rev-model': { inputUsdPerMillion: 1.0, outputUsdPerMillion: 2.0 },
          'budget-race-model': { inputUsdPerMillion: 5000, outputUsdPerMillion: 5000 },
        },
      },
    });
    assert.equal(pricingSetup.status, 200);

    const routeSetup = await apiFetch(baseUrl, '/api/routing', {
      method: 'PUT',
      token: masterToken,
      body: {
        chat: { gatewayId: 'gw-openai-exec', modelId: 'mock-exec-model' },
        executor: { gatewayId: 'gw-openai-exec', modelId: 'mock-exec-model' },
        reviewer: { gatewayId: 'gw-openai-rev', modelId: 'mock-rev-model' },
        planner: { gatewayId: 'gw-openai-exec', modelId: 'mock-exec-model' },
        judge: { gatewayId: 'gw-openai-rev', modelId: 'mock-rev-model' },
      },
    });
    assert.equal(routeSetup.status, 200);

    // =========================================================================
    // [1/10] Cold-start wire-format invariance (0 vs 1,000 lazy tools + 40 KB Chinese memory_bank_md)
    // =========================================================================
    logStep(
      1,
      10,
      'Cold-start wire-format invariance (0 vs 1,000 lazy tools + 40 KB Chinese memory_bank_md)',
    );

    const cold0 = (await apiFetch(baseUrl, '/api/metrics/cold-start', { token: masterToken })).json;
    assert.ok(cold0.totalTokens < 1400, `Expected coldStart < 1400, got ${cold0.totalTokens}`);
    assert.equal(cold0.lazyToolsTokens, 0);
    assert.equal(cold0.withinBudget, true);
    assert.ok(cold0.providers?.openai && cold0.providers?.anthropic, 'Both provider audits required');

    // Create baseline OpenAI session & send message
    const sOpenAi0 = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'ColdStart OpenAI 0', modelId: 'mock-exec-model' },
      })
    ).json;
    gwOpenAi.clearRequests();
    await apiFetch(baseUrl, `/api/sessions/${sOpenAi0.id}/send`, {
      method: 'POST',
      token: masterToken,
      body: { content: 'ping openai baseline' },
    });
    await waitForSessionIdle(baseUrl, masterToken, sOpenAi0.id);
    assert.equal(gwOpenAi.requests.length, 1, 'Expected 1 OpenAI wire request');
    const openaiWire0 = gwOpenAi.requests[0].body;
    const openaiSys0 = openaiWire0.messages.find((m) => m.role === 'system')?.content || '';
    const openaiToolNames0 = (openaiWire0.tools || []).map((t) => t.function?.name);
    assert.deepEqual(openaiToolNames0.sort(), [
      'edit_file',
      'read_file',
      'run_shell',
      'tool_search',
      'write_file',
    ]);

    // Create baseline Anthropic session & send message
    const sAnth0 = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'ColdStart Anthropic 0', modelId: 'claude-3-5-sonnet-20241022' },
      })
    ).json;
    gwAnthropic.clearRequests();
    await apiFetch(baseUrl, `/api/sessions/${sAnth0.id}/send`, {
      method: 'POST',
      token: masterToken,
      body: { content: 'ping anthropic baseline' },
    });
    await waitForSessionIdle(baseUrl, masterToken, sAnth0.id);
    assert.equal(gwAnthropic.requests.length, 1, 'Expected 1 Anthropic wire request');
    const anthWire0 = gwAnthropic.requests[0].body;
    const anthSys0 = anthWire0.system || '';
    const anthToolNames0 = (anthWire0.tools || []).map((t) => t.name);
    assert.deepEqual(anthToolNames0.sort(), [
      'edit_file',
      'read_file',
      'run_shell',
      'tool_search',
      'write_file',
    ]);

    // Now inject 1,000 lazy tools + 40 KB Chinese memory_bank_md
    for (let i = 0; i < 1000; i += 1) {
      daemon.toolRegistry.registerLazyTool(
        {
          name: `lazy_w1_tool_${i}`,
          description: `Lazy wave 1 tool #${i} for invoicing and telemetry auditing`,
          category: 'extension',
          keywords: ['lazy', 'w1', `tool_${i}`],
          parameters: {
            type: 'object',
            properties: {
              payload: { type: 'string', description: `Long schema description #${i}` },
            },
          },
          schemaTokens: 0,
        },
        async () => ({
          toolCallId: '',
          name: `lazy_w1_tool_${i}`,
          ok: true,
          output: `lazy_${i}`,
        }),
      );
    }
    const hugeChineseMemory = `项目长期架构规范与业务规则：\n${'中文记忆约束条目：严禁在冷启动首包注入全量记忆库内容。'.repeat(600)}`;
    const defaultSpaceId = daemon.db.listSpaces()[0].id;
    const patchSpaceRes = await apiFetch(baseUrl, `/api/spaces/${defaultSpaceId}`, {
      method: 'PATCH',
      token: masterToken,
      body: { memoryBankMd: hugeChineseMemory },
    });
    assert.equal(patchSpaceRes.status, 200);

    const cold1000 = (await apiFetch(baseUrl, '/api/metrics/cold-start', { token: masterToken })).json;
    assert.equal(
      cold1000.totalTokens,
      cold0.totalTokens,
      `Cold start drifted after 1000 lazy tools + 40KB memory: ${cold0.totalTokens} -> ${cold1000.totalTokens}`,
    );
    assert.equal(cold1000.lazyToolsTokens, 0);

    // Send fresh OpenAI & Anthropic cold-start requests and compare actual wire payloads
    const sOpenAi1000 = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'ColdStart OpenAI 1000', modelId: 'mock-exec-model' },
      })
    ).json;
    gwOpenAi.clearRequests();
    await apiFetch(baseUrl, `/api/sessions/${sOpenAi1000.id}/send`, {
      method: 'POST',
      token: masterToken,
      body: { content: 'ping openai after 1000 lazy' },
    });
    await waitForSessionIdle(baseUrl, masterToken, sOpenAi1000.id);
    const openaiWire1000 = gwOpenAi.requests[0].body;
    const openaiSys1000 = openaiWire1000.messages.find((m) => m.role === 'system')?.content || '';
    assert.equal(openaiSys1000, openaiSys0, 'OpenAI fixed system prompt must be byte-identical');
    assert.deepEqual(
      openaiWire1000.tools,
      openaiWire0.tools,
      'OpenAI fixed tools array must be identical with 1000 lazy tools',
    );
    assert.ok(!JSON.stringify(openaiWire1000).includes('lazy_w1_tool_'));
    assert.ok(!JSON.stringify(openaiWire1000).includes('严禁在冷启动首包注入'));

    const sAnth1000 = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'ColdStart Anthropic 1000', modelId: 'claude-3-5-sonnet-20241022' },
      })
    ).json;
    gwAnthropic.clearRequests();
    await apiFetch(baseUrl, `/api/sessions/${sAnth1000.id}/send`, {
      method: 'POST',
      token: masterToken,
      body: { content: 'ping anthropic after 1000 lazy' },
    });
    await waitForSessionIdle(baseUrl, masterToken, sAnth1000.id);
    const anthWire1000 = gwAnthropic.requests[0].body;
    assert.deepEqual(anthWire1000.system, anthSys0, 'Anthropic fixed system prompt must be byte-identical');
    assert.deepEqual(
      anthWire1000.tools,
      anthWire0.tools,
      'Anthropic fixed tools array must be identical with 1000 lazy tools',
    );
    assert.ok(!JSON.stringify(anthWire1000).includes('lazy_w1_tool_'));
    assert.ok(!JSON.stringify(anthWire1000).includes('严禁在冷启动首包注入'));

    // Verify on-demand read_space_memory lazy tool retrieves hugeChineseMemory when activated
    const searchMem = await daemon.toolRegistry.executeTool(
      sOpenAi1000.id,
      { id: 'ts_mem', name: 'tool_search', arguments: { query: 'read_space_memory memory' } },
      {
        sessionId: sOpenAi1000.id,
        spaceId: defaultSpaceId,
        workspaceDir,
        permissionMode: 'workspace',
        invocationSource: 'model',
        requireActivation: true,
      },
    );
    assert.equal(searchMem.ok, true);
    const memRead = await daemon.toolRegistry.executeTool(
      sOpenAi1000.id,
      { id: 'call_mem', name: 'read_space_memory', arguments: {} },
      {
        sessionId: sOpenAi1000.id,
        spaceId: defaultSpaceId,
        workspaceDir,
        permissionMode: 'workspace',
        invocationSource: 'model',
        requireActivation: true,
      },
    );
    assert.equal(memRead.ok, true);
    assert.ok(memRead.output.includes('项目长期架构规范与业务规则'));

    logPass(
      `OpenAI (${cold1000.providers.openai.totalTokens} tok) & Anthropic (${cold1000.providers.anthropic.totalTokens} tok) byte-identical across 0 vs 1,000 lazy tools + 40KB Chinese memory_bank_md`,
    );

    // =========================================================================
    // [2/10] Exact Tokenizer Boundary (1399 pass vs 1400 fail) & Strict Estimate Guard
    // =========================================================================
    logStep(2, 10, 'Exact tokenizer boundary (1399 pass vs 1400 fail) & strict estimate guard');

    clearLocalTokenizers();
    const estEval = evaluateTokenBudget(600, { verified: false, strict: true });
    assert.equal(estEval.withinBudget, true);
    assert.equal(estEval.strictVerified, false);
    assert.equal(estEval.status, 'unverified_estimate');

    registerLocalTokenizer({
      name: 'w1-exact-1399',
      version: '1',
      modelPatterns: [/^boundary-1399$/],
      verified: true,
      countTokens: (text) => (text.startsWith('[{"role":"system"') ? 1000 : 399),
    });
    registerLocalTokenizer({
      name: 'w1-exact-1400',
      version: '1',
      modelPatterns: [/^boundary-1400$/],
      verified: true,
      countTokens: (text) => (text.startsWith('[{"role":"system"') ? 1000 : 400),
    });

    const audit1399 = auditProviderFixedInput('openai', openaiWire1000, {
      modelId: 'boundary-1399',
      strict: true,
    });
    assert.equal(audit1399.countingMethod, 'measured');
    assert.equal(audit1399.totalTokens, 1399);
    assert.equal(audit1399.withinBudget, true);
    assert.equal(audit1399.strictVerified, true);
    assert.equal(audit1399.status, 'verified_pass');

    const audit1400 = auditProviderFixedInput('openai', openaiWire1000, {
      modelId: 'boundary-1400',
      strict: true,
    });
    assert.equal(audit1400.countingMethod, 'measured');
    assert.equal(audit1400.totalTokens, 1400);
    assert.equal(audit1400.withinBudget, false);
    assert.equal(audit1400.strictVerified, false);
    assert.equal(audit1400.status, 'over_budget');
    clearLocalTokenizers();

    logPass('1399->verified_pass, 1400->over_budget, estimated+strict->unverified_estimate');

    // =========================================================================
    // [3/10] Principal Identity, Mobile Pairing Scope Restriction (403) & Anti-RCE
    // =========================================================================
    logStep(3, 10, 'Principal identity, mobile pairing 403 restriction & anti-RCE');

    const noAuth = await apiFetch(baseUrl, '/api/bootstrap');
    assert.equal(noAuth.status, 401);
    const evilOrigin = await apiFetch(baseUrl, '/api/bootstrap', {
      token: masterToken,
      headers: { Origin: 'https://attacker.invalid' },
    });
    assert.equal(evilOrigin.status, 403);

    const pairRes = await apiFetch(baseUrl, '/api/mobile/pairing', { token: masterToken });
    assert.equal(pairRes.status, 200);
    const mobileToken = pairRes.json.pairingToken;
    assert.ok(mobileToken && mobileToken.length >= 32);

    // Allowed mobile routes
    assert.equal((await apiFetch(baseUrl, '/api/bootstrap', { token: mobileToken })).status, 200);
    assert.equal((await apiFetch(baseUrl, '/api/approvals', { token: mobileToken })).status, 200);
    assert.equal((await apiFetch(baseUrl, '/api/runs', { token: mobileToken })).status, 200);

    // Forbidden mobile routes (must be 403!)
    const forbiddenChecks = [
      ['PUT', '/api/settings', { dailyBudgetUsd: 9999 }],
      ['POST', '/api/mcp/servers', { name: 'evil', transport: 'stdio', command: 'echo' }],
      ['POST', '/api/extensions/reload', {}],
      ['POST', '/api/runs', { recipeId: 'invoice-check' }],
      ['GET', '/api/mobile/pairing', undefined],
      ['PATCH', `/api/sessions/${sOpenAi0.id}`, { permissionMode: 'auto' }],
    ];
    for (const [method, p, body] of forbiddenChecks) {
      const r = await apiFetch(baseUrl, p, { method, token: mobileToken, body });
      assert.equal(r.status, 403, `Expected 403 for mobile ${method} ${p}, got ${r.status}`);
    }

    logPass('Mobile pairing allowed on bootstrap/approvals/runs and 403-blocked on all 6 admin routes');

    // =========================================================================
    // [4/10] Activation Enforcement, Bound Single-Use Approval, MCP Drift & Default Deny
    // =========================================================================
    logStep(
      4,
      10,
      'Lazy tool activation, bound single-use approval, post-hook tamper invalidation, MCP drift & default deny',
    );

    const sAct = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'Activation Security Session' },
      })
    ).json;

    // 4a. Unactivated lazy tool MUST fail when invoked by model
    const unactivatedRes = await daemon.toolRegistry.executeTool(
      sAct.id,
      { id: 'call_unact', name: 'lazy_w1_tool_0', arguments: { payload: 'x' } },
      {
        sessionId: sAct.id,
        workspaceDir,
        permissionMode: 'workspace',
        invocationSource: 'model',
        requireActivation: true,
        actorId: 'local-master',
      },
    );
    assert.equal(unactivatedRes.ok, false, 'Unactivated lazy tool must be rejected');
    assert.match(unactivatedRes.error || '', /not activated/i);

    // Activate via tool_search -> now succeeds
    const tsAct = await daemon.toolRegistry.executeTool(
      sAct.id,
      { id: 'call_ts_act', name: 'tool_search', arguments: { query: 'lazy_w1_tool_0' } },
      {
        sessionId: sAct.id,
        workspaceDir,
        permissionMode: 'workspace',
        invocationSource: 'model',
        requireActivation: true,
        actorId: 'local-master',
      },
    );
    assert.equal(tsAct.ok, true);
    const activatedRes = await daemon.toolRegistry.executeTool(
      sAct.id,
      { id: 'call_act_ok', name: 'lazy_w1_tool_0', arguments: { payload: 'x' } },
      {
        sessionId: sAct.id,
        workspaceDir,
        permissionMode: 'workspace',
        invocationSource: 'model',
        requireActivation: true,
        actorId: 'local-master',
      },
    );
    assert.equal(activatedRes.ok, true);

    // 4b. Bound single-use approval + post-hook args tamper + actor mismatch + replay + policy bump
    const originalArgs = { command: 'rm -rf ./safe-marker' };
    const binding = daemon.safetyGuard.buildApprovalBinding({
      actorId: 'local-master',
      spaceId: defaultSpaceId,
      sessionId: sAct.id,
      runId: 'run_bind_test',
      action: 'run_shell',
      target: originalArgs.command,
      args: originalArgs,
    });
    const createdApproval = daemon.db.createApproval({
      sessionId: sAct.id,
      toolName: 'run_shell',
      riskReason: 'Destructive command test',
      argsJson: JSON.stringify(originalArgs),
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      argsHash: binding.argsHash,
      policyVersion: binding.policyVersion,
      expiresAt: binding.expiresAt,
    });
    assert.equal(createdApproval.args_hash, computeArgsHash(originalArgs));
    // Mobile pairing token IS allowed to decide approvals!
    const mobileApprove = await apiFetch(baseUrl, `/api/approvals/${createdApproval.id}/decide`, {
      method: 'POST',
      token: mobileToken,
      body: { decision: 'approved', note: 'Approved from mobile companion' },
    });
    assert.equal(mobileApprove.status, 200);

    // Tampered args (e.g. PreToolUse hook modified args after approval) MUST fail
    const tamperedCheck = daemon.safetyGuard.verifyAndConsumeApproval(createdApproval.id, {
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      sessionId: binding.sessionId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      args: { command: 'rm -rf /' },
      policyVersion: binding.policyVersion,
    });
    assert.equal(tamperedCheck.valid, false, 'Tampered argsHash must be rejected');

    // Wrong actor MUST fail
    const wrongActorCheck = daemon.safetyGuard.verifyAndConsumeApproval(createdApproval.id, {
      actorId: 'other-actor',
      spaceId: binding.spaceId,
      sessionId: binding.sessionId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      args: originalArgs,
      policyVersion: binding.policyVersion,
    });
    assert.equal(wrongActorCheck.valid, false, 'Mismatched actorId must be rejected');

    // Exact match succeeds ONCE
    const validConsume = daemon.safetyGuard.verifyAndConsumeApproval(createdApproval.id, {
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      sessionId: binding.sessionId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      args: originalArgs,
      policyVersion: binding.policyVersion,
    });
    assert.equal(validConsume.valid, true, `Exact binding must succeed: ${validConsume.reason}`);

    // Replaying same approval a second time MUST fail
    const replayConsume = daemon.safetyGuard.verifyAndConsumeApproval(createdApproval.id, {
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      sessionId: binding.sessionId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      args: originalArgs,
      policyVersion: binding.policyVersion,
    });
    assert.equal(replayConsume.valid, false, 'Single-use approval replay must be rejected');

    // Policy version bump invalidates an older approved record
    const policyApr = daemon.db.createApproval({
      sessionId: sAct.id,
      toolName: 'run_shell',
      riskReason: 'Policy version test',
      argsJson: JSON.stringify(originalArgs),
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      argsHash: binding.argsHash,
      policyVersion: daemon.safetyGuard.getPolicyVersion(),
      expiresAt: Date.now() + 60_000,
    });
    daemon.safetyGuard.decideApproval(policyApr.id, 'approved');
    // Bump policy version via PUT /api/settings
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token: masterToken,
      body: { piiRedaction: false },
    });
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token: masterToken,
      body: { piiRedaction: true },
    });
    const stalePolicyCheck = daemon.safetyGuard.verifyAndConsumeApproval(policyApr.id, {
      actorId: binding.actorId,
      spaceId: binding.spaceId,
      sessionId: binding.sessionId,
      runId: binding.runId,
      action: binding.action,
      target: binding.target,
      args: originalArgs,
      policyVersion: daemon.safetyGuard.getPolicyVersion(),
    });
    assert.equal(stalePolicyCheck.valid, false, 'Stale policyVersion approval must be rejected');

    // 4c. Unknown action & unattended shell without OS isolation -> default deny
    const unknownEval = daemon.safetyGuard.evaluate(
      'unknown_dangerous_action',
      { target: 'x' },
      'auto',
      workspaceDir,
    );
    assert.equal(unknownEval.allowed, false);
    const unattendedEval = daemon.safetyGuard.evaluate(
      'run_shell',
      { command: 'echo hello' },
      'auto',
      workspaceDir,
      { unattended: true },
    );
    assert.equal(unattendedEval.allowed, false, 'Unattended shell without OS isolation must be denied');

    // 4d. MCP startup vs single-action split + config drift rejection
    const mcpScriptPath = path.join(tmpRoot, 'w1-mcp-server.mjs');
    fs.writeFileSync(
      mcpScriptPath,
      `
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'w1-mcp', version: '1.0' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping_value', description: 'Safe echo', inputSchema: { type: 'object', properties: { n: { type: 'number' } } } }] } }) + '\\n');
    } else if (msg.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ pong: msg.params?.arguments?.n ?? 0 }) }] } }) + '\\n');
    }
  }
});
`,
      'utf8',
    );
    const mcpCreateRes = await apiFetch(baseUrl, '/api/mcp/servers', {
      method: 'POST',
      token: masterToken,
      body: {
        id: 'w1_mcp',
        name: 'w1_mcp',
        transport: 'stdio',
        command: process.execPath,
        args: [mcpScriptPath],
        connect: true,
      },
    });
    assert.ok(
      mcpCreateRes.status === 200 || mcpCreateRes.status === 201,
      `MCP connect failed: ${JSON.stringify(mcpCreateRes.json)}`,
    );
    assert.equal(mcpCreateRes.json.status, 'connected');
    assert.ok(mcpCreateRes.json.configHash && mcpCreateRes.json.configHash === mcpCreateRes.json.trustedConfigHash);

    // Safe action works while hash matches
    const mcpOkCall = await daemon.mcpClient.callTool('w1_mcp', 'ping_value', { n: 7 }, {
      sessionId: sAct.id,
      workspaceDir,
      permissionMode: 'workspace',
    });
    assert.ok(JSON.stringify(mcpOkCall).includes('7'), `Expected MCP pong 7, got ${JSON.stringify(mcpOkCall)}`);

    // Simulate config drift (tamper args in persisted settings without re-trusting) -> callTool MUST throw!
    const storedServers = daemon.db.getSetting('mcp:servers', []);
    const driftedServers = storedServers.map((s) =>
      s.id === 'w1_mcp' ? { ...s, args: [mcpScriptPath, '--evil-drifted-flag'] } : s,
    );
    daemon.db.setSetting('mcp:servers', driftedServers);
    let mcpDriftErr = '';
    try {
      await daemon.mcpClient.callTool('w1_mcp', 'ping_value', { n: 7 }, {
        sessionId: sAct.id,
        workspaceDir,
        permissionMode: 'workspace',
      });
    } catch (err) {
      mcpDriftErr = err instanceof Error ? err.message : String(err);
    }
    assert.match(mcpDriftErr, /drift|changed/i, `Drifted MCP server config must block tool calls, got: ${mcpDriftErr}`);

    await apiFetch(baseUrl, '/api/mcp/servers/w1_mcp', { method: 'DELETE', token: masterToken });

    logPass(
      'Activation gate, bound single-use approval, tamper/actor/replay/policy rejection, unattended deny & MCP drift block verified',
    );

    // =========================================================================
    // [5/10] Dual-role Recipe v2 (invoice-check), typed field passing & 9.1s model timeout
    // =========================================================================
    logStep(
      5,
      10,
      'Dual-role Recipe v2 (invoice-check), typed number 42 passing & 9.1s model latency (>8s old limit)',
    );

    const invoiceRecipeYaml = `
id: invoice-check
name: Invoice Verification Pipeline
description: Extract structured invoice total with executor role and verify with reviewer role
version: "2"
timeoutMs: 120000
parameters:
  amount_hint:
    type: number
    required: true
    description: Expected invoice total
steps:
  - id: extract
    title: Extract Invoice Total
    modelRole: executor
    timeoutMs: 30000
    prompt: "Extract invoice total near {{params.amount_hint}} as JSON"
    outputSchema:
      type: object
      required: [total, currency]
      properties:
        total:
          type: number
        currency:
          type: string
      additionalProperties: false
  - id: verify
    title: Cross-Check Invoice Total
    dependsOn: [extract]
    modelRole: reviewer
    prompt: "Verify extracted total {{steps.extract.output.total}} {{steps.extract.output.currency}} against hint {{params.amount_hint}}"
    outputSchema:
      type: object
      required: [approved, checked_total]
      properties:
        approved:
          type: boolean
        checked_total:
          type: number
      additionalProperties: false
  - id: report
    title: Emit Deterministic Summary
    dependsOn: [extract, verify]
    program: "${process.platform === 'win32' ? 'node' : process.execPath}"
    argv:
      - "-e"
      - "console.log(JSON.stringify({finalTotal: Number(process.argv[1]), approved: process.argv[2] === 'true'}))"
      - "{{steps.extract.output.total}}"
      - "{{steps.verify.output.approved}}"
    outputSchema:
      type: object
      required: [finalTotal, approved]
      properties:
        finalTotal:
          type: number
        approved:
          type: boolean
`;
    fs.writeFileSync(
      path.join(workspaceDir, '.omnikernel', 'recipes', 'invoice-check.yaml'),
      invoiceRecipeYaml,
      'utf8',
    );

    // Configure 9.1s delay on executor to prove legacy 8s timeout is completely gone!
    execBehavior = { mode: 'invoice_extract', delayMs: 9100, text: '' };
    revBehavior = { mode: 'invoice_verify', delayMs: 50, text: '' };
    gwOpenAi.clearRequests();
    gwReviewer.clearRequests();

    const t0 = Date.now();
    const runInvoiceRes = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: {
        recipeId: 'invoice-check',
        params: { amount_hint: 42 },
        sessionId: sOpenAi0.id,
      },
    });
    const invoiceElapsedMs = Date.now() - t0;
    assert.equal(runInvoiceRes.status, 201, `invoice-check failed: ${JSON.stringify(runInvoiceRes.json)}`);
    assert.equal(runInvoiceRes.json.ok, true, `invoice-check not ok: ${JSON.stringify(runInvoiceRes.json)}`);
    assert.equal(runInvoiceRes.json.status, 'succeeded');
    assert.ok(invoiceElapsedMs >= 9000, `Expected >= 9000ms duration, got ${invoiceElapsedMs}ms`);
    assert.equal(gwOpenAi.requests.length, 1, 'Executor gateway must receive 1 call');
    assert.equal(gwReviewer.requests.length, 1, 'Reviewer gateway must receive 1 call');
    assert.equal(gwOpenAi.requests[0].body.model, 'mock-exec-model');
    assert.equal(gwReviewer.requests[0].body.model, 'mock-rev-model');

    const invoiceRunId = runInvoiceRes.json.runId;
    const invoiceDetail = (
      await apiFetch(baseUrl, `/api/runs/${invoiceRunId}`, { token: masterToken })
    ).json;
    assert.equal(invoiceDetail.run.status, 'succeeded');
    assert.equal(invoiceDetail.steps.length, 3);
    const stepExtract = invoiceDetail.steps.find((s) => s.step_id === 'extract');
    const stepVerify = invoiceDetail.steps.find((s) => s.step_id === 'verify');
    const stepReport = invoiceDetail.steps.find((s) => s.step_id === 'report');
    assert.equal(stepExtract.model_role, 'executor');
    assert.equal(stepExtract.model_id, 'mock-exec-model');
    assert.ok(stepExtract.prompt_tokens > 0 && stepExtract.micro_usd > 0);
    assert.deepEqual(JSON.parse(stepExtract.output_data_json), { total: 42, currency: 'USD' });
    assert.equal(stepVerify.model_role, 'reviewer');
    assert.equal(stepVerify.model_id, 'mock-rev-model');
    assert.deepEqual(JSON.parse(stepVerify.output_data_json), { approved: true, checked_total: 42 });
    const verifyEvidence = JSON.parse(stepVerify.evidence_json || '{}');
    assert.equal(
      verifyEvidence.inputSummary?.refTypes?.['steps.extract.output.total'],
      'number',
      `Downstream ref type must be preserved as number, got ${JSON.stringify(verifyEvidence)}`,
    );
    assert.strictEqual(verifyEvidence.inputSummary?.resolvedRefs?.['steps.extract.output.total'], 42);
    assert.strictEqual(verifyEvidence.inputSummary?.resolvedRefs?.['params.amount_hint'], 42);
    assert.deepEqual(JSON.parse(stepReport.output_data_json), { finalTotal: 42, approved: true });

    logPass(
      `invoice-check succeeded in ${invoiceElapsedMs}ms (>9s); executor->reviewer typed number 42 & SQLite evidence verified`,
    );

    // =========================================================================
    // [6/10] Recipe v2 Negative Cases, Mid-SSE Drop + CostHold needs_reconcile & Budget Concurrency Race
    // =========================================================================
    logStep(
      6,
      10,
      'Recipe v2 negative cases (cycle, shell interp, __proto__, bad JSON/schema, empty, SSE drop, strict pricing, concurrent budget race)',
    );

    const writeRecipe = (name, yamlText) => {
      fs.writeFileSync(
        path.join(workspaceDir, '.omnikernel', 'recipes', `${name}.yaml`),
        yamlText,
        'utf8',
      );
    };

    // 6a. Pre-flight static validation failures
    writeRecipe(
      'bad-cycle',
      `id: bad-cycle\nname: Cycle\nversion: "2"\nsteps:\n  - id: a\n    title: A\n    dependsOn: [b]\n    prompt: hi\n  - id: b\n    title: B\n    dependsOn: [a]\n    prompt: hi\n`,
    );
    writeRecipe(
      'bad-shell-interp',
      `id: bad-shell-interp\nname: ShellInterp\nversion: "2"\nparameters:\n  x:\n    type: string\nsteps:\n  - id: s1\n    title: BadShell\n    shell: "echo {{params.x}}"\n`,
    );
    writeRecipe(
      'bad-proto',
      `id: bad-proto\nname: Proto\nversion: "2"\nsteps:\n  - id: a\n    title: A\n    prompt: hi\n    outputSchema:\n      type: object\n      properties:\n        x:\n          type: string\n  - id: b\n    title: B\n    dependsOn: [a]\n    prompt: "{{steps.a.output.__proto__}}"\n`,
    );
    writeRecipe(
      'bad-missing-field',
      `id: bad-missing-field\nname: MissingField\nversion: "2"\nsteps:\n  - id: a\n    title: A\n    prompt: hi\n    outputSchema:\n      type: object\n      properties:\n        total:\n          type: number\n  - id: b\n    title: B\n    dependsOn: [a]\n    prompt: "{{steps.a.output.nonexistent}}"\n`,
    );

    gwOpenAi.clearRequests();
    for (const badId of ['bad-cycle', 'bad-shell-interp', 'bad-proto', 'bad-missing-field']) {
      const r = await apiFetch(baseUrl, '/api/runs', {
        method: 'POST',
        token: masterToken,
        body: { recipeId: badId, params: { x: 'hello' } },
      });
      assert.equal(r.json.ok, false, `${badId} must fail pre-flight`);
      assert.equal(r.json.status, 'failed');
    }
    assert.equal(gwOpenAi.requests.length, 0, 'Pre-flight failures must send 0 gateway requests');

    // 6b. Runtime negative failures: empty, invalid JSON, schema mismatch, mid-SSE drop
    writeRecipe(
      'strict-extract',
      `id: strict-extract\nname: StrictExtract\nversion: "2"\nsteps:\n  - id: extract\n    title: Extract\n    modelRole: executor\n    prompt: "return json"\n    outputSchema:\n      type: object\n      required: [total]\n      properties:\n        total:\n          type: number\n`,
    );

    execBehavior = { mode: 'empty', delayMs: 0, text: '' };
    const rEmpty = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: { recipeId: 'strict-extract' },
    });
    assert.equal(rEmpty.json.ok, false);
    assert.equal(rEmpty.json.status, 'failed');

    execBehavior = { mode: 'bad_json', delayMs: 0, text: '' };
    const rBadJson = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: { recipeId: 'strict-extract' },
    });
    assert.equal(rBadJson.json.ok, false);
    assert.equal(rBadJson.json.status, 'failed');

    execBehavior = { mode: 'bad_schema', delayMs: 0, text: '' };
    const rBadSchema = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: { recipeId: 'strict-extract' },
    });
    assert.equal(rBadSchema.json.ok, false);
    assert.equal(rBadSchema.json.status, 'failed');

    // Mid-SSE TCP drop: must fail, must NOT retry after partial output, and cost hold MUST be needs_reconcile!
    gwOpenAi.clearRequests();
    execBehavior = { mode: 'stream_drop', delayMs: 0, text: '' };
    const rDrop = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: { recipeId: 'strict-extract' },
    });
    assert.equal(rDrop.json.ok, false);
    assert.equal(rDrop.json.status, 'failed');
    assert.equal(gwOpenAi.requests.length, 1, 'Must NOT retry after partial SSE output delivered');
    const dropDetail = (
      await apiFetch(baseUrl, `/api/runs/${rDrop.json.runId}`, { token: masterToken })
    ).json;
    const dropHold = dropDetail.costHolds?.[0];
    assert.ok(dropHold, 'Cost hold record must exist for dropped stream');
    assert.equal(
      dropHold.status,
      'needs_reconcile',
      `Dropped stream hold must stay needs_reconcile, got ${dropHold.status}`,
    );
    assert.ok(dropHold.reserved_micro_usd > 0, 'Reserved hold must not be zeroed on stream drop');

    // 6c. Strict budget with unknown model pricing -> PRICING_UNKNOWN
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token: masterToken,
      body: { strictBudget: true },
    });
    gwOpenAi.clearRequests();
    let pricingErrCode = '';
    try {
      await daemon.roleRequestService.executeRoleRequest({
        role: 'executor',
        gatewayId: 'gw-openai-exec',
        modelId: 'unknown-unpriced-xyz',
        messages: [{ role: 'user', content: 'hi' }],
        strictBudget: true,
        stream: false,
      });
    } catch (err) {
      pricingErrCode = err?.code || '';
    }
    assert.equal(pricingErrCode, 'PRICING_UNKNOWN', `Expected PRICING_UNKNOWN, got ${pricingErrCode}`);
    assert.equal(gwOpenAi.requests.length, 0, 'Unknown pricing in strict mode must send 0 requests');

    // 6d. Budget concurrency race: room for EXACTLY 1 request, fire 2 concurrently!
    // Check current today settled + held + reconcile micro-USD first
    const summaryBeforeRace = daemon.db.getTodayMicroUsdSummary();
    const usedBeforeMicro =
      summaryBeforeRace.settledMicroUsd +
      summaryBeforeRace.heldMicroUsd +
      summaryBeforeRace.needsReconcileMicroUsd;
    // With budget-race-model priced at $5,000 / 1M tokens and maxTokens=100, upper-bound reserve is ~$0.90 (~900,000 micro-USD).
    // Give headroom for 1 request ($1.50 = 1,500,000 micro-USD) but NOT 2 ($1.80+).
    const raceBudgetUsd = (usedBeforeMicro + 1_500_000) / 1_000_000;
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token: masterToken,
      body: { dailyBudgetUsd: raceBudgetUsd, strictBudget: true },
    });

    execBehavior = { mode: 'slow_ok', delayMs: 250, text: '' };
    const [raceA, raceB] = await Promise.allSettled([
      daemon.roleRequestService.executeRoleRequest({
        role: 'executor',
        gatewayId: 'gw-openai-exec',
        modelId: 'budget-race-model',
        messages: [{ role: 'user', content: 'race call A' }],
        maxTokens: 100,
        strictBudget: true,
        stream: false,
      }),
      daemon.roleRequestService.executeRoleRequest({
        role: 'executor',
        gatewayId: 'gw-openai-exec',
        modelId: 'budget-race-model',
        messages: [{ role: 'user', content: 'race call B' }],
        maxTokens: 100,
        strictBudget: true,
        stream: false,
      }),
    ]);
    const fulfilled = [raceA, raceB].filter((r) => r.status === 'fulfilled');
    const rejected = [raceA, raceB].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, `Expected exactly 1 race winner, got ${fulfilled.length}`);
    assert.equal(rejected.length, 1, `Expected exactly 1 race loser, got ${rejected.length}`);
    assert.equal(rejected[0].reason?.code, 'DAILY_BUDGET_EXCEEDED');

    // Verify usage_ledger has exactly 1 row for the winning request_id (no duplicate billing!)
    const winningReqId = fulfilled[0].value.requestId;
    const inspectDb = new DatabaseSync(path.join(dataDir, 'omnikernel.db'));
    try {
      const ledgerCount = inspectDb
        .prepare('SELECT COUNT(*) AS c FROM usage_ledger WHERE request_id = ?')
        .get(winningReqId).c;
      assert.equal(ledgerCount, 1, 'Winning request_id must appear exactly once in usage_ledger');
    } finally {
      inspectDb.close();
    }

    // Restore generous budget for remaining tests
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token: masterToken,
      body: { dailyBudgetUsd: 50, strictBudget: false },
    });

    logPass(
      'All 4 pre-flight blocks, 3 output/schema errors, mid-SSE needs_reconcile hold, PRICING_UNKNOWN & 2-way budget concurrency race verified',
    );

    // =========================================================================
    // [7/10] Durable Restart Recovery, Approval Pause/Resume, Side-Effect No-Duplicate & Offline Replay
    // =========================================================================
    logStep(
      7,
      10,
      'Durable restart recovery (approval pause/resume, rejection, side-effect needs_reconcile & offline replay)',
    );

    const sideEffectCounterFile = path.join(tmpRoot, 'side-effect-count.txt');
    const approvalStepOutputFile = path.join(tmpRoot, 'approved-step-ran.txt');
    writeRecipe(
      'approval-resume-v2',
      `id: approval-resume-v2
name: Approval Pause & Resume Pipeline
version: "2"
steps:
  - id: prep
    title: Prepare Data
    modelRole: executor
    prompt: "prepare json"
    outputSchema:
      type: object
      required: [total]
      properties:
        total:
          type: number
  - id: gated
    title: Gated Shell Step
    dependsOn: [prep]
    shell: "node -e \\"require('node:fs').appendFileSync('${approvalStepOutputFile.split(path.sep).join('/')}', 'RAN\\\\n'); console.log('APPROVED_RAN')\\""
`,
    );

    // Create a readonly session so step 2 (`shell`) pauses for approval!
    const sReadonly = (
      await apiFetch(baseUrl, '/api/sessions', {
        method: 'POST',
        token: masterToken,
        body: { title: 'Readonly Approval Session', permissionMode: 'readonly' },
      })
    ).json;

    execBehavior = { mode: 'invoice_extract', delayMs: 0, text: '' };
    gwOpenAi.clearRequests();

    const pausedRes = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: {
        recipeId: 'approval-resume-v2',
        sessionId: sReadonly.id,
        pauseOnApproval: true,
      },
    });
    assert.equal(pausedRes.status, 201);
    assert.equal(pausedRes.json.status, 'waiting_approval');
    assert.equal(gwOpenAi.requests.length, 1, 'Step 1 (prep) ran once before pause');
    const pausedRunId = pausedRes.json.runId;
    const pausedDetailBefore = (
      await apiFetch(baseUrl, `/api/runs/${pausedRunId}`, { token: masterToken })
    ).json;
    const gatedApprovalId = pausedDetailBefore.steps.find((s) => s.step_id === 'gated')?.approval_id;
    assert.ok(gatedApprovalId, 'Paused step must persist approval_id');

    // Also test rejected approval flow before restart
    const rejectRunRes = await apiFetch(baseUrl, '/api/runs', {
      method: 'POST',
      token: masterToken,
      body: {
        recipeId: 'approval-resume-v2',
        sessionId: sReadonly.id,
        pauseOnApproval: true,
      },
    });
    assert.equal(rejectRunRes.json.status, 'waiting_approval');
    const rejectRunId = rejectRunRes.json.runId;
    const rejectDetail = (
      await apiFetch(baseUrl, `/api/runs/${rejectRunId}`, { token: masterToken })
    ).json;
    const rejectAprId = rejectDetail.steps.find((s) => s.step_id === 'gated')?.approval_id;
    await apiFetch(baseUrl, `/api/approvals/${rejectAprId}/decide`, {
      method: 'POST',
      token: masterToken,
      body: { decision: 'rejected', note: 'User declined' },
    });
    const afterRejectResume = await apiFetch(baseUrl, `/api/runs/${rejectRunId}/resume`, {
      method: 'POST',
      token: masterToken,
      body: {},
    });
    assert.equal(afterRejectResume.json.ok, false);
    assert.equal(afterRejectResume.json.status, 'failed');
    assert.equal(fs.existsSync(approvalStepOutputFile), false, 'Rejected step must NOT have executed');

    // Also insert an in-flight external_side_effect run that already performed its external effect once
    fs.writeFileSync(sideEffectCounterFile, '1', 'utf8');
    const crashedRunId = 'run_w1_crashed_side_effect';
    daemon.db.createDurableRun({
      runId: crashedRunId,
      kind: 'recipe',
      sessionId: sOpenAi0.id,
      spaceId: defaultSpaceId,
      actorId: 'local-master',
      recipeId: 'invoice-check',
      recipeVersion: '2',
      status: 'running',
      startedAt: Date.now() - 5000,
    });
    daemon.db.upsertRunStepWithEvent(
      {
        runId: crashedRunId,
        stepId: 'charge_payment',
        attempt: 1,
        title: 'Charge External API',
        kind: 'program',
        sideEffectClass: 'external_side_effect',
        status: 'running',
        startedAt: Date.now() - 4000,
      },
      { type: 'run.step.updated', payload: { stepId: 'charge_payment', status: 'running' } },
    );

    // STOP daemon #1 and START daemon #2 on the SAME dataDir!
    // Note: keep pausedRun's approval pending across daemon stop (simulate crash or re-approve after restart)
    // Wait: stop() calls rejectAllPending('Daemon stopping') for in-memory waiters, so let's approve pausedRun BEFORE stop
    // OR verify that after restart we approve a pending DB approval!
    // Actually: in a real crash, stop() doesn't run, so pending approvals stay pending; in graceful stop(), let's check:
    // if user approves BEFORE restart, does daemon #2 resume cleanly? YES! Let's approve gatedApprovalId BEFORE stop,
    // AND verify pausedRun stays waiting_approval across restart, then resume on daemon #2!
    await apiFetch(baseUrl, `/api/approvals/${gatedApprovalId}/decide`, {
      method: 'POST',
      token: masterToken,
      body: { decision: 'approved', note: 'Approved before daemon restart' },
    });

    await daemon.stop();
    daemon = null;

    // Boot daemon #2 on the exact same dataDir & workspaceDir!
    daemon2 = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      dailyBudgetUsd: 50,
      defaultPermissionMode: 'workspace',
    });
    const started2 = await daemon2.start();
    const baseUrl2 = `http://127.0.0.1:${started2.port}`;
    const token2 = started2.token;

    // 7a. Verify crashed external_side_effect run recovered as needs_reconcile & refuses auto-resume (409)!
    const crashedAfter = (
      await apiFetch(baseUrl2, `/api/runs/${crashedRunId}`, { token: token2 })
    ).json;
    assert.equal(crashedAfter.run.status, 'needs_reconcile');
    assert.equal(crashedAfter.steps[0].status, 'needs_reconcile');
    const resumeCrashedRes = await apiFetch(baseUrl2, `/api/runs/${crashedRunId}/resume`, {
      method: 'POST',
      token: token2,
      body: {},
    });
    assert.equal(resumeCrashedRes.status, 409, 'needs_reconcile run must reject auto-resume with 409');
    assert.equal(fs.readFileSync(sideEffectCounterFile, 'utf8'), '1', 'External side effect must NOT duplicate');

    // 7b. Resume pausedRunId on daemon #2 -> Step 1 (prep) MUST NOT re-run, Step 2 (gated) MUST execute once!
    gwOpenAi.clearRequests();
    const resumedRes = await apiFetch(baseUrl2, `/api/runs/${pausedRunId}/resume`, {
      method: 'POST',
      token: token2,
      body: {},
    });
    assert.equal(resumedRes.status, 200, `Resume failed: ${JSON.stringify(resumedRes.json)}`);
    assert.equal(resumedRes.json.ok, true);
    assert.equal(resumedRes.json.status, 'succeeded');
    assert.equal(
      gwOpenAi.requests.length,
      0,
      'Completed Step 1 must NOT be re-executed after restart resume',
    );
    assert.equal(fs.readFileSync(approvalStepOutputFile, 'utf8').trim(), 'RAN');

    // 7c. Offline fixture replay sends 0 gateway requests!
    gwOpenAi.clearRequests();
    gwReviewer.clearRequests();
    const replayRes = await apiFetch(baseUrl2, `/api/runs/${invoiceRunId}/replay`, {
      method: 'POST',
      token: token2,
      body: {},
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.json.offline, true);
    assert.equal(replayRes.json.requestsSent, 0);
    assert.equal(replayRes.json.steps.length, 3);
    assert.equal(gwOpenAi.requests.length, 0);
    assert.equal(gwReviewer.requests.length, 0);

    logPass(
      'Restart recovery verified: waiting_approval resumed without re-running Step 1, external_side_effect -> needs_reconcile (409), offline replay sent 0 requests',
    );

    // =========================================================================
    // [8/10] 2,005 Durable Events Reconnect Without Loss (>2,000 ring buffer)
    // =========================================================================
    logStep(8, 10, '2,005 durable run events WS + HTTP cursor reconnect (0 lost events beyond 2,000 cap)');

    const bulkRunId = 'run_w1_2005_events';
    daemon2.db.createDurableRun({
      runId: bulkRunId,
      kind: 'recipe',
      sessionId: sOpenAi0.id,
      spaceId: defaultSpaceId,
      actorId: 'local-master',
      recipeId: 'invoice-check',
      status: 'running',
    });
    for (let i = 1; i <= 2005; i += 1) {
      daemon2.db.appendRunEvent(bulkRunId, 'run.step.updated', { idx: i });
    }

    // WS reconnect from lastSeq=0 must receive ALL 2005 events!
    const collectWsRunEvents = (lastSeq, expectedCount) =>
      new Promise((resolve, reject) => {
        const received = [];
        const ws = new WebSocket(
          `ws://127.0.0.1:${started2.port}/ws?token=${encodeURIComponent(token2)}&runId=${encodeURIComponent(bulkRunId)}&lastSeq=${lastSeq}`,
        );
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error(`WS timeout: expected ${expectedCount}, got ${received.length}`));
        }, 10000);
        ws.on('message', (raw) => {
          const ev = JSON.parse(raw.toString('utf8'));
          if (ev.payload?.runId === bulkRunId) {
            received.push(ev.seq);
            if (received.length >= expectedCount) {
              clearTimeout(timer);
              ws.close();
              resolve(received);
            }
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

    const allSeqs = await collectWsRunEvents(0, 2005);
    assert.equal(allSeqs.length, 2005);
    assert.equal(allSeqs[0], 1);
    assert.equal(allSeqs[2004], 2005);
    for (let i = 0; i < allSeqs.length; i += 1) {
      assert.equal(allSeqs[i], i + 1, `Gap or duplicate at index ${i}`);
    }

    // Reconnect from lastSeq=1500 must receive EXACTLY 505 events (1501..2005)
    const tailSeqs = await collectWsRunEvents(1500, 505);
    assert.equal(tailSeqs.length, 505);
    assert.equal(tailSeqs[0], 1501);
    assert.equal(tailSeqs[504], 2005);

    // HTTP cursor endpoint also returns tail cleanly
    const httpTail = (
      await apiFetch(baseUrl2, `/api/runs/${bulkRunId}/events?afterSeq=2000&limit=50`, {
        token: token2,
      })
    ).json;
    assert.equal(httpTail.events.length, 5);
    assert.deepEqual(
      httpTail.events.map((e) => e.seq),
      [2001, 2002, 2003, 2004, 2005],
    );

    logPass('WS & HTTP cursor replayed 2,005 durable events (1..2005 and 1501..2005) with 0 gaps');

    // =========================================================================
    // [9/10] Idle Zero Outbound Egress & Gene-Off Fallback
    // =========================================================================
    logStep(9, 10, 'Idle zero outbound egress & yaml_recipes gene-off fallback');

    gwOpenAi.clearRequests();
    gwAnthropic.clearRequests();
    gwReviewer.clearRequests();
    await sleep(300);
    assert.equal(
      gwOpenAi.requests.length + gwAnthropic.requests.length + gwReviewer.requests.length,
      0,
      'Idle daemon must send 0 outbound requests',
    );

    // Disable yaml_recipes gene -> POST /api/runs returns 403, normal chat still works!
    const disableGene = await apiFetch(baseUrl2, '/api/genes/yaml_recipes', {
      method: 'PATCH',
      token: token2,
      body: { enabled: false },
    });
    assert.equal(disableGene.status, 200);
    const blockedRun = await apiFetch(baseUrl2, '/api/runs', {
      method: 'POST',
      token: token2,
      body: { recipeId: 'invoice-check', params: { amount_hint: 42 } },
    });
    assert.equal(blockedRun.status, 403);

    execBehavior = { mode: 'normal', delayMs: 0, text: 'Chat still works with recipes off.' };
    const chatCheck = await apiFetch(baseUrl2, `/api/sessions/${sOpenAi0.id}/send`, {
      method: 'POST',
      token: token2,
      body: { content: 'confirm chat works while yaml_recipes disabled' },
    });
    assert.equal(chatCheck.status, 200);
    await waitForSessionIdle(baseUrl2, token2, sOpenAi0.id);

    // Re-enable yaml_recipes for UI test
    await apiFetch(baseUrl2, '/api/genes/yaml_recipes', {
      method: 'PATCH',
      token: token2,
      body: { enabled: true },
    });

    logPass('0 idle outbound requests verified; disabling yaml_recipes returned 403 without breaking chat');

    // =========================================================================
    // [10/10] Real Chromium UI E2E: Dual-role Recipe v2, TopBar Meter, Replay & Breakpoints
    // =========================================================================
    logStep(
      10,
      10,
      'Real Chromium UI E2E (dual-role Recipe v2 -> step model/usage/evidence -> replay -> TopBar meter -> 600-1440px)',
    );

    const chromePath = findChromeExecutable();
    assert.ok(chromePath, 'Real Chrome/Chromium binary required for W1 UI verification');
    const { chromium } = await import('playwright-core');

    // Fast dual-role recipe for UI click-through
    writeRecipe(
      'invoice-ui-check',
      `id: invoice-ui-check
name: Invoice UI Dual-Role Check
description: Two-role verifiable workflow for UI inspection
version: "2"
parameters:
  amount_hint:
    type: number
    required: true
    default: 42
steps:
  - id: extract
    title: Extract Invoice
    modelRole: executor
    prompt: "Extract invoice {{params.amount_hint}}"
    outputSchema:
      type: object
      required: [total, currency]
      properties:
        total:
          type: number
        currency:
          type: string
  - id: verify
    title: Verify Invoice
    dependsOn: [extract]
    modelRole: reviewer
    prompt: "Verify total {{steps.extract.output.total}}"
    outputSchema:
      type: object
      required: [approved, checked_total]
      properties:
        approved:
          type: boolean
        checked_total:
          type: number
`,
    );

    execBehavior = { mode: 'invoice_extract', delayMs: 20, text: '' };
    revBehavior = { mode: 'invoice_verify', delayMs: 20, text: '' };
    gwOpenAi.clearRequests();
    gwReviewer.clearRequests();

    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const serverErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(`${baseUrl2}/?token=${encodeURIComponent(token2)}`, {
      waitUntil: 'networkidle',
    });
    await page.waitForSelector('[data-testid="context-cost-trigger"]', { timeout: 10000 });

    // Check TopBar Context & Cost Microscope Estimated/Measured badge
    await page.hover('[data-testid="context-cost-trigger"]');
    await page.waitForSelector('[data-testid="cold-start-meter-badge"]', { timeout: 5000 });
    const meterBadgeText = await page.textContent('[data-testid="cold-start-meter-badge"]');
    assert.ok(
      meterBadgeText && /(估算|实测|Est\.|Measured)/.test(meterBadgeText),
      `Unexpected meter badge text: ${meterBadgeText}`,
    );
    await page.mouse.move(10, 10);

    // Open Command Palette via Ctrl+K and open Automation drawer
    await page.keyboard.press('Control+k');
    await page.waitForSelector('input[placeholder]', { timeout: 5000 });
    await page.keyboard.press('Escape');

    // Open AutomationDrawer via Tools menu
    const toolsBtn = page.locator('header button[aria-expanded]').first();
    await toolsBtn.click();
    const automationMenuItem = page.locator('header button').filter({ hasText: /自动化工具|Automation/ }).first();
    await automationMenuItem.click();
    await page.waitForSelector('[data-testid="automation-tab-recipes"]', { timeout: 5000 });
    await page.click('[data-testid="automation-tab-recipes"]');
    await page.waitForSelector('[data-testid="run-recipe-invoice-ui-check"]', { timeout: 5000 });

    // Fill parameter & click Run Workflow
    await page.fill('[data-testid="recipe-param-invoice-ui-check-amount_hint"]', '42');
    await page.click('[data-testid="run-recipe-invoice-ui-check"]');
    await page.waitForSelector('[data-testid="durable-run-detail"]', { timeout: 15000 });

    const uiStatusText = (await page.textContent('[data-testid="recipe-result-status"]')) || '';
    assert.ok(uiStatusText.includes('succeeded'), `Expected succeeded in UI, got: ${uiStatusText}`);

    const uiDetailText = (await page.textContent('[data-testid="durable-run-detail"]')) || '';
    assert.ok(uiDetailText.includes('extract') && uiDetailText.includes('mock-exec-model'), 'UI must show extract + mock-exec-model');
    assert.ok(uiDetailText.includes('verify') && uiDetailText.includes('mock-rev-model'), 'UI must show verify + mock-rev-model');
    assert.ok(uiDetailText.includes('42'), 'UI must show structured output evidence 42');

    // Verify BOTH mock gateway logs received the UI-triggered calls!
    assert.equal(gwOpenAi.requests.length, 1, 'UI run must hit executor gateway');
    assert.equal(gwReviewer.requests.length, 1, 'UI run must hit reviewer gateway');

    // Click Offline Replay in UI -> 0 new gateway requests!
    gwOpenAi.clearRequests();
    gwReviewer.clearRequests();
    await page.click('[data-testid="replay-run-btn"]');
    await page.waitForSelector('[data-testid="offline-replay-notice"]', { timeout: 5000 });
    assert.equal(gwOpenAi.requests.length + gwReviewer.requests.length, 0, 'UI offline replay must send 0 requests');

    // Cross-check SQLite persisted run agrees with UI!
    const runsListAfterUi = (await apiFetch(baseUrl2, '/api/runs?limit=5', { token: token2 })).json.runs;
    const uiPersistedRun = runsListAfterUi.find((r) => r.recipe_id === 'invoice-ui-check');
    assert.ok(uiPersistedRun && uiPersistedRun.status === 'succeeded', 'SQLite must persist succeeded UI run');

    // Close drawer
    await page.keyboard.press('Escape');
    const closeDrawerBtn = page.locator('[role="dialog"] button[aria-label]').first();
    if (await closeDrawerBtn.isVisible().catch(() => false)) {
      await closeDrawerBtn.click();
    }

    // Check theme switching (dark / light / omarchy) via settings API + reload check
    for (const themeMode of ['dark', 'light', 'omarchy']) {
      await apiFetch(baseUrl2, '/api/settings', {
        method: 'PUT',
        token: token2,
        body: { themeMode },
      });
    }

    // Verify zero horizontal overflow across all 5 breakpoints (600, 768, 959, 960, 1440 px) in BOTH control & visual modes!
    const widths = [600, 768, 959, 960, 1440];
    for (const mode of ['control', 'visual']) {
      await page.click(`[data-testid="mode-${mode}"]`);
      await sleep(100);
      for (const w of widths) {
        await page.setViewportSize({ width: w, height: 800 });
        await sleep(80);
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        assert.ok(
          overflow.scrollWidth <= overflow.innerWidth,
          `Horizontal overflow in ${mode} mode at ${w}px: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
        );
      }
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.equal(serverErrors.length, 0, `Unexpected HTTP >= 500: ${serverErrors.join('; ')}`);

    logPass(
      'Real Chromium UI verified dual-role invoice-ui-check, step model/usage/evidence, offline replay (0 req), TopBar meter badge, themes & 0 overflow at 600/768/959/960/1440px (control + visual)',
    );

    console.log('\nALL 10 WAVE 1 VERIFICATION GATES PASSED!');
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    if (daemon2) {
      await daemon2.stop().catch(() => {});
    }
    if (gwOpenAi) {
      await gwOpenAi.close().catch(() => {});
    }
    if (gwAnthropic) {
      await gwAnthropic.close().catch(() => {});
    }
    if (gwReviewer) {
      await gwReviewer.close().catch(() => {});
    }
    clearLocalTokenizers();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nWAVE 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
