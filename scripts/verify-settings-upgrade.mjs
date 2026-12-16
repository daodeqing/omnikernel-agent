#!/usr/bin/env node
// Exercise a real daemon and a settings round trip without credentials or network egress.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-migration-'));
const config = { host: '127.0.0.1', port: 0, workspaceDir: root, dataDir: path.join(root, 'data') };
const fixtureKey = crypto.randomUUID();
const modelId = 'gpt-5.4-mini';
const gatewayId = 'upgrade';
const saved = { id: gatewayId, baseUrl: 'https://api.openai.com', name: 'Upgrade fixture',
  enabled: true, models: [modelId], apiKeys: [fixtureKey] };
const realFetch = globalThis.fetch;
const requests = [];
const api = async (server, route, auth = server.token, body) => {
  const res = await realFetch('http://127.0.0.1:' + server.port + '/api/' + route, {
    method: body === undefined ? 'GET' : 'PUT',
    headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(res.status, 200, route);
  return res.json();
};
let daemon;
try {
  fs.mkdirSync(config.dataDir);
  daemon = createDaemonServer(config);
  await daemon.start();
  // Legacy on-disk shape, including the URL used by desktop users.
  daemon.db.setSetting('gateways', [saved]);
  daemon.db.setSetting('settings', { dailyBudgetUsd: 0, locale: 'en' });
  await daemon.stop();
  daemon = createDaemonServer(config);
  await daemon.start();
  const mobile = (await api(daemon, 'mobile/pairing')).pairingToken;
  const bootstrap = await api(daemon, 'bootstrap');
  const settings = await api(daemon, 'settings');
  const paired = await api(daemon, 'bootstrap', mobile);
  const mobileSettings = await api(daemon, 'settings', mobile);
  const network = await api(daemon, 'gateways');
  const roundTrip = await api(daemon, 'settings', daemon.token, { gateways: settings.gateways });
  // Capture the actual adapter output here, including normalization and cap.
  // Never send fixture data to the host in the URL.
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(url).origin, 'https://api.openai.com');
    assert.ok(init.headers.Authorization === 'Bearer ' + fixtureKey, 'preserve stored credential on upgrade');
    requests.push({ path: new URL(url).pathname, body: init.body && JSON.parse(init.body) });
    return Response.json(init.method === 'GET' ? { data: [{ id: modelId }] } : {
      model: modelId, choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    });
  };
  const probe = await api(daemon, 'gateways/models');
  await daemon.roleRequestService.executeRoleRequest({
    role: 'chat', gatewayId, modelId, messages: [{ role: 'user', content: 'short answer' }], stream: false,
  });
  const safe = (...values) => !JSON.stringify(values).includes(fixtureKey);
  const checks = {
    desktopResponsesOmitKeys: safe(settings, bootstrap, network, probe, roundTrip),
    pairedResponsesOmitKeys: safe(paired, mobileSettings),
    officialModelsPath: requests[0]?.path === '/v1/models',
    officialCompletionPath: requests[1]?.path === '/v1/chat/completions',
    outputMatchesReservation: requests[1]?.body.max_completion_tokens === 4096,
    previousDailyBudgetPreserved: settings.dailyBudgetUsd === 0,
    previousLocalePreserved: settings.locale === 'en',
  };
  console.log('Settings upgrade check (synthetic key, intercepted HTTPS)', checks);
  for (const [name, ok] of Object.entries(checks)) assert.equal(ok, true, name);
} finally {
  globalThis.fetch = realFetch;
  await daemon?.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
