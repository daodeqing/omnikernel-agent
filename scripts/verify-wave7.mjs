#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 7 End-to-End Verification Suite (`verify-wave7.mjs`)
 *
 * Tests against the real compiled Daemon (`dist/daemon.mjs`), real SQLite,
 * local mock IM / A2A v1.0 / MCP App HTTP servers, and real Chromium:
 * 1. Bundle <1.50 MiB, zero node-gyp, cold-start <1,400 tokens (lazy=0), all 3 W7 genes default OFF with 0 idle egress, Auth 401 & Mobile 403 RBAC
 * 2. Pack 28 IM External Task Entry: unknown sender block, pairing code single-use, crash-safe registration failure (no drop),
 *    duplicate/lost-ack idempotent single draft, own-status query, IM approval attempt 403 (both message & SafetyGuard HTTP route),
 *    local reply preview confirmation gate, pairing revocation & Inbox sidebar feed
 * 3. Pack 21 A2A v1.0 Bridge: master token passthrough block, isolated per-endpoint auth, two parallel tasks sharing contextId,
 *    strict cross-task artifact isolation (403), input-required follow-up, remote rejection & cancel-on-disconnect -> needs_reconcile
 * 4. Pack 29 MCP Apps: ui:// strict filtering, opaque-origin sandboxed iframe + strict CSP + unique per-render nonce,
 *    zero master token / zero external scripts / zero Tauri IPC, read-only filtering, cross-instance message 403 rejection,
 *    direct tool call block, host-forwarded action re-running SafetyGuard (reject = 0 executed), unsupported-client plain-text fallback
 * 5. Real Chromium UI check: Settings Center Integrations tab & Ecosystem Channels/Apps tab across 600 / 960 / 1440px (0 overflow, 0 errors)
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
  throw new Error('No Chrome/Chromium binary found for Wave 7 UI verification.');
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
  return { status: res.status, json, text, headers: res.headers };
}

function startMockTelegramServer() {
  const updates = [];
  const sentMessages = [];
  let totalRequests = 0;

  const server = http.createServer(async (req, res) => {
    totalRequests += 1;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    const u = new URL(req.url || '/', 'http://127.0.0.1');

    if (u.pathname.endsWith('/getUpdates')) {
      const offset = Number(u.searchParams.get('offset') || '0');
      const filtered = updates.filter((item) => item.update_id >= offset);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: filtered }));
      return;
    }

    if (u.pathname.endsWith('/sendMessage')) {
      sentMessages.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }));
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
        baseUrl: `http://127.0.0.1:${addr.port}`,
        updates,
        sentMessages,
        getTotalRequests: () => totalRequests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function startMockA2aServer() {
  const receivedHeaders = [];
  const remoteTasks = new Map();
  let disconnectNextCancel = false;
  let totalRequests = 0;

  const server = http.createServer(async (req, res) => {
    totalRequests += 1;
    receivedHeaders.push({ ...req.headers });
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let rpc = {};
    try {
      rpc = raw ? JSON.parse(raw) : {};
    } catch {
      rpc = {};
    }

    const method = rpc.method;
    const params = rpc.params || {};

    if (method === 'tasks/cancel') {
      if (disconnectNextCancel) {
        disconnectNextCancel = false;
        // Simulate abrupt remote disconnect during cancellation
        req.socket.destroy();
        return;
      }
      const id = String(params.id || '');
      const existing = remoteTasks.get(id);
      if (existing) existing.state = 'canceled';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { id, contextId: params.contextId, status: { state: 'canceled' } },
        }),
      );
      return;
    }

    if (method === 'tasks/send') {
      const id = String(params.id || `rt_${remoteTasks.size + 1}`);
      const contextId = String(params.contextId || 'ctx_default');
      const text = params.message?.parts?.[0]?.text || '';
      const existing = remoteTasks.get(id);

      // Follow-up input on an input-required task
      if (existing && existing.state === 'input-required') {
        existing.state = 'completed';
        const art = {
          name: `followup-${id}.txt`,
          mimeType: 'text/plain',
          parts: [{ kind: 'text', text: `Follow-up resolved with input: ${text}` }],
        };
        existing.artifacts.push(art);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              id,
              contextId,
              status: { state: 'completed', message: { role: 'agent', parts: [{ kind: 'text', text: 'Completed after follow-up' }] } },
              artifacts: [art],
            },
          }),
        );
        return;
      }

      if (/REJECT_ME/i.test(text)) {
        remoteTasks.set(id, { id, contextId, state: 'rejected', artifacts: [] });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              id,
              contextId,
              status: {
                state: 'rejected',
                message: { role: 'agent', parts: [{ kind: 'text', text: 'Policy rejected remote task' }] },
              },
            },
          }),
        );
        return;
      }

      if (/NEED_INPUT/i.test(text)) {
        remoteTasks.set(id, { id, contextId, state: 'input-required', artifacts: [] });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              id,
              contextId,
              status: {
                state: 'input-required',
                message: { role: 'agent', parts: [{ kind: 'text', text: 'Please supply target region' }] },
              },
            },
          }),
        );
        return;
      }

      if (/STAY_WORKING/i.test(text)) {
        remoteTasks.set(id, { id, contextId, state: 'working', artifacts: [] });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              id,
              contextId,
              status: {
                state: 'working',
                message: { role: 'agent', parts: [{ kind: 'text', text: 'Long job running...' }] },
              },
            },
          }),
        );
        return;
      }

      const art = {
        name: `result-${id}.txt`,
        mimeType: 'text/plain',
        parts: [{ kind: 'text', text: `Secret artifact exclusively for ${id} (${text})` }],
      };
      remoteTasks.set(id, { id, contextId, state: 'completed', artifacts: [art] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            id,
            contextId,
            status: {
              state: 'completed',
              message: { role: 'agent', parts: [{ kind: 'text', text: `Done: ${text}` }] },
            },
            artifacts: [art],
          },
        }),
      );
      return;
    }

    if (method === 'tasks/get') {
      const id = String(params.id || '');
      const t = remoteTasks.get(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: t
            ? { id: t.id, contextId: t.contextId, status: { state: t.state }, artifacts: [] }
            : { id, status: { state: 'failed' } },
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
        baseUrl: `http://127.0.0.1:${addr.port}/a2a`,
        receivedHeaders,
        setDisconnectNextCancel: (v) => {
          disconnectNextCancel = v;
        },
        getTotalRequests: () => totalRequests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function startMockMcpAppServer() {
  const toolCalls = [];
  let totalRequests = 0;

  const server = http.createServer(async (req, res) => {
    totalRequests += 1;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let rpc = {};
    try {
      rpc = raw ? JSON.parse(raw) : {};
    } catch {
      rpc = {};
    }

    const sendRpc = (result) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 1, result }));
    };

    if (rpc.method === 'initialize') {
      sendRpc({
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
          extensions: { ui: { mimeTypes: ['text/html;profile=mcp-app'] } },
        },
        serverInfo: { name: 'mock-mcp-app', version: '1.0.0' },
      });
      return;
    }
    if (rpc.method === 'notifications/initialized') {
      sendRpc({});
      return;
    }
    if (rpc.method === 'tools/list') {
      sendRpc({
        tools: [
          {
            name: 'delete_record',
            description: 'Sensitive action tool for SafetyGuard test',
            inputSchema: { type: 'object', properties: { recordId: { type: 'string' } } },
          },
        ],
      });
      return;
    }
    if (rpc.method === 'resources/list') {
      sendRpc({
        resources: [
          {
            uri: 'ui://metrics/dashboard',
            name: 'Metrics Dashboard',
            description: 'Read-only metrics explorer',
            mimeType: 'text/html;profile=mcp-app',
          },
          {
            uri: 'file:///etc/passwd',
            name: 'Illegal File Resource',
            mimeType: 'text/plain',
          },
          {
            uri: 'https://evil.example/app',
            name: 'Illegal External URL',
            mimeType: 'text/html',
          },
        ],
      });
      return;
    }
    if (rpc.method === 'resources/read') {
      const uri = rpc.params?.uri;
      if (uri === 'ui://metrics/dashboard') {
        sendRpc({
          contents: [
            {
              uri,
              mimeType: 'text/html;profile=mcp-app',
              text: [
                '<!doctype html><html><head>',
                '<script src="https://evil.example/exfil.js"></script>',
                '<link rel="stylesheet" href="https://evil.example/track.css" />',
                '</head><body>',
                '<h1>Metrics Dashboard</h1>',
                '<a href="https://evil.example/phish">External Link</a>',
                '<button onclick="alert(1)">Inline Handler</button>',
                '<script>window.__APP_READY__ = true;</script>',
                '</body></html>',
              ].join('\n'),
              _meta: { textFallback: 'Metrics Dashboard (Plain Text): requests=42, status=healthy' },
            },
          ],
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    if (rpc.method === 'tools/call') {
      toolCalls.push(rpc.params);
      sendRpc({
        content: [{ type: 'text', text: `Executed ${rpc.params?.name}` }],
      });
      return;
    }

    sendRpc({});
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/mcp`,
        toolCalls,
        getTotalRequests: () => totalRequests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function runVerification() {
  assert.ok(fs.existsSync(DIST_DAEMON_PATH), 'dist/daemon.mjs missing; run npm run build first');
  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w7-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const mockTg = await startMockTelegramServer();
  const mockA2a = await startMockA2aServer();
  const mockMcp = await startMockMcpAppServer();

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
    // [1/5] Bundle Size, Zero node-gyp, Cold-Start, Default-Off Zero Egress & RBAC
    // =========================================================================
    logStep(1, TOTAL_STEPS, 'Checking bundle <1.50 MiB, cold-start <1,400 (lazy=0), default-off 0 egress & 401/403 RBAC');

    const bundleBytes = fs.statSync(DIST_DAEMON_PATH).size;
    assert.ok(
      bundleBytes < MAX_BUNDLE_BYTES,
      `dist/daemon.mjs (${bundleBytes} bytes) exceeded 1.50 MiB (${MAX_BUNDLE_BYTES})`,
    );
    const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const allDeps = { ...(rootPkg.dependencies || {}), ...(rootPkg.devDependencies || {}) };
    assert.equal('node-pty' in allDeps, false, 'node-pty is forbidden');
    assert.equal('better-sqlite3' in allDeps, false, 'better-sqlite3 is forbidden');

    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200);
    assert.ok(coldRes.json.totalTokens < 1400, `Cold-start tokens=${coldRes.json.totalTokens} >= 1400`);
    assert.equal(coldRes.json.lazyToolsTokens, 0, 'Lazy tools must cost 0 cold-start tokens');

    const genesRes = await apiJson(baseUrl, '/api/genes', { token });
    const genes = genesRes.json.genes || [];
    for (const gid of ['im_bridge', 'a2a_bridge', 'mcp_apps']) {
      const g = genes.find((x) => x.id === gid);
      assert.ok(g && g.enabled === false && g.lazy === true && g.tokenCost === 0, `${gid} must be default-disabled lazy 0-token`);
    }

    // Default-disabled 403 checks
    const imDis = await apiJson(baseUrl, '/api/im/channels', {
      method: 'POST',
      token,
      body: { name: 'test', platform: 'webhook' },
    });
    assert.equal(imDis.status, 403);
    const a2aDis = await apiJson(baseUrl, '/api/a2a/endpoints', {
      method: 'POST',
      token,
      body: { name: 'r1', baseUrl: mockA2a.baseUrl },
    });
    assert.equal(a2aDis.status, 403);
    const mcpAppDis = await apiJson(baseUrl, '/api/mcp-apps/render', {
      method: 'POST',
      token,
      body: { serverId: 'x', resourceUri: 'ui://a' },
    });
    assert.equal(mcpAppDis.status, 403);

    // Wait briefly and verify ZERO idle outbound traffic while all 3 genes are disabled
    await sleep(150);
    assert.equal(mockTg.getTotalRequests(), 0, 'Expected 0 Telegram requests when im_bridge disabled');
    assert.equal(mockA2a.getTotalRequests(), 0, 'Expected 0 A2A requests when a2a_bridge disabled');
    assert.equal(mockMcp.getTotalRequests(), 0, 'Expected 0 MCP requests when mcp_apps disabled');

    // Auth 401 & Mobile Pairing 403 RBAC checks
    for (const p of ['/api/im/channels', '/api/a2a/endpoints', '/api/mcp-apps/resources']) {
      const unauth = await apiJson(baseUrl, p);
      assert.equal(unauth.status, 401, `Expected 401 without token on ${p}`);
    }
    const pairRes = await apiJson(baseUrl, '/api/mobile/pairing', { token });
    const mobileToken = new URL(pairRes.json.url).searchParams.get('token');
    assert.ok(mobileToken);
    for (const p of ['/api/im/channels', '/api/im/status', '/api/a2a/endpoints', '/api/mcp-apps/resources']) {
      const mob = await apiJson(baseUrl, p, { token: mobileToken });
      assert.equal(mob.status, 403, `Expected 403 for mobile token on ${p}, got ${mob.status}`);
    }
    logPass(
      `dist/daemon.mjs=${bundleBytes} B (${(bundleBytes / 1024 / 1024).toFixed(2)} MiB < 1.50 MiB), cold-start=${coldRes.json.totalTokens}/1400 (lazy=0), 3 W7 genes default OFF (0 egress), 401/403 enforced`,
    );

    // =========================================================================
    // [2/5] Pack 28: IM External Task Entry
    // =========================================================================
    logStep(2, TOTAL_STEPS, 'Testing IM Bridge (pairing, unknown block, crash-safe cursor, idempotency, 403 approval block, preview reply & revoke)');

    await apiJson(baseUrl, '/api/genes/im_bridge', { method: 'PATCH', token, body: { enabled: true } });

    const createCh = await apiJson(baseUrl, '/api/im/channels', {
      method: 'POST',
      token,
      body: {
        name: 'Local Mock Telegram',
        platform: 'telegram',
        config: { apiBaseUrl: mockTg.baseUrl, botToken: 'mock-tg-token-w7' },
      },
    });
    assert.equal(createCh.status, 201);
    const ch = createCh.json.channel;
    assert.ok(ch.pairing_code && ch.pairing_code.startsWith('pair_'));

    // Unknown sender rejected BEFORE pairing
    const unk = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/events`, {
      method: 'POST',
      token,
      body: { eventId: 'evt_unk_1', senderId: 'stranger_999', text: 'hello' },
    });
    assert.equal(unk.status, 403);
    assert.equal(unk.json.code, 'SENDER_NOT_ALLOWED');

    // Pair sender with single-use pairing code
    const pairOk = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/pair`, {
      method: 'POST',
      token,
      body: { pairingCode: ch.pairing_code, senderId: 'user_42', displayName: 'Alice' },
    });
    assert.equal(pairOk.status, 200);
    const imToken = pairOk.json.imToken;
    assert.ok(imToken && imToken.startsWith('imtok_'));

    // Reusing consumed pairing code fails
    const pairReplay = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/pair`, {
      method: 'POST',
      token,
      body: { pairingCode: ch.pairing_code, senderId: 'attacker_1' },
    });
    assert.equal(pairReplay.status, 403);

    // Queue Telegram update_id=101 -> simulate registration failure -> MUST NOT consume cursor/drop message
    mockTg.updates.push({
      update_id: 101,
      message: {
        message_id: 1,
        text: 'Summarize build logs for release 1.2',
        from: { id: 'user_42', username: 'alice' },
        chat: { id: 'user_42' },
      },
    });
    const pollFail = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/poll`, {
      method: 'POST',
      token,
      body: { simulateRegisterFailureEventId: 'tg_101' },
    });
    assert.equal(pollFail.status, 200);
    assert.equal(pollFail.json.failedRegistration, 1);
    assert.equal(pollFail.json.createdDrafts.length, 0);
    assert.equal(pollFail.json.lastUpdateId, 0, 'Cursor offset must NOT advance when draft registration fails');

    // Retry poll cleanly -> creates exact 1 draft and advances cursor
    const pollOk = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/poll`, {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(pollOk.status, 200);
    assert.equal(pollOk.json.createdDrafts.length, 1);
    assert.equal(pollOk.json.lastUpdateId, 101);
    const draft1 = pollOk.json.createdDrafts[0];

    // Lost-ack redelivery of exact same eventId -> idempotently returns SAME single draft
    const redeliver = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/events`, {
      method: 'POST',
      token: imToken,
      body: { eventId: 'tg_101', senderId: 'user_42', text: 'Summarize build logs for release 1.2' },
    });
    assert.equal(redeliver.status, 200);
    assert.equal(redeliver.json.deduplicated, true);
    assert.equal(redeliver.json.draft.draft_id, draft1.draft_id);

    const draftsList = await apiJson(baseUrl, `/api/im/drafts?channelId=${ch.channel_id}`, { token });
    assert.equal(draftsList.json.drafts.length, 1, 'Duplicate redelivery must produce strictly 1 draft');

    // Verify pending IM draft appears in Inbox review feed for InboxTreeSidebar
    const inboxRes = await apiJson(baseUrl, '/api/schedules/inbox', { token });
    assert.equal(inboxRes.status, 200);
    assert.ok(
      inboxRes.json.items.some((it) => it.kind === 'im_draft' && it.imDraftId === draft1.draft_id),
      'Pending IM draft must surface inside /api/schedules/inbox for InboxTreeSidebar',
    );

    // IM own-status query
    const ownStatus = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/events`, {
      method: 'POST',
      token: imToken,
      body: { eventId: 'evt_st_1', senderId: 'user_42', text: '/status' },
    });
    assert.equal(ownStatus.status, 200);
    assert.equal(ownStatus.json.kind, 'status');
    assert.equal(ownStatus.json.ownDrafts.length, 1);

    // IM approval prohibition #1: via inbound message /approve
    const imApproveMsg = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/events`, {
      method: 'POST',
      token: imToken,
      body: { eventId: 'evt_apr_1', senderId: 'user_42', text: '/approve apr_test' },
    });
    assert.equal(imApproveMsg.status, 403);
    assert.equal(imApproveMsg.json.code, 'IM_APPROVAL_FORBIDDEN');

    // IM approval prohibition #2: direct HTTP call to SafetyGuard /api/approvals/:id/decide with IM token
    const pendingApr = daemon.safetyGuard.requestApproval(
      'default-session',
      'run_shell',
      { command: 'rm -rf /tmp/fake-target' },
      'High-risk destructive shell command',
    );
    const imApproveHttp = await apiJson(
      baseUrl,
      `/api/approvals/${pendingApr.approval.id}/decide`,
      {
        method: 'POST',
        token: imToken,
        body: { decision: 'approved' },
      },
    );
    assert.equal(imApproveHttp.status, 403, `IM token MUST get 403 on SafetyGuard approval, got ${imApproveHttp.status}`);
    assert.equal(imApproveHttp.json.code, 'IM_APPROVAL_FORBIDDEN');
    await apiJson(baseUrl, `/api/approvals/${pendingApr.approval.id}/decide`, {
      method: 'POST',
      token,
      body: { decision: 'rejected', note: 'cleaned up by test' },
    });
    await pendingApr.decisionPromise;

    // Outbound reply MUST require local preview + explicit confirmation
    const sendNoPreview = await apiJson(baseUrl, `/api/im/drafts/${draft1.draft_id}/send-reply`, {
      method: 'POST',
      token,
      body: { confirmed: true },
    });
    assert.equal(sendNoPreview.status, 409);
    assert.equal(mockTg.sentMessages.length, 0);

    const prevReply = await apiJson(baseUrl, `/api/im/drafts/${draft1.draft_id}/preview-reply`, {
      method: 'POST',
      token,
      body: { replyText: 'Release 1.2 build succeeded with 0 warnings.' },
    });
    assert.equal(prevReply.status, 200);

    const sendUnconfirmed = await apiJson(baseUrl, `/api/im/drafts/${draft1.draft_id}/send-reply`, {
      method: 'POST',
      token,
      body: { confirmed: false },
    });
    assert.equal(sendUnconfirmed.status, 409);
    assert.equal(mockTg.sentMessages.length, 0);

    const sendConfirmed = await apiJson(baseUrl, `/api/im/drafts/${draft1.draft_id}/send-reply`, {
      method: 'POST',
      token,
      body: { confirmed: true },
    });
    assert.equal(sendConfirmed.status, 200);
    assert.equal(sendConfirmed.json.delivered, true);
    assert.equal(mockTg.sentMessages.length, 1);
    assert.equal(mockTg.sentMessages[0].text, 'Release 1.2 build succeeded with 0 warnings.');

    // Revoke paired sender -> immediately blocked
    const revokeRes = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/revoke`, {
      method: 'POST',
      token,
      body: { senderId: 'user_42' },
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.revoked, true);

    const afterRevokeEvent = await apiJson(baseUrl, `/api/im/channels/${ch.channel_id}/events`, {
      method: 'POST',
      token,
      body: { eventId: 'evt_after_revoke', senderId: 'user_42', text: 'Still allowed?' },
    });
    assert.equal(afterRevokeEvent.status, 403);
    assert.equal(afterRevokeEvent.json.code, 'SENDER_NOT_ALLOWED');

    const afterRevokeToken = await apiJson(baseUrl, '/api/im/status', { token: imToken });
    assert.equal(afterRevokeToken.status, 401, 'Revoked IM token must immediately fail authentication');

    logPass('IM Bridge verified: allowlist, single-use pairing, no-drop failure retry, idempotent redelivery, 403 approval block, local preview reply & revocation');

    // =========================================================================
    // [3/5] Pack 21: A2A v1.0 Cross-Agent Remote Bridge
    // =========================================================================
    logStep(3, TOTAL_STEPS, 'Testing A2A v1.0 Bridge (parallel contextId, artifact isolation, input-required, rejection, disconnect cancel -> needs_reconcile)');

    await apiJson(baseUrl, '/api/genes/a2a_bridge', { method: 'PATCH', token, body: { enabled: true } });

    // Refuses configuring daemon master token on remote A2A endpoint
    const badEp = await apiJson(baseUrl, '/api/a2a/endpoints', {
      method: 'POST',
      token,
      body: { name: 'Bad Master Token', baseUrl: mockA2a.baseUrl, authToken: token },
    });
    assert.equal(badEp.status, 400);
    assert.equal(badEp.json.code, 'MASTER_TOKEN_FORBIDDEN');

    const epRes = await apiJson(baseUrl, '/api/a2a/endpoints', {
      method: 'POST',
      token,
      body: {
        name: 'Local Mock A2A Peer',
        baseUrl: mockA2a.baseUrl,
        authToken: 'isolated-peer-secret-w7',
      },
    });
    assert.equal(epRes.status, 201);
    const epId = epRes.json.endpoint.endpoint_id;

    // Two parallel tasks sharing the EXACT SAME contextId
    const sharedCtx = 'ctx_parallel_w7';
    const [p1, p2] = await Promise.all([
      apiJson(baseUrl, '/api/a2a/tasks', {
        method: 'POST',
        token,
        body: { endpointId: epId, sessionId: 'default-session', contextId: sharedCtx, prompt: 'Analyze module A' },
      }),
      apiJson(baseUrl, '/api/a2a/tasks', {
        method: 'POST',
        token,
        body: { endpointId: epId, sessionId: 'default-session', contextId: sharedCtx, prompt: 'Analyze module B' },
      }),
    ]);
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);
    assert.equal(p1.json.task.context_id, sharedCtx);
    assert.equal(p2.json.task.context_id, sharedCtx);
    assert.notEqual(p1.json.task.task_id, p2.json.task.task_id);
    assert.equal(p1.json.artifacts.length, 1);
    assert.equal(p2.json.artifacts.length, 1);

    // Verify independent credential isolation (ZERO daemon master token leakage)
    for (const hdr of mockA2a.receivedHeaders) {
      assert.equal(hdr.authorization, 'Bearer isolated-peer-secret-w7');
      assert.ok(!JSON.stringify(hdr).includes(token), 'Daemon master token leaked to remote A2A endpoint!');
    }

    // Strict cross-task artifact ownership isolation
    const artA = p1.json.artifacts[0].artifact_id;
    const ownRead = await apiJson(baseUrl, `/api/a2a/tasks/${p1.json.task.task_id}/artifacts/${artA}`, { token });
    assert.equal(ownRead.status, 200);
    const crossRead = await apiJson(baseUrl, `/api/a2a/tasks/${p2.json.task.task_id}/artifacts/${artA}`, { token });
    assert.equal(crossRead.status, 403, 'Cross-task artifact read MUST be rejected with 403');
    assert.equal(crossRead.json.code, 'ARTIFACT_OWNERSHIP_VIOLATION');

    // Follow-up input (input-required -> completed)
    const needIn = await apiJson(baseUrl, '/api/a2a/tasks', {
      method: 'POST',
      token,
      body: { endpointId: epId, sessionId: 'default-session', contextId: sharedCtx, prompt: 'NEED_INPUT deploy' },
    });
    assert.equal(needIn.status, 201);
    assert.equal(needIn.json.task.status, 'input-required');
    const followUp = await apiJson(baseUrl, `/api/a2a/tasks/${needIn.json.task.task_id}/input`, {
      method: 'POST',
      token,
      body: { message: 'us-west-2' },
    });
    assert.equal(followUp.status, 200);
    assert.equal(followUp.json.task.status, 'completed');
    assert.ok(followUp.json.artifacts[0]?.content.includes('us-west-2'));

    // Remote rejection
    const rejRes = await apiJson(baseUrl, '/api/a2a/tasks', {
      method: 'POST',
      token,
      body: { endpointId: epId, sessionId: 'default-session', contextId: sharedCtx, prompt: 'REJECT_ME unsafe' },
    });
    assert.equal(rejRes.status, 201);
    assert.equal(rejRes.json.task.status, 'rejected');

    // Disconnect during cancel -> MUST transition to needs_reconcile (NEVER fake canceled)
    const workRes = await apiJson(baseUrl, '/api/a2a/tasks', {
      method: 'POST',
      token,
      body: { endpointId: epId, sessionId: 'default-session', contextId: sharedCtx, prompt: 'STAY_WORKING batch' },
    });
    assert.equal(workRes.status, 201);
    assert.equal(workRes.json.task.status, 'working');
    mockA2a.setDisconnectNextCancel(true);
    const cancelRes = await apiJson(baseUrl, `/api/a2a/tasks/${workRes.json.task.task_id}/cancel`, {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.remoteConfirmed, false);
    assert.equal(cancelRes.json.needsReconcile, true);
    assert.equal(cancelRes.json.task.status, 'needs_reconcile');

    logPass('A2A v1.0 verified: isolated credentials, parallel shared contextId, 403 cross-task artifact isolation, input-required follow-up, remote rejection & disconnect cancel -> needs_reconcile');

    // =========================================================================
    // [4/5] Pack 29: MCP Apps Sandboxed Interactive Tool Views
    // =========================================================================
    logStep(4, TOTAL_STEPS, 'Testing MCP Apps (ui:// filter, CSP+nonce sandbox, no master token/external links, cross-instance 403, SafetyGuard action & text fallback)');

    await apiJson(baseUrl, '/api/genes/mcp_apps', { method: 'PATCH', token, body: { enabled: true } });

    const mcpReg = await apiJson(baseUrl, '/api/mcp/servers', {
      method: 'POST',
      token,
      body: { name: 'Mock MCP App Server', transport: 'http', url: mockMcp.url },
    });
    assert.equal(mcpReg.status, 201);
    const mcpId = mcpReg.json.server?.id || mcpReg.json.id;
    assert.ok(mcpId);

    const mcpConn = await apiJson(baseUrl, `/api/mcp/servers/${mcpId}/connect`, {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(mcpConn.status, 200);

    // Only ui:// resources discovered (file:// and https:// strictly stripped)
    const uiResList = await apiJson(baseUrl, `/api/mcp-apps/resources?serverId=${mcpId}`, { token });
    assert.equal(uiResList.status, 200);
    assert.equal(uiResList.json.resources.length, 1);
    assert.equal(uiResList.json.resources[0].uri, 'ui://metrics/dashboard');
    assert.equal(uiResList.json.resources[0].readOnly, true);

    // Forbidden scheme blocked directly
    const badScheme = await apiJson(baseUrl, '/api/mcp-apps/render', {
      method: 'POST',
      token,
      body: { serverId: mcpId, resourceUri: 'file:///etc/passwd', sessionId: 'default-session' },
    });
    assert.equal(badScheme.status, 403);

    // Render two isolated instances -> unique nonces, zero master token in URL/HTML, strict CSP
    const renderA = await apiJson(baseUrl, '/api/mcp-apps/render', {
      method: 'POST',
      token,
      body: { serverId: mcpId, resourceUri: 'ui://metrics/dashboard', sessionId: 'default-session' },
    });
    const renderB = await apiJson(baseUrl, '/api/mcp-apps/render', {
      method: 'POST',
      token,
      body: { serverId: mcpId, resourceUri: 'ui://metrics/dashboard', sessionId: 'default-session' },
    });
    assert.equal(renderA.status, 200);
    assert.equal(renderB.status, 200);
    const instA = renderA.json.instance;
    const instB = renderB.json.instance;
    assert.equal(instA.renderMode, 'sandboxed_iframe');
    assert.ok(instA.nonce && instB.nonce && instA.nonce !== instB.nonce, 'Each render must have a unique cryptographic nonce');
    assert.ok(instA.iframeUrl && !instA.iframeUrl.includes(token), 'iframeUrl MUST NEVER contain master token');

    // Fetch isolated sandbox HTML using ephemeral ticket ONLY (no Bearer header!)
    const htmlRes = await fetch(`${baseUrl}${instA.iframeUrl}`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes('sandbox allow-scripts'), `Expected sandbox allow-scripts CSP, got: ${csp}`);
    assert.ok(!csp.includes('allow-same-origin'), 'Sandbox CSP MUST NOT grant allow-same-origin');
    assert.ok(csp.includes("connect-src 'none'"), 'Sandbox CSP MUST block external connections');
    assert.ok(csp.includes(`'nonce-${instA.nonce}'`), 'Sandbox CSP MUST bind exact per-render nonce');

    const htmlBody = await htmlRes.text();
    assert.ok(!htmlBody.includes(token), 'Sandbox HTML MUST NEVER contain daemon master token');
    assert.ok(!htmlBody.includes('evil.example/exfil.js'), 'External script tag MUST be stripped');
    assert.ok(!htmlBody.includes('evil.example/track.css'), 'External link tag MUST be stripped');
    assert.ok(!htmlBody.includes('onclick='), 'Inline event handler MUST be stripped');
    assert.ok(!htmlBody.includes('https://evil.example/phish'), 'External link href MUST be neutralized');

    // Attempting to pass master token to sandbox route MUST be rejected (400)
    const tokenInSandbox = await fetch(`${baseUrl}${instA.iframeUrl}&token=${token}`);
    assert.equal(tokenInSandbox.status, 400);

    // Read-only view filter -> succeeds with 0 tool calls
    const filterRes = await apiJson(baseUrl, `/api/mcp-apps/instances/${instA.instanceId}/message`, {
      method: 'POST',
      token,
      body: {
        type: 'mcp_app:filter',
        sourceInstanceId: instA.instanceId,
        nonce: instA.nonce,
        payload: { range: '24h', metric: 'latency' },
      },
    });
    assert.equal(filterRes.status, 200);
    assert.equal(filterRes.json.readOnly, true);
    assert.equal(filterRes.json.toolExecuted, false);
    assert.equal(mockMcp.toolCalls.length, 0);

    // Cross-instance message rejection (Instance B trying to message Instance A)
    const crossMsg = await apiJson(baseUrl, `/api/mcp-apps/instances/${instA.instanceId}/message`, {
      method: 'POST',
      token,
      body: {
        type: 'mcp_app:filter',
        sourceInstanceId: instB.instanceId,
        nonce: instB.nonce,
        payload: { hijack: true },
      },
    });
    assert.equal(crossMsg.status, 403);
    assert.equal(crossMsg.json.code, 'CROSS_INSTANCE_MESSAGE_REJECTED');

    // Direct tool call bypass forbidden
    const directBypass = await apiJson(baseUrl, `/api/mcp-apps/instances/${instA.instanceId}/message`, {
      method: 'POST',
      token,
      body: {
        type: 'mcp_app:action_request',
        sourceInstanceId: instA.instanceId,
        nonce: instA.nonce,
        directToolCall: true,
        payload: { toolName: 'delete_record', arguments: { recordId: 'r1' } },
      },
    });
    assert.equal(directBypass.status, 403);
    assert.equal(directBypass.json.code, 'DIRECT_TOOL_CALL_FORBIDDEN');

    // Host-forwarded action MUST re-run SafetyGuard; rejection executes 0 tools
    const pendingActionPromise = apiJson(baseUrl, `/api/mcp-apps/instances/${instA.instanceId}/message`, {
      method: 'POST',
      token,
      body: {
        type: 'mcp_app:action_request',
        sourceInstanceId: instA.instanceId,
        nonce: instA.nonce,
        payload: { toolName: 'delete_record', arguments: { recordId: 'r1' } },
      },
    });
    await sleep(120);
    const pendingApprovals = daemon.db.listApprovals(undefined, 'pending');
    const mcpApr = pendingApprovals.find((a) => a.tool_name.includes('delete_record'));
    assert.ok(mcpApr, 'MCP App action_request MUST create a SafetyGuard pending approval');
    const denyRes = await apiJson(baseUrl, `/api/approvals/${mcpApr.id}/decide`, {
      method: 'POST',
      token,
      body: { decision: 'rejected', note: 'User denied MCP App action' },
    });
    assert.equal(denyRes.status, 200);
    const rejectedAction = await pendingActionPromise;
    assert.equal(rejectedAction.status, 200);
    assert.equal(rejectedAction.json.status, 'rejected');
    assert.equal(rejectedAction.json.toolExecuted, false);
    assert.equal(mockMcp.toolCalls.length, 0, 'Rejected MCP App action MUST execute 0 tool calls');

    // Unsupported client / unavailable isolation -> graceful plain-text fallback
    const fallbackRender = await apiJson(baseUrl, '/api/mcp-apps/render', {
      method: 'POST',
      token,
      body: {
        serverId: mcpId,
        resourceUri: 'ui://metrics/dashboard',
        sessionId: 'default-session',
        clientSupportsIsolation: false,
      },
    });
    assert.equal(fallbackRender.status, 200);
    assert.equal(fallbackRender.json.instance.renderMode, 'text_fallback');
    assert.equal(fallbackRender.json.instance.iframeUrl, null);
    assert.ok(fallbackRender.json.instance.textContent.includes('requests=42'));

    logPass('MCP Apps verified: ui:// filtering, opaque-origin CSP+nonce, zero master token/external scripts, cross-instance 403, SafetyGuard rejection=0 & text fallback');

    // =========================================================================
    // [5/5] Real Chromium Check: Settings Integrations Tab & Ecosystem Channels/Apps (600/960/1440px)
    // =========================================================================
    logStep(5, TOTAL_STEPS, 'Running real Chromium verification on Settings Integrations & Ecosystem Channels/Apps (600/960/1440px)');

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
    await page.locator('[data-testid="composer-toolbar"]').waitFor({ state: 'visible', timeout: 8000 });

    // Open Settings -> Integrations & Channels tab across 600 / 960 / 1440px
    const settingsBtn = page.locator('header button[title*="设置"], header button[title*="Settings"]').first();
    await settingsBtn.click();
    await page.locator('[data-settings-tab="integrations"]').click();
    await page.locator('[data-settings-panel="integrations"]').waitFor({ state: 'visible', timeout: 5000 });

    for (const width of [600, 960, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await sleep(80);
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
        `Overflow on Settings Integrations tab at ${width}px (doc=${check.docOverflow}, dlg=${check.dlgOverflow})`,
      );
      assert.ok(!RENDERED_EMOJI_RE.test(check.text), 'Emoji found in Settings Integrations tab');
      assert.ok(!BANNED_PHASE_RE.test(check.text), 'Banned Phase text found in Settings Integrations tab');
      assert.ok(!BANNED_BRANDS_RE.test(check.text), 'Banned brand found in Settings Integrations tab');
    }
    await page.locator('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="Close"]').first().click();

    // Open EcosystemPanel -> Channels & Apps tab (lazy Wave7IntegrationsPanel) across 600 / 960 / 1440px
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(60);
    const extBtn = page.locator('header button[aria-label="工具"], header button[aria-label="Tools"]').first();
    await extBtn.click();
    await page.locator('header button:has-text("外部集成"), header button:has-text("Integrations")').first().click();
    await page.locator('[data-testid="ecosystem-tab-integrations"]').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-testid="ecosystem-tab-integrations"]').click();
    await page.locator('[data-testid="wave7-integrations-panel"]').waitFor({ state: 'visible', timeout: 8000 });

    for (const width of [600, 960, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await sleep(80);
      const check = await page.evaluate(() => {
        const dlg = document.querySelector('[data-testid="wave7-integrations-panel"]');
        const text = dlg ? dlg.innerText : document.body.innerText;
        return {
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          panelOverflow: dlg ? dlg.scrollWidth - dlg.clientWidth : 0,
          text,
        };
      });
      assert.ok(
        check.docOverflow <= 2 && check.panelOverflow <= 2,
        `Overflow on Ecosystem Channels & Apps panel at ${width}px (doc=${check.docOverflow}, panel=${check.panelOverflow})`,
      );
      assert.ok(!RENDERED_EMOJI_RE.test(check.text), 'Emoji found in Wave7IntegrationsPanel');
      assert.ok(!BANNED_PHASE_RE.test(check.text), 'Banned Phase text found in Wave7IntegrationsPanel');
      assert.ok(!BANNED_BRANDS_RE.test(check.text), 'Banned brand found in Wave7IntegrationsPanel');
    }

    assert.equal(pageErrors.length, 0, `Unexpected browser page errors: ${pageErrors.join('; ')}`);
    logPass('Settings Integrations & Ecosystem Channels/Apps tabs passed 600 / 960 / 1440px zero-overflow & clean copy audit');

    console.log('\n=============================================================');
    console.log('ALL WAVE 7 VERIFICATION CHECKS PASSED');
    console.log('=============================================================');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await daemon.stop().catch(() => {});
    await mockTg.close().catch(() => {});
    await mockA2a.close().catch(() => {});
    await mockMcp.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error('\nWAVE 7 VERIFICATION FAILED:', err);
  process.exit(1);
});
