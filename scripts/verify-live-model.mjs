#!/usr/bin/env node
/**
 * Real-Model Live Verification Script (for local verification against 127.0.0.1:8317/v1 or BYOK).
 *
 * Usage:
 *   node scripts/verify-live-model.mjs
 *   OMNIKERNEL_LIVE_GATEWAY_URL=http://127.0.0.1:8317/v1 OMNIKERNEL_LIVE_MODEL=claude-sonnet-4-5 node scripts/verify-live-model.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const GATEWAY_URL = (process.env.OMNIKERNEL_LIVE_GATEWAY_URL || 'http://127.0.0.1:8317/v1').replace(/\/+$/, '');
const API_KEY = process.env.OMNIKERNEL_LIVE_API_KEY || process.env.OMNIKERNEL_DEFAULT_API_KEY || 'sk-local-gateway';
const EXPLICIT_MODEL = process.env.OMNIKERNEL_LIVE_MODEL || '';

async function apiJson(baseUrl, pathname, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function main() {
  console.log(`[live-verify] Probing real gateway at ${GATEWAY_URL}/models ...`);
  const probe = await fetch(`${GATEWAY_URL}/models`, {
    headers: API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {},
    signal: AbortSignal.timeout(5000),
  }).catch((err) => {
    console.error(`[live-verify] Cannot reach ${GATEWAY_URL}/models: ${err.message}`);
    process.exit(1);
  });
  if (!probe.ok) {
    console.error(`[live-verify] Gateway returned HTTP ${probe.status}`);
    process.exit(1);
  }
  const probeData = await probe.json();
  const models = (probeData.data || probeData.models || [])
    .map((m) => (typeof m === 'string' ? m : m.id))
    .filter(Boolean);
  const chosenModel = EXPLICIT_MODEL || models[0];
  assert.ok(chosenModel, 'No model discovered on gateway; set OMNIKERNEL_LIVE_MODEL');
  console.log(`[live-verify] Using live model: ${chosenModel} (${models.length} available)`);

  const daemonMod = await import(pathToFileURL(path.join(REPO_ROOT, 'dist', 'daemon.mjs')).href);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-live-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'hello.ts'), 'export const greet = (name: string) => `Hi, ${name}`;\n');

  const daemon = daemonMod.createDaemonServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    workspaceDir,
    defaultGatewayUrl: GATEWAY_URL,
    defaultApiKey: API_KEY,
  });

  try {
    const started = await daemon.start();
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const token = started.token;

    await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: { chat: { gatewayId: 'default-8317', modelId: chosenModel } },
    });

    console.log('[live-verify] Turn 1: asking real model to read hello.ts and reply...');
    await apiJson(baseUrl, '/api/sessions/default-session/send', {
      token,
      method: 'POST',
      body: {
        content: 'Read hello.ts using read_file and tell me what function it exports in one short sentence.',
        modelOverride: chosenModel,
      },
    });

    const start = Date.now();
    while (Date.now() - start < 60_000) {
      const boot = (await apiJson(baseUrl, '/api/bootstrap', { token })).json;
      const sess = boot.sessions.find((s) => s.id === 'default-session');
      if (sess && sess.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 400));
    }

    const tree = (await apiJson(baseUrl, '/api/sessions/default-session/tree', { token })).json;
    const lastAssistant = [...(tree.nodes || [])].reverse().find((n) => n.role === 'assistant' && n.content);
    assert.ok(lastAssistant, 'Expected a real assistant response');
    console.log('[live-verify] Real assistant reply:', lastAssistant.content.slice(0, 200));

    console.log('[live-verify] Running persistent LLM /compact...');
    const compact = await apiJson(baseUrl, '/api/sessions/default-session/send', {
      token,
      method: 'POST',
      body: { content: '/compact' },
    });
    console.log('[live-verify] /compact result:', {
      compacted: compact.json.compacted,
      mode: compact.json.compactionMode,
      beforeTokens: compact.json.beforeTokens,
      afterTokens: compact.json.afterTokens,
    });
    console.log('\nLIVE MODEL VERIFICATION COMPLETED SUCCESSFULLY!');
  } finally {
    await daemon.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[live-verify] FAILED:', err);
  process.exit(1);
});
