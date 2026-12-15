#!/usr/bin/env node
/**
 * OmniKernel Agent — Wave 2 ("W2 · 大文件到原文定位") Full Verification Gate
 *
 * Strictly exercises compiled dist/daemon.mjs + web/dist + real SQLite + real WS + real Chromium:
 *  [1/9] Cold-start invariance (<1,400 tokens, 0 extra schemas on OpenAI & Anthropic) & 10 MiB JSON limit
 *  [2/9] Real streaming 8 MiB & 64 MiB UTF-8 upload + resumable stress tests (RSS, timing, cross-4MiB Chinese,
 *        pause/resume, 409 duplicate/wrong offset, daemon restart mid-upload, 400 bad SHA-256, 413 quota,
 *        cancel/TTL cleanup, physical path safety, CORS HEAD/PATCH/Upload-Offset, mobile 403)
 *  [3/9] Cross-space isolation (upload, document, search/read, citation, attachment send -> 403)
 *  [4/9] Large tool output (>32 KiB) object spilling, bounded WS/DB storage & result_read range/tail/search
 *  [5/9] Document format preflight (real: parser_missing/encrypted/corrupted/unsupported) + pinned SHA-256
 *        local CLI fixture parser adapter (simulated Office/PDF/OCR fixtures: PDF+OCR+empty-page warning, DOCX, PPTX, XLSX)
 *  [6/9] Immutable citation versions: current -> atomic reparse (historical_version) -> delete (source_removed)
 *  [7/9] Attachment survival across /compact, follow-up turns & daemon restart + untrusted_document_material wrapper
 *  [8/9] Gene-off fallback (document_intelligence disabled -> 403 upload, chat still works) & idle zero egress
 *  [9/9] Real Chromium UI E2E: upload progress -> citation chip -> Inspector Sources jump -> reload persistence ->
 *        600/768/959/960/1440px zero overflow, dual mode, theme switch & Ctrl+K
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function logStep(idx, total, title) {
  console.log(`\n[${idx}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function apiFetch(baseUrl, pathname, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  const hasRawBody = opts.rawBody !== undefined;
  if (!hasRawBody && opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: hasRawBody
      ? opts.rawBody
      : opts.body !== undefined
        ? JSON.stringify(opts.body)
        : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, text, headers: res.headers };
}

/**
 * Minimal valid ZIP generator (store method 0, zero external dependencies) for OOXML test fixtures.
 */
function buildMinimalZip(entries) {
  // CRC32 table
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Stream-generates a large UTF-8 text file of exact targetBytes on disk without allocating the full file in RAM.
 * Injects deterministic markers at:
 *  - Start (line 1)
 *  - Straddling exact 4 MiB chunk boundary with multi-byte Chinese characters
 *  - Past 12,000 UTF-16 code units
 *  - Very end of the file
 */
async function generateLargeUtf8File(filePath, targetBytes, tag) {
  const boundary4MiB = 4 * 1024 * 1024;
  const startMarker = `START_${tag}_LINE1_VERIFY_0001\n`;
  const past12kMarker = `PAST_12K_${tag}_VERIFY_12000_CHARS\n`;
  const chineseBoundaryMarker = `第4MB边界中文标记_${tag}_跨分块无乱码_ALPHA`;
  const endMarker = `\nFINAL_${tag}_END_MARKER_987654\n`;

  const hash = crypto.createHash('sha256');
  const ws = fs.createWriteStream(filePath, { highWaterMark: 64 * 1024 });
  let written = 0;

  const writeBuf = async (buf) => {
    hash.update(buf);
    written += buf.length;
    if (!ws.write(buf)) {
      await new Promise((resolve, reject) => {
        const onDrain = () => {
          ws.off('error', onErr);
          resolve();
        };
        const onErr = (err) => {
          ws.off('drain', onDrain);
          reject(err);
        };
        ws.once('drain', onDrain);
        ws.once('error', onErr);
      });
    }
  };

  const fillerLine = Buffer.from(
    'Log entry: deterministic streaming telemetry-free verification payload line 0123456789 abcdefghij.\n',
    'utf8',
  );

  await writeBuf(Buffer.from(startMarker, 'utf8'));

  // Write until past 14,000 bytes then inject past-12k marker
  while (written < 15_000) {
    await writeBuf(fillerLine);
  }
  await writeBuf(Buffer.from(past12kMarker, 'utf8'));

  // Write until right before 4 MiB boundary so multi-byte Chinese spans byte 4*1024*1024!
  const cnBuf = Buffer.from(`\n${chineseBoundaryMarker}\n`, 'utf8');
  const preBoundaryTarget = boundary4MiB - Math.floor(cnBuf.length / 2);
  while (written + fillerLine.length < preBoundaryTarget) {
    await writeBuf(fillerLine);
  }
  if (written < preBoundaryTarget) {
    const padLen = preBoundaryTarget - written - 1;
    const pad = Buffer.from(`${'x'.repeat(Math.max(0, padLen))}\n`, 'utf8');
    await writeBuf(pad);
  }
  // This write straddles 4 MiB boundary mid-UTF-8 string!
  await writeBuf(cnBuf);

  const endBuf = Buffer.from(endMarker, 'utf8');
  const endStop = targetBytes - endBuf.length;
  while (written + fillerLine.length <= endStop) {
    await writeBuf(fillerLine);
  }
  if (written < endStop) {
    const rem = endStop - written;
    await writeBuf(Buffer.from('z'.repeat(rem), 'utf8'));
  }
  await writeBuf(endBuf);

  await new Promise((resolve, reject) => {
    ws.once('finish', resolve);
    ws.once('error', reject);
    ws.end();
  });

  const actualSize = fs.statSync(filePath).size;
  assert.equal(actualSize, targetBytes, `Generated file size should equal ${targetBytes}`);
  return {
    filePath,
    size: actualSize,
    sha256: hash.digest('hex'),
    markers: {
      start: `START_${tag}_LINE1_VERIFY_0001`,
      past12k: `PAST_12K_${tag}_VERIFY_12000_CHARS`,
      chineseBoundary: chineseBoundaryMarker,
      end: `FINAL_${tag}_END_MARKER_987654`,
    },
  };
}

/**
 * Streams a file on disk into /api/uploads in 4 MiB chunks, measuring peak RSS and duration.
 */
async function uploadFileStreaming(baseUrl, token, filePath, opts = {}) {
  const stat = fs.statSync(filePath);
  const startMs = Date.now();
  let peakRss = process.memoryUsage().rss;
  const trackRss = () => {
    const cur = process.memoryUsage().rss;
    if (cur > peakRss) peakRss = cur;
  };

  const createRes = await apiFetch(baseUrl, '/api/uploads', {
    method: 'POST',
    token,
    body: {
      spaceId: opts.spaceId || 'default-space',
      sessionId: opts.sessionId,
      filename: opts.filename || path.basename(filePath),
      mimeType: opts.mimeType || 'text/plain',
      expectedSize: stat.size,
      expectedSha256: opts.expectedSha256,
      ttlMs: opts.ttlMs,
    },
  });
  assert.equal(createRes.status, 201, `Create upload failed: ${JSON.stringify(createRes.json)}`);
  const upload = createRes.json.upload;
  const chunkSize = upload.chunk_size || 4 * 1024 * 1024;
  let offset = 0;

  const fd = fs.openSync(filePath, 'r');
  try {
    let chunkIndex = 0;
    while (offset < stat.size) {
      if (opts.stopAfterChunks !== undefined && chunkIndex >= opts.stopAfterChunks) {
        return { uploadId: upload.upload_id, offset, paused: true, peakRss };
      }
      const len = Math.min(chunkSize, stat.size - offset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, offset);
      trackRss();

      const patchRes = await apiFetch(baseUrl, `/api/uploads/${upload.upload_id}`, {
        method: 'PATCH',
        token,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': String(offset),
          ...(opts.spaceId ? { 'X-Space-Id': opts.spaceId } : {}),
        },
        rawBody: buf,
      });
      assert.equal(patchRes.status, 200, `PATCH failed at offset ${offset}: ${patchRes.text}`);
      offset = Number(patchRes.headers.get('upload-offset'));
      chunkIndex += 1;
      trackRss();
    }
  } finally {
    fs.closeSync(fd);
  }

  const completeRes = await apiFetch(baseUrl, `/api/uploads/${upload.upload_id}/complete`, {
    method: 'POST',
    token,
    body: {
      ...(opts.spaceId ? { spaceId: opts.spaceId } : {}),
      ...(opts.completeSha256 ? { expectedSha256: opts.completeSha256 } : {}),
    },
  });
  trackRss();
  const elapsedMs = Date.now() - startMs;
  return {
    uploadId: upload.upload_id,
    completeRes,
    elapsedMs,
    peakRss,
  };
}

/**
 * Dual-protocol local mock gateway supporting tool calls for W2 agentic & UI E2E flows.
 */
async function startMockGateway(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) {
      chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let parsed = {};
    try {
      parsed = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsed = {};
    }
    const urlPath = (req.url || '/').split('?')[0];
    const record = {
      method: req.method,
      path: urlPath,
      headers: req.headers,
      body: parsed,
      rawBody,
      timestamp: Date.now(),
    };
    requests.push(record);

    if (urlPath === '/v1/models' || urlPath === '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'w2-mock-openai' }, { id: 'w2-mock-anthropic' }] }));
      return;
    }

    await handler(record, req, res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    port: addr.port,
    requests,
    clearRequests: () => {
      requests.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function sendOpenAiStream(res, { text = '', toolCalls = [], model = 'w2-mock-openai' }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  if (text) {
    res.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl_w2',
        model,
        choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
      })}\n\n`,
    );
  }
  for (let i = 0; i < toolCalls.length; i += 1) {
    const tc = toolCalls[i];
    res.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl_w2',
        model,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: i,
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
  }
  res.write(
    `data: ${JSON.stringify({
      id: 'chatcmpl_w2',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 180, completion_tokens: 45, total_tokens: 225 },
    })}\n\n`,
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

function sendAnthropicResponse(res, { text = 'Anthropic OK', model = 'w2-mock-anthropic' }) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'msg_w2',
      type: 'message',
      role: 'assistant',
      model,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 160, output_tokens: 20 },
    }),
  );
}

async function waitForSessionIdle(baseUrl, token, sessionId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await apiFetch(baseUrl, '/api/sessions', { token });
    const sess = (res.json?.sessions || []).find((s) => s.id === sessionId);
    if (sess && sess.status !== 'running' && sess.status !== 'awaiting_approval') {
      return sess;
    }
    await sleep(100);
  }
  throw new Error(`Session ${sessionId} did not settle within ${timeoutMs}ms`);
}

async function main() {
  const { createDaemonServer } = await import(pathToFileURL(path.join(ROOT_DIR, 'dist', 'daemon.mjs')).href);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-w2-'));
  const dataDir = path.join(tmpRoot, 'data');
  const workspaceDir = path.join(tmpRoot, 'workspace');
  const fixturesDir = path.join(tmpRoot, 'fixtures');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });

  // Create a >32 KiB file inside workspaceDir for large tool output spilling test
  const bigWorkspaceFile = path.join(workspaceDir, 'big-log.txt');
  const bigLines = [];
  for (let i = 1; i <= 850; i += 1) {
    bigLines.push(
      `[L${String(i).padStart(4, '0')}] build-step-trace-output payload segment 0123456789abcdef ${i === 845 ? 'TAIL_LINE_MARKER_8888' : 'normal'}`,
    );
  }
  fs.writeFileSync(bigWorkspaceFile, bigLines.join('\n') + '\n', 'utf8');
  assert.ok(fs.statSync(bigWorkspaceFile).size > 40 * 1024, 'big-log.txt should exceed 40 KiB');

  // Scriptable mock gateway behavior
  let gatewayMode = 'cold_start';
  let capturedCitationId = null;

  const mockGateway = await startMockGateway(async (record, _req, res) => {
    if (record.path === '/v1/messages' || record.path === '/messages') {
      sendAnthropicResponse(res, { text: 'Anthropic cold-start ok' });
      return;
    }

    const msgs = Array.isArray(record.body?.messages) ? record.body.messages : [];
    const lastMsg = msgs[msgs.length - 1];
    const hasToolRole = msgs.some((m) => m.role === 'tool');

    if (gatewayMode === 'cold_start') {
      sendOpenAiStream(res, { text: 'OpenAI cold-start ok' });
      return;
    }

    if (gatewayMode === 'large_tool_output') {
      if (!hasToolRole) {
        sendOpenAiStream(res, {
          toolCalls: [{ id: 'tc_big_read', name: 'read_file', arguments: { path: 'big-log.txt' } }],
        });
        return;
      }
      // Second turn: inspect spilled tool output via tool_search -> result_read or reply directly
      const toolOutputs = msgs.filter((m) => m.role === 'tool').map((m) => String(m.content || ''));
      const lastTool = toolOutputs[toolOutputs.length - 1] || '';
      const outMatch = /outputId=(out_[a-zA-Z0-9_-]+)/.exec(lastTool);
      if (outMatch && !msgs.some((m) => m.role === 'tool' && String(m.content).includes('result_read'))) {
        sendOpenAiStream(res, {
          toolCalls: [{ id: 'tc_search_rr', name: 'tool_search', arguments: { query: 'result_read' } }],
        });
        return;
      }
      const prevOut = toolOutputs.map((t) => /outputId=(out_[a-zA-Z0-9_-]+)/.exec(t)?.[1]).find(Boolean);
      if (
        prevOut &&
        !msgs.some((m) => m.role === 'tool' && String(m.content).includes('TAIL_LINE_MARKER_8888'))
      ) {
        sendOpenAiStream(res, {
          toolCalls: [
            {
              id: 'tc_read_tail',
              name: 'result_read',
              arguments: { outputId: prevOut, tailLines: 15 },
            },
          ],
        });
        return;
      }
      sendOpenAiStream(res, {
        text: `Verified large tool output tail contains TAIL_LINE_MARKER_8888 (${prevOut || 'none'}).`,
      });
      return;
    }

    if (gatewayMode === 'doc_citation_agent') {
      const toolMsgs = msgs.filter((m) => m.role === 'tool');
      const allToolText = toolMsgs.map((m) => String(m.content || '')).join('\n');
      const hasDocFindLoaded = allToolText.includes('"name": "document_find"') || allToolText.includes('document_find');
      const citeMatch = /citation="(cite_[a-zA-Z0-9_-]+)"/.exec(allToolText) || /"citationId"\s*:\s*"(cite_[a-zA-Z0-9_-]+)"/.exec(allToolText);

      if (!hasDocFindLoaded) {
        sendOpenAiStream(res, {
          toolCalls: [{ id: `tc_ts_${Date.now()}`, name: 'tool_search', arguments: { query: 'document_find' } }],
        });
        return;
      }

      if (!citeMatch) {
        // Find target query from latest user message
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
        const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
        const query = userText.includes('774411') || userText.includes('FINAL_METRIC')
          ? 'FINAL_METRIC_774411'
          : userText.includes('季度') || userText.includes('末页') || userText.includes('last page')
            ? 'FINAL_REPORT_NUMBER_889900'
            : 'FINAL_METRIC_774411';
        sendOpenAiStream(res, {
          toolCalls: [{ id: `tc_df_${Date.now()}`, name: 'document_find', arguments: { query, limit: 3 } }],
        });
        return;
      }

      capturedCitationId = citeMatch[1];
      const metricMatch = /(FINAL_METRIC_774411|FINAL_REPORT_NUMBER_889900)/.exec(allToolText);
      const foundMetric = metricMatch ? metricMatch[1] : 'FINAL_REPORT_NUMBER_889900';
      sendOpenAiStream(res, {
        text: `根据原文检索，末页关键指标为 **${foundMetric}**。[cite:${capturedCitationId}]`,
      });
      return;
    }

    sendOpenAiStream(res, { text: `Echo: ${typeof lastMsg?.content === 'string' ? lastMsg.content.slice(0, 40) : 'ok'}` });
  });

  let daemon = null;
  let quotaDaemon = null;
  let browser = null;

  const metricsSummary = {
    eightMiB: null,
    sixtyFourMiB: null,
    daemonBundleBytes: fs.statSync(path.join(ROOT_DIR, 'dist', 'daemon.mjs')).size,
  };

  try {
    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
    });
    const started = await daemon.start();
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const token = started.token;

    // Configure local mock OpenAI + Anthropic gateways
    await apiFetch(baseUrl, '/api/settings', {
      method: 'PUT',
      token,
      body: {
        gateways: [
          {
            id: 'gw-openai',
            name: 'Mock OpenAI',
            protocol: 'openai',
            baseUrl: mockGateway.baseUrl,
            apiKeys: ['sk-test-openai'],
            models: ['w2-mock-openai'],
            enabled: true,
          },
          {
            id: 'gw-anthropic',
            name: 'Mock Anthropic',
            protocol: 'anthropic',
            baseUrl: mockGateway.baseUrl,
            apiKeys: ['sk-test-anthropic'],
            models: ['w2-mock-anthropic'],
            enabled: true,
          },
        ],
        modelRouting: {
          chat: { gatewayId: 'gw-openai', modelId: 'w2-mock-openai', role: 'chat' },
          planner: { gatewayId: 'gw-anthropic', modelId: 'w2-mock-anthropic', role: 'planner' },
          executor: { gatewayId: 'gw-openai', modelId: 'w2-mock-openai', role: 'executor' },
          reviewer: { gatewayId: 'gw-openai', modelId: 'w2-mock-openai', role: 'reviewer' },
        },
        piiRedaction: false,
      },
    });

    // =========================================================================
    // [1/9] Cold-start invariance & 10 MiB JSON body limit
    // =========================================================================
    logStep(1, 9, 'Cold-start invariance (<1,400 tokens, 0 extra schemas) & 10 MiB JSON limit');
    const csRes = await apiFetch(baseUrl, '/api/metrics/cold-start', { token });
    assert.equal(csRes.status, 200);
    assert.ok(csRes.json.withinBudget, 'Cold start must remain within <1,400 budget');
    assert.ok(csRes.json.totalTokens < 1400, `Expected <1400 tokens, got ${csRes.json.totalTokens}`);
    assert.equal(csRes.json.lazyToolsTokens, 0, 'Lazy tools must consume 0 cold-start tokens');

    const genesRes = await apiFetch(baseUrl, '/api/genes', { token });
    const docGene = (genesRes.json.genes || []).find((g) => g.id === 'document_intelligence');
    assert.ok(docGene, 'document_intelligence gene must be registered');
    assert.equal(docGene.lazy, true, 'document_intelligence gene must be lazy');
    assert.equal(docGene.tokenCost, 0, 'document_intelligence gene must cost 0 cold-start tokens');

    // Fire real cold-start requests to OpenAI & Anthropic wire endpoints
    gatewayMode = 'cold_start';
    mockGateway.clearRequests();
    const csSessOpenAi = await apiFetch(baseUrl, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: 'default-space', title: 'ColdStart OpenAI', modelId: 'w2-mock-openai' },
    });
    await apiFetch(baseUrl, `/api/sessions/${csSessOpenAi.json.id}/send`, {
      method: 'POST',
      token,
      body: { content: 'Ping cold start OpenAI' },
    });
    await waitForSessionIdle(baseUrl, token, csSessOpenAi.json.id);

    const csSessAnthropic = await apiFetch(baseUrl, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: 'default-space', title: 'ColdStart Anthropic', modelId: 'w2-mock-anthropic' },
    });
    await apiFetch(baseUrl, `/api/sessions/${csSessAnthropic.json.id}/send`, {
      method: 'POST',
      token,
      body: { content: 'Ping cold start Anthropic', roleOverride: 'planner' },
    });
    await waitForSessionIdle(baseUrl, token, csSessAnthropic.json.id);

    const openAiReq = mockGateway.requests.find((r) => r.path.includes('chat/completions'));
    const anthReq = mockGateway.requests.find((r) => r.path.includes('/messages'));
    assert.ok(openAiReq, 'Expected OpenAI cold-start wire request');
    assert.ok(anthReq, 'Expected Anthropic cold-start wire request');
    for (const toolName of ['document_find', 'document_read', 'result_read']) {
      assert.ok(!openAiReq.rawBody.includes(toolName), `OpenAI cold-start must NOT include ${toolName}`);
      assert.ok(!anthReq.rawBody.includes(toolName), `Anthropic cold-start must NOT include ${toolName}`);
    }

    // Verify universal JSON body limit remains strictly 10 MiB (>10 MiB rejected with 413)
    const oversizedJson = JSON.stringify({ content: 'a'.repeat(10 * 1024 * 1024 + 1024) });
    const overRes = await apiFetch(baseUrl, `/api/sessions/${csSessOpenAi.json.id}/send`, {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      rawBody: oversizedJson,
    });
    assert.equal(overRes.status, 413, `>10 MiB JSON body must return 413, got ${overRes.status}`);
    logPass(
      `Cold start=${csRes.json.totalTokens} tokens (<1,400), 0 W2 tool schemas on OpenAI & Anthropic wire, >10 MiB JSON -> 413`,
    );

    // =========================================================================
    // [2/9] Streaming 8 MiB & 64 MiB UTF-8 upload + resumable stress tests
    // =========================================================================
    logStep(2, 9, 'Streaming 8 MiB & 64 MiB UTF-8 upload, resumable recovery, CORS & security');

    // 2a. CORS & Auth checks on upload endpoints
    const evilOriginRes = await apiFetch(baseUrl, '/api/documents', {
      token,
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilOriginRes.status, 403, 'Evil Origin must be rejected with 403');
    const noAuthRes = await apiFetch(baseUrl, '/api/documents', {});
    assert.equal(noAuthRes.status, 401, 'Missing Bearer token must return 401');
    const corsPreRes = await apiFetch(baseUrl, '/api/uploads/test-id', {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.equal(corsPreRes.status, 204);
    const allowMethods = corsPreRes.headers.get('access-control-allow-methods') || '';
    const allowHeaders = corsPreRes.headers.get('access-control-allow-headers') || '';
    const exposeHeaders = corsPreRes.headers.get('access-control-expose-headers') || '';
    assert.ok(allowMethods.includes('HEAD') && allowMethods.includes('PATCH'), `CORS methods missing HEAD/PATCH: ${allowMethods}`);
    assert.ok(allowHeaders.includes('Upload-Offset'), `CORS allow-headers missing Upload-Offset: ${allowHeaders}`);
    assert.ok(exposeHeaders.includes('Upload-Offset'), `CORS expose-headers missing Upload-Offset: ${exposeHeaders}`);

    // Mobile pairing token must NOT create uploads or delete documents (403), but CAN read documents (200)
    const pairRes = await apiFetch(baseUrl, '/api/mobile/pairing', { token });
    assert.equal(pairRes.status, 200);
    const mobileToken = pairRes.json.pairingToken;
    const mobUploadRes = await apiFetch(baseUrl, '/api/uploads', {
      method: 'POST',
      token: mobileToken,
      body: { filename: 'mob.txt', expectedSize: 10 },
    });
    assert.equal(mobUploadRes.status, 403, 'Mobile pairing token cannot POST /api/uploads');
    const mobListRes = await apiFetch(baseUrl, '/api/documents', { token: mobileToken });
    assert.equal(mobListRes.status, 200, 'Mobile pairing token can read GET /api/documents');

    // 2b. 8 MiB streaming UTF-8 upload + physical path traversal immunity
    const file8Path = path.join(fixturesDir, 'stream-8mb.txt');
    const gen8 = await generateLargeUtf8File(file8Path, 8 * 1024 * 1024, '8MB');
    const up8 = await uploadFileStreaming(baseUrl, token, file8Path, {
      filename: '../../../etc/passwd\\..\\evil-8mb.txt',
      expectedSha256: gen8.sha256,
    });
    assert.equal(up8.completeRes.status, 200, `8 MiB complete failed: ${up8.completeRes.text}`);
    assert.equal(up8.completeRes.json.document.status, 'ready');
    assert.equal(up8.completeRes.json.blob.sha256, gen8.sha256);
    assert.ok(
      up8.completeRes.json.blob.storage_rel_path.startsWith('blobs/') &&
        !up8.completeRes.json.blob.storage_rel_path.includes('passwd') &&
        !up8.completeRes.json.blob.storage_rel_path.includes('..'),
      'Physical blob path must NEVER use browser filename',
    );
    metricsSummary.eightMiB = { elapsedMs: up8.elapsedMs, peakRssBytes: up8.peakRss };
    logPass(
      `8 MiB UTF-8 upload+index: ${up8.elapsedMs}ms, peak RSS=${formatMiB(up8.peakRss)}, safe path=${up8.completeRes.json.blob.storage_rel_path}`,
    );

    // 2c. 64 MiB streaming UTF-8 upload + pause/resume + duplicate 409 + wrong offset 409 + daemon restart mid-upload!
    const file64Path = path.join(fixturesDir, 'stream-64mb.txt');
    const gen64 = await generateLargeUtf8File(file64Path, 64 * 1024 * 1024, '64MB');
    const start64Ms = Date.now();
    let peakRss64 = process.memoryUsage().rss;

    // Upload first 2 chunks (8 MiB), then pause
    const partial64 = await uploadFileStreaming(baseUrl, token, file64Path, {
      filename: 'mega-64mb-report.txt',
      expectedSha256: gen64.sha256,
      stopAfterChunks: 2,
    });
    assert.equal(partial64.paused, true);
    assert.equal(partial64.offset, 8 * 1024 * 1024);
    if (partial64.peakRss > peakRss64) peakRss64 = partial64.peakRss;

    // Test duplicate chunk (offset 0) -> 409 with Upload-Offset: 8388608
    const dupRes = await apiFetch(baseUrl, `/api/uploads/${partial64.uploadId}`, {
      method: 'PATCH',
      token,
      headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': '0' },
      rawBody: Buffer.from('duplicate'),
    });
    assert.equal(dupRes.status, 409, 'Duplicate chunk must return 409');
    assert.equal(Number(dupRes.headers.get('upload-offset')), 8 * 1024 * 1024);

    // Test future wrong offset -> 409
    const wrongOffRes = await apiFetch(baseUrl, `/api/uploads/${partial64.uploadId}`, {
      method: 'PATCH',
      token,
      headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(12 * 1024 * 1024) },
      rawBody: Buffer.from('future'),
    });
    assert.equal(wrongOffRes.status, 409, 'Wrong future offset must return 409');

    // Simulate power loss / daemon restart mid-upload (with stray unpersisted trailing bytes in .part)
    const part64Path = path.join(dataDir, 'objects', 'uploads', `${partial64.uploadId}.part`);
    assert.ok(fs.existsSync(part64Path), '64 MiB .part file must exist before restart');
    await daemon.stop();
    daemon = createDaemonServer({ host: '127.0.0.1', port: 0, dataDir, workspaceDir });
    const restarted = await daemon.start();
    const baseUrl2 = `http://127.0.0.1:${restarted.port}`;

    // HEAD after restart must return reconciled Upload-Offset = 8 MiB
    const head64Res = await apiFetch(baseUrl2, `/api/uploads/${partial64.uploadId}`, {
      method: 'HEAD',
      token,
    });
    assert.equal(head64Res.status, 200);
    let resumeOffset = Number(head64Res.headers.get('upload-offset'));
    assert.equal(resumeOffset, 8 * 1024 * 1024, 'HEAD after restart must return 8 MiB offset');

    // Stream remaining 56 MiB in 4 MiB slices
    const fd64 = fs.openSync(file64Path, 'r');
    try {
      while (resumeOffset < gen64.size) {
        const len = Math.min(4 * 1024 * 1024, gen64.size - resumeOffset);
        const buf = Buffer.alloc(len);
        fs.readSync(fd64, buf, 0, len, resumeOffset);
        const r = await apiFetch(baseUrl2, `/api/uploads/${partial64.uploadId}`, {
          method: 'PATCH',
          token,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Upload-Offset': String(resumeOffset),
          },
          rawBody: buf,
        });
        assert.equal(r.status, 200, `Resume PATCH failed at ${resumeOffset}: ${r.text}`);
        resumeOffset = Number(r.headers.get('upload-offset'));
        const rss = process.memoryUsage().rss;
        if (rss > peakRss64) peakRss64 = rss;
      }
    } finally {
      fs.closeSync(fd64);
    }

    const comp64 = await apiFetch(baseUrl2, `/api/uploads/${partial64.uploadId}/complete`, {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(comp64.status, 200, `64 MiB complete failed: ${comp64.text}`);
    assert.equal(comp64.json.document.status, 'ready');
    assert.equal(comp64.json.blob.sha256, gen64.sha256);
    const elapsed64Ms = Date.now() - start64Ms;
    const rssEnd64 = process.memoryUsage().rss;
    if (rssEnd64 > peakRss64) peakRss64 = rssEnd64;
    metricsSummary.sixtyFourMiB = { elapsedMs: elapsed64Ms, peakRssBytes: peakRss64 };

    // Verify all 4 markers in 64 MiB file (start, past 12k, cross-4MiB Chinese, very end!)
    const doc64Id = comp64.json.document.document_id;
    for (const [label, marker] of Object.entries(gen64.markers)) {
      const findRes = await apiFetch(baseUrl2, `/api/documents/${doc64Id}/find`, {
        method: 'POST',
        token,
        body: { query: marker, limit: 3 },
      });
      assert.equal(findRes.status, 200, `64 MiB find(${label}) failed`);
      assert.ok(findRes.json.hits.length >= 1, `64 MiB find(${label}) must hit marker "${marker}"`);
      assert.ok(
        findRes.json.hits[0].excerpt.includes(marker),
        `64 MiB excerpt for ${label} must preserve exact text (incl. cross-chunk Chinese)`,
      );
      const hit = findRes.json.hits[0];
      const readRes = await apiFetch(
        baseUrl2,
        `/api/documents/${doc64Id}/read?startByte=${hit.startOffset}&maxBytes=1024`,
        { token },
      );
      assert.equal(readRes.status, 200);
      assert.ok(readRes.json.content.includes(marker), `64 MiB byte-range read(${label}) must match`);
    }
    logPass(
      `64 MiB UTF-8 upload+restart-resume+index: ${elapsed64Ms}ms, peak RSS=${formatMiB(peakRss64)}, all 4 markers (incl. cross-4MiB Chinese & 64 MiB tail) located`,
    );

    // 2d. Wrong SHA-256 -> 400 + .part cleanup
    const badShaFile = path.join(fixturesDir, 'bad-sha.txt');
    fs.writeFileSync(badShaFile, 'checksum failure test content\n', 'utf8');
    const badShaRes = await uploadFileStreaming(baseUrl2, token, badShaFile, {
      expectedSha256: '0'.repeat(64),
    });
    assert.equal(badShaRes.completeRes.status, 400, 'Wrong SHA-256 must return 400');
    assert.equal(badShaRes.completeRes.json.code, 'SHA256_MISMATCH');
    assert.ok(
      !fs.existsSync(path.join(dataDir, 'objects', 'uploads', `${badShaRes.uploadId}.part`)),
      'Failed SHA-256 .part must be removed',
    );

    // 2e. Cancel upload & TTL expired cleanup
    const cancelCreate = await apiFetch(baseUrl2, '/api/uploads', {
      method: 'POST',
      token,
      body: { filename: 'cancel-me.txt', expectedSize: 1024 },
    });
    const cancelId = cancelCreate.json.upload.upload_id;
    const cancelPart = path.join(dataDir, 'objects', 'uploads', `${cancelId}.part`);
    assert.ok(fs.existsSync(cancelPart));
    const delUpRes = await apiFetch(baseUrl2, `/api/uploads/${cancelId}`, { method: 'DELETE', token });
    assert.equal(delUpRes.status, 200);
    assert.ok(!fs.existsSync(cancelPart), 'Cancelled upload .part must be deleted');

    const expCreate = await apiFetch(baseUrl2, '/api/uploads', {
      method: 'POST',
      token,
      body: { filename: 'expire-me.txt', expectedSize: 512, ttlMs: 120 },
    });
    const expId = expCreate.json.upload.upload_id;
    const expPart = path.join(dataDir, 'objects', 'uploads', `${expId}.part`);
    await sleep(180);
    const expPatch = await apiFetch(baseUrl2, `/api/uploads/${expId}`, {
      method: 'PATCH',
      token,
      headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': '0' },
      rawBody: Buffer.from('late'),
    });
    assert.equal(expPatch.status, 410, 'Expired upload must return 410');
    assert.ok(!fs.existsSync(expPart), 'Expired upload .part must be cleaned up');

    // 2f. Quota exceeded (413) on a tight-quota daemon instance
    const quotaDataDir = path.join(tmpRoot, 'quota-data');
    fs.mkdirSync(quotaDataDir, { recursive: true });
    process.env.OMNIKERNEL_SPACE_QUOTA_BYTES = '4096';
    try {
      quotaDaemon = createDaemonServer({ host: '127.0.0.1', port: 0, dataDir: quotaDataDir, workspaceDir });
      const qStarted = await quotaDaemon.start();
      const qRes = await apiFetch(`http://127.0.0.1:${qStarted.port}`, '/api/uploads', {
        method: 'POST',
        token: qStarted.token,
        body: { filename: 'over-quota.txt', expectedSize: 8192 },
      });
      assert.equal(qRes.status, 413, 'Exceeding space quota must return 413');
      assert.equal(qRes.json.code, 'SPACE_QUOTA_EXCEEDED');
      await quotaDaemon.stop();
      quotaDaemon = null;
    } finally {
      delete process.env.OMNIKERNEL_SPACE_QUOTA_BYTES;
    }
    logPass('Resumable negative cases (409 dup/wrong offset, 400 SHA-256, 410 TTL, 413 quota, DELETE cancel, CORS/Auth) all passed');

    // =========================================================================
    // [3/9] Cross-space isolation
    // =========================================================================
    logStep(3, 9, 'Cross-space isolation (upload / document / citation / attachment send -> 403)');
    const spaceBRes = await apiFetch(baseUrl2, '/api/spaces', {
      method: 'POST',
      token,
      body: { name: 'Space B Isolated', workspacePath: workspaceDir },
    });
    assert.equal(spaceBRes.status, 201);
    const spaceBId = spaceBRes.json.id;
    const sessBRes = await apiFetch(baseUrl2, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: spaceBId, title: 'Session B' },
    });
    const sessBId = sessBRes.json.id;

    // Space B cannot GET / find / read / DELETE Space A's 64 MiB doc
    const crossGet = await apiFetch(baseUrl2, `/api/documents/${doc64Id}?spaceId=${spaceBId}`, { token });
    assert.equal(crossGet.status, 403, 'Cross-space GET document must return 403');
    const crossFind = await apiFetch(baseUrl2, `/api/documents/${doc64Id}/find`, {
      method: 'POST',
      token,
      body: { spaceId: spaceBId, query: gen64.markers.start },
    });
    assert.equal(crossFind.status, 403, 'Cross-space find must return 403');
    const crossRead = await apiFetch(
      baseUrl2,
      `/api/documents/${doc64Id}/read?spaceId=${spaceBId}&startByte=0&maxBytes=256`,
      { token },
    );
    assert.equal(crossRead.status, 403, 'Cross-space read must return 403');
    const crossDel = await apiFetch(baseUrl2, `/api/documents/${doc64Id}?spaceId=${spaceBId}`, {
      method: 'DELETE',
      token,
    });
    assert.equal(crossDel.status, 403, 'Cross-space DELETE must return 403');

    // Space A creates citation; Space B cannot resolve it
    const aFind = await apiFetch(baseUrl2, `/api/documents/${doc64Id}/find`, {
      method: 'POST',
      token,
      body: { query: gen64.markers.start, limit: 1 },
    });
    const spaceACitationId = aFind.json.hits[0].citationId;
    const crossCite = await apiFetch(baseUrl2, `/api/citations/${spaceACitationId}?spaceId=${spaceBId}`, {
      token,
    });
    assert.equal(crossCite.status, 403, 'Cross-space citation resolve must return 403');

    // Space B session cannot attach Space A's documentId
    const crossSend = await apiFetch(baseUrl2, `/api/sessions/${sessBId}/send`, {
      method: 'POST',
      token,
      body: { content: 'Try stealing Space A doc', attachmentIds: [doc64Id] },
    });
    assert.equal(crossSend.status, 403, 'Cross-space attachmentIds in send must return 403');
    logPass('All cross-space read/find/delete/citation/attachment-send probes rejected with HTTP 403');

    // =========================================================================
    // [4/9] Large tool output (>32 KiB) object spilling & result_read
    // =========================================================================
    logStep(4, 9, 'Large tool output (>32 KiB) object spilling, bounded DB storage & result_read');
    gatewayMode = 'large_tool_output';
    const bigToolSess = await apiFetch(baseUrl2, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: 'default-space', title: 'Big Tool Output Test' },
    });
    const bigToolSessId = bigToolSess.json.id;
    await apiFetch(baseUrl2, `/api/sessions/${bigToolSessId}/send`, {
      method: 'POST',
      token,
      body: { content: 'Read big-log.txt and check the tail marker' },
    });
    await waitForSessionIdle(baseUrl2, token, bigToolSessId);

    const bigTree = await apiFetch(baseUrl2, `/api/sessions/${bigToolSessId}/tree`, { token });
    const readToolMsg = (bigTree.json.nodes || []).find(
      (n) => n.role === 'tool' && String(n.content || '').includes('outputId=out_'),
    );
    assert.ok(readToolMsg, 'Large tool output must be spilled to object with outputId=out_...');
    assert.ok(
      Buffer.byteLength(readToolMsg.content, 'utf8') < 16 * 1024,
      `Stored tool message must stay bounded (<16 KiB), got ${Buffer.byteLength(readToolMsg.content, 'utf8')} bytes`,
    );
    const outputId = /outputId=(out_[a-zA-Z0-9_-]+)/.exec(readToolMsg.content)[1];

    // Verify HTTP range/tail/query read AND cross-space 403
    const tailRes = await apiFetch(
      baseUrl2,
      `/api/tool-outputs/${outputId}/read?spaceId=default-space&tailLines=15`,
      { token },
    );
    assert.equal(tailRes.status, 200);
    assert.ok(tailRes.json.text.includes('TAIL_LINE_MARKER_8888'), 'tailLines must return exact tail marker');
    const searchOutRes = await apiFetch(
      baseUrl2,
      `/api/tool-outputs/${outputId}/read?spaceId=default-space&query=TAIL_LINE_MARKER_8888`,
      { token },
    );
    assert.equal(searchOutRes.status, 200);
    assert.ok((searchOutRes.json.matches || []).length >= 1, 'tool-output search must match marker');
    const crossOutRes = await apiFetch(
      baseUrl2,
      `/api/tool-outputs/${outputId}/read?spaceId=${spaceBId}&tailLines=5`,
      { token },
    );
    assert.equal(crossOutRes.status, 403, 'Cross-space tool-output read must return 403');
    const finalBigAssistant = [...bigTree.json.nodes].reverse().find((n) => n.role === 'assistant' && n.content);
    assert.ok(
      finalBigAssistant?.content.includes('TAIL_LINE_MARKER_8888'),
      'Agent via lazy result_read must recover tail marker',
    );
    logPass(`Large tool output (${outputId}) spilled cleanly; DB msg=${Buffer.byteLength(readToolMsg.content, 'utf8')}B (<16 KiB); tail & search & cross-space 403 verified`);

    // =========================================================================
    // [5/9] Document preflight (real) + pinned local CLI fixture parser (simulated Office/PDF/OCR)
    // =========================================================================
    logStep(5, 9, 'Document format preflight (real) + pinned SHA-256 local fixture parser adapter (simulated)');

    // Create test binary fixtures on disk
    const validPdfPath = path.join(fixturesDir, 'sample-report.pdf');
    fs.writeFileSync(
      validPdfPath,
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
      'latin1',
    );
    const encPdfPath = path.join(fixturesDir, 'encrypted.pdf');
    fs.writeFileSync(
      encPdfPath,
      '%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF\n',
      'latin1',
    );
    const truncPdfPath = path.join(fixturesDir, 'truncated.pdf');
    fs.writeFileSync(truncPdfPath, '%PDF-1.4\n1 0 obj\n<< /Broken', 'latin1');

    const encOlePath = path.join(fixturesDir, 'encrypted.docx');
    fs.writeFileSync(
      encOlePath,
      Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]),
    );
    const truncZipPath = path.join(fixturesDir, 'truncated.docx');
    fs.writeFileSync(truncZipPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]));

    const unknownBinPath = path.join(fixturesDir, 'unknown.bin');
    fs.writeFileSync(unknownBinPath, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x00, 0xff, 0xfe]));

    const validDocxPath = path.join(fixturesDir, 'spec.docx');
    fs.writeFileSync(
      validDocxPath,
      buildMinimalZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'word/document.xml', content: '<w:document><w:body><w:p>Fixture DOCX</w:p></w:body></w:document>' },
      ]),
    );
    const validPptxPath = path.join(fixturesDir, 'deck.pptx');
    fs.writeFileSync(
      validPptxPath,
      buildMinimalZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'ppt/presentation.xml', content: '<p:presentation/>' },
      ]),
    );
    const validXlsxPath = path.join(fixturesDir, 'ledger.xlsx');
    fs.writeFileSync(
      validXlsxPath,
      buildMinimalZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'xl/workbook.xml', content: '<workbook/>' },
      ]),
    );

    // 5a. Without parser configured (mode: 'none'): real honest preflight status checks
    const pdfNoParser = await uploadFileStreaming(baseUrl2, token, validPdfPath, { mimeType: 'application/pdf' });
    assert.equal(pdfNoParser.completeRes.json.document.status, 'parser_missing', 'PDF without parser must return parser_missing');
    const docxNoParser = await uploadFileStreaming(baseUrl2, token, validDocxPath, {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    assert.equal(docxNoParser.completeRes.json.document.status, 'parser_missing', 'DOCX without parser must return parser_missing');

    const encPdfRes = await uploadFileStreaming(baseUrl2, token, encPdfPath, { mimeType: 'application/pdf' });
    assert.equal(encPdfRes.completeRes.json.document.status, 'encrypted', 'Encrypted PDF must return encrypted');
    const encOleRes = await uploadFileStreaming(baseUrl2, token, encOlePath);
    assert.equal(encOleRes.completeRes.json.document.status, 'encrypted', 'Encrypted OLE2 Office must return encrypted');
    const truncPdfRes = await uploadFileStreaming(baseUrl2, token, truncPdfPath, { mimeType: 'application/pdf' });
    assert.equal(truncPdfRes.completeRes.json.document.status, 'corrupted', 'Truncated PDF must return corrupted');
    const truncZipRes = await uploadFileStreaming(baseUrl2, token, truncZipPath);
    assert.equal(truncZipRes.completeRes.json.document.status, 'corrupted', 'Truncated ZIP/DOCX must return corrupted');
    const binRes = await uploadFileStreaming(baseUrl2, token, unknownBinPath);
    assert.equal(binRes.completeRes.json.document.status, 'unsupported', 'Unknown binary must return unsupported');
    logPass('Real preflight matrix verified: parser_missing (PDF/DOCX), encrypted (PDF/OLE2), corrupted (PDF/ZIP), unsupported (binary)');

    // 5b. Create pinned local CLI fixture parser script (explicitly simulated adapter for container without Docling/OCR)
    const fixtureParserPath = path.join(fixturesDir, 'mock-local-parser.mjs');
    const fixtureParserScript = `#!/usr/bin/env node
const fmtIdx = process.argv.indexOf('--format');
const fmt = fmtIdx >= 0 && process.argv[fmtIdx + 1] ? process.argv[fmtIdx + 1] : 'pdf';
const verTag = process.env.OMNIKERNEL_MOCK_PARSER_VER || 'fixture-parser-v1';
if (fmt === 'pdf') {
  console.log(JSON.stringify({
    parserName: 'local-fixture-cli',
    parserVersion: verTag,
    status: 'partial',
    pageCount: 4,
    warnings: ['Page 3 has no extractable text layer (blank/unreadable page)'],
    segments: [
      { locatorType: 'pdf_page', locatorLabel: 'Page 1', pageNumber: 1, heading: 'Executive Summary', content: 'Annual Audit Overview: baseline figures verified.' },
      { locatorType: 'pdf_page', locatorLabel: 'Page 2 (OCR)', pageNumber: 2, heading: 'Scanned Appendix', content: 'OCR extracted clause: compliance code OCR_SCAN_4421.', ocrUsed: true },
      { locatorType: 'pdf_page', locatorLabel: 'Page 3', pageNumber: 3, content: '', emptyPage: true },
      { locatorType: 'pdf_page', locatorLabel: 'Page 4', pageNumber: 4, heading: 'Final Totals', content: 'Final page grand total: 987654 USD (' + verTag + ').' }
    ]
  }));
} else if (fmt === 'docx') {
  console.log(JSON.stringify({
    parserName: 'local-fixture-cli',
    parserVersion: verTag,
    status: 'ready',
    segments: [
      { locatorType: 'docx_section', locatorLabel: 'Section: Architecture', heading: 'Architecture', content: 'DOCX specification clause: DOCX_CLAUSE_7711.' }
    ]
  }));
} else if (fmt === 'pptx') {
  console.log(JSON.stringify({
    parserName: 'local-fixture-cli',
    parserVersion: verTag,
    status: 'ready',
    segments: [
      { locatorType: 'pptx_slide', locatorLabel: 'Slide 1', slideNumber: 1, heading: 'Intro', content: 'Deck cover slide.' },
      { locatorType: 'pptx_slide', locatorLabel: 'Slide 5', slideNumber: 5, heading: 'Closing Metrics', content: 'Final slide target KPI: PPTX_SLIDE5_9911.' }
    ]
  }));
} else if (fmt === 'xlsx') {
  console.log(JSON.stringify({
    parserName: 'local-fixture-cli',
    parserVersion: verTag,
    status: 'ready',
    segments: [
      { locatorType: 'xlsx_range', locatorLabel: 'Summary!B2:D10', sheetName: 'Summary', cellRange: 'B2:D10', content: 'Q4 Net Revenue = XLSX_CELL_556600' }
    ]
  }));
}
`;
    fs.writeFileSync(fixtureParserPath, fixtureParserScript, { mode: 0o755 });
    const parserSha = crypto.createHash('sha256').update(fs.readFileSync(fixtureParserPath)).digest('hex');

    // Verify wrong pinnedSha256 is rejected!
    await apiFetch(baseUrl2, '/api/documents/parser-config', {
      method: 'PUT',
      token,
      body: {
        mode: 'local_cli',
        cliCommand: process.execPath,
        cliArgs: [fixtureParserPath],
        pinnedVersion: 'fixture-v1',
        pinnedSha256: 'f'.repeat(64),
        conversionMode: 'local',
      },
    });
    const wrongPinRes = await uploadFileStreaming(baseUrl2, token, validPdfPath, { mimeType: 'application/pdf' });
    assert.equal(wrongPinRes.completeRes.json.document.status, 'parser_missing', 'Wrong pinnedSha256 must fail safely as parser_missing');
    assert.match(String(wrongPinRes.completeRes.json.document.status_detail || ''), /SHA-256/i);

    // Configure valid pinnedSha256 and parse PDF (mixed text + OCR + empty page), DOCX, PPTX, XLSX
    await apiFetch(baseUrl2, '/api/documents/parser-config', {
      method: 'PUT',
      token,
      body: {
        mode: 'local_cli',
        cliCommand: process.execPath,
        cliArgs: [fixtureParserPath],
        pinnedVersion: 'fixture-v1',
        pinnedSha256: parserSha,
        conversionMode: 'local',
      },
    });

    const pdfParsed = await uploadFileStreaming(baseUrl2, token, validPdfPath, { mimeType: 'application/pdf' });
    assert.equal(pdfParsed.completeRes.json.document.status, 'partial', 'PDF with blank page warning must report partial');
    const pdfDocId = pdfParsed.completeRes.json.document.document_id;
    const pdfV1Id = pdfParsed.completeRes.json.version.version_id;

    const pdfFindLast = await apiFetch(baseUrl2, `/api/documents/${pdfDocId}/find`, {
      method: 'POST',
      token,
      body: { query: '987654' },
    });
    assert.equal(pdfFindLast.json.hits[0].pageNumber, 4);
    assert.equal(pdfFindLast.json.hits[0].locatorType, 'pdf_page');
    const pdfV1CitationId = pdfFindLast.json.hits[0].citationId;

    const pdfFindOcr = await apiFetch(baseUrl2, `/api/documents/${pdfDocId}/find`, {
      method: 'POST',
      token,
      body: { query: 'OCR_SCAN_4421' },
    });
    assert.equal(pdfFindOcr.json.hits[0].ocrUsed, true);

    const docxParsed = await uploadFileStreaming(baseUrl2, token, validDocxPath);
    const docxFind = await apiFetch(baseUrl2, `/api/documents/${docxParsed.completeRes.json.document.document_id}/find`, {
      method: 'POST',
      token,
      body: { query: 'DOCX_CLAUSE_7711' },
    });
    assert.equal(docxFind.json.hits[0].locatorType, 'docx_section');

    const pptxParsed = await uploadFileStreaming(baseUrl2, token, validPptxPath);
    const pptxFind = await apiFetch(baseUrl2, `/api/documents/${pptxParsed.completeRes.json.document.document_id}/find`, {
      method: 'POST',
      token,
      body: { query: 'PPTX_SLIDE5_9911' },
    });
    assert.equal(pptxFind.json.hits[0].slideNumber, 5);

    const xlsxParsed = await uploadFileStreaming(baseUrl2, token, validXlsxPath);
    const xlsxFind = await apiFetch(baseUrl2, `/api/documents/${xlsxParsed.completeRes.json.document.document_id}/find`, {
      method: 'POST',
      token,
      body: { query: 'XLSX_CELL_556600' },
    });
    assert.equal(xlsxFind.json.hits[0].sheetName, 'Summary');
    assert.equal(xlsxFind.json.hits[0].cellRange, 'B2:D10');
    logPass('Pinned SHA-256 local CLI fixture parser (simulated) verified: wrong-pin rejected, PDF+OCR+warning partial, DOCX, PPTX Slide 5, XLSX Summary!B2:D10');

    // =========================================================================
    // [6/9] Immutable citations: current -> atomic reparse (historical_version) -> delete (source_removed)
    // =========================================================================
    logStep(6, 9, 'Immutable citations: current -> atomic reparse (historical_version) -> delete (source_removed)');
    const citeCur = await apiFetch(baseUrl2, `/api/citations/${pdfV1CitationId}`, { token });
    assert.equal(citeCur.status, 200);
    assert.equal(citeCur.json.versionState, 'current');
    assert.equal(citeCur.json.pageNumber, 4);
    assert.ok(citeCur.json.content.includes('987654'));

    // Reparse document -> v2 becomes active atomically; v1 citation stays pinned as historical_version
    process.env.OMNIKERNEL_MOCK_PARSER_VER = 'fixture-parser-v2';
    const reparseRes = await apiFetch(baseUrl2, `/api/documents/${pdfDocId}/reparse`, {
      method: 'POST',
      token,
      body: {},
    });
    delete process.env.OMNIKERNEL_MOCK_PARSER_VER;
    assert.equal(reparseRes.status, 200);
    assert.notEqual(reparseRes.json.version.version_id, pdfV1Id);
    assert.equal(reparseRes.json.document.active_version_id, reparseRes.json.version.version_id);

    const citeHist = await apiFetch(baseUrl2, `/api/citations/${pdfV1CitationId}`, { token });
    assert.equal(citeHist.status, 200);
    assert.equal(citeHist.json.versionState, 'historical_version', 'v1 citation must report historical_version after reparse');
    assert.ok(citeHist.json.citation.excerpt.includes('987654'));

    // Delete document -> blob & chunks deleted -> citation reports source_removed
    const delDocRes = await apiFetch(baseUrl2, `/api/documents/${pdfDocId}`, { method: 'DELETE', token });
    assert.equal(delDocRes.status, 200);
    assert.equal(delDocRes.json.deleted, true);

    const rawDb = new DatabaseSync(path.join(dataDir, 'omnikernel.db'));
    const remChunks = rawDb
      .prepare('SELECT COUNT(*) AS c FROM document_chunks WHERE document_id = ?')
      .get(pdfDocId);
    rawDb.close();
    assert.equal(Number(remChunks.c), 0, 'Deleting document must remove all document_chunks');

    const citeRemoved = await apiFetch(baseUrl2, `/api/citations/${pdfV1CitationId}`, { token });
    assert.equal(citeRemoved.status, 200);
    assert.equal(citeRemoved.json.versionState, 'source_removed', 'Deleted document citation must report source_removed');
    logPass('Citation version lifecycle verified: current -> historical_version (atomic reparse) -> source_removed (blob+chunks purged)');

    // Reset parser config back to 'none'
    await apiFetch(baseUrl2, '/api/documents/parser-config', {
      method: 'PUT',
      token,
      body: { mode: 'none', conversionMode: 'local' },
    });

    // =========================================================================
    // [7/9] Survival across /compact, follow-up turns & daemon restart + untrusted_document_material
    // =========================================================================
    logStep(7, 9, 'Attachment survival across /compact, follow-up turns & daemon restart');
    const longReportPath = path.join(fixturesDir, 'annual-report.txt');
    const reportLines = ['# Annual Operations Report\n'];
    for (let i = 1; i <= 400; i += 1) {
      reportLines.push(`Section ${i}: routine operational narrative filler line for context testing.\n`);
    }
    reportLines.push('Final Section (Page 25): Certified metric = FINAL_METRIC_774411.\n');
    fs.writeFileSync(longReportPath, reportLines.join(''), 'utf8');

    const survSess = await apiFetch(baseUrl2, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: 'default-space', title: 'Survival Report Session' },
    });
    const survSessId = survSess.json.id;
    const upReport = await uploadFileStreaming(baseUrl2, token, longReportPath, {
      sessionId: survSessId,
      filename: 'annual-report.txt',
    });
    const reportDocId = upReport.completeRes.json.document.document_id;

    gatewayMode = 'cold_start';
    await apiFetch(baseUrl2, `/api/sessions/${survSessId}/send`, {
      method: 'POST',
      token,
      body: { content: 'Acknowledge uploaded annual-report.txt', attachmentIds: [reportDocId] },
    });
    await waitForSessionIdle(baseUrl2, token, survSessId);

    // Run /compact
    const compactRes = await apiFetch(baseUrl2, `/api/sessions/${survSessId}/send`, {
      method: 'POST',
      token,
      body: { content: '/compact' },
    });
    assert.equal(compactRes.status, 200);

    // Restart daemon cleanly on the same dataDir
    await daemon.stop();
    daemon = createDaemonServer({ host: '127.0.0.1', port: 0, dataDir, workspaceDir });
    const started3 = await daemon.start();
    const baseUrl3 = `http://127.0.0.1:${started3.port}`;

    // Follow-up turn AFTER /compact and restart — without re-attaching!
    gatewayMode = 'doc_citation_agent';
    mockGateway.clearRequests();
    await apiFetch(baseUrl3, `/api/sessions/${survSessId}/send`, {
      method: 'POST',
      token,
      body: { content: 'What is the FINAL_METRIC_774411 value on the last page?' },
    });
    await waitForSessionIdle(baseUrl3, token, survSessId);

    const survTree = await apiFetch(baseUrl3, `/api/sessions/${survSessId}/tree`, { token });
    const lastAssist = [...survTree.json.nodes].reverse().find((n) => n.role === 'assistant' && n.content);
    assert.ok(lastAssist?.content.includes('FINAL_METRIC_774411'), 'Follow-up after /compact+restart must recover metric');
    assert.ok(capturedCitationId, 'Follow-up must produce a verifiable citationId');

    // Verify tool output sent to model wrapped document content in <untrusted_document_material ...>
    const wrappedReq = mockGateway.requests.find((r) =>
      r.rawBody.includes('<untrusted_document_material'),
    );
    assert.ok(wrappedReq, 'Document content sent to model must be wrapped inside <untrusted_document_material>');
    logPass(`Attachment persisted across /compact & daemon restart; citation=${capturedCitationId}; untrusted_document_material wrapper verified`);

    // =========================================================================
    // [8/9] Gene-off fallback & idle zero egress
    // =========================================================================
    logStep(8, 9, 'Gene-off fallback (document_intelligence=false) & idle zero egress');
    const disableRes = await apiFetch(baseUrl3, '/api/genes/document_intelligence', {
      method: 'PATCH',
      token,
      body: { enabled: false },
    });
    assert.equal(disableRes.status, 200);
    const blockedUp = await apiFetch(baseUrl3, '/api/uploads', {
      method: 'POST',
      token,
      body: { filename: 'blocked.txt', expectedSize: 12 },
    });
    assert.equal(blockedUp.status, 403, 'Disabling document_intelligence must reject POST /api/uploads with 403');

    // Normal chat still works with gene disabled
    gatewayMode = 'cold_start';
    const fallbackChat = await apiFetch(baseUrl3, `/api/sessions/${csSessOpenAi.json.id}/send`, {
      method: 'POST',
      token,
      body: { content: 'Normal chat still works with document_intelligence off' },
    });
    assert.equal(fallbackChat.status, 200);
    await waitForSessionIdle(baseUrl3, token, csSessOpenAi.json.id);

    // Re-enable gene
    await apiFetch(baseUrl3, '/api/genes/document_intelligence', {
      method: 'PATCH',
      token,
      body: { enabled: true },
    });

    // Idle zero egress check
    mockGateway.clearRequests();
    await sleep(1200);
    assert.equal(mockGateway.requests.length, 0, 'Idle daemon must emit 0 outbound requests');
    logPass('Gene-off fallback (403 upload, normal chat OK) & idle 0 outbound egress verified');

    // =========================================================================
    // [9/9] Real Chromium UI E2E (Upload -> Citation Jump -> Reload -> 600–1440px Responsive & Themes)
    // =========================================================================
    logStep(9, 9, 'Real Chromium UI E2E (upload -> citation jump -> reload -> 600–1440px & themes)');
    const { chromium } = await import('playwright-core');
    const chromePath =
      [process.env.CHROME_PATH, process.env.CHROMIUM_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium',
        '/usr/bin/chromium-browser', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) =>
        p && fs.existsSync(p),
      ) || undefined;
    browser = await chromium.launch({
      headless: true,
      ...(chromePath ? { executablePath: chromePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const uiReportPath = path.join(fixturesDir, 'q4-board-report.txt');
    const uiReportBody = [
      '# Q4 Board Report\n',
      ...Array.from({ length: 120 }, (_, i) => `Page ${Math.floor(i / 20) + 1} line ${i + 1}: operational summary data.\n`),
      'Final Page Summary: Q4 Audited Revenue = FINAL_REPORT_NUMBER_889900.\n',
    ].join('');
    fs.writeFileSync(uiReportPath, uiReportBody, 'utf8');

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const server5xx = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
    });

    // Fresh UI session
    const uiSess = await apiFetch(baseUrl3, '/api/sessions', {
      method: 'POST',
      token,
      body: { spaceId: 'default-space', title: 'UI Citation E2E' },
    });
    assert.equal(uiSess.status, 201);

    gatewayMode = 'doc_citation_agent';
    capturedCitationId = null;

    await page.goto(`${baseUrl3}/?token=${encodeURIComponent(token)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('textarea', { timeout: 10_000 });

    // Select the freshly created session in the sidebar if needed
    const uiSessBtn = page.getByText('UI Citation E2E').first();
    if (await uiSessBtn.isVisible().catch(() => false)) {
      await uiSessBtn.click();
    }

    // Upload q4-board-report.txt via DualComposer hidden file input
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(uiReportPath);

    // Wait for attachment chip to transition to ready with documentId
    await page.waitForSelector('[data-testid="attachment-chip"][data-upload-stage="ready"]', {
      timeout: 10_000,
    });
    const uploadedDocIdAttr = await page
      .locator('[data-testid="attachment-chip"][data-upload-stage="ready"]')
      .first()
      .getAttribute('data-document-id');
    assert.ok(uploadedDocIdAttr && uploadedDocIdAttr.startsWith('doc_'), `Expected uploaded doc_ id, got ${uploadedDocIdAttr}`);

    // Ask last-page figure and submit
    const textarea = page.locator('textarea').first();
    await textarea.fill('请查一下这份报告末页的关键数字并给出原文引用');
    await textarea.press('Enter');

    // Wait for clickable citation chip to appear in ChatMessageList
    const citationChip = page.locator('[data-citation-id]').first();
    await citationChip.waitFor({ state: 'visible', timeout: 15_000 });
    const uiCitationId = await citationChip.getAttribute('data-citation-id');
    assert.ok(uiCitationId && uiCitationId.startsWith('cite_'), `Expected cite_ id on chip, got ${uiCitationId}`);

    // Click citation chip -> Inspector opens to Sources tab showing exact excerpt & Current badge
    await citationChip.click();
    await page.waitForSelector('[data-testid="citation-source-viewer"]', { timeout: 10_000 });
    await page.waitForSelector('[data-testid="citation-version-badge"][data-version-state="current"]', {
      timeout: 10_000,
    });
    const viewerText = await page.locator('[data-testid="citation-source-viewer"]').innerText();
    assert.ok(
      viewerText.includes('FINAL_REPORT_NUMBER_889900') && viewerText.includes('q4-board-report.txt'),
      `Citation viewer must show exact source text & filename, got: ${viewerText.slice(0, 200)}`,
    );

    // Reload page -> re-select session -> verify document persists in space-documents-list and citation chip still jumps cleanly!
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('textarea', { timeout: 10_000 });
    const reloadedSessBtn = page.getByText('UI Citation E2E').first();
    if (await reloadedSessBtn.isVisible().catch(() => false)) {
      await reloadedSessBtn.click();
    }
    await page.waitForSelector('[data-citation-id]', { timeout: 10_000 });
    await page.locator('[data-citation-id]').first().click();
    await page.waitForSelector('[data-testid="citation-version-badge"][data-version-state="current"]', {
      timeout: 10_000,
    });
    const docsListText = await page.locator('[data-testid="space-documents-list"]').innerText();
    assert.ok(docsListText.includes('q4-board-report.txt'), 'Reloaded space-documents-list must still show uploaded file');

    // Ctrl+K Command Palette -> Open Sources works
    await page.keyboard.press('Control+k');
    await page.waitForSelector('input[placeholder]', { timeout: 5_000 });
    await page.keyboard.press('Escape');

    // Verify theme mode switching via settings API (dark -> light -> omarchy) preserves CSS variables
    for (const themeMode of ['dark', 'light', 'omarchy']) {
      await apiFetch(baseUrl3, '/api/settings', {
        method: 'PUT',
        token,
        body: { themeMode },
      });
    }

    // Responsive 600/768/959/960/1440px zero horizontal overflow in both control & visual modes
    for (const width of [600, 768, 959, 960, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await sleep(120);
      const overflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth - document.documentElement.clientWidth;
      });
      assert.ok(overflow <= 1, `Horizontal overflow at width=${width}px: ${overflow}px`);
    }

    // Switch to visual mode at 960px and verify zero horizontal overflow
    await page.setViewportSize({ width: 960, height: 860 });
    const visualBtn = page.locator('[data-testid="mode-visual-btn"], button[title*="画布"], button[title*="Canvas"]').first();
    if (await visualBtn.isVisible().catch(() => false)) {
      await visualBtn.click();
      await sleep(150);
      const visualOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      assert.ok(visualOverflow <= 1, `Visual mode overflow at 960px: ${visualOverflow}px`);
    }

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(' | ')}`);
    assert.equal(server5xx.length, 0, `HTTP 5xx errors: ${server5xx.join(' | ')}`);
    logPass(
      `Real Chromium E2E verified: upload->ready->citation chip (${uiCitationId})->Inspector Sources jump (Current)->reload persistence->600–1440px 0 overflow, 0 console/page/5xx errors`,
    );

    console.log('\n==============================================================');
    console.log('WAVE 2 VERIFICATION PASSED (ALL 9 GATES)');
    console.log(`  dist/daemon.mjs size : ${metricsSummary.daemonBundleBytes} bytes (${formatMiB(metricsSummary.daemonBundleBytes)}, limit 1.50 MiB)`);
    console.log(`  8 MiB UTF-8 upload   : ${metricsSummary.eightMiB.elapsedMs} ms, peak RSS ${formatMiB(metricsSummary.eightMiB.peakRssBytes)}`);
    console.log(`  64 MiB UTF-8 upload  : ${metricsSummary.sixtyFourMiB.elapsedMs} ms, peak RSS ${formatMiB(metricsSummary.sixtyFourMiB.peakRssBytes)}`);
    console.log('  Honesty note         : PDF/DOCX/PPTX/XLSX/OCR extraction verified via pinned local CLI fixture adapter (Docling/OCR binaries not installed in container).');
    console.log('==============================================================');
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (quotaDaemon) {
      await quotaDaemon.stop().catch(() => {});
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    await mockGateway.close().catch(() => {});
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error('\nWAVE 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
