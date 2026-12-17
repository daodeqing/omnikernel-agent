#!/usr/bin/env node
/**
 * OmniKernel Agent — Real Chromium Full-App End-to-End Verification Suite (`verify:ui`)
 *
 * Launches the compiled Node 24 Daemon (`dist/daemon.mjs`) serving `web/dist`,
 * drives real Chrome/Chromium via `playwright-core`, and verifies:
 * - Zero Unicode emojis, zero `Phase 1/2/3`, zero competitor brands, zero raw JSON sidebar leakage
 * - Clean bilingual `中 / EN` hot-switch with full UI parity
 * - Multiline `/help` Markdown rendering (not single-line truncated)
 * - Progressive Disclosure, Sandbox runtime error `Fix with AI` banner, Workspace `Files` viewer
 * - Safety Guard `rm -rf` rejection, Diff/Snapshot undo & review, Plan inline notes & checkboxes
 * - 4-tab Settings active underline indicator parity & log isolation
 * - Zero horizontal overflow & zero unexpected console/page/HTTP errors across Desktop,
 *   Tablet (1024x768), Hyprland split-tiling (640x800), and Mobile Companion (`/mobile` 390x844)
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_DAEMON_PATH = path.join(REPO_ROOT, 'dist', 'daemon.mjs');
const WEB_DIST_INDEX = path.join(REPO_ROOT, 'web', 'dist', 'index.html');

const RENDERED_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const BANNED_PHASE_RE = /\bPhase\s*[123]\b/i;
const BANNED_BRANDS_RE =
  /\b(?:Pi|Amp|Msty|Codex|Orca|Goose|Devin|OpenCode)\b|Antigravity|ChatWise|Claude Code|SEP-1865|Monitor Judge/;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('No Chrome/Chromium binary found for real UI E2E testing.');
}

async function waitForHealth(baseUrl, childStderrRef) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for daemon /healthz. stderr: ${childStderrRef.value}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      innerWidth: window.innerWidth,
    };
  });
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `Horizontal overflow at ${label}: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`,
  );
  return metrics;
}

async function assertUiCopyClean(page, label) {
  const text = await page.evaluate(() => document.body.innerText || '');

  const emojiMatch = text.match(RENDERED_EMOJI_RE);
  if (emojiMatch) {
    const idx = emojiMatch.index ?? 0;
    const snippet = text.slice(Math.max(0, idx - 30), idx + 40).replace(/\s+/g, ' ');
    const cp = emojiMatch[0].codePointAt(0)?.toString(16).toUpperCase();
    assert.fail(
      `Rendered Unicode emoji "${emojiMatch[0]}" (U+${cp}) at ${label}: "...${snippet}..."`,
    );
  }

  const phaseMatch = text.match(BANNED_PHASE_RE);
  if (phaseMatch) {
    assert.fail(`Rendered internal schedule tag "${phaseMatch[0]}" at ${label}`);
  }

  const brandMatch = text.match(BANNED_BRANDS_RE);
  if (brandMatch) {
    assert.fail(`Rendered banned competitor/internal label "${brandMatch[0]}" at ${label}`);
  }

  const nonLogText = await page.evaluate(() => {
    const clone = document.body.cloneNode(true);
    if (clone instanceof HTMLElement) {
      clone.querySelectorAll('[data-settings-panel="diagnostics"] pre').forEach((n) => n.remove());
      return clone.innerText || '';
    }
    return document.body.innerText || '';
  });

  assert.equal(
    /\/tmp\/omnikernel-(?:ui-e2e|shots)/i.test(nonLogText),
    false,
    `Raw temporary workspace/data directory path leaked into rendered UI chrome at ${label}`,
  );
}

async function assertSidebarCleanOfRawJson(page, label) {
  const sidebarText = await page.evaluate(() => {
    const el = document.querySelector('aside');
    return el ? el.innerText || '' : '';
  });
  for (const leaked of ['{"id":', '{"artifactId":', '{"activated":', '[assistant]']) {
    assert.equal(
      sidebarText.includes(leaked),
      false,
      `Raw JSON/placeholder "${leaked}" leaked in sidebar at ${label}: ${sidebarText.slice(0, 260)}`,
    );
  }
  assert.equal(
    /方案\s*[:：]?\s*(?:实施方案|方案)|Plan\s*:\s*(?:Execution Plan|Plan)/i.test(sidebarText),
    false,
    `Duplicate plan prefix stutter found in sidebar at ${label}: ${sidebarText.slice(0, 260)}`,
  );
}

function logStep(step, total, title) {
  console.log(`\n[${step}/${total}] ${title}...`);
}

function logPass(detail) {
  console.log(`  PASS: ${detail}`);
}

async function run() {
  const majorNode = Number(process.versions.node.split('.')[0]);
  assert.ok(majorNode >= 24, `Node.js >= 24 required, got ${process.versions.node}`);
  assert.ok(fs.existsSync(DIST_DAEMON_PATH), 'dist/daemon.mjs missing — run `npm run build` first');
  assert.ok(fs.existsSync(WEB_DIST_INDEX), 'web/dist/index.html missing — run `npm run build` first');

  const chromePath = findChromeBinary();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnikernel-ui-e2e-'));
  const dataDir = path.join(tempRoot, 'data');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const sampleFile = path.join(tempRoot, 'sample-note.txt');
  const requestedShotDir = process.env.OMNIKERNEL_UI_SCREENSHOT_DIR;
  const screenshotDir = requestedShotDir
    ? path.resolve(requestedShotDir)
    : path.join(tempRoot, 'screenshots');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(screenshotDir, { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'README.md'),
    '# E2E Workspace\n\nOmniKernel Agent Chromium E2E test workspace.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'src-sample.ts'),
    'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n',
    'utf8',
  );
  execFileSync('git', ['-C', workspaceDir, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.email', 'e2e@omnikernel.local'], {
    stdio: 'ignore',
  });
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.name', 'OmniKernel E2E'], {
    stdio: 'ignore',
  });
  execFileSync('git', ['-C', workspaceDir, 'add', 'README.md', 'src-sample.ts'], {
    stdio: 'ignore',
  });
  execFileSync('git', ['-C', workspaceDir, 'commit', '-m', 'chore: initial e2e workspace'], {
    stdio: 'ignore',
  });
  fs.writeFileSync(sampleFile, 'ATTACHED_CONTEXT_TOKEN: OmniKernel E2E attachment check.\n', 'utf8');

  const port = await getFreePort();
  const token = crypto.randomBytes(32).toString('hex');
  const baseUrl = `http://127.0.0.1:${port}`;
  const daemonLogPath = path.join(dataDir, 'daemon.log');
  const logStream = fs.createWriteStream(daemonLogPath, { flags: 'a' });
  const stderrCapture = { value: '' };

  const daemonProc = spawn(process.execPath, [DIST_DAEMON_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      OMNIKERNEL_HOST: '127.0.0.1',
      OMNIKERNEL_PORT: String(port),
      OMNIKERNEL_DATA_DIR: dataDir,
      OMNIKERNEL_WORKSPACE_DIR: workspaceDir,
      OMNIKERNEL_DAEMON_TOKEN: token,
      OMNIKERNEL_DAEMON_LOG_MANAGED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  daemonProc.stdout.on('data', (chunk) => logStream.write(chunk));
  daemonProc.stderr.on('data', (chunk) => {
    stderrCapture.value += chunk.toString('utf8');
    logStream.write(chunk);
  });

  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  const totalSteps = 16;

  try {
    await waitForHealth(baseUrl, stderrCapture);

    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('SANDBOX_E2E_BOOM')) {
          consoleErrors.push(text);
        }
      }
    });
    page.on('pageerror', (err) => {
      if (!err.message.includes('SANDBOX_E2E_BOOM')) {
        pageErrors.push(err.message);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && res.url().startsWith(baseUrl)) {
        // Keep auth fragments, query parameters and request contents out of CI output.
        const route = new URL(res.url()).pathname.replace(/[0-9a-f-]{20,}/gi, ':id');
        console.warn('UI HTTP', res.request().method(), route, res.status());
      }
      if (res.url().startsWith(baseUrl) && res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    // -------------------------------------------------------------------------
    logStep(1, totalSteps, 'Cold Start 1440x900: Naturalized Onboarding, Inspector Hidden & Clean Copy');
    // -------------------------------------------------------------------------
    await page.goto(`${baseUrl}/?token=${token}`, { waitUntil: 'domcontentloaded' });
    await page.getByText('未配置模型').first().waitFor({ timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'desktop-1440-initial');
    await assertUiCopyClean(page, 'desktop-1440-initial');
    await assertSidebarCleanOfRawJson(page, 'desktop-1440-initial');

    assert.equal(
      await page.locator('.omni-workspace-grid--inspector-open').count(),
      0,
      'Right Inspector MUST be hidden on cold start at 1440x900',
    );

    // Primary onboarding focuses on local service discovery & API key; offline demo is secondary
    await page.waitForFunction(
      () => document.querySelector('[data-testid="open-settings"]')?.getAttribute('data-ws-state') === 'connected',
      { timeout: 6000 },
    );
    await page.getByText('未配置模型').first().waitFor({ timeout: 5000 });
    assert.equal(await page.getByText('连接中').count(), 0, 'TopBar must not remain stuck in Connecting state');
    await page.getByRole('button', { name: /自动探测本地服务/ }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /填写 API Key/ }).waitFor({ timeout: 5000 });
    const demoLink = page.getByRole('button', { name: '离线模拟体验' });
    await demoLink.click();
    await page.getByText('当前使用离线模拟回复').waitFor({ timeout: 8000 });

    await assertUiCopyClean(page, 'desktop-1440-ready');
    await page.screenshot({ path: path.join(screenshotDir, '01-desktop-1440-ready.png') });
    logPass('Cold start naturalized onboarding, hidden inspector, and clean Chinese UI verified');

    // -------------------------------------------------------------------------
    logStep(2, totalSteps, 'Verify Multiline /help Markdown Rendering & Clean Sidebar');
    // -------------------------------------------------------------------------
    const waitIdle = async () => {
      await page.getByRole('button', { name: /^(发送|Send)$/ }).first().waitFor({ timeout: 12_000 });
    };
    const composer = page.locator('textarea').last();
    await composer.click();
    await composer.fill('/');
    await page.getByLabel('快捷命令提示').waitFor({ timeout: 5000 });
    await composer.fill('/help');
    await composer.press('Enter');
    await page.getByText('可用快捷命令').first().waitFor({ timeout: 8000 });
    await waitIdle();

    const helpListItems = await page.locator('main li').count();
    assert.ok(helpListItems >= 4, `/help must render multiline Markdown list items, got ${helpListItems}`);
    await assertUiCopyClean(page, 'after-help');
    await assertSidebarCleanOfRawJson(page, 'after-help');
    logPass(`/help rendered cleanly as ${helpListItems} multiline Markdown list items`);

    // -------------------------------------------------------------------------
    logStep(3, totalSteps, 'Verify Attachment Upload, Playground Reply & Zero Raw JSON in Branch Tree');
    // -------------------------------------------------------------------------
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(sampleFile);
    await page.getByLabel('删除 sample-note.txt').first().waitFor({ timeout: 5000 });
    await page.locator('[data-testid="attachment-chip"][data-upload-stage="ready"]').first().waitFor({ timeout: 8000 });
    await composer.fill('请结合附件总结关键信息');
    await composer.press('Enter');
    await page.locator('[data-branch-message]').filter({ hasText: '请结合附件总结关键信息' }).first().waitFor({ timeout: 8000 });
    await page.locator('main').getByText(/sample-note\.txt/).first().waitFor({ timeout: 8000 });
    await waitIdle();
    await assertUiCopyClean(page, 'after-attachment-reply');
    await assertSidebarCleanOfRawJson(page, 'after-attachment-reply');
    logPass('Attachment upload, reply stream, and clean branch tree verified');

    // -------------------------------------------------------------------------
    logStep(4, totalSteps, 'Verify Live TopBar Language Toggle (中 / EN) with Full Bilingual Parity');
    // -------------------------------------------------------------------------
    const localeBtn = page.getByTestId('locale-toggle');
    await localeBtn.click();
    await page.getByRole('button', { name: 'Canvas' }).first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Code' }).first().waitFor({ timeout: 5000 });
    await page.getByText('Offline Demo').first().waitFor({ timeout: 5000 });
    await page.getByText('New Chat').first().waitFor({ timeout: 5000 });
    await page.getByText('Branches').first().waitFor({ timeout: 5000 });
    await page.getByText('Project Memory').first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Scope: Workspace' }).first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Privacy Mask' }).first().waitFor({ timeout: 5000 });
    await page.getByText(/\d+\s+turns/).first().waitFor({ timeout: 5000 });
    await assertNoHorizontalOverflow(page, 'desktop-1440-en');
    await assertUiCopyClean(page, 'desktop-1440-en');

    const enUiText = await page.evaluate(() => {
      const parts = [];
      const header = document.querySelector('header');
      if (header instanceof HTMLElement) parts.push(header.innerText || '');
      for (const el of document.querySelectorAll('aside button, aside label, [role="tablist"], [role="dialog"]')) {
        if (el instanceof HTMLElement && el.getAttribute('data-testid') !== 'session-preview') {
          const clone = el.cloneNode(true);
          if (clone instanceof HTMLElement) {
            clone.querySelectorAll('[data-testid="session-preview"]').forEach((n) => n.remove());
            parts.push(clone.innerText || '');
          }
        }
      }
      for (const inp of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
        parts.push(inp.getAttribute('placeholder') || '');
      }
      return parts.join('\n');
    });
    for (const staleZh of [
      '编码对话',
      '预览画布',
      '会话列表',
      '对话分支',
      '项目记忆',
      '能力中心',
      '隐私脱敏',
      '创建分支',
      '交接新开',
      '先出方案',
      '离线模拟',
      '轮对话',
    ]) {
      assert.equal(
        enUiText.includes(staleZh),
        false,
        `Mixed Chinese UI string "${staleZh}" remained after switching to EN`,
      );
    }
    await page.screenshot({ path: path.join(screenshotDir, '02-desktop-1440-en.png') });

    // Toggle back to Chinese
    await localeBtn.click();
    await page.getByRole('button', { name: '预览画布' }).first().waitFor({ timeout: 5000 });
    await page.getByText('会话列表').first().waitFor({ timeout: 5000 });
    await page.getByText('对话分支').first().waitFor({ timeout: 5000 });
    logPass('Live 中 / EN switch and round-trip parity verified');

    // -------------------------------------------------------------------------
    logStep(5, totalSteps, 'Verify Visual Sandbox, 1-Row Composer, @file Autocomplete, Console & Syntax-Highlighted Edit/Save');
    // -------------------------------------------------------------------------
    await composer.fill('帮我生成一个交互画布网站原型');
    await composer.press('Enter');
    await page.locator('.omni-workspace-grid--inspector-open').waitFor({ timeout: 12_000 });
    await page.locator('iframe[src*="/sandbox/"]').first().waitFor({ timeout: 12_000 });
    await waitIdle();

    const composerToolbarSpread = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="composer-toolbar"]');
      if (!bar) return 999;
      const controls = Array.from(bar.querySelectorAll('button, select')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const tops = controls.map((el) => Math.round(el.getBoundingClientRect().top));
      return tops.length > 0 ? Math.max(...tops) - Math.min(...tops) : 999;
    });
    assert.ok(
      composerToolbarSpread <= 12,
      `1440px Composer toolbar with Inspector open must stay on 1 row (top spread=${composerToolbarSpread}px)`,
    );

    // @file fuzzy autocomplete
    await composer.fill('@src');
    await page.getByTestId('at-file-listbox').waitFor({ timeout: 5000 });
    await composer.press('Enter');
    const citedComposerText = await composer.inputValue();
    assert.ok(
      citedComposerText.includes('@src-sample.ts '),
      `Expected @file autocomplete to insert "@src-sample.ts ", got: ${citedComposerText}`,
    );
    await composer.fill('');

    // Sandbox live console toggle
    await page.getByTestId('sandbox-console-toggle').click();
    await page.getByTestId('sandbox-console-panel').waitFor({ timeout: 4000 });
    await page.getByTestId('sandbox-console-toggle').click();

    await assertUiCopyClean(page, 'desktop-1440-sandbox');
    await assertSidebarCleanOfRawJson(page, 'desktop-1440-sandbox');
    await page.screenshot({ path: path.join(screenshotDir, '03-desktop-1440-sandbox.png') });

    // Inject a broken JS sandbox artifact via real API and assert error capture banner appears
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const bootJson = await bootRes.json();
    const primarySessionId = bootJson.sessions[0].id;
    const errArtRes = await fetch(`${baseUrl}/api/sessions/${primarySessionId}/artifacts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Runtime Error Probe',
        category: 'web',
        html: '<!doctype html><html><body><h2>Runtime Probe</h2><script>setTimeout(function(){ throw new Error("SANDBOX_E2E_BOOM"); }, 40);</script></body></html>',
      }),
    });
    assert.equal(errArtRes.status, 201);
    await page.getByTestId('sandbox-runtime-error').waitFor({ timeout: 10_000 });
    await page.getByTestId('sandbox-fix-error-btn').waitFor({ timeout: 5000 });

    // Open Files tab: browse collapsible tree, syntax highlight & inline Edit/Save
    await page.locator('[data-inspector-tab="files"]').click();
    await page.getByText('src-sample.ts').first().waitFor({ timeout: 6000 });
    await page.getByRole('button', { name: /src-sample\.ts/ }).first().click();
    await page.getByText(/greet/).first().waitFor({ timeout: 6000 });
    const synKeywordCount = await page.locator('.omni-syn-keyword').count();
    assert.ok(synKeywordCount > 0, `Expected syntax-highlighted .omni-syn-keyword spans, got ${synKeywordCount}`);

    await page.getByTestId('file-edit-btn').click();
    const fileEditor = page.getByTestId('file-editor-textarea');
    const origSampleText = await fileEditor.inputValue();
    await fileEditor.fill(`${origSampleText}\n// Route A UI E2E edit check\n`);
    await page.getByTestId('file-save-btn').click();
    await page.getByTestId('file-saved-badge').waitFor({ timeout: 5000 });
    await page.getByTestId('file-edit-btn').click();
    await page.getByTestId('file-editor-textarea').fill(origSampleText);
    await page.getByTestId('file-save-btn').click();
    await page.getByTestId('file-saved-badge').waitFor({ timeout: 5000 });

    await assertUiCopyClean(page, 'desktop-1440-files');
    await page.screenshot({ path: path.join(screenshotDir, '04-desktop-1440-files.png') });
    logPass('1-row Composer, @file autocomplete, Console toggle, syntax-highlighted Files viewer & Edit/Save verified');

    // -------------------------------------------------------------------------
    logStep(6, totalSteps, 'Verify Safety Guard rm -rf Block, Diff/Snapshot Undo, Review, Single Plan Card & User Turn Count');
    // -------------------------------------------------------------------------
    await composer.fill('执行 rm -rf /tmp/danger_demo 危险操作演练');
    await composer.press('Enter');
    const rejectBtn = page.getByRole('button', { name: '拒绝' }).first();
    await rejectBtn.waitFor({ timeout: 10_000 });
    await rejectBtn.click();
    await waitIdle();

    await composer.fill('写文件 demo-e2e.txt 并记录 checkpoint');
    await composer.press('Enter');
    await waitIdle();

    await page.locator('[data-inspector-tab="diff"]').click();
    await page.getByRole('tab', { name: /工作区变更文件/ }).waitFor({ timeout: 5000 });
    await page.getByRole('tab', { name: /修改前快照/ }).click();
    const diffBreakAllCount = await page.locator('.max-h-80 .break-all, .max-h-72 .break-all').count();
    assert.equal(diffBreakAllCount, 0, 'Diff viewer must never apply break-all word-splitting');
    const undoBtn = page.getByRole('button', { name: /撤回此次修改/ }).first();
    await undoBtn.waitFor({ timeout: 8000 });
    await undoBtn.click();
    await sleep(300);

    await page.getByRole('button', { name: '发起代码审查' }).first().click();
    await page.getByText(/代码审查/).first().waitFor({ timeout: 10_000 });

    await page.locator('[data-inspector-tab="plan"]').click();
    const planGoalInput = page.getByPlaceholder('输入目标').first();
    await planGoalInput.fill('实现端到端质量保障流水线');
    await page.getByRole('button', { name: '生成方案' }).first().click();
    const annotateBtn = page.getByRole('button', { name: '批注' }).first();
    await annotateBtn.waitFor({ timeout: 10_000 });

    // Single Plan card parity: center chat shows compact reference banner, not duplicate full twin card
    await page.getByTestId('plan-compact-reference').first().waitFor({ timeout: 5000 });
    const checkboxCount = await page.getByRole('checkbox', { name: /切换步骤完成状态/ }).count();
    assert.ok(checkboxCount >= 1 && checkboxCount <= 6, `Expected single full Plan card in Inspector (1-6 checkboxes), got ${checkboxCount}`);

    await annotateBtn.click();
    const noteInput = page.getByPlaceholder('输入批注').first();
    await noteInput.fill('补充边界回归验证');
    await noteInput.press('Enter');
    await page.getByText(/补充边界回归验证/).first().waitFor({ timeout: 5000 });
    const stepCheckbox = page.getByRole('checkbox', { name: /切换步骤完成状态/ }).first();
    await stepCheckbox.waitFor({ timeout: 5000 });
    assert.equal(await stepCheckbox.getAttribute('aria-checked'), 'false');
    await stepCheckbox.click();
    await page.waitForFunction(
      () => document.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true',
      undefined,
      { timeout: 5000 },
    );
    await page.getByText(/执行中\s*\(1\//).first().waitFor({ timeout: 5000 });
    assert.equal(
      await page.getByText('待确认', { exact: true }).count(),
      0,
      'Plan status pill must transition from 待确认 to 执行中 (1/N) once a step is completed',
    );

    // User-only turn count parity
    const sessTreeRes = await fetch(`${baseUrl}/api/sessions/${primarySessionId}/tree`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessTreeJson = await sessTreeRes.json();
    const expectedUserTurns = sessTreeJson.nodes.filter((n) => n.role === 'user').length;
    await page.getByText(`${expectedUserTurns} 轮对话`).first().waitFor({ timeout: 5000 });

    await assertUiCopyClean(page, 'after-plan-and-diff');
    logPass(`Safety Guard, clean Diff (0 break-all), Single Plan (执行中 1/N) & exact user turn count (${expectedUserTurns} 轮对话) verified`);

    // -------------------------------------------------------------------------
    logStep(7, totalSteps, 'Verify Session Create, Rename, Filter, Fork & Delete (0 Raw JSON)');
    // -------------------------------------------------------------------------
    await page.locator('button:has-text("新对话"):visible').first().click();
    await sleep(350);
    const renameBtn = page.locator('button[title="重命名会话"]:visible').first();
    await renameBtn.waitFor({ timeout: 5000 });
    await renameBtn.click({ force: true });
    const renameInput = page.locator('input[aria-label="重命名会话"]:visible').first();
    await renameInput.fill('E2E 验证会话');
    await renameInput.press('Enter');
    await page.getByText('E2E 验证会话').first().waitFor({ timeout: 5000 });

    const searchInput = page.locator('input[placeholder="搜索会话"]:visible').first();
    await searchInput.fill('E2E 验证');
    await page.getByText('E2E 验证会话').first().waitFor({ timeout: 3000 });
    await searchInput.fill('');

    await page.locator('button[aria-label="删除会话 E2E 验证会话"]:visible').first().click({ force: true });
    await sleep(350);
    assert.equal(await page.getByText('E2E 验证会话').count(), 0);
    await assertSidebarCleanOfRawJson(page, 'after-session-ops');
    logPass('Session create/rename/search/delete verified with zero raw JSON');

    // -------------------------------------------------------------------------
    logStep(8, totalSteps, 'Verify Ctrl+Shift+M Canvas Mode (Purified Left Rail)');
    // -------------------------------------------------------------------------
    await page.keyboard.press('Control+Shift+M');
    await page.locator('button[title="返回编码对话"]').waitFor({ timeout: 5000 });
    await assertUiCopyClean(page, 'desktop-1440-visual-mode');
    await assertNoHorizontalOverflow(page, 'desktop-1440-visual-mode');
    await page.screenshot({ path: path.join(screenshotDir, '05-desktop-1440-visual-mode.png') });
    await page.keyboard.press('Control+Shift+M');
    await sleep(250);
    logPass('Ctrl+Shift+M Canvas mode purified and captured');

    // -------------------------------------------------------------------------
    logStep(9, totalSteps, 'Verify Tools Menu & Ctrl+K: Arena, Capabilities, Automation, Integrations (MCP), Mobile QR');
    // -------------------------------------------------------------------------
    const toolsBtn = page.getByRole('button', { name: '工具', exact: true });

    await toolsBtn.click();
    await page.getByRole('button', { name: '多模型对比' }).click();
    await page.getByRole('heading', { name: '多模型并发对比' }).waitFor({ timeout: 5000 });
    await assertUiCopyClean(page, 'arena-view');
    await page.locator('[aria-label="关闭"]:visible').first().click();

    await page.keyboard.press('Control+k');
    const paletteSearch = page.getByPlaceholder(/搜索功能/).first();
    await paletteSearch.waitFor({ timeout: 5000 });
    await paletteSearch.fill('能力中心');
    await paletteSearch.press('Enter');
    await page.getByRole('dialog', { name: '能力中心' }).waitFor({ timeout: 5000 });
    await assertUiCopyClean(page, 'capabilities-drawer');
    await page.keyboard.press('Escape');
    await sleep(200);

    await toolsBtn.click();
    await page.getByRole('button', { name: '自动化工具' }).click();
    const autoDlg = page.getByRole('dialog', { name: '自动化工具' });
    await autoDlg.waitFor({ timeout: 5000 });
    for (const lbl of ['隔离工作区', '热重载扩展', '触发规则', '工作流模板', '脚本批处理']) {
      await autoDlg.getByRole('button', { name: lbl }).waitFor({ timeout: 3000 });
    }
    await assertUiCopyClean(page, 'automation-drawer');
    await page.keyboard.press('Escape');
    await sleep(200);

    await toolsBtn.click();
    await page.getByRole('button', { name: '外部集成' }).click();
    const ecoDlg = page.getByRole('dialog', { name: '外部集成' });
    await ecoDlg.waitFor({ timeout: 5000 });
    await ecoDlg.getByRole('button', { name: /MCP 工具/ }).waitFor({ timeout: 3000 });
    await ecoDlg.getByRole('button', { name: /本地知识库/ }).click();
    await ecoDlg.getByRole('button', { name: '索引工作区文档' }).click();
    await sleep(400);
    await assertUiCopyClean(page, 'integrations-drawer');
    await page.keyboard.press('Escape');
    await sleep(200);

    await toolsBtn.click();
    await page.getByRole('button', { name: '手机端协同' }).click();
    await page.getByRole('dialog', { name: '手机扫码协同' }).waitFor({ timeout: 5000 });
    await assertUiCopyClean(page, 'mobile-qr-modal');
    await page.keyboard.press('Escape');
    await sleep(200);

    logPass('Arena, Capabilities, Automation, Integrations (MCP + Local Docs), and Mobile QR verified cleanly');

    // -------------------------------------------------------------------------
    logStep(10, totalSteps, 'Verify 4-Tab Settings Active Indicator Bar & Panel Parity');
    // -------------------------------------------------------------------------
    await page.getByTestId('open-settings').click();
    const settingsDialog = page.getByRole('dialog', { name: '设置' });
    await settingsDialog.waitFor({ timeout: 5000 });

    for (const tabId of ['providers', 'routing', 'safety', 'diagnostics']) {
      const tabBtn = settingsDialog.locator(`[data-settings-tab="${tabId}"]`);
      await tabBtn.click();
      assert.equal(await tabBtn.getAttribute('aria-selected'), 'true', `Tab ${tabId} must be aria-selected`);
      assert.equal(
        await settingsDialog.locator(`[data-settings-active-bar="${tabId}"]`).count(),
        1,
        `Active indicator bar must appear on ${tabId}`,
      );
      assert.equal(
        await settingsDialog.locator('[data-settings-active-bar]').count(),
        1,
        `Only ONE active indicator bar may be mounted when ${tabId} is selected`,
      );
      await settingsDialog.locator(`[data-settings-panel="${tabId}"]`).waitFor({ timeout: 3000 });
    }

    await settingsDialog.getByText(/\[omnikernel-daemon\] Listening on/).first().waitFor({ timeout: 5000 });
    assert.equal(
      await settingsDialog.getByRole('button', { name: '保存设置' }).count(),
      0,
      'Read-only Logs tab MUST hide the 保存设置 submit button',
    );
    await settingsDialog.getByRole('button', { name: '关闭', exact: true }).filter({ hasText: '关闭' }).waitFor({ timeout: 3000 });
    await assertUiCopyClean(page, 'settings-logs');
    await page.screenshot({ path: path.join(screenshotDir, '06-desktop-1440-settings-logs.png') });
    await page.keyboard.press('Escape');
    await sleep(200);
    logPass('All 4 Settings tabs align underline indicator 1:1 and Logs tab hides 保存设置');

    // -------------------------------------------------------------------------
    logStep(11, totalSteps, 'Verify Responsive Breakpoints (1024x768 & Hyprland 640x800)');
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 1024, height: 768 });
    await sleep(300);
    const m1024 = await assertNoHorizontalOverflow(page, 'tablet-1024x768');
    await page.screenshot({ path: path.join(screenshotDir, '07-tablet-1024.png') });

    await page.setViewportSize({ width: 640, height: 800 });
    await sleep(300);
    const m640 = await assertNoHorizontalOverflow(page, 'hyprland-640x800');
    await page.locator('button[aria-label="切换会话侧边栏"]:visible').first().click();
    await page.locator('.omni-tiling-drawer').first().waitFor({ timeout: 4000 });
    await page.screenshot({ path: path.join(screenshotDir, '08-hyprland-640-drawer.png') });
    await page.mouse.click(580, 400);
    await sleep(250);
    await page.screenshot({ path: path.join(screenshotDir, '09-hyprland-640-clean.png') });
    logPass(
      `Zero overflow at 1024x768 (${m1024.scrollWidth}/${m1024.clientWidth}) & 640x800 (${m640.scrollWidth}/${m640.clientWidth})`,
    );

    // -------------------------------------------------------------------------
    logStep(12, totalSteps, 'Verify /mobile Companion Route (Tool Steps, Clean Bubbles, No SYSTEM_NOTE, Touch Targets >= 40px)');
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/mobile?token=${token}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '对话进度' }).waitFor({ timeout: 8000 });
    await page.getByRole('tab', { name: '对话进度' }).click();
    await sleep(400);

    await page.getByTestId('mobile-locale-toggle').waitFor({ timeout: 5000 });
    const mobileToolSteps = await page.getByTestId('mobile-tool-step').count();
    assert.ok(
      mobileToolSteps >= 1,
      `/mobile must surface collapsible tool execution cards, found ${mobileToolSteps}`,
    );

    const mobileText = await page.evaluate(() => document.body.innerText || '');
    for (const uglyEnum of ['SYSTEM_NOTE', 'ASSISTANT ·', 'OMNIKERNEL-PLAYGROUND']) {
      assert.equal(
        mobileText.includes(uglyEnum),
        false,
        `Raw DB/uppercase enum "${uglyEnum}" leaked into /mobile UI`,
      );
    }
    const m390 = await assertNoHorizontalOverflow(page, 'mobile-390x844');
    await assertUiCopyClean(page, 'mobile-390x844');

    const smallButtons = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('button'))
        .map((btn) => {
          const r = btn.getBoundingClientRect();
          return {
            text: (btn.textContent || btn.getAttribute('aria-label') || btn.title || '').trim(),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        })
        .filter((b) => b.width > 0 && b.height > 0 && b.height < 40);
    });
    assert.equal(
      smallButtons.length,
      0,
      `Found undersized (<40px height) touch buttons on /mobile: ${JSON.stringify(smallButtons)}`,
    );

    await page.screenshot({ path: path.join(screenshotDir, '10-mobile-390.png') });
    logPass(
      `/mobile clean chat bubbles verified (${m390.scrollWidth}/${m390.clientWidth}, all touch buttons >= 40px)`,
    );

    // -------------------------------------------------------------------------
    logStep(13, totalSteps, 'Final Error Checks (0 console errors, 0 page errors, 0 HTTP >= 500)');
    // -------------------------------------------------------------------------
    assert.equal(pageErrors.length, 0, `Uncaught pageerrors: ${JSON.stringify(pageErrors)}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert.equal(serverErrors.length, 0, `HTTP >= 500 errors: ${JSON.stringify(serverErrors)}`);
    logPass('0 unexpected pageerrors, 0 console errors, 0 HTTP >= 500 responses');

    console.log(`\nALL CHROMIUM REAL-UI E2E GATES PASSED! Screenshots at: ${screenshotDir}`);
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    daemonProc.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        daemonProc.kill('SIGKILL');
        resolve();
      }, 2500);
      daemonProc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    logStream.end();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nUI E2E VERIFICATION FAILED:', err);
  process.exit(1);
});
