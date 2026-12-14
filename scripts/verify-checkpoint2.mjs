#!/usr/bin/env node
/**
 * OmniKernel Agent — Checkpoint 2 Honest Verification Gate (Zero Mocks of Core Runtime)
 *
 * Verifies against real compiled dist/daemon.mjs + real node:sqlite + real local servers:
 *  1. Real @file Context Snapshot Injection (persisted in messages.content for multi-turn memory
 *     & Prompt Cache prefix stability, clean displayContent in meta_json, SafetyGuard blocks
 *     .env / ../escape, zero false-positive warnings on @types/node, @xterm/xterm, user@gmail.com)
 *  2. Honest Workspace Command Console (blocks readonly & remote/LAN clients with HTTP 403,
 *     executes real local shell commands over /ws/console/:id, detects local Dev Server URLs)
 *  3. Cross-Origin Dev Server Preview & Lazy xterm Bundle Splitting (zero /sandbox-proxy reverse
 *     proxy RCE surface, xterm split into lazy chunk)
 *  4. Anthropic Model-Family max_tokens (3.0 -> 4096, 3.5 -> 8192, 3.7/4 -> 16384) & non-empty
 *     cache_control guard verified live against a real Fake Anthropic /v1/messages server
 *  5. MCP Complete Lifecycle: PUT edit, HTTP headers persistence, GET /api/mcp/export standard
 *     mcp.json format, and live stdio MCP tool invocation via POST /api/mcp/servers/:id/call
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function logStep(n, msg) {
  console.log(`\n[${n}/5] ${msg}`);
}
function logPass(msg) {
  console.log(`  PASS: ${msg}`);
}

async function apiJson(baseUrl, pathname, { token, method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function waitForIdle(baseUrl, token, sessionId, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await apiJson(baseUrl, '/api/bootstrap', { token });
    const sess = (res.json.sessions || []).find((s) => s.id === sessionId);
    if (sess && sess.status !== 'running') return sess;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for session ${sessionId} to go idle`);
}

async function startFakeDualServers() {
  const openAiReqs = [];
  const anthropicReqs = [];

  const openAiServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-openai-chat' }] }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      openAiReqs.push(body);
      const reply = `OPENAI_ACK_${openAiReqs.length}`;
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-${openAiReqs.length}`,
            model: body.model,
            choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-${openAiReqs.length}`,
            model: body.model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 12 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `cmpl-${openAiReqs.length}`,
            model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 12 },
          }),
        );
      }
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  const anthropicServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      anthropicReqs.push(body);
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: {
              id: 'msg_1',
              model: body.model,
              usage: { input_tokens: 120, cache_read_input_tokens: 60, output_tokens: 0 },
            },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'ANTHROPIC_LIVE_ACK' },
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 10 },
          })}\n\n`,
        );
        res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'msg_1',
            model: body.model,
            content: [{ type: 'text', text: 'ANTHROPIC_LIVE_ACK' }],
            usage: { input_tokens: 120, output_tokens: 10 },
          }),
        );
      }
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await Promise.all([
    new Promise((r) => openAiServer.listen(0, '127.0.0.1', r)),
    new Promise((r) => anthropicServer.listen(0, '127.0.0.1', r)),
  ]);

  return {
    openAiUrl: `http://127.0.0.1:${openAiServer.address().port}/v1`,
    anthropicUrl: `http://127.0.0.1:${anthropicServer.address().port}/v1`,
    openAiReqs,
    anthropicReqs,
    close: async () => {
      await Promise.all([
        new Promise((r) => openAiServer.close(() => r())),
        new Promise((r) => anthropicServer.close(() => r())),
      ]);
    },
  };
}

function writeTestMcpStdioServer(filePath) {
  const code = `
let buf = '';
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}
function handleMsg(msg) {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'test-mcp', version: '1.0.0' } } });
  } else if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'echo_sum',
            description: 'Add two numbers and return the sum',
            inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }
          }
        ]
      }
    });
  } else if (msg.method === 'tools/call') {
    const args = (msg.params && msg.params.arguments) || {};
    const sum = Number(args.a || 0) + Number(args.b || 0);
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'SUM_RESULT=' + sum }] }
    });
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  while (true) {
    const idx = buf.indexOf('\\n');
    if (idx === -1) break;
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try { handleMsg(JSON.parse(line)); } catch {}
  }
});
`;
  fs.writeFileSync(filePath, code, 'utf8');
}

async function main() {
  const bundlePath = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
  assert.ok(fs.existsSync(bundlePath), 'dist/daemon.mjs must be built first');
  const daemonMod = await import(pathToFileURL(bundlePath).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-cp2-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'app.ts'),
    'export const SNAPSHOT_V1_MARKER = "IMMUTABLE_PREFIX_V1";\n',
    'utf8',
  );
  fs.writeFileSync(path.join(workspaceDir, '.env'), 'SECRET_TOKEN=DO_NOT_LEAK_ENV\n', 'utf8');
  fs.writeFileSync(path.join(tempRoot, 'outside.txt'), 'OUTSIDE_SECRET_CONTENT\n', 'utf8');

  const mcpScriptPath = path.join(tempRoot, 'test-mcp-server.cjs');
  writeTestMcpStdioServer(mcpScriptPath);

  const servers = await startFakeDualServers();
  let daemon = null;

  try {
    daemon = daemonMod.createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      defaultGatewayUrl: servers.openAiUrl,
      defaultApiKey: 'sk-cp2-test-key',
    });
    const started = await daemon.start();
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const token = started.token;

    // -----------------------------------------------------------------------
    // [1/5] Real @file Context Snapshot Injection
    // -----------------------------------------------------------------------
    logStep(1, 'Real @file context snapshot injection (cache-stable, SafetyGuard, zero @types/node noise)');
    await apiJson(baseUrl, '/api/gateways/models', { token });
    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: { chat: { gatewayId: 'default-8317', modelId: 'fake-openai-chat' } },
    });

    const mentionSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'File Mention Test' },
      })
    ).json;

    const sendRes = await apiJson(baseUrl, `/api/sessions/${mentionSess.id}/send`, {
      token,
      method: 'POST',
      body: {
        content:
          'Check @types/node, @xterm/xterm, @Component, user@gmail.com, plus blocked @.env and @../outside.txt',
        mentions: ['src/app.ts'],
      },
    });
    assert.equal(sendRes.status, 200);
    assert.equal(sendRes.json.fileMentions?.length, 1, 'Expected exactly 1 resolved file mention');
    assert.equal(sendRes.json.fileMentions[0].path, 'src/app.ts');

    // Zero false positives on @types/node, @xterm/xterm, @Component, user@gmail.com
    const skippedPaths = (sendRes.json.skippedMentions || []).map((s) => s.path);
    assert.ok(skippedPaths.includes('.env'), '.env must be blocked by SafetyGuard');
    assert.ok(skippedPaths.includes('../outside.txt'), '../outside.txt must be blocked by SafetyGuard');
    for (const benign of ['types/node', 'xterm/xterm', 'Component', 'gmail.com']) {
      assert.equal(
        skippedPaths.includes(benign),
        false,
        `Benign non-file token @${benign} must NEVER trigger a skipped error`,
      );
    }

    await waitForIdle(baseUrl, token, mentionSess.id);
    const turn1Req = servers.openAiReqs[servers.openAiReqs.length - 1];
    const turn1UserMsg = turn1Req.messages.find((m) => m.role === 'user');
    assert.ok(
      String(turn1UserMsg?.content || '').includes('<file_content path="src/app.ts">') &&
        String(turn1UserMsg?.content || '').includes('IMMUTABLE_PREFIX_V1'),
      'Wire payload to model must include real <file_content> snapshot',
    );
    assert.equal(
      JSON.stringify(turn1Req.messages).includes('DO_NOT_LEAK_ENV'),
      false,
      '.env content MUST NOT leak to model',
    );
    assert.equal(
      JSON.stringify(turn1Req.messages).includes('OUTSIDE_SECRET_CONTENT'),
      false,
      '../outside.txt content MUST NOT leak to model',
    );

    // Check meta_json holds clean displayContent
    const metaParsed = JSON.parse(sendRes.json.message.meta_json);
    assert.equal(
      metaParsed.displayContent.includes('<file_content'),
      false,
      'displayContent in meta_json must stay clean for UI rendering',
    );

    // Mutate file on disk, send Turn 2 -> Turn 1 snapshot in history MUST stay byte-identical (Prompt Cache prefix!)
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'app.ts'),
      'export const SNAPSHOT_V2_MUTATED = true;\n',
      'utf8',
    );
    await apiJson(baseUrl, `/api/sessions/${mentionSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'Now refactor line 1 from the file you just read.' },
    });
    await waitForIdle(baseUrl, token, mentionSess.id);
    const turn2Req = servers.openAiReqs[servers.openAiReqs.length - 1];
    const turn2FirstUser = turn2Req.messages.find((m) => m.role === 'user');
    assert.equal(
      turn2FirstUser.content,
      turn1UserMsg.content,
      'Turn 1 <file_content> snapshot must remain byte-identical on Turn 2 for multi-turn memory & Prompt Cache',
    );
    logPass('Persisted @file snapshot verified across 2 turns (stable prefix), .env & ../ blocked, 0 false positives');

    // -----------------------------------------------------------------------
    // [2/5] Honest Workspace Command Console & Security Boundaries
    // -----------------------------------------------------------------------
    logStep(2, 'Honest Workspace Console (403 on readonly & LAN clients, live streaming & Dev Server URL detection)');
    // Switch session to readonly -> MUST return 403
    await apiJson(baseUrl, `/api/sessions/${mentionSess.id}`, {
      token,
      method: 'PATCH',
      body: { permission_mode: 'readonly' },
    });
    const roRes = await apiJson(baseUrl, '/api/console/sessions', {
      token,
      method: 'POST',
      body: { sessionId: mentionSess.id },
    });
    assert.equal(roRes.status, 403, 'Workspace Console MUST return 403 in readonly mode');

    // Switch back to workspace, test simulated remote LAN header -> MUST return 403
    await apiJson(baseUrl, `/api/sessions/${mentionSess.id}`, {
      token,
      method: 'PATCH',
      body: { permission_mode: 'workspace' },
    });
    const lanRes = await apiJson(baseUrl, '/api/console/sessions', {
      token,
      method: 'POST',
      headers: { 'X-Forwarded-For': '192.168.1.42' },
      body: { sessionId: mentionSess.id },
    });
    assert.equal(lanRes.status, 403, 'Workspace Console MUST return 403 for remote/LAN clients');

    // Local loopback spawn in workspace mode -> 201 + streaming WS output + Dev Server URL detection
    const spawnRes = await apiJson(baseUrl, '/api/console/sessions', {
      token,
      method: 'POST',
      body: { sessionId: mentionSess.id },
    });
    assert.equal(spawnRes.status, 201);
    assert.equal(spawnRes.json.mode, 'streaming-shell', 'Node daemon console must honestly report streaming-shell');
    const consoleId = spawnRes.json.id;

    const wsOutput = [];
    const detectedUrls = [];
    const ws = new WebSocket(`ws://127.0.0.1:${started.port}/ws/console/${consoleId}?token=${token}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Console WS timed out')), 6000);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'input',
            data: 'echo CONSOLE_MARKER_OK && echo "Local: http://localhost:5173/"\n',
          }),
        );
      });
      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString('utf8'));
        if (frame.type === 'output' && frame.data) wsOutput.push(frame.data);
        if (frame.type === 'url_detected' && frame.url) detectedUrls.push(frame.url);
        if (wsOutput.join('').includes('CONSOLE_MARKER_OK') && detectedUrls.length > 0) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.on('error', reject);
    });
    ws.close();
    assert.ok(detectedUrls.includes('http://localhost:5173/'), 'Console must auto-detect http://localhost:5173/');

    const delRes = await apiJson(baseUrl, `/api/console/sessions/${consoleId}`, {
      token,
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.removed, true);
    logPass('Workspace Console blocked readonly (403) & LAN (403), streamed real shell output, detected localhost:5173');

    // -----------------------------------------------------------------------
    // [3/5] Cross-Origin Dev Server Preview & Lazy xterm Code-Split
    // -----------------------------------------------------------------------
    logStep(3, 'Zero same-origin /sandbox-proxy RCE surface & lazy @xterm/xterm bundle split');
    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'daemon', 'server.ts'), 'utf8');
    assert.equal(
      serverSrc.includes('sandbox-proxy'),
      false,
      'src/daemon/server.ts MUST NOT implement same-origin /sandbox-proxy reverse proxy',
    );
    const apiProxyProbe = await apiJson(baseUrl, '/api/sandbox-proxy/5173', { token });
    assert.equal(apiProxyProbe.status, 404, '/api/sandbox-proxy must return 404');

    const webAssetsDir = path.join(REPO_ROOT, 'web', 'dist', 'assets');
    const assetFiles = fs.readdirSync(webAssetsDir);
    const hasLazyConsoleChunk = assetFiles.some((f) => /WorkspaceConsolePane.*\.js$/.test(f));
    const hasLazyXtermChunk = assetFiles.some((f) => /xterm.*\.js$/i.test(f));
    assert.ok(hasLazyConsoleChunk, 'WorkspaceConsolePane must be code-split into a lazy chunk');
    assert.ok(hasLazyXtermChunk, '@xterm/xterm must be code-split out of main entry bundle');
    logPass('Confirmed zero /sandbox-proxy endpoint and lazy code-splitting for WorkspaceConsolePane + xterm');

    // -----------------------------------------------------------------------
    // [4/5] Anthropic Model-Family max_tokens & Non-Empty cache_control
    // -----------------------------------------------------------------------
    logStep(4, 'Anthropic model-family max_tokens (3.0=4096, 3.5=8192, 4.x=16384) & live /v1/messages');
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-3-opus-20240229'), 4096);
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-3-opus-20240229', 16384), 4096);
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-3-5-sonnet-20241022'), 8192);
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-3-5-sonnet-20241022', 16384), 8192);
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-sonnet-4-5'), 16384);
    assert.equal(daemonMod.resolveAnthropicMaxTokens('claude-3-7-sonnet-20250219'), 16384);

    // Ensure whitespace-only penultimate block never receives cache_control
    const payloadWithBlank = daemonMod.buildAnthropicPayload(
      {
        messages: [
          { role: 'system', content: 'System prompt' },
          { role: 'user', content: '   ' },
          { role: 'assistant', content: 'Reply' },
        ],
      },
      'claude-3-5-sonnet-20241022',
      true,
    );
    const blankPenult = payloadWithBlank.messages[0].content[0];
    assert.equal(blankPenult.cache_control, undefined, 'Whitespace-only block must NOT receive cache_control');

    // Live round-trip against Fake Anthropic /v1/messages using claude-3-5-sonnet-20241022
    const existingGws = (await apiJson(baseUrl, '/api/gateways', { token })).json.gateways || [];
    const gwSave = await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          ...existingGws,
          {
            id: 'fake-anthropic',
            name: 'Fake Anthropic',
            baseUrl: servers.anthropicUrl,
            apiKeys: ['sk-ant-fake-key'],
            protocol: 'anthropic',
            models: ['claude-3-5-sonnet-20241022'],
            enabled: true,
          },
        ],
      },
    });
    assert.equal(gwSave.status, 200);
    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: { chat: { gatewayId: 'fake-anthropic', modelId: 'claude-3-5-sonnet-20241022' } },
    });
    const antSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Anthropic Live Test' },
      })
    ).json;
    await apiJson(baseUrl, `/api/sessions/${antSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'Hello Anthropic 3.5' },
    });
    await waitForIdle(baseUrl, token, antSess.id);
    assert.ok(servers.anthropicReqs.length >= 1, 'Fake Anthropic /v1/messages must have been called');
    const liveAntReq = servers.anthropicReqs[servers.anthropicReqs.length - 1];
    assert.equal(liveAntReq.max_tokens, 8192, 'claude-3-5-sonnet must send max_tokens=8192 (NOT 16384)');
    assert.equal(liveAntReq.system?.[0]?.cache_control?.type, 'ephemeral');
    logPass('Anthropic model-family ceilings (4096/8192/16384) & live /v1/messages cache_control verified');

    // -----------------------------------------------------------------------
    // [5/5] MCP Edit (PUT), HTTP Headers, mcp.json Export & Live Tool Test Call
    // -----------------------------------------------------------------------
    logStep(5, 'MCP PUT edit, HTTP headers persistence, mcp.json export & live stdio tool call');
    const mcpAdd = await apiJson(baseUrl, '/api/mcp/servers', {
      token,
      method: 'POST',
      body: {
        name: 'math-stdio-v1',
        transport: 'stdio',
        command: process.execPath,
        args: [mcpScriptPath],
        env: { DEMO_ENV: '1' },
        connect: false,
      },
    });
    assert.equal(mcpAdd.status, 201);
    const mcpId = mcpAdd.json.id;

    // Edit via PUT & connect live
    const mcpEdit = await apiJson(baseUrl, `/api/mcp/servers/${mcpId}`, {
      token,
      method: 'PUT',
      body: {
        name: 'math-stdio-v2',
        transport: 'stdio',
        command: process.execPath,
        args: [mcpScriptPath],
        env: { DEMO_ENV: '2' },
        connect: true,
      },
    });
    assert.equal(mcpEdit.status, 200);
    assert.equal(mcpEdit.json.name, 'math-stdio-v2');
    assert.equal(mcpEdit.json.status, 'connected');
    assert.equal(mcpEdit.json.toolsCount, 1);

    // Also save an HTTP MCP server with headers and verify export includes both cleanly
    await apiJson(baseUrl, '/api/mcp/servers', {
      token,
      method: 'POST',
      body: {
        name: 'remote-http',
        transport: 'http',
        url: 'http://127.0.0.1:9999/mcp',
        headers: { Authorization: 'Bearer demo-header-token' },
        connect: false,
      },
    });
    const exported = await apiJson(baseUrl, '/api/mcp/export', { token });
    assert.equal(exported.status, 200);
    assert.ok(exported.json.mcpServers?.['math-stdio-v2'], 'Export must include edited stdio server');
    assert.equal(
      exported.json.mcpServers?.['remote-http']?.headers?.Authorization,
      'Bearer demo-header-token',
      'Export must preserve HTTP headers',
    );

    // Live single-tool invocation test
    const toolCallRes = await apiJson(baseUrl, `/api/mcp/servers/${mcpId}/call`, {
      token,
      method: 'POST',
      body: { toolName: 'echo_sum', arguments: { a: 19, b: 23 } },
    });
    assert.equal(toolCallRes.status, 200);
    assert.equal(toolCallRes.json.ok, true);
    assert.ok(toolCallRes.json.output.includes('SUM_RESULT=42'), `Unexpected MCP output: ${toolCallRes.json.output}`);
    logPass(`MCP PUT edit, HTTP headers export, and live stdio tool call (echo_sum -> 42 in ${toolCallRes.json.latencyMs}ms) passed`);

    console.log('\nALL 5 CHECKPOINT 2 VERIFICATION GATES PASSED!');
  } finally {
    if (daemon) await daemon.stop().catch(() => {});
    await servers.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nCHECKPOINT 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
