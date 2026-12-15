#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 6 End-to-End Verification Suite (`verify-wave6.mjs`)
 *
 * Tests against the real compiled Daemon (`dist/daemon.mjs`), real SQLite,
 * local mock OpenAI / LM Studio / Ollama HTTP servers, and real Chromium:
 * 1. Cold-start budget (<1,400 tokens, lazy=0, /honest off = 0 token tax), bundle <1.50 MiB, Auth 401 & Mobile 403 RBAC
 * 2. /honest [on|off|status|<question>] & /strict alias, tool-error/empty/truncated [STRICT_HONESTY_SIGNAL], defaultStrictHonesty
 * 3. Repo Symbol Map (Pack 12): same-name disambiguation, cross-file references, rename + unsaved overlays, LSP off honest degradation
 * 4. Local Model Residency & Idle TTL (Pack 22): hidden plain 8317, 2x load reuse, external instance 403 protection, TTL sweep ownership isolation
 * 5. Real Chromium UI check: /honest chip, FileExplorer Symbols jump, upgraded Settings Center across 600/960/1440px (0 overflow) & reload persistence
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
const MAX_BUNDLE_BYTES = 1_572_864; // 1.50 MiB hard ceiling

const RENDERED_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const BANNED_PHASE_RE = /\bPhase\s*[123]\b/i;
const BANNED_BRANDS_RE =
  /\b(?:Pi|Amp|Msty|Codex|Orca|Goose|Devin|OpenCode)\b|Antigravity|ChatWise|Claude Code|SEP-1865|Monitor Judge/;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(step, total, title) {
  console.log(`\n[${step}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chrome/Chromium binary found for Wave 6 UI verification.');
}

async function apiJson(baseUrl, urlPath, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

async function getAssistantCount(baseUrl, token, sessionId) {
  const res = await apiJson(baseUrl, `/api/sessions/${sessionId}/tree`, { token });
  if (res.status !== 200 || !Array.isArray(res.json?.nodes)) return 0;
  return res.json.nodes.filter((n) => n.role === 'assistant').length;
}

async function waitForSessionIdle(baseUrl, token, sessionId, prevAssistantCount = 0, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [sessList, treeRes] = await Promise.all([
      apiJson(baseUrl, '/api/sessions', { token }),
      apiJson(baseUrl, `/api/sessions/${sessionId}/tree`, { token }),
    ]);
    const sessions = Array.isArray(sessList.json) ? sessList.json : sessList.json?.sessions || [];
    const sess = sessions.find((s) => s.id === sessionId);
    const assistantCount = Array.isArray(treeRes.json?.nodes)
      ? treeRes.json.nodes.filter((n) => n.role === 'assistant').length
      : 0;
    if (sess && sess.status !== 'running' && assistantCount > prevAssistantCount) {
      return treeRes.json;
    }
    await sleep(80);
  }
  throw new Error(`Timed out waiting for session ${sessionId} turn completion (prev=${prevAssistantCount})`);
}

function startMockOpenAIServer() {
  const capturedRequests = [];
  let mode = 'simple_reply';
  let toolStep = 0;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-honest-model', object: 'model' }] }));
      return;
    }

    if (req.url === '/v1/chat/completions') {
      capturedRequests.push(body);
      const isStream = Boolean(body.stream);
      let replyText = 'Mock verified reply.';
      let toolCalls = null;

      if (mode === 'trigger_read_error' && toolStep === 0) {
        toolStep = 1;
        toolCalls = [
          {
            id: 'call_honest_err_1',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: JSON.stringify({ path: 'definitely-missing-file-w6.ts' }),
            },
          },
        ];
      } else if (mode === 'trigger_read_error' && toolStep === 1) {
        toolStep = 2;
        replyText =
          '【无法完成 / 检索缺失】\n目标文件 definitely-missing-file-w6.ts 不存在。\n【已尝试路径】\nread_file(definitely-missing-file-w6.ts)\n【需要你协助】\n请提供正确路径。';
      } else if (mode === 'trigger_empty_search' && toolStep === 0) {
        toolStep = 1;
        toolCalls = [
          {
            id: 'call_honest_empty_1',
            type: 'function',
            function: {
              name: 'tool_search',
              arguments: JSON.stringify({ query: 'zzz_nonexistent_capability_xyz_999' }),
            },
          },
        ];
      } else if (mode === 'trigger_empty_search' && toolStep === 1) {
        toolStep = 2;
        replyText = '【无法完成 / 检索缺失】未找到匹配工具。';
      }

      if (isStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
        if (toolCalls) {
          const tc = toolCalls[0];
          const chunk = {
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: tc.id,
                      type: 'function',
                      function: { name: tc.function.name, arguments: tc.function.arguments },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 110, completion_tokens: 30, total_tokens: 140 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: toolCalls
                ? { role: 'assistant', content: '', tool_calls: toolCalls }
                : { role: 'assistant', content: replyText },
              finish_reason: toolCalls ? 'tool_calls' : 'stop',
            },
          ],
          usage: { prompt_tokens: 110, completion_tokens: 30, total_tokens: 140 },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        capturedRequests,
        setMode(nextMode) {
          mode = nextMode;
          toolStep = 0;
        },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function startMockLmStudioServer() {
  const loaded = new Map([
    [
      'ext-llama-8b',
      { id: 'ext-llama-8b', state: 'loaded', instance_id: 'ext-inst-1', ttl: 3600 },
    ],
  ]);
  const loadCalls = [];
  const unloadCalls = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    if (req.method === 'GET' && req.url === '/api/v0/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: Array.from(loaded.values()) }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/v0/models/load') {
      const modelId = String(body.model || '');
      loadCalls.push(body);
      const inst = {
        id: modelId,
        state: 'loaded',
        instance_id: `lms-inst-${loadCalls.length}`,
        ttl: Number(body.ttl || 3600),
      };
      loaded.set(modelId, inst);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, instance_id: inst.instance_id, model: modelId }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/v0/models/unload') {
      const modelId = String(body.model || '');
      unloadCalls.push(body);
      loaded.delete(modelId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, unloaded: modelId }));
      return;
    }

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: Array.from(loaded.keys()).map((id) => ({ id })) }));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        loaded,
        loadCalls,
        unloadCalls,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function startMockOllamaServer() {
  const running = new Map([
    ['ext-qwen-7b', { name: 'ext-qwen-7b', model: 'ext-qwen-7b', expires_at: new Date(Date.now() + 3600_000).toISOString() }],
  ]);
  const generateCalls = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    if (req.method === 'GET' && req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: Array.from(running.values()) }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate') {
      generateCalls.push(body);
      const modelId = String(body.model || '');
      if (body.keep_alive === 0 || body.keep_alive === '0' || body.keep_alive === '0s') {
        running.delete(modelId);
      } else {
        running.set(modelId, {
          name: modelId,
          model: modelId,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: modelId, done: true }));
      return;
    }

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: Array.from(running.keys()).map((id) => ({ id })) }));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        running,
        generateCalls,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function runVerification() {
  assert.ok(fs.existsSync(DIST_DAEMON_PATH), 'dist/daemon.mjs missing; run npm run build first');
  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w6-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });

  // Multi-file TypeScript fixture with same-name symbols (`parseConfig`) and cross-file references (`AlphaStore`)
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'alpha.ts'),
    [
      'export interface AlphaConfig {',
      '  endpoint: string;',
      '}',
      '',
      'export class AlphaStore {',
      '  private items: string[] = [];',
      '  add(v: string): void {',
      '    this.items.push(v);',
      '  }',
      '}',
      '',
      'export function parseConfig(raw: string): AlphaConfig {',
      '  return { endpoint: raw.trim() };',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'beta.ts'),
    [
      "import { AlphaStore } from './alpha';",
      '',
      'export function parseConfig(filePath: string): { path: string } {',
      '  return { path: filePath };',
      '}',
      '',
      'export function runBeta(store: AlphaStore): string {',
      "  store.add('ok');",
      "  return parseConfig('beta.json').path;",
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const mockOpenAI = await startMockOpenAIServer();
  const mockLms = await startMockLmStudioServer();
  const mockOllama = await startMockOllamaServer();

  const daemon = createDaemonServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    workspaceDir,
  });

  let browser = null;
  const TOTAL_STEPS = 5;

  try {
    const { port, token } = await daemon.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // =========================================================================
    // [1/5] Bundle Ceiling, Cold-Start Zero Token Tax, Lazy Genes, Auth & RBAC
    // =========================================================================
    logStep(1, TOTAL_STEPS, 'Checking bundle size, cold-start budget (<1,400, /honest=0 tax), and 401/403 RBAC');

    const bundleSize = fs.statSync(DIST_DAEMON_PATH).size;
    assert.ok(
      bundleSize < MAX_BUNDLE_BYTES,
      `dist/daemon.mjs (${bundleSize} bytes) exceeded 1.50 MiB (${MAX_BUNDLE_BYTES})`,
    );
    logPass(`dist/daemon.mjs size = ${bundleSize} bytes (${(bundleSize / 1024 / 1024).toFixed(2)} MiB < 1.50 MiB)`);

    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200);
    assert.ok(
      coldRes.json.totalTokens < 1400,
      `Cold start exceeded 1400: ${coldRes.json.totalTokens}`,
    );
    assert.equal(coldRes.json.lazyToolsTokens, 0, 'Lazy tools must cost 0 cold-start tokens');
    logPass(`Cold-start budget = ${coldRes.json.totalTokens}/1400 tokens (lazy=0)`);

    const genesRes = await apiJson(baseUrl, '/api/genes', { token });
    assert.equal(genesRes.status, 200);
    const repoMapGene = genesRes.json.genes.find((g) => g.id === 'repo_map');
    const ttlGene = genesRes.json.genes.find((g) => g.id === 'local_model_lifecycle');
    assert.ok(repoMapGene && repoMapGene.lazy && repoMapGene.tokenCost === 0, 'repo_map must be lazy 0-token');
    assert.ok(ttlGene && ttlGene.lazy && ttlGene.tokenCost === 0, 'local_model_lifecycle must be lazy 0-token');

    // Unauthenticated 401 checks
    for (const p of ['/api/repo-map', '/api/gateways/local-models/status']) {
      const r = await apiJson(baseUrl, p);
      assert.equal(r.status, 401, `Expected 401 without token on ${p}`);
    }

    // Mobile pairing token 403 checks
    const pairRes = await apiJson(baseUrl, '/api/mobile/pairing', { token });
    assert.equal(pairRes.status, 200);
    const mobileToken = new URL(pairRes.json.url).searchParams.get('token');
    assert.ok(mobileToken, 'Missing mobile pairing token');
    for (const [m, p] of [
      ['GET', '/api/repo-map'],
      ['POST', '/api/repo-map/query'],
      ['GET', '/api/gateways/local-models/status'],
      ['POST', '/api/gateways/local-models/evict'],
    ]) {
      const r = await apiJson(baseUrl, p, {
        method: m,
        token: mobileToken,
        body: m === 'POST' ? {} : undefined,
      });
      assert.equal(r.status, 403, `Expected 403 for mobile token on ${m} ${p}, got ${r.status}`);
    }
    logPass('Auth 401 & Mobile 403 RBAC enforced on all Wave 6 routes');

    // =========================================================================
    // [2/5] /honest & /strict Commands + Code-Level [STRICT_HONESTY_SIGNAL]
    // =========================================================================
    logStep(2, TOTAL_STEPS, 'Testing /honest, /strict alias, tool-error/empty STRICT_HONESTY_SIGNAL, and defaultStrictHonesty');

    // Configure gateway pointing to mockOpenAI
    const saveGwRes = await apiJson(baseUrl, '/api/gateways', {
      method: 'PUT',
      token,
      body: {
        gateways: [
          {
            id: 'mock-openai',
            name: 'Mock OpenAI',
            baseUrl: mockOpenAI.baseUrl,
            protocol: 'openai',
            apiKeys: ['sk-test-w6'],
            enabled: true,
            ttlProvider: 'none',
            models: ['mock-honest-model'],
          },
        ],
      },
    });
    assert.equal(saveGwRes.status, 200);
    await apiJson(baseUrl, '/api/routing', {
      method: 'PUT',
      token,
      body: { chat: { gatewayId: 'mock-openai', modelId: 'mock-honest-model' } },
    });

    const createSessRes = await apiJson(baseUrl, '/api/sessions', {
      method: 'POST',
      token,
      body: { title: 'Honest Mode Session', modelId: 'mock-honest-model' },
    });
    assert.equal(createSessRes.status, 201);
    const s1 = createSessRes.json.id;

    // Default off
    const h0 = await apiJson(baseUrl, `/api/sessions/${s1}/honest`, { token });
    assert.equal(h0.status, 200);
    assert.equal(h0.json.strictHonesty, false);

    // /honest status
    const stRes = await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: '/honest status' },
    });
    assert.equal(stRes.status, 200);
    assert.equal(stRes.json.strictHonesty, false);

    // /honest on
    const onRes = await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: '/honest on' },
    });
    assert.equal(onRes.status, 200);
    assert.equal(onRes.json.strictHonesty, true);

    const h1 = await apiJson(baseUrl, `/api/sessions/${s1}/honest`, { token });
    assert.equal(h1.json.strictHonesty, true);

    // Trigger tool error -> assert STRICT_HONESTY_SIGNAL appended to tool result
    mockOpenAI.capturedRequests.length = 0;
    mockOpenAI.setMode('trigger_read_error');
    const prevA1 = await getAssistantCount(baseUrl, token, s1);
    const errTurnRes = await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: 'Read definitely-missing-file-w6.ts please' },
    });
    assert.equal(errTurnRes.status, 200);
    await waitForSessionIdle(baseUrl, token, s1, prevA1);

    assert.ok(mockOpenAI.capturedRequests.length >= 2, 'Expected 2 LLM turns (tool call + final answer)');
    const firstSysMsg = mockOpenAI.capturedRequests[0].messages.find((m) => m.role === 'system');
    assert.ok(
      firstSysMsg && firstSysMsg.content.includes('【无法完成 / 检索缺失】'),
      'System prompt must include STRICT_HONESTY_PROTOCOL when /honest is ON',
    );
    const secondToolMsg = mockOpenAI.capturedRequests[1].messages.find((m) => m.role === 'tool');
    assert.ok(
      secondToolMsg && secondToolMsg.content.includes('[STRICT_HONESTY_SIGNAL'),
      `Tool failure must inject [STRICT_HONESTY_SIGNAL], got: ${secondToolMsg?.content}`,
    );
    assert.ok(
      secondToolMsg.content.includes('tool_error'),
      `Expected tool_error reason in signal: ${secondToolMsg.content}`,
    );
    logPass('Tool error with /honest ON injected [STRICT_HONESTY_SIGNAL reasons=tool_error]');

    // Trigger empty search -> assert STRICT_HONESTY_SIGNAL injected
    mockOpenAI.capturedRequests.length = 0;
    mockOpenAI.setMode('trigger_empty_search');
    const prevA2 = await getAssistantCount(baseUrl, token, s1);
    await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: 'Search nonexistent tool' },
    });
    await waitForSessionIdle(baseUrl, token, s1, prevA2);
    const emptyToolMsg = mockOpenAI.capturedRequests[1]?.messages?.find((m) => m.role === 'tool');
    assert.ok(
      emptyToolMsg && emptyToolMsg.content.includes('[STRICT_HONESTY_SIGNAL'),
      `Empty search result must inject [STRICT_HONESTY_SIGNAL], got: ${emptyToolMsg?.content}`,
    );
    logPass('Empty retrieval result with /honest ON injected [STRICT_HONESTY_SIGNAL]');

    // Alias /strict off -> turns OFF
    const offRes = await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: '/strict off' },
    });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.json.strictHonesty, false);

    // Normal turn while OFF -> zero honesty protocol injected
    mockOpenAI.capturedRequests.length = 0;
    mockOpenAI.setMode('simple_reply');
    const prevA3 = await getAssistantCount(baseUrl, token, s1);
    await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: 'Normal question without honest mode' },
    });
    await waitForSessionIdle(baseUrl, token, s1, prevA3);
    const offSysMsg = mockOpenAI.capturedRequests[0]?.messages?.find((m) => m.role === 'system');
    assert.ok(
      offSysMsg && !offSysMsg.content.includes('【无法完成 / 检索缺失】'),
      'System prompt must NOT include STRICT_HONESTY_PROTOCOL when /honest is OFF (0 token tax)',
    );

    // Single-turn `/honest <question>` -> active ONLY for this turn, session remains OFF
    mockOpenAI.capturedRequests.length = 0;
    mockOpenAI.setMode('simple_reply');
    const prevA4 = await getAssistantCount(baseUrl, token, s1);
    await apiJson(baseUrl, `/api/sessions/${s1}/send`, {
      method: 'POST',
      token,
      body: { content: '/honest Check if nonexistent API exists' },
    });
    await waitForSessionIdle(baseUrl, token, s1, prevA4);
    const singleSys = mockOpenAI.capturedRequests[0]?.messages?.find((m) => m.role === 'system');
    assert.ok(
      singleSys && singleSys.content.includes('【无法完成 / 检索缺失】'),
      'Single-turn /honest <question> must inject STRICT_HONESTY_PROTOCOL for that turn',
    );
    const afterSingle = await apiJson(baseUrl, `/api/sessions/${s1}/honest`, { token });
    assert.equal(afterSingle.json.strictHonesty, false, 'Single-turn /honest must NOT mutate session default');

    // Settings defaultStrictHonesty -> inherited by new sessions
    await apiJson(baseUrl, '/api/settings', {
      method: 'PUT',
      token,
      body: { defaultStrictHonesty: true },
    });
    const s2Res = await apiJson(baseUrl, '/api/sessions', {
      method: 'POST',
      token,
      body: { title: 'Default Honest Inherited Session' },
    });
    const s2Honest = await apiJson(baseUrl, `/api/sessions/${s2Res.json.id}/honest`, { token });
    assert.equal(s2Honest.json.strictHonesty, true, 'New session must inherit defaultStrictHonesty=true');
    await apiJson(baseUrl, '/api/settings', {
      method: 'PUT',
      token,
      body: { defaultStrictHonesty: false },
    });
    logPass('/honest on/off/status/<question>, /strict alias, and defaultStrictHonesty verified');

    // =========================================================================
    // [3/5] Repo Symbol Map (Pack 12): Same-name, Refs, Rename/Overlay & Honest Fallback
    // =========================================================================
    logStep(3, TOTAL_STEPS, 'Testing Repo Symbol Map (same-name symbols, refs, unsaved rename, LSP off degradation)');

    const mapLsp = await apiJson(baseUrl, '/api/repo-map/query', {
      method: 'POST',
      token,
      body: { sessionId: s1, query: 'parseConfig', tokenBudget: 2000 },
    });
    assert.equal(mapLsp.status, 200);
    assert.equal(mapLsp.json.engine, 'lsp_ast', `Expected lsp_ast, got ${mapLsp.json.engine}`);
    assert.equal(mapLsp.json.degraded, false);
    assert.equal(mapLsp.json.callGraphAvailable, true);
    const parseSymbols = mapLsp.json.symbols.filter((s) => s.name === 'parseConfig');
    assert.equal(parseSymbols.length, 2, 'Expected both same-name parseConfig symbols');
    assert.notEqual(
      parseSymbols[0].disambiguatedLabel,
      parseSymbols[1].disambiguatedLabel,
      'Same-name symbols must be disambiguated',
    );
    const alphaStore = mapLsp.json.symbols.find((s) => s.name === 'AlphaStore');
    assert.ok(alphaStore && alphaStore.referenceCount >= 1, 'AlphaStore must track cross-file reference from beta.ts');
    logPass(
      `LSP AST map: ${parseSymbols.map((s) => s.disambiguatedLabel).join(' & ')}, AlphaStore refs=${alphaStore.referenceCount}`,
    );

    // Unsaved overlay + symbol rename
    const mapOverlay = await apiJson(baseUrl, '/api/repo-map/query', {
      method: 'POST',
      token,
      body: {
        sessionId: s1,
        query: 'parseConfigRenamed',
        unsavedOverlays: {
          'src/alpha.ts':
            'export class AlphaStore {}\nexport function parseConfigRenamed(raw: string) { return raw; }\n',
        },
      },
    });
    assert.equal(mapOverlay.status, 200);
    const renamedSym = mapOverlay.json.symbols.find((s) => s.name === 'parseConfigRenamed');
    assert.ok(renamedSym && renamedSym.unsavedOverlay === true, 'Unsaved renamed symbol must appear with unsavedOverlay=true');
    assert.ok(
      !mapOverlay.json.symbols.some((s) => s.filePath === 'src/alpha.ts' && s.name === 'parseConfig'),
      'Replaced symbol in unsaved overlay should not linger',
    );
    logPass('Unsaved overlay & symbol rename reflected cleanly');

    // Disable lsp_ondemand -> honest degradation
    await apiJson(baseUrl, '/api/genes/lsp_ondemand', {
      method: 'PATCH',
      token,
      body: { enabled: false },
    });
    const mapDegraded = await apiJson(baseUrl, '/api/repo-map/query', {
      method: 'POST',
      token,
      body: { sessionId: s1, query: 'parseConfig' },
    });
    assert.equal(mapDegraded.status, 200);
    assert.equal(mapDegraded.json.engine, 'regex_fallback');
    assert.equal(mapDegraded.json.degraded, true, 'Must honestly mark degraded=true when LSP disabled');
    assert.equal(mapDegraded.json.callGraphAvailable, false, 'Must NOT fake call graph when LSP disabled');
    assert.ok(
      mapDegraded.json.symbols.filter((s) => s.name === 'parseConfig').length === 2,
      'Regex fallback must still surface both parseConfig symbols & paths',
    );
    await apiJson(baseUrl, '/api/genes/lsp_ondemand', {
      method: 'PATCH',
      token,
      body: { enabled: true },
    });
    logPass('LSP disabled -> honest regex_fallback (degraded=true, callGraphAvailable=false)');

    // =========================================================================
    // [4/5] Local Model Residency & Idle TTL (Pack 22)
    // =========================================================================
    logStep(4, TOTAL_STEPS, 'Testing Local Model Residency & Idle TTL (reuse, external protection, hidden 8317)');

    await apiJson(baseUrl, '/api/gateways', {
      method: 'PUT',
      token,
      body: {
        gateways: [
          {
            id: 'plain-8317',
            name: 'Plain 8317 Gateway',
            baseUrl: 'http://127.0.0.1:8317/v1',
            protocol: 'openai',
            apiKeys: ['sk-plain'],
            enabled: true,
            ttlProvider: 'none',
          },
          {
            id: 'mock-lms',
            name: 'Mock LM Studio',
            baseUrl: mockLms.baseUrl,
            protocol: 'openai',
            apiKeys: ['lm-studio'],
            enabled: true,
            ttlProvider: 'lmstudio',
            defaultTtlSeconds: 60,
          },
          {
            id: 'mock-ollama',
            name: 'Mock Ollama',
            baseUrl: mockOllama.baseUrl,
            protocol: 'openai',
            apiKeys: ['ollama'],
            enabled: true,
            ttlProvider: 'ollama',
            defaultTtlSeconds: 60,
          },
        ],
      },
    });

    const ttlStatus0 = await apiJson(baseUrl, '/api/gateways/local-models/status', { token });
    assert.equal(ttlStatus0.status, 200);
    assert.ok(
      ttlStatus0.json.hiddenUnsupportedGatewayIds.includes('plain-8317'),
      'Plain 8317 gateway must be hidden from residency control',
    );
    assert.ok(
      !ttlStatus0.json.supportedGateways.some((g) => g.gatewayId === 'plain-8317'),
      'Plain 8317 must NOT appear in supportedGateways',
    );
    const lmsView0 = ttlStatus0.json.supportedGateways.find((g) => g.gatewayId === 'mock-lms');
    assert.ok(lmsView0 && lmsView0.reachable);
    const extInst = lmsView0.instances.find((i) => i.modelId === 'ext-llama-8b');
    assert.ok(extInst && extInst.owner === 'external', 'Pre-loaded LM Studio model must be marked owner=external');

    // First load -> creates OmniKernel-owned instance
    const baseNow = Date.now();
    const load1 = await apiJson(baseUrl, '/api/gateways/local-models/load', {
      method: 'POST',
      token,
      body: { gatewayId: 'mock-lms', modelId: 'omni-coder-7b', ttlSeconds: 30, nowMs: baseNow },
    });
    assert.equal(load1.status, 200);
    assert.equal(load1.json.reused, false);
    assert.equal(load1.json.instance.loadCount, 1);
    assert.equal(mockLms.loadCalls.length, 1);

    // Second load -> reuses SAME instance without reloading
    const load2 = await apiJson(baseUrl, '/api/gateways/local-models/load', {
      method: 'POST',
      token,
      body: { gatewayId: 'mock-lms', modelId: 'omni-coder-7b', ttlSeconds: 30, nowMs: baseNow + 5000 },
    });
    assert.equal(load2.status, 200);
    assert.equal(load2.json.reused, true, 'Second request must reuse already-loaded OmniKernel instance');
    assert.equal(load2.json.instance.loadCount, 1);
    assert.ok(load2.json.instance.reuseCount >= 1);
    assert.equal(mockLms.loadCalls.length, 1, 'Upstream /load must NOT be called again when reusing');
    logPass('Two consecutive requests reused same local model instance (loadCalls=1, reuseCount=1)');

    // Attempt to evict external instance -> MUST return 403 EXTERNAL_INSTANCE_PROTECTED
    const extEvict = await apiJson(baseUrl, '/api/gateways/local-models/evict', {
      method: 'POST',
      token,
      body: { gatewayId: 'mock-lms', modelId: 'ext-llama-8b' },
    });
    assert.equal(extEvict.status, 403, `Expected 403 when evicting external model, got ${extEvict.status}`);
    assert.equal(extEvict.json.code, 'EXTERNAL_INSTANCE_PROTECTED');
    assert.equal(mockLms.unloadCalls.length, 0, 'External model must NEVER receive unload');

    // Sweep after TTL expires -> evicts ONLY owned model, preserves external instances
    const sweepRes = await apiJson(baseUrl, '/api/gateways/local-models/sweep', {
      method: 'POST',
      token,
      body: { nowMs: baseNow + 60_000 },
    });
    assert.equal(sweepRes.status, 200);
    assert.ok(
      sweepRes.json.evictedKeys.includes('mock-lms::omni-coder-7b'),
      `Expected omni-coder-7b to be evicted, got ${JSON.stringify(sweepRes.json)}`,
    );
    assert.ok(
      sweepRes.json.skippedExternalCount >= 2,
      `Expected >=2 external instances preserved, got ${JSON.stringify(sweepRes.json)}`,
    );
    assert.ok(
      mockLms.loaded.has('ext-llama-8b'),
      'External LM Studio instance ext-llama-8b MUST remain loaded after TTL sweep',
    );
    assert.ok(
      mockOllama.running.has('ext-qwen-7b'),
      'External Ollama instance ext-qwen-7b MUST remain loaded after TTL sweep',
    );
    assert.ok(!mockLms.loaded.has('omni-coder-7b'), 'Owned omni-coder-7b must be unloaded upstream');
    logPass('TTL sweep evicted ONLY OmniKernel-owned instance and preserved all external instances');

    // Re-load omni-coder-7b so Settings UI has both owned & external instances to display
    await apiJson(baseUrl, '/api/gateways/local-models/load', {
      method: 'POST',
      token,
      body: { gatewayId: 'mock-lms', modelId: 'omni-coder-7b', ttlSeconds: 180 },
    });

    // =========================================================================
    // [5/5] Real Chromium Check: /honest chip, Symbols Jump, Unified Settings (600/960/1440px)
    // =========================================================================
    logStep(5, TOTAL_STEPS, 'Running real Chromium verification on /honest chip, FileExplorer Symbols & Unified Settings (600–1440px)');

    const chromePath = findChromeBinary();
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/?token=${token}`, { waitUntil: 'domcontentloaded' });

    // 5a. /honest chip visible & single-row composer toolbar at 1440px
    const honestChip = page.locator('[data-testid="honest-mode-chip"]');
    await honestChip.waitFor({ state: 'visible', timeout: 8000 });
    const toolbarSpread = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="composer-toolbar"]');
      if (!bar) return 999;
      const children = Array.from(bar.querySelectorAll('button, select')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const tops = children.map((el) => el.getBoundingClientRect().top);
      return tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
    });
    assert.ok(toolbarSpread <= 12, `Composer toolbar wrapped onto multiple rows at 1440px (spread=${toolbarSpread}px)`);
    await honestChip.click();
    await sleep(250);
    assert.equal(await honestChip.getAttribute('aria-pressed'), 'true', 'Honest chip should toggle aria-pressed=true');
    logPass(`Composer /honest chip toggles cleanly & toolbar stays 1 row (spread=${toolbarSpread.toFixed(1)}px)`);

    // 5b. Open Settings and check Local Models panel + Capabilities + Safety across 600 / 960 / 1440px
    const settingsBtn = page.locator('header button[title*="设置"], header button[title*="Settings"]').first();
    await settingsBtn.click();
    await page.locator('[data-settings-panel="providers"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-testid="local-models-residency-panel"]').waitFor({ state: 'visible', timeout: 5000 });
    const residencyText = await page.locator('[data-testid="local-models-residency-panel"]').innerText();
    assert.ok(residencyText.includes('Mock LM Studio'), 'Residency panel should show Mock LM Studio');
    assert.ok(!residencyText.includes('Plain 8317'), 'Residency panel must NOT show Plain 8317');

    // Check zero overflow & clean text across 600px, 960px, 1440px on providers, capabilities, safety
    for (const width of [600, 960, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await sleep(100);
      for (const tabId of ['providers', 'capabilities', 'safety']) {
        await page.locator(`[data-settings-tab="${tabId}"]`).click();
        await page.locator(`[data-settings-panel="${tabId}"]`).waitFor({ state: 'visible', timeout: 4000 });
        const check = await page.evaluate(() => {
          const dlg = document.querySelector('[role="dialog"]');
          const text = dlg ? dlg.innerText : document.body.innerText;
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            dlgOverflow: dlg ? dlg.scrollWidth - dlg.clientWidth : 0,
            text,
          };
        });
        assert.ok(
          check.docOverflow <= 2 && check.dlgOverflow <= 2,
          `Horizontal overflow on Settings tab=${tabId} at ${width}px (doc=${check.docOverflow}, dlg=${check.dlgOverflow})`,
        );
        assert.ok(!RENDERED_EMOJI_RE.test(check.text), `Emoji found in Settings tab=${tabId}`);
        assert.ok(!BANNED_PHASE_RE.test(check.text), `Banned Phase text found in Settings tab=${tabId}`);
        assert.ok(!BANNED_BRANDS_RE.test(check.text), `Banned brand found in Settings tab=${tabId}`);
      }
    }
    logPass('Upgraded Settings Center passed 600px / 960px / 1440px zero-overflow & clean copy audit');

    // 5c. Configure Capabilities & Safety settings, save, reload, and verify persistence!
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.locator('[data-settings-tab="capabilities"]').click();
    await page.locator('[data-testid="settings-doc-parser-mode"]').selectOption('local_cli');
    await page.locator('[data-testid="settings-doc-parser-cli"]').fill('/usr/local/bin/docling-w6');
    await page.locator('[data-testid="settings-doc-parser-sha256"]').fill('a'.repeat(64));
    await page.locator('[data-testid="settings-web-search-mode"]').selectOption('searxng');
    await page.locator('[data-testid="settings-searxng-url"]').fill('http://127.0.0.1:8088');
    await page.locator('[data-testid="settings-web-allowed-domains"]').fill('docs.python.org, developer.mozilla.org');
    await page.locator('[data-testid="settings-voice-provider"]').selectOption('whisper_cpp');

    await page.locator('[data-settings-tab="safety"]').click();
    await page.locator('[data-testid="permission-presets-guide"]').waitFor({ state: 'visible', timeout: 4000 });
    await page.locator('[data-testid="settings-default-honest-toggle"]').check();
    await page.locator('[data-testid="settings-strict-budget-toggle"]').check();

    await page.locator('[role="dialog"] button[type="submit"]').click();
    await page.locator('[role="dialog"]').waitFor({ state: 'hidden', timeout: 6000 });

    // Reload page and confirm persistence
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="honest-mode-chip"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('header button[title*="设置"], header button[title*="Settings"]').first().click();
    await page.locator('[data-settings-tab="capabilities"]').click();
    assert.equal(await page.locator('[data-testid="settings-doc-parser-mode"]').inputValue(), 'local_cli');
    assert.equal(await page.locator('[data-testid="settings-doc-parser-cli"]').inputValue(), '/usr/local/bin/docling-w6');
    assert.equal(await page.locator('[data-testid="settings-web-search-mode"]').inputValue(), 'searxng');
    assert.equal(await page.locator('[data-testid="settings-searxng-url"]').inputValue(), 'http://127.0.0.1:8088');
    assert.equal(await page.locator('[data-testid="settings-voice-provider"]').inputValue(), 'whisper_cpp');

    await page.locator('[data-settings-tab="safety"]').click();
    assert.equal(await page.locator('[data-testid="settings-default-honest-toggle"]').isChecked(), true);
    assert.equal(await page.locator('[data-testid="settings-strict-budget-toggle"]').isChecked(), true);
    await page.locator('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="Close"]').first().click();
    logPass('All Capabilities & Safety settings persisted cleanly across full browser reload');

    // 5d. FileExplorer Symbols tab & jump-to-line highlight (unconditional)
    const filesTab = page.locator('[data-inspector-tab="files"]').first();
    if (!(await filesTab.isVisible())) {
      await page.keyboard.press('Alt+3');
    }
    await filesTab.waitFor({ state: 'visible', timeout: 5000 });
    await filesTab.click();
    await page.locator('[data-testid="explorer-mode-symbols"]').click();
    await page.locator('[data-testid="repo-symbols-list"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('[data-testid="repo-symbol-item"]').first().click();
    await page.locator('[data-testid="highlighted-code-line"]').waitFor({ state: 'visible', timeout: 6000 });
    logPass('FileExplorer Symbols list loaded and jumped to highlighted symbol line');

    assert.equal(pageErrors.length, 0, `Unexpected browser page errors: ${pageErrors.join('; ')}`);
    console.log('\n=============================================================');
    console.log('ALL WAVE 6 VERIFICATION CHECKS PASSED');
    console.log('=============================================================');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await daemon.stop().catch(() => {});
    await mockOpenAI.close().catch(() => {});
    await mockLms.close().catch(() => {});
    await mockOllama.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error('\nWAVE 6 VERIFICATION FAILED:', err);
  process.exit(1);
});
