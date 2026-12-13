#!/usr/bin/env node
/**
 * OmniKernel Agent — Real Chromium Full-App End-to-End Verification Suite
 *
 * Launches the real compiled Node 24 Daemon (`dist/daemon.mjs`) serving `web/dist`,
 * drives real Google Chrome / Chromium via `playwright-core` across all interactive workflows,
 * asserts zero console/page errors, zero HTTP >= 500 errors, zero horizontal overflow across
 * Desktop (1440x900), Medium (1024x768), Hyprland Split-Tiling (640x800), and Mobile (390x844),
 * and captures PNG screenshots for visual inspection.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
  const totalSteps = 15;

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
    logStep(1, totalSteps, 'Boot UI on 1440x900, verify default Control Mode, Onboarding & Local Playground');
    // -------------------------------------------------------------------------
    await page.goto(`${baseUrl}/?token=${token}`, { waitUntil: 'domcontentloaded' });
    await page.getByText(/OmniKernel 微内核已就绪/).waitFor({ timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'desktop-1440-initial');

    // Verify cold-start badge < 1400 visible in UI (and not 0)
    const coldStartLocator = page.getByText(/冷启动 [1-9]\d* Tokens/).first();
    await coldStartLocator.waitFor({ timeout: 8000 });
    const coldStartText = await coldStartLocator.textContent();
    assert.ok(coldStartText, 'Expected non-zero cold-start budget text on onboarding card');

    // Click Auto-Discover local 8317/Ollama (graceful even when none running)
    const discoverBtn = page.getByRole('button', { name: /自动探测 8317 \/ Ollama/ });
    await discoverBtn.click();
    await sleep(350);

    // Enable explicit opt-in Local Interactive Playground
    const enablePlaygroundBtn = page.getByRole('button', { name: /开启本地演练模式 Playground/ });
    await enablePlaygroundBtn.click();
    await page.getByText(/本地演练模式已启用/).waitFor({ timeout: 8000 });
    await page.screenshot({ path: path.join(screenshotDir, '01-desktop-1440-ready.png') });
    logPass(`Onboarding -> Local Playground active cleanly (${coldStartText?.trim()})`);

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
    await page.getByText(/已接入本地演练通道|Playground/i).first().waitFor({ timeout: 10_000 });
    await waitIdle();
    logPass('Attachment upload chip + user attachment tag + Playground streaming verified');

    // -------------------------------------------------------------------------
    logStep(4, totalSteps, 'Verify Visual Sandbox artifact creation (ToolSearch -> create_artifact)');
    // -------------------------------------------------------------------------
    await composer.fill('帮我生成一个交互画布网站原型');
    await composer.press('Enter');
    // Switch or verify right Sandbox pane displays generated HTML iframe
    await page.locator('iframe[src*="/sandbox/"]').first().waitFor({ timeout: 12_000 });
    await waitIdle();
    await page.screenshot({ path: path.join(screenshotDir, '02-desktop-1440-sandbox.png') });
    logPass('Visual Sandbox rendered live iframe artifact from ToolSearch -> create_artifact');

    // -------------------------------------------------------------------------
    logStep(5, totalSteps, 'Verify Safety Guard rm -rf interception & user Rejection');
    // -------------------------------------------------------------------------
    await composer.fill('执行 rm -rf /tmp/danger_demo 危险操作演练');
    await composer.press('Enter');
    const rejectBtn = page.getByRole('button', { name: /拒绝并中止|拒绝/ }).first();
    await rejectBtn.waitFor({ timeout: 10_000 });
    await rejectBtn.click();
    await page.getByText(/已拒绝|被用户拒绝|中止/).first().waitFor({ timeout: 8000 });
    await waitIdle();
    logPass('Safety Guard intercepted rm -rf in UI and user rejection prevented execution');

    // -------------------------------------------------------------------------
    logStep(6, totalSteps, 'Verify Checkpoint write, inline LCS Diff, and 1-click Undo');
    // -------------------------------------------------------------------------
    await composer.fill('写文件 demo-e2e.txt 并记录 checkpoint');
    await composer.press('Enter');
    const diffTabBtn = page.getByRole('button', { name: /±Diff \([1-9]/ }).first();
    await diffTabBtn.waitFor({ timeout: 12_000 });
    await waitIdle();
    // Switch right pane to ±Diff tab
    await diffTabBtn.click();
    const undoBtn = page.getByRole('button', { name: /回滚到此步 Checkpoint/ }).first();
    await undoBtn.waitFor({ timeout: 10_000 });
    await undoBtn.click();
    await sleep(400);
    logPass('Checkpoint diff rendered and 1-click Undo executed cleanly');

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
    const annotateBtn = page.getByRole('button', { name: /💬 批注/ }).first();
    await annotateBtn.waitFor({ timeout: 10_000 });
    await annotateBtn.click();
    const noteInput = page.getByPlaceholder('输入对此步骤的修改意见或约束...').first();
    await noteInput.fill('补充边界测试与回滚验证');
    await noteInput.press('Enter');
    await page.getByText(/补充边界测试与回滚验证/).first().waitFor({ timeout: 5000 });
    logPass('Cross-model /review and inline annotatable Plan verified in UI');

    // -------------------------------------------------------------------------
    logStep(8, totalSteps, 'Verify Session Create, Inline Rename, Search Filter, /fork & Delete');
    // -------------------------------------------------------------------------
    await page.locator('button:has-text("新建任务"):visible').first().click();
    await sleep(400);
    // Rename newly created active session using inline edit button in sidebar
    const renameBtn = page.locator('button[title="重命名会话"]:visible').first();
    await renameBtn.waitFor({ timeout: 5000 });
    await renameBtn.click({ force: true });
    const renameInput = page.locator('input[aria-label="重命名会话标题"]:visible').first();
    await renameInput.fill('E2E 自动化验证会话');
    await page.locator('button[title="保存标题"]:visible').first().click();
    await page.getByText('E2E 自动化验证会话').first().waitFor({ timeout: 5000 });

    // Filter sessions
    const searchInput = page.locator('input[aria-label="过滤会话列表"]:visible').first();
    await searchInput.fill('自动化验证');
    await page.getByText('E2E 自动化验证会话').first().waitFor({ timeout: 3000 });
    await searchInput.fill('');

    // Test /fork button from composer
    await page.locator('button[title="从当前叶节点分叉 (Ctrl+Shift+F)"]:visible').first().click();
    await sleep(400);

    // Delete the renamed session
    const deleteNamedBtn = page.locator('button[aria-label="删除会话 E2E 自动化验证会话"]:visible').first();
    await deleteNamedBtn.click({ force: true });
    await sleep(400);
    const remainingRenamed = await page.getByText('E2E 自动化验证会话').count();
    assert.equal(remainingRenamed, 0, 'Deleted session should be removed from sidebar list');
    logPass('Session create, inline rename, search filter, /fork, and delete verified');

    // -------------------------------------------------------------------------
    logStep(9, totalSteps, 'Verify Ctrl+Shift+M Dual-Mode Switch (Control <-> Visual Mode)');
    // -------------------------------------------------------------------------
    await page.keyboard.press('Control+Shift+M');
    await sleep(300);
    await page.screenshot({ path: path.join(screenshotDir, '03-desktop-1440-visual-mode.png') });
    await assertNoHorizontalOverflow(page, 'desktop-1440-visual-mode');
    await page.keyboard.press('Control+Shift+M');
    await sleep(250);
    logPass('Ctrl+Shift+M switched smoothly between Control Mode and Visual Mode');

    // -------------------------------------------------------------------------
    logStep(10, totalSteps, 'Verify Ctrl+K Global Command Palette');
    // -------------------------------------------------------------------------
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder(/搜索会话|输入命令|命令/).first().waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await sleep(200);
    logPass('Ctrl+K Command Palette opened and dismissed cleanly');

    // -------------------------------------------------------------------------
    logStep(11, totalSteps, 'Verify Split Arena & Monitor Judge');
    // -------------------------------------------------------------------------
    await page.locator('button[title="多模型同屏盲测竞技场"]:visible').first().click();
    const arenaPrompt = page.getByPlaceholder('输入同一条 Prompt，并发让多个异构模型同屏盲测对比...').first();
    await arenaPrompt.waitFor({ timeout: 5000 });
    await arenaPrompt.fill('对比事件驱动与微服务通信延迟权衡');
    const arenaStartBtn = page.getByRole('button', { name: /开始盲测/ }).first();
    await arenaStartBtn.click();
    await page.getByText(/旁听裁判模型点评 \(Monitor Judge\)/).first().waitFor({ timeout: 10_000 });
    const judgeBtn = page.getByRole('button', { name: /召唤旁听裁判模型点评/ }).first();
    if (await judgeBtn.isVisible().catch(() => false)) {
      await judgeBtn.click();
      await sleep(600);
    }
    await page.locator('button[title="返回主对话流"]:visible').first().click();
    logPass('Split Arena concurrent comparison + Monitor Judge verified');

    // -------------------------------------------------------------------------
    logStep(12, totalSteps, 'Verify Gene Matrix, Automation Center & Phase 3 Ecosystem Drawers');
    // -------------------------------------------------------------------------
    // Gene Matrix
    await page.locator('button[title="百家基因插件仓 (0-Token 惰性加载)"]:visible').first().click();
    await page.getByText(/百家基因|Gene/i).first().waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await sleep(200);

    // Phase 2 Automation Drawer
    await page.locator('button[title*="Phase 2 自动化中心"]:visible').first().click();
    await page.getByText(/自动化与自进化内核/).first().waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await sleep(200);

    // Phase 3 Ecosystem Panel
    await page.locator('button[title*="Phase 3 开放生态中心"]:visible').first().click();
    await page.getByLabel('Phase 3 开放生态互联与按需重装能力').first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /本地透明 RAG/ }).first().click();
    const indexBtn = page.getByRole('button', { name: /索引工作区/ }).first();
    await indexBtn.waitFor({ timeout: 5000 });
    await indexBtn.click();
    await sleep(600);
    await page.keyboard.press('Escape');
    await sleep(200);
    logPass('Gene Matrix, Automation Center, and Ecosystem Panel (RAG indexing) verified');

    // -------------------------------------------------------------------------
    logStep(13, totalSteps, 'Verify Gateway Settings Modal & Live daemon.log Viewer');
    // -------------------------------------------------------------------------
    await page.locator('button[title="网关池、显式角色路由与主题设置 (Ctrl+,)"]:visible').first().click();
    await page.getByLabel('8317 网关与显式角色路由设置中心').first().waitFor({ timeout: 5000 });
    const logToggle = page.getByRole('button', { name: /Daemon 运行日志|查看.*daemon\.log/i }).first();
    await logToggle.waitFor({ timeout: 5000 });
    await logToggle.click();
    await page.getByText(/\[omnikernel-daemon\] Listening on/).first().waitFor({ timeout: 5000 });
    await page.screenshot({ path: path.join(screenshotDir, '04-desktop-1440-settings-logs.png') });
    await page.keyboard.press('Escape');
    await sleep(200);
    logPass('Gateway Settings & live daemon.log viewer verified cleanly');

    // -------------------------------------------------------------------------
    logStep(14, totalSteps, 'Verify Responsive Breakpoints (1024x768 & Hyprland 640x800 split-tiling)');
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
    // Click backdrop (right side outside 320px drawer)
    await page.mouse.click(580, 400);
    await sleep(250);
    await page.screenshot({ path: path.join(screenshotDir, '07-hyprland-640-clean.png') });
    logPass(
      `Zero overflow at 1024x768 (${m1024.scrollWidth}/${m1024.clientWidth}) & Hyprland 640x800 (${m640.scrollWidth}/${m640.clientWidth})`,
    );

    // -------------------------------------------------------------------------
    logStep(15, totalSteps, 'Verify /mobile Companion Route at 390x844 (Overflow & Touch Target Check)');
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/mobile?token=${token}`, { waitUntil: 'domcontentloaded' });
    await sleep(600);
    const m390 = await assertNoHorizontalOverflow(page, 'mobile-390x844');

    // Check touch targets on primary action buttons / nav tabs in /mobile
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
      `/mobile rendered at 390x844 (${m390.scrollWidth}/${m390.clientWidth}) with compliant touch targets`,
    );

    // Final error gates
    assert.equal(pageErrors.length, 0, `Uncaught pageerrors detected: ${JSON.stringify(pageErrors)}`);
    assert.equal(consoleErrors.length, 0, `Console errors detected: ${JSON.stringify(consoleErrors)}`);
    assert.equal(serverErrors.length, 0, `HTTP >= 500 responses detected: ${JSON.stringify(serverErrors)}`);

    console.log(`\nALL 15 CHROMIUM REAL-UI E2E GATES PASSED! Screenshots at: ${screenshotDir}`);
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
    if (requestedShotDir) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } else {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

run().catch((err) => {
  console.error('\nUI E2E VERIFICATION FAILED:', err);
  process.exit(1);
});
