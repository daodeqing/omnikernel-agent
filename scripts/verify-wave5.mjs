#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 5 End-to-End Verification Suite (`verify-wave5.mjs`)
 *
 * Tests against the real compiled Daemon (`dist/daemon.mjs`) and real SQLite:
 * 1. Cold-start budget (<1,400 tokens, lazy=0), bundle <1.5 MiB, zero node-pty/node-gyp, default-disabled genes
 * 2. Auth (401) & Mobile RBAC (403) across /api/pty/*, /api/live-pilot/*, /api/voice/*
 * 3. Real OS Interactive PTY: UTF-8 Chinese output, real resize (stty size), Ctrl+C interrupt,
 *    reconnect without writing back to PTY, raw-bytes denial for agent, SafetyGuard blocking,
 *    Takeover queue clearing, password masking (zero secret persistence), and daemon-restart history_only separation
 * 4. LivePilot Sidecar: default-disabled 403, observe_only & CAPABILITY_UNAVAILABLE degradation,
 *    isolated virtual desktop tagging, streaming line-by-line DSL, blind-coordinate rejection,
 *    physical touch queue clearing, double-Esc emergency stop, focus-loss/lock/password zero-screenshot guard,
 *    high-risk SafetyGuard rejection (0 executed, no countdown auto-send), and PII-redacted audit log
 * 5. Voice Input: default-disabled 403, Web Speech draft-only contract, local whisper.cpp CLI process &
 *    OpenAI-compatible /audio/transcriptions with zero residual audio files on disk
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
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(step, total, title) {
  console.log(`\n[${step}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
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
  return { status: res.status, json, text };
}

async function waitForPtyText(baseUrl, token, ptyId, predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = null;
  while (Date.now() < deadline) {
    const res = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/reconnect?afterSeq=0`, { token });
    assert.equal(res.status, 200);
    lastResult = res.json;
    const combined = (res.json.chunks || []).map((c) => c.text).join('');
    if (predicate(combined, res.json)) {
      return { combined, result: res.json };
    }
    await sleep(80);
  }
  const combined = (lastResult?.chunks || []).map((c) => c.text).join('');
  throw new Error(`Timed out waiting for PTY output. Last output:\n${combined.slice(-600)}`);
}

async function runVerification() {
  assert.ok(fs.existsSync(DIST_DAEMON_PATH), 'dist/daemon.mjs missing; run npm run build first');
  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w5-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const totalSteps = 8;
  let daemon = null;
  let daemon2 = null;
  let mockSttServer = null;

  try {
    // -----------------------------------------------------------------------
    logStep(1, totalSteps, 'Cold-start budget (<1,400 tokens, lazy=0), bundle <1.5 MiB & zero node-pty');
    // -----------------------------------------------------------------------
    const bundleBytes = fs.statSync(DIST_DAEMON_PATH).size;
    assert.ok(
      bundleBytes < 1.5 * 1024 * 1024,
      `dist/daemon.mjs must be < 1.50 MiB, got ${(bundleBytes / (1024 * 1024)).toFixed(3)} MiB`,
    );

    const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const allDeps = { ...(rootPkg.dependencies || {}), ...(rootPkg.devDependencies || {}) };
    assert.equal('node-pty' in allDeps, false, 'node-pty is strictly forbidden');
    assert.equal('better-sqlite3' in allDeps, false, 'better-sqlite3 is strictly forbidden');

    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
    });
    const started = await daemon.start();
    const baseUrl = `http://${started.host}:${started.port}`;
    const token = started.token;

    const coldRes = await apiJson(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(coldRes.status, 200);
    assert.ok(coldRes.json.totalTokens < 1400, `Cold-start tokens=${coldRes.json.totalTokens} must be < 1400`);
    assert.equal(coldRes.json.lazyToolsTokens, 0);

    const genesRes = await apiJson(baseUrl, '/api/genes', { token });
    const genes = genesRes.json.genes || [];
    const livePilotGene = genes.find((g) => g.id === 'live_pilot');
    const voiceGene = genes.find((g) => g.id === 'voice_input');
    const ptyGene = genes.find((g) => g.id === 'interactive_pty');
    assert.ok(livePilotGene && livePilotGene.enabled === false, 'live_pilot MUST be disabled by default');
    assert.ok(voiceGene && voiceGene.enabled === false, 'voice_input MUST be disabled by default');
    assert.ok(ptyGene && ptyGene.lazy === true && ptyGene.tokenCost === 0, 'interactive_pty must be lazy 0-token');

    logPass(
      `dist/daemon.mjs=${bundleBytes} B (<1.5 MiB), cold-start=${coldRes.json.totalTokens}/1400 (lazy=0), live_pilot=off, voice_input=off`,
    );

    // -----------------------------------------------------------------------
    logStep(2, totalSteps, 'Auth (401) & Mobile Pairing RBAC (403) across Wave 5 routes');
    // -----------------------------------------------------------------------
    for (const p of ['/api/pty/sessions', '/api/live-pilot/capabilities', '/api/voice/status']) {
      const noAuth = await apiJson(baseUrl, p);
      assert.equal(noAuth.status, 401, `Unauthenticated ${p} must return 401`);
    }

    const pairRes = await apiJson(baseUrl, '/api/mobile/pairing', { token });
    assert.equal(pairRes.status, 200);
    const mobileToken = pairRes.json.pairingToken;
    assert.ok(mobileToken);

    for (const p of ['/api/pty/sessions', '/api/live-pilot/capabilities', '/api/voice/status']) {
      const mobRes = await apiJson(baseUrl, p, { token: mobileToken });
      assert.equal(mobRes.status, 403, `Mobile pairing token on ${p} must return 403`);
    }
    logPass('All Wave 5 endpoints enforce 401 unauthenticated and 403 mobile RBAC');

    // -----------------------------------------------------------------------
    logStep(3, totalSteps, 'Real Interactive PTY: UTF-8 Chinese, resize (stty size), Ctrl+C & read-only reconnect');
    // -----------------------------------------------------------------------
    const ptyCaps = await apiJson(baseUrl, '/api/pty/capabilities', { token });
    assert.equal(ptyCaps.status, 200);
    assert.equal(ptyCaps.json.nodeNativeAddonsUsed, false);
    if (process.env.OMNIKERNEL_EXPECT_RUST_PTY === '1') {
      assert.equal(ptyCaps.json.preferredBackend, 'rust_portable_pty');
    }

    const createPty = await apiJson(baseUrl, '/api/pty/sessions', {
      token,
      method: 'POST',
      body: { sessionId: 'default-session', cols: 90, rows: 25 },
    });
    assert.equal(createPty.status, 201);
    const ptyId = createPty.json.pty.ptyId;
    assert.equal(createPty.json.pty.processAlive, true);
    assert.equal(createPty.json.pty.historyOnly, false);

    // Send UTF-8 Chinese output via human input
    const windows = process.platform === 'win32';
    const zhMarker = '你好_微内核_PTY_2026';
    const sendZh = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'human', data: windows ? `node -p "String.fromCodePoint(${Array.from(zhMarker, (ch) => ch.codePointAt(0)).join(',')})"\n` : `echo "${zhMarker}"\n` },
    });
    assert.equal(sendZh.status, 200);
    const zhOut = await waitForPtyText(baseUrl, token, ptyId, (txt) => txt.includes(zhMarker));
    assert.ok(zhOut.combined.includes(zhMarker));
    logPass('PTY emitted the expected Chinese marker');

    // Real resize & verify via stty size
    const resizeRes = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/resize`, {
      token,
      method: 'POST',
      body: { cols: 118, rows: 34 },
    });
    assert.equal(resizeRes.status, 200);
    assert.equal(resizeRes.json.pty.cols, 118);
    assert.equal(resizeRes.json.pty.rows, 34);

    if (ptyCaps.json.preferredBackend !== 'controlled_pipe') {
      await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
        token,
        method: 'POST',
        body: { source: 'human', data: windows ? `node -p "process.stdout.rows+' '+process.stdout.columns"\n` : 'stty size\n' },
      });
      await waitForPtyText(baseUrl, token, ptyId, (txt) => /34\s+118/.test(txt));
    }

    logPass('PTY resize verified');

    // Real Ctrl+C interrupts a blocking sleep 15
    const ctrlCStart = Date.now();
    await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'human', data: windows ? `node -e "console.log('SLEEP_'+'STARTED');setTimeout(()=>console.log('SLEEP_'+'FINISHED_15S'),15000)"\n` : 'sleep 15 && echo "SLEEP_""FINISHED_15S"\n' },
    });
    // Only interrupt after the foreground process has actually started.
    if (windows) await waitForPtyText(baseUrl, token, ptyId, (txt) => txt.includes('SLEEP_STARTED'));
    await sleep(250);
    const sigRes = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/signal`, {
      token,
      method: 'POST',
      body: { signal: 'SIGINT' },
    });
    assert.equal(sigRes.status, 200);
    if (windows) {
      // A key sent before cmd has processed the interrupt can be discarded.
      await waitForPtyText(baseUrl, token, ptyId, (txt) => /\[signal:SIGINT\][\s\S]*>/.test(txt));
    }
    await sleep(200);
    await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'human', data: windows ? `node -p "'AFTER_'+'CTRL_C_OK'"\n` : 'echo "AFTER_""CTRL_C_OK"\n' },
    });
    // ConPTY sends the command prompt in a separate frame after Node exits.
    if (windows) {
      await waitForPtyText(baseUrl, token, ptyId, (txt) => /AFTER_CTRL_C_OK[\s\S]*>/.test(txt));
    }
    const afterSig = await waitForPtyText(baseUrl, token, ptyId, (txt) =>
      txt.includes('AFTER_CTRL_C_OK'),
    );
    assert.ok(Date.now() - ctrlCStart < 5000, 'Ctrl+C must abort sleep 15 well before 5s');
    assert.equal(afterSig.combined.includes('SLEEP_FINISHED_15S'), false);

    // Reconnect by sequence number MUST NOT replay into PTY stdin
    const seqBeforeReconnect = afterSig.result.lastSeq;
    const reconnect1 = await apiJson(
      baseUrl,
      `/api/pty/sessions/${ptyId}/reconnect?afterSeq=0`,
      { token },
    );
    assert.equal(reconnect1.status, 200);
    assert.equal(reconnect1.json.replayed, true);
    assert.equal(reconnect1.json.wroteToPty, false);
    assert.equal(reconnect1.json.processAlive, true);
    assert.equal(reconnect1.json.historyOnly, false);
    await sleep(200);
    const reconnect2 = await apiJson(
      baseUrl,
      `/api/pty/sessions/${ptyId}/reconnect?afterSeq=${seqBeforeReconnect}`,
      { token },
    );
    assert.equal(reconnect2.json.chunks.length, 0, 'Reconnect must NEVER write replayed commands back to PTY');

    logPass(`PTY (${ptyCaps.json.preferredBackend}) Chinese output, stty size 34x118, Ctrl+C & read-only reconnect verified`);

    // -----------------------------------------------------------------------
    logStep(4, totalSteps, 'PTY Agent SafetyGuard, Raw-Byte Block, Takeover Queue Clear & Password Masking');
    // -----------------------------------------------------------------------
    // 4a. Agent raw bytes / escape sequences forbidden
    const rawByteRes = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'agent', data: '\x1b[A\x03' },
    });
    assert.equal(rawByteRes.status, 403);
    assert.equal(rawByteRes.json.code, 'RAW_BYTES_DENIED_FOR_AGENT');

    // 4b. Agent destructive command blocked by SafetyGuard
    const dangerRes = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'agent', data: 'rm -rf /tmp/omnikernel-never-delete' },
    });
    assert.equal(dangerRes.status, 202);
    assert.equal(dangerRes.json.awaitingApproval, true);
    assert.ok(dangerRes.json.approvalId);
    // Reject the approval
    await apiJson(baseUrl, `/api/approvals/${dangerRes.json.approvalId}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'W5 verification reject' },
    });

    // 4c. Takeover clears queued agent inputs immediately and blocks subsequent agent input
    const q1 = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'agent', data: 'echo SHOULD_BE_CLEARED_BY_TAKEOVER', queue: true, delayMs: 2500 },
    });
    assert.equal(q1.status, 202);
    assert.equal(q1.json.queued, true);
    assert.ok(q1.json.queuedAgentInputCount >= 1);

    const takeoverOn = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/takeover`, {
      token,
      method: 'POST',
      body: { active: true, reason: 'Operator debugging interactively' },
    });
    assert.equal(takeoverOn.status, 200);
    assert.ok(takeoverOn.json.clearedAgentQueueCount >= 1, 'Takeover MUST clear queued agent inputs');
    assert.equal(takeoverOn.json.session.queuedAgentInputCount, 0);

    const blockedAgent = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'agent', data: 'echo BLOCKED_WHILE_TAKEOVER' },
    });
    assert.equal(blockedAgent.status, 403);
    assert.equal(blockedAgent.json.code, 'AGENT_BLOCKED_BY_TAKEOVER');

    // 4d. Password prompt detection & secret masking
    const secretValue = 'MyTopSecretPass_998877!';
    await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'human', data: windows
        ? `node -e "process.stdin.setRawMode(true);process.stdout.write('Pass'+'word: ');process.stdin.on('data',b=>{if(b.includes(13)){console.log('AUTH_'+'DONE');process.exit()}})"\n`
        : 'printf "Password: " && stty -echo && read pw && stty echo && printf "\\nAUTH_DONE\\n"\n' },
    });
    await waitForPtyText(baseUrl, token, ptyId, (txt) => /Password:\s*/.test(txt));
    const pwSend = await apiJson(baseUrl, `/api/pty/sessions/${ptyId}/input`, {
      token,
      method: 'POST',
      body: { source: 'human', data: `${secretValue}\n`, sensitive: true },
    });
    assert.equal(pwSend.status, 200);
    assert.equal(pwSend.json.redacted, true);
    const afterPw = await waitForPtyText(baseUrl, token, ptyId, (txt) => txt.includes('AUTH_DONE'));
    assert.equal(
      afterPw.combined.includes(secretValue),
      false,
      'Plaintext password MUST NOT appear in persisted PTY history or events',
    );
    assert.ok(
      afterPw.result.chunks.some((c) => c.redacted === 1 && c.text.includes('••••')),
      'Redacted placeholder must be recorded instead of password',
    );

    logPass('PTY raw-bytes denial, SafetyGuard approval, Takeover queue clearing & password masking verified');

    // -----------------------------------------------------------------------
    logStep(5, totalSteps, 'PTY Daemon-Restart History-Only Separation');
    // -----------------------------------------------------------------------
    // Simulate a live PTY record left over from a prior daemon instance before restarting daemon
    const priorPtyId = 'pty_prior_daemon_sim';
    const now = Date.now();
    daemon.db.insertPtySession({
      pty_id: priorPtyId,
      session_id: 'default-session',
      space_id: 'default-space',
      actor_id: 'local-master',
      cwd: workspaceDir,
      shell: '/bin/bash',
      cols: 80,
      rows: 24,
      backend: 'python_pty_helper',
      status: 'alive',
      exit_code: null,
      daemon_instance_id: 'daemon_previous_pid_0001',
      human_takeover: 0,
      takeover_reason: null,
      password_prompt_active: 0,
      last_seq: 0,
      created_at: now - 5000,
      updated_at: now - 1000,
      closed_at: null,
    });
    daemon.db.appendPtyChunk({ ptyId: priorPtyId, direction: 'output', text: 'PRIOR_DAEMON_LOG_LINE\n' });

    await daemon.stop();
    daemon = null;

    daemon2 = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
    });
    const started2 = await daemon2.start();
    const baseUrl2 = `http://${started2.host}:${started2.port}`;
    const token2 = started2.token;

    const histReconnect = await apiJson(baseUrl2, `/api/pty/sessions/${priorPtyId}/reconnect?afterSeq=0`, {
      token: token2,
    });
    assert.equal(histReconnect.status, 200);
    assert.equal(histReconnect.json.processAlive, false);
    assert.equal(histReconnect.json.historyOnly, true);
    assert.equal(histReconnect.json.daemonRestarted, true);
    assert.equal(histReconnect.json.wroteToPty, false);
    assert.ok(histReconnect.json.chunks.some((c) => c.text.includes('PRIOR_DAEMON_LOG_LINE')));

    const writeHistoryAttempt = await apiJson(baseUrl2, `/api/pty/sessions/${priorPtyId}/input`, {
      token: token2,
      method: 'POST',
      body: { source: 'human', data: 'echo nope\n' },
    });
    assert.equal(writeHistoryAttempt.status, 409);
    assert.equal(writeHistoryAttempt.json.code, 'PTY_HISTORY_ONLY');
    logPass('Daemon restart marks prior PTYs history_only (read-only) and rejects writes with 409');

    // -----------------------------------------------------------------------
    logStep(6, totalSteps, 'LivePilot Sidecar: Default-Off 403, Honest Degradation, Isolated Desktop & Streaming DSL');
    // -----------------------------------------------------------------------
    const lpDisabled = await apiJson(baseUrl2, '/api/live-pilot/sessions', {
      token: token2,
      method: 'POST',
      body: { sessionId: 'default-session' },
    });
    assert.equal(lpDisabled.status, 403, 'LivePilot MUST return 403 when default-disabled');

    // Enable live_pilot gene
    const enableLp = await apiJson(baseUrl2, '/api/genes/live_pilot', {
      token: token2,
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(enableLp.status, 200);

    // 6a. Missing both observe & input -> 422 CAPABILITY_UNAVAILABLE
    const lpUnavail = await apiJson(baseUrl2, '/api/live-pilot/sessions', {
      token: token2,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        sidecarOverride: {
          platform: 'linux',
          displayServer: 'wayland',
          nativeObserveAvailable: false,
          nativeInputAvailable: false,
          isolatedVirtualDesktopAvailable: false,
        },
      },
    });
    assert.equal(lpUnavail.status, 422);
    assert.equal(lpUnavail.json.code, 'CAPABILITY_UNAVAILABLE');

    // 6b. Missing input permission (observe only) -> honest degrade, blocks DSL input & blind coords
    const lpObserve = await apiJson(baseUrl2, '/api/live-pilot/sessions', {
      token: token2,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        sidecarOverride: {
          platform: 'linux',
          displayServer: 'wayland',
          nativeObserveAvailable: true,
          nativeInputAvailable: false,
        },
      },
    });
    assert.equal(lpObserve.status, 201);
    assert.equal(lpObserve.json.pilot.effectiveMode, 'observe_only');
    assert.equal(lpObserve.json.pilot.canInput, false);
    assert.equal(lpObserve.json.pilot.blindCoordinateClickingAllowed, false);

    const observeInputAttempt = await apiJson(
      baseUrl2,
      `/api/live-pilot/sessions/${lpObserve.json.pilot.pilotSessionId}/stream-dsl`,
      {
        token: token2,
        method: 'POST',
        body: { dslText: 'click btn_ok\n' },
      },
    );
    assert.equal(observeInputAttempt.status, 200);
    assert.equal(observeInputAttempt.json.ok, false);
    assert.equal(observeInputAttempt.json.steps[0].status, 'blocked_capability');

    // 6c. Isolated virtual desktop + streaming DSL + blind coords block
    const lpVdesk = await apiJson(baseUrl2, '/api/live-pilot/sessions', {
      token: token2,
      method: 'POST',
      body: {
        sessionId: 'default-session',
        desktopTarget: 'isolated_virtual_desktop',
        lockedWindowId: 'win-editor-1',
        lockedWindowTitle: 'Code Editor',
        sidecarOverride: {
          platform: 'linux',
          displayServer: 'wayland',
          nativeObserveAvailable: false,
          nativeInputAvailable: false,
          isolatedVirtualDesktopAvailable: true,
          isolatedVirtualDesktopId: 'vdesk-isolated-w5',
        },
      },
    });
    assert.equal(lpVdesk.status, 201);
    const pilotId = lpVdesk.json.pilot.pilotSessionId;
    assert.equal(lpVdesk.json.pilot.isIsolatedVirtualDesktop, true);
    assert.equal(lpVdesk.json.pilot.desktopAdapterId, 'vdesk-isolated-w5');

    const streamOk = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/stream-dsl`, {
      token: token2,
      method: 'POST',
      body: {
        chunks: ['click btn_focus\n', 'type input_title "Release Notes"\n', 'done "Filled"\n'],
        chunkDelayMs: 30,
        beforeContext: 'user email alice@example.com key sk-secretlivepilot123456',
      },
    });
    assert.equal(streamOk.status, 200);
    assert.equal(streamOk.json.ok, true);
    assert.equal(streamOk.json.firstLineExecutedBeforeStreamEnd, true);
    assert.equal(streamOk.json.steps.length, 3);
    assert.equal(streamOk.json.countdownAutoSendAllowed, false);

    // Blind coordinate click MUST be rejected
    const blindAttempt = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/stream-dsl`, {
      token: token2,
      method: 'POST',
      body: { dslText: 'click_xy 420 310\n' },
    });
    assert.equal(blindAttempt.status, 200);
    assert.equal(blindAttempt.json.ok, false);
    assert.equal(blindAttempt.json.steps[0].status, 'blocked_blind_coords');

    logPass('LivePilot default-403, observe_only degradation, isolated desktop, streaming DSL & blind-coord block verified');

    // -----------------------------------------------------------------------
    logStep(7, totalSteps, 'LivePilot Touch Takeover, Double-Esc Stop, Focus/Lock Zero-Screenshot, High-Risk Reject & PII Audit');
    // -----------------------------------------------------------------------
    // 7a. Physical mouse touch during streaming DSL clears remaining queue immediately
    const slowStreamPromise = apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/stream-dsl`, {
      token: token2,
      method: 'POST',
      body: {
        chunks: [
          'click btn_step1\n',
          'click btn_step2\n',
          'click btn_step3\n',
          'done "Finished"\n',
        ],
        chunkDelayMs: 140,
      },
    });
    await sleep(50);
    const touchRes = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/physical-input`, {
      token: token2,
      method: 'POST',
      body: { device: 'mouse', detail: 'physical pointer moved' },
    });
    assert.equal(touchRes.status, 200);
    assert.ok(touchRes.json.clearedQueueCount >= 1, 'Physical touch MUST clear queued actions');
    assert.equal(touchRes.json.session.state, 'human_takeover');
    const slowStreamRes = await slowStreamPromise;
    assert.equal(slowStreamRes.json.aborted, true);
    assert.equal(slowStreamRes.json.queueLengthAfter, 0);

    // Resume then verify double-Esc emergency stop
    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/resume`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    const esc1 = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/key-event`, {
      token: token2,
      method: 'POST',
      body: { key: 'Escape', timestampMs: 10_000 },
    });
    assert.equal(esc1.json.triggeredEmergencyStop, false);
    const esc2 = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/key-event`, {
      token: token2,
      method: 'POST',
      body: { key: 'Escape', timestampMs: 10_250 },
    });
    assert.equal(esc2.json.triggeredEmergencyStop, true);
    assert.equal(esc2.json.session.state, 'emergency_stopped');

    // Resume then verify focus-loss, screen-lock & password-field yield ZERO screenshots
    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/resume`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/window-event`, {
      token: token2,
      method: 'POST',
      body: { focused: false },
    });
    const capUnfocused = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/capture`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    assert.equal(capUnfocused.json.captured, false);
    assert.equal(capUnfocused.json.suppressed, true);

    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/window-event`, {
      token: token2,
      method: 'POST',
      body: { focused: true, screenLocked: true },
    });
    const capLocked = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/capture`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    assert.equal(capLocked.json.captured, false);
    assert.equal(capLocked.json.suppressed, true);

    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/window-event`, {
      token: token2,
      method: 'POST',
      body: { screenLocked: false, passwordFieldFocused: true },
    });
    const capPassword = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/capture`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    assert.equal(capPassword.json.captured, false);
    assert.equal(capPassword.json.suppressed, true);
    assert.equal(capPassword.json.screenshotsDuringBlockedState, 0);

    // Restore clean window state & test high-risk action rejection (zero execution, no countdown auto-send)
    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/window-event`, {
      token: token2,
      method: 'POST',
      body: { focused: true, screenLocked: false, passwordFieldFocused: false, activeWindowId: 'win-editor-1' },
    });
    await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/resume`, {
      token: token2,
      method: 'POST',
      body: {},
    });
    const highRiskPromise = apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/stream-dsl`, {
      token: token2,
      method: 'POST',
      body: { dslText: 'click btn_delete_database\n', waitForApproval: true },
    });
    await sleep(120);
    const pendingApprovals = await apiJson(baseUrl2, '/api/approvals?status=pending', { token: token2 });
    const lpApproval = (pendingApprovals.json.approvals || []).find(
      (a) => a.tool_name === 'live_pilot_action',
    );
    assert.ok(lpApproval, 'High-risk LivePilot action must pause in SafetyGuard approvals queue');
    await apiJson(baseUrl2, `/api/approvals/${lpApproval.id}/decide`, {
      token: token2,
      method: 'POST',
      body: { decision: 'rejected', note: 'Deny destructive desktop action' },
    });
    const highRiskRes = await highRiskPromise;
    assert.equal(highRiskRes.json.aborted, true);
    assert.equal(highRiskRes.json.countdownAutoSendAllowed, false);

    const pilotStateAfter = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}`, { token: token2 });
    assert.equal(pilotStateAfter.json.pilot.highRiskAttemptCount, 1);
    assert.equal(pilotStateAfter.json.pilot.highRiskExecutedCount, 0);

    // Verify PII-redacted before/after audit log
    const auditRes = await apiJson(baseUrl2, `/api/live-pilot/sessions/${pilotId}/audit`, { token: token2 });
    assert.equal(auditRes.status, 200);
    const auditJsonStr = JSON.stringify(auditRes.json.audit || []);
    assert.equal(auditJsonStr.includes('alice@example.com'), false, 'Audit log MUST redact email');
    assert.equal(auditJsonStr.includes('sk-secretlivepilot123456'), false, 'Audit log MUST redact API key');
    assert.ok(auditJsonStr.includes('[[PII_'), 'Audit log must record PII redaction markers');

    logPass('LivePilot touch-clear, double-Esc stop, zero-screenshot guards, high-risk rejection & PII audit verified');

    // -----------------------------------------------------------------------
    logStep(8, totalSteps, 'Voice Input: Default-Off 403, Draft-Only, Local whisper.cpp & OpenAI STT Zero Audio Residue');
    // -----------------------------------------------------------------------
    const voiceOff = await apiJson(baseUrl2, '/api/voice/transcribe', {
      token: token2,
      method: 'POST',
      body: { browserTranscript: 'should fail when off' },
    });
    assert.equal(voiceOff.status, 403, 'voice_input MUST return 403 when default-disabled');

    await apiJson(baseUrl2, '/api/genes/voice_input', {
      token: token2,
      method: 'PATCH',
      body: { enabled: true },
    });

    // 8a. Web Speech draft-only contract
    const webSpeechRes = await apiJson(baseUrl2, '/api/voice/transcribe', {
      token: token2,
      method: 'POST',
      body: { provider: 'web_speech', browserTranscript: '请帮我检查 README.md 第 12 行' },
    });
    assert.equal(webSpeechRes.status, 200);
    assert.equal(webSpeechRes.json.text, '请帮我检查 README.md 第 12 行');
    assert.equal(webSpeechRes.json.draftOnly, true);
    assert.equal(webSpeechRes.json.autoSend, false);
    assert.equal(webSpeechRes.json.audioRetained, false);

    // 8b. Real local mock whisper.cpp independent executable + temp WAV cleanup verification
    const mockWhisperPath = path.join(tempRoot, 'mock-whisper-cli.mjs');
    fs.writeFileSync(
      mockWhisperPath,
      `#!/usr/bin/env node
import fs from 'node:fs';
const fIdx = process.argv.indexOf('-f');
const wavPath = fIdx >= 0 ? process.argv[fIdx + 1] : '';
if (!wavPath || !fs.existsSync(wavPath)) process.exit(2);
process.stdout.write('本地离线转写测试 file_01.ts\\n');
`,
      { mode: 0o755 },
    );

    const cfgWhisper = await apiJson(baseUrl2, '/api/voice/config', {
      token: token2,
      method: 'PUT',
      body: {
        provider: 'whisper_cpp',
        language: 'zh-CN',
        whisperBinaryPath: mockWhisperPath,
      },
    });
    assert.equal(cfgWhisper.status, 200);
    assert.equal(cfgWhisper.json.config.autoSend, false);

    const sampleAudioBase64 = Buffer.from('RIFF0000WAVEfmt mock-pcm-audio').toString('base64');
    const whisperRes = await apiJson(baseUrl2, '/api/voice/transcribe', {
      token: token2,
      method: 'POST',
      body: { audioBase64: sampleAudioBase64, mimeType: 'audio/wav' },
    });
    assert.equal(whisperRes.status, 200);
    assert.equal(whisperRes.json.text, '本地离线转写测试 file_01.ts');
    assert.equal(whisperRes.json.draftOnly, true);
    assert.equal(whisperRes.json.autoSend, false);
    assert.equal(whisperRes.json.deviceReleased, true);
    assert.equal(whisperRes.json.audioRetained, false);
    assert.equal(whisperRes.json.residualAudioFiles, 0);

    // Confirm zero leftover audio files in dataDir/voice-tmp
    const voiceTmpDir = path.join(dataDir, 'voice-tmp');
    const remainingFiles = fs.existsSync(voiceTmpDir) ? fs.readdirSync(voiceTmpDir) : [];
    assert.equal(remainingFiles.length, 0, 'Zero raw audio files may remain after whisper.cpp completes');

    // 8c. OpenAI-compatible /audio/transcriptions mock gateway
    mockSttServer = http.createServer((req, res) => {
      if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text: 'OpenAI STT draft transcript 42' }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => mockSttServer.listen(0, '127.0.0.1', resolve));
    const sttPort = mockSttServer.address().port;

    const currentBoot = await apiJson(baseUrl2, '/api/bootstrap', { token: token2 });
    const existingGws = currentBoot.json.settings.gateways || [];
    await apiJson(baseUrl2, '/api/gateways', {
      token: token2,
      method: 'PUT',
      body: {
        gateways: [
          ...existingGws,
          {
            id: 'mock-stt-gw',
            name: 'Mock STT Gateway',
            baseUrl: `http://127.0.0.1:${sttPort}/v1`,
            protocol: 'openai',
            apiKeys: ['sk-stt-test'],
            enabled: true,
          },
        ],
      },
    });
    await apiJson(baseUrl2, '/api/voice/config', {
      token: token2,
      method: 'PUT',
      body: { provider: 'openai_stt', sttGatewayId: 'mock-stt-gw', sttModelId: 'whisper-1' },
    });
    const sttRes = await apiJson(baseUrl2, '/api/voice/transcribe', {
      token: token2,
      method: 'POST',
      body: { audioBase64: sampleAudioBase64, mimeType: 'audio/wav' },
    });
    assert.equal(sttRes.status, 200);
    assert.equal(sttRes.json.text, 'OpenAI STT draft transcript 42');
    assert.equal(sttRes.json.draftOnly, true);
    assert.equal(sttRes.json.autoSend, false);
    assert.equal(sttRes.json.residualAudioFiles, 0);

    const stopVoice = await apiJson(baseUrl2, '/api/voice/stop', {
      token: token2,
      method: 'POST',
      body: {},
    });
    assert.equal(stopVoice.status, 200);
    assert.equal(stopVoice.json.released, true);
    assert.equal(stopVoice.json.residualAudioFiles, 0);

    logPass('Voice input (Web Speech, local whisper.cpp process & OpenAI STT) draft-only & zero-audio-residue verified');

    console.log('\nALL WAVE 5 VERIFICATION GATES PASSED!');
  } catch (err) {
    console.error('Wave 5 failed before teardown:', err);
    throw err;
  } finally {
    if (mockSttServer) {
      await new Promise((resolve) => mockSttServer.close(resolve));
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    if (daemon2) {
      await daemon2.stop().catch(() => {});
    }
    await fs.promises.rm(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

runVerification().catch((err) => {
  console.error('\nWAVE 5 VERIFICATION FAILED:', err);
  process.exit(1);
});
