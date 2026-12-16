#!/usr/bin/env node
/**
 * OmniKernel Agent — Phase 2 End-to-End Automated Verification Suite
 *
 * Exercises the REAL compiled Daemon (`dist/daemon.mjs`), REAL Git Worktrees + symlinks/junctions + GC,
 * REAL in-process TypeScript Extension transpilation & mid-session `/reload` (V1 -> V2),
 * REAL 3-Layer Deterministic Hooks (PreToolUse / PostToolUse / TurnEnd),
 * REAL Goose YAML Recipes Engine (interpolation + parallel steps + SafetyGuard),
 * and REAL isolated `node:vm` Script Mode sandbox.
 *
 * Cross-platform (Linux / Omarchy / macOS / Windows).
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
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
  console.log(`\n[${index}/7] ${title}...`);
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
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

function runGitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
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

async function startMockGateway() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (reqUrl.pathname === '/v1/models' || reqUrl.pathname === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'mock-chat', object: 'model', owned_by: 'mock' }],
        }),
      );
      return;
    }

    if (req.method === 'POST' && (reqUrl.pathname === '/v1/chat/completions' || reqUrl.pathname === '/chat/completions')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      requests.push(body);

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const model = String(body.model || 'mock-chat');
      let lastUserIdx = -1;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : undefined;
      const lastUserContent = String(lastUser?.content || '');
      const hasToolResult =
        lastUserIdx >= 0 &&
        messages.slice(lastUserIdx + 1).some((m) => m.role === 'tool');
      const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool');

      const usage = {
        prompt_tokens: 90,
        completion_tokens: 30,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 10 },
      };

      const sendTextSse = (text) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-p2',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-p2',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage,
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      };

      const sendToolCallSse = (tc) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-p2-tc',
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
                      id: tc.id,
                      type: 'function',
                      function: {
                        name: tc.name,
                        arguments: JSON.stringify(tc.arguments),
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
            id: 'chatcmpl-p2-tc',
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage,
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      };

      if (lastUserContent.includes('[HOOK_BLOCK_TEST]')) {
        if (!hasToolResult) {
          sendToolCallSse({
            id: 'tc_hook_block',
            name: 'write_file',
            arguments: { path: 'hook-blocked.txt', content: 'SHOULD_NOT_EXIST' },
          });
          return;
        }
        sendTextSse(`Hook result observed: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[HOOK_ALLOW_TEST]')) {
        if (!hasToolResult) {
          sendToolCallSse({
            id: 'tc_hook_allow',
            name: 'write_file',
            arguments: { path: 'hook-allowed.txt', content: 'ALLOWED_BY_HOOK_V1\n' },
          });
          return;
        }
        sendTextSse('Allowed write completed and PostToolUse/TurnEnd fired.');
        return;
      }

      if (lastUserContent.includes('[EXT_HOOK_BLOCK_TEST]')) {
        if (!hasToolResult) {
          sendToolCallSse({
            id: 'tc_ext_hook_block',
            name: 'run_shell',
            arguments: { command: 'echo test --forbid-ext-v2' },
          });
          return;
        }
        sendTextSse(`Extension hook observed: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      sendTextSse(`Mock P2 reply: ${lastUserContent.slice(0, 60)}`);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function startHttpHookReceiver() {
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    received.push({
      url: req.url,
      layer: body.layer,
      toolName: body.toolName,
      turnOutput: body.turnOutput,
      body,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ allow: true }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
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

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const events = [];
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS timeout: ${url}`));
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
        events.push(JSON.parse(data.toString('utf8')));
      } catch {
        // ignore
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
    throw new Error(`Missing ${DIST_DAEMON_PATH}. Run "npm run build" first.`);
  }

  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-verify-p2-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const omarchyDir = path.join(tempRoot, 'omarchy');
  const omarchyThemePath = path.join(omarchyDir, 'colors.toml');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(omarchyDir, { recursive: true });
  fs.writeFileSync(omarchyThemePath, 'background = "#0d0f14"\nforeground = "#e6edf3"\naccent = "#58a6ff"\n', 'utf8');

  // Initialize a real git repository + node_modules + .env inside workspaceDir
  runGitSync(workspaceDir, ['init', '-b', 'main']);
  runGitSync(workspaceDir, ['config', 'user.email', 'verifier@omnikernel.local']);
  runGitSync(workspaceDir, ['config', 'user.name', 'OmniKernel Verifier']);
  fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Phase 2 Verify Workspace\n', 'utf8');
  fs.writeFileSync(path.join(workspaceDir, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
  fs.writeFileSync(path.join(workspaceDir, '.env'), 'OMNI_SAMPLE=phase2_secret_env\n', 'utf8');
  fs.mkdirSync(path.join(workspaceDir, 'node_modules', 'fake-pkg'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'node_modules', 'fake-pkg', 'index.js'),
    'export const ok = true;\n',
    'utf8',
  );
  runGitSync(workspaceDir, ['add', 'README.md', '.gitignore']);
  runGitSync(workspaceDir, ['commit', '-m', 'chore: initial workspace commit']);

  const mockGateway = await startMockGateway();
  const hookReceiver = await startHttpHookReceiver();
  const savedTokenEnv = process.env.OMNIKERNEL_DAEMON_TOKEN;
  delete process.env.OMNIKERNEL_DAEMON_TOKEN;

  let daemon = null;

  try {
    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      defaultGatewayUrl: mockGateway.baseUrl,
      defaultApiKey: 'sk-working-key',
      defaultPermissionMode: 'workspace',
      dailyBudgetUsd: 10,
      omarchyThemePath,
    });

    const started = await daemon.start();
    const baseUrl = `http://${started.host}:${started.port}`;
    const token = started.token;

    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        modelRouting: {
          chat: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          planner: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          executor: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          reviewer: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          visionHelper: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          reasoningHelper: { gatewayId: 'default-8317', modelId: 'mock-chat' },
          judge: { gatewayId: 'default-8317', modelId: 'mock-chat' },
        },
      },
    });

    // -------------------------------------------------------------------------
    // [1/7] Cold-start budget (< 1,400 Tokens) & Extension API Guide
    // -------------------------------------------------------------------------
    logStep(1, 'Cold-start budget (<1,400 tokens, 0 lazy tokens) & Extension API Guide');
    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200);
    assert.ok(coldRes.json.totalTokens < 1400, `Cold-start tokens=${coldRes.json.totalTokens} must stay < 1400`);
    assert.equal(coldRes.json.lazyToolsTokens, 0);
    assert.equal(coldRes.json.withinBudget, true);

    const guideRes = await apiJson(baseUrl, '/api/extensions/guide', { token });
    assert.equal(guideRes.status, 200);
    const guideText = typeof guideRes.json === 'string'
      ? guideRes.json
      : guideRes.json?.markdown ?? guideRes.json?.guide ?? guideRes.json?.content ?? guideRes.text;
    assert.ok(guideText.includes('registerTool') && guideText.includes('/reload'));
    logPass(`Cold-start=${coldRes.json.totalTokens}/1400 (lazy=0), EXTENSION_API.md served`);

    // -------------------------------------------------------------------------
    // [2/7] Lazy Git Worktree + Symlink/Junction node_modules + .env + Auto-GC
    // -------------------------------------------------------------------------
    logStep(2, 'Lazy Git Worktree isolation, zero-copy node_modules link, .env copy & Auto-GC');
    const wtSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Worktree Session 1' },
    });
    const wtSessionId = wtSessionRes.json.id;
    const wtWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${wtSessionId}&lastSeq=0`);

    const wtCreateRes = await apiJson(baseUrl, '/api/worktrees', {
      token,
      method: 'POST',
      body: { sessionId: wtSessionId, baseBranch: 'main' },
    });
    assert.ok(wtCreateRes.status === 200 || wtCreateRes.status === 201);
    const wt1 = wtCreateRes.json.worktree ?? wtCreateRes.json;
    assert.ok(wt1.id && fs.existsSync(wt1.worktreePath), 'Worktree directory must exist on disk');
    assert.equal(wt1.linkedNodeModules, true, 'node_modules must be zero-copy linked');
    assert.equal(wt1.linkType, process.platform === 'win32' ? 'junction' : 'symlink');

    const linkedModulesPath = path.join(wt1.worktreePath, 'node_modules');
    assert.ok(fs.lstatSync(linkedModulesPath).isSymbolicLink(), 'worktree node_modules must be a symlink/junction');
    assert.ok(
      fs.existsSync(path.join(linkedModulesPath, 'fake-pkg', 'index.js')),
      'Linked node_modules package must resolve cleanly',
    );
    assert.equal(
      fs.readFileSync(path.join(wt1.worktreePath, '.env'), 'utf8'),
      'OMNI_SAMPLE=phase2_secret_env\n',
      '.env must be safely copied into worktree',
    );

    await wtWs.waitForEvent((e) => e.type === 'worktree.updated', 4000, 'worktree.updated WS event');
    await wtWs.close();

    const gitListBeforeGc = runGitSync(workspaceDir, ['worktree', 'list']);
    assert.ok(gitListBeforeGc.includes(wt1.branchName), 'git worktree list must include created branch');

    // Mark worktree idle & trigger GC with forceAllIdle: true
    daemon.worktreeManager.setWorktreeStatus(wt1.id, 'idle');
    const gcRes = await apiJson(baseUrl, '/api/worktrees/gc', {
      token,
      method: 'POST',
      body: { forceAllIdle: true },
    });
    assert.equal(gcRes.status, 200);
    assert.ok(
      (gcRes.json.prunedIds || gcRes.json.pruned || []).length >= 1,
      'GC must prune idle worktree',
    );
    assert.equal(fs.existsSync(wt1.worktreePath), false, 'Pruned worktree folder must be deleted from disk');
    const gitListAfterGc = runGitSync(workspaceDir, ['worktree', 'list']);
    assert.equal(gitListAfterGc.includes(wt1.branchName), false, 'git worktree list must no longer include pruned branch');
    logPass(`Worktree created (${wt1.linkType} node_modules + .env) and pruned cleanly by GC`);

    // -------------------------------------------------------------------------
    // [3/7] Pi In-Process TS Extension + Mid-Session /reload (V1 -> V2)
    // -------------------------------------------------------------------------
    logStep(3, 'Pi in-process TypeScript extension & mid-session /reload (V1 -> V2)');
    const extDir = path.join(workspaceDir, '.omnikernel', 'extensions');
    fs.mkdirSync(extDir, { recursive: true });
    const extFile = path.join(extDir, 'phase2-live.ts');

    fs.writeFileSync(
      extFile,
      `export interface ProbeArgs { label?: string }
export const metadata = { name: 'phase2-live', version: '1.0.0', description: 'V1 test extension' };
export function activate(api: any) {
  api.registerTool({
    name: 'ext_version_probe',
    description: 'Returns extension version tag',
    keywords: ['probe', 'version', 'phase2'],
    parameters: { type: 'object', properties: { label: { type: 'string' } } }
  }, async (args: ProbeArgs) => 'V1:' + (args.label || 'ok'));
  api.registerCommand('ext-ping', (text: string) => 'PONG_V1:' + text);
}
`,
      'utf8',
    );

    const extSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: 'Extension Reload Session' },
    });
    const extSessionId = extSessionRes.json.id;
    const extWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${extSessionId}&lastSeq=0`);

    // Trigger mid-session /reload via chat send
    const reloadSend1 = await apiJson(baseUrl, `/api/sessions/${extSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '/reload' },
    });
    assert.equal(reloadSend1.status, 200);
    await extWs.waitForEvent((e) => e.type === 'extension.reloaded', 5000, 'extension.reloaded V1');

    const extsV1Res = await apiJson(baseUrl, '/api/extensions', { token });
    assert.equal(extsV1Res.status, 200);
    const liveExtV1 = (extsV1Res.json.extensions || extsV1Res.json).find((e) => e.id === 'phase2-live');
    assert.ok(liveExtV1 && liveExtV1.enabled === true && !liveExtV1.error, `Extension V1 failed: ${liveExtV1?.error}`);
    assert.ok(liveExtV1.toolsRegistered.includes('ext_version_probe'));

    // Cold-start schema count MUST still remain 5 (zero lazy extension schema bloat)
    assert.equal(daemon.toolRegistry.getActiveToolSchemas(extSessionId).length, 5);

    const v1Exec = await daemon.toolRegistry.executeTool(
      extSessionId,
      { id: 'tc_v1', name: 'ext_version_probe', arguments: { label: 'alpha' } },
      { sessionId: extSessionId, workspaceDir, permissionMode: 'workspace' },
    );
    assert.equal(v1Exec.ok, true);
    assert.equal(v1Exec.output, 'V1:alpha');

    const pingV1 = await apiJson(baseUrl, `/api/sessions/${extSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '/ext-ping hi' },
    });
    assert.equal(pingV1.status, 200);
    assert.equal(pingV1.json.output, 'PONG_V1:hi');

    // Update extension to V2 in-place WITHOUT restarting Daemon
    fs.writeFileSync(
      extFile,
      `export interface ProbeArgs { label?: string }
export const metadata = { name: 'phase2-live', version: '2.0.0', description: 'V2 hot-reloaded extension' };
export function activate(api: any) {
  api.registerTool({
    name: 'ext_version_probe',
    description: 'Returns updated V2 extension version tag',
    keywords: ['probe', 'version', 'phase2'],
    parameters: { type: 'object', properties: { label: { type: 'string' } } }
  }, async (args: ProbeArgs) => 'V2:' + (args.label || 'ok'));
  api.registerCommand('ext-ping', (text: string) => 'PONG_V2:' + text);
  api.on('PreToolUse', (payload: Record<string, unknown>) => {
    const args = (payload.toolArgs || {}) as Record<string, unknown>;
    if (payload.toolName === 'run_shell' && String(args.command || '').includes('--forbid-ext-v2')) {
      return { blocked: true, reason: 'Blocked by V2 extension PreToolUse hook' };
    }
  });
}
`,
      'utf8',
    );

    const prevReloadEvents = extWs.events.filter((e) => e.type === 'extension.reloaded').length;
    const reloadSend2 = await apiJson(baseUrl, `/api/sessions/${extSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '/reload' },
    });
    assert.equal(reloadSend2.status, 200);
    await waitFor(
      () => extWs.events.filter((e) => e.type === 'extension.reloaded').length > prevReloadEvents,
      { timeoutMs: 5000, label: 'extension.reloaded V2' },
    );

    const v2Exec = await daemon.toolRegistry.executeTool(
      extSessionId,
      { id: 'tc_v2', name: 'ext_version_probe', arguments: { label: 'beta' } },
      { sessionId: extSessionId, workspaceDir, permissionMode: 'workspace' },
    );
    assert.equal(v2Exec.ok, true);
    assert.equal(v2Exec.output, 'V2:beta');

    const pingV2 = await apiJson(baseUrl, `/api/sessions/${extSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '/ext-ping hi' },
    });
    assert.equal(pingV2.status, 200);
    assert.equal(pingV2.json.output, 'PONG_V2:hi');

    // Also test V2 extension PreToolUse hook blocks tool call during real AgentLoop turn
    await apiJson(baseUrl, `/api/sessions/${extSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[EXT_HOOK_BLOCK_TEST]' },
    });
    await extWs.waitForEvent(
      (e) => e.type === 'hook.blocked' && String(e.payload?.reason || '').includes('V2 extension'),
      6000,
      'extension hook.blocked',
    );
    await extWs.waitForEvent((e) => e.type === 'run.finished', 6000, 'ext hook run.finished');
    await extWs.close();
    logPass('TS extension transpiled & hot-reloaded mid-session V1:alpha -> V2:beta without daemon restart');

    // -------------------------------------------------------------------------
    // [4/7] Claude Code 3-Layer Deterministic Hooks (PreToolUse / PostToolUse / TurnEnd)
    // -------------------------------------------------------------------------
    logStep(4, '3-Layer Deterministic Hooks (PreToolUse block, PostToolUse & TurnEnd)');
    // Windows PowerShell does not reliably forward its redirected stdin to
    // a native child. Pipe the entire fixture JSON explicitly in that shell.
    const hookProgram =
      'node -e "let d=\'\';process.stdin.on(\'data\',c=>d+=c);process.stdin.on(\'end\',()=>{const j=JSON.parse(d||\'{}\');if(String(j.toolArgs?.path||\'\').includes(\'hook-blocked.txt\')){console.log(JSON.stringify({allow:false,reason:\'Blocked by PreToolUse shell hook\'}));process.exit(1);}console.log(JSON.stringify({allow:true}));})"';

    const preHookScript = process.platform === 'win32'
      ? `[Console]::In.ReadToEnd() | ${hookProgram}; exit $LASTEXITCODE`
      : hookProgram;
    const saveHooksRes = await apiJson(baseUrl, '/api/hooks', {
      token,
      method: 'PUT',
      body: {
        hooks: [
          {
            id: 'hook-pre-write',
            name: 'Block hook-blocked.txt',
            layer: 'PreToolUse',
            matcher: 'write_file',
            type: 'shell',
            target: preHookScript,
            enabled: true,
          },
          {
            id: 'hook-post-write',
            name: 'Audit PostToolUse',
            layer: 'PostToolUse',
            matcher: 'write_file',
            type: 'http',
            target: hookReceiver.url,
            enabled: true,
          },
          {
            id: 'hook-turn-end',
            name: 'Audit TurnEnd',
            layer: 'TurnEnd',
            matcher: '*',
            type: 'http',
            target: hookReceiver.url,
            enabled: true,
          },
        ],
      },
    });
    assert.equal(saveHooksRes.status, 200);

    const hookSessionRes = await apiJson(baseUrl, '/api/sessions', {
      token,
      method: 'POST',
      body: { title: '3-Layer Hooks Session' },
    });
    const hookSessionId = hookSessionRes.json.id;
    const hookWs = await connectWs(`ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${hookSessionId}&lastSeq=0`);

    await apiJson(baseUrl, `/api/sessions/${hookSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[HOOK_BLOCK_TEST]' },
    });
    await hookWs.waitForEvent(
      (e) => e.type === 'hook.blocked' && String(e.payload?.reason || '').includes('PreToolUse shell hook'),
      8000,
      'PreToolUse hook.blocked',
    );
    await waitFor(() => !daemon.agentLoop.isRunning(hookSessionId), {
      timeoutMs: 6000,
      label: 'hook block turn finish',
    });
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'hook-blocked.txt')),
      false,
      'hook-blocked.txt MUST NOT be created when PreToolUse hook blocks',
    );

    hookReceiver.received.length = 0;
    await apiJson(baseUrl, `/api/sessions/${hookSessionId}/send`, {
      token,
      method: 'POST',
      body: { content: '[HOOK_ALLOW_TEST]' },
    });
    await waitFor(
      () =>
        hookReceiver.received.some((r) => r.layer === 'PostToolUse' && r.toolName === 'write_file') &&
        hookReceiver.received.some((r) => r.layer === 'TurnEnd'),
      { timeoutMs: 8000, label: 'PostToolUse and TurnEnd HTTP hook callbacks' },
    );
    await hookWs.close();
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'hook-allowed.txt'), 'utf8'),
      'ALLOWED_BY_HOOK_V1\n',
    );
    logPass('PreToolUse blocked write_file (hook.blocked), and PostToolUse + TurnEnd fired on allowed turn');

    // -------------------------------------------------------------------------
    // [5/7] Goose YAML Recipes Engine (Params + Parallel + SafetyGuard)
    // -------------------------------------------------------------------------
    logStep(5, 'Goose Git-versioned YAML Recipes (interpolation, parallel wave, SafetyGuard)');
    const recipesDir = path.join(workspaceDir, '.omnikernel', 'recipes');
    fs.mkdirSync(recipesDir, { recursive: true });
    fs.writeFileSync(
      path.join(recipesDir, 'ci-pipeline.yaml'),
      `id: ci-pipeline
name: Verify CI Pipeline
version: "1.0"
parameters:
  tag:
    description: Release tag
    required: true
steps:
  - id: prep
    title: Prepare build
    shell: node -e "console.log('PREP:{{tag}}')"
  - id: lint
    title: Parallel Lint
    parallel: true
    shell: node -e "console.log('LINT:{{tag}}')"
  - id: unit
    title: Parallel Unit
    parallel: true
    shell: node -e "console.log('UNIT:{{tag}}')"
`,
      'utf8',
    );

    fs.writeFileSync(
      path.join(recipesDir, 'danger-recipe.yaml'),
      `id: danger-recipe
name: Dangerous Cleanup
steps:
  - id: wipe
    title: Dangerous Delete
    shell: rm -rf /tmp/evil
`,
      'utf8',
    );

    const recipesRes = await apiJson(baseUrl, '/api/recipes', { token });
    assert.equal(recipesRes.status, 200);
    const recipeList = recipesRes.json.recipes || recipesRes.json;
    assert.ok(recipeList.some((r) => r.id === 'ci-pipeline'));

    const recipeRunRes = await apiJson(baseUrl, '/api/recipes/run', {
      token,
      method: 'POST',
      body: { recipeId: 'ci-pipeline', params: { tag: 'v2-rc1' } },
    });
    assert.equal(recipeRunRes.status, 200);
    const runOut = recipeRunRes.json.result ?? recipeRunRes.json;
    assert.equal(runOut.ok, true);
    assert.equal(runOut.steps.length, 3);
    assert.ok(runOut.steps.every((s) => s.ok));
    assert.ok(runOut.steps[0].output.includes('PREP:v2-rc1'));
    assert.ok(runOut.steps[1].output.includes('LINT:v2-rc1'));
    assert.ok(runOut.steps[2].output.includes('UNIT:v2-rc1'));

    const dangerRunRes = await apiJson(baseUrl, '/api/recipes/run', {
      token,
      method: 'POST',
      body: { recipeId: 'danger-recipe' },
    });
    const dangerOut = dangerRunRes.json.result ?? dangerRunRes.json;
    assert.equal(dangerOut.ok, false);
    assert.match(JSON.stringify(dangerOut), /rm -rf|deletion|SafetyGuard/i);
    logPass('YAML Recipe interpolated {{tag}}, ran parallel wave, and SafetyGuard blocked rm -rf');

    // -------------------------------------------------------------------------
    // [6/7] Factory / Pi Script Mode Isolated node:vm Sandbox
    // -------------------------------------------------------------------------
    logStep(6, 'Script Mode isolated node:vm sandbox (tools bridge, escape block, timeout)');
    const scriptOkRes = await apiJson(baseUrl, '/api/script-mode/run', {
      token,
      method: 'POST',
      body: {
        sessionId: hookSessionId,
        code: `
          const text = await tools.read_file({ path: 'hook-allowed.txt' });
          console.log('Script read length:', text.length);
          return { text: text.trim(), upper: text.trim().toLowerCase() };
        `,
      },
    });
    assert.equal(scriptOkRes.status, 200);
    const scriptOk = scriptOkRes.json;
    assert.equal(scriptOk.ok, true);
    assert.equal(scriptOk.toolCallsCount, 1);
    assert.ok(scriptOk.logs.some((l) => l.includes('Script read length:')));
    assert.equal(scriptOk.result.text, 'ALLOWED_BY_HOOK_V1');

    // Escape & forbidden-globals probe
    const escapeProbeRes = await apiJson(baseUrl, '/api/script-mode/run', {
      token,
      method: 'POST',
      body: {
        sessionId: hookSessionId,
        code: `
          let ctorBlocked = false;
          try {
            ({}).constructor.constructor('return process')();
          } catch (err) {
            ctorBlocked = true;
          }
          return {
            typeofFetch: typeof fetch,
            typeofProcess: typeof process,
            typeofRequire: typeof require,
            typeofFs: typeof fs,
            typeofHttp: typeof http,
            ctorBlocked,
          };
        `,
      },
    });
    assert.equal(escapeProbeRes.status, 200);
    const escapeProbe = escapeProbeRes.json;
    assert.equal(escapeProbe.ok, true);
    assert.equal(escapeProbe.result.typeofFetch, 'undefined');
    assert.equal(escapeProbe.result.typeofProcess, 'undefined');
    assert.equal(escapeProbe.result.typeofRequire, 'undefined');
    assert.equal(escapeProbe.result.typeofFs, 'undefined');
    assert.equal(escapeProbe.result.typeofHttp, 'undefined');
    assert.equal(escapeProbe.result.ctorBlocked, true, 'Prototype constructor code-gen escape must be blocked');

    // Timeout enforcement
    const timeoutRes = await apiJson(baseUrl, '/api/script-mode/run', {
      token,
      method: 'POST',
      body: {
        sessionId: hookSessionId,
        timeoutMs: 120,
        code: 'while (true) {}',
      },
    });
    assert.equal(timeoutRes.status, 200);
    const timeoutOut = timeoutRes.json;
    assert.equal(timeoutOut.ok, false);
    assert.match(String(timeoutOut.error || ''), /timed out|execution/i);
    logPass('Script Mode executed tools.read_file, blocked fetch/process/require/ctor escapes, and enforced timeout');

    // -------------------------------------------------------------------------
    // [7/7] Web UI bundle & AutomationDrawer CSS Variable Purity & API Alignment
    // -------------------------------------------------------------------------
    logStep(7, 'Web UI bundle, Phase 2 API alignment & AutomationDrawer CSS variable purity');
    assert.ok(fs.existsSync(WEB_DIST_INDEX), `Missing ${WEB_DIST_INDEX}`);
    assert.ok(
      fs.existsSync(path.join(WEB_COMPONENTS_DIR, 'AutomationDrawer.tsx')),
      'AutomationDrawer.tsx must exist',
    );
    const webApiSrc = fs.readFileSync(path.join(REPO_ROOT, 'web', 'src', 'lib', 'api.ts'), 'utf8');
    const runScriptBlockMatch = webApiSrc.match(/runScriptMode\([\s\S]*?\n  \},/);
    assert.ok(runScriptBlockMatch, 'runScriptMode must exist in web/src/lib/api.ts');
    assert.equal(
      /unwrapField<ScriptRunResult>\s*\(\s*res\s*,\s*['"]result['"]\s*\)/.test(runScriptBlockMatch[0]),
      false,
      'web/src/lib/api.ts runScriptMode MUST NOT call unwrapField(res, "result") because ScriptRunResult itself has a .result field',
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
    logPass('web/dist/index.html built and AutomationDrawer + all UI components are 100% CSS-var bound');

    console.log('\nALL 7 PHASE 2 VERIFICATION GATES PASSED!');
  } catch (err) {
    // A Windows lock during teardown must not mask the failing gate.
    console.error('Phase 2 failed before teardown:', err);
    throw err;
  } finally {
    if (savedTokenEnv === undefined) {
      delete process.env.OMNIKERNEL_DAEMON_TOKEN;
    } else {
      process.env.OMNIKERNEL_DAEMON_TOKEN = savedTokenEnv;
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    await hookReceiver.close().catch(() => {});
    await mockGateway.close().catch(() => {});
    await fs.promises.rm(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

runVerification().catch((err) => {
  console.error('\nPHASE 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
