#!/usr/bin/env node
/**
 * OmniKernel Agent — Phase 3 End-to-End Automated Verification Suite
 *
 * Exercises the REAL compiled Daemon (`dist/daemon.mjs`) with:
 * - Cold-start token budget (< 1,400 Tokens, 0 lazy tokens) + bundle size check (< 1.5 MB)
 * - Real ACP JSON-RPC stdio Node worker lifecycle (initialize, session/new, session/prompt, notifications, shutdown)
 * - Real On-Demand LSP worker (dormant 0 MB -> wake & diagnose TS2322 error -> idle auto-sleep via OMNIKERNEL_LSP_IDLE_MS=500 -> manual sleep)
 * - Real Local Transparent RAG (dormant 0 MB -> index -> query with rerank + file:Lstart-Lend citations -> sleep 0 MB)
 * - Web UI bundle & EcosystemPanel CSS variable purity
 *
 * Cross-platform (Linux / Omarchy / macOS / Windows).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
const WEB_DIST_INDEX = path.join(REPO_ROOT, 'web', 'dist', 'index.html');
const WEB_COMPONENTS_DIR = path.join(REPO_ROOT, 'web', 'src', 'components');
const WEB_APP_PATH = path.join(REPO_ROOT, 'web', 'src', 'App.tsx');

function logStep(index, title) {
  console.log(`\n[${index}/5] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 8000, intervalMs = 40, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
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

async function apiJson(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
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

async function runVerification() {
  if (!fs.existsSync(DIST_DAEMON_PATH)) {
    throw new Error(`Missing ${DIST_DAEMON_PATH}. Run "npm run build" first.`);
  }

  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-verify-p3-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const omarchyDir = path.join(tempRoot, 'omarchy');
  const omarchyThemePath = path.join(omarchyDir, 'colors.toml');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'docs'), { recursive: true });
  fs.mkdirSync(omarchyDir, { recursive: true });
  fs.writeFileSync(omarchyThemePath, 'background = "#0d0f14"\nforeground = "#e6edf3"\naccent = "#58a6ff"\n', 'utf8');

  const savedTokenEnv = process.env.OMNIKERNEL_DAEMON_TOKEN;
  const savedIdleMsEnv = process.env.OMNIKERNEL_LSP_IDLE_MS;
  delete process.env.OMNIKERNEL_DAEMON_TOKEN;
  process.env.OMNIKERNEL_LSP_IDLE_MS = '500';

  let daemon = null;

  try {
    // -------------------------------------------------------------------------
    // [1/5] Cold-start budget (< 1,400 Tokens) & Daemon bundle footprint (< 1.5 MB)
    // -------------------------------------------------------------------------
    logStep(1, 'Cold-start budget (<1,400 tokens, 0 lazy tokens) & lean dist/daemon.mjs (<1.5 MB)');
    const bundleBytes = fs.statSync(DIST_DAEMON_PATH).size;
    assert.ok(
      bundleBytes < 1.5 * 1024 * 1024,
      `dist/daemon.mjs must stay < 1.5 MB (zero static typescript import), got ${(bundleBytes / (1024 * 1024)).toFixed(2)} MB`,
    );

    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      omarchyThemePath,
    });

    const started = await daemon.start();
    const baseUrl = `http://${started.host}:${started.port}`;
    const token = started.token;

    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200);
    assert.ok(coldRes.json.totalTokens < 1400, `Cold-start tokens=${coldRes.json.totalTokens} must be < 1400`);
    assert.equal(coldRes.json.lazyToolsTokens, 0);
    assert.equal(coldRes.json.withinBudget, true);
    logPass(`dist/daemon.mjs=${(bundleBytes / 1024).toFixed(1)} KB (<1.5 MB), cold-start=${coldRes.json.totalTokens}/1400 (lazy=0)`);

    // -------------------------------------------------------------------------
    // [2/5] ACP External Worker (CLI detect + real JSON-RPC stdio worker)
    // -------------------------------------------------------------------------
    logStep(2, 'ACP External Worker auto-detection & real JSON-RPC stdio round-trip');
    const detectRes = await apiJson(baseUrl, '/api/acp/workers/detect', {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(detectRes.status, 200);
    const detectedWorkers = detectRes.json.workers || detectRes.json;
    assert.ok(Array.isArray(detectedWorkers) && detectedWorkers.length >= 4);
    assert.ok(detectedWorkers.some((w) => w.provider === 'claude-code'));
    assert.ok(detectedWorkers.some((w) => w.provider === 'codex'));
    assert.ok(detectedWorkers.some((w) => w.provider === 'opencode'));

    const acpWorkerPath = path.join(tempRoot, 'mock-acp-worker.mjs');
    fs.writeFileSync(
      acpWorkerPath,
      `let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl = buf.indexOf('\\n');
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'mock-acp-cli', version: '1.0.0' } } }) + '\\n');
      } else if (msg.method === 'session/new') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-sess-verify' } }) + '\\n');
      } else if (msg.method === 'session/prompt') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { text: 'ACP_STREAM:' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', output: 'ACP_WORKER_OK:' + String(msg.params?.prompt || '') } }) + '\\n');
      } else if (msg.method === 'shutdown') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null }) + '\\n');
        process.exit(0);
      }
    }
    nl = buf.indexOf('\\n');
  }
});
`,
      'utf8',
    );

    const regRes = await apiJson(baseUrl, '/api/acp/workers', {
      token,
      method: 'POST',
      body: {
        id: 'mock-acp-echo',
        name: 'Mock ACP Echo Worker',
        provider: 'custom',
        command: process.execPath,
        args: [acpWorkerPath],
      },
    });
    assert.ok(regRes.status === 200 || regRes.status === 201);
    const workerObj = regRes.json.worker ?? regRes.json;
    assert.equal(workerObj.id, 'mock-acp-echo');
    assert.equal(workerObj.available, true);

    const promptRes = await apiJson(baseUrl, '/api/acp/workers/mock-acp-echo/prompt', {
      token,
      method: 'POST',
      body: { prompt: 'hello-phase3-acp', cwd: workspaceDir },
    });
    assert.equal(promptRes.status, 200);
    assert.equal(promptRes.json.ok, true);
    assert.equal(promptRes.json.output, 'ACP_WORKER_OK:hello-phase3-acp');

    const delRes = await apiJson(baseUrl, '/api/acp/workers/mock-acp-echo', {
      token,
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.removed, true);
    logPass('ACP detected built-in CLIs, spawned real JSON-RPC stdio worker, prompted & cleaned up');

    // -------------------------------------------------------------------------
    // [3/5] On-Demand LSP (Dormant 0 MB -> Diagnose TS Error -> Auto-Sleep 0 MB)
    // -------------------------------------------------------------------------
    logStep(3, 'On-Demand LSP (dormant 0 MB -> TS2322 diagnosis -> 500ms idle auto-sleep)');
    const lspInitialRes = await apiJson(baseUrl, '/api/lsp/status', { token });
    assert.equal(lspInitialRes.status, 200);
    const lspInitial = lspInitialRes.json.status ?? lspInitialRes.json;
    assert.equal(lspInitial.state, 'sleeping', 'LSP MUST start dormant/sleeping');
    assert.equal(lspInitial.active, false);
    assert.equal(lspInitial.totalMemoryMb, 0, 'Sleeping LSP MUST report 0 MB');
    assert.equal(lspInitial.servers.length, 0);

    const brokenFileRel = path.join('src', 'broken.ts');
    const brokenFileAbs = path.join(workspaceDir, brokenFileRel);
    fs.writeFileSync(
      brokenFileAbs,
      `export function sumNumbers(a: number, b: number): number {
  const result: number = a + 'not-a-number';
  return result;
}
`,
      'utf8',
    );

    const diagRes = await apiJson(baseUrl, '/api/lsp/diagnose', {
      token,
      method: 'POST',
      body: { filePath: brokenFileRel, workspaceDir },
    });
    assert.equal(diagRes.status, 200);
    assert.ok(Array.isArray(diagRes.json.diagnostics) && diagRes.json.diagnostics.length >= 1, 'Expected real TS diagnostic');
    const firstDiag = diagRes.json.diagnostics[0];
    assert.equal(firstDiag.severity, 'error');
    assert.equal(firstDiag.line, 2, 'TS type error must point to line 2');
    assert.match(String(diagRes.json.formatted || ''), /broken\.ts:2:/);
    assert.equal(diagRes.json.status.state, 'ready');
    assert.equal(diagRes.json.status.active, true);
    assert.ok(diagRes.json.status.totalMemoryMb > 0, 'Active LSP must report > 0 MB');

    // Wait for OMNIKERNEL_LSP_IDLE_MS=500 auto-sleep
    const autoSlept = await waitFor(
      async () => {
        const res = await apiJson(baseUrl, '/api/lsp/status', { token });
        const st = res.json?.status ?? res.json;
        return st?.state === 'sleeping' && st?.totalMemoryMb === 0 ? st : null;
      },
      { timeoutMs: 4000, intervalMs: 60, label: 'LSP idle auto-sleep back to sleeping (0 MB)' },
    );
    assert.equal(autoSlept.active, false);
    assert.equal(autoSlept.servers.length, 0);

    // Also verify manual sleep endpoint after waking again
    await apiJson(baseUrl, '/api/lsp/diagnose', {
      token,
      method: 'POST',
      body: { filePath: brokenFileRel, workspaceDir },
    });
    const manualSleepRes = await apiJson(baseUrl, '/api/lsp/sleep', {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(manualSleepRes.status, 200);
    const manualSlept = manualSleepRes.json.status ?? manualSleepRes.json;
    assert.equal(manualSlept.state, 'sleeping');
    assert.equal(manualSlept.totalMemoryMb, 0);
    logPass(`LSP woke on demand (${firstDiag.source} TS${firstDiag.code} at L${firstDiag.line}), auto-slept after 500ms, and manual sleep returned 0 MB`);

    // -------------------------------------------------------------------------
    // [4/5] Local Transparent RAG (Dormant 0 MB -> Index -> Query Citations -> Sleep 0 MB)
    // -------------------------------------------------------------------------
    logStep(4, 'Local Transparent RAG (dormant 0 MB -> index -> BM25+rerank citations -> sleep)');
    const ragInitialRes = await apiJson(baseUrl, '/api/rag/status', { token });
    assert.equal(ragInitialRes.status, 200);
    const ragInitial = ragInitialRes.json.status ?? ragInitialRes.json;
    assert.equal(ragInitial.state, 'dormant', 'RAG MUST start dormant');
    assert.equal(ragInitial.documentsCount, 0);
    assert.equal(ragInitial.chunksCount, 0);
    assert.equal(ragInitial.memoryMb, 0);

    fs.writeFileSync(
      path.join(workspaceDir, 'docs', 'architecture.md'),
      `# Microkernel Architecture

OmniKernel keeps the initial prompt under 1400 tokens.

## Security Invariant

Every daemon API endpoint enforces constant-time Bearer token authentication and Origin validation.
`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'quantum-router.ts'),
      `export function selectQuantumGatewayRoute(latencyMs: number): string {
  if (latencyMs < 50) {
    return 'local-8317-fastlane';
  }
  return 'backup-failover-pool';
}
`,
      'utf8',
    );

    const ragIndexRes = await apiJson(baseUrl, '/api/rag/index', {
      token,
      method: 'POST',
      body: { dirPath: workspaceDir },
    });
    assert.equal(ragIndexRes.status, 200);
    const ragIndexed = ragIndexRes.json.status ?? ragIndexRes.json;
    assert.equal(ragIndexed.state, 'ready');
    assert.ok(ragIndexed.documentsCount >= 3);
    assert.ok(ragIndexed.chunksCount >= 3);
    assert.ok(ragIndexed.memoryMb > 0);

    const chunksRes = await apiJson(baseUrl, '/api/rag/chunks?limit=50&offset=0', { token });
    assert.equal(chunksRes.status, 200);
    assert.ok(Array.isArray(chunksRes.json.chunks) && chunksRes.json.chunks.length >= 3);

    const ragQueryRes = await apiJson(baseUrl, '/api/rag/query', {
      token,
      method: 'POST',
      body: { query: 'selectQuantumGatewayRoute local-8317-fastlane', topK: 5 },
    });
    assert.equal(ragQueryRes.status, 200);
    assert.ok(ragQueryRes.json.chunks.length >= 1, 'Expected matching RAG chunks');
    const topChunk = ragQueryRes.json.chunks[0];
    assert.ok(topChunk.documentPath.includes('quantum-router.ts'));
    assert.ok(topChunk.score > 0);
    assert.ok((topChunk.rerankScore ?? 0) > 0);
    assert.ok(topChunk.metadata?.startLine >= 1);
    assert.ok(topChunk.metadata?.endLine >= topChunk.metadata?.startLine);
    assert.match(String(topChunk.metadata?.citation || ''), /quantum-router\.ts:L\d+-L\d+/);

    const ragSleepRes = await apiJson(baseUrl, '/api/rag/sleep', {
      token,
      method: 'POST',
      body: {},
    });
    assert.equal(ragSleepRes.status, 200);
    const ragSlept = ragSleepRes.json.status ?? ragSleepRes.json;
    assert.equal(ragSlept.state, 'dormant');
    assert.equal(ragSlept.documentsCount, 0);
    assert.equal(ragSlept.chunksCount, 0);
    assert.equal(ragSlept.memoryMb, 0);
    logPass(`RAG indexed ${ragIndexed.chunksCount} chunks, returned citation ${topChunk.metadata.citation}, and slept back to 0 MB`);

    // -------------------------------------------------------------------------
    // [5/5] Web UI bundle & EcosystemPanel CSS Variable Purity
    // -------------------------------------------------------------------------
    logStep(5, 'Web UI bundle & Phase 3 EcosystemPanel CSS variable purity');
    assert.ok(fs.existsSync(WEB_DIST_INDEX), `Missing ${WEB_DIST_INDEX}`);
    assert.ok(
      fs.existsSync(path.join(WEB_COMPONENTS_DIR, 'EcosystemPanel.tsx')),
      'EcosystemPanel.tsx must exist',
    );
    const uiFiles = [...walkFiles(WEB_COMPONENTS_DIR, ['.tsx', '.ts'])];
    if (fs.existsSync(WEB_APP_PATH)) uiFiles.push(WEB_APP_PATH);

    const forbiddenTailwindPaletteRe =
      /\b(?:bg|text|border|ring|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/;
    const forbiddenHexRe = /#[0-9a-fA-F]{3,8}\b/;
    for (const filePath of uiFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.equal(
        content.match(forbiddenTailwindPaletteRe),
        null,
        `Forbidden Tailwind color class in ${path.relative(REPO_ROOT, filePath)}`,
      );
      assert.equal(
        content.match(forbiddenHexRe),
        null,
        `Forbidden hex color in ${path.relative(REPO_ROOT, filePath)}`,
      );
    }
    logPass('web/dist/index.html built and EcosystemPanel.tsx + all UI components have 0 hardcoded colors');

    console.log('\nALL 5 PHASE 3 VERIFICATION GATES PASSED!');
  } finally {
    if (savedTokenEnv === undefined) {
      delete process.env.OMNIKERNEL_DAEMON_TOKEN;
    } else {
      process.env.OMNIKERNEL_DAEMON_TOKEN = savedTokenEnv;
    }
    if (savedIdleMsEnv === undefined) {
      delete process.env.OMNIKERNEL_LSP_IDLE_MS;
    } else {
      process.env.OMNIKERNEL_LSP_IDLE_MS = savedIdleMsEnv;
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      await sleep(150);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

runVerification().catch((err) => {
  console.error('\nPHASE 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
