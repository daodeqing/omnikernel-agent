#!/usr/bin/env node
/**
 * OmniKernel Agent — Phase 1 End-to-End Automated Verification Suite
 *
 * Exercises the REAL compiled Daemon (`dist/daemon.mjs`), REAL SQLite (`node:sqlite`),
 * REAL HTTP + WebSocket RPC, and a local mock OpenAI-compatible SSE Gateway on 127.0.0.1:0.
 *
 * Cross-platform (Linux / Omarchy / macOS / Windows).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
const WEB_DIST_INDEX = path.join(REPO_ROOT, 'web', 'dist', 'index.html');
const WEB_COMPONENTS_DIR = path.join(REPO_ROOT, 'web', 'src', 'components');
const WEB_APP_PATH = path.join(REPO_ROOT, 'web', 'src', 'App.tsx');

function logStep(index, title) {
  console.log(`\n[${index}/15] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 10000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) {
        return value;
      }
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function walkFiles(dir, exts) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Starts a local mock OpenAI-compatible HTTP + SSE server supporting:
 * - GET /v1/models
 * - POST /v1/chat/completions (streaming SSE & non-streaming JSON)
 * - 429 rate-limit trigger on key `sk-rate-limit-key`
 * - Deterministic slow streaming gate for Codex `inject` / `queue` verification
 * - Tool call generation (`tool_search`, `write_file`, `run_shell`)
 * - Echoing `[[PII_...]]` placeholders split across SSE chunks
 * - Arena candidate responses, Monitor Judge JSON, and Cross-Model `/review` JSON
 */
async function startMockGateway() {
  const requests = [];
  let rateLimitHits = 0;
  let slowStreamGate = null;

  const setSlowStreamGate = () => {
    let releaseFn;
    const promise = new Promise((resolve) => {
      releaseFn = resolve;
    });
    const timer = setTimeout(() => releaseFn?.(), 4000);
    slowStreamGate = {
      wait: () => promise,
      release: () => {
        clearTimeout(timer);
        releaseFn?.();
      },
    };
    return slowStreamGate;
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (reqUrl.pathname === '/v1/models' || reqUrl.pathname === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mock-chat', object: 'model', owned_by: 'mock' },
            { id: 'mock-planner', object: 'model', owned_by: 'mock' },
            { id: 'mock-executor', object: 'model', owned_by: 'mock' },
            { id: 'mock-reviewer', object: 'model', owned_by: 'mock' },
            { id: 'mock-judge', object: 'model', owned_by: 'mock' },
            { id: 'mock-vision', object: 'model', owned_by: 'mock' },
            { id: 'mock-arena-a', object: 'model', owned_by: 'mock' },
            { id: 'mock-arena-b', object: 'model', owned_by: 'mock' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && (reqUrl.pathname === '/v1/chat/completions' || reqUrl.pathname === '/chat/completions')) {
      const rawChunks = [];
      for await (const chunk of req) {
        rawChunks.push(chunk);
      }
      const rawBody = Buffer.concat(rawChunks).toString('utf8');
      const body = JSON.parse(rawBody || '{}');
      const authHeader = String(req.headers.authorization || '');
      const authKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

      if (authKey === 'sk-rate-limit-key') {
        rateLimitHits += 1;
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'Simulated 429 rate limit for failover verification',
              type: 'rate_limit_error',
              code: 'rate_limit_exceeded',
            },
          }),
        );
        return;
      }

      requests.push({
        path: reqUrl.pathname,
        authKey,
        rawBody,
        body,
        timestamp: Date.now(),
      });

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const model = String(body.model || 'mock-chat');
      const stream = body.stream !== false;
      const allText = messages.map((m) => String(m.content || '')).join('\n');
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const lastUserContent = String(lastUser?.content || '');
      const hasToolResult = messages.some((m) => m.role === 'tool');

      const usage = {
        prompt_tokens: 120,
        completion_tokens: 42,
        total_tokens: 162,
        prompt_tokens_details: { cached_tokens: 24 },
      };

      const respondText = async (text, chunkSize = 0, delayMs = 0) => {
        if (!stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: `chatcmpl-${Date.now()}`,
              object: 'chat.completion',
              model,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: text },
                  finish_reason: 'stop',
                },
              ],
              usage,
            }),
          );
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        const parts = [];
        if (chunkSize > 0) {
          for (let i = 0; i < text.length; i += chunkSize) {
            parts.push(text.slice(i, i + chunkSize));
          }
        } else {
          parts.push(text);
        }

        for (let i = 0; i < parts.length; i += 1) {
          const delta = i === 0 ? { role: 'assistant', content: parts[i] } : { content: parts[i] };
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              model,
              choices: [{ index: 0, delta, finish_reason: null }],
            })}\n\n`,
          );
          if (delayMs > 0 && i < parts.length - 1) {
            await sleep(delayMs);
          }
        }

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage,
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      };

      const respondToolCall = async (toolCall) => {
        if (!stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: `chatcmpl-${Date.now()}`,
              object: 'chat.completion',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [toolCall],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage,
            }),
          );
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        const argsStr = toolCall.function.arguments;
        const half = Math.ceil(argsStr.length / 2);

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tc',
            object: 'chat.completion.chunk',
            model,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: toolCall.id,
                      type: 'function',
                      function: {
                        name: toolCall.function.name,
                        arguments: argsStr.slice(0, half),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tc',
            object: 'chat.completion.chunk',
            model,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: {
                        arguments: argsStr.slice(half),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        );

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tc',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage,
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      };

      // Explicit role/model handlers take priority over historical message triggers
      if (model === 'mock-judge' || (allText.includes('winnerCandidateId') && allText.includes('scores'))) {
        await respondText(
          JSON.stringify({
            winnerCandidateId: 'cand_1',
            summary: 'Candidate A delivered the clearest and safest implementation.',
            scores: [
              {
                candidateId: 'cand_1',
                modelId: 'mock-arena-a',
                accuracy: 9,
                hallucinationRisk: 'low',
                codeQuality: 9,
                overallScore: 9,
                notes: 'Clean and complete.',
              },
              {
                candidateId: 'cand_2',
                modelId: 'mock-arena-b',
                accuracy: 8,
                hallucinationRisk: 'low',
                codeQuality: 8,
                overallScore: 8,
                notes: 'Solid alternative.',
              },
            ],
          }),
        );
        return;
      }

      if (model === 'mock-reviewer' || (allText.includes('verdict') && allText.includes('findings'))) {
        await respondText(
          JSON.stringify({
            verdict: 'approve',
            summary: 'Cross-model review found zero regressions.',
            findings: [
              {
                severity: 'info',
                filePath: 'undo-target.txt',
                line: 1,
                message: 'File change looks safe and reversible.',
                suggestion: 'Keep checkpoint coverage.',
              },
            ],
          }),
        );
        return;
      }

      if (model === 'mock-arena-a' || model === 'mock-arena-b') {
        await respondText(`Arena response from ${model}: deterministic solution.`);
        return;
      }

      // Tool-call & turn scenario handlers (scoped to latest user message)
      if (lastUserContent.includes('[TRIGGER_TOOL_SEARCH]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_tool_search_1',
            type: 'function',
            function: {
              name: 'tool_search',
              arguments: JSON.stringify({ query: 'screenshot', limit: 3 }),
            },
          });
          return;
        }
        await respondText('ToolSearch activated screenshot schema successfully.');
        return;
      }

      if (lastUserContent.includes('[TRIGGER_WRITE_FILE]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_write_1',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({
                path: 'undo-target.txt',
                content: 'MODIFIED_CONTENT_V2\n',
              }),
            },
          });
          return;
        }
        await respondText('Updated undo-target.txt via write_file.');
        return;
      }

      if (lastUserContent.includes('[TRIGGER_ESCAPE_WRITE]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_escape_1',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({
                path: '../escape.txt',
                content: 'SHOULD_NOT_BE_WRITTEN',
              }),
            },
          });
          return;
        }
        await respondText('Out-of-workspace write intercepted and blocked.');
        return;
      }

      if (lastUserContent.includes('[TRIGGER_DANGEROUS_RM]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_rm_1',
            type: 'function',
            function: {
              name: 'run_shell',
              arguments: JSON.stringify({
                command: 'rm -rf /tmp/foo',
              }),
            },
          });
          return;
        }
        await respondText('Dangerous shell command was blocked by safety guard.');
        return;
      }

      if (lastUserContent.includes('[QUEUED_TURN]')) {
        await respondText('Executed queued follow-up turn.');
        return;
      }

      if (lastUserContent.includes('[STEER]') && !lastUserContent.includes('[SLOW_STREAM]')) {
        await respondText('Steering applied cleanly without aborting active run.');
        return;
      }

      if (lastUserContent.includes('[SLOW_STREAM]')) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-slow',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Slow stream started... ' }, finish_reason: null }],
          })}\n\n`,
        );

        if (slowStreamGate) {
          await slowStreamGate.wait();
        } else {
          await sleep(250);
        }

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-slow',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: { content: 'slow stream complete.' }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-slow',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage,
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (lastUserContent.includes('[PII_TEST]') || /\[\[PII_[A-Z0-9_]+\]\]/.test(lastUserContent)) {
        const placeholders = lastUserContent.match(/\[\[PII_[A-Z0-9_]+\]\]/g) || [];
        const echoPayload = `Echoing redacted items: ${placeholders.join(' | ')}`;
        // Split into 5-char SSE chunks so placeholders cross chunk boundaries
        await respondText(echoPayload, 5, 5);
        return;
      }

      await respondText(`Mock reply (${model}): ${lastUserContent.slice(0, 80)}`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    getRateLimitHits: () => rateLimitHits,
    resetRateLimitHits: () => {
      rateLimitHits = 0;
    },
    setSlowStreamGate,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function apiJson(baseUrl, pathname, { token, method = 'GET', body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token !== undefined) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: resp.status, headers: resp.headers, text, json };
}

function connectWs(url, options = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const ws = new WebSocket(url, options);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS connection timed out: ${url}`));
    }, 5000);

    ws.on('open', () => {
      clearTimeout(timer);
      resolve({
        ws,
        events,
        waitForEvent: (predicate, timeoutMs = 8000, label = 'ws event') =>
          waitFor(() => events.find(predicate), { timeoutMs, intervalMs: 20, label }),
        close: () =>
          new Promise((resClose) => {
            if (ws.readyState === WebSocket.CLOSED) {
              resClose();
              return;
            }
            ws.once('close', () => resClose());
            ws.close();
          }),
      });
    });

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString('utf8'));
        events.push(parsed);
      } catch {
        // ignore non-json frames
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function runVerification() {
  if (!fs.existsSync(DIST_DAEMON_PATH)) {
    throw new Error(`Missing ${DIST_DAEMON_PATH}. Run "npm run build" before running verify-phase1.`);
  }

  const { createDaemonServer, captureScreenshot } = await import(pathToFileURL(DIST_DAEMON_PATH).href);
  assert.equal(typeof createDaemonServer, 'function', 'dist/daemon.mjs must export createDaemonServer');
  assert.equal(typeof captureScreenshot, 'function', 'dist/daemon.mjs must export captureScreenshot');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-verify-p1-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const omarchyDir = path.join(tempRoot, 'omarchy');
  const omarchyThemePath = path.join(omarchyDir, 'colors.toml');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(omarchyDir, { recursive: true });
  fs.writeFileSync(
    omarchyThemePath,
    [
      'background = "#0d0f14"',
      'foreground = "#e6edf3"',
      'accent = "#58a6ff"',
      'color0 = "#141821"',
      'color1 = "#f85149"',
      'color2 = "#3fb950"',
      'color3 = "#d29922"',
      'color4 = "#58a6ff"',
      'color5 = "#a371f7"',
      'color7 = "#8b949e"',
      'color8 = "#1b2130"',
    ].join('\n'),
    'utf8',
  );

  const savedTokenEnv = process.env.OMNIKERNEL_DAEMON_TOKEN;
  delete process.env.OMNIKERNEL_DAEMON_TOKEN;

  const mockGateway = await startMockGateway();
  let daemon = null;

  try {
    // -------------------------------------------------------------------------
    // [1/15] Node >= 24 + SQLite WAL + 8 tables + 0600 random token
    // -------------------------------------------------------------------------
    logStep(1, 'Node >= 24, SQLite WAL & 8 tables, and 256-bit random token');
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    assert.ok(nodeMajor >= 24, `Expected Node >= 24, got ${process.versions.node}`);

    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      defaultGatewayUrl: mockGateway.baseUrl,
      defaultApiKey: 'sk-working-key',
      fallbackGatewayUrls: [],
      defaultPermissionMode: 'workspace',
      dailyBudgetUsd: 10,
      piiRedaction: false,
      allowLanRemote: false,
      omarchyThemePath,
    });

    const started = await daemon.start();
    const baseUrl = `http://${started.host}:${started.port}`;
    const token = started.token;

    assert.ok(token && token.length >= 64, 'Generated token must be >= 256-bit (64 hex chars)');
    const secretFile = path.join(dataDir, 'daemon-token.secret');
    assert.ok(fs.existsSync(secretFile), 'daemon-token.secret must exist');
    if (process.platform !== 'win32') {
      const mode = fs.statSync(secretFile).mode & 0o777;
      assert.equal(mode, 0o600, `daemon-token.secret permissions must be 0o600, got ${mode.toString(8)}`);
    }

    const dbFile = path.join(dataDir, 'omnikernel.db');
    assert.ok(fs.existsSync(dbFile), 'omnikernel.db must exist');
    const inspectorDb = new DatabaseSync(dbFile);
    try {
      const journalRow = inspectorDb.prepare('PRAGMA journal_mode').get();
      assert.equal(String(journalRow.journal_mode).toLowerCase(), 'wal', 'SQLite journal_mode must be WAL');
      const tables = inspectorDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      for (const expectedTable of [
        'spaces',
        'sessions',
        'messages',
        'checkpoints',
        'approvals',
        'artifacts',
        'usage_ledger',
        'kv_settings',
      ]) {
        assert.ok(tables.includes(expectedTable), `Missing SQLite table: ${expectedTable}`);
      }
    } finally {
      inspectorDb.close();
    }
    logPass(`Node ${process.version}, WAL active, all 8 tables verified at ${baseUrl}`);

    // -------------------------------------------------------------------------
    // [2/15] Cold-start token budget (< 1,400 tokens & lazyToolsTokens === 0)
    // -------------------------------------------------------------------------
    logStep(2, 'Microkernel cold-start token budget (< 1,400 Tokens, 0 lazy tokens)');
    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200, `Expected 200 on /api/metrics/cold-start, got ${coldRes.status}`);
    const cold = coldRes.json;
    assert.ok(cold.totalTokens > 0 && cold.totalTokens < 1400, `Cold-start totalTokens=${cold.totalTokens} must be < 1400`);
    assert.equal(cold.lazyToolsTokens, 0, 'lazyToolsTokens must be 0 on cold start');
    assert.equal(cold.withinBudget, true, 'coldStart.withinBudget must be true');
    logPass(`Cold-start budget: ${cold.totalTokens} / ${cold.budgetLimit} tokens (lazy=${cold.lazyToolsTokens})`);

    // -------------------------------------------------------------------------
    // [3/15] Anti-RCE Auth & Origin checks
    // -------------------------------------------------------------------------
    logStep(3, 'Anti-RCE Bearer Token & Origin header enforcement');
    const healthz = await apiJson(baseUrl, '/healthz');
    assert.equal(healthz.status, 200);
    assert.deepEqual(healthz.json, { ok: true });

    const unauth = await apiJson(baseUrl, '/api/bootstrap');
    assert.equal(unauth.status, 401, 'Missing Bearer token must return 401');

    const badToken = await apiJson(baseUrl, '/api/bootstrap', { token: 'invalid-token-0000' });
    assert.equal(badToken.status, 401, 'Wrong Bearer token must return 401');

    const evilOrigin = await apiJson(baseUrl, '/api/bootstrap', {
      token,
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilOrigin.status, 403, 'Disallowed Origin must return 403');

    const bootstrapOk = await apiJson(baseUrl, '/api/bootstrap', {
      token,
      headers: { Origin: `http://127.0.0.1:${started.port}` },
    });
    assert.equal(bootstrapOk.status, 200, 'Valid Bearer + loopback Origin must return 200');
    assert.ok(Array.isArray(bootstrapOk.json.spaces) && bootstrapOk.json.spaces.length >= 1);
    assert.ok(Array.isArray(bootstrapOk.json.genes) && bootstrapOk.json.genes.length >= 10);

    // Also verify WS rejects unauthenticated handshake
    await assert.rejects(
      () => connectWs(`ws://127.0.0.1:${started.port}/ws?sessionId=default-session&lastSeq=0`),
      /401|Unexpected server response/i,
      'WS without token must be rejected',
    );
    logPass('/healthz 200, missing/bad token 401, evil Origin 403, valid Bearer 200, unauth WS rejected');

    // Configure gateways cleanly pointing to mock gateway with working model routing
    const putGw = await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          {
            id: 'mock-8317',
            name: 'Mock 8317 Pool',
            baseUrl: mockGateway.baseUrl,
            apiKeys: ['sk-working-key'],
            enabled: true,
          },
        ],
      },
    });
    assert.equal(putGw.status, 200);

    const putRouting = await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        modelRouting: {
          chat: { gatewayId: 'mock-8317', modelId: 'mock-chat' },
          planner: { gatewayId: 'mock-8317', modelId: 'mock-planner' },
          executor: { gatewayId: 'mock-8317', modelId: 'mock-executor' },
          reviewer: { gatewayId: 'mock-8317', modelId: 'mock-reviewer' },
          visionHelper: { gatewayId: 'mock-8317', modelId: 'mock-vision' },
          reasoningHelper: { gatewayId: 'mock-8317', modelId: 'mock-planner' },
          judge: { gatewayId: 'mock-8317', modelId: 'mock-judge' },
        },
      },
    });
    assert.equal(putRouting.status, 200);

    // Probe models endpoint
    const modelsRes = await apiJson(baseUrl, '/api/gateways/models', { token });
    assert.equal(modelsRes.status, 200);

    // -------------------------------------------------------------------------
    // [4/15] ToolSearch zero-schema lazy loading
    // -------------------------------------------------------------------------
    logStep(4, 'ToolSearch zero-schema cold start & dynamic <= 5 activation');
    const toolSearchSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'ToolSearch Test' },
    });
    assert.ok(toolSearchSessionRes.status === 200 || toolSearchSessionRes.status === 201);
    const tsSessionId = toolSearchSessionRes.json.id;

    const initialSchemas = daemon.toolRegistry.getActiveToolSchemas(tsSessionId).map((t) => t.name).sort();
    assert.deepEqual(
      initialSchemas,
      ['edit_file', 'read_file', 'run_shell', 'tool_search', 'write_file'],
      'Initial active schemas must contain ONLY 4 core tools + tool_search',
    );

    const reqIndexBeforeTs = mockGateway.requests.length;
    const tsWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${tsSessionId}&lastSeq=0`);
    const tsSend = await apiJson(baseUrl, `/api/sessions/${tsSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[TRIGGER_TOOL_SEARCH] take a screenshot' },
    });
    assert.ok(tsSend.status === 200 || tsSend.status === 202);
    await tsWs.waitForEvent((e) => e.type === 'run.finished', 8000, 'ToolSearch run.finished');
    await tsWs.close();

    const tsGatewayReqs = mockGateway.requests.slice(reqIndexBeforeTs);
    assert.ok(tsGatewayReqs.length >= 2, 'Expected at least 2 LLM turns for tool_search -> follow-up');
    const firstTurnTools = (tsGatewayReqs[0].body.tools || []).map((t) => t.function?.name).sort();
    assert.deepEqual(
      firstTurnTools,
      ['edit_file', 'read_file', 'run_shell', 'tool_search', 'write_file'],
      'Outbound turn 1 LLM payload must contain zero lazy tool schemas',
    );
    const secondTurnTools = (tsGatewayReqs[1].body.tools || []).map((t) => t.function?.name);
    assert.ok(
      secondTurnTools.includes('capture_screenshot'),
      'Outbound turn 2 LLM payload must include activated capture_screenshot schema',
    );

    const capped = daemon.toolRegistry.searchAndActivate('cap-test-session', 'a', 20);
    assert.ok(capped.length <= 5, `ToolSearch activation cap must be <= 5, got ${capped.length}`);
    logPass('ToolSearch kept 5 initial schemas and dynamically activated capture_screenshot (<= 5 cap)');

    // -------------------------------------------------------------------------
    // [5/15] Pi /fork tree isolation (zero context sediment)
    // -------------------------------------------------------------------------
    logStep(5, 'Pi /fork真树状会话隔离 (zero sibling context sediment)');
    const forkSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Fork Isolation Session' },
    });
    const forkSessionId = forkSessionRes.json.id;

    const rootMsg = daemon.sessionTree.appendMessage({
      sessionId: forkSessionId,
      role: 'user',
      content: 'SHARED_ROOT_INTENT',
    });
    daemon.sessionTree.appendMessage({
      sessionId: forkSessionId,
      role: 'assistant',
      content: 'BRANCH_A_SECRET_SEDIMENT',
    });

    const forkRes = await apiJson(baseUrl, `/api/sessions/${forkSessionId}/fork`, {
      token,
      method: 'POST',
      body: { fromMessageId: rootMsg.id, branchLabel: 'Branch B' },
    });
    assert.equal(forkRes.status, 200);
    assert.ok(forkRes.json.activeLeafId, 'Fork must return activeLeafId');

    daemon.sessionTree.appendMessage({
      sessionId: forkSessionId,
      role: 'user',
      content: 'BRANCH_B_CLEAN_FOLLOWUP',
    });

    const chain = daemon.sessionTree.getAncestryChain(forkSessionId);
    const chainContents = chain.map((m) => m.content);
    assert.ok(chainContents.includes('SHARED_ROOT_INTENT'), 'Branch B ancestry must include root intent');
    assert.ok(chainContents.includes('BRANCH_B_CLEAN_FOLLOWUP'), 'Branch B ancestry must include Branch B message');
    assert.ok(
      !chainContents.some((c) => c.includes('BRANCH_A_SECRET_SEDIMENT')),
      'Branch B ancestry MUST contain zero messages from Branch A',
    );
    const jsonlMirror = path.join(dataDir, 'sessions', `${forkSessionId}.jsonl`);
    assert.ok(fs.existsSync(jsonlMirror), 'Session JSONL mirror must exist on disk');
    logPass('Branch B ancestry contains root + Branch B only, zero Branch A sediment');

    // -------------------------------------------------------------------------
    // [6/15] lastSeq WS resumable streaming
    // -------------------------------------------------------------------------
    logStep(6, 'WebSocket lastSeq lossless resumable streaming');
    const resumeSessionId = forkSessionId;
    const ws1 = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${resumeSessionId}&lastSeq=0`);
    const ev1 = daemon.streamBuffer.push(resumeSessionId, 'text.delta', { delta: 'chunk-1' });
    await ws1.waitForEvent((e) => e.seq === ev1.seq, 3000, 'ev1 on ws1');
    const recordedLastSeq = ev1.seq;
    await ws1.close();

    // Emit 3 events while client is disconnected
    const ev2 = daemon.streamBuffer.push(resumeSessionId, 'text.delta', { delta: 'chunk-2' });
    const ev3 = daemon.streamBuffer.push(resumeSessionId, 'text.delta', { delta: 'chunk-3' });
    const ev4 = daemon.streamBuffer.push(resumeSessionId, 'run.finished', { ok: true });

    const ws2 = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${resumeSessionId}&lastSeq=${recordedLastSeq}`,
    );
    await ws2.waitForEvent((e) => e.seq === ev4.seq, 4000, 'replayed ev4 on ws2');
    const replayedSeqs = ws2.events.map((e) => e.seq);
    assert.deepEqual(replayedSeqs, [ev2.seq, ev3.seq, ev4.seq], 'Replayed seqs must match missing events in order with 0 duplicates');
    await ws2.close();
    logPass(`Replayed seqs [${replayedSeqs.join(', ')}] strictly > lastSeq=${recordedLastSeq} without duplicates`);

    // -------------------------------------------------------------------------
    // [7/15] Codex Enter (inject) mid-turn steering & Tab (queue) next-turn queue
    // -------------------------------------------------------------------------
    logStep(7, 'Codex Enter (inject) mid-turn steering & Tab (queue) next-turn execution');
    const steerSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Steer & Queue Session' },
    });
    const steerSessionId = steerSessionRes.json.id;
    const steerWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${steerSessionId}&lastSeq=0`);
    const gate = mockGateway.setSlowStreamGate();

    const slowSend = await apiJson(baseUrl, `/api/sessions/${steerSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[SLOW_STREAM] build module', mode: 'normal' },
    });
    assert.ok(slowSend.status === 200 || slowSend.status === 202);

    // Wait until slow stream actually starts streaming chunk 1
    await steerWs.waitForEvent(
      (e) => e.type === 'text.delta' && String(e.payload?.delta || '').includes('Slow stream started'),
      6000,
      'slow stream first text.delta',
    );
    assert.equal(daemon.agentLoop.isRunning(steerSessionId), true, 'Session must be actively running mid-turn');

    const injectRes = await apiJson(baseUrl, `/api/sessions/${steerSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[STEER] adjust tone', mode: 'inject' },
    });
    assert.ok(injectRes.status === 200 || injectRes.status === 202);
    assert.equal(injectRes.json.accepted, true);
    assert.equal(injectRes.json.mode, 'inject');

    const queueRes = await apiJson(baseUrl, `/api/sessions/${steerSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[QUEUED_TURN] follow up', mode: 'queue' },
    });
    assert.ok(queueRes.status === 200 || queueRes.status === 202);
    assert.equal(queueRes.json.accepted, true);
    assert.equal(queueRes.json.mode, 'queue');

    // Release slow stream gate now that both mid-run inject & queue were dispatched
    gate.release();

    // Wait for queued turn response to land in session messages
    await waitFor(
      async () => {
        const treeRes = await apiJson(baseUrl, `/api/sessions/${steerSessionId}/tree`, { token });
        const contents = (treeRes.json?.nodes || []).map((n) => String(n.content || ''));
        return contents.some((c) => c.includes('Executed queued follow-up turn.'));
      },
      { timeoutMs: 10000, intervalMs: 50, label: 'queued follow-up turn completion' },
    );

    const hasQueueUpdate = steerWs.events.some((e) => e.type === 'queue.updated');
    assert.ok(hasQueueUpdate, 'Expected queue.updated WS event during inject/queue');
    assert.ok(
      steerWs.events.some((e) => e.type === 'text.delta' && String(e.payload?.delta || '').includes('slow stream complete')),
      'Active slow stream must complete without being aborted by inject',
    );
    const steerDelivered = mockGateway.requests.some((r) => r.rawBody.includes('[STEER] adjust tone'));
    assert.ok(steerDelivered, 'Injected steering prompt must be delivered to the model');
    await steerWs.close();
    logPass('Mid-turn Enter inject delivered without abort, and Tab queued turn auto-executed');

    // -------------------------------------------------------------------------
    // [8/15] Cowork Safety Guard (rm -rf, Remove-Item -Recurse, ../escape.txt)
    // -------------------------------------------------------------------------
    logStep(8, 'Cowork Safety Guard interception & explicit rejection');
    // Unit-level policy verification across all 3 destructive signatures
    const evalRm = daemon.safetyGuard.evaluate('run_shell', { command: 'rm -rf /tmp/foo' }, 'auto', workspaceDir);
    assert.equal(evalRm.allowed, false);
    assert.equal(evalRm.requiresApproval, true);

    const evalPs = daemon.safetyGuard.evaluate(
      'run_shell',
      { command: 'Remove-Item -Recurse C:\\temp' },
      'auto',
      workspaceDir,
    );
    assert.equal(evalPs.allowed, false);
    assert.equal(evalPs.requiresApproval, true);

    const evalEscape = daemon.safetyGuard.evaluate(
      'write_file',
      { path: '../escape.txt', content: 'escape' },
      'workspace',
      workspaceDir,
    );
    assert.equal(evalEscape.allowed, false);
    assert.equal(evalEscape.requiresApproval, true);

    // End-to-end AgentLoop + approvals queue + /api/approvals/:id/decide rejection
    const guardSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Safety Guard Session' },
    });
    const guardSessionId = guardSessionRes.json.id;
    const escapeTarget = path.resolve(workspaceDir, '../escape.txt');
    if (fs.existsSync(escapeTarget)) fs.unlinkSync(escapeTarget);

    await apiJson(baseUrl, `/api/sessions/${guardSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[TRIGGER_ESCAPE_WRITE]' },
    });

    const pendingApproval = await waitFor(
      async () => {
        const res = await apiJson(baseUrl, `/api/approvals?sessionId=${guardSessionId}&status=pending`, { token });
        return (res.json?.approvals || res.json || []).find((a) => a.status === 'pending');
      },
      { timeoutMs: 8000, intervalMs: 30, label: 'pending approval for ../escape.txt' },
    );

    assert.equal(pendingApproval.tool_name, 'write_file');
    assert.equal(fs.existsSync(escapeTarget), false, 'Out-of-workspace file MUST NOT exist before approval');

    const decideRes = await apiJson(baseUrl, `/api/approvals/${pendingApproval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Blocked out-of-workspace write' },
    });
    assert.equal(decideRes.status, 200);

    await waitFor(
      () => !daemon.agentLoop.isRunning(guardSessionId),
      { timeoutMs: 6000, intervalMs: 30, label: 'guard session completion after rejection' },
    );
    assert.equal(fs.existsSync(escapeTarget), false, 'Rejected out-of-workspace write MUST NOT create file');

    // Also test direct pending approval -> rejection for rm -rf /tmp/foo via toolRegistry
    const pendingShellPromise = daemon.toolRegistry.executeTool(
      guardSessionId,
      { id: 'tc_rm_direct', name: 'run_shell', arguments: { command: 'rm -rf /tmp/foo' } },
      { sessionId: guardSessionId, workspaceDir, permissionMode: 'auto' },
    );
    const pendingShellApproval = await waitFor(
      async () => {
        const res = await apiJson(baseUrl, `/api/approvals?sessionId=${guardSessionId}&status=pending`, { token });
        return (res.json?.approvals || res.json || []).find(
          (a) => a.status === 'pending' && a.tool_name === 'run_shell',
        );
      },
      { timeoutMs: 4000, intervalMs: 25, label: 'pending approval for rm -rf' },
    );
    await apiJson(baseUrl, `/api/approvals/${pendingShellApproval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Denied rm -rf' },
    });
    const shellBlockedResult = await pendingShellPromise;
    assert.equal(shellBlockedResult.ok, false);
    assert.equal(shellBlockedResult.blocked, true);
    logPass('Intercepted rm -rf, Remove-Item -Recurse, and ../escape.txt; rejection blocked execution cleanly');

    // -------------------------------------------------------------------------
    // [9/15] Checkpoint Undo
    // -------------------------------------------------------------------------
    logStep(9, 'Checkpoint snapshot & 1-click Undo restoration');
    const undoSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Checkpoint Undo Session' },
    });
    const undoSessionId = undoSessionRes.json.id;
    const undoTargetPath = path.join(workspaceDir, 'undo-target.txt');
    fs.writeFileSync(undoTargetPath, 'ORIGINAL_CONTENT_V1\n', 'utf8');

    const undoWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${undoSessionId}&lastSeq=0`);
    await apiJson(baseUrl, `/api/sessions/${undoSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[TRIGGER_WRITE_FILE]' },
    });
    await undoWs.waitForEvent((e) => e.type === 'run.finished', 8000, 'write_file run.finished');
    await undoWs.close();

    assert.equal(fs.readFileSync(undoTargetPath, 'utf8'), 'MODIFIED_CONTENT_V2\n');

    const cpRes = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/checkpoints`, { token });
    assert.equal(cpRes.status, 200);
    const checkpoints = cpRes.json?.checkpoints || cpRes.json || [];
    assert.ok(checkpoints.length >= 1, 'Expected at least 1 checkpoint recorded');
    const latestCp = checkpoints[checkpoints.length - 1];

    const undoRes = await apiJson(baseUrl, `/api/checkpoints/${latestCp.id}/undo`, {
      token,
      method: 'POST',
    });
    assert.equal(undoRes.status, 200);
    assert.equal(
      fs.readFileSync(undoTargetPath, 'utf8'),
      'ORIGINAL_CONTENT_V1\n',
      'Exact original file content must be restored after checkpoint undo',
    );
    logPass('Checkpoint snapshot captured and Undo restored ORIGINAL_CONTENT_V1 verbatim');

    // -------------------------------------------------------------------------
    // [10/15] Reversible PII redaction & streaming restoration
    // -------------------------------------------------------------------------
    logStep(10, 'Reversible PII/secret redaction & cross-chunk streaming restoration');
    await apiJson(baseUrl, '/api/settings', {
      token,
      method: 'PUT',
      body: { piiRedaction: true },
    });

    const piiSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'PII Redaction Session' },
    });
    const piiSessionId = piiSessionRes.json.id;

    const secretKey = 'sk-secret1234567890abcdef';
    const phoneNum = '13800138000';
    const emailAddr = 'alice@example.com';

    const reqIndexBeforePii = mockGateway.requests.length;
    const piiWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${piiSessionId}&lastSeq=0`);
    await apiJson(baseUrl, `/api/sessions/${piiSessionId}/send`, {
      token,
      method: 'POST',
      body: {
        content: `[PII_TEST] key=${secretKey} phone=${phoneNum} email=${emailAddr}`,
      },
    });
    await piiWs.waitForEvent((e) => e.type === 'run.finished', 8000, 'PII run.finished');

    const piiOutboundReqs = mockGateway.requests.slice(reqIndexBeforePii);
    assert.ok(piiOutboundReqs.length >= 1, 'Expected outbound LLM request for PII test');
    const outboundPayload = piiOutboundReqs[0].rawBody;
    assert.equal(outboundPayload.includes(secretKey), false, 'Outbound payload MUST NOT leak raw API key');
    assert.equal(outboundPayload.includes(phoneNum), false, 'Outbound payload MUST NOT leak raw phone number');
    assert.equal(outboundPayload.includes(emailAddr), false, 'Outbound payload MUST NOT leak raw email');
    assert.match(outboundPayload, /\[\[PII_[A-Z0-9_]+\]\]/, 'Outbound payload must contain [[PII_...]] placeholders');

    const streamedText = piiWs.events
      .filter((e) => e.type === 'text.delta')
      .map((e) => String(e.payload?.delta || ''))
      .join('');
    await piiWs.close();

    assert.ok(streamedText.includes(secretKey), 'Streamed response must restore real API key');
    assert.ok(streamedText.includes(phoneNum), 'Streamed response must restore real phone number');
    assert.ok(streamedText.includes(emailAddr), 'Streamed response must restore real email address');

    await apiJson(baseUrl, '/api/settings', {
      token,
      method: 'PUT',
      body: { piiRedaction: false },
    });
    logPass('Outbound request had 0 raw PII/secrets, and split SSE response restored all 3 values');

    // -------------------------------------------------------------------------
    // [11/15] 8317 Gateway Pool 429 Failover
    // -------------------------------------------------------------------------
    logStep(11, '8317 Gateway Pool multi-key HTTP 429 automatic failover');
    mockGateway.resetRateLimitHits();
    await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          {
            id: 'mock-8317',
            name: 'Mock 8317 Pool',
            baseUrl: mockGateway.baseUrl,
            apiKeys: ['sk-rate-limit-key', 'sk-working-key'],
            enabled: true,
          },
        ],
      },
    });

    const failoverWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${piiSessionId}&lastSeq=0`);
    await apiJson(baseUrl, `/api/sessions/${piiSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: 'Verify 429 key failover' },
    });
    await failoverWs.waitForEvent((e) => e.type === 'run.finished', 8000, '429 failover run.finished');
    await failoverWs.close();

    assert.ok(mockGateway.getRateLimitHits() >= 1, 'Primary key must have hit HTTP 429 before failover');
    logPass(`Hit HTTP 429 (${mockGateway.getRateLimitHits()}x) on primary key and completed via backup key`);

    // Restore clean working key order
    await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          {
            id: 'mock-8317',
            name: 'Mock 8317 Pool',
            baseUrl: mockGateway.baseUrl,
            apiKeys: ['sk-working-key'],
            enabled: true,
          },
        ],
      },
    });

    // -------------------------------------------------------------------------
    // [12/15] Amp Editable Handoff
    // -------------------------------------------------------------------------
    logStep(12, 'Amp Editable Handoff draft -> edit -> commit clean session');
    const draftRes = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/handoff/draft`, {
      token,
      method: 'POST',
      body: { suggestedTargetModelId: 'mock-executor' },
    });
    assert.equal(draftRes.status, 200);
    assert.ok(typeof draftRes.json.markdown === 'string' && draftRes.json.markdown.length > 20);

    const editedMarkdown = `${draftRes.json.markdown}\n\n## Verifier Custom Handoff Note\nCarry forward clean verification context.\n`;
    const commitRes = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/handoff/commit`, {
      token,
      method: 'POST',
      body: {
        markdown: editedMarkdown,
        targetModelId: 'mock-executor',
        title: 'Clean Handoff Session',
      },
    });
    assert.ok(commitRes.status === 200 || commitRes.status === 201);
    const handoffSession = commitRes.json.session;
    assert.ok(handoffSession && handoffSession.id !== undoSessionId);
    assert.equal(handoffSession.model_id, 'mock-executor');

    const handoffTree = await apiJson(baseUrl, `/api/sessions/${handoffSession.id}/tree`, { token });
    assert.ok(
      (handoffTree.json?.nodes || []).some((n) => String(n.content || '').includes('Verifier Custom Handoff Note')),
      'New handoff session must preserve edited handoff markdown',
    );
    logPass(`Handoff committed new session ${handoffSession.id} targeting model mock-executor`);

    // -------------------------------------------------------------------------
    // [13/15] Msty 2-model Split Arena (blind + judge) & Cross-model /review
    // -------------------------------------------------------------------------
    logStep(13, 'Msty Split Arena (blind + Monitor Judge) & Cross-model /review');
    const arenaRes = await apiJson(baseUrl, '/api/arena/run', {
      token,
      method: 'POST',
      body: {
        prompt: 'Write a tiny pure healthcheck handler.',
        modelIds: ['mock-arena-a', 'mock-arena-b'],
        blind: true,
        judgeModelId: 'mock-judge',
        sessionId: undoSessionId,
      },
    });
    assert.equal(arenaRes.status, 200);
    assert.equal(arenaRes.json.blind, true);
    assert.equal(arenaRes.json.candidates.length, 2);
    assert.ok(arenaRes.json.judgeReport, 'Arena with judgeModelId must return judgeReport');
    assert.equal(arenaRes.json.judgeReport.judgeModelId, 'mock-judge');
    assert.ok(arenaRes.json.judgeReport.scores.length === 2);

    const reviewRes = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/review`, {
      token,
      method: 'POST',
      body: { reviewerModelId: 'mock-reviewer' },
    });
    assert.equal(reviewRes.status, 200);
    assert.equal(reviewRes.json.reviewerModelId, 'mock-reviewer');
    assert.equal(reviewRes.json.verdict, 'approve', 'Cross-model /review must parse reviewer JSON verdict=approve');
    assert.ok(Array.isArray(reviewRes.json.findings) && reviewRes.json.findings.length >= 1);
    logPass(`Arena blind judge winner=${arenaRes.json.judgeReport.winnerCandidateId}; /review verdict=${reviewRes.json.verdict}`);

    // -------------------------------------------------------------------------
    // [14/15] Daily budget circuit breaker
    // -------------------------------------------------------------------------
    logStep(14, 'Daily budget circuit breaker (DAILY_BUDGET_EXCEEDED)');
    await apiJson(baseUrl, '/api/settings', {
      token,
      method: 'PUT',
      body: { dailyBudgetUsd: 0.0001 },
    });
    daemon.db.recordUsage({
      sessionId: undoSessionId,
      providerId: 'mock-8317',
      modelId: 'mock-chat',
      roleTag: 'chat',
      promptTokens: 500,
      completionTokens: 200,
      estimatedUsd: 0.01,
    });

    const budgetBlockedRes = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: 'Should exceed daily budget' },
    });
    const budgetErrorText = JSON.stringify(budgetBlockedRes.json || budgetBlockedRes.text);
    assert.ok(
      budgetBlockedRes.status >= 400 || budgetBlockedRes.json?.accepted === false,
      'Send exceeding daily budget must be rejected',
    );
    assert.match(budgetErrorText, /DAILY_BUDGET_EXCEEDED/, 'Rejection must cite DAILY_BUDGET_EXCEEDED');

    await apiJson(baseUrl, '/api/settings', {
      token,
      method: 'PUT',
      body: { dailyBudgetUsd: 10.0 },
    });
    logPass('Daily budget circuit breaker rejected send with DAILY_BUDGET_EXCEEDED');

    // -------------------------------------------------------------------------
    // [15/15] Omarchy colors.toml live watch + screenshot + web/dist + token hygiene
    // -------------------------------------------------------------------------
    logStep(15, 'Omarchy live colors.toml sync (<500ms), headless screenshot, & web/dist CSS var check');
    const themeWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${undoSessionId}&lastSeq=0`);
    const themeStartAt = Date.now();
    fs.writeFileSync(
      omarchyThemePath,
      [
        'background = "#282a36"',
        'foreground = "#f8f8f2"',
        'accent = "#ff79c6"',
        'color0 = "#21222c"',
        'color1 = "#ff5555"',
        'color2 = "#50fa7b"',
        'color3 = "#f1fa8c"',
        'color4 = "#8be9fd"',
        'color5 = "#bd93f9"',
        'color7 = "#bfbfbf"',
        'color8 = "#44475a"',
      ].join('\n'),
      'utf8',
    );

    const themeEvent = await themeWs.waitForEvent(
      (e) =>
        e.type === 'theme.omarchy_updated' &&
        String(e.payload?.tokens?.['--accent'] || '').toLowerCase() === '#ff79c6',
      500,
      'theme.omarchy_updated in <500ms',
    );
    const themeElapsed = Date.now() - themeStartAt;
    assert.equal(String(themeEvent.payload.tokens['--bg-canvas']).toLowerCase(), '#282a36');
    await themeWs.close();

    // Create visual artifact & test /sandbox CSP + real browser snapshot endpoint
    const artifactCreate = await apiJson(baseUrl, `/api/sessions/${undoSessionId}/artifacts`, {
      token,
      method: 'POST',
      body: {
        title: 'Verify Widget',
        category: 'web',
        html: '<!doctype html><html><body style="background:#0d0f14;color:#e6edf3"><h1>OmniKernel Sandbox</h1></body></html>',
        stepCaption: 'Step 1',
      },
    });
    assert.ok(artifactCreate.status === 200 || artifactCreate.status === 201);
    const artifactId = artifactCreate.json.id;
    const sandboxRes = await fetch(`${baseUrl}/sandbox/${artifactId}?token=${encodeURIComponent(token)}`);
    assert.equal(sandboxRes.status, 200);
    const csp = sandboxRes.headers.get('content-security-policy') || '';
    assert.match(csp, /sandbox/i, 'Sandbox route must set CSP sandbox header');

    // Test real headless browser capture (produces PNG when Chrome/Edge is available, else SVG fallback)
    const prevDisableBrowser = process.env.OMNIKERNEL_DISABLE_BROWSER;
    delete process.env.OMNIKERNEL_DISABLE_BROWSER;
    const realSnapRes = await apiJson(baseUrl, `/api/artifacts/${artifactId}/snapshot`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(realSnapRes.status, 200);
    const realSnap = realSnapRes.json.snapshot;
    assert.ok(realSnap && fs.existsSync(realSnap.filePath), 'Artifact snapshot file must exist on disk');
    if (realSnap.fallback === false) {
      assert.equal(realSnap.mimeType, 'image/png');
      const magic = fs.readFileSync(realSnap.filePath).subarray(0, 4);
      assert.deepEqual([...magic], [0x89, 0x50, 0x4e, 0x47], 'Headless browser snapshot must be valid PNG');
    }

    // Explicitly verify OMNIKERNEL_DISABLE_BROWSER=1 deterministic SVG fallback
    process.env.OMNIKERNEL_DISABLE_BROWSER = '1';
    const snapDir = path.join(dataDir, 'snapshots');
    const fallbackSnap = await captureScreenshot({
      url: `${baseUrl}/healthz`,
      outputDir: snapDir,
      filename: 'verify-fallback',
      title: 'Verify Snapshot',
      width: 1280,
      height: 720,
    });
    if (prevDisableBrowser === undefined) {
      delete process.env.OMNIKERNEL_DISABLE_BROWSER;
    } else {
      process.env.OMNIKERNEL_DISABLE_BROWSER = prevDisableBrowser;
    }
    assert.equal(fallbackSnap.fallback, true);
    assert.equal(fallbackSnap.mimeType, 'image/svg+xml');
    assert.ok(fs.existsSync(fallbackSnap.filePath), 'Fallback SVG snapshot file must exist on disk');

    const snapEndpoint = await fetch(
      `${baseUrl}/snapshots/${encodeURIComponent(fallbackSnap.filename)}?token=${encodeURIComponent(token)}`,
    );
    assert.equal(snapEndpoint.status, 200);

    // Verify /mobile SPA route & /api/mobile/pairing
    const mobileHtmlRes = await fetch(`${baseUrl}/mobile`);
    assert.equal(mobileHtmlRes.status, 200);
    assert.match(mobileHtmlRes.headers.get('content-type') || '', /text\/html/i);
    const pairingRes = await apiJson(baseUrl, '/api/mobile/pairing', { token });
    assert.equal(pairingRes.status, 200);
    assert.ok(pairingRes.json.pairingToken && pairingRes.json.url.includes('/mobile?token='));

    // Verify web/dist/index.html built, Hyprland 600-959px responsive CSS, & zero hardcoded colors
    assert.ok(fs.existsSync(WEB_DIST_INDEX), `Frontend bundle missing: ${WEB_DIST_INDEX}`);
    const tokensCss = fs.readFileSync(path.join(REPO_ROOT, 'web', 'src', 'styles', 'tokens.css'), 'utf8');
    assert.match(tokensCss, /min-width:\s*600px.*max-width:\s*959px/s, 'tokens.css must define Hyprland 600-959px breakpoint');
    assert.match(tokensCss, /overflow-x:\s*hidden/, 'tokens.css must enforce zero horizontal overflow');

    const uiFiles = walkFiles(WEB_COMPONENTS_DIR, ['.tsx', '.ts']);
    if (fs.existsSync(WEB_APP_PATH)) uiFiles.push(WEB_APP_PATH);
    assert.ok(uiFiles.length >= 10, 'Expected full React component suite under web/src/components/');

    const forbiddenTailwindPaletteRe =
      /\b(?:bg|text|border|ring|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/;
    const forbiddenHexRe = /#[0-9a-fA-F]{3,8}\b/;
    for (const filePath of uiFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const twMatch = content.match(forbiddenTailwindPaletteRe);
      assert.equal(
        twMatch,
        null,
        `Hardcoded Tailwind color class "${twMatch?.[0]}" found in ${path.relative(REPO_ROOT, filePath)}; bind to tokens.css CSS vars instead`,
      );
      const hexMatch = content.match(forbiddenHexRe);
      assert.equal(
        hexMatch,
        null,
        `Hardcoded hex color "${hexMatch?.[0]}" found in ${path.relative(REPO_ROOT, filePath)}; bind to tokens.css CSS vars instead`,
      );
    }
    logPass(
      `Omarchy theme synced in ${themeElapsed}ms, screenshot (fallback=${realSnap.fallback} + SVG fallback) & /sandbox CSP & /mobile & CSS var purity verified`,
    );

    // -------------------------------------------------------------------------
    // Bonus: Real child-process boot check (`node dist/daemon.mjs`)
    // -------------------------------------------------------------------------
    console.log('\n[Bonus] Real child-process `node dist/daemon.mjs` boot & /healthz + 401 check...');
    const cliPort = await getFreePort();
    const cliDataDir = path.join(tempRoot, 'cli-data');
    fs.mkdirSync(cliDataDir, { recursive: true });
    const child = spawn(process.execPath, [DIST_DAEMON_PATH], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        OMNIKERNEL_HOST: '127.0.0.1',
        OMNIKERNEL_PORT: String(cliPort),
        OMNIKERNEL_DATA_DIR: cliDataDir,
        OMNIKERNEL_WORKSPACE_DIR: workspaceDir,
        OMNIKERNEL_OMARCHY_THEME_PATH: omarchyThemePath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let cliStderr = '';
    child.stderr.on('data', (chunk) => {
      cliStderr += chunk.toString('utf8');
    });
    try {
      const cliBase = `http://127.0.0.1:${cliPort}`;
      await waitFor(
        async () => {
          const r = await fetch(`${cliBase}/healthz`);
          return r.ok;
        },
        { timeoutMs: 8000, intervalMs: 50, label: `CLI daemon healthz (stderr=${cliStderr})` },
      );
      const cliUnauth = await fetch(`${cliBase}/api/bootstrap`);
      assert.equal(cliUnauth.status, 401, 'CLI daemon must reject unauthenticated /api/bootstrap with 401');
      console.log('  PASS: Child process dist/daemon.mjs booted, /healthz=200, /api/bootstrap=401');
    } finally {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }

    console.log('\nALL 15 PHASE 1 VERIFICATION GATES PASSED!');
  } finally {
    if (savedTokenEnv === undefined) {
      delete process.env.OMNIKERNEL_DAEMON_TOKEN;
    } else {
      process.env.OMNIKERNEL_DAEMON_TOKEN = savedTokenEnv;
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    await mockGateway.close().catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      await sleep(150);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

runVerification().catch((err) => {
  console.error('\nPHASE 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
