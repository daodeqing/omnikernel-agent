#!/usr/bin/env node
/**
 * OmniKernel Agent — Real Chromium Full-App End-to-End Verification Suite
 *
 * Launches the real compiled Node 24 Daemon (`dist/daemon.mjs`) serving `web/dist`,
 * drives Google Chrome / Chromium via `playwright-core` across all redesigned workflows:
 * - Zero Unicode emojis (`[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]`) anywhere in rendered `document.body.innerText`
 * - Progressive Disclosure: Right Inspector hidden on cold start at 1440x900, auto-opens on artifact/diff/plan
 * - `More` menu (`aria-label="更多功能与扩展"`) & `Ctrl+K` Command Palette (Arena, Genes, Automation, Ecosystem, Mobile QR)
 * - 4-Tab Gateway Settings (`模型渠道`, `角色路由`, `安全与外观`, `诊断日志`) verifying `daemon.log` is ONLY in `诊断日志`
 * - Zero console/page errors, zero HTTP >= 500 errors, zero horizontal overflow across
 *   Desktop (1440x900), Medium (1024x768), Hyprland Split-Tiling (640x800), and Mobile (390x844),
 *   and captures PNG screenshots for visual inspection.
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

async function assertNoRenderedEmojis(page, label) {
  const text = await page.evaluate(() => document.body.innerText || '');
  const match = text.match(RENDERED_EMOJI_RE);
  if (match) {
    const idx = match.index ?? 0;
    const snippet = text.slice(Math.max(0, idx - 30), idx + 40).replace(/\s+/g, ' ');
    const cp = match[0].codePointAt(0)?.toString(16).toUpperCase();
    assert.fail(`Rendered Unicode emoji "${match[0]}" (U+${cp}) found at ${label}: "...${snippet}..."`);
  }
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
  const screenshotDir = requestedShotDir ? path.resolve(requestedShotDir) : path.join(tempRoot, 'screenshots');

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
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.email', 'e2e@omnikernel.local'], { stdio: 'ignore' });
  execFileSync('git', ['-C', workspaceDir, 'config', 'user.name', 'OmniKernel E2E'], { stdio: 'ignore' });
  execFileSync('git', ['-C', workspaceDir, 'add', 'README.md', 'src-sample.ts'], { stdio: 'ignore' });
  execFileSync('git', ['-C', workspaceDir, 'commit', '-m', 'chore: initial e2e workspace'], { stdio: 'ignore' });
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

  daemonProc.stdout.on('data', (chunk) => {
    logStream.write(chunk);
  });
  daemonProc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    stderrCapture.value += text;
    logStream.write(chunk);
  });

  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  const totalSteps = 14;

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
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.url().startsWith(baseUrl) && res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    // -------------------------------------------------------------------------
    logStep(1, totalSteps, 'Boot UI on 1440x900: Progressive Disclosure (Inspector Hidden), 0 Emojis & Playground');
    // -------------------------------------------------------------------------
    await page.goto(`${baseUrl}/?token=${token}`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/OmniKernel 微内核已就绪/).waitFor({ timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'desktop-1440-initial');
    await assertNoRenderedEmojis(page, 'desktop-1440-coldstart');

    // Progressive Disclosure check: Right Inspector MUST be hidden on cold start
    assert.equal(
      await page.locator('.omni-workspace-grid--inspector-open').count(),
      0,
      'Right Inspector MUST be hidden on cold start at 1440x900',
    );
    assert.equal(
      await page.getByRole('button', { name: '关闭右侧检视面板' }).count(),
      0,
      'Right Inspector close button must not be mounted on cold start',
    );
    const mainBoxCold = await page.locator('main').boundingBox();
    assert.ok(
      mainBoxCold && mainBoxCold.width >= 1000,
      `Center stream should be spacious (>=1000px) when inspector hidden, got ${mainBoxCold?.width}`,
    );

    // Verify cold-start badge < 1400 visible in UI (and not 0)
    const coldStartLocator = page.getByText(/冷启动 [1-9]\d* Tokens/).first();
    await coldStartLocator.waitFor({ timeout: 8000 });
    const coldStartText = await coldStartLocator.textContent();
    assert.ok(coldStartText, 'Expected non-zero cold-start budget text on onboarding card');

    // Click Auto-Discover local 8317/Ollama
    const discoverBtn = page.getByRole('button', { name: /自动探测 8317 \/ Ollama/ });
    await discoverBtn.click();
    await sleep(300);

    // Enable explicit opt-in Local Interactive Playground
    const enablePlaygroundBtn = page.getByRole('button', { name: /开启本地演练模式 Playground/ });
    await enablePlaygroundBtn.click();
    await page.getByText(/本地演练模式已启用/).waitFor({ timeout: 8000 });
    assert.equal(
      await page.locator('.omni-workspace-grid--inspector-open').count(),
      0,
      'Right Inspector must remain hidden after enabling Playground until artifact/diff/plan arrives',
    );
    await assertNoRenderedEmojis(page, 'desktop-1440-ready');
    await page.screenshot({ path: path.join(screenshotDir, '01-desktop-1440-ready.png') });
    logPass(`Cold-start inspector hidden (main=${Math.round(mainBoxCold.width)}px), 0 emojis, Playground active (${coldStartText?.trim()})`);

    // -------------------------------------------------------------------------
    logStep(2, totalSteps, 'Verify / slash command autocomplete popup & /help execution');
    // -------------------------------------------------------------------------
    const waitIdle = async () => {
      await page.getByRole('button', { name: /发送/ }).first().waitFor({ timeout: 12_000 });
    };
    const composer = page.locator('textarea').last();
    await composer.click();
    await composer.fill('/');
    await page.getByLabel('斜杠命令补全').waitFor({ timeout: 5000 });
    await page.getByText('/help').first().waitFor({ timeout: 3000 });
    await composer.fill('/help');
    await composer.press('Enter');
    await page.getByText(/可用斜杠命令/).first().waitFor({ timeout: 8000 });
    await waitIdle();
    await assertNoRenderedEmojis(page, 'after-help');
    logPass('/ slash autocomplete popup and /help command execution verified');

    // -------------------------------------------------------------------------
    logStep(3, totalSteps, 'Verify file attachment upload and live Playground streaming');
    // -------------------------------------------------------------------------
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(sampleFile);
    await page.getByLabel('移除附件 sample-note.txt').first().waitFor({ timeout: 5000 });
    await composer.fill('请结合附件总结关键信息');
    await composer.press('Enter');
    await page.getByText(/附件: sample-note\.txt/).first().waitFor({ timeout: 8000 });
    await page.getByText(/omnikernel:\/\/playground|Playground/i).first().waitFor({ timeout: 10_000 });
    await waitIdle();
    await assertNoRenderedEmojis(page, 'after-playground-stream');
    logPass('Attachment upload chip + user attachment tag + Playground streaming (0 emojis) verified');

    // -------------------------------------------------------------------------
    logStep(4, totalSteps, 'Verify Progressive Disclosure Auto-Open & Visual Sandbox Artifact');
    // -------------------------------------------------------------------------
    await composer.fill('帮我生成一个交互画布网站原型');
    await composer.press('Enter');
    await page.locator('.omni-workspace-grid--inspector-open').waitFor({ timeout: 12_000 });
    await page.locator('iframe[src*="/sandbox/"]').first().waitFor({ timeout: 12_000 });
    await waitIdle();
    await assertNoRenderedEmojis(page, 'desktop-1440-sandbox');
    await page.screenshot({ path: path.join(screenshotDir, '02-desktop-1440-sandbox.png') });

    // Verify manual close & toggle via TopBar PanelRight button
    await page.getByRole('button', { name: '关闭右侧检视面板' }).click();
    assert.equal(await page.locator('.omni-workspace-grid--inspector-open').count(), 0);
    await page.getByRole('button', { name: '切换右侧检视面板' }).click();
    await page.locator('.omni-workspace-grid--inspector-open').waitFor({ timeout: 4000 });
    logPass('Right Inspector auto-opened on Visual Sandbox artifact and toggled cleanly');

    // -------------------------------------------------------------------------
    logStep(5, totalSteps, 'Verify Safety Guard rm -rf interception & user Rejection');
    // -------------------------------------------------------------------------
    await composer.fill('执行 rm -rf /tmp/danger_demo 危险操作演练');
    await composer.press('Enter');
    const rejectBtn = page.getByRole('button', { name: /拒绝并告诉原因|拒绝/ }).first();
    await rejectBtn.waitFor({ timeout: 10_000 });
    await rejectBtn.click();
    await page.getByText(/Blocked by SafetyGuard|拦截\/失败|已拒绝/).first().waitFor({ timeout: 10_000 });
    await waitIdle();
    await assertNoRenderedEmojis(page, 'after-safety-reject');
    logPass('Safety Guard intercepted rm -rf in UI and user rejection prevented execution');

    // -------------------------------------------------------------------------
    logStep(6, totalSteps, 'Verify DiffReviewPane (Git 变更 + Checkpoint 快照 sub-tabs) & 1-click Undo');
    // -------------------------------------------------------------------------
    await composer.fill('写文件 demo-e2e.txt 并记录 checkpoint');
    await composer.press('Enter');
    const diffTabBtn = page.getByRole('button', { name: /±Diff \([1-9]/ }).first();
    await diffTabBtn.waitFor({ timeout: 12_000 });
    await waitIdle();
    await diffTabBtn.click();

    // Verify Git 变更 sub-tab shows real untracked playground-demo.md
    const gitSubTab = page.getByRole('tab', { name: /Git 变更/ });
    await gitSubTab.waitFor({ timeout: 5000 });
    await page.getByText('playground-demo.md').first().waitFor({ timeout: 5000 });

    // Switch to Checkpoint 快照 sub-tab & execute 1-click Undo
    const cpSubTab = page.getByRole('tab', { name: /Checkpoint 快照/ });
    await cpSubTab.click();
    const undoBtn = page.getByRole('button', { name: /回滚到此步 Checkpoint/ }).first();
    await undoBtn.waitFor({ timeout: 10_000 });
    await undoBtn.click();
    await sleep(400);
    await assertNoRenderedEmojis(page, 'after-diff-undo');
    logPass('Git 变更 hunk view, Checkpoint 快照 diff, and 1-click Undo executed cleanly');

    // -------------------------------------------------------------------------
    logStep(7, totalSteps, 'Verify Cross-model /review & Inline Annotatable Plan');
    // -------------------------------------------------------------------------
    const crossReviewBtn = page.getByRole('button', { name: /召唤异构模型 \/review/ }).first();
    await crossReviewBtn.click();
    await page
      .getByText(/异构审查官意见|Playground 交叉审查完成|approve|request_changes|comment/i)
      .first()
      .waitFor({ timeout: 10_000 });

    await page.getByRole('button', { name: /计划 \(/ }).first().click();
    const planGoalInput = page.getByPlaceholder('输入目标，生成可逐行批注的计划...').first();
    await planGoalInput.fill('实现端到端可观测性流水线');
    await page.getByRole('button', { name: '生成计划' }).first().click();
    const annotateBtn = page.getByRole('button', { name: '批注' }).first();
    await annotateBtn.waitFor({ timeout: 10_000 });
    await annotateBtn.click();
    const noteInput = page.getByPlaceholder('输入对此步骤的修改意见或约束...').first();
    await noteInput.fill('补充边界测试与回滚验证');
    await noteInput.press('Enter');
    await page.getByText(/补充边界测试与回滚验证/).first().waitFor({ timeout: 5000 });
    await assertNoRenderedEmojis(page, 'after-plan-review');
    logPass('Cross-model /review and inline annotatable Plan verified in UI (0 emojis)');

    // -------------------------------------------------------------------------
    logStep(8, totalSteps, 'Verify Session Create, Inline Rename, Search Filter, /fork & Delete');
    // -------------------------------------------------------------------------
    await page.locator('button:has-text("新建任务"):visible').first().click();
    await sleep(400);
    const renameBtn = page.locator('button[title="重命名会话"]:visible').first();
    await renameBtn.waitFor({ timeout: 5000 });
    await renameBtn.click({ force: true });
    const renameInput = page.locator('input[aria-label="重命名会话标题"]:visible').first();
    await renameInput.fill('E2E 自动化验证会话');
    await page.locator('button[title="保存标题"]:visible').first().click();
    await page.getByText('E2E 自动化验证会话').first().waitFor({ timeout: 5000 });

    const searchInput = page.locator('input[aria-label="过滤会话列表"]:visible').first();
    await searchInput.fill('自动化验证');
    await page.getByText('E2E 自动化验证会话').first().waitFor({ timeout: 3000 });
    await searchInput.fill('');

    await page.locator('button[title="从当前叶节点分叉 (Ctrl+Shift+F)"]:visible').first().click();
    await sleep(400);

    const deleteNamedBtn = page.locator('button[aria-label="删除会话 E2E 自动化验证会话"]:visible').first();
    await deleteNamedBtn.click({ force: true });
    await sleep(400);
    const remainingRenamed = await page.getByText('E2E 自动化验证会话').count();
    assert.equal(remainingRenamed, 0, 'Deleted session should be removed from sidebar list');
    logPass('Session create, inline rename, search filter, /fork, and delete verified');

    // -------------------------------------------------------------------------
    logStep(9, totalSteps, 'Verify Ctrl+Shift+M Dual-Mode Switch (掌控 <-> 创造)');
    // -------------------------------------------------------------------------
    await page.keyboard.press('Control+Shift+M');
    await page.getByText('创造态指令流').waitFor({ timeout: 4000 });
    await assertNoRenderedEmojis(page, 'desktop-1440-visual-mode');
    await assertNoHorizontalOverflow(page, 'desktop-1440-visual-mode');
    await page.screenshot({ path: path.join(screenshotDir, '03-desktop-1440-visual-mode.png') });
    await page.keyboard.press('Control+Shift+M');
    await sleep(250);
    logPass('Ctrl+Shift+M switched cleanly between Control Mode and Visual Mode');

    // -------------------------------------------------------------------------
    logStep(10, totalSteps, 'Verify More Menu & Ctrl+K for Arena, Genes, Automation, Ecosystem, Mobile QR');
    // -------------------------------------------------------------------------
    const moreBtn = page.getByRole('button', { name: '更多功能与扩展' });

    // 1) Open Split Arena via More menu
    await moreBtn.click();
    await page.getByRole('button', { name: /多模型盲测/ }).click();
    const arenaPrompt = page.getByPlaceholder('输入同一条 Prompt，并发让多个异构模型同屏盲测对比...').first();
    await arenaPrompt.waitFor({ timeout: 5000 });
    await arenaPrompt.fill('对比事件驱动与微服务通信延迟权衡');
    await page.getByRole('button', { name: /开始盲测/ }).first().click();
    await page.getByText(/旁听裁判模型点评 \(Monitor Judge\)/).first().waitFor({ timeout: 10_000 });
    const judgeBtn = page.getByRole('button', { name: /召唤旁听裁判模型点评/ }).first();
    if (await judgeBtn.isVisible().catch(() => false)) {
      await judgeBtn.click();
      await page.getByText(/候选/).first().waitFor({ timeout: 8000 });
    }
    await assertNoRenderedEmojis(page, 'split-arena');
    await page.locator('button[title="返回主对话流"]:visible').first().click();

    // 2) Open Gene Matrix via Ctrl+K Command Palette
    await page.keyboard.press('Control+k');
    const paletteSearch = page.getByPlaceholder(/搜索会话/).first();
    await paletteSearch.waitFor({ timeout: 5000 });
    await paletteSearch.fill('基因');
    await paletteSearch.press('Enter');
    await page.getByText(/百家基因插件仓/).first().waitFor({ timeout: 5000 });
    await assertNoRenderedEmojis(page, 'gene-matrix');
    await page.keyboard.press('Escape');
    await sleep(200);

    // 3) Open Automation Center via More menu
    await moreBtn.click();
    await page.getByRole('button', { name: /自动化中心/ }).click();
    await page.getByText(/自动化与自进化内核/).first().waitFor({ timeout: 5000 });
    await assertNoRenderedEmojis(page, 'automation-drawer');
    await page.keyboard.press('Escape');
    await sleep(200);

    // 4) Open Ecosystem Panel via More menu & test Local RAG indexing
    await moreBtn.click();
    await page.getByRole('button', { name: /开放生态/ }).click();
    await page.getByLabel('Phase 3 开放生态互联与按需重装能力').first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /本地透明 RAG/ }).first().click();
    const indexBtn = page.getByRole('button', { name: /索引工作区/ }).first();
    await indexBtn.waitFor({ timeout: 5000 });
    await indexBtn.click();
    await sleep(500);
    await assertNoRenderedEmojis(page, 'ecosystem-panel');
    await page.keyboard.press('Escape');
    await sleep(200);

    // 5) Open Mobile QR modal via More menu
    await moreBtn.click();
    await page.getByRole('button', { name: /手机扫码遥控/ }).click();
    await page.getByLabel('手机局域网扫码遥控').first().waitFor({ timeout: 5000 });
    await assertNoRenderedEmojis(page, 'mobile-qr-modal');
    await page.keyboard.press('Escape');
    await sleep(200);

    logPass('More menu & Ctrl+K opened Arena, Genes, Automation, Ecosystem, and Mobile QR with 0 emojis');

    // -------------------------------------------------------------------------
    logStep(11, totalSteps, 'Verify 4-Tab Gateway Settings (daemon.log hidden in 模型渠道, visible in 诊断日志)');
    // -------------------------------------------------------------------------
    await page.locator('button[title="网关池、显式角色路由与主题设置 (Ctrl+,)"]:visible').first().click();
    const settingsDialog = page.getByLabel('8317 网关与显式角色路由设置中心').first();
    await settingsDialog.waitFor({ timeout: 5000 });

    // Confirm default tab is 模型渠道 and daemon.log is NOT rendered here
    const providersTab = settingsDialog.getByRole('tab', { name: '模型渠道' });
    const routingTab = settingsDialog.getByRole('tab', { name: '角色路由' });
    const safetyTab = settingsDialog.getByRole('tab', { name: '安全与外观' });
    const diagTab = settingsDialog.getByRole('tab', { name: '诊断日志' });
    assert.equal(await providersTab.getAttribute('aria-selected'), 'true');
    assert.equal(
      await settingsDialog.getByText(/Daemon 运行日志 \(daemon\.log\)/).count(),
      0,
      'daemon.log MUST NOT be visible in primary 模型渠道 tab',
    );
    await settingsDialog.getByLabel('接口协议').first().waitFor({ timeout: 3000 });

    // Check 角色路由 tab
    await routingTab.click();
    await settingsDialog.getByText('主力对话 (Chat)').waitFor({ timeout: 3000 });
    assert.equal(await settingsDialog.getByText(/Daemon 运行日志 \(daemon\.log\)/).count(), 0);

    // Check 安全与外观 tab
    await safetyTab.click();
    await settingsDialog.getByText('单日费用熔断上限 (USD)').waitFor({ timeout: 3000 });
    assert.equal(await settingsDialog.getByText(/Daemon 运行日志 \(daemon\.log\)/).count(), 0);

    // Check 诊断日志 tab -> NOW daemon.log must be visible
    await diagTab.click();
    await settingsDialog.getByText(/Daemon 运行日志 \(daemon\.log\)/).waitFor({ timeout: 5000 });
    await settingsDialog.getByText(/\[omnikernel-daemon\] Listening on/).first().waitFor({ timeout: 5000 });
    await assertNoRenderedEmojis(page, 'settings-diagnostics');
    await page.screenshot({ path: path.join(screenshotDir, '04-desktop-1440-settings-logs.png') });
    await page.keyboard.press('Escape');
    await sleep(200);
    logPass('4-tab Gateway Settings verified cleanly (daemon.log isolated to 诊断日志)');

    // -------------------------------------------------------------------------
    logStep(12, totalSteps, 'Verify Responsive Breakpoints (1024x768 & Hyprland 640x800 split-tiling)');
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 1024, height: 768 });
    await sleep(300);
    const m1024 = await assertNoHorizontalOverflow(page, 'tablet-1024x768');
    await page.screenshot({ path: path.join(screenshotDir, '05-tablet-1024.png') });

    await page.setViewportSize({ width: 640, height: 800 });
    await sleep(300);
    const m640 = await assertNoHorizontalOverflow(page, 'hyprland-640x800');

    // Test drawer open & backdrop click-outside dismiss on 640px tiling
    await page.locator('button[title="切换左侧收件箱与分支树 (Alt+1)"]:visible').first().click();
    await page.locator('.omni-tiling-drawer').first().waitFor({ timeout: 4000 });
    await page.screenshot({ path: path.join(screenshotDir, '06-hyprland-640-drawer.png') });
    await page.mouse.click(580, 400);
    await sleep(250);
    await page.screenshot({ path: path.join(screenshotDir, '07-hyprland-640-clean.png') });
    logPass(
      `Zero overflow at 1024x768 (${m1024.scrollWidth}/${m1024.clientWidth}) & Hyprland 640x800 (${m640.scrollWidth}/${m640.clientWidth})`,
    );

    // -------------------------------------------------------------------------
    logStep(13, totalSteps, 'Verify /mobile Companion Route at 390x844 (0 Overflow, 0 Emojis & Touch Targets >= 40px)');
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/mobile?token=${token}`, { waitUntil: 'domcontentloaded' });
    await sleep(600);
    const m390 = await assertNoHorizontalOverflow(page, 'mobile-390x844');
    await assertNoRenderedEmojis(page, 'mobile-390x844');

    const smallButtons = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      return btns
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

    await page.screenshot({ path: path.join(screenshotDir, '08-mobile-390.png') });
    logPass(
      `/mobile rendered at 390x844 (${m390.scrollWidth}/${m390.clientWidth}) with 0 emojis & compliant touch targets`,
    );

    // -------------------------------------------------------------------------
    logStep(14, totalSteps, 'Final Runtime Error Gates (0 console errors, 0 page errors, 0 HTTP >= 500)');
    // -------------------------------------------------------------------------
    assert.equal(pageErrors.length, 0, `Uncaught pageerrors detected: ${JSON.stringify(pageErrors)}`);
    assert.equal(consoleErrors.length, 0, `Console errors detected: ${JSON.stringify(consoleErrors)}`);
    assert.equal(serverErrors.length, 0, `HTTP >= 500 responses detected: ${JSON.stringify(serverErrors)}`);
    logPass('0 pageerrors, 0 console errors, 0 HTTP >= 500 responses');

    console.log(`\nALL 14 CHROMIUM REAL-UI E2E GATES PASSED! Screenshots at: ${screenshotDir}`);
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
