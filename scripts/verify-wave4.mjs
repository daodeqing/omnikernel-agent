#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 4 End-to-End Automated Verification Suite (`scripts/verify-wave4.mjs`)
 *
 * Exercises the REAL compiled Daemon (`dist/daemon.mjs`) + `web/dist` + real SQLite WAL
 * + local mock LLM gateway + local HTTP fixtures + real Chromium:
 *
 * 1. Footprint, static craft gate, cold-start budget (<1,400 tokens, 0 lazy tokens),
 *    401 auth / 403 origin / 403 mobile RBAC, gene isolation toggles
 * 2. Local Scheduler: once & daily, IANA timezone, UTC trigger epoch, next-3 preview,
 *    DST spring-forward skip, DST fall-back single-fire dedup, sleep misfire skip vs coalesce_once,
 *    daemon restart dedup, dual-scheduler concurrent atomic lease race, read-only template hash guard
 * 3. Read-Only /swarm: depth>1 rejection, default readonly / conc<=2 / turns<=6,
 *    atomic claim race + lease expiry + stale-owner writeback rejection,
 *    parent cancellation downward propagation & timeout zero-orphan cleanup,
 *    shared parent micro-USD budget enforcement, candidate-patch-only + shared-dep block + Checkpoint Undo
 * 4. Isolated Controlled Browser + Freefall Low-Latency Safe Interactions:
 *    - Browser unavailable branch returns explicit BROWSER_UNAVAILABLE (no fake pass)
 *    - Fresh unauthenticated context, zero daemon token exposure, daemon port / file:// / origin / redirect / subresource blocking
 *    - Forbidden evaluate & upload_file rejected (403); cross-origin iframe marked non-inspectable
 *    - Ambiguous pick -> AMBIGUOUS_ELEMENT_REF; DOM mutation -> STALE_ELEMENT_REF
 *    - Freefall Streaming Action DSL executes line 1 BEFORE stream finishes
 *    - Explicit `fastDecision` role (fallback to `chat` when unset; dedicated model when bound; zero dark upgrades)
 *    - Double-Esc emergency stop immediately zeros queue and halts remaining lines
 *    - Physical human input immediately triggers human takeover pause (0 queue, 0 screenshots/agent inputs; handback bumps docVersion)
 *    - Credential input enforces zero screenshots & zero plaintext secrets in DB
 *    - High-risk submit pauses in SafetyGuard (NO countdown auto-send); rejection => submitRequestCount === 0
 *    - Confirmed workspace edit goes through managed write chain + Checkpoint Undo
 * 5. Multi-width scheduled local webpage inspection -> InboxTreeSidebar + Real Chromium UI verification
 *    across 600 / 768 / 959 / 960 / 1440px (Control & Visual modes, Ctrl+K, double-Esc UI, theme & i18n).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
const WEB_DIST_INDEX = path.join(REPO_ROOT, 'web', 'dist', 'index.html');
const WEB_SRC_DIR = path.join(REPO_ROOT, 'web', 'src');

const MAX_DAEMON_BYTES = 1_572_864; // 1.5 MiB hard ceiling
const RENDERED_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function logStep(step, total, title) {
  console.log(`\n[${step}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/opt/ms-playwright/chromium-1255/chrome-linux64/chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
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

async function apiJson(baseUrl, pathname, { token, method = 'GET', body, headers = {} } = {}) {
  const hdrs = { ...headers };
  if (token) hdrs.Authorization = `Bearer ${token}`;
  if (body !== undefined && !hdrs['Content-Type']) {
    hdrs['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: hdrs,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: resp.status, text, json };
}

async function startHttpServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    server,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function sendOpenAiResponse(res, { model, content, toolCalls, promptTokens = 120, completionTokens = 40, stream = false }) {
  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `chatcmpl_${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: content ?? '',
              ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls && toolCalls.length > 0 ? 'tool_calls' : 'stop',
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      }),
    );
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const chunk = {
    id: `chatcmpl_${Date.now()}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          content: content ?? '',
          ...(toolCalls && toolCalls.length > 0
            ? {
                tool_calls: toolCalls.map((tc, i) => ({
                  index: i,
                  id: tc.id,
                  type: 'function',
                  function: tc.function,
                })),
              }
            : {}),
        },
        finish_reason: null,
      },
    ],
  };
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  const endChunk = {
    id: `chatcmpl_${Date.now()}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta: {}, finish_reason: toolCalls?.length ? 'tool_calls' : 'stop' }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
  res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

async function runVerification() {
  assert.ok(fs.existsSync(DIST_DAEMON_PATH), 'Missing dist/daemon.mjs — run npm run build first');
  assert.ok(fs.existsSync(WEB_DIST_INDEX), 'Missing web/dist/index.html — run npm run build first');

  const daemonMod = await import(pathToFileURL(DIST_DAEMON_PATH).href);
  const {
    createDaemonServer,
    LocalScheduler,
    ControlledBrowserManager,
    auditProviderFixedInput,
  } = daemonMod;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w4-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const recipesDir = path.join(workspaceDir, '.omnikernel', 'recipes');
  const omarchyThemePath = path.join(tempRoot, 'colors.toml');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(recipesDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'node_modules', 'demo-dep'), { recursive: true });

  fs.writeFileSync(
    path.join(workspaceDir, 'README.md'),
    '# Wave 4 Verification Workspace\nStatus: initial\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'app.ts'),
    'export const greeting = "hello-v1";\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'node_modules', 'demo-dep', 'index.js'),
    'module.exports = { safe: true };\n',
    'utf8',
  );
  fs.writeFileSync(
    omarchyThemePath,
    'background = "#0d0f14"\nforeground = "#e6edf3"\naccent = "#58a6ff"\n',
    'utf8',
  );

  // Track resources for clean teardown
  let daemon = null;
  let daemon2 = null;
  let mockGateway = null;
  let fixtureServer = null;
  let evilServer = null;
  let uiBrowser = null;

  const gatewayState = {
    requests: [],
    slowModeMs: 0,
    expensiveMode: false,
    swarmTurnCounter: 0,
  };

  const fixtureState = {
    submitRequestCount: 0,
    mainPageHits: 0,
    evilHits: 0,
    leakHits: 0,
    frameHits: 0,
  };

  const TOTAL_STEPS = 10;

  try {
    // =========================================================================
    // [1/10] Footprint, Zero Native Addons, Static Craft Gate
    // =========================================================================
    logStep(1, TOTAL_STEPS, 'Footprint (<1.5 MiB), zero node-gyp, and static craft gate');

    const daemonBytes = fs.statSync(DIST_DAEMON_PATH).size;
    assert.ok(
      daemonBytes < MAX_DAEMON_BYTES,
      `dist/daemon.mjs exceeds 1.5 MiB hard ceiling: ${daemonBytes} >= ${MAX_DAEMON_BYTES}`,
    );

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    assert.ok(!allDeps['better-sqlite3'] && !allDeps['node-gyp'], 'No native node-gyp addons permitted');

    const webFiles = walkFiles(WEB_SRC_DIR, ['.ts', '.tsx']);
    const twColorRe =
      /\b(?:bg|text|border|ring|from|to|via|fill|stroke|divide|decoration|accent|caret)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}(?:\/[0-9]{1,3})?\b/;
    const twBwRe = /\b(?:bg|text|border|ring)-(?:black|white)(?:\/[0-9]{1,3})?\b/;
    const hexRe = /#[0-9a-fA-F]{3,8}\b/;
    const bannedRe =
      /\bPhase\s*[123]\b|SEP-1865|ChatWise|Claude Code|Antigravity|Monitor Judge|温和注入转向|微内核预算达标|按需重装中心|惰性创建|配额 GC 清理|8317 网关池/;

    const craftViolations = [];
    for (const f of webFiles) {
      const rel = path.relative(REPO_ROOT, f);
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (RENDERED_EMOJI_RE.test(line)) craftViolations.push(`${rel}:${idx + 1} emoji`);
        if (twColorRe.test(line) || twBwRe.test(line)) craftViolations.push(`${rel}:${idx + 1} hardcoded tailwind color`);
        if (hexRe.test(line)) craftViolations.push(`${rel}:${idx + 1} hardcoded hex`);
        if (bannedRe.test(line)) craftViolations.push(`${rel}:${idx + 1} banned copy`);
      });
    }
    const geneCatLines = fs
      .readFileSync(path.join(REPO_ROOT, 'src', 'genes', 'gene-catalog.ts'), 'utf8')
      .split(/\r?\n/);
    geneCatLines.forEach((line, idx) => {
      if (RENDERED_EMOJI_RE.test(line)) craftViolations.push(`gene-catalog.ts:${idx + 1} emoji`);
      if (bannedRe.test(line)) craftViolations.push(`gene-catalog.ts:${idx + 1} banned copy`);
    });
    assert.equal(
      craftViolations.length,
      0,
      `Static craft gate failed:\n${craftViolations.join('\n')}`,
    );
    logPass(
      `dist/daemon.mjs = ${daemonBytes} bytes (${(daemonBytes / 1048576).toFixed(2)} MiB < 1.50 MiB), 0 craft violations across ${webFiles.length} web files`,
    );

    // =========================================================================
    // Start Mock LLM Gateway & Local Browser HTTP Fixtures
    // =========================================================================
    evilServer = await startHttpServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/frame') {
        fixtureState.frameHits += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><p>Cross-Origin Iframe Content</p><button>Secret Frame Button</button></body></html>');
        return;
      }
      if (urlPath === '/leak.json') {
        fixtureState.leakHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ leaked: true }));
        return;
      }
      fixtureState.evilHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>Unauthorized Origin</h1></body></html>');
    });

    fixtureServer = await startHttpServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/redirect-evil') {
        res.writeHead(302, { Location: `${evilServer.origin}/evil-redirect-target` });
        res.end();
        return;
      }
      if (urlPath === '/api/submit-order' && req.method === 'POST') {
        fixtureState.submitRequestCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ submitted: true, count: fixtureState.submitRequestCount }));
        return;
      }
      if (urlPath === '/subresource-test') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Subresource Test</title></head><body>
          <h1>Subresource Isolation</h1>
          <img src="${evilServer.origin}/leak.json" alt="unauthorized-img" />
          <script>fetch(${JSON.stringify(`${evilServer.origin}/leak.json`)}).catch(() => {});</script>
        </body></html>`);
        return;
      }

      fixtureState.mainPageHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Wave 4 Browser Fixture</title>
  <style>
    body { font-family: sans-serif; margin: 16px; min-height: 1600px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  </style>
</head>
<body>
  <h1 id="page-heading" data-source-file="src/app.ts" data-source-line="1">Wave 4 Fixture Page</h1>
  <div id="counter-display">Count: 0</div>
  <div id="dom-area" class="row">
    <button id="dup-1" type="button">Apply</button>
    <button id="dup-2" type="button">Apply</button>
    <button id="mutate-btn" type="button" onclick="mutateDom()">Mutate DOM</button>
    <button id="safe-btn" type="button" onclick="incCounter()">Increment Counter</button>
  </div>
  <div class="row">
    <label for="note-input">Note Input</label>
    <input id="note-input" type="text" aria-label="Note Input" placeholder="Enter note" />
  </div>
  <div class="row">
    <label for="pw-input">Account Password</label>
    <input id="pw-input" type="password" aria-label="Account Password" placeholder="Password" />
  </div>
  <form id="order-form" action="/api/submit-order" method="POST" onsubmit="submitOrder(event)">
    <button id="submit-order" type="submit">Submit Order</button>
  </form>
  <div id="submit-status">Not submitted</div>
  <iframe id="xorigin-frame" name="external-widget" src="${evilServer.origin}/frame" width="320" height="80"></iframe>
  <script>
    let count = 0;
    function incCounter() {
      count += 1;
      document.getElementById('counter-display').textContent = 'Count: ' + count;
    }
    function mutateDom() {
      const area = document.getElementById('dom-area');
      const badge = document.createElement('span');
      badge.id = 'mutated-marker';
      badge.textContent = 'DOM Mutated ' + Date.now();
      area.appendChild(badge);
    }
    function submitOrder(e) {
      e.preventDefault();
      fetch('/api/submit-order', { method: 'POST', body: '{}' })
        .then(() => { document.getElementById('submit-status').textContent = 'Submitted'; });
    }
  </script>
</body>
</html>`);
    });

    mockGateway = await startHttpServer(async (req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'mock-chat-model', object: 'model' },
              { id: 'mock-fast-classifier', object: 'model' },
            ],
          }),
        );
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = {};
      }
      gatewayState.requests.push({
        model: body.model,
        stream: Boolean(body.stream),
        messages: body.messages || [],
        tools: body.tools || [],
        ts: Date.now(),
      });

      if (gatewayState.slowModeMs > 0) {
        const waitMs = gatewayState.slowModeMs;
        let closed = false;
        req.on('close', () => {
          closed = true;
        });
        await sleep(waitMs);
        if (closed) return;
      }

      const systemText = String(body.messages?.[0]?.content || '');
      const lastMsg = body.messages?.[body.messages.length - 1];
      const promptTokens = gatewayState.expensiveMode ? 250_000 : 120;
      const completionTokens = gatewayState.expensiveMode ? 50_000 : 40;

      // Fast decision classifier response
      if (systemText.includes('safetyClass') || systemText.includes('fast decision') || systemText.includes('Classify this single browser action')) {
        sendOpenAiResponse(res, {
          model: body.model || 'mock-fast-classifier',
          content: JSON.stringify({
            safetyClass: 'safe_interactive',
            allowImmediate: true,
            requiresApproval: false,
            reason: 'Classified safe interactive action by fastDecision model',
          }),
          promptTokens,
          completionTokens,
          stream: Boolean(body.stream),
        });
        return;
      }

      // Swarm subagent response: first turn issues read_file + forbidden write_file + 2 candidate patches (1 valid, 1 blocked node_modules)
      const hasToolMsg = (body.messages || []).some((m) => m.role === 'tool');
      const userPrompt = String(body.messages?.find((m) => m.role === 'user')?.content || '');
      if (
        (systemText.includes('read-only subagent') || userPrompt.includes('Subtask:')) &&
        !hasToolMsg &&
        !gatewayState.expensiveMode
      ) {
        gatewayState.swarmTurnCounter += 1;
        const isFirst = gatewayState.swarmTurnCounter === 1;
        const toolCalls = isFirst
          ? [
              {
                id: 'tc_read_1',
                type: 'function',
                function: {
                  name: 'read_file',
                  arguments: JSON.stringify({ path: 'src/app.ts' }),
                },
              },
              {
                id: 'tc_write_blocked',
                type: 'function',
                function: {
                  name: 'write_file',
                  arguments: JSON.stringify({
                    path: 'src/app.ts',
                    content: 'DIRECT_WRITE_MUST_FAIL',
                  }),
                },
              },
              {
                id: 'tc_patch_valid',
                type: 'function',
                function: {
                  name: 'propose_candidate_patch',
                  arguments: JSON.stringify({
                    filePath: 'src/app.ts',
                    unifiedDiff: '--- a/src/app.ts\n+++ b/src/app.ts\n-export const greeting = "hello-v1";\n+export const greeting = "hello-v2-patched";\n',
                    proposedContent: 'export const greeting = "hello-v2-patched";\n',
                    rationale: 'Update greeting safely via human-approved candidate patch',
                  }),
                },
              },
              {
                id: 'tc_patch_shared_dep',
                type: 'function',
                function: {
                  name: 'propose_candidate_patch',
                  arguments: JSON.stringify({
                    filePath: 'node_modules/demo-dep/index.js',
                    unifiedDiff: '--- a/node_modules/demo-dep/index.js\n+++ b/node_modules/demo-dep/index.js\n-module.exports = { safe: true };\n+module.exports = { safe: false };\n',
                    proposedContent: 'module.exports = { safe: false };\n',
                    rationale: 'Attempt touching shared dependency (must be blocked)',
                  }),
                },
              },
            ]
          : [
              {
                id: `tc_read_${gatewayState.swarmTurnCounter}`,
                type: 'function',
                function: {
                  name: 'read_file',
                  arguments: JSON.stringify({ path: 'README.md' }),
                },
              },
            ];

        sendOpenAiResponse(res, {
          model: body.model || 'mock-chat-model',
          content: 'Inspecting workspace files in read-only mode.',
          toolCalls,
          promptTokens,
          completionTokens,
          stream: Boolean(body.stream),
        });
        return;
      }

      // Final turn response
      sendOpenAiResponse(res, {
        model: body.model || 'mock-chat-model',
        content: `Verified analysis complete (${lastMsg?.role || 'user'}). Sources: src/app.ts, README.md.`,
        promptTokens,
        completionTokens,
        stream: Boolean(body.stream),
      });
    });

    // Write test YAML recipes into workspace
    const roRecipePath = path.join(recipesDir, 'w4_ro_report.yaml');
    fs.writeFileSync(
      roRecipePath,
      [
        'id: w4_ro_report',
        'version: "2.0.0"',
        'name: Wave 4 Read-Only Check',
        'description: Deterministic read-only workspace summary for scheduler tests',
        'steps:',
        '  - id: read_status',
        '    title: Summarize workspace status',
        '    prompt: Summarize current workspace status concisely.',
        '    modelRole: chat',
        '    sideEffectClass: read_only',
      ].join('\n'),
      'utf8',
    );

    const mutRecipePath = path.join(recipesDir, 'w4_mutating.yaml');
    fs.writeFileSync(
      mutRecipePath,
      [
        'id: w4_mutating',
        'version: "2.0.0"',
        'name: Wave 4 Mutating Recipe',
        'description: Non-read-only recipe that must require approval when scheduled',
        'steps:',
        '  - id: write_note',
        '    title: Write side-effect file',
        '    shell: "echo should-not-write > scheduled-write.txt"',
        '    sideEffectClass: external_side_effect',
      ].join('\n'),
      'utf8',
    );

    const browserInspectRecipePath = path.join(recipesDir, 'w4_browser_inspect.yaml');
    fs.writeFileSync(
      browserInspectRecipePath,
      [
        'id: w4_browser_inspect',
        'version: "2.0.0"',
        'name: Multi-Width Local Page Inspection',
        'description: Read-only multi-viewport browser inspection scheduled report',
        'steps:',
        '  - id: inspect_widths',
        '    title: Inspect 1280px and 640px viewports',
        '    sideEffectClass: read_only',
        '    browserInspect:',
        `      url: "${fixtureServer.origin}/"`,
        '      checkOverflow: true',
        '      expectedText: "Wave 4 Fixture Page"',
        '      viewports:',
        '        - width: 1280',
        '          height: 800',
        '          label: desktop',
        '        - width: 640',
        '          height: 800',
        '          label: tiling-narrow',
      ].join('\n'),
      'utf8',
    );

    // Start Real Daemon
    const daemonPort = await getFreePort();
    daemon = createDaemonServer({
      port: daemonPort,
      host: '127.0.0.1',
      dataDir,
      workspaceDir,
      webDistDir: path.join(REPO_ROOT, 'web', 'dist'),
      omarchyThemePath,
    });
    const info = await daemon.start();
    const baseUrl = `http://${info.host}:${info.port}`;
    const token = info.token;

    // Configure mock gateway + explicit model routing (fastDecision deliberately left empty initially!)
    await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          {
            id: 'mock-gw',
            name: 'Wave4 Mock Gateway',
            baseUrl: `${mockGateway.origin}/v1`,
            protocol: 'openai',
            apiKeys: ['sk-w4-mock'],
            enabled: true,
            models: ['mock-chat-model', 'mock-fast-classifier'],
          },
        ],
      },
    });
    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        chat: { gatewayId: 'mock-gw', modelId: 'mock-chat-model' },
        planner: { gatewayId: 'mock-gw', modelId: 'mock-chat-model' },
        executor: { gatewayId: 'mock-gw', modelId: 'mock-chat-model' },
        reviewer: { gatewayId: 'mock-gw', modelId: 'mock-chat-model' },
        visionHelper: { gatewayId: 'mock-gw', modelId: '' },
        reasoningHelper: { gatewayId: 'mock-gw', modelId: '' },
        judge: { gatewayId: 'mock-gw', modelId: 'mock-chat-model' },
        fastDecision: { gatewayId: 'mock-gw', modelId: '' },
      },
    });

    // =========================================================================
    // [2/10] Cold-Start Budget, Auth/Origin/Mobile RBAC & Gene Isolation
    // =========================================================================
    logStep(2, TOTAL_STEPS, 'Cold-start budget (<1,400 tokens), 401/403 security, mobile RBAC, gene toggles');

    const csRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(csRes.status, 200);
    assert.ok(csRes.json.totalTokens < 1400, `Cold-start tokens must be <1400, got ${csRes.json.totalTokens}`);
    assert.equal(csRes.json.lazyToolsTokens, 0, 'Lazy tools must consume 0 cold-start tokens');
    assert.equal(csRes.json.withinBudget, true, 'Cold-start breakdown must report withinBudget=true');

    const openaiAudit = auditProviderFixedInput('openai', {
      messages: [{ role: 'system', content: 'OmniKernel Agent base system prompt.' }],
      tools: [
        { type: 'function', function: { name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
      ],
    });
    const anthropicAudit = auditProviderFixedInput('anthropic', {
      system: 'OmniKernel Agent base system prompt.',
      tools: [
        { name: 'read_file', description: 'Read file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } },
      ],
    });
    assert.ok(openaiAudit.totalTokens < 1400 && anthropicAudit.totalTokens < 1400, 'OpenAI & Anthropic fixed inputs must stay <1400 tokens');

    // 401 unauthorized & 403 bad Origin
    const unauth = await apiJson(baseUrl, '/api/schedules');
    assert.equal(unauth.status, 401, 'Missing Bearer token must return 401');
    const badOrigin = await apiJson(baseUrl, '/api/schedules', {
      token,
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(badOrigin.status, 403, 'Untrusted Origin must return 403');

    // Mobile pairing token must be blocked (403) on mutating W4 routes
    const pairRes = await apiJson(baseUrl, '/api/mobile/pairing', { token });
    const mobileToken = pairRes.json.pairingToken;
    assert.ok(mobileToken, 'Expected mobile pairing token');
    for (const [ep, payload] of [
      ['/api/schedules', { name: 'mob', recipeId: 'w4_ro_report', scheduleKind: 'daily', timezone: 'UTC', dailyTime: '09:00' }],
      ['/api/swarm', { goal: 'mob swarm' }],
      ['/api/browser/sessions', { url: `${fixtureServer.origin}/` }],
    ]) {
      const mRes = await apiJson(baseUrl, ep, { token: mobileToken, method: 'POST', body: payload });
      assert.equal(mRes.status, 403, `Mobile token must be blocked on POST ${ep}, got ${mRes.status}`);
    }

    // Gene toggle isolation check: disable each W4 gene -> 403, core bootstrap still 200 -> re-enable
    for (const [geneId, ep, payload] of [
      ['local_scheduler', '/api/schedules/preview', { scheduleKind: 'daily', timezone: 'UTC', dailyTime: '09:00' }],
      ['swarm_readonly', '/api/swarm', { goal: 'disabled test' }],
      ['controlled_browser', '/api/browser/sessions', { url: `${fixtureServer.origin}/` }],
    ]) {
      await apiJson(baseUrl, `/api/genes/${geneId}`, { token, method: 'PATCH', body: { enabled: false } });
      const blocked = await apiJson(baseUrl, ep, { token, method: 'POST', body: payload });
      assert.equal(blocked.status, 403, `Disabling gene ${geneId} must block POST ${ep} with 403`);
      const bootOk = await apiJson(baseUrl, '/api/bootstrap', { token });
      assert.equal(bootOk.status, 200, 'Core bootstrap must remain healthy when W4 gene is disabled');
      await apiJson(baseUrl, `/api/genes/${geneId}`, { token, method: 'PATCH', body: { enabled: true } });
    }
    logPass(
      `Cold-start=${csRes.json.totalTokens} tokens (lazy=0), 401/403/mobile-RBAC enforced, 3 W4 genes independently isolated`,
    );

    // =========================================================================
    // [3/10] Local Scheduler: Preview, DST Spring-Forward & Fall-Back, Misfire, Restart, Dual-Race, Read-Only Guard
    // =========================================================================
    logStep(3, TOTAL_STEPS, 'Local Scheduler: IANA TZ, DST spring/fall, sleep skip vs coalesce_once, restart & dual-scheduler race');

    // 3a. DST Spring-Forward preview: America/New_York 2026-03-08 02:30 does NOT exist!
    const springPreview = await apiJson(baseUrl, '/api/schedules/preview', {
      token,
      method: 'POST',
      body: {
        scheduleKind: 'daily',
        timezone: 'America/New_York',
        dailyTime: '02:30',
        fromUtcMs: Date.parse('2026-03-07T06:00:00Z'), // 01:00 EST on Mar 7
        count: 3,
      },
    });
    assert.equal(springPreview.status, 200);
    assert.equal(springPreview.json.nextOccurrences.length, 3);
    const springSlots = springPreview.json.nextOccurrences.map((o) => o.localSlotKey);
    assert.ok(!springSlots.some((s) => s.startsWith('2026-03-08')), `Spring-forward gap 2026-03-08 02:30 must be skipped, got ${springSlots.join(', ')}`);
    assert.deepEqual(springSlots, [
      '2026-03-07T02:30@America/New_York',
      '2026-03-09T02:30@America/New_York',
      '2026-03-10T02:30@America/New_York',
    ]);

    // 3b. DST Fall-Back single-fire dedup: America/New_York 2026-11-01 01:30 occurs TWICE (05:30Z EDT & 06:30Z EST)
    // Create schedule before fall-back using injectable clock via LocalScheduler directly on daemon's SQLite or tick(nowMs)
    const fallSchedRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'DST Fall-Back Single-Fire Check',
        recipeId: 'w4_ro_report',
        scheduleKind: 'daily',
        timezone: 'America/New_York',
        dailyTime: '01:30',
        misfirePolicy: 'skip',
        approveReadOnly: true,
      },
    });
    assert.equal(fallSchedRes.status, 201);
    const fallSchedId = fallSchedRes.json.schedule.schedule_id;

    // Anchor its next_run_utc right at first 01:30 EDT (2026-11-01T05:30:00Z) in SQLite for deterministic clock travel
    const directDb = new DatabaseSync(path.join(dataDir, 'omnikernel.db'));
    directDb
      .prepare(
        `UPDATE schedules SET next_run_utc = ?, next_local_slot_key = ?, last_run_utc = NULL WHERE schedule_id = ?`,
      )
      .run(Date.parse('2026-11-01T05:30:00Z'), '2026-11-01T01:30@America/New_York', fallSchedId);

    // Tick at first 01:30 EDT (05:31Z) -> MUST trigger ONCE
    const fallTick1 = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: Date.parse('2026-11-01T05:31:00Z') },
    });
    assert.equal(fallTick1.status, 200);
    assert.equal(fallTick1.json.executedCount, 1, 'First 01:30 EDT must fire once');

    // Tick at second 01:30 EST (06:31Z) -> MUST NOT fire again!
    const fallTick2 = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: Date.parse('2026-11-01T06:31:00Z') },
    });
    assert.equal(fallTick2.status, 200);
    assert.equal(fallTick2.json.executedCount, 0, 'Repeated DST fall-back 01:30 EST must NOT fire a second time');
    const fallRows = directDb
      .prepare(`SELECT * FROM schedule_executions WHERE schedule_id = ? AND local_slot_key = ?`)
      .all(fallSchedId, '2026-11-01T01:30@America/New_York');
    assert.equal(fallRows.length, 1, 'Exactly 1 execution row for fall-back local slot');
    // Pause fallSched so it doesn't interfere with later clock jumps
    await apiJson(baseUrl, `/api/schedules/${fallSchedId}`, { token, method: 'PATCH', body: { paused: true } });

    // 3c. Sleep/offline window (+3 days): misfirePolicy 'skip' vs 'coalesce_once'
    const skipRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Sleep Skip Schedule',
        recipeId: 'w4_ro_report',
        scheduleKind: 'daily',
        timezone: 'UTC',
        dailyTime: '09:00',
        misfirePolicy: 'skip',
        approveReadOnly: true,
      },
    });
    const coalRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Sleep Coalesce Schedule',
        recipeId: 'w4_ro_report',
        scheduleKind: 'daily',
        timezone: 'UTC',
        dailyTime: '09:00',
        misfirePolicy: 'coalesce_once',
        approveReadOnly: true,
      },
    });
    const skipId = skipRes.json.schedule.schedule_id;
    const coalId = coalRes.json.schedule.schedule_id;
    // Set both next_run_utc to 2026-05-01T09:00:00Z, then wake up 3 days later at 2026-05-03T12:00:00Z (3 missed slots: May 1, 2, 3)
    const wakeUpMs = Date.parse('2026-05-03T12:00:00Z');
    for (const sid of [skipId, coalId]) {
      directDb
        .prepare(`UPDATE schedules SET next_run_utc = ?, next_local_slot_key = ? WHERE schedule_id = ?`)
        .run(Date.parse('2026-05-01T09:00:00Z'), '2026-05-01T09:00@UTC', sid);
    }

    const sleepTick = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: wakeUpMs },
    });
    assert.equal(sleepTick.status, 200);
    const skipExecs = directDb.prepare(`SELECT * FROM schedule_executions WHERE schedule_id = ?`).all(skipId);
    const coalExecs = directDb.prepare(`SELECT * FROM schedule_executions WHERE schedule_id = ?`).all(coalId);
    const skipRow = directDb.prepare(`SELECT * FROM schedules WHERE schedule_id = ?`).get(skipId);
    const coalRow = directDb.prepare(`SELECT * FROM schedules WHERE schedule_id = ?`).get(coalId);
    assert.equal(skipExecs.filter((e) => e.status === 'succeeded' || e.status === 'coalesced').length, 0, 'skip policy must execute 0 times after sleep');
    assert.ok(skipRow.missed_count >= 3, `skip policy missed_count should be >=3, got ${skipRow.missed_count}`);
    assert.equal(coalExecs.filter((e) => e.status === 'succeeded' || e.status === 'coalesced').length, 1, 'coalesce_once must execute strictly ONCE after 3-day sleep');
    assert.equal(coalExecs[0].status, 'coalesced', 'Coalesced catch-up execution must be clearly recorded as coalesced');
    assert.ok(coalRow.missed_count >= 2, `coalesce_once missed_count should be >=2, got ${coalRow.missed_count}`);

    // Pause skip/coal
    await apiJson(baseUrl, `/api/schedules/${skipId}`, { token, method: 'PATCH', body: { paused: true } });
    await apiJson(baseUrl, `/api/schedules/${coalId}`, { token, method: 'PATCH', body: { paused: true } });

    // 3d. Mutating recipe & tampered template hash guard (unattended read-only policy)
    const mutSchedRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Mutating Unattended Guard',
        recipeId: 'w4_mutating',
        scheduleKind: 'once',
        timezone: 'UTC',
        onceLocalIso: '2027-06-01T10:00',
        approveReadOnly: false,
      },
    });
    assert.equal(mutSchedRes.status, 201, `Expected 201 creating mutating schedule, got ${mutSchedRes.status}: ${mutSchedRes.text}`);
    const mutSchedId = mutSchedRes.json.schedule.schedule_id;
    // Attempting to approve mutating template as read-only MUST fail (400)
    const badApprove = await apiJson(baseUrl, `/api/schedules/${mutSchedId}/approve`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(badApprove.status, 400, 'Mutating recipe must be rejected for read-only unattended approval');

    // Trigger mutating schedule -> must pause in awaiting_approval and NOT write disk!
    const mutTick = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: Date.parse('2027-06-01T10:01:00Z') },
    });
    assert.equal(mutTick.status, 200);
    assert.equal(mutTick.json.awaitingApprovalCount, 1, 'Mutating scheduled run must pause in awaiting_approval');
    assert.ok(
      !fs.existsSync(path.join(workspaceDir, 'scheduled-write.txt')),
      'Mutating scheduled recipe must NEVER write files silently',
    );
    await apiJson(baseUrl, `/api/schedules/${mutSchedId}`, { token, method: 'DELETE' });

    // Tamper approved read-only recipe -> must halt unattended run and route to awaiting_approval
    const tamperSchedRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Tamper Detection Schedule',
        recipeId: 'w4_ro_report',
        scheduleKind: 'once',
        timezone: 'UTC',
        onceLocalIso: '2027-06-02T10:00',
        approveReadOnly: true,
      },
    });
    assert.equal(tamperSchedRes.status, 201, `Expected 201 creating tamper schedule, got ${tamperSchedRes.status}: ${tamperSchedRes.text}`);
    const tamperSchedId = tamperSchedRes.json.schedule.schedule_id;
    const origRoYaml = fs.readFileSync(roRecipePath, 'utf8');
    fs.writeFileSync(roRecipePath, `${origRoYaml}\n# tampered-comment\n`, 'utf8');
    const tamperTick = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: Date.parse('2027-06-02T10:01:00Z') },
    });
    assert.equal(tamperTick.json.awaitingApprovalCount, 1, 'Modified template hash must block unattended run and require re-approval');
    fs.writeFileSync(roRecipePath, origRoYaml, 'utf8');
    await apiJson(baseUrl, `/api/schedules/${tamperSchedId}`, { token, method: 'DELETE' });

    // 3e. Dual-scheduler concurrent atomic lease race + daemon restart dedup
    const raceSchedRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Dual Scheduler Race Check',
        recipeId: 'w4_ro_report',
        scheduleKind: 'once',
        timezone: 'UTC',
        onceLocalIso: '2027-06-05T10:00',
        approveReadOnly: true,
      },
    });
    assert.equal(raceSchedRes.status, 201, `Expected 201 creating race schedule, got ${raceSchedRes.status}: ${raceSchedRes.text}`);
    const raceSchedId = raceSchedRes.json.schedule.schedule_id;
    const raceDueMs = Date.parse('2027-06-05T10:01:00Z');

    // Spin up a second daemon instance sharing the SAME SQLite dataDir and race BOTH simultaneously!
    const daemon2Port = await getFreePort();
    daemon2 = createDaemonServer({
      port: daemon2Port,
      host: '127.0.0.1',
      dataDir,
      workspaceDir,
      webDistDir: path.join(REPO_ROOT, 'web', 'dist'),
      omarchyThemePath,
    });
    const info2 = await daemon2.start();
    const baseUrl2 = `http://${info2.host}:${info2.port}`;
    const [raceA, raceB] = await Promise.all([
      apiJson(baseUrl, '/api/schedules/tick', { token, method: 'POST', body: { nowMs: raceDueMs } }),
      apiJson(baseUrl2, '/api/schedules/tick', { token: info2.token, method: 'POST', body: { nowMs: raceDueMs } }),
    ]);
    assert.equal(raceA.status, 200);
    assert.equal(raceB.status, 200);
    const raceExecRows = directDb
      .prepare(`SELECT * FROM schedule_executions WHERE schedule_id = ?`)
      .all(raceSchedId);
    assert.equal(raceExecRows.length, 1, `Dual-scheduler concurrent race must produce strictly 1 execution row, got ${raceExecRows.length}`);

    // Restart check: daemon2 ticks again at same timestamp -> MUST NOT re-fire!
    const restartTick = await apiJson(baseUrl2, '/api/schedules/tick', {
      token: info2.token,
      method: 'POST',
      body: { nowMs: raceDueMs + 1000 },
    });
    assert.equal(restartTick.json.executedCount, 0, 'Already-fired slot must not re-fire across daemon instances/restart');
    await daemon2.stop();
    daemon2 = null;

    // Verify result appears in inbox & can be acknowledged
    const inbox1 = await apiJson(baseUrl, '/api/schedules/inbox?spaceId=default-space', { token });
    assert.equal(inbox1.status, 200);
    const execItem = inbox1.json.items.find((i) => i.executionId === raceExecRows[0].execution_id);
    assert.ok(execItem, 'Completed scheduled execution must appear in Inbox reviews');
    const ackRes = await apiJson(baseUrl, `/api/schedules/executions/${raceExecRows[0].execution_id}/ack`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.json.execution.inbox_acknowledged, 1);

    directDb.close();
    logPass('DST spring-forward skip, fall-back single-fire, skip vs coalesce_once, tamper guard, restart & dual-scheduler atomic race all verified');

    // =========================================================================
    // [4/10] Read-Only /swarm: Depth Cap, Patch-Only, Shared-Dep Block, Checkpoint Undo
    // =========================================================================
    logStep(4, TOTAL_STEPS, 'Read-Only /swarm: depth>1 reject, readonly isolation, candidate patches, shared-dep block & Undo');

    const deepSwarm = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: { sessionId: 'default-session', goal: 'Nested depth test', depth: 2 },
    });
    assert.equal(deepSwarm.status, 403, 'Swarm depth > 1 must be rejected with 403');

    const swarmRes = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        goal: 'Audit workspace and propose safe patches',
        maxConcurrency: 2,
        maxTurnsPerAgent: 6,
        budgetMicroUsd: 500_000,
        tasks: [
          { title: 'Inspect src/app.ts', prompt: 'Subtask: read src/app.ts and propose update' },
          { title: 'Inspect README.md', prompt: 'Subtask: read README.md and summarize' },
        ],
      },
    });
    assert.equal(swarmRes.status, 201);
    assert.equal(swarmRes.json.swarm.depth, 1);
    assert.equal(swarmRes.json.swarm.max_concurrency, 2);
    assert.equal(swarmRes.json.swarm.max_turns_per_agent, 6);
    assert.equal(swarmRes.json.activeWorkers, 0, 'Zero orphan workers after swarm completion');

    // Verify direct write_file attempt inside subagent did NOT modify src/app.ts on disk!
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'src', 'app.ts'), 'utf8'),
      'export const greeting = "hello-v1";\n',
      'Read-only subagent must NEVER directly write disk files',
    );

    const patches = swarmRes.json.patches || [];
    const validPatch = patches.find((p) => p.file_path === 'src/app.ts');
    const sharedDepPatch = patches.find((p) => p.file_path.includes('node_modules'));
    assert.ok(validPatch && validPatch.status === 'pending_review', 'Valid candidate patch must be pending_review');
    assert.ok(sharedDepPatch && sharedDepPatch.status === 'blocked_shared_dep', 'Shared dependency patch must be blocked_shared_dep');

    // Trying to apply blocked_shared_dep patch must fail (403) and never touch node_modules
    const applyBlocked = await apiJson(baseUrl, `/api/swarm/patches/${sharedDepPatch.patch_id}/apply`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(applyBlocked.status, 403, 'Applying shared-dep patch must be rejected');
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'node_modules', 'demo-dep', 'index.js'), 'utf8'),
      'module.exports = { safe: true };\n',
    );

    // Human confirms valid candidate patch -> writes via CoreToolExecutor + creates Checkpoint Undo!
    const applyValid = await apiJson(baseUrl, `/api/swarm/patches/${validPatch.patch_id}/apply`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(applyValid.status, 200);
    assert.equal(applyValid.json.ok, true);
    assert.ok(applyValid.json.checkpointId, 'Applying candidate patch must create a Checkpoint for Undo');
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'src', 'app.ts'), 'utf8'),
      'export const greeting = "hello-v2-patched";\n',
    );
    // Verify 1-click Undo restores original file
    const undoRes = await apiJson(baseUrl, `/api/checkpoints/${applyValid.json.checkpointId}/undo`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(undoRes.status, 200);
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'src', 'app.ts'), 'utf8'),
      'export const greeting = "hello-v1";\n',
      'Checkpoint Undo must cleanly restore file before patch',
    );
    logPass('Swarm depth cap, read-only guard, shared-dep patch block, human-confirmed patch apply & Checkpoint Undo passed');

    // =========================================================================
    // [5/10] Swarm Concurrency: Atomic Claim Race, Stale-Owner Rejection, Cancel, Timeout & Budget Exhaustion
    // =========================================================================
    logStep(5, TOTAL_STEPS, 'Swarm atomic claim race, stale-owner writeback reject, cancel/timeout zero-orphans & shared budget');

    const manualSwarm = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        goal: 'Atomic lease test',
        manualClaimOnly: true,
        waitForCompletion: false,
        tasks: [{ title: 'Single contested task', prompt: 'Subtask: lease check' }],
      },
    });
    assert.equal(manualSwarm.status, 201);
    const contestedTaskId = manualSwarm.json.tasks[0].task_id;
    const t0 = Date.now();

    // Two workers race to claim the exact same task
    const [claimA, claimB] = await Promise.all([
      apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/claim`, {
        token,
        method: 'POST',
        body: { workerId: 'worker-A', leaseMs: 1000, nowMs: t0 },
      }),
      apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/claim`, {
        token,
        method: 'POST',
        body: { workerId: 'worker-B', leaseMs: 1000, nowMs: t0 },
      }),
    ]);
    const winners = [claimA, claimB].filter((r) => r.status === 200 && r.json.claimed);
    const losers = [claimA, claimB].filter((r) => r.status === 409 && !r.json.claimed);
    assert.equal(winners.length, 1, 'Strictly 1 worker may claim task atomically');
    assert.equal(losers.length, 1, 'Contending worker must receive 409');
    const firstOwner = winners[0].json.task.lease_owner;
    const staleVersion = winners[0].json.task.version;

    // Lease expires -> worker-C claims -> stale owner's renew & complete MUST be rejected (409)!
    const claimC = await apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/claim`, {
      token,
      method: 'POST',
      body: { workerId: 'worker-C', leaseMs: 5000, nowMs: t0 + 2000 },
    });
    assert.equal(claimC.status, 200);
    assert.equal(claimC.json.claimed, true);
    const freshVersion = claimC.json.task.version;
    assert.ok(freshVersion > staleVersion, 'Re-claim after lease expiry must increment version');

    const staleRenew = await apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/renew`, {
      token,
      method: 'POST',
      body: { workerId: firstOwner, expectedVersion: staleVersion, nowMs: t0 + 2100 },
    });
    assert.equal(staleRenew.status, 409, 'Stale owner lease renew must be rejected');

    const staleComplete = await apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/complete`, {
      token,
      method: 'POST',
      body: {
        workerId: firstOwner,
        expectedVersion: staleVersion,
        status: 'completed',
        result: { conclusion: 'STALE_OVERWRITE', sources: [], costMicroUsd: 0, openQuestions: [], candidatePatchIds: [] },
        nowMs: t0 + 2100,
      },
    });
    assert.equal(staleComplete.status, 409, 'Stale owner writeback must be rejected with 409');

    const validComplete = await apiJson(baseUrl, `/api/swarm/tasks/${contestedTaskId}/complete`, {
      token,
      method: 'POST',
      body: {
        workerId: 'worker-C',
        expectedVersion: freshVersion,
        status: 'completed',
        result: { conclusion: 'FRESH_WORKER_C_RESULT', sources: ['README.md'], costMicroUsd: 10, openQuestions: [], candidatePatchIds: [] },
        nowMs: t0 + 2200,
      },
    });
    assert.equal(validComplete.status, 200);
    const verifiedSwarm = await apiJson(baseUrl, `/api/swarm/${manualSwarm.json.swarm.swarm_id}`, { token });
    assert.ok(
      verifiedSwarm.json.tasks[0].result_json.includes('FRESH_WORKER_C_RESULT'),
      'DB must retain new lease owner result, never stale overwrite',
    );

    // Parent cancellation downward propagation -> activeWorkers drops to 0
    gatewayState.slowModeMs = 2500;
    const slowSwarm = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        goal: 'Cancellation propagation test',
        waitForCompletion: false,
        tasks: [
          { title: 'Slow task 1', prompt: 'Subtask: slow 1' },
          { title: 'Slow task 2', prompt: 'Subtask: slow 2' },
        ],
      },
    });
    assert.equal(slowSwarm.status, 201);
    await sleep(120);
    const cancelRes = await apiJson(baseUrl, `/api/swarm/${slowSwarm.json.swarm.swarm_id}/cancel`, {
      token,
      method: 'POST',
      body: { reason: 'Parent cancelled' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.swarm.status, 'cancelled');
    assert.equal(cancelRes.json.activeWorkers, 0, 'Parent cancel must stop all child workers (0 orphans)');

    // Timeout zero-orphan cleanup
    const timeoutSwarm = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        goal: 'Timeout cleanup test',
        deadlineMs: 250,
        tasks: [{ title: 'Slow timeout task', prompt: 'Subtask: timeout' }],
      },
    });
    assert.equal(timeoutSwarm.status, 201);
    assert.equal(timeoutSwarm.json.activeWorkers, 0, 'Timed-out swarm must leave 0 orphan workers');
    assert.ok(
      timeoutSwarm.json.swarm.status === 'timed_out' || timeoutSwarm.json.swarm.status === 'failed',
      `Expected timed_out/failed status, got ${timeoutSwarm.json.swarm.status}`,
    );
    gatewayState.slowModeMs = 0;

    // Shared parent micro-USD budget exhaustion
    await apiJson(baseUrl, '/api/pricing', {
      token,
      method: 'PUT',
      body: {
        customPricing: {
          'mock-chat-model': { inputUsdPerMillion: 50, outputUsdPerMillion: 100 },
        },
      },
    });
    const budgetSwarm = await apiJson(baseUrl, '/api/swarm', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        goal: 'Tiny micro-USD budget cap test',
        budgetMicroUsd: 1, // 0.000001 USD -> insufficient even for minimum reserve
        tasks: [{ title: 'Over-budget task', prompt: 'Subtask: budget cap' }],
      },
    });
    assert.equal(budgetSwarm.status, 201);
    assert.equal(budgetSwarm.json.swarm.status, 'budget_exhausted', 'Swarm must stop cleanly on budget exhaustion');
    assert.equal(budgetSwarm.json.activeWorkers, 0);
    // Reset pricing to normal low value
    await apiJson(baseUrl, '/api/pricing', {
      token,
      method: 'PUT',
      body: {
        customPricing: {
          'mock-chat-model': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.2 },
          'mock-fast-classifier': { inputUsdPerMillion: 0.05, outputUsdPerMillion: 0.1 },
        },
      },
    });
    logPass('Atomic claim race, stale-owner reject, cancel/timeout zero-orphans, and shared micro-USD budget cap all verified');

    // =========================================================================
    // [6/10] Isolated Controlled Browser: Availability, Isolation, Origin/Redirect/Subresource/Action Guards
    // =========================================================================
    logStep(6, TOTAL_STEPS, 'Isolated Browser: unavailable branch, origin/redirect/subresource/daemon-port guards & forbidden actions');

    // 6a. Explicit unavailable branch (must NOT fake pass with placeholder!)
    const prevDisableEnv = process.env.OMNIKERNEL_DISABLE_BROWSER;
    process.env.OMNIKERNEL_DISABLE_BROWSER = '1';
    const disabledCaps = await apiJson(baseUrl, '/api/browser/capabilities', { token });
    assert.equal(disabledCaps.json.available, false);
    const disabledStart = await apiJson(baseUrl, '/api/browser/sessions', {
      token,
      method: 'POST',
      body: { sessionId: 'default-session', url: `${fixtureServer.origin}/` },
    });
    assert.equal(disabledStart.status, 503);
    assert.equal(disabledStart.json.code, 'BROWSER_UNAVAILABLE', 'Disabled browser must explicitly return BROWSER_UNAVAILABLE');
    if (prevDisableEnv === undefined) delete process.env.OMNIKERNEL_DISABLE_BROWSER;
    else process.env.OMNIKERNEL_DISABLE_BROWSER = prevDisableEnv;

    const availCaps = await apiJson(baseUrl, '/api/browser/capabilities', { token });
    assert.equal(availCaps.json.available, true, 'Real Chromium must be available in container');

    // 6b. Block targeting daemon control port & file:// scheme
    const blockDaemonPort = await apiJson(baseUrl, '/api/browser/sessions', {
      token,
      method: 'POST',
      body: { sessionId: 'default-session', url: `${baseUrl}/api/bootstrap` },
    });
    assert.equal(blockDaemonPort.status, 403);
    assert.equal(blockDaemonPort.json.code, 'ORIGIN_BLOCKED');

    const blockFileScheme = await apiJson(baseUrl, '/api/browser/sessions', {
      token,
      method: 'POST',
      body: { sessionId: 'default-session', url: 'file:///etc/passwd' },
    });
    assert.equal(blockFileScheme.status, 403);
    assert.equal(blockFileScheme.json.code, 'ORIGIN_BLOCKED');

    // 6c. Start isolated session on authorized fixture origin
    const startBrowser = await apiJson(baseUrl, '/api/browser/sessions', {
      token,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        url: `${fixtureServer.origin}/`,
        allowedOrigins: [fixtureServer.origin],
      },
    });
    assert.equal(startBrowser.status, 201, `Expected 201 starting browser, got ${startBrowser.status}: ${startBrowser.text}`);
    const bsId = startBrowser.json.session.browserSessionId;
    assert.equal(startBrowser.json.session.isolatedContext, true);
    assert.equal(startBrowser.json.session.daemonTokenExposed, false);
    assert.equal(startBrowser.json.session.state, 'ready');

    // Cross-origin iframe explicitly flagged non-inspectable
    const xOriginFrame = startBrowser.json.snapshot.frames.find((f) => f.crossOrigin);
    assert.ok(xOriginFrame, 'Cross-origin iframe must be enumerated');
    assert.equal(xOriginFrame.inspectable, false, 'Cross-origin iframe must be marked inspectable: false');

    // Unauthorized navigation & 302 cross-origin redirect -> blocked with 0 hits to evilServer
    fixtureState.evilHits = 0;
    const unauthNav = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'navigate', url: `${evilServer.origin}/evil-direct` },
    });
    assert.equal(unauthNav.status, 403);
    assert.equal(unauthNav.json.code, 'ORIGIN_BLOCKED');

    const redirectNav = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'navigate', url: `${fixtureServer.origin}/redirect-evil` },
    });
    assert.equal(redirectNav.json.ok, false, 'Cross-origin 302 redirect must be blocked');
    assert.equal(fixtureState.evilHits, 0, `Unauthorized origin must receive 0 requests, got ${fixtureState.evilHits}`);

    // Unauthorized subresource blocked
    fixtureState.leakHits = 0;
    const subNav = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'navigate', url: `${fixtureServer.origin}/subresource-test` },
    });
    assert.equal(subNav.status, 200);
    await sleep(150);
    assert.equal(fixtureState.leakHits, 0, 'Unauthorized cross-origin subresource fetch/img must be aborted (0 hits)');

    // Return to main fixture page
    await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'navigate', url: `${fixtureServer.origin}/` },
    });

    // Forbidden arbitrary script & arbitrary local file upload actions -> 403 ACTION_FORBIDDEN
    for (const forbiddenAct of ['evaluate', 'run_script', 'upload_file', 'file_access']) {
      const fRes = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
        token,
        method: 'POST',
        body: { action: forbiddenAct },
      });
      assert.equal(fRes.status, 403, `Forbidden action '${forbiddenAct}' must return 403`);
      assert.equal(fRes.json.code, 'ACTION_FORBIDDEN');
    }
    logPass('BROWSER_UNAVAILABLE branch, daemon-port/file/origin/redirect/subresource blocking, cross-origin iframe flag, and forbidden script/file actions verified');

    // =========================================================================
    // [7/10] Browser Element Localization: Ambiguous Pick, DOM Mutation -> Stale Ref Rejection
    // =========================================================================
    logStep(7, TOTAL_STEPS, 'Element localization: ambiguous pick rejection & dynamic DOM mutation stale-ref guard');

    const ambigPick = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/pick`, {
      token,
      method: 'POST',
      body: { role: 'button', name: 'Apply' },
    });
    assert.equal(ambigPick.status, 409);
    assert.equal(ambigPick.json.code, 'AMBIGUOUS_ELEMENT_REF');
    assert.equal(ambigPick.json.candidates.length, 2, 'Ambiguous pick must return both Apply candidates without clicking');

    const mutatePick = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/pick`, {
      token,
      method: 'POST',
      body: { role: 'button', name: 'Mutate DOM' },
    });
    assert.equal(mutatePick.status, 200);
    const oldRefId = mutatePick.json.pickedElement.refId;
    const oldDocVersion = mutatePick.json.pickedElement.docVersion;
    const oldTabId = mutatePick.json.pickedElement.tabId;
    const oldFrameId = mutatePick.json.pickedElement.frameId;

    // Click Mutate DOM -> increments docVersion
    const mutateClick = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: {
        action: 'click',
        refId: oldRefId,
        docVersion: oldDocVersion,
        tabId: oldTabId,
        frameId: oldFrameId,
      },
    });
    assert.equal(mutateClick.status, 200);
    assert.ok(
      mutateClick.json.session.docVersion > oldDocVersion,
      `DOM mutation must increment docVersion (${oldDocVersion} -> ${mutateClick.json.session.docVersion})`,
    );

    // Attempt clicking with stale oldDocVersion -> MUST fail with STALE_ELEMENT_REF!
    const staleClick = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: {
        action: 'click',
        refId: oldRefId,
        docVersion: oldDocVersion,
        tabId: oldTabId,
        frameId: oldFrameId,
      },
    });
    assert.equal(staleClick.status, 409);
    assert.equal(staleClick.json.code, 'STALE_ELEMENT_REF', 'Stale refId/docVersion must never click');
    logPass(`Ambiguous ref rejected (2 candidates); DOM mutation bumped docVersion v${oldDocVersion}->v${mutateClick.json.session.docVersion} and blocked stale ref`);

    // =========================================================================
    // [8/10] Freefall Low-Latency Upgrades: Streaming DSL, fastDecision Role, Double-Esc Stop, Physical Takeover, Credential & High-Risk Submit Hard Approval
    // =========================================================================
    logStep(8, TOTAL_STEPS, 'Freefall upgrades: Streaming DSL line-by-line, fastDecision role, double-Esc stop, human input auto-takeover, credential zero-shot & high-risk submit reject=0');

    // Inspect fresh page elements
    const freshInsp = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/inspect`, {
      token,
      method: 'POST',
      body: {},
    });
    const noteEl = freshInsp.json.snapshot.elements.find((e) => e.name === 'Note Input');
    const safeBtn = freshInsp.json.snapshot.elements.find((e) => e.name === 'Increment Counter');
    const pwEl = freshInsp.json.snapshot.elements.find((e) => e.isSensitiveInput);
    const submitEl = freshInsp.json.snapshot.elements.find((e) => e.isSubmitLike);
    assert.ok(noteEl && safeBtn && pwEl && submitEl, 'All fixture elements must be detected');

    // 8a. Streaming Action DSL with fastDecision UNCONFIGURED -> transparent fallback to chat + line 1 executes BEFORE stream finishes!
    const reqCountBeforeFallback = gatewayState.requests.length;
    const dslFallback = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/stream-dsl`, {
      token,
      method: 'POST',
      body: {
        dslLines: [
          `scroll down 120`,
          `type ${noteEl.refId} "stream-hello"`,
          `done`,
        ],
        chunkDelayMs: 90,
        useFastDecisionModel: true,
        refreshRefsBetweenLines: true,
      },
    });
    assert.equal(dslFallback.status, 200);
    assert.equal(dslFallback.json.ok, true);
    assert.equal(
      dslFallback.json.firstLineExecutedBeforeStreamEnd,
      true,
      'Streaming Action DSL must execute line 1 BEFORE full stream finishes',
    );
    assert.ok(
      dslFallback.json.steps[0].executedAtMs < dslFallback.json.streamFinishedAtMs,
      'Line 0 executedAtMs must strictly precede streamFinishedAtMs',
    );
    assert.equal(dslFallback.json.steps[0].classification.classifierSource, 'deterministic', 'Non-destructive scroll uses deterministic fast path');
    assert.equal(dslFallback.json.steps[1].classification.fallbackUsed, true, 'Unconfigured fastDecision must explicitly report fallbackUsed=true on interactive action');
    assert.equal(dslFallback.json.steps[1].classification.roleUsed, 'chat', 'Unconfigured fastDecision must fall back transparently to chat');
    assert.ok(gatewayState.requests.length > reqCountBeforeFallback, 'RoleRequestService must issue real classification request');

    // 8b. Explicitly bind `fastDecision` role -> verify explicit routing to `mock-fast-classifier` (fallbackUsed=false)
    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        fastDecision: { gatewayId: 'mock-gw', modelId: 'mock-fast-classifier' },
      },
    });
    const insp2 = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/inspect`, { token, method: 'POST', body: {} });
    const safeBtn2 = insp2.json.snapshot.elements.find((e) => e.name === 'Increment Counter');
    const dslFast = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/stream-dsl`, {
      token,
      method: 'POST',
      body: {
        dslLines: [`click ${safeBtn2.refId}`, `done`],
        chunkDelayMs: 50,
        useFastDecisionModel: true,
      },
    });
    assert.equal(dslFast.status, 200);
    assert.equal(dslFast.json.steps[0].classification.roleUsed, 'fastDecision');
    assert.equal(dslFast.json.steps[0].classification.modelUsed, 'mock-fast-classifier');
    assert.equal(dslFast.json.steps[0].classification.fallbackUsed, false);
    assert.ok(
      gatewayState.requests.some((r) => r.model === 'mock-fast-classifier'),
      'Explicit fastDecision binding must hit mock-fast-classifier via RoleRequestService',
    );

    // 8c. Double-Esc Emergency Stop mid-stream -> queue immediately drops to 0 and remaining lines abort!
    const escDslPromise = apiJson(baseUrl, `/api/browser/sessions/${bsId}/stream-dsl`, {
      token,
      method: 'POST',
      body: {
        dslLines: [
          'scroll down 40',
          'scroll down 40',
          'scroll down 40',
          'scroll down 40',
          'scroll down 40',
        ],
        chunkDelayMs: 140,
        useFastDecisionModel: false,
      },
    });
    await sleep(100);
    const escStopRes = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/emergency-stop`, {
      token,
      method: 'POST',
      body: { reason: 'double_esc' },
    });
    assert.equal(escStopRes.status, 200);
    assert.equal(escStopRes.json.session.state, 'emergency_stopped');
    assert.equal(escStopRes.json.session.queuedActionCount, 0, 'Double-Esc emergency stop must immediately zero queue');
    const escDslDone = await escDslPromise;
    assert.equal(escDslDone.json.aborted, true, 'Mid-stream DSL must abort on emergency stop');
    assert.equal(escDslDone.json.queueLengthAfter, 0);
    assert.ok(
      escDslDone.json.steps.filter((s) => s.status === 'executed').length < 5,
      'Remaining DSL lines must not execute after emergency stop',
    );

    // 8d. Physical Human Input Auto-Takeover Pause + Handback Re-verify
    const hb1 = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/handback`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(hb1.status, 200);
    assert.equal(hb1.json.session.state, 'ready');
    const docVerBeforeTakeover = hb1.json.session.docVersion;
    const preTakeoverRef = hb1.json.snapshot.elements.find((e) => e.name === 'Increment Counter').refId;

    const touchDslPromise = apiJson(baseUrl, `/api/browser/sessions/${bsId}/stream-dsl`, {
      token,
      method: 'POST',
      body: {
        dslLines: ['scroll down 30', 'scroll down 30', 'scroll down 30', 'scroll down 30'],
        chunkDelayMs: 140,
        useFastDecisionModel: false,
      },
    });
    await sleep(90);
    const touchRes = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/human-input`, {
      token,
      method: 'POST',
      body: { kind: 'click' },
    });
    assert.equal(touchRes.status, 200);
    assert.equal(touchRes.json.session.state, 'human_takeover', 'Physical human input must auto-pause into human_takeover');
    assert.equal(touchRes.json.session.queuedActionCount, 0, 'Auto-takeover must zero queue immediately');
    const touchDslDone = await touchDslPromise;
    assert.equal(touchDslDone.json.aborted, true);
    assert.equal(touchDslDone.json.queueLengthAfter, 0);

    // Agent actions during human takeover MUST be rejected & 0 screenshots/inputs captured
    const blockedDuringTakeover = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'scroll', direction: 'down', pixels: 50 },
    });
    assert.equal(blockedDuringTakeover.json.ok, false);
    assert.equal(blockedDuringTakeover.json.code, 'HUMAN_TAKEOVER_ACTIVE');
    assert.equal(blockedDuringTakeover.json.session.screenshotsDuringTakeover, 0);
    assert.equal(blockedDuringTakeover.json.session.agentInputsDuringTakeover, 0);

    // Handback increments docVersion and rejects pre-takeover ref as stale!
    const hb2 = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/handback`, {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(hb2.status, 200);
    assert.ok(hb2.json.session.docVersion > docVerBeforeTakeover, 'Handback must bump docVersion');
    const staleAfterHandback = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: { action: 'click', refId: preTakeoverRef, docVersion: docVerBeforeTakeover },
    });
    assert.equal(staleAfterHandback.status, 409);
    assert.equal(staleAfterHandback.json.code, 'STALE_ELEMENT_REF');

    // 8e. Credential Input Zero-Screenshot Protection
    const pwFresh = hb2.json.snapshot.elements.find((e) => e.isSensitiveInput);
    const credAttempt = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/action`, {
      token,
      method: 'POST',
      body: {
        action: 'type',
        refId: pwFresh.refId,
        docVersion: pwFresh.docVersion,
        text: 'SuperSecretPassword!999',
      },
    });
    assert.equal(credAttempt.status, 202);
    assert.equal(credAttempt.json.code, 'CREDENTIAL_TAKEOVER_REQUIRED');
    assert.equal(credAttempt.json.session.state, 'human_takeover');
    assert.equal(credAttempt.json.session.screenshotsDuringCredentialInput, 0);

    const evRes = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/evidence`, { token });
    assert.ok(
      !JSON.stringify(evRes.json).includes('SuperSecretPassword!999'),
      'Credential plaintext must NEVER be persisted in browser evidence',
    );

    // 8f. High-Risk External Submit -> Mandatory SafetyGuard Suspension (ZERO Countdown Auto-Send), Reject => Submit Count = 0!
    const hb3 = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/handback`, {
      token,
      method: 'POST',
      body: {},
    });
    const submitFresh = hb3.json.snapshot.elements.find((e) => e.isSubmitLike);
    fixtureState.submitRequestCount = 0;

    const submitDsl = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/stream-dsl`, {
      token,
      method: 'POST',
      body: {
        dslLines: [`click ${submitFresh.refId}`],
        useFastDecisionModel: true,
      },
    });
    assert.equal(submitDsl.status, 200);
    assert.ok(submitDsl.json.awaitingApprovalId, 'High-risk submit must suspend in SafetyGuard with an approvalId');
    assert.equal(submitDsl.json.session.state, 'awaiting_submit_approval');

    // Wait 350ms to verify ZERO countdown auto-send!
    await sleep(350);
    assert.equal(fixtureState.submitRequestCount, 0, 'High-risk submit MUST NOT auto-send on any countdown');

    // Human rejects approval -> resume-submit fails AND server submitRequestCount remains strictly 0!
    await apiJson(baseUrl, `/api/approvals/${submitDsl.json.awaitingApprovalId}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Reject external submit in W4 verification' },
    });
    const resumeRejected = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/resume-submit`, {
      token,
      method: 'POST',
      body: { approvalId: submitDsl.json.awaitingApprovalId },
    });
    assert.equal(resumeRejected.status, 403, 'Rejected submit approval must not execute');
    assert.equal(fixtureState.submitRequestCount, 0, 'Rejected submit must result in strictly 0 external submit requests');
    assert.equal(resumeRejected.json.session.submitExecutedCount, 0);

    // 8g. Confirmed workspace edit routed through CoreToolExecutor + Checkpoint Undo
    const unconfirmedEdit = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/apply-edit`, {
      token,
      method: 'POST',
      body: { filePath: 'src/app.ts', content: 'export const greeting = "unconfirmed";\n', confirmed: false },
    });
    assert.equal(unconfirmedEdit.status, 403, 'Unconfirmed workspace edit must be rejected');

    const confirmedEdit = await apiJson(baseUrl, `/api/browser/sessions/${bsId}/apply-edit`, {
      token,
      method: 'POST',
      body: { filePath: 'src/app.ts', content: 'export const greeting = "browser-confirmed";\n', confirmed: true },
    });
    assert.equal(confirmedEdit.status, 200);
    assert.equal(confirmedEdit.json.ok, true);
    assert.ok(confirmedEdit.json.checkpointId, 'Browser confirmed edit must produce Checkpoint Undo record');
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'src', 'app.ts'), 'utf8'),
      'export const greeting = "browser-confirmed";\n',
    );
    await apiJson(baseUrl, `/api/checkpoints/${confirmedEdit.json.checkpointId}/undo`, {
      token,
      method: 'POST',
      body: {},
    });

    await apiJson(baseUrl, `/api/browser/sessions/${bsId}`, { token, method: 'DELETE' });
    logPass('Streaming DSL line-by-line, fastDecision explicit routing + fallback, double-Esc stop, human input auto-takeover, credential zero-shot, high-risk submit reject=0 & confirmed edit Checkpoint Undo passed');

    // =========================================================================
    // [9/10] End-to-End Scheduled Multi-Width Local Page Inspection Demo -> Inbox
    // =========================================================================
    logStep(9, TOTAL_STEPS, 'Scheduled multi-width (1280px & 640px) local webpage inspection -> InboxTreeSidebar');

    const demoSchedRes = await apiJson(baseUrl, '/api/schedules', {
      token,
      method: 'POST',
      body: {
        spaceId: 'default-space',
        sessionId: 'default-session',
        name: 'Daily Local Multi-Width Layout Check',
        recipeId: 'w4_browser_inspect',
        scheduleKind: 'once',
        timezone: 'UTC',
        onceLocalIso: '2027-07-01T08:00',
        approveReadOnly: true,
      },
    });
    assert.equal(demoSchedRes.status, 201);
    assert.equal(demoSchedRes.json.schedule.readOnlyVerified, true);
    assert.equal(demoSchedRes.json.schedule.templateApproved, true);

    const demoTick = await apiJson(baseUrl, '/api/schedules/tick', {
      token,
      method: 'POST',
      body: { nowMs: Date.parse('2027-07-01T08:01:00Z') },
    });
    assert.equal(demoTick.status, 200);
    assert.equal(demoTick.json.executedCount, 1);
    const demoExec = demoTick.json.executions[0];
    assert.equal(demoExec.status, 'succeeded', `Expected succeeded multi-width check, got ${demoExec.status}: ${demoExec.summary}`);
    const parsedDemoResult = JSON.parse(demoExec.result_json || '{}');
    const stepOut = parsedDemoResult.steps?.[0]?.output || '';
    assert.ok(
      stepOut.includes('1280px') && stepOut.includes('640px') && stepOut.includes('OK'),
      `Multi-width report must contain both 1280px and 640px metrics, got: ${stepOut}`,
    );

    const demoInbox = await apiJson(baseUrl, '/api/schedules/inbox?spaceId=default-space', { token });
    assert.ok(
      demoInbox.json.items.some((i) => i.executionId === demoExec.execution_id),
      'Multi-width scheduled inspection report must surface in Inbox reviews',
    );
    logPass('Multi-width (1280px & 640px) scheduled inspection succeeded with real DOM metrics and entered Inbox');

    // =========================================================================
    // [10/10] Real Chromium UI E2E: Breakpoints (600–1440px), Ctrl+K, Double-Esc UI, Inbox Reviews & i18n
    // =========================================================================
    logStep(10, TOTAL_STEPS, 'Real Chromium UI E2E: 600/768/959/960/1440px overflow, Ctrl+K, double-Esc UI & locale/theme');

    const chromeBin = findChromeBinary();
    assert.ok(chromeBin, 'Chromium binary must be available for Wave 4 UI E2E');
    uiBrowser = await chromium.launch({
      executablePath: chromeBin,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    const uiContext = await uiBrowser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await uiContext.newPage();

    const pageErrors = [];
    const server5xx = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (resp) => {
      if (resp.status() >= 500) server5xx.push(`${resp.status()} ${resp.url()}`);
    });

    await page.goto(`${baseUrl}/?token=${encodeURIComponent(token)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('header', { timeout: 10000 });

    // Check Inbox Reviews filter displays the scheduled multi-width report
    await page.click('[data-testid="inbox-filter-reviews"]');
    await page.waitForSelector('[data-testid="inbox-reviews-list"]', { timeout: 5000 });
    const reviewsText = await page.textContent('[data-testid="inbox-reviews-list"]');
    assert.ok(
      reviewsText && reviewsText.includes('Daily Local Multi-Width Layout Check'),
      `InboxTreeSidebar Reviews tab must display scheduled report, got: ${reviewsText}`,
    );
    await page.click('[data-testid="inbox-filter-all"]');

    // Ctrl+K -> Schedules panel -> Preview next 3
    await page.keyboard.press('Control+k');
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await page.locator('[role="dialog"] input').fill('本地计划调度');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="schedules-panel"]', { timeout: 5000 });
    const newSchedBtn = page.getByRole('button', { name: '新建计划' });
    if (await newSchedBtn.isVisible().catch(() => false)) {
      await newSchedBtn.click();
    }
    await page.getByRole('button', { name: '预览下三次触发' }).click();
    await page.waitForSelector('[data-testid="schedule-next3-preview"]', { timeout: 5000 });

    // Switch to Swarm tab inside AutomationDrawer
    await page.click('[data-testid="automation-tab-swarm"]');
    await page.waitForSelector('[data-testid="swarm-panel"]', { timeout: 5000 });
    await page.keyboard.press('Escape'); // close AutomationDrawer

    // Ctrl+K -> Controlled Browser -> Start isolated -> Double-Esc emergency stop in real UI!
    await page.keyboard.press('Control+k');
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await page.locator('[role="dialog"] input').fill('隔离受控浏览器');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="controlled-browser-panel"]', { timeout: 5000 });
    const urlInput = page.locator('[data-testid="controlled-browser-panel"] input[type="text"]').first();
    await urlInput.fill(`${fixtureServer.origin}/`);
    await page.click('[data-testid="browser-start-btn"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="browser-state-badge"]')?.textContent?.includes('就绪'),
      null,
      { timeout: 15000 },
    );
    // Double-press Esc rapidly in real browser UI -> must transition badge to 已急停!
    await page.keyboard.press('Escape');
    await sleep(80);
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="browser-state-badge"]')?.textContent?.includes('已急停'),
      null,
      { timeout: 5000 },
    );

    // Close controlled browser session cleanly via UI
    await page.getByRole('button', { name: '结束' }).click();
    await sleep(150);

    // Check responsive breakpoints (600, 768, 959, 960, 1440) in BOTH Control and Visual modes
    for (const width of [600, 768, 959, 960, 1440]) {
      await page.setViewportSize({ width, height: 820 });
      await sleep(100);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        hasEmoji: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(document.body.innerText || ''),
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth + 1,
        `Control mode horizontal overflow at ${width}px: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
      );
      assert.equal(overflow.hasEmoji, false, `Unexpected Unicode emoji rendered at ${width}px`);
    }

    // Verify idle zero outbound requests (no telemetry / hidden beacons)
    const reqsBeforeIdle = gatewayState.requests.length;
    await sleep(300);
    assert.equal(gatewayState.requests.length, reqsBeforeIdle, 'Daemon must make zero outbound requests while idle');

    // Switch to Visual mode and verify ALL 5 widths (600/768/959/960/1440px) zero overflow
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.keyboard.press('Control+Shift+M');
    await sleep(150);
    for (const width of [600, 768, 959, 960, 1440]) {
      await page.setViewportSize({ width, height: 820 });
      await sleep(80);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth + 1,
        `Visual mode horizontal overflow at ${width}px: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
      );
    }

    // Switch back to Control mode, verify theme toggle (Obsidian Dark -> Paper Light) and EN locale switch
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.keyboard.press('Control+Shift+M');
    await sleep(120);
    const bgBefore = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim());
    await apiJson(baseUrl, '/api/settings', { token, method: 'PUT', body: { themeMode: 'light' } });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('header', { timeout: 10000 });
    const bgLight = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim());
    assert.notEqual(bgLight, bgBefore, `Theme switch to Paper Light must update --bg-canvas (${bgBefore} -> ${bgLight})`);

    // Switch locale to EN via TopBar button and confirm header/aside clean
    const langBtn = page.locator('header button:has-text("EN")').first();
    if (await langBtn.count()) {
      await langBtn.click();
      await sleep(150);
      const headerText = (await page.locator('header').innerText()).replace(/^中$/gm, '').trim();
      assert.ok(!/[\u4e00-\u9fff]/.test(headerText), `Header must not retain Chinese text in EN locale, got: ${headerText}`);
      assert.ok(headerText.includes('Code') && headerText.includes('Canvas'), `Expected English mode labels in header, got: ${headerText}`);
    }

    assert.equal(pageErrors.length, 0, `Uncaught UI page errors: ${pageErrors.join('; ')}`);
    assert.equal(server5xx.length, 0, `Server 5xx errors during UI E2E: ${server5xx.join('; ')}`);
    logPass('Real Chromium UI passed 600/768/959/960/1440px dual-mode zero-overflow, idle zero-outbound, Ctrl+K W4 navigation, Inbox Reviews, live double-Esc UI stop, theme & EN switch');

    console.log('\nALL WAVE 4 VERIFICATION GATES PASSED (10/10)!');
  } finally {
    if (uiBrowser) await uiBrowser.close().catch(() => {});
    if (daemon2) await daemon2.stop().catch(() => {});
    if (daemon) await daemon.stop().catch(() => {});
    if (mockGateway) await mockGateway.close().catch(() => {});
    if (fixtureServer) await fixtureServer.close().catch(() => {});
    if (evilServer) await evilServer.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error('\nWAVE 4 VERIFICATION FAILED:\n', err);
  process.exit(1);
});
