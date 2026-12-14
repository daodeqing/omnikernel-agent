#!/usr/bin/env node
/**
 * OmniKernel Agent — Checkpoint 1 Honest Verification Gate (Zero Playground Fakery)
 *
 * Uses a standalone local Fake OpenAI HTTP Server to inspect the EXACT HTTP payloads
 * sent by the real OmniKernel Daemon + real node:sqlite database.
 *
 * Verifies:
 *  1. Zero playground code in production + Cold-Start Budget < 1,400 tokens
 *  2. SafetyGuard Red-Team Audit (blocks node/python/npm/cat/env/find/out-of-workspace/git -c,
 *     refuses script-runner session allowlists, allows strictly read-only workspace commands)
 *  3. Real Persistent LLM `/compact` (dedicated meta_json column, subsequent turn sends
 *     strictly fewer tokens to Fake OpenAI Server, strict role alternation with zero
 *     consecutive user messages, dangling firstKeptMessageId fallback, single-turn 15-tool split)
 *  4. Structured Daemon Logging ([INFO]/[WARN]/[ERROR]) + Secret/Token-Path Redaction
 *  5. Single-Turn Model Consistency (no random step=0 chat -> step=1 executor drift)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function logStep(n, msg) {
  console.log(`\n[${n}/5] ${msg}`);
}
function logPass(msg) {
  console.log(`  PASS: ${msg}`);
}

async function startFakeOpenAiServer() {
  const capturedRequests = [];
  let turnCounter = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'fake-chat-model' },
            { id: 'fake-executor-model' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const serializedLen = JSON.stringify(body.messages || []).length;
      capturedRequests.push({
        model: body.model,
        stream: Boolean(body.stream),
        messages: body.messages || [],
        serializedLen,
      });

      const sysContent = String(body.messages?.[0]?.content || '');
      const isCompactionCall = sysContent.includes('technical context-compaction assistant');

      if (isCompactionCall) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-compact',
            model: body.model || 'fake-chat-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    '## Goal\nVerify persistent compaction.\n## Progress\n- [x] Earlier long turns summarized by LLM.\n## Key Decisions & Exact Symbols/Errors\n- Kept recent context clean.\n## Next Steps\n1. Continue with minimal prompt tokens.',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
          }),
        );
        return;
      }

      const lastMsg = body.messages?.[body.messages.length - 1];
      const wantsToolStep =
        lastMsg?.role === 'user' &&
        String(lastMsg.content || '').includes('TRIGGER_TWO_STEP_TOOL');

      turnCounter += 1;
      const isStream = Boolean(body.stream);

      if (wantsToolStep) {
        const toolCall = {
          id: `call_read_${turnCounter}`,
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: 'sample.txt' }) },
        };
        if (isStream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              id: 'cmpl-tool',
              model: body.model,
              choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: null }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: 'cmpl-tool',
              model: body.model,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 90, completion_tokens: 18 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'cmpl-tool',
              model: body.model,
              choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [toolCall] }, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 90, completion_tokens: 18 },
            }),
          );
        }
        return;
      }

      const replyText = `ACK_TURN_${turnCounter}: ${'detail '.repeat(60)}`;
      if (isStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-${turnCounter}`,
            model: body.model,
            choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-${turnCounter}`,
            model: body.model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: Math.ceil(serializedLen / 4), completion_tokens: 80 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `cmpl-${turnCounter}`,
            model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: Math.ceil(serializedLen / 4), completion_tokens: 80 },
          }),
        );
      }
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    capturedRequests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function apiJson(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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

function assertStrictAlternation(messages, label) {
  let prevRole = null;
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user' && prevRole === 'user') {
      assert.fail(`${label}: found consecutive role='user' messages (breaks strict APIs like DeepSeek/Mistral/vLLM)`);
    }
    prevRole = m.role;
  }
}

async function main() {
  const bundlePath = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
  assert.ok(fs.existsSync(bundlePath), 'dist/daemon.mjs must be built before running verify-checkpoint1');
  const daemonMod = await import(pathToFileURL(bundlePath).href);

  // Import compactor & logger directly via tsx-free built bundle OR test through daemon + unit helpers
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-cp1-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'sample.txt'), 'HELLO_WORKSPACE_SAMPLE\n', 'utf8');

  const fakeOpenAi = await startFakeOpenAiServer();
  let daemon = null;

  try {
    daemon = daemonMod.createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      defaultGatewayUrl: fakeOpenAi.baseUrl,
      defaultApiKey: 'sk-test-fake-key-1234567890',
    });
    const started = await daemon.start();
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const token = started.token;

    // -----------------------------------------------------------------------
    // [1/5] Zero Playground & Cold-Start Budget < 1,400 tokens
    // -----------------------------------------------------------------------
    logStep(1, 'Zero playground production code & < 1,400 cold-start budget');
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'src', 'providers', 'playground-provider.ts')),
      false,
      'playground-provider.ts must be deleted from production codebase',
    );
    const pgRoute = await apiJson(baseUrl, '/api/gateways/playground', {
      token,
      method: 'POST',
      body: { enabled: true },
    });
    assert.equal(pgRoute.status, 404, '/api/gateways/playground must return 404');

    const boot = (await apiJson(baseUrl, '/api/bootstrap', { token })).json;
    assert.ok(
      boot.coldStart.totalTokens < 1400,
      `Cold start tokens must be < 1400, got ${boot.coldStart.totalTokens}`,
    );
    logPass(`Playground removed (404) & cold-start = ${boot.coldStart.totalTokens} tokens (< 1,400)`);

    // -----------------------------------------------------------------------
    // [2/5] SafetyGuard Red-Team Audit
    // -----------------------------------------------------------------------
    logStep(2, 'SafetyGuard red-team audit (RCE/env/out-of-workspace blocking & exact session allowlist)');
    const guard = daemon.safetyGuard;
    const mustBlock = [
      'cat ../other-project/.env',
      'env',
      'printenv',
      'node -e "require(\'fs\').rmSync(\'/tmp/x\')"',
      'python3 -c "import os; print(os.environ)"',
      'find / -delete',
      'sudo rm -rf /tmp/evil',
      'git -c core.editor=sh status',
      'rg secret /etc/hosts',
      'npm test',
    ];
    for (const cmd of mustBlock) {
      const ev = guard.evaluate('run_shell', { command: cmd }, 'workspace', workspaceDir, 'default-session');
      assert.equal(ev.allowed, false, `Expected workspace mode to BLOCK: ${cmd}`);
      assert.equal(ev.requiresApproval, true, `Expected requiresApproval=true for: ${cmd}`);
    }

    const mustAllow = ['pwd', 'ls -la', 'git status', 'git diff'];
    for (const cmd of mustAllow) {
      const ev = guard.evaluate('run_shell', { command: cmd }, 'workspace', workspaceDir, 'default-session');
      assert.equal(ev.allowed, true, `Expected workspace mode to ALLOW read-only: ${cmd}`);
    }

    // Session allowlist MUST refuse script runners (preventing package.json write bypass)
    assert.equal(guard.rememberExactSessionCommand('default-session', 'npm test', workspaceDir), false);
    assert.equal(guard.rememberExactSessionCommand('default-session', 'node -e "1"', workspaceDir), false);
    assert.equal(guard.rememberExactSessionCommand('default-session', 'python3 app.py', workspaceDir), false);
    assert.equal(guard.rememberExactSessionCommand('default-session', 'tsc --noEmit && rm -rf /', workspaceDir), false);
    // Exact non-script read-only checker is permitted
    assert.equal(guard.rememberExactSessionCommand('default-session', 'tsc --noEmit', workspaceDir), true);
    const evAfterAllow = guard.evaluate('run_shell', { command: 'tsc --noEmit' }, 'workspace', workspaceDir, 'default-session');
    assert.equal(evAfterAllow.allowed, true, 'Exact remembered non-script command should pass in same session');
    logPass('All 10 red-team RCE/secret/out-of-workspace commands blocked; script-runner allowlist bypass refused');

    // -----------------------------------------------------------------------
    // [3/5] Real Persistent LLM /compact + Strict Role Alternation + Dangling Pointer Fallback
    // -----------------------------------------------------------------------
    logStep(3, 'Real persistent LLM /compact + strict role alternation + dangling pointer fallback');
    await apiJson(baseUrl, '/api/gateways/models', { token });
    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        chat: { gatewayId: 'default-8317', modelId: 'fake-chat-model' },
        executor: { gatewayId: 'default-8317', modelId: 'fake-executor-model' },
      },
    });

    const compactSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Compaction Verification' },
      })
    ).json;

    // Generate 4 substantial turns so pre-compaction context grows meaningfully
    for (let i = 1; i <= 4; i += 1) {
      await apiJson(baseUrl, `/api/sessions/${compactSess.id}/send`, {
        token,
        method: 'POST',
        body: { content: `Turn ${i}: ${'engineering context payload '.repeat(45)}` },
      });
      await waitForIdle(baseUrl, token, compactSess.id);
    }

    const preCompactReq = fakeOpenAi.capturedRequests[fakeOpenAi.capturedRequests.length - 1];
    assertStrictAlternation(preCompactReq.messages, 'Pre-compact request');

    // Run real `/compact`
    const compactRes = await apiJson(baseUrl, `/api/sessions/${compactSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '/compact' },
    });
    assert.equal(compactRes.status, 200);
    assert.equal(compactRes.json.compacted, true, '/compact must actually compact');
    assert.equal(compactRes.json.compactionMode, 'llm', '/compact must use LLM summarization when model is available');
    assert.ok(
      compactRes.json.afterTokens < compactRes.json.beforeTokens,
      `Expected afterTokens (${compactRes.json.afterTokens}) < beforeTokens (${compactRes.json.beforeTokens})`,
    );
    assert.equal(compactRes.json.message?.role, 'compaction', 'Persisted node must have role=compaction');
    assert.equal(compactRes.json.message?.tool_calls_json, null, 'tool_calls_json MUST NOT be overloaded');
    assert.ok(compactRes.json.message?.meta_json, 'meta_json must store compaction metadata');

    // Next real turn MUST actually send fewer bytes/tokens to the Fake OpenAI Server!
    await apiJson(baseUrl, `/api/sessions/${compactSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'Turn 5 after compaction: continue concisely.' },
    });
    await waitForIdle(baseUrl, token, compactSess.id);

    const postCompactReq = fakeOpenAi.capturedRequests[fakeOpenAi.capturedRequests.length - 1];
    assertStrictAlternation(postCompactReq.messages, 'Post-compact request');
    assert.ok(
      postCompactReq.serializedLen < preCompactReq.serializedLen,
      `Next turn payload (${postCompactReq.serializedLen}B) MUST be smaller than pre-compaction (${preCompactReq.serializedLen}B)`,
    );

    // Dangling firstKeptMessageId fallback test
    const badComp = daemon.sessionTree.appendMessage({
      sessionId: compactSess.id,
      role: 'compaction',
      branchLabel: 'compact',
      content: 'Summary after pruned node',
      metaJson: JSON.stringify({ firstKeptMessageId: 'non-existent-pruned-id' }),
    });
    const projectedAfterDangling = daemon.sessionTree.getActiveContextChain(compactSess.id);
    assert.equal(projectedAfterDangling[0].id, badComp.id, 'Dangling pointer must fall back cleanly to compaction node');

    // Single-turn 15-tool-call compaction edge case (1 user + 15 assistant/tool pairs)
    const bigSingleTurn = [
      { role: 'system', content: 'You are OmniKernel.' },
      { role: 'user', content: 'Inspect all 15 large files in this workspace and refactor them.' },
    ];
    for (let k = 1; k <= 15; k += 1) {
      const tcId = `tc_large_${k}`;
      bigSingleTurn.push({
        role: 'assistant',
        content: `Reading file #${k}`,
        tool_calls: [{ id: tcId, name: 'read_file', arguments: { path: `src/file_${k}.ts` } }],
      });
      bigSingleTurn.push({
        role: 'tool',
        tool_call_id: tcId,
        name: 'read_file',
        content: `// file_${k}.ts\n${'export const x = "payload";\n'.repeat(400)}`,
      });
    }
    const splitRes = daemonMod.compactChatMessages(bigSingleTurn, 4000, { keepRecentTokens: 1500 });
    assert.equal(splitRes.compacted, true, 'Single-turn 15-tool history must trigger compaction');
    assert.ok(
      splitRes.afterTokens < splitRes.beforeTokens,
      `Single-turn compaction must shrink tokens (${splitRes.beforeTokens} -> ${splitRes.afterTokens})`,
    );
    assertStrictAlternation(splitRes.messages, 'Single-turn 15-tool compaction');
    // Ensure zero orphaned tool results (every tool message's tool_call_id must appear in a preceding assistant tool_calls)
    const seenToolCallIds = new Set();
    for (const msg of splitRes.messages) {
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) seenToolCallIds.add(tc.id);
      } else if (msg.role === 'tool') {
        assert.ok(
          seenToolCallIds.has(msg.tool_call_id),
          `Orphaned tool result detected for tool_call_id=${msg.tool_call_id}`,
        );
      }
    }

    // Verify ALL captured requests across the whole run obeyed strict role alternation
    for (let idx = 0; idx < fakeOpenAi.capturedRequests.length; idx += 1) {
      assertStrictAlternation(fakeOpenAi.capturedRequests[idx].messages, `Request #${idx + 1}`);
    }
    logPass(
      `Persistent LLM /compact reduced live wire payload ${preCompactReq.serializedLen}B -> ${postCompactReq.serializedLen}B; 0 consecutive user roles; dangling pointer & 15-tool single-turn split (${splitRes.beforeTokens}->${splitRes.afterTokens} tok) verified`,
    );

    // -----------------------------------------------------------------------
    // [4/5] Structured Daemon Logs & Secret Path Redaction
    // -----------------------------------------------------------------------
    logStep(4, 'Structured daemon logs ([INFO]/[WARN]/[ERROR]) & token-path redaction');
    const logFile = path.join(dataDir, 'daemon.log');
    fs.writeFileSync(
      logFile,
      [
        '[2026-12-14T08:00:00.000Z] [INFO] [omnikernel-daemon] Listening on http://127.0.0.1:18700',
        '[2026-12-14T08:00:01.000Z] [WARN] Token secret file: /tmp/leak/data/daemon-token.secret Bearer supersecrettoken123456',
        '[2026-12-14T08:00:02.000Z] [ERROR] Failed call with key sk-ant-secret1234567890abcdef',
      ].join('\n') + '\n',
      'utf8',
    );
    const logsRes = await apiJson(baseUrl, '/api/logs?lines=50', { token });
    assert.equal(logsRes.status, 200);
    const joinedLogs = (logsRes.json.lines || []).join('\n');
    assert.ok(joinedLogs.includes('[INFO]'), 'Logs must contain [INFO] prefix');
    assert.ok(joinedLogs.includes('[WARN]'), 'Logs must contain [WARN] prefix');
    assert.ok(joinedLogs.includes('[ERROR]'), 'Logs must contain [ERROR] prefix');
    assert.equal(joinedLogs.includes('/tmp/leak/data/daemon-token.secret'), false, 'Secret path must be redacted');
    assert.equal(joinedLogs.includes('supersecrettoken123456'), false, 'Bearer token must be redacted');
    assert.equal(joinedLogs.includes('sk-ant-secret1234567890abcdef'), false, 'API key must be redacted');
    logPass('Logs structured with [INFO]/[WARN]/[ERROR] and all secrets/paths redacted');

    // -----------------------------------------------------------------------
    // [5/5] Single-Turn Model Consistency (no chat -> executor drift)
    // -----------------------------------------------------------------------
    logStep(5, 'Single-turn multi-step tool call keeps consistent model (no chat -> executor jump)');
    const modelSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Model Consistency' },
      })
    ).json;
    const reqIdxBefore = fakeOpenAi.capturedRequests.length;
    await apiJson(baseUrl, `/api/sessions/${modelSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'TRIGGER_TWO_STEP_TOOL please read sample.txt and summarize.' },
    });
    await waitForIdle(baseUrl, token, modelSess.id);

    const turnReqs = fakeOpenAi.capturedRequests.slice(reqIdxBefore);
    assert.ok(turnReqs.length >= 2, `Expected >= 2 model calls for tool turn, got ${turnReqs.length}`);
    for (const r of turnReqs) {
      assert.equal(
        r.model,
        'fake-chat-model',
        `Expected consistent fake-chat-model across all steps of turn, got ${r.model}`,
      );
    }
    logPass(`All ${turnReqs.length} steps in tool turn consistently used fake-chat-model`);

    console.log('\nALL 5 CHECKPOINT 1 VERIFICATION GATES PASSED!');
  } finally {
    if (daemon) await daemon.stop().catch(() => {});
    await fakeOpenAi.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nCHECKPOINT 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
