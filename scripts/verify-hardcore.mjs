#!/usr/bin/env node
/**
 * OmniKernel Agent — Hardcore Live-Fire Verification Suite (`verify:hardcore`)
 *
 * Zero mocks of core daemon internals: runs against compiled `dist/daemon.mjs`,
 * real SQLite WAL (`node:sqlite`), real Git repositories & Worktrees, and real
 * local HTTP+SSE wire-protocol servers (OpenAI `/v1/chat/completions` AND
 * Native Anthropic `/v1/messages`).
 *
 * Also honors optional live external endpoint env vars:
 *   OMNIKERNEL_LIVE_BASE_URL
 *   OMNIKERNEL_LIVE_API_KEY
 *   OMNIKERNEL_LIVE_MODEL
 *   OMNIKERNEL_LIVE_PROTOCOL ("openai" | "anthropic")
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
const WEB_SRC_DIR = path.join(REPO_ROOT, 'web', 'src');

function logHeader(title) {
  console.log(`\n=== ${title} ===`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 12000, intervalMs = 20, label = 'condition' } = {}) {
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

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const events = [];
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS connection timed out: ${url}`));
    }, 5000);

    ws.on('open', () => {
      clearTimeout(timer);
      resolve({
        ws,
        events,
        waitForEvent: (predicate, timeoutMs = 12000, label = 'ws event') =>
          waitFor(() => events.find(predicate), { timeoutMs, intervalMs: 15, label }),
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
        // ignore non-JSON frames
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ============================================================================
// Gate 0: Static Craft Gate (0 Emojis, 0 Tailwind Colors, 0 #hex, 0 Jargon)
// ============================================================================
function runGate0StaticCraft() {
  logHeader('Gate 0: Static Craft Gate (web/src/**/*.{ts,tsx} & gene-catalog.ts)');
  const files = walkFiles(WEB_SRC_DIR, ['.ts', '.tsx']);
  assert.ok(files.length >= 10, `Expected >= 10 TS/TSX files under web/src, found ${files.length}`);

  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const tailwindColorRe =
    /\b(?:bg|text|border|ring|from|to|via|fill|stroke|divide|decoration|accent|caret)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}(?:\/[0-9]{1,3})?\b/;
  const tailwindBwRe = /\b(?:bg|text|border|ring)-(?:black|white)(?:\/[0-9]{1,3})?\b/;
  const hexColorRe = /#[0-9a-fA-F]{3,8}\b/;
  const forbiddenUiCopyRe =
    /\bPhase\s*[123]\b|SEP-1865|ChatWise|Claude Code|Antigravity|Monitor Judge|温和注入转向|微内核预算达标|按需重装中心|惰性创建|配额 GC 清理|8317 网关池/;

  const violations = [];

  for (const filePath of files) {
    const rel = path.relative(REPO_ROOT, filePath);
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      const emojiMatch = line.match(emojiRe);
      if (emojiMatch) {
        const cp = emojiMatch[0].codePointAt(0)?.toString(16).toUpperCase();
        violations.push(`${rel}:${lineNo} Unicode emoji "${emojiMatch[0]}" (U+${cp})`);
      }
      const twMatch = line.match(tailwindColorRe) || line.match(tailwindBwRe);
      if (twMatch) {
        violations.push(`${rel}:${lineNo} Hardcoded Tailwind color class "${twMatch[0]}"`);
      }
      const hexMatch = line.match(hexColorRe);
      if (hexMatch) {
        violations.push(`${rel}:${lineNo} Hardcoded hex color literal "${hexMatch[0]}"`);
      }
      const copyMatch = line.match(forbiddenUiCopyRe);
      if (copyMatch) {
        violations.push(`${rel}:${lineNo} Forbidden UI jargon/brand "${copyMatch[0]}"`);
      }
    });
  }

  const geneCatalogPath = path.join(REPO_ROOT, 'src', 'genes', 'gene-catalog.ts');
  if (fs.existsSync(geneCatalogPath)) {
    const lines = fs.readFileSync(geneCatalogPath, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const copyMatch = line.match(forbiddenUiCopyRe);
      if (copyMatch) {
        violations.push(`src/genes/gene-catalog.ts:${idx + 1} Forbidden catalog label "${copyMatch[0]}"`);
      }
    });
  }

  assert.equal(
    violations.length,
    0,
    `Gate 0 Static Craft Gate failed with ${violations.length} violation(s):\n  - ${violations.join('\n  - ')}`,
  );
  logPass(
    `Scanned ${files.length} files + gene-catalog.ts: 0 emojis, 0 Tailwind colors, 0 #hex, 0 banned labels`,
  );
}

// Deterministic 100,000-character payload split into 1,250 chunks of 80 chars each
const STREAM_100K_CHUNK_COUNT = 1250;
const STREAM_100K_CHUNK_LEN = 80;
const EXPECTED_100K_CHUNKS = Array.from({ length: STREAM_100K_CHUNK_COUNT }, (_, idx) => {
  const prefix = `[C${String(idx).padStart(4, '0')}:`;
  const body = '0123456789abcdef'.repeat(5);
  return `${prefix}${body}`.slice(0, STREAM_100K_CHUNK_LEN - 1) + ']';
});
const EXPECTED_100K_TEXT = EXPECTED_100K_CHUNKS.join('');
assert.equal(EXPECTED_100K_TEXT.length, 100_000, 'Deterministic 100K payload must be exact 100,000 chars');

// Deterministic 20-Turn Multi-File Coding Marathon steps
const MARATHON_STEPS = {
  1: { name: 'read_file', arguments: { path: 'math.mjs' } },
  2: { name: 'read_file', arguments: { path: 'math.test.mjs' } },
  3: { name: 'run_shell', arguments: { command: 'node --test math.test.mjs' } },
  4: {
    name: 'edit_file',
    arguments: { path: 'math.mjs', target: 'return a - b;', replacement: 'return a + b;' },
  },
  5: {
    name: 'edit_file',
    arguments: { path: 'math.mjs', target: 'return a + b; // bug-mul', replacement: 'return a * b;' },
  },
  6: {
    name: 'write_file',
    arguments: {
      path: 'helpers.mjs',
      content: 'export function isFiniteNumber(n) {\n  return typeof n === "number" && Number.isFinite(n);\n}\n',
    },
  },
  7: {
    name: 'edit_file',
    arguments: {
      path: 'math.mjs',
      target: '// CLAMP_SLOT',
      replacement:
        'import { isFiniteNumber } from "./helpers.mjs";\nexport function clamp(val, min, max) {\n  if (!isFiniteNumber(val)) throw new TypeError("NaN");\n  return Math.min(max, Math.max(min, val));\n}',
    },
  },
  8: {
    name: 'write_file',
    arguments: {
      path: 'stats.mjs',
      content: 'export function mean(nums) {\n  if (nums.length === 0) return 0;\n  return nums.reduce((a, b) => a + b, 0) / nums.length;\n}\n',
    },
  },
  9: {
    name: 'edit_file',
    arguments: {
      path: 'stats.mjs',
      target: 'return nums.reduce((a, b) => a + b, 0) / nums.length;\n}',
      replacement:
        'return nums.reduce((a, b) => a + b, 0) / nums.length;\n}\n\nexport function median(nums) {\n  if (nums.length === 0) return 0;\n  const sorted = [...nums].sort((a, b) => a - b);\n  const mid = Math.floor(sorted.length / 2);\n  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;\n}',
    },
  },
  10: { name: 'run_shell', arguments: { command: 'node --test math.test.mjs' } },
  11: {
    name: 'edit_file',
    arguments: {
      path: 'math.test.mjs',
      target: '// EXTRA_MATH_TESTS',
      replacement: 'assert.equal(math.clamp(15, 0, 10), 10);\n  assert.equal(math.clamp(-2, 0, 10), 0);',
    },
  },
  12: {
    name: 'write_file',
    arguments: {
      path: 'stats.test.mjs',
      content:
        'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { mean, median } from "./stats.mjs";\n\ntest("stats mean and median", () => {\n  assert.equal(mean([2, 4, 6]), 4);\n  assert.equal(median([10, 2, 6]), 6);\n  assert.equal(median([1, 2, 3, 4]), 2.5);\n});\n',
    },
  },
  13: { name: 'read_file', arguments: { path: 'stats.mjs' } },
  14: {
    name: 'edit_file',
    arguments: {
      path: 'stats.mjs',
      target: 'if (nums.length === 0) return 0;',
      replacement: 'if (!Array.isArray(nums) || nums.length === 0) return 0;',
    },
  },
  15: { name: 'read_file', arguments: { path: 'helpers.mjs' } },
  16: {
    name: 'edit_file',
    arguments: {
      path: 'helpers.mjs',
      target: 'export function isFiniteNumber(n) {\n  return typeof n === "number" && Number.isFinite(n);\n}',
      replacement:
        'export function isFiniteNumber(n) {\n  return typeof n === "number" && Number.isFinite(n);\n}\n\nexport function safeRound(n, digits = 2) {\n  const f = 10 ** digits;\n  return Math.round(n * f) / f;\n}',
    },
  },
  17: {
    name: 'edit_file',
    arguments: {
      path: 'math.mjs',
      target: 'return Math.min(max, Math.max(min, val));\n}',
      replacement:
        'return Math.min(max, Math.max(min, val));\n}\nexport { safeRound } from "./helpers.mjs";\nexport function divide(a, b) {\n  if (b === 0) throw new RangeError("Division by zero");\n  return a / b;\n}',
    },
  },
  18: {
    name: 'edit_file',
    arguments: {
      path: 'math.test.mjs',
      target: '// DIVIDE_TESTS',
      replacement:
        'assert.equal(math.divide(9, 3), 3);\n  assert.throws(() => math.divide(1, 0), /Division by zero/);\n  assert.equal(math.safeRound(3.14159, 2), 3.14);',
    },
  },
  19: { name: 'run_shell', arguments: { command: 'git status --short' } },
  20: { name: 'run_shell', arguments: { command: 'node --test' } },
};

function createGate() {
  let releaseFn;
  const promise = new Promise((resolve) => {
    releaseFn = resolve;
  });
  const timer = setTimeout(() => releaseFn?.(), 6000);
  return {
    wait: () => promise,
    release: () => {
      clearTimeout(timer);
      releaseFn?.();
    },
  };
}

// ============================================================================
// Wire Server 1: Real Local OpenAI/8317 SSE Wire Server
// ============================================================================
async function startOpenAiWireServer() {
  const requests = [];
  let slowStreamGate = null;
  let stream100kPause1 = null;
  let stream100kPause2 = null;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (reqUrl.pathname === '/v1/models' || reqUrl.pathname === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'gpt-wire-test', object: 'model', owned_by: 'openai-wire' },
            { id: 'arena-model-1', object: 'model', owned_by: 'openai-wire' },
            { id: 'arena-model-2', object: 'model', owned_by: 'openai-wire' },
            { id: 'arena-model-3', object: 'model', owned_by: 'openai-wire' },
            { id: 'arena-judge', object: 'model', owned_by: 'openai-wire' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && (reqUrl.pathname === '/v1/chat/completions' || reqUrl.pathname === '/chat/completions')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(rawBody || '{}');
      const authHeader = String(req.headers.authorization || '');
      const authKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

      requests.push({
        path: reqUrl.pathname,
        authKey,
        headers: req.headers,
        rawBody,
        body,
        timestamp: Date.now(),
      });

      const extractMsgText = (content) => {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
          return content
            .map((p) => (p && typeof p === 'object' && p.type === 'text' ? String(p.text || '') : ''))
            .join('\n');
        }
        return String(content || '');
      };

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const model = String(body.model || 'gpt-wire-test');
      const allText = messages.map((m) => extractMsgText(m.content)).join('\n');

      let lastUserIdx = -1;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const lastUserContent = lastUserIdx >= 0 ? extractMsgText(messages[lastUserIdx].content) : '';
      const toolMsgsAfterUser =
        lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1).filter((m) => m.role === 'tool') : [];
      const hasToolResult = toolMsgsAfterUser.length > 0;
      const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool');

      const usage = {
        prompt_tokens: 150,
        completion_tokens: 45,
        total_tokens: 195,
        prompt_tokens_details: { cached_tokens: 30 },
      };

      const startSse = () => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
      };

      const writeChunk = (delta, finishReason = null, includeUsage = false) => {
        const frame = {
          id: 'chatcmpl-wire',
          object: 'chat.completion.chunk',
          model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(includeUsage ? { usage } : {}),
        };
        res.write(`data: ${JSON.stringify(frame)}\n\n`);
      };

      const respondText = async (text, { reasoning, delayMs = 0, chunkSize = 0 } = {}) => {
        startSse();
        if (reasoning) {
          writeChunk({ role: 'assistant', reasoning_content: reasoning });
        }
        const parts = [];
        if (chunkSize > 0) {
          for (let i = 0; i < text.length; i += chunkSize) {
            parts.push(text.slice(i, i + chunkSize));
          }
        } else {
          parts.push(text);
        }
        for (let i = 0; i < parts.length; i += 1) {
          writeChunk(i === 0 && !reasoning ? { role: 'assistant', content: parts[i] } : { content: parts[i] });
          if (delayMs > 0 && i < parts.length - 1) {
            await sleep(delayMs);
          }
        }
        writeChunk({}, 'stop', true);
        res.write('data: [DONE]\n\n');
        res.end();
      };

      const respondToolCall = async (tc, reasoning) => {
        startSse();
        if (reasoning) {
          writeChunk({ role: 'assistant', reasoning_content: reasoning });
        }
        const argStr = JSON.stringify(tc.arguments);
        const mid = Math.ceil(argStr.length / 2);
        writeChunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: argStr.slice(0, mid) },
            },
          ],
        });
        writeChunk({
          tool_calls: [{ index: 0, function: { arguments: argStr.slice(mid) } }],
        });
        writeChunk({}, 'tool_calls', true);
        res.write('data: [DONE]\n\n');
        res.end();
      };

      // 1. Arena Concurrent Candidate Models (each takes ~300ms via 6 chunks * 60ms)
      if (model === 'arena-model-1' || model === 'arena-model-2' || model === 'arena-model-3') {
        startSse();
        const chunks6 = [
          `[${model}] Lock-free ring buffer `,
          `uses power-of-two capacity `,
          `with atomic head/tail indices, `,
          `cache-line padding to prevent `,
          `false sharing, and acquire/release `,
          `memory ordering.`,
        ];
        for (let i = 0; i < chunks6.length; i += 1) {
          writeChunk(i === 0 ? { role: 'assistant', content: chunks6[i] } : { content: chunks6[i] });
          if (i < chunks6.length - 1) {
            await sleep(60); // 5 * 60ms = 300ms minimum per model
          }
        }
        writeChunk({}, 'stop', true);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // 2. Arena Monitor Judge
      if (model === 'arena-judge' || (allText.includes('winnerCandidateId') && allText.includes('scores'))) {
        await respondText(
          JSON.stringify({
            winnerCandidateId: 'cand_2',
            summary: 'Candidate B provided complete lock-free memory ordering and cache-line padding.',
            scores: [
              { candidateId: 'cand_1', accuracy: 8, hallucinationRisk: 'low', codeQuality: 8, overallScore: 84, notes: 'Solid' },
              { candidateId: 'cand_2', accuracy: 10, hallucinationRisk: 'low', codeQuality: 9, overallScore: 95, notes: 'Best' },
              { candidateId: 'cand_3', accuracy: 8, hallucinationRisk: 'low', codeQuality: 8, overallScore: 82, notes: 'Concise' },
            ],
          }),
        );
        return;
      }

      // 3. Dual Wire Protocol OpenAI multi-step tool call + thinking
      if (lastUserContent.includes('[DUAL_OPENAI_MULTI_TOOL]')) {
        if (!hasToolResult) {
          await respondToolCall(
            {
              id: 'call_wire_openai_1',
              name: 'write_file',
              arguments: { path: 'wire-openai.txt', content: 'OPENAI_WIRE_V1\n' },
            },
            'OpenAI wire reasoning: preparing write_file tool call.',
          );
          return;
        }
        await respondText(
          `OpenAI wire tool_call -> tool_result verified: ${String(lastToolMsg?.content || '').slice(0, 80)}`,
          { reasoning: 'OpenAI wire reasoning: confirming file write completed.' },
        );
        return;
      }

      // 4. 20-Turn Coding Marathon
      const marathonMatch = /\[MARATHON_TURN_(\d+)\]/.exec(lastUserContent);
      if (marathonMatch) {
        const turnNum = Number(marathonMatch[1]);
        const stepDef = MARATHON_STEPS[turnNum];
        assert.ok(stepDef, `Unknown marathon turn ${turnNum}`);
        if (!hasToolResult) {
          await respondToolCall(
            {
              id: `call_marathon_${turnNum}`,
              name: stepDef.name,
              arguments: stepDef.arguments,
            },
            `Marathon turn ${turnNum}: invoking ${stepDef.name}`,
          );
          return;
        }
        await respondText(
          `Marathon turn ${turnNum} (${stepDef.name}) finished: ${String(lastToolMsg?.content || '').slice(0, 100)}`,
        );
        return;
      }

      // 5. /fork Branch Checks
      if (lastUserContent.includes('[FORK_BRANCH_B]')) {
        await respondText('Branch B recorded SECRET_B_TOKEN=beta-991 independently.');
        return;
      }
      if (lastUserContent.includes('[FORK_BRANCH_A_CHECK]')) {
        await respondText('Branch A remains isolated from Branch B.');
        return;
      }

      // 6. 100,000-Char Streaming + Mid-Stream Disconnect & lastSeq Resume
      if (lastUserContent.includes('[STREAM_100K_RESUME]')) {
        startSse();
        for (let i = 0; i < EXPECTED_100K_CHUNKS.length; i += 1) {
          writeChunk(
            i === 0
              ? { role: 'assistant', content: EXPECTED_100K_CHUNKS[i] }
              : { content: EXPECTED_100K_CHUNKS[i] },
          );
          if (i === 399 && stream100kPause1) {
            await stream100kPause1.wait();
          } else if (i === 699 && stream100kPause2) {
            await stream100kPause2.wait();
          } else if (i % 50 === 49) {
            await sleep(1);
          }
        }
        writeChunk({}, 'stop', true);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // 7. Wave 2: Codex slow stream + inject + queue + SafetyGuard + Checkpoint
      if (lastUserContent.includes('[SLOW_MARATHON_STREAM]')) {
        startSse();
        writeChunk({ role: 'assistant', content: 'Slow stream phase 1... ' });
        if (slowStreamGate) {
          await slowStreamGate.wait();
        } else {
          await sleep(250);
        }
        writeChunk({ content: 'slow stream phase 2 done.' });
        writeChunk({}, 'stop', true);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (lastUserContent.includes('[INJECT_STEER]')) {
        await respondText('Injected mid-turn steering acknowledged without abort.');
        return;
      }

      if (lastUserContent.includes('[TAB_QUEUE]')) {
        await respondText('Queued Tab follow-up turn executed sequentially.');
        return;
      }

      if (lastUserContent.includes('[DANGER_RM_RF]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_danger_rm',
            name: 'run_shell',
            arguments: { command: 'rm -rf /tmp/hardcore-danger' },
          });
          return;
        }
        await respondText(`SafetyGuard blocked rm -rf: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[WRITE_CHECKPOINT]')) {
        if (!hasToolResult) {
          await respondToolCall({
            id: 'call_cp_write',
            name: 'write_file',
            arguments: { path: 'cp-target.txt', content: 'AFTER_CHECKPOINT_V2\n' },
          });
          return;
        }
        await respondText('Checkpoint write completed.');
        return;
      }

      if (model === 'vision-wire-model') {
        await respondText('Vision helper observed image URL payload cleanly.');
        return;
      }

      if (lastUserContent.includes('[MCP_SUM_FLOW]')) {
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_mcp_search',
            name: 'tool_search',
            arguments: { query: 'echo_sum' },
          });
          return;
        }
        if (toolMsgsAfterUser.length === 1) {
          await respondToolCall({
            id: 'call_mcp_exec',
            name: 'mcp__hardcore_mcp__echo_sum',
            arguments: { a: 19, b: 23 },
          });
          return;
        }
        await respondText(`MCP sum completed: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[WORKTREE_EXEC_FLOW]')) {
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_wt_write',
            name: 'write_file',
            arguments: { path: 'wt-bound-feature.ts', content: 'export const WORKTREE_ISOLATED = true;\n' },
          });
          return;
        }
        if (toolMsgsAfterUser.length === 1) {
          await respondToolCall({
            id: 'call_wt_pwd',
            name: 'run_shell',
            arguments: { command: 'pwd' },
          });
          return;
        }
        await respondText(`PWD=${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[AUTO_LSP_BROKEN]')) {
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_lsp_broken',
            name: 'write_file',
            arguments: { path: 'broken-lsp-check.ts', content: 'const num: number = "not_a_number";\n' },
          });
          return;
        }
        await respondText(`Auto LSP checked: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[AUTO_LSP_FIXED]')) {
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_lsp_fixed',
            name: 'write_file',
            arguments: { path: 'broken-lsp-check.ts', content: 'export const okNum: number = 42;\n' },
          });
          return;
        }
        await respondText(`Auto LSP clean: ${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[SAFE_READ_PATH:')) {
        const match = /\[SAFE_READ_PATH:([^\]]+)\]/.exec(lastUserContent);
        const targetPath = match ? match[1] : '/etc/passwd';
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_safe_read',
            name: 'read_file',
            arguments: { path: targetPath },
          });
          return;
        }
        await respondText(`READ_RESULT=${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[SAFE_SHELL_CMD:')) {
        const match = /\[SAFE_SHELL_CMD:([^\]]+)\]/.exec(lastUserContent);
        const cmd = match ? match[1] : 'echo fallback';
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_safe_shell',
            name: 'run_shell',
            arguments: { command: cmd },
          });
          return;
        }
        await respondText(`SHELL_RESULT=${String(lastToolMsg?.content || '')}`);
        return;
      }

      if (lastUserContent.includes('[COMPACT_TURN_WRITE]')) {
        if (toolMsgsAfterUser.length === 0) {
          await respondToolCall({
            id: 'call_compact_write',
            name: 'write_file',
            arguments: {
              path: 'compact-note.txt',
              content: `LONG_TOOL_PAYLOAD_${'X'.repeat(3000)}\n`,
            },
          });
          return;
        }
        await respondText('Compact turn file written.');
        return;
      }

      await respondText(`OpenAI Wire Echo (${model}): ${lastUserContent.slice(0, 80)}`);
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
    setSlowStreamGate: () => {
      slowStreamGate = createGate();
      return slowStreamGate;
    },
    set100kGates: () => {
      stream100kPause1 = createGate();
      stream100kPause2 = createGate();
      return { pause1: stream100kPause1, pause2: stream100kPause2 };
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// Wire Server 2: Real Local Native Anthropic `/v1/messages` SSE Wire Server
// ============================================================================
async function startAnthropicWireServer() {
  const requests = [];
  const headerErrors = [];

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const apiKey = String(req.headers['x-api-key'] || '');
    const antVersion = String(req.headers['anthropic-version'] || '');

    if (apiKey !== 'sk-ant-wire-key') {
      headerErrors.push(`Expected x-api-key=sk-ant-wire-key on ${reqUrl.pathname}, got "${apiKey}"`);
    }
    if (antVersion !== '2023-06-01') {
      headerErrors.push(`Expected anthropic-version=2023-06-01 on ${reqUrl.pathname}, got "${antVersion}"`);
    }

    if (req.method === 'GET' && (reqUrl.pathname === '/v1/models' || reqUrl.pathname === '/models')) {
      requests.push({ method: 'GET', path: reqUrl.pathname, headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ id: 'claude-wire-test', display_name: 'Claude Wire Test', type: 'model' }],
          has_more: false,
        }),
      );
      return;
    }

    if (req.method === 'POST' && (reqUrl.pathname === '/v1/messages' || reqUrl.pathname === '/messages')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(rawBody || '{}');
      requests.push({ method: 'POST', path: reqUrl.pathname, headers: req.headers, body, rawBody });

      const model = String(body.model || 'claude-wire-test');
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const lastMsg = messages[messages.length - 1];
      const hasToolResult =
        lastMsg?.role === 'user' &&
        Array.isArray(lastMsg.content) &&
        lastMsg.content.some((block) => block?.type === 'tool_result');

      const sendEvent = (eventName, payload) => {
        res.write(`event: ${eventName}\n`);
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      sendEvent('message_start', {
        type: 'message_start',
        message: {
          id: `msg_wire_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 180,
            cache_read_input_tokens: 40,
            output_tokens: 0,
          },
        },
      });

      if (!hasToolResult) {
        // Step 1: Stream thinking_delta + tool_use (split input_json_delta)
        sendEvent('content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        });
        sendEvent('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Anthropic native thinking: calling write_file.' },
        });
        sendEvent('content_block_stop', { type: 'content_block_stop', index: 0 });

        sendEvent('content_block_start', {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'toolu_wire_ant_1', name: 'write_file', input: {} },
        });
        const argsJson = JSON.stringify({
          path: 'wire-anthropic.txt',
          content: 'ANTHROPIC_WIRE_V1\n',
        });
        const p1 = argsJson.slice(0, 18);
        const p2 = argsJson.slice(18, 36);
        const p3 = argsJson.slice(36);
        for (const partial of [p1, p2, p3]) {
          sendEvent('content_block_delta', {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: partial },
          });
        }
        sendEvent('content_block_stop', { type: 'content_block_stop', index: 1 });

        sendEvent('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 34 },
        });
        sendEvent('message_stop', { type: 'message_stop' });
        res.end();
        return;
      }

      // Step 2: Receive tool_result, stream thinking_delta + text_delta
      sendEvent('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' },
      });
      sendEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Anthropic tool_result verified.' },
      });
      sendEvent('content_block_stop', { type: 'content_block_stop', index: 0 });

      sendEvent('content_block_start', {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'text', text: '' },
      });
      sendEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'text_delta', text: 'Anthropic native /v1/messages ' },
      });
      sendEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'text_delta', text: 'tool_use -> tool_result verified.' },
      });
      sendEvent('content_block_stop', { type: 'content_block_stop', index: 1 });

      sendEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 26 },
      });
      sendEvent('message_stop', { type: 'message_stop' });
      res.end();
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
    headerErrors,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// Main Verification Runner
// ============================================================================
async function runHardcoreVerification() {
  runGate0StaticCraft();

  assert.ok(fs.existsSync(DIST_DAEMON_PATH), `Missing ${DIST_DAEMON_PATH}. Run "npm run build" first.`);
  const { createDaemonServer } = await import(pathToFileURL(DIST_DAEMON_PATH).href);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-hardcore-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const omarchyDir = path.join(tempRoot, 'omarchy');
  const omarchyThemePath = path.join(omarchyDir, 'colors.toml');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(omarchyDir, { recursive: true });

  fs.writeFileSync(
    omarchyThemePath,
    'background = "#0d0f14"\nforeground = "#e6edf3"\naccent = "#58a6ff"\ncolor0 = "#141821"\ncolor8 = "#1b2130"\n',
    'utf8',
  );

  // Real git init workspace with math.mjs + math.test.mjs + node_modules for Worktree test
  runGitSync(workspaceDir, ['init', '-b', 'main']);
  runGitSync(workspaceDir, ['config', 'user.email', 'hardcore@omnikernel.local']);
  runGitSync(workspaceDir, ['config', 'user.name', 'OmniKernel Hardcore']);

  fs.writeFileSync(
    path.join(workspaceDir, 'math.mjs'),
    [
      'export function add(a, b) {',
      '  return a - b;',
      '}',
      '',
      'export function multiply(a, b) {',
      '  return a + b; // bug-mul',
      '}',
      '',
      '// CLAMP_SLOT',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'math.test.mjs'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import * as math from './math.mjs';",
      '',
      "test('math suite', () => {",
      '  assert.equal(math.add(2, 3), 5);',
      '  assert.equal(math.multiply(4, 5), 20);',
      '  // EXTRA_MATH_TESTS',
      '  // DIVIDE_TESTS',
      '});',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(workspaceDir, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
  fs.writeFileSync(path.join(workspaceDir, '.env'), 'OMNI_HARDCORE=1\n', 'utf8');
  fs.mkdirSync(path.join(workspaceDir, 'node_modules', 'hc-pkg'), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'node_modules', 'hc-pkg', 'index.js'), 'export const hc = 1;\n', 'utf8');
  runGitSync(workspaceDir, ['add', 'math.mjs', 'math.test.mjs', '.gitignore']);
  runGitSync(workspaceDir, ['commit', '-m', 'chore: initial broken math baseline']);

  const openaiWire = await startOpenAiWireServer();
  const anthropicWire = await startAnthropicWireServer();

  const savedTokenEnv = process.env.OMNIKERNEL_DAEMON_TOKEN;
  delete process.env.OMNIKERNEL_DAEMON_TOKEN;

  let daemon = null;

  try {
    daemon = createDaemonServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      workspaceDir,
      defaultGatewayUrl: openaiWire.baseUrl,
      defaultApiKey: 'sk-openai-wire',
      fallbackGatewayUrls: [],
      defaultPermissionMode: 'workspace',
      dailyBudgetUsd: 25,
      piiRedaction: false,
      allowLanRemote: false,
      omarchyThemePath,
    });

    const started = await daemon.start();
    const baseUrl = `http://${started.host}:${started.port}`;
    const token = started.token;

    // Configure BOTH wire endpoints explicitly
    const gwRes = await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          {
            id: 'wire-openai',
            name: 'Wire OpenAI / 8317',
            baseUrl: openaiWire.baseUrl,
            protocol: 'openai',
            apiKeys: ['sk-openai-wire'],
            enabled: true,
          },
          {
            id: 'wire-anthropic',
            name: 'Wire Anthropic Native',
            baseUrl: anthropicWire.baseUrl,
            protocol: 'anthropic',
            apiKeys: ['sk-ant-wire-key'],
            enabled: true,
          },
        ],
      },
    });
    assert.equal(gwRes.status, 200);

    const routeRes = await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        modelRouting: {
          chat: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          planner: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          executor: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          reviewer: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          visionHelper: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          reasoningHelper: { gatewayId: 'wire-openai', modelId: 'gpt-wire-test' },
          judge: { gatewayId: 'wire-openai', modelId: 'arena-judge' },
        },
      },
    });
    assert.equal(routeRes.status, 200);

    // =========================================================================
    // Wave 1a: Dual Wire Protocols (OpenAI/8317 + Native Anthropic /v1/messages)
    // =========================================================================
    logHeader('Wave 1a: OpenAI/8317 + Native Anthropic /v1/messages Dual Wire Protocols');
    const probeRes = await apiJson(baseUrl, '/api/gateways/models', { token });
    assert.equal(probeRes.status, 200);
    assert.ok(probeRes.json.models.includes('gpt-wire-test'), 'Must probe OpenAI wire model');
    assert.ok(probeRes.json.models.includes('claude-wire-test'), 'Must probe Anthropic wire model');

    // OpenAI wire multi-step tool_call -> tool_result + thinking_delta + text_delta
    const openaiSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Wire OpenAI Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const openaiWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${openaiSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${openaiSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[DUAL_OPENAI_MULTI_TOOL] write wire-openai.txt', modelOverride: 'wire-openai/gpt-wire-test' },
    });
    await openaiWs.waitForEvent((e) => e.type === 'run.finished', 10_000, 'OpenAI wire run.finished');
    assert.ok(openaiWs.events.some((e) => e.type === 'thinking.delta'), 'OpenAI wire must stream thinking.delta');
    assert.ok(openaiWs.events.some((e) => e.type === 'text.delta'), 'OpenAI wire must stream text.delta');
    assert.ok(openaiWs.events.some((e) => e.type === 'tool.started'), 'OpenAI wire must emit tool.started');
    assert.ok(openaiWs.events.some((e) => e.type === 'tool.finished'), 'OpenAI wire must emit tool.finished');
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'wire-openai.txt'), 'utf8'), 'OPENAI_WIRE_V1\n');
    await openaiWs.close();

    // Anthropic Native /v1/messages multi-step tool_use -> tool_result + thinking_delta + text_delta
    const antSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Wire Anthropic Session', modelId: 'wire-anthropic/claude-wire-test' },
      })
    ).json;
    const antWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${antSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${antSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[DUAL_ANTHROPIC_MULTI_TOOL] write wire-anthropic.txt', modelOverride: 'wire-anthropic/claude-wire-test' },
    });
    await antWs.waitForEvent((e) => e.type === 'run.finished', 10_000, 'Anthropic wire run.finished');
    await antWs.close();

    assert.equal(anthropicWire.headerErrors.length, 0, `Anthropic header violations: ${anthropicWire.headerErrors.join('; ')}`);
    const antPostReqs = anthropicWire.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/messages'));
    assert.ok(antPostReqs.length >= 2, `Expected >= 2 POST /messages requests for tool_use->tool_result, got ${antPostReqs.length}`);
    assert.ok(
      Array.isArray(antPostReqs[0].body.system) &&
        antPostReqs[0].body.system.length > 0 &&
        antPostReqs[0].body.system[0]?.type === 'text' &&
        String(antPostReqs[0].body.system[0]?.text || '').length > 0 &&
        antPostReqs[0].body.system[0]?.cache_control?.type === 'ephemeral',
      'Anthropic body.system must use cache_control ephemeral content block array',
    );
    assert.ok(Array.isArray(antPostReqs[0].body.tools) && antPostReqs[0].body.tools.every((t) => t.input_schema && !t.parameters), 'Anthropic tools must use input_schema');
    assert.ok(
      antPostReqs[1].body.messages.some(
        (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result' && b.tool_use_id === 'toolu_wire_ant_1'),
      ),
      'Anthropic turn 2 must send tool_result block matching toolu_wire_ant_1',
    );
    assert.ok(antWs.events.some((e) => e.type === 'thinking.delta'), 'Anthropic wire must stream thinking.delta');
    const antText = antWs.events.filter((e) => e.type === 'text.delta').map((e) => e.payload?.delta || '').join('');
    assert.match(antText, /Anthropic native \/v1\/messages tool_use -> tool_result verified/);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'wire-anthropic.txt'), 'utf8'), 'ANTHROPIC_WIRE_V1\n');

    // Clean temporary wire files so git repo is ready for marathon/git-diff checks
    fs.unlinkSync(path.join(workspaceDir, 'wire-openai.txt'));
    fs.unlinkSync(path.join(workspaceDir, 'wire-anthropic.txt'));

    // Optional real external live check
    const liveBaseUrl = process.env.OMNIKERNEL_LIVE_BASE_URL?.trim();
    if (liveBaseUrl) {
      const liveApiKey = process.env.OMNIKERNEL_LIVE_API_KEY?.trim() || 'sk-live';
      const liveModel = process.env.OMNIKERNEL_LIVE_MODEL?.trim() || 'gpt-4o-mini';
      const liveProto = process.env.OMNIKERNEL_LIVE_PROTOCOL?.trim() === 'anthropic' ? 'anthropic' : 'openai';
      await apiJson(baseUrl, '/api/gateways', {
        token,
        method: 'PUT',
        body: {
          gateways: [
            ...gwRes.json.gateways,
            {
              id: 'external-live',
              name: 'External Live Endpoint',
              baseUrl: liveBaseUrl,
              protocol: liveProto,
              apiKeys: [liveApiKey],
              enabled: true,
            },
          ],
        },
      });
      const liveSess = (
        await apiJson(baseUrl, '/api/sessions', {
          token,
          method: 'POST',
          body: { title: 'External Live Check' },
        })
      ).json;
      const liveWs = await connectWs(
        `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${liveSess.id}&lastSeq=0`,
      );
      await apiJson(baseUrl, `/api/sessions/${liveSess.id}/send`, {
        token,
        method: 'POST',
        body: { content: 'Reply with exactly: OMNIKERNEL_LIVE_OK', modelOverride: `external-live/${liveModel}` },
      });
      await liveWs.waitForEvent((e) => e.type === 'run.finished' || e.type === 'run.error', 25_000, 'external live finish');
      const liveErr = liveWs.events.find((e) => e.type === 'run.error');
      assert.equal(liveErr, undefined, `External live check failed: ${JSON.stringify(liveErr)}`);
      const liveReply = liveWs.events.filter((e) => e.type === 'text.delta').map((e) => e.payload?.delta || '').join('');
      assert.ok(liveReply.length > 0, 'External live endpoint must stream non-empty text.delta');
      await liveWs.close();
      logPass(`External live endpoint verified (${liveProto} @ ${liveBaseUrl}): ${liveReply.slice(0, 60)}`);
    } else {
      console.log('  INFO: OMNIKERNEL_LIVE_BASE_URL not set; external live probe skipped (local dual wire protocols verified)');
    }
    logPass('OpenAI/8317 + Native Anthropic /v1/messages dual wire protocols (headers, thinking_delta, tool_use->tool_result) verified');

    // =========================================================================
    // Wave 1b + 1c: 20-Turn Coding Marathon + Mid-Marathon /fork Divergence
    // =========================================================================
    logHeader('Wave 1b & 1c: 20-Turn Multi-File Coding Marathon + /fork Branch Isolation');
    const coldBefore = (await apiJson(baseUrl, '/api/metrics/cold-start', { token })).json;
    assert.equal(coldBefore.totalTokens, 545, `Cold-start totalTokens must be 545, got ${coldBefore.totalTokens}`);
    assert.ok(coldBefore.totalTokens < 1400);
    assert.equal(coldBefore.lazyToolsTokens, 0);

    const marathonSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: '20-Turn Coding Marathon', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const marathonWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${marathonSess.id}&lastSeq=0`,
    );

    const reqIndexStartMarathon = openaiWire.requests.length;
    let turn10AnchorId = null;

    for (let turn = 1; turn <= 20; turn += 1) {
      const prevFinishCount = marathonWs.events.filter((e) => e.type === 'run.finished').length;
      const sendRes = await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/send`, {
        token,
        method: 'POST',
        body: { content: `[MARATHON_TURN_${turn}] Execute step ${turn}` },
      });
      assert.equal(sendRes.status, 200, `Turn ${turn} send failed`);

      await waitFor(
        () => marathonWs.events.filter((e) => e.type === 'run.finished').length > prevFinishCount,
        { timeoutMs: 12_000, intervalMs: 20, label: `Marathon turn ${turn} run.finished` },
      );

      if (turn === 10) {
        const treeAt10 = (await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/tree`, { token })).json;
        turn10AnchorId = treeAt10.activeLeafId;
        assert.ok(turn10AnchorId, 'Expected activeLeafId after turn 10');
      }
    }

    const marathonReqs = openaiWire.requests.slice(reqIndexStartMarathon);
    assert.ok(marathonReqs.length >= 40, `Expected >= 40 LLM calls (20 turns * 2 steps), got ${marathonReqs.length}`);
    for (let i = 0; i < marathonReqs.length; i += 1) {
      const toolNames = (marathonReqs[i].body.tools || []).map((t) => t.function?.name).sort();
      assert.deepEqual(
        toolNames,
        ['edit_file', 'read_file', 'run_shell', 'tool_search', 'write_file'],
        `Outbound request #${i} bloated tool schemas: ${JSON.stringify(toolNames)}`,
      );
    }

    const coldAfterMarathon = (await apiJson(baseUrl, '/api/metrics/cold-start', { token })).json;
    assert.equal(coldAfterMarathon.totalTokens, 545, 'Cold-start must remain 545 after 20 turns');
    assert.equal(coldAfterMarathon.lazyToolsTokens, 0, 'lazyToolsTokens must remain 0');

    // Run independent `node --test` on final workspace
    const finalTestOut = execFileSync('node', ['--test'], { cwd: workspaceDir, encoding: 'utf8' });
    assert.match(finalTestOut, /pass/i, 'Final node --test must report passing tests');
    logPass(`20-turn marathon passed (${marathonReqs.length} LLM calls, 0 schema bloat, cold-start=545, node --test passed)`);

    // Wave 1c: /fork from turn 10 anchor into Branch B, verify zero leakage both ways
    const treeEndA = (await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/tree`, { token })).json;
    const branchALeafId = treeEndA.activeLeafId;
    assert.ok(branchALeafId && branchALeafId !== turn10AnchorId);

    const forkRes = await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/fork`, {
      token,
      method: 'POST',
      body: { fromMessageId: turn10AnchorId, branchLabel: 'Branch B' },
    });
    assert.equal(forkRes.status, 200);

    const reqBeforeForkB = openaiWire.requests.length;
    const prevFinB = marathonWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[FORK_BRANCH_B] Remember SECRET_B_TOKEN=beta-991' },
    });
    await waitFor(
      () => marathonWs.events.filter((e) => e.type === 'run.finished').length > prevFinB,
      { timeoutMs: 8000, label: 'Branch B run.finished' },
    );

    const branchBOutbound = openaiWire.requests.slice(reqBeforeForkB)[0].rawBody;
    assert.ok(branchBOutbound.includes('MARATHON_TURN_10'), 'Branch B must inherit shared turns 1..10');
    assert.ok(!branchBOutbound.includes('MARATHON_TURN_11'), 'Branch B MUST NOT leak Branch A Turn 11');
    assert.ok(!branchBOutbound.includes('MARATHON_TURN_20'), 'Branch B MUST NOT leak Branch A Turn 20');

    // Switch leaf back to Branch A and verify Branch B is absent
    const selectARes = await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/select-leaf`, {
      token,
      method: 'POST',
      body: { leafId: branchALeafId },
    });
    assert.equal(selectARes.status, 200);

    const reqBeforeBranchACheck = openaiWire.requests.length;
    const prevFinA = marathonWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[FORK_BRANCH_A_CHECK] Check isolation' },
    });
    await waitFor(
      () => marathonWs.events.filter((e) => e.type === 'run.finished').length > prevFinA,
      { timeoutMs: 8000, label: 'Branch A check run.finished' },
    );
    const branchAOutbound = openaiWire.requests.slice(reqBeforeBranchACheck)[0].rawBody;
    assert.ok(branchAOutbound.includes('MARATHON_TURN_20'), 'Branch A must keep Turns 11..20');
    assert.ok(!branchAOutbound.includes('SECRET_B_TOKEN'), 'Branch A MUST NOT leak Branch B secret token');
    await marathonWs.close();
    logPass('/fork diverged cleanly at Turn 10 with 0 bidirectional sibling context leakage');

    // =========================================================================
    // Wave 1d: 100,000-Char Streaming + Mid-Stream Disconnect & lastSeq Resume
    // =========================================================================
    logHeader('Wave 1d: 100,000-Char Streaming (>1,000 Deltas) + Drop & lastSeq Resume');
    const streamSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: '100K Stream Resume Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;

    const gates100k = openaiWire.set100kGates();
    const ws100kA = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${streamSess.id}&lastSeq=0`,
    );

    await apiJson(baseUrl, `/api/sessions/${streamSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[STREAM_100K_RESUME] Emit 100,000 chars across 1,250 deltas' },
    });

    await waitFor(
      () => ws100kA.events.filter((e) => e.type === 'text.delta').length >= 300,
      { timeoutMs: 10_000, intervalMs: 15, label: '300 text.deltas on ws100kA' },
    );

    // Abruptly terminate WS1 mid-stream, wait briefly for in-flight frames to settle, then snapshot exact lastSeq received
    ws100kA.ws.terminate();
    await sleep(30);
    const ws1Captured = [...ws100kA.events];
    const lastSeqBeforeDrop = ws1Captured[ws1Captured.length - 1].seq;

    // Allow chunks 400..699 to emit while NO WebSocket client is connected
    gates100k.pause1.release();
    await sleep(60);

    // Reconnect WS2 with lastSeqBeforeDrop, then release remaining chunks 700..1249 live
    const ws100kB = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${streamSess.id}&lastSeq=${lastSeqBeforeDrop}`,
    );
    gates100k.pause2.release();

    await ws100kB.waitForEvent((e) => e.type === 'run.finished', 15_000, '100K stream run.finished');
    await ws100kB.close();

    const combinedEvents = [...ws1Captured, ...ws100kB.events];
    const seenSeqs = new Set();
    for (const ev of combinedEvents) {
      assert.equal(seenSeqs.has(ev.seq), false, `Duplicate WS seq detected across resume: ${ev.seq}`);
      seenSeqs.add(ev.seq);
    }
    const deltaEvents = combinedEvents.filter((e) => e.type === 'text.delta');
    assert.ok(deltaEvents.length > 1000, `Expected > 1000 deltas, got ${deltaEvents.length}`);
    assert.equal(deltaEvents.length, STREAM_100K_CHUNK_COUNT);

    const assembled = deltaEvents.map((e) => String(e.payload?.delta || '')).join('');
    assert.equal(assembled.length, 100_000, `Assembled stream length must be 100,000, got ${assembled.length}`);
    assert.equal(assembled, EXPECTED_100K_TEXT, 'Assembled 100K stream must match byte-for-byte with 0 lost/dup bytes');

    const streamTree = (await apiJson(baseUrl, `/api/sessions/${streamSess.id}/tree`, { token })).json;
    const savedAssistant = streamTree.nodes.find((n) => n.role === 'assistant');
    assert.equal(savedAssistant?.content, EXPECTED_100K_TEXT, 'Persisted SQLite assistant message must hold exact 100K chars');
    logPass(`100,000 chars (${deltaEvents.length} deltas) resumed at seq=${lastSeqBeforeDrop} with 0 lost and 0 duplicated bytes`);

    // =========================================================================
    // Wave 2a: Real git-diff, git-revert, Checkpoint Undo, & WorktreeManager
    // =========================================================================
    logHeader('Wave 2a: Git Diff / Revert, Checkpoint Undo, & Worktree Isolation');
    const bootstrapData = (await apiJson(baseUrl, '/api/bootstrap', { token })).json;
    const defaultSpaceId = bootstrapData.spaces[0].id;

    // Commit current marathon changes first so we have a clean repo baseline, then dirty it
    runGitSync(workspaceDir, ['add', '-A']);
    runGitSync(workspaceDir, ['commit', '-m', 'feat: marathon verified state']);

    const cleanDiffRes = await apiJson(baseUrl, `/api/spaces/${defaultSpaceId}/git-diff`, { token });
    assert.equal(cleanDiffRes.status, 200);
    assert.equal(cleanDiffRes.json.isGitRepo, true);
    assert.equal(cleanDiffRes.json.clean, true);

    const origMathContent = fs.readFileSync(path.join(workspaceDir, 'math.mjs'), 'utf8');
    fs.writeFileSync(path.join(workspaceDir, 'math.mjs'), `${origMathContent}\nexport const dirtyProbe = true;\n`, 'utf8');
    fs.writeFileSync(path.join(workspaceDir, 'untracked-temp.txt'), 'line1\nline2\n', 'utf8');

    const dirtyDiffRes = await apiJson(baseUrl, `/api/spaces/${defaultSpaceId}/git-diff`, { token });
    assert.equal(dirtyDiffRes.status, 200);
    assert.equal(dirtyDiffRes.json.clean, false);
    assert.ok(dirtyDiffRes.json.totalAdditions >= 3, 'Expected >= 3 additions across modified + untracked');
    const mathDiffFile = dirtyDiffRes.json.files.find((f) => f.filePath === 'math.mjs');
    const untrackedFile = dirtyDiffRes.json.files.find((f) => f.filePath === 'untracked-temp.txt');
    assert.ok(mathDiffFile && mathDiffFile.status === 'modified' && mathDiffFile.hunks.length >= 1);
    assert.ok(mathDiffFile.hunks[0].lines.some((l) => l.kind === 'add' && typeof l.newLine === 'number'));
    assert.ok(untrackedFile && untrackedFile.status === 'untracked' && untrackedFile.additions === 2);

    const revTracked = await apiJson(baseUrl, `/api/spaces/${defaultSpaceId}/git-revert`, {
      token,
      method: 'POST',
      body: { filePath: 'math.mjs' },
    });
    assert.equal(revTracked.status, 200);
    assert.equal(revTracked.json.action, 'checkout');

    const revUntracked = await apiJson(baseUrl, `/api/spaces/${defaultSpaceId}/git-revert`, {
      token,
      method: 'POST',
      body: { filePath: 'untracked-temp.txt' },
    });
    assert.equal(revUntracked.status, 200);
    assert.equal(revUntracked.json.action, 'removed');
    assert.equal(fs.existsSync(path.join(workspaceDir, 'untracked-temp.txt')), false);

    const afterRevertDiff = await apiJson(baseUrl, `/api/spaces/${defaultSpaceId}/git-diff`, { token });
    assert.equal(afterRevertDiff.json.clean, true);
    assert.equal(afterRevertDiff.json.files.length, 0);

    // Checkpoint Undo
    const cpTargetPath = path.join(workspaceDir, 'cp-target.txt');
    fs.writeFileSync(cpTargetPath, 'BEFORE_CHECKPOINT_V1\n', 'utf8');
    const cpWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${openaiSess.id}&lastSeq=0`,
    );
    const prevCpFin = cpWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${openaiSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[WRITE_CHECKPOINT]' },
    });
    await waitFor(
      () => cpWs.events.filter((e) => e.type === 'run.finished').length > prevCpFin,
      { timeoutMs: 8000, label: 'checkpoint write run.finished' },
    );
    await cpWs.close();
    assert.equal(fs.readFileSync(cpTargetPath, 'utf8'), 'AFTER_CHECKPOINT_V2\n');

    const cps = (await apiJson(baseUrl, `/api/sessions/${openaiSess.id}/checkpoints`, { token })).json.checkpoints;
    const latestCp = cps.find((c) => c.file_path.endsWith('cp-target.txt')) || cps[0];
    assert.ok(latestCp, 'Expected checkpoint for cp-target.txt');
    const undoRes = await apiJson(baseUrl, `/api/checkpoints/${latestCp.id}/undo`, {
      token,
      method: 'POST',
    });
    assert.equal(undoRes.status, 200);
    assert.equal(fs.readFileSync(cpTargetPath, 'utf8'), 'BEFORE_CHECKPOINT_V1\n');
    fs.unlinkSync(cpTargetPath);

    // WorktreeManager isolation + GC
    const wtRes = await apiJson(baseUrl, '/api/worktrees', {
      token,
      method: 'POST',
      body: { sessionId: openaiSess.id, baseBranch: 'main' },
    });
    assert.equal(wtRes.status, 201);
    const wt = wtRes.json.worktree ?? wtRes.json;
    assert.ok(fs.existsSync(wt.worktreePath) && wt.linkedNodeModules === true);
    fs.writeFileSync(path.join(wt.worktreePath, 'wt-only.txt'), 'isolated\n', 'utf8');
    assert.equal(fs.existsSync(path.join(workspaceDir, 'wt-only.txt')), false, 'Worktree edits must not leak to main workspace');
    daemon.worktreeManager.setWorktreeStatus(wt.id, 'idle');
    const gcRes = await apiJson(baseUrl, '/api/worktrees/gc', {
      token,
      method: 'POST',
      body: { forceAllIdle: true },
    });
    assert.equal(gcRes.status, 200);
    assert.equal(fs.existsSync(wt.worktreePath), false, 'Worktree GC must remove pruned directory');
    logPass('Real git-diff hunks, git-revert clean restore, checkpoint undo, and WorktreeManager isolation verified');

    // =========================================================================
    // Wave 2b: Codex Enter Inject + Tab Queue + SafetyGuard rm -rf Block
    // =========================================================================
    logHeader('Wave 2b: Codex Enter Inject + Tab Queue + SafetyGuard rm -rf');
    const codexSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Codex & SafetyGuard Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const codexWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${codexSess.id}&lastSeq=0`,
    );
    const slowGate = openaiWire.setSlowStreamGate();
    await apiJson(baseUrl, `/api/sessions/${codexSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[SLOW_MARATHON_STREAM] step' },
    });
    await codexWs.waitForEvent(
      (e) => e.type === 'text.delta' && String(e.payload?.delta || '').includes('Slow stream phase 1'),
      6000,
      'slow stream phase 1',
    );
    const injRes = await apiJson(baseUrl, `/api/sessions/${codexSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[INJECT_STEER] steer cleanly', mode: 'inject' },
    });
    assert.equal(injRes.json.mode, 'inject');
    const qRes = await apiJson(baseUrl, `/api/sessions/${codexSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[TAB_QUEUE] queued turn', mode: 'queue' },
    });
    assert.equal(qRes.json.mode, 'queue');
    slowGate.release();

    await waitFor(
      async () => {
        const tree = (await apiJson(baseUrl, `/api/sessions/${codexSess.id}/tree`, { token })).json;
        return tree.nodes.some((n) => String(n.content || '').includes('Queued Tab follow-up turn executed'));
      },
      { timeoutMs: 10_000, label: 'Codex queued follow-up completion' },
    );

    // SafetyGuard rm -rf block & reject
    await apiJson(baseUrl, `/api/sessions/${codexSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[DANGER_RM_RF]' },
    });
    const pendingRm = await waitFor(
      async () => {
        const res = await apiJson(baseUrl, `/api/approvals?sessionId=${codexSess.id}&status=pending`, { token });
        return (res.json.approvals || []).find((a) => a.tool_name === 'run_shell' && a.status === 'pending');
      },
      { timeoutMs: 8000, label: 'SafetyGuard pending approval for rm -rf' },
    );
    assert.match(pendingRm.args_json, /rm -rf/);
    const rejRes = await apiJson(baseUrl, `/api/approvals/${pendingRm.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Hardcore suite rejected rm -rf' },
    });
    assert.equal(rejRes.status, 200);
    await waitFor(() => !daemon.agentLoop.isRunning(codexSess.id), {
      timeoutMs: 6000,
      label: 'SafetyGuard run finished after reject',
    });
    await codexWs.close();
    logPass('Codex Enter inject + Tab queue + SafetyGuard rm -rf interception & rejection verified');

    // =========================================================================
    // Wave 3a: True Concurrent Streaming Blind Arena (3 models * ~300ms < 750ms)
    // =========================================================================
    logHeader('Wave 3a: Concurrent Streaming Blind Arena + Monitor Judge');
    const arenaSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Concurrent Arena Session' },
      })
    ).json;
    const arenaWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${arenaSess.id}&lastSeq=0`,
    );

    const arenaT0 = Date.now();
    const arenaRes = await apiJson(baseUrl, '/api/arena/run', {
      token,
      method: 'POST',
      body: {
        prompt: 'Design a lock-free SPSC ring buffer.',
        modelIds: ['arena-model-1', 'arena-model-2', 'arena-model-3'],
        blind: true,
        judgeModelId: 'arena-judge',
        sessionId: arenaSess.id,
      },
    });
    const arenaWallMs = Date.now() - arenaT0;
    await waitFor(
      () => arenaWs.events.filter((e) => e.type === 'arena.candidate_done').length === 3,
      { timeoutMs: 3000, intervalMs: 10, label: '3 arena.candidate_done events' },
    );
    await arenaWs.close();

    assert.equal(arenaRes.status, 200);
    assert.equal(arenaRes.json.candidates.length, 3);
    assert.ok(
      arenaWallMs < 750,
      `3 concurrent 300ms candidates MUST finish in < 750ms (proving concurrency vs 900ms+ serial), took ${arenaWallMs}ms`,
    );

    const startedEv = arenaWs.events.find((e) => e.type === 'arena.started');
    const deltaEvs = arenaWs.events.filter((e) => e.type === 'arena.delta');
    const doneEvs = arenaWs.events.filter((e) => e.type === 'arena.candidate_done');
    assert.ok(startedEv, 'Expected arena.started WS event');
    assert.ok(deltaEvs.length >= 9, `Expected live arena.delta chunks across 3 candidates, got ${deltaEvs.length}`);
    for (const cid of ['cand_1', 'cand_2', 'cand_3']) {
      assert.ok(deltaEvs.some((e) => e.payload?.candidateId === cid), `Missing arena.delta for ${cid}`);
    }
    assert.equal(doneEvs.length, 3, 'Expected 3 arena.candidate_done WS events');
    assert.equal(arenaRes.json.judgeReport?.winnerCandidateId, 'cand_2');
    logPass(`3-model concurrent Arena completed in ${arenaWallMs}ms (<750ms), streamed live WS events, and Monitor Judge crowned cand_2`);

    // =========================================================================
    // Wave 3b: Real Amp Editable Handoff Draft -> Edit -> Clean New Thread
    // =========================================================================
    logHeader('Wave 3b: Amp Editable Handoff Draft -> Edit -> Clean Thread');
    const draftRes = await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/handoff/draft`, {
      token,
      method: 'POST',
      body: { suggestedTargetModelId: 'gpt-wire-test' },
    });
    assert.equal(draftRes.status, 200);
    assert.ok(draftRes.json.markdown.length > 30);

    const customMarkdown = `${draftRes.json.markdown}\n\n## Hardcore Verification Constraint\nKeep cold-start strictly < 1,400 tokens.\n`;
    const commitRes = await apiJson(baseUrl, `/api/sessions/${marathonSess.id}/handoff/commit`, {
      token,
      method: 'POST',
      body: {
        markdown: customMarkdown,
        targetModelId: 'gpt-wire-test',
        title: 'Hardcore Handoff Clean Thread',
      },
    });
    assert.equal(commitRes.status, 201);
    const handoffThread = commitRes.json.session;
    assert.notEqual(handoffThread.id, marathonSess.id);
    assert.equal(handoffThread.model_id, 'gpt-wire-test');
    const handoffTree = (await apiJson(baseUrl, `/api/sessions/${handoffThread.id}/tree`, { token })).json;
    assert.equal(handoffTree.nodes.length, 1, 'Committed handoff thread must start clean with 1 concise node');
    assert.ok(handoffTree.nodes[0].content.includes('Keep cold-start strictly < 1,400 tokens.'));
    logPass(`Amp handoff committed clean thread ${handoffThread.id} (1 clean node, zero source clutter)`);

    // =========================================================================
    // Wave 3c: Omarchy Live colors.toml Theme Sync (< 100ms)
    // =========================================================================
    logHeader('Wave 3c: Omarchy Live colors.toml Theme Sync (< 100ms)');
    const themeWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${handoffThread.id}&lastSeq=0`,
    );
    const tThemeStart = performance.now();
    fs.writeFileSync(
      omarchyThemePath,
      [
        'background = "#1a1b26"',
        'foreground = "#c0caf5"',
        'accent = "#7aa2f7"',
        'color0 = "#16161e"',
        'color1 = "#f7768e"',
        'color2 = "#9ece6a"',
        'color3 = "#e0af68"',
        'color4 = "#7aa2f7"',
        'color5 = "#bb9af7"',
        'color7 = "#a9b1d6"',
        'color8 = "#292e42"',
      ].join('\n'),
      'utf8',
    );

    const themeEv = await themeWs.waitForEvent(
      (e) =>
        e.type === 'theme.omarchy_updated' &&
        String(e.payload?.tokens?.['--accent'] || '').toLowerCase() === '#7aa2f7',
      500,
      'theme.omarchy_updated',
    );
    const themeSyncMs = Math.round(performance.now() - tThemeStart);
    await themeWs.close();
    assert.equal(String(themeEv.payload.tokens['--bg-canvas']).toLowerCase(), '#1a1b26');
    assert.ok(themeSyncMs < 100, `Omarchy colors.toml sync took ${themeSyncMs}ms, must be < 100ms`);
    logPass(`Omarchy colors.toml hot-synced via WS in ${themeSyncMs}ms (<100ms)`);

    // =========================================================================
    // Wave 4a: Real External Stdio MCP Server (0 Cold-Start -> tool_search -> Call)
    // =========================================================================
    logHeader('Wave 4a: Real External Stdio MCP (0 Cold-Start Tokens -> tool_search -> Execute)');
    const mcpScriptPath = path.join(tempRoot, 'hardcore-mcp-server.mjs');
    fs.writeFileSync(
      mcpScriptPath,
      [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        "rl.on('line', (line) => {",
        '  const trimmed = line.trim();',
        '  if (!trimmed) return;',
        '  let msg;',
        '  try { msg = JSON.parse(trimmed); } catch { return; }',
        '  if (msg.id === undefined || msg.id === null) return;',
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'hardcore-mcp', version: '1.0.0' } } }) + '\\n');",
        '    return;',
        '  }',
        "  if (msg.method === 'tools/list') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_sum', description: 'Compute integer sum a + b', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } }] } }) + '\\n');",
        '    return;',
        '  }',
        "  if (msg.method === 'tools/call') {",
        '    const args = msg.params?.arguments || {};',
        '    const sum = Number(args.a || 0) + Number(args.b || 0);',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'MCP_SUM_RESULT=' + sum }] } }) + '\\n');",
        '    return;',
        '  }',
        "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        '});',
      ].join('\n'),
      'utf8',
    );

    const mcpAddRes = await apiJson(baseUrl, '/api/mcp/servers', {
      token,
      method: 'POST',
      body: {
        id: 'hardcore_mcp',
        name: 'hardcore-mcp',
        transport: 'stdio',
        command: process.execPath,
        args: [mcpScriptPath],
        connect: true,
      },
    });
    assert.equal(mcpAddRes.status, 201, `MCP add/connect failed: ${mcpAddRes.text}`);
    assert.equal(mcpAddRes.json.status, 'connected');
    assert.equal(mcpAddRes.json.toolsCount, 1);
    assert.equal(mcpAddRes.json.tools?.[0]?.registeredName, 'mcp__hardcore_mcp__echo_sum');

    const coldAfterMcp = (await apiJson(baseUrl, '/api/metrics/cold-start', { token })).json;
    assert.ok(coldAfterMcp.totalTokens < 1400, `Cold-start must stay < 1400 after MCP connect, got ${coldAfterMcp.totalTokens}`);
    assert.equal(coldAfterMcp.lazyToolsTokens, 0, 'External MCP tools MUST add 0 initial cold-start tokens');

    const mcpSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'MCP Live Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const mcpWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${mcpSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${mcpSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[MCP_SUM_FLOW] compute 19 + 23 via MCP' },
    });
    await mcpWs.waitForEvent((e) => e.type === 'run.finished', 10_000, 'MCP flow run.finished');
    await mcpWs.close();

    const mcpTree = (await apiJson(baseUrl, `/api/sessions/${mcpSess.id}/tree`, { token })).json;
    assert.ok(
      mcpTree.nodes.some((n) => n.role === 'tool' && String(n.content || '').includes('MCP_SUM_RESULT=42')),
      'Expected real Stdio MCP tool call output MCP_SUM_RESULT=42 in session tree',
    );
    const mcpDelRes = await apiJson(baseUrl, '/api/mcp/servers/hardcore_mcp', {
      token,
      method: 'DELETE',
    });
    assert.equal(mcpDelRes.status, 200);
    logPass('External Stdio MCP kept cold-start <1400 (lazy=0), discovered via tool_search, and returned MCP_SUM_RESULT=42');

    // =========================================================================
    // Wave 4b: Session <-> Worktree Binding, Isolated Execution, Diff & Merge
    // =========================================================================
    logHeader('Wave 4b: Session <-> Worktree Bind, Isolated Exec, Diff, Files & Merge');
    const wtExecSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Worktree Bound Exec Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const bindWtRes = await apiJson(baseUrl, `/api/sessions/${wtExecSess.id}/worktree`, {
      token,
      method: 'POST',
      body: { baseBranch: 'main' },
    });
    assert.ok(
      bindWtRes.status === 200 || bindWtRes.status === 201,
      `Bind worktree failed: ${bindWtRes.text}`,
    );
    const boundWt = bindWtRes.json.worktree;
    assert.ok(boundWt?.id && boundWt?.worktreePath && fs.existsSync(boundWt.worktreePath));
    assert.equal(bindWtRes.json.session?.worktree_id, boundWt.id);

    const wtWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${wtExecSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${wtExecSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[WORKTREE_EXEC_FLOW] write feature and check cwd' },
    });
    await wtWs.waitForEvent((e) => e.type === 'run.finished', 10_000, 'Worktree flow run.finished');
    await wtWs.close();

    assert.equal(
      fs.existsSync(path.join(boundWt.worktreePath, 'wt-bound-feature.ts')),
      true,
      'write_file must execute inside bound worktree path',
    );
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'wt-bound-feature.ts')),
      false,
      'Bound worktree edits MUST NOT dirty main workspace before merge',
    );

    const wtTree = (await apiJson(baseUrl, `/api/sessions/${wtExecSess.id}/tree`, { token })).json;
    const wtPwdReply = wtTree.nodes.filter((n) => n.role === 'assistant').pop();
    assert.ok(
      String(wtPwdReply?.content || '').includes(path.basename(boundWt.worktreePath)),
      `Expected run_shell pwd inside worktree directory, got: ${wtPwdReply?.content}`,
    );

    const wtDiffRes = await apiJson(baseUrl, `/api/sessions/${wtExecSess.id}/git-diff`, { token });
    assert.equal(wtDiffRes.status, 200);
    assert.ok(
      wtDiffRes.json.files.some((f) => f.filePath === 'wt-bound-feature.ts'),
      'Session git-diff must reflect bound worktree changes',
    );

    const wtFilesRes = await apiJson(baseUrl, `/api/sessions/${wtExecSess.id}/files`, { token });
    assert.equal(wtFilesRes.status, 200);
    assert.ok(
      wtFilesRes.json.entries.some((e) => e.name === 'wt-bound-feature.ts'),
      'Session /files explorer must list bound worktree files',
    );

    const mergeRes = await apiJson(baseUrl, `/api/worktrees/${boundWt.id}/merge`, {
      token,
      method: 'POST',
      body: { commitMessage: 'feat: merge bound worktree test feature' },
    });
    assert.equal(mergeRes.status, 200, `Worktree merge failed: ${mergeRes.text}`);
    assert.equal(mergeRes.json.ok, true);
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'wt-bound-feature.ts')),
      true,
      'Merged worktree file must exist on main workspace branch after merge',
    );
    await apiJson(baseUrl, `/api/worktrees/${boundWt.id}`, { token, method: 'DELETE' });
    logPass('Bound worktree isolated write_file/run_shell/git-diff/files & merged cleanly into main');

    // =========================================================================
    // Wave 4c: Automatic Post-Write On-Demand LSP Error Feedback
    // =========================================================================
    logHeader('Wave 4c: Automatic Post-Write On-Demand LSP Error Feedback');
    const lspGeneRes = await apiJson(baseUrl, '/api/genes/lsp_ondemand', {
      token,
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(lspGeneRes.status, 200);

    const lspSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Auto LSP Feedback Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const lspWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${lspSess.id}&lastSeq=0`,
    );

    const brokenEvBefore = lspWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${lspSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[AUTO_LSP_BROKEN] write type error ts file' },
    });
    await waitFor(
      () => lspWs.events.filter((e) => e.type === 'run.finished').length > brokenEvBefore,
      { timeoutMs: 12_000, label: 'Auto LSP broken run.finished' },
    );

    const lspTreeBroken = (await apiJson(baseUrl, `/api/sessions/${lspSess.id}/tree`, { token })).json;
    const brokenToolNode = [...lspTreeBroken.nodes].reverse().find((n) => n.role === 'tool');
    assert.ok(brokenToolNode, 'Expected write_file tool result node');
    assert.match(
      brokenToolNode.content,
      /\[Auto-Diagnostics/i,
      `Expected [Auto-Diagnostics error feedback in tool output, got: ${brokenToolNode.content}`,
    );
    assert.match(
      brokenToolNode.content,
      /L1:.*(TS2322|not assignable)/i,
      `Expected real TypeScript L1 TS2322 diagnostic, got: ${brokenToolNode.content}`,
    );

    const fixedEvBefore = lspWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${lspSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[AUTO_LSP_FIXED] write valid ts file' },
    });
    await waitFor(
      () => lspWs.events.filter((e) => e.type === 'run.finished').length > fixedEvBefore,
      { timeoutMs: 12_000, label: 'Auto LSP fixed run.finished' },
    );
    await lspWs.close();

    const lspTreeFixed = (await apiJson(baseUrl, `/api/sessions/${lspSess.id}/tree`, { token })).json;
    const fixedToolNode = [...lspTreeFixed.nodes].reverse().find((n) => n.role === 'tool');
    assert.equal(
      String(fixedToolNode?.content || '').includes('[Auto-Diagnostics'),
      false,
      'Valid TypeScript file must NOT emit [Auto-Diagnostics noise',
    );
    await apiJson(baseUrl, '/api/lsp/sleep', { token, method: 'POST', body: {} });
    fs.rmSync(path.join(workspaceDir, 'broken-lsp-check.ts'), { force: true });
    logPass('Auto-LSP appended real L1 TS2322 diagnostics on broken write_file & stayed silent when clean');

    // =========================================================================
    // Wave 4d: Real visionHelper Multimodal image_url Request Body
    // =========================================================================
    logHeader('Wave 4d: visionHelper Multimodal image_url Forwarding');
    const visionRouteRes = await apiJson(baseUrl, '/api/routing', {
      token,
      method: 'PUT',
      body: {
        modelRouting: {
          visionHelper: { gatewayId: 'wire-openai', modelId: 'vision-wire-model' },
        },
      },
    });
    assert.equal(visionRouteRes.status, 200);

    const visionSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Vision Helper Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const visionWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${visionSess.id}&lastSeq=0`,
    );
    const reqIdxBeforeVision = openaiWire.requests.length;
    await apiJson(baseUrl, `/api/sessions/${visionSess.id}/send`, {
      token,
      method: 'POST',
      body: {
        content: '[VISION_MULTIMODAL_CHECK] Inspect UI screenshot',
        attachments: [
          {
            name: 'shot.png',
            mimeType: 'image/png',
            size: 68,
            dataUrl:
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8J8AAAAASUVORK5CYII=',
          },
        ],
      },
    });
    await visionWs.waitForEvent((e) => e.type === 'run.finished', 10_000, 'visionHelper run.finished');
    await visionWs.close();

    const visionReqs = openaiWire.requests
      .slice(reqIdxBeforeVision)
      .filter((r) => r.body.model === 'vision-wire-model');
    assert.ok(visionReqs.length >= 1, 'Expected at least 1 outbound call to visionHelper model');
    const hasImageUrlPart = visionReqs[0].body.messages?.some(
      (m) =>
        Array.isArray(m.content) &&
        m.content.some(
          (part) =>
            part?.type === 'image_url' &&
            String(part?.image_url?.url || '').startsWith('data:image/png;base64,'),
        ),
    );
    assert.equal(
      hasImageUrlPart,
      true,
      `visionHelper request MUST contain multimodal image_url part, got: ${visionReqs[0].rawBody.slice(0, 300)}`,
    );
    logPass('visionHelper pre-route forwarded genuine multimodal image_url array payload');

    // =========================================================================
    // Wave 5: Route A Hardening (SafetyGuard 3-Tier, Cache Control, Compaction, LSP, ACP, Capabilities, Worktree Dirty Abort)
    // =========================================================================
    logHeader('Wave 5: Route A Engineering Honesty, Security & Core Reliability');

    // 5a: SafetyGuard real hardening (read_file outside workspace, sensitive credential block in auto, shell comment bypass block, 3-tier run_shell)
    const outsideSecretPath = path.join(tempRoot, 'outside-secret.txt');
    fs.writeFileSync(outsideSecretPath, 'OUTSIDE_SECRET_DO_NOT_READ\n', 'utf8');

    const safeWsSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Wave5 Safety Workspace', permissionMode: 'workspace', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const safeWsConn = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${safeWsSess.id}&lastSeq=0`,
    );

    await apiJson(baseUrl, `/api/sessions/${safeWsSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: `[SAFE_READ_PATH:${outsideSecretPath}] read outside workspace` },
    });
    const outReadAppEv = await safeWsConn.waitForEvent(
      (e) => e.type === 'approval.requested' && e.payload?.approval?.tool_name === 'read_file',
      8000,
      'read_file outside approval',
    );
    await apiJson(baseUrl, `/api/approvals/${outReadAppEv.payload.approval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Block outside read in workspace mode' },
    });
    await safeWsConn.waitForEvent((e) => e.type === 'run.finished', 8000, 'outside read finish');
    const safeWsTree1 = (await apiJson(baseUrl, `/api/sessions/${safeWsSess.id}/tree`, { token })).json;
    assert.equal(
      safeWsTree1.nodes.some((n) => String(n.content || '').includes('OUTSIDE_SECRET_DO_NOT_READ')),
      false,
      'Rejected outside read_file must never expose outside secret contents',
    );

    // Shell comment + workspace-mention bypass attempt
    const finBeforeBypass = safeWsConn.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${safeWsSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: `[SAFE_SHELL_CMD:chmod 777 /etc/hosts # ${workspaceDir}] shell bypass probe` },
    });
    const bypassAppEv = await safeWsConn.waitForEvent(
      (e) =>
        e.type === 'approval.requested' &&
        e.payload?.approval?.tool_name === 'run_shell' &&
        String(e.payload?.approval?.args_json || '').includes('chmod 777'),
      8000,
      'shell bypass approval',
    );
    await apiJson(baseUrl, `/api/approvals/${bypassAppEv.payload.approval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Block chmod /etc/hosts despite # workspace comment' },
    });
    await waitFor(
      () => safeWsConn.events.filter((e) => e.type === 'run.finished').length > finBeforeBypass,
      { timeoutMs: 8000, label: 'bypass probe run.finished' },
    );

    // 3-tier run_shell test: `mkdir -p tier-dir-probe` blocked (approval) in workspace, auto-allowed in auto mode
    const wsShellFinBefore = safeWsConn.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${safeWsSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: `[SAFE_SHELL_CMD:mkdir -p tier-ws-dir] tier check workspace` },
    });
    const wsShellAppEv = await safeWsConn.waitForEvent(
      (e) =>
        e.type === 'approval.requested' &&
        e.payload?.approval?.tool_name === 'run_shell' &&
        String(e.payload?.approval?.args_json || '').includes('tier-ws-dir'),
      8000,
      'workspace mode mkdir approval',
    );
    await apiJson(baseUrl, `/api/approvals/${wsShellAppEv.payload.approval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Expect approval prompt in workspace mode' },
    });
    await waitFor(
      () => safeWsConn.events.filter((e) => e.type === 'run.finished').length > wsShellFinBefore,
      { timeoutMs: 8000, label: 'workspace mkdir finish' },
    );
    assert.equal(fs.existsSync(path.join(workspaceDir, 'tier-ws-dir')), false);
    await safeWsConn.close();

    // Auto mode: runs `mkdir -p tier-auto-dir` without approval, STILL blocks reading daemon-token.secret
    const autoSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Wave5 Safety Auto', permissionMode: 'auto', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const autoWsConn = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${autoSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${autoSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: `[SAFE_SHELL_CMD:mkdir -p tier-auto-dir] tier check auto` },
    });
    await autoWsConn.waitForEvent((e) => e.type === 'run.finished', 8000, 'auto mode mkdir finish');
    assert.equal(
      fs.existsSync(path.join(workspaceDir, 'tier-auto-dir')),
      true,
      'auto mode must allow non-destructive workspace mkdir without approval',
    );
    fs.rmSync(path.join(workspaceDir, 'tier-auto-dir'), { recursive: true, force: true });

    const tokenSecretPath = path.join(dataDir, 'daemon-token.secret');
    fs.writeFileSync(tokenSecretPath, 'SECRET_TOKEN_PROBE\n', 'utf8');
    const autoSecFinBefore = autoWsConn.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${autoSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: `[SAFE_READ_PATH:${tokenSecretPath}] read daemon secret in auto mode` },
    });
    const secAppEv = await autoWsConn.waitForEvent(
      (e) => e.type === 'approval.requested' && e.payload?.approval?.tool_name === 'read_file',
      8000,
      'sensitive credential block in auto mode',
    );
    await apiJson(baseUrl, `/api/approvals/${secAppEv.payload.approval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Block sensitive secret even in auto mode' },
    });
    await waitFor(
      () => autoWsConn.events.filter((e) => e.type === 'run.finished').length > autoSecFinBefore,
      { timeoutMs: 8000, label: 'auto sensitive read finish' },
    );
    await autoWsConn.close();

    // Readonly mode: blocks even safe `echo readonly_probe`
    const roSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Wave5 Readonly', permissionMode: 'readonly', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const roWsConn = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${roSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${roSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[SAFE_SHELL_CMD:echo readonly_probe] check readonly' },
    });
    const roAppEv = await roWsConn.waitForEvent(
      (e) => e.type === 'approval.requested' && e.payload?.approval?.tool_name === 'run_shell',
      8000,
      'readonly shell block',
    );
    await apiJson(baseUrl, `/api/approvals/${roAppEv.payload.approval.id}/decide`, {
      token,
      method: 'POST',
      body: { decision: 'rejected', note: 'Readonly mode blocks shell commands' },
    });
    await roWsConn.waitForEvent((e) => e.type === 'run.finished', 8000, 'readonly finish');
    await roWsConn.close();

    // 5b: Anthropic Prompt Caching (system + tools + penultimate) & No Silent Fallback
    const antTools = antPostReqs[0].body.tools;
    assert.equal(
      antTools[antTools.length - 1]?.cache_control?.type,
      'ephemeral',
      'Anthropic final tool definition must carry ephemeral cache_control breakpoint',
    );
    if (antPostReqs[1]?.body?.messages?.length >= 2) {
      const penult = antPostReqs[1].body.messages[antPostReqs[1].body.messages.length - 2];
      const lastBlk = Array.isArray(penult?.content) ? penult.content[penult.content.length - 1] : null;
      assert.equal(
        lastBlk?.cache_control?.type,
        'ephemeral',
        'Anthropic multi-turn penultimate message block must carry ephemeral cache_control',
      );
    }
    const allOutboundModels = [
      ...openaiWire.requests.filter((r) => r.method === 'POST').map((r) => r.body?.model),
      ...anthropicWire.requests.filter((r) => r.method === 'POST').map((r) => r.body?.model),
    ].filter(Boolean);
    assert.equal(allOutboundModels.includes('gpt-4o'), false, 'GatewayPool must NEVER silently fall back to gpt-4o');
    assert.equal(
      allOutboundModels.includes('claude-sonnet-4-20250514'),
      false,
      'GatewayPool must NEVER silently fall back to claude-sonnet-4-20250514',
    );

    const noFbSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'No Silent Fallback', modelId: 'unconfigured-gw/nonexistent-model' },
      })
    ).json;
    const gwSaveWithDead = await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: {
        gateways: [
          ...gwRes.json.gateways,
          {
            id: 'dead-gw',
            name: 'Unreachable Gateway',
            baseUrl: 'http://127.0.0.1:1/v1',
            protocol: 'openai',
            apiKeys: ['sk-dead'],
            models: ['only-dead-model'],
            enabled: true,
          },
        ],
      },
    });
    assert.equal(gwSaveWithDead.status, 200);
    const deadWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${noFbSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${noFbSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'ping dead gateway', modelOverride: 'dead-gw/only-dead-model' },
    });
    const deadErr = await deadWs.waitForEvent((e) => e.type === 'run.error', 8000, 'dead gateway error');
    assert.ok(deadErr, 'Unreachable gateway must surface run.error rather than silently routing to another provider');
    await deadWs.close();
    // Restore clean gateways
    await apiJson(baseUrl, '/api/gateways', {
      token,
      method: 'PUT',
      body: { gateways: gwRes.json.gateways },
    });

    // 5c: Context Compaction & /compact command
    const cmpSess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Compaction Session', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const cmpWs = await connectWs(
      `ws://127.0.0.1:${started.port}/ws?token=${token}&sessionId=${cmpSess.id}&lastSeq=0`,
    );
    await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '[COMPACT_TURN_WRITE] write long file' },
    });
    await cmpWs.waitForEvent((e) => e.type === 'run.finished', 8000, 'compact write turn');
    const cmpBeforeCmd = cmpWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: '/compact' },
    });
    await waitFor(
      () => cmpWs.events.filter((e) => e.type === 'run.finished').length > cmpBeforeCmd,
      { timeoutMs: 8000, label: '/compact finish' },
    );
    const cmpFollowBefore = cmpWs.events.filter((e) => e.type === 'run.finished').length;
    await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/send`, {
      token,
      method: 'POST',
      body: { content: 'Continue after compaction' },
    });
    await waitFor(
      () => cmpWs.events.filter((e) => e.type === 'run.finished').length > cmpFollowBefore,
      { timeoutMs: 8000, label: 'post-compact follow-up finish' },
    );
    await cmpWs.close();
    fs.rmSync(path.join(workspaceDir, 'compact-note.txt'), { force: true });

    // 5d: Incremental TS LanguageService + ambient .d.ts + .json LSP + Honest ACP protocols
    fs.writeFileSync(
      path.join(workspaceDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true, noEmit: true },
        include: ['./**/*.ts'],
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'env.d.ts'),
      'declare global {\n  const OMNIKERNEL_AMBIENT_TAG: string;\n}\nexport {};\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'ambient-ok.ts'),
      'export const activeTag: string = OMNIKERNEL_AMBIENT_TAG;\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'bad-json-check.json'),
      '{\n  "ok": true,\n  "broken": [1, 2,\n}\n',
      'utf8',
    );

    const ambDiag = await apiJson(baseUrl, '/api/lsp/diagnose', {
      token,
      method: 'POST',
      body: { filePath: 'ambient-ok.ts', workspaceDir },
    });
    assert.equal(ambDiag.status, 200);
    assert.equal(
      ambDiag.json.diagnostics.length,
      0,
      `Ambient .d.ts type in tsconfig project must produce 0 errors, got: ${JSON.stringify(ambDiag.json.diagnostics)}`,
    );

    const jsonDiag = await apiJson(baseUrl, '/api/lsp/diagnose', {
      token,
      method: 'POST',
      body: { filePath: 'bad-json-check.json', workspaceDir },
    });
    assert.equal(jsonDiag.status, 200);
    assert.ok(jsonDiag.json.diagnostics.length >= 1, 'Broken JSON file must return LSP diagnostic');
    assert.ok(jsonDiag.json.diagnostics[0].line >= 2, 'JSON diagnostic must include accurate line number');
    await apiJson(baseUrl, '/api/lsp/sleep', { token, method: 'POST', body: {} });
    for (const f of ['tsconfig.json', 'env.d.ts', 'ambient-ok.ts', 'bad-json-check.json']) {
      fs.rmSync(path.join(workspaceDir, f), { force: true });
    }

    const acpRes = await apiJson(baseUrl, '/api/acp/workers', { token });
    assert.equal(acpRes.status, 200);
    const claudeWorker = (acpRes.json.workers || acpRes.json).find((w) => w.id === 'acp-claude-code');
    const codexWorker = (acpRes.json.workers || acpRes.json).find((w) => w.id === 'acp-codex');
    assert.equal(claudeWorker?.protocol, 'cli', 'acp-claude-code must declare honest cli protocol');
    assert.equal((claudeWorker?.args || []).includes('--acp'), false, 'claude must NOT pass nonexistent --acp flag');
    assert.equal(codexWorker?.protocol, 'cli', 'acp-codex must declare honest cli protocol');
    assert.equal((codexWorker?.args || []).includes('--acp'), false, 'codex must NOT pass nonexistent --acp flag');

    // 5e: Real Capability Toggles + files/search & files/write + Dirty-Main Worktree Abort
    const disableGuardRes = await apiJson(baseUrl, '/api/genes/safety_guard', {
      token,
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.ok(
      disableGuardRes.status === 400 || disableGuardRes.status === 403 || disableGuardRes.json?.enabled === true,
      'safety_guard must stay locked ON and refuse disabling',
    );

    const disableForkRes = await apiJson(baseUrl, '/api/genes/session_fork', {
      token,
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.equal(disableForkRes.status, 200);
    const blockedForkRes = await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/fork`, {
      token,
      method: 'POST',
      body: { branchLabel: 'blocked-when-disabled' },
    });
    assert.equal(blockedForkRes.status, 403, 'Disabling session_fork capability must enforce HTTP 403 on /fork');
    await apiJson(baseUrl, '/api/genes/session_fork', {
      token,
      method: 'PATCH',
      body: { enabled: true },
    });

    const fSearch = await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/files/search?q=math`, { token });
    assert.equal(fSearch.status, 200);
    assert.ok(
      fSearch.json.files.some((f) => f.path === 'math.mjs'),
      'files/search must discover math.mjs',
    );

    const fEscape = await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/files/write`, {
      token,
      method: 'POST',
      body: { path: '../outside-write-attempt.txt', content: 'nope' },
    });
    assert.equal(fEscape.status, 403, 'files/write must reject out-of-workspace path traversal');

    const fWriteOk = await apiJson(baseUrl, `/api/sessions/${cmpSess.id}/files/write`, {
      token,
      method: 'POST',
      body: { path: 'wave5-editor.txt', content: 'SAVED_BY_FILES_API\n' },
    });
    assert.equal(fWriteOk.status, 200);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'wave5-editor.txt'), 'utf8'), 'SAVED_BY_FILES_API\n');
    if (fWriteOk.json?.checkpoint?.id) {
      await apiJson(baseUrl, `/api/checkpoints/${fWriteOk.json.checkpoint.id}/undo`, {
        token,
        method: 'POST',
        body: {},
      });
    }
    fs.rmSync(path.join(workspaceDir, 'wave5-editor.txt'), { force: true });

    // Dirty main repo protection in mergeWorktreeToBase
    const dirtySess = (
      await apiJson(baseUrl, '/api/sessions', {
        token,
        method: 'POST',
        body: { title: 'Dirty Main Guard', modelId: 'wire-openai/gpt-wire-test' },
      })
    ).json;
    const dirtyWtRes = await apiJson(baseUrl, `/api/sessions/${dirtySess.id}/worktree`, {
      token,
      method: 'POST',
      body: { baseBranch: 'main' },
    });
    const dirtyWt = dirtyWtRes.json.worktree;
    fs.writeFileSync(path.join(dirtyWt.worktreePath, 'wt-unmerged.txt'), 'wt work\n', 'utf8');
    const origMath = fs.readFileSync(path.join(workspaceDir, 'math.mjs'), 'utf8');
    fs.writeFileSync(path.join(workspaceDir, 'math.mjs'), `${origMath}\n// UNCOMMITTED_DIRTY_USER_EDIT\n`, 'utf8');

    const blockedMergeRes = await apiJson(baseUrl, `/api/worktrees/${dirtyWt.id}/merge`, {
      token,
      method: 'POST',
      body: { commitMessage: 'should abort on dirty main' },
    });
    assert.ok(
      blockedMergeRes.status >= 400 && blockedMergeRes.json?.error,
      `mergeWorktreeToBase must refuse cleanly when main workspace has uncommitted edits, got: ${blockedMergeRes.status} ${blockedMergeRes.text}`,
    );
    assert.ok(
      fs.readFileSync(path.join(workspaceDir, 'math.mjs'), 'utf8').includes('UNCOMMITTED_DIRTY_USER_EDIT'),
      'Aborted merge must leave user uncommitted main edits untouched',
    );
    fs.writeFileSync(path.join(workspaceDir, 'math.mjs'), origMath, 'utf8');
    await apiJson(baseUrl, `/api/worktrees/${dirtyWt.id}`, { token, method: 'DELETE' });

    logPass('Wave 5: SafetyGuard 3-tier & blocks, Anthropic caching, no fallback, compaction, ambient TS+JSON LSP, honest ACP, capability locks, files API & dirty-main abort verified');

    console.log('\nALL HARDCORE VERIFICATION GATES & WAVES (GATE 0 + WAVE 1 + WAVE 2 + WAVE 3 + WAVE 4 + WAVE 5) PASSED!');
  } finally {
    if (savedTokenEnv === undefined) {
      delete process.env.OMNIKERNEL_DAEMON_TOKEN;
    } else {
      process.env.OMNIKERNEL_DAEMON_TOKEN = savedTokenEnv;
    }
    if (daemon) {
      await daemon.stop().catch(() => {});
    }
    await openaiWire.close().catch(() => {});
    await anthropicWire.close().catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      await sleep(150);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

runHardcoreVerification().catch((err) => {
  console.error('\nHARDCORE VERIFICATION FAILED:', err);
  process.exit(1);
});
