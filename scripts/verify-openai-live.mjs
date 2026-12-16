#!/usr/bin/env node
// Explicit workflow_dispatch only. No saved provider credential is used.
// Build a single request through the same daemon route as the desktop button.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mode = process.argv[2];
const secret = process.env.OMNIKERNEL_OPENAI_TEST_KEY;
delete process.env.OMNIKERNEL_OPENAI_TEST_KEY;
if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    !['probe', 'single'].includes(mode) || (mode === 'single' && !secret?.trim()) || (mode === 'probe' && secret)) {
  throw new Error('Run the manual GitHub job with its designated credential mode.');
}
const original = globalThis.fetch;
const modelId = 'gpt-5.4-mini';
const gatewayId = 'openai-smoke';
const placeholder = randomUUID();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cloud-check-'));
let sent = 0;
let status = 0;
let daemon;
let stage = 'startup';
try {
  const { createDaemonServer } = await import('../dist/daemon.mjs');
  daemon = createDaemonServer({ host: '127.0.0.1', port: 0, workspaceDir: root, dataDir: path.join(root, 'test') });
  const { port } = await daemon.start();
  const local = (route, body, method) => original('http://127.0.0.1:' + port + '/api/' + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(35_000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + daemon.token },
    body: JSON.stringify(body),
  });
  stage = 'settings';
  const saved = await local('settings', {
    strictBudget: true, dailyBudgetUsd: 0.01, conversation: { maxOutputTokens: 128, reasoningEffort: 'low' },
    gateways: [{ id: gatewayId, name: 'Fixed OpenAI test', protocol: 'openai', enabled: true,
      models: [modelId], baseUrl: 'https://api.openai.com', apiKeys: [placeholder] }],
    modelRouting: { chat: { gatewayId, modelId } },
  }, 'PUT');
  if (!saved.ok) throw new Error();
  const target = (await saved.json()).gateways.find(item => item.id === gatewayId);
  if (target?.baseUrl !== 'https://api.openai.com/v1' || target.apiKeys.length) throw new Error();
  stage = 'request validation';
  globalThis.fetch = async (url, init) => {
    const data = JSON.parse(init?.body ?? '{}');
    const allowed = ['model', 'stream', 'messages', 'max_completion_tokens', 'reasoning_effort', 'store'];
    if (sent || url !== 'https://api.openai.com/v1/chat/completions' || init.method !== 'POST' ||
        init.redirect !== 'error' || init.headers.Authorization !== 'Bearer ' + placeholder ||
        Object.keys(data).some(name => !allowed.includes(name)) || data.model !== modelId ||
        data.stream !== false || data.max_completion_tokens !== 128 || data.reasoning_effort !== 'low' ||
        (data.store !== undefined && data.store !== false) ||
        JSON.stringify(data.messages) !== JSON.stringify([{ role: 'user', content: 'Reply with only OK.' }])) {
      throw new Error('Unexpected outbound request blocked');
    }
    // Never persist the credential in SQLite, pass it to the client or send it to a configurable destination.
    sent++;
    stage = 'official API';
    const headers = { 'Content-Type': 'application/json' };
    if (mode === 'single') headers.Authorization = 'Bearer ' + secret.trim();
    const response = await original(url, { method: 'POST', headers, body: init.body, redirect: 'error', signal: init.signal });
    status = response.status;
    return response;
  };
  const result = await local('gateways/check-chat', { gatewayId, modelId, baseUrl: target.baseUrl }, 'POST');
  const data = await result.json();
  if (sent !== 1) throw new Error();
  if (mode === 'probe') {
    if (status !== 401 || result.status !== 422 || !JSON.stringify(data).includes('HTTP 401')) throw new Error();
    console.log('PASS OpenAI API returned HTTP 401 for an unauthenticated POST. No key or paid completion used.');
  } else {
    if (status !== 200 || !result.ok || !data.ok || !data.promptTokens || !data.completionTokens ||
        data.completionTokens > 128 || !(data.estimatedUsd > 0 && data.estimatedUsd < 0.01)) throw new Error();
    console.log('PASS single OpenAI chat check', { modelId, sent, status, promptTokens: data.promptTokens,
      completionTokens: data.completionTokens, estimatedUsd: data.estimatedUsd });
  }
} catch {
  console.error('OpenAI check failed', { mode, stage, sent, status });
  process.exitCode = 1;
} finally {
  globalThis.fetch = original;
  await daemon?.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
