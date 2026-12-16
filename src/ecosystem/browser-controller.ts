import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire as createDriverRequire } from 'node:module';
import type { CoreToolExecutor } from '../harness/core-tools.js';
import type { RoleRequestService } from '../providers/role-request-service.js';
import type { PiiRedactor } from '../runtime/pii-redactor.js';
import { probeProcessIsolationCapabilities } from '../runtime/process-isolation.js';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import { detectBrowserBinary } from '../runtime/screenshot.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  BrowserActionKind,
  BrowserAdapterMode,
  BrowserDslAction,
  BrowserDslStepReport,
  BrowserDslStreamResult,
  BrowserElementRef,
  BrowserEvidenceRecord,
  BrowserFrameInfo,
  BrowserPageSnapshot,
  BrowserSessionState,
  BrowserSessionView,
  StreamEventType,
} from '../types.js';
import {
  classifyBrowserDslAction,
  parseBrowserDslLine,
  StreamingDslLineBuffer,
} from './browser-action-dsl.js';

// Minimal structural interfaces so we NEVER statically import/bundle playwright-core into dist/daemon.mjs
interface PwBrowser {
  newContext(options: Record<string, unknown>): Promise<PwContext>;
  close(): Promise<void>;
}
interface PwContext {
  route(pattern: string, handler: (route: PwRoute) => Promise<void> | void): Promise<void>;
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwApiResponse {
  status(): number;
  headers(): Record<string, string>;
}
interface PwRoute {
  request(): {
    url(): string;
    resourceType(): string;
    isNavigationRequest(): boolean;
    headers(): Record<string, string>;
    redirectedFrom(): unknown;
  };
  abort(errorCode?: string): Promise<void>;
  continue(overrides?: { headers?: Record<string, string> }): Promise<void>;
  fetch(options?: { headers?: Record<string, string>; maxRedirects?: number }): Promise<PwApiResponse>;
  fulfill(options: { response?: PwApiResponse; status?: number; body?: string }): Promise<void>;
}
interface PwFrame {
  name(): string;
  url(): string;
}
interface PwPage {
  on(event: string, listener: (...args: unknown[]) => void): void;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  url(): string;
  title(): Promise<string>;
  frames(): PwFrame[];
  mainFrame(): PwFrame;
  evaluate<T, Arg = unknown>(fn: (arg: Arg) => T, arg?: Arg): Promise<T>;
  screenshot(options: { path: string; fullPage?: boolean; caret?: 'initial' | 'hide' }): Promise<Buffer>;
  locator(selector: string): PwLocator;
  keyboard: {
    press(key: string): Promise<void>;
    type(text: string): Promise<void>;
  };
  mouse: {
    wheel(dx: number, dy: number): Promise<void>;
  };
  close(): Promise<void>;
}
interface PwLocator {
  first(): PwLocator;
  count(): Promise<number>;
  click(options?: Record<string, unknown>): Promise<void>;
  fill(value: string, options?: Record<string, unknown>): Promise<void>;
  press(key: string, options?: Record<string, unknown>): Promise<void>;
  scrollIntoViewIfNeeded(options?: Record<string, unknown>): Promise<void>;
}
interface PwModule {
  chromium: {
    launch(options: Record<string, unknown>): Promise<PwBrowser>;
  };
}

const FORBIDDEN_BROWSER_ACTIONS = new Set([
  'evaluate',
  'eval',
  'run_script',
  'addInitScript',
  'setInputFiles',
  'upload_file',
  'read_local_file',
  'download',
  'file_access',
]);

const DEFAULT_AUTHORIZED_ACTIONS: BrowserActionKind[] = [
  'navigate',
  'inspect',
  'pick',
  'click',
  'type',
  'press',
  'scroll',
  'done',
];

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function normalizeOrigin(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

function findChromiumExecutable(): string | null {
  if (process.env.OMNIKERNEL_DISABLE_BROWSER === '1') {
    return null;
  }
  // The test runner may use a different browser from the sandboxed session.
  // Prefer an explicitly selected desktop installation, then the usual paths.
  const configured = process.env.OMNIKERNEL_CHROME_PATH?.trim();
  if (configured) return fs.existsSync(configured) ? configured : null;
  const envPath = process.env.CHROME_PATH?.trim() || process.env.CHROMIUM_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }
  const detected = detectBrowserBinary();
  if (detected) return detected;

  // Check Playwright cache fallback on Linux containers
  for (const base of ['/opt/ms-playwright', path.join(process.env.HOME || '', '.cache/ms-playwright')]) {
    try {
      if (!fs.existsSync(base)) continue;
      const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const d of dirs) {
        const cand = path.join(base, d, 'chrome-linux64', 'chrome');
        if (fs.existsSync(cand)) return cand;
        const candAlt = path.join(base, d, 'chrome-linux', 'chrome');
        if (fs.existsSync(candAlt)) return candAlt;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

// Resolve from the app, never from a user's workspace or browser profile.
// Loading is lazy, but a capability check verifies the driver as well as Chrome.
const loadRuntime = createDriverRequire(import.meta.url);
function loadPlaywrightCoreDynamically(): PwModule | null {
  if (process.env.OMNIKERNEL_DISABLE_BROWSER === '1') return null;
  try {
    const packaged = path.join(import.meta.dirname, 'browser-runtime', 'index.js');
    const useBundle = fs.existsSync(packaged) || /^omnikernel-node(?:\.exe)?$/i.test(path.basename(process.execPath));
    const mod = loadRuntime(useBundle ? packaged : 'playwright-core') as PwModule;
    return typeof mod?.chromium?.launch === 'function' ? mod : null;
  } catch {
    return null;
  }
}

function findWorkspaceSourceCandidates(
  workspaceDir: string,
  hints: { sourceFile?: string; component?: string; dataTestId?: string; idAttr?: string },
): string[] {
  const candidates: string[] = [];
  const ws = path.resolve(workspaceDir);
  if (!fs.existsSync(ws)) return candidates;

  if (hints.sourceFile) {
    const clean = hints.sourceFile.replace(/^\/+/, '');
    const full = path.resolve(ws, clean);
    const rel = path.relative(ws, full);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(full)) {
      candidates.push(rel.replace(/\\/g, '/'));
    }
  }

  const needles = [hints.dataTestId, hints.idAttr, hints.component].filter(
    (s): s is string => typeof s === 'string' && s.trim().length >= 3,
  );
  if (needles.length === 0 || candidates.length > 0) {
    return candidates;
  }

  // Shallow bounded scan (<= 60 files) for verifiable exact string hits (never guesses line numbers)
  let scanned = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || scanned >= 60 || candidates.length >= 4) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (scanned >= 60 || candidates.length >= 4) break;
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'dist') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (/\.(?:html|tsx|jsx|ts|js|vue|svelte|css)$/i.test(ent.name)) {
        scanned += 1;
        try {
          const stat = fs.statSync(full);
          if (stat.size > 256 * 1024) continue;
          const text = fs.readFileSync(full, 'utf8');
          if (needles.some((n) => text.includes(n))) {
            candidates.push(path.relative(ws, full).replace(/\\/g, '/'));
          }
        } catch {
          // ignore
        }
      }
    }
  };
  walk(ws, 0);
  return candidates;
}

interface PendingSubmitAction {
  approvalId: string;
  action: BrowserDslAction;
  targetElement: BrowserElementRef;
  expectedDocVersion: number;
  expectedTabId: string;
  expectedFrameId: string;
}

interface ActiveBrowserSession {
  browserSessionId: string;
  sessionId: string;
  spaceId: string;
  actorId: string;
  workspaceDir: string;
  adapterMode: BrowserAdapterMode;
  state: BrowserSessionState;
  tabId: string;
  frameId: string;
  navVersion: number;
  handbackVersion: number;
  lastDomRev: number;
  docVersion: number;
  currentUrl: string;
  title: string;
  viewport: { width: number; height: number };
  allowedOrigins: Set<string>;
  authorizedActions: Set<BrowserActionKind>;
  credentialInputActive: boolean;
  takeoverReason?: string;
  takeoverCount: number;
  screenshotsDuringTakeover: number;
  agentInputsDuringTakeover: number;
  screenshotsDuringCredentialInput: number;
  submitAttemptCount: number;
  submitExecutedCount: number;
  pendingSubmit: PendingSubmitAction | null;
  lastPickedElement: BrowserElementRef | null;
  lastSnapshot: BrowserPageSnapshot | null;
  elementsByRef: Map<string, BrowserElementRef>;
  actionQueue: string[];
  activeDslAbort: AbortController | null;
  browser: PwBrowser;
  context: PwContext;
  page: PwPage;
  blockedRequests: Array<{ url: string; reason: string; ts: number }>;
  createdAt: number;
  updatedAt: number;
}

export interface BrowserMcpAdapterConfig {
  enabled: boolean;
  serverId: string;
  pinnedVersion: string;
  pinnedSha256?: string;
  isolated: boolean;
}

export interface BrowserActionResult {
  ok: boolean;
  code?:
    | 'OK'
    | 'ACTION_FORBIDDEN'
    | 'ACTION_NOT_AUTHORIZED'
    | 'ORIGIN_BLOCKED'
    | 'STALE_ELEMENT_REF'
    | 'AMBIGUOUS_ELEMENT_REF'
    | 'ELEMENT_NOT_FOUND'
    | 'AWAITING_SUBMIT_APPROVAL'
    | 'CREDENTIAL_TAKEOVER_REQUIRED'
    | 'HUMAN_TAKEOVER_ACTIVE'
    | 'EMERGENCY_STOPPED'
    | 'BROWSER_UNAVAILABLE'
    | 'EXECUTION_ERROR';
  approvalId?: string;
  candidates?: BrowserElementRef[];
  pickedElement?: BrowserElementRef;
  snapshot?: BrowserPageSnapshot;
  evidenceBefore?: BrowserEvidenceRecord;
  evidenceAfter?: BrowserEvidenceRecord;
  docVersionBefore?: number;
  docVersionAfter?: number;
  pageChanged?: boolean;
  error?: string;
}

export class ControlledBrowserManager {
  private readonly db: OmniDatabase;
  private readonly safetyGuard: SafetyGuard;
  private readonly piiRedactor: PiiRedactor;
  private readonly roleRequestService: RoleRequestService;
  private readonly coreExecutor: CoreToolExecutor;
  private readonly dataDir: string;
  private readonly getDaemonPort: () => number;
  private readonly getDaemonToken: () => string;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  private readonly sessions = new Map<string, ActiveBrowserSession>();
  private mcpAdapterConfig: BrowserMcpAdapterConfig | null = null;

  constructor(deps: {
    db: OmniDatabase;
    safetyGuard: SafetyGuard;
    piiRedactor: PiiRedactor;
    roleRequestService: RoleRequestService;
    coreExecutor: CoreToolExecutor;
    dataDir: string;
    getDaemonPort: () => number;
    getDaemonToken: () => string;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.safetyGuard = deps.safetyGuard;
    this.piiRedactor = deps.piiRedactor;
    this.roleRequestService = deps.roleRequestService;
    this.coreExecutor = deps.coreExecutor;
    this.dataDir = path.resolve(deps.dataDir);
    this.getDaemonPort = deps.getDaemonPort;
    this.getDaemonToken = deps.getDaemonToken;
    this.emitEvent = deps.emitEvent;
  }

  configureMcpAdapter(cfg: BrowserMcpAdapterConfig): BrowserMcpAdapterConfig {
    if (!cfg.isolated) {
      throw new Error('Playwright MCP adapter MUST enable --isolated ephemeral memory context');
    }
    if (!cfg.pinnedVersion || !cfg.pinnedVersion.trim() || cfg.pinnedVersion.trim() === 'latest') {
      throw new Error('Playwright MCP adapter MUST pin an exact version (latest is forbidden)');
    }
    this.mcpAdapterConfig = { ...cfg };
    this.db.setSetting('wave4:browser_mcp_adapter', this.mcpAdapterConfig);
    return this.mcpAdapterConfig;
  }

  getAdapterCapabilities(): {
    available: boolean;
    adapterMode: BrowserAdapterMode;
    browserBinary: string | null;
    driverAvailable: boolean;
    osNetworkIsolationEnforced: boolean;
    restrictedToLocalTestOrigins: boolean;
    mcpAdapter: BrowserMcpAdapterConfig | null;
  } {
    const browserBinary = findChromiumExecutable();
    const driverAvailable = Boolean(loadPlaywrightCoreDynamically());
    const available = Boolean(browserBinary) && driverAvailable;
    const iso = probeProcessIsolationCapabilities();
    const savedMcp =
      this.mcpAdapterConfig ??
      this.db.getSetting<BrowserMcpAdapterConfig | null>('wave4:browser_mcp_adapter', null);
    return {
      available,
      driverAvailable,
      adapterMode: available ? 'playwright_core' : savedMcp?.enabled ? 'playwright_mcp' : 'unavailable',
      browserBinary,
      osNetworkIsolationEnforced: iso.enforced,
      restrictedToLocalTestOrigins: !iso.enforced,
      mcpAdapter: savedMcp,
    };
  }

  private validateAndNormalizeAllowedOrigins(rawOrigins: string[], initialUrl?: string): Set<string> {
    const iso = probeProcessIsolationCapabilities();
    const daemonPort = this.getDaemonPort();
    const out = new Set<string>();
    const all = [...rawOrigins, ...(initialUrl ? [initialUrl] : [])];

    for (const raw of all) {
      if (!raw || !raw.trim()) continue;
      let parsed: URL;
      try {
        parsed = new URL(raw.trim());
      } catch {
        throw new Error(`Invalid origin/URL: ${raw}`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Disallowed URL scheme '${parsed.protocol}' (only http/https permitted)`);
      }
      const host = parsed.hostname.toLowerCase();
      const portNum = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
      // NEVER permit controlled browser to navigate to OmniKernel's own control daemon!
      if (daemonPort > 0 && isLoopbackHost(host) && portNum === daemonPort) {
        throw new Error(
          `Forbidden target origin: controlled browser cannot target OmniKernel daemon port ${daemonPort}`,
        );
      }
      // When OS network isolation is not enforced, restrict strictly to explicitly authorized local loopback test pages
      if (!iso.enforced && !isLoopbackHost(host)) {
        throw new Error(
          `ORIGIN_BLOCKED: OS network isolation is not enforced (${iso.mechanism}); controlled browser is restricted to authorized local loopback test origins, rejected '${parsed.origin}'`,
        );
      }
      out.add(parsed.origin.toLowerCase());
    }

    if (out.size === 0) {
      throw new Error('At least one explicitly authorized origin or local test URL is required');
    }
    return out;
  }

  private toView(sess: ActiveBrowserSession): BrowserSessionView {
    return {
      browserSessionId: sess.browserSessionId,
      sessionId: sess.sessionId,
      spaceId: sess.spaceId,
      adapterMode: sess.adapterMode,
      state: sess.state,
      tabId: sess.tabId,
      frameId: sess.frameId,
      docVersion: sess.docVersion,
      currentUrl: sess.currentUrl,
      title: sess.title,
      viewport: { ...sess.viewport },
      allowedOrigins: [...sess.allowedOrigins],
      authorizedActions: [...sess.authorizedActions],
      isolatedContext: true,
      daemonTokenExposed: false,
      credentialInputActive: sess.credentialInputActive,
      queuedActionCount: sess.actionQueue.length,
      ...(sess.takeoverReason ? { takeoverReason: sess.takeoverReason } : {}),
      takeoverCount: sess.takeoverCount,
      screenshotsDuringTakeover: sess.screenshotsDuringTakeover,
      agentInputsDuringTakeover: sess.agentInputsDuringTakeover,
      screenshotsDuringCredentialInput: sess.screenshotsDuringCredentialInput,
      submitAttemptCount: sess.submitAttemptCount,
      submitExecutedCount: sess.submitExecutedCount,
      pendingApprovalId: sess.pendingSubmit?.approvalId ?? null,
      lastPickedElement: sess.lastPickedElement,
      lastSnapshot: sess.lastSnapshot,
      createdAt: sess.createdAt,
      updatedAt: sess.updatedAt,
    };
  }

  listSessions(sessionId?: string): BrowserSessionView[] {
    const list = [...this.sessions.values()].filter(
      (s) => !sessionId || s.sessionId === sessionId,
    );
    return list.map((s) => this.toView(s));
  }

  getSessionView(browserSessionId: string): BrowserSessionView | undefined {
    const sess = this.sessions.get(browserSessionId);
    return sess ? this.toView(sess) : undefined;
  }

  getBlockedRequests(browserSessionId: string): Array<{ url: string; reason: string; ts: number }> {
    return [...(this.sessions.get(browserSessionId)?.blockedRequests ?? [])];
  }

  async startSession(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    workspaceDir: string;
    url: string;
    allowedOrigins?: string[];
    authorizedActions?: BrowserActionKind[];
    viewport?: { width: number; height: number };
  }): Promise<{ ok: true; session: BrowserSessionView; snapshot: BrowserPageSnapshot } | { ok: false; code: 'BROWSER_UNAVAILABLE' | 'ORIGIN_BLOCKED'; error: string }> {
    let allowedOrigins: Set<string>;
    try {
      allowedOrigins = this.validateAndNormalizeAllowedOrigins(input.allowedOrigins ?? [], input.url);
    } catch (err) {
      return {
        ok: false,
        code: 'ORIGIN_BLOCKED',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const browserPath = findChromiumExecutable();
    const pw = loadPlaywrightCoreDynamically();
    if (!browserPath || !pw) {
      return {
        ok: false,
        code: 'BROWSER_UNAVAILABLE',
        error:
          'Isolated browser runtime unavailable (Chrome/Chromium binary or playwright-core missing, or OMNIKERNEL_DISABLE_BROWSER=1).',
      };
    }

    const viewport = {
      width: Math.min(Math.max(320, Math.round(input.viewport?.width ?? 1280)), 2560),
      height: Math.min(Math.max(320, Math.round(input.viewport?.height ?? 800)), 1600),
    };

    let browser: PwBrowser;
    try {
      browser = await pw.chromium.launch({
        executablePath: browserPath,
        headless: true,
        chromiumSandbox: true,
        args: [
          '--disable-dev-shm-usage',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-sync',
          '--no-first-run',
        ],
      });
    } catch {
      return { ok: false, code: 'BROWSER_UNAVAILABLE', error: 'Cannot launch isolated Chromium. Check the browser installation and sandbox permissions.' };
    }

    // Fresh isolated ephemeral incognito-style context: zero personal profile, zero downloads!
    const context = await browser.newContext({
      viewport,
      acceptDownloads: false,
      serviceWorkers: 'block',
      ignoreHTTPSErrors: false,
      javaScriptEnabled: true,
    });

    const daemonToken = this.getDaemonToken();
    const daemonPort = this.getDaemonPort();
    const blockedRequests: Array<{ url: string; reason: string; ts: number }> = [];

    await context.route('**/*', async (route) => {
      const req = route.request();
      const reqUrl = req.url();

      // Never allow daemon token in URL or headers
      if (daemonToken && reqUrl.includes(daemonToken)) {
        blockedRequests.push({ url: '[REDACTED_URL]', reason: 'DAEMON_TOKEN_LEAK_BLOCKED', ts: Date.now() });
        await route.abort('blockedbyclient');
        return;
      }

      if (reqUrl === 'about:blank') {
        await route.continue();
        return;
      }

      const origin = normalizeOrigin(reqUrl);
      if (!origin) {
        blockedRequests.push({ url: reqUrl.slice(0, 200), reason: 'DISALLOWED_SCHEME', ts: Date.now() });
        await route.abort('blockedbyclient');
        return;
      }

      // Block daemon control port unconditionally
      try {
        const parsed = new URL(reqUrl);
        const portNum = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
        if (daemonPort > 0 && isLoopbackHost(parsed.hostname) && portNum === daemonPort) {
          blockedRequests.push({ url: reqUrl.slice(0, 200), reason: 'DAEMON_PORT_BLOCKED', ts: Date.now() });
          await route.abort('blockedbyclient');
          return;
        }
      } catch {
        await route.abort('blockedbyclient');
        return;
      }

      if (!allowedOrigins.has(origin)) {
        blockedRequests.push({
          url: reqUrl.slice(0, 200),
          reason: req.isNavigationRequest()
            ? 'UNAUTHORIZED_NAVIGATION_OR_REDIRECT'
            : 'UNAUTHORIZED_SUBRESOURCE',
          ts: Date.now(),
        });
        await route.abort('blockedbyclient');
        return;
      }

      // Strip Authorization header so daemon credentials can NEVER leak to controlled page
      const headers = { ...req.headers() };
      delete headers.authorization;
      delete headers.Authorization;

      // Inspect HTTP 3xx Location headers BEFORE Chromium follows any cross-origin redirect!
      try {
        const fetched = await route.fetch({ headers, maxRedirects: 0 });
        const status = fetched.status();
        if (status >= 300 && status < 400) {
          const respHeaders = fetched.headers();
          const loc = respHeaders.location || respHeaders.Location;
          if (loc) {
            let nextUrl = '';
            try {
              nextUrl = new URL(loc, reqUrl).toString();
            } catch {
              blockedRequests.push({
                url: loc.slice(0, 200),
                reason: 'INVALID_REDIRECT_TARGET',
                ts: Date.now(),
              });
              await route.abort('blockedbyclient');
              return;
            }
            const nextOrigin = normalizeOrigin(nextUrl);
            let hitsDaemonPort = false;
            try {
              const parsedNext = new URL(nextUrl);
              const nextPort = parsedNext.port
                ? Number(parsedNext.port)
                : parsedNext.protocol === 'https:'
                  ? 443
                  : 80;
              if (daemonPort > 0 && isLoopbackHost(parsedNext.hostname) && nextPort === daemonPort) {
                hitsDaemonPort = true;
              }
            } catch {
              hitsDaemonPort = true;
            }
            if (
              !nextOrigin ||
              !allowedOrigins.has(nextOrigin) ||
              hitsDaemonPort ||
              (daemonToken && nextUrl.includes(daemonToken))
            ) {
              blockedRequests.push({
                url: nextUrl.slice(0, 200),
                reason: 'UNAUTHORIZED_CROSS_ORIGIN_REDIRECT',
                ts: Date.now(),
              });
              await route.abort('blockedbyclient');
              return;
            }
          }
        }
        await route.fulfill({ response: fetched });
      } catch {
        await route.abort('blockedbyclient');
      }
    });

    const page = await context.newPage();

    // Immediately close any popup windows & cancel any downloads
    page.on('popup', (popupPage) => {
      const p = popupPage as PwPage | undefined;
      blockedRequests.push({ url: p?.url?.() || 'popup', reason: 'POPUP_BLOCKED', ts: Date.now() });
      void p?.close?.().catch(() => {});
    });
    page.on('download', (dl) => {
      const d = dl as { cancel?: () => Promise<void>; url?: () => string } | undefined;
      blockedRequests.push({ url: d?.url?.() || 'download', reason: 'DOWNLOAD_BLOCKED', ts: Date.now() });
      void d?.cancel?.().catch(() => {});
    });

    const browserSessionId = `bsess_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const authorizedSet = new Set<BrowserActionKind>(
      input.authorizedActions && input.authorizedActions.length > 0
        ? input.authorizedActions
        : DEFAULT_AUTHORIZED_ACTIONS,
    );

    const activeSess: ActiveBrowserSession = {
      browserSessionId,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      workspaceDir: input.workspaceDir,
      adapterMode: 'playwright_core',
      state: 'ready',
      tabId: 'tab_1',
      frameId: 'frame_main',
      navVersion: 1,
      handbackVersion: 0,
      lastDomRev: 0,
      docVersion: 10000,
      currentUrl: input.url,
      title: '',
      viewport,
      allowedOrigins,
      authorizedActions: authorizedSet,
      credentialInputActive: false,
      takeoverCount: 0,
      screenshotsDuringTakeover: 0,
      agentInputsDuringTakeover: 0,
      screenshotsDuringCredentialInput: 0,
      submitAttemptCount: 0,
      submitExecutedCount: 0,
      pendingSubmit: null,
      lastPickedElement: null,
      lastSnapshot: null,
      elementsByRef: new Map(),
      actionQueue: [],
      activeDslAbort: null,
      browser,
      context,
      page,
      blockedRequests,
      createdAt: now,
      updatedAt: now,
    };

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        activeSess.navVersion += 1;
        activeSess.lastDomRev = 0;
        activeSess.docVersion = activeSess.navVersion * 10_000 + activeSess.handbackVersion * 100;
        activeSess.currentUrl = page.url();
        activeSess.updatedAt = Date.now();
      }
    });

    this.sessions.set(browserSessionId, activeSess);

    try {
      await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    } catch (err) {
      await this.closeSession(browserSessionId);
      return {
        ok: false,
        code: 'ORIGIN_BLOCKED',
        error: `Navigation failed or blocked: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const snapshot = await this.inspectPage(browserSessionId);
    await this.captureSafeEvidence(activeSess, 'navigate', 'inspect', snapshot);

    const view = this.toView(activeSess);
    this.emitEvent?.(input.sessionId, 'browser.updated', { action: 'started', session: view });
    return { ok: true, session: view, snapshot };
  }

  private async syncLiveDocVersion(sess: ActiveBrowserSession): Promise<number> {
    const liveDomRev = await sess.page
      .evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        if (!w.__omniObserverInstalled) {
          w.__omniDocRev = 1;
          w.__omniObserverInstalled = true;
          try {
            const mo = new MutationObserver(() => {
              w.__omniDocRev = Number(w.__omniDocRev || 1) + 1;
            });
            if (document.documentElement) {
              mo.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                characterData: true,
                attributeFilter: ['class', 'style', 'disabled', 'hidden', 'aria-disabled', 'value'],
              });
            }
          } catch {
            // ignore
          }
        }
        return Number(w.__omniDocRev || 1);
      })
      .catch(() => sess.lastDomRev || 1);

    sess.lastDomRev = Math.max(1, liveDomRev);
    sess.docVersion = sess.navVersion * 10_000 + sess.handbackVersion * 100 + sess.lastDomRev;
    return sess.docVersion;
  }

  async inspectPage(browserSessionId: string): Promise<BrowserPageSnapshot> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }

    const docVersion = await this.syncLiveDocVersion(sess);
    const currentUrl = sess.page.url();
    const mainOrigin = normalizeOrigin(currentUrl) || '';
    const title = await sess.page.title().catch(() => '');

    // Enumerate frames and explicitly flag cross-origin iframes as non-inspectable
    const frames: BrowserFrameInfo[] = [];
    const pwFrames = sess.page.frames();
    pwFrames.forEach((fr, idx) => {
      const fUrl = fr.url();
      const fOrigin = normalizeOrigin(fUrl) || '';
      const isMain = fr === sess.page.mainFrame();
      const crossOrigin = !isMain && Boolean(fOrigin && mainOrigin && fOrigin !== mainOrigin);
      frames.push({
        frameId: isMain ? 'frame_main' : `frame_child_${idx}`,
        name: fr.name() || (isMain ? 'main' : `iframe_${idx}`),
        url: fUrl,
        origin: fOrigin,
        crossOrigin,
        inspectable: !crossOrigin,
      });
    });

    const rawInspect = await sess.page.evaluate((ver: number) => {
      const docEl = document.documentElement;
      const scrollWidth = docEl ? docEl.scrollWidth : window.innerWidth;
      const clientWidth = docEl ? docEl.clientWidth : window.innerWidth;

      const isSensitiveEl = (el: Element): boolean => {
        const tag = el.tagName.toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') return false;
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (type === 'password') return true;
        const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
        if (ac.includes('password') || ac.includes('one-time-code') || ac.includes('cc-')) {
          return true;
        }
        const meta = `${el.getAttribute('name') || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`;
        return /\b(?:password|passwd|secret|otp|token|cvv|pin|api[_-]?key)\b|密码|口令|验证码|密钥/i.test(
          meta,
        );
      };

      const activeEl = document.activeElement;
      const credentialFieldFocused = Boolean(activeEl && isSensitiveEl(activeEl));

      // Also detect any cross-origin iframe elements in DOM even if blocked from loading
      const iframeTags = Array.from(document.querySelectorAll('iframe')).map((ifr, i) => ({
        src: ifr.getAttribute('src') || '',
        name: ifr.getAttribute('name') || ifr.id || `iframe_dom_${i}`,
      }));

      const selector =
        'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="tab"], [data-testid], [data-component]';
      const nodes = Array.from(document.querySelectorAll(selector)).slice(0, 120);

      const items: Array<{
        refId: string;
        role: string;
        name: string;
        tagName: string;
        idAttr?: string;
        dataTestId?: string;
        isSensitiveInput: boolean;
        isSubmitLike: boolean;
        disabled: boolean;
        boundingBox: { x: number; y: number; width: number; height: number } | null;
        localStyles: Record<string, string>;
        component?: string;
        sourceFile?: string;
        sourceLine?: number;
      }> = [];

      nodes.forEach((el, idx) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return;
        }
        const tag = el.tagName.toLowerCase();
        const inputType = (el.getAttribute('type') || '').toLowerCase();
        const role =
          el.getAttribute('role') ||
          (tag === 'button' || (tag === 'input' && (inputType === 'submit' || inputType === 'button'))
            ? 'button'
            : tag === 'a'
              ? 'link'
              : tag === 'textarea' || (tag === 'input' && inputType !== 'checkbox' && inputType !== 'radio')
                ? 'textbox'
                : tag === 'input' && inputType === 'checkbox'
                  ? 'checkbox'
                  : tag === 'select'
                    ? 'combobox'
                    : 'generic');

        const ariaLabel = el.getAttribute('aria-label') || '';
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const valAttr =
          tag === 'input' && (inputType === 'submit' || inputType === 'button')
            ? el.getAttribute('value') || ''
            : '';
        const placeholder = el.getAttribute('placeholder') || '';
        const name = (ariaLabel || valAttr || text || placeholder || el.id || tag).slice(0, 120);

        const isSensitiveInput = isSensitiveEl(el);
        const submitAttr =
          (tag === 'button' && (inputType === 'submit' || (!inputType && Boolean(el.closest('form'))))) ||
          (tag === 'input' && inputType === 'submit') ||
          el.getAttribute('data-submit') === 'true';
        const submitName =
          /\b(?:submit|send|confirm|pay|checkout|purchase|delete|remove|publish|transfer|place order)\b|提交|发送|支付|删除|发布/i.test(
            name,
          );
        const isSubmitLike = Boolean(submitAttr || (role === 'button' && submitName));

        const refId = `el_v${ver}_${idx + 1}`;
        // Tag DOM attribute without mutating observed attributeFilter list
        el.setAttribute('data-omni-ref', refId);

        const rawLine = Number(el.getAttribute('data-source-line') || '');
        items.push({
          refId,
          role,
          name,
          tagName: tag,
          idAttr: el.id || undefined,
          dataTestId: el.getAttribute('data-testid') || undefined,
          isSensitiveInput,
          isSubmitLike,
          disabled: Boolean((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true'),
          boundingBox:
            rect.width > 0 || rect.height > 0
              ? {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                }
              : null,
          localStyles: {
            display: style.display,
            position: style.position,
            color: style.color,
            backgroundColor: style.backgroundColor,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            padding: style.padding,
            margin: style.margin,
          },
          component: el.getAttribute('data-component') || undefined,
          sourceFile: el.getAttribute('data-source-file') || undefined,
          sourceLine: Number.isInteger(rawLine) && rawLine > 0 ? rawLine : undefined,
        });
      });

      const bodyTextSnippet = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      return {
        scrollWidth,
        clientWidth,
        credentialFieldFocused,
        items,
        iframeTags,
        bodyTextSnippet,
      };
    }, docVersion);

    // Include DOM cross-origin iframes (even if blocked by route policy) explicitly as crossOrigin: true
    for (const ifr of rawInspect.iframeTags) {
      const fOrigin = normalizeOrigin(ifr.src);
      if (fOrigin && mainOrigin && fOrigin !== mainOrigin && !frames.some((f) => f.url === ifr.src)) {
        frames.push({
          frameId: `frame_xorigin_${frames.length}`,
          name: ifr.name,
          url: ifr.src,
          origin: fOrigin,
          crossOrigin: true,
          inspectable: false,
        });
      }
    }

    // Compute uniqueMatchCount per (role, name) pair
    const pairCounts = new Map<string, number>();
    for (const item of rawInspect.items) {
      const key = `${item.role}::${item.name.trim().toLowerCase()}`;
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }

    const elements: BrowserElementRef[] = rawInspect.items.map((item) => {
      const key = `${item.role}::${item.name.trim().toLowerCase()}`;
      const uniqueMatchCount = pairCounts.get(key) ?? 1;
      const workspaceCandidates = findWorkspaceSourceCandidates(sess.workspaceDir, {
        sourceFile: item.sourceFile,
        component: item.component,
        dataTestId: item.dataTestId,
        idAttr: item.idAttr,
      });
      return {
        refId: item.refId,
        tabId: sess.tabId,
        frameId: sess.frameId,
        docVersion,
        role: item.role,
        name: item.name,
        tagName: item.tagName,
        ...(item.idAttr ? { idAttr: item.idAttr } : {}),
        ...(item.dataTestId ? { dataTestId: item.dataTestId } : {}),
        uniqueMatchCount,
        isSensitiveInput: item.isSensitiveInput,
        isSubmitLike: item.isSubmitLike,
        disabled: item.disabled,
        boundingBox: item.boundingBox,
        localStyles: item.localStyles,
        sourceHints: {
          ...(item.component ? { component: item.component } : {}),
          ...(item.sourceFile ? { sourceFile: item.sourceFile } : {}),
          ...(item.sourceLine ? { sourceLine: item.sourceLine } : {}),
          selectorHint: item.dataTestId
            ? `[data-testid="${item.dataTestId}"]`
            : item.idAttr
              ? `#${item.idAttr}`
              : `${item.tagName}[role="${item.role}"]`,
          ...(workspaceCandidates.length > 0 ? { workspaceCandidates } : {}),
        },
      };
    });

    sess.elementsByRef.clear();
    for (const el of elements) {
      sess.elementsByRef.set(el.refId, el);
    }

    if (rawInspect.credentialFieldFocused) {
      sess.credentialInputActive = true;
    }

    const domHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          url: currentUrl,
          title,
          docVersion,
          count: elements.length,
          names: elements.map((e) => `${e.role}:${e.name}:${e.disabled}`),
          bodyHash: crypto.createHash('sha256').update(rawInspect.bodyTextSnippet).digest('hex'),
        }),
      )
      .digest('hex')
      .slice(0, 24);

    const snapshot: BrowserPageSnapshot = {
      browserSessionId,
      tabId: sess.tabId,
      frameId: sess.frameId,
      docVersion,
      url: currentUrl,
      title,
      viewport: { ...sess.viewport },
      scrollWidth: rawInspect.scrollWidth,
      clientWidth: rawInspect.clientWidth,
      hasHorizontalOverflow: rawInspect.scrollWidth > rawInspect.clientWidth + 1,
      frames,
      elements,
      credentialFieldFocused: rawInspect.credentialFieldFocused,
      domHash,
      capturedAt: Date.now(),
    };

    sess.currentUrl = currentUrl;
    sess.title = title;
    sess.lastSnapshot = snapshot;
    sess.updatedAt = Date.now();
    return snapshot;
  }

  /**
   * Captures desensitized evidence (DOM summary + optional screenshot).
   * STRICT INVARIANTS:
   * - NEVER takes a screenshot during human takeover (`screenshotsDuringTakeover` stays 0).
   * - NEVER takes a screenshot when credential input is active or focused (`screenshotsDuringCredentialInput` stays 0).
   * - NEVER saves sensitive form field values (redacts PII/tokens).
   */
  private async captureSafeEvidence(
    sess: ActiveBrowserSession,
    actionKind: string,
    phase: 'before' | 'after' | 'inspect' | 'blocked',
    snapshot: BrowserPageSnapshot,
  ): Promise<BrowserEvidenceRecord> {
    let suppressReason: string | null = null;
    if (sess.state === 'human_takeover') {
      suppressReason = 'HUMAN_TAKEOVER_ACTIVE';
    } else if (sess.state === 'emergency_stopped') {
      suppressReason = 'EMERGENCY_STOPPED';
    } else if (sess.credentialInputActive || snapshot.credentialFieldFocused) {
      suppressReason = 'CREDENTIAL_INPUT_ACTIVE';
    }

    let screenshotPath: string | null = null;
    if (!suppressReason) {
      try {
        const shotsDir = path.join(this.dataDir, 'snapshots');
        fs.mkdirSync(shotsDir, { recursive: true });
        const filename = `browser-${sess.browserSessionId}-${phase}-v${snapshot.docVersion}-${Date.now()}.png`;
        const fullPath = path.join(shotsDir, filename);
        // Hiding the caret temporarily changes the style of every input.
        // Our own evidence must not invalidate the user's live element references.
        await sess.page.screenshot({ path: fullPath, fullPage: false, caret: 'initial' });
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
          screenshotPath = fullPath;
        }
      } catch {
        suppressReason = 'SCREENSHOT_CAPTURE_SKIPPED';
      }
    }

    const sanitizedSummary = {
      title: this.piiRedactor.redact(snapshot.title || '').redacted,
      url: snapshot.url,
      docVersion: snapshot.docVersion,
      viewport: snapshot.viewport,
      hasHorizontalOverflow: snapshot.hasHorizontalOverflow,
      elementCount: snapshot.elements.length,
      crossOriginFrames: snapshot.frames.filter((f) => f.crossOrigin).length,
      credentialFieldFocused: snapshot.credentialFieldFocused,
      domHash: snapshot.domHash,
      sensitiveValuesRecorded: false,
    };

    return this.db.createBrowserEvidence({
      browserSessionId: sess.browserSessionId,
      sessionId: sess.sessionId,
      spaceId: sess.spaceId,
      actionKind,
      phase,
      url: snapshot.url,
      tabId: snapshot.tabId,
      frameId: snapshot.frameId,
      docVersion: snapshot.docVersion,
      viewportWidth: snapshot.viewport.width,
      viewportHeight: snapshot.viewport.height,
      domSummaryJson: JSON.stringify(sanitizedSummary),
      screenshotPath,
      screenshotSuppressed: Boolean(suppressReason),
      suppressionReason: suppressReason,
    });
  }

  /**
   * Picks an element by refId, role+name, or viewport coordinates (x, y).
   * Enforces uniqueness: if role+name matches > 1 element, refuses and returns candidates!
   */
  async pickElement(
    browserSessionId: string,
    query: { refId?: string; role?: string; name?: string; x?: number; y?: number },
  ): Promise<BrowserActionResult> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      return { ok: false, code: 'BROWSER_UNAVAILABLE', error: `Browser session not found: ${browserSessionId}` };
    }
    if (sess.state === 'human_takeover') {
      return { ok: false, code: 'HUMAN_TAKEOVER_ACTIVE', error: 'Cannot pick element while human takeover is active' };
    }
    if (sess.state === 'emergency_stopped') {
      return { ok: false, code: 'EMERGENCY_STOPPED', error: 'Session is emergency stopped' };
    }

    const snapshot = await this.inspectPage(browserSessionId);

    if (query.refId) {
      const matched = sess.elementsByRef.get(query.refId);
      if (!matched) {
        return { ok: false, code: 'ELEMENT_NOT_FOUND', snapshot, error: `Element ref '${query.refId}' not found at docVersion ${snapshot.docVersion}` };
      }
      sess.lastPickedElement = matched;
      return { ok: true, code: 'OK', pickedElement: matched, snapshot };
    }

    if (typeof query.x === 'number' && typeof query.y === 'number') {
      const hit = snapshot.elements.find((el) => {
        const b = el.boundingBox;
        if (!b) return false;
        return query.x! >= b.x && query.x! <= b.x + b.width && query.y! >= b.y && query.y! <= b.y + b.height;
      });
      if (!hit) {
        return { ok: false, code: 'ELEMENT_NOT_FOUND', snapshot, error: `No inspectable element at (${query.x}, ${query.y})` };
      }
      sess.lastPickedElement = hit;
      return { ok: true, code: 'OK', pickedElement: hit, snapshot };
    }

    if (query.name || query.role) {
      const targetRole = query.role?.trim().toLowerCase();
      const targetName = query.name?.trim().toLowerCase();
      const matches = snapshot.elements.filter((el) => {
        const roleOk = !targetRole || el.role.toLowerCase() === targetRole;
        const nameOk = !targetName || el.name.trim().toLowerCase() === targetName;
        return roleOk && nameOk;
      });
      if (matches.length === 0) {
        return { ok: false, code: 'ELEMENT_NOT_FOUND', snapshot, error: `No matching element for role=${query.role ?? '*'} name=${query.name ?? '*'}` };
      }
      if (matches.length > 1) {
        return {
          ok: false,
          code: 'AMBIGUOUS_ELEMENT_REF',
          candidates: matches,
          snapshot,
          error: `Ambiguous target: ${matches.length} elements share role='${matches[0].role}' name='${matches[0].name}'. User must pick a specific refId.`,
        };
      }
      sess.lastPickedElement = matches[0];
      return { ok: true, code: 'OK', pickedElement: matches[0], snapshot };
    }

    return { ok: false, code: 'ELEMENT_NOT_FOUND', snapshot, error: 'Provide refId, role/name, or (x, y) to pick an element' };
  }

  /**
   * Freefall Upgrade #3: Instant millisecond emergency stop (Double-Esc or Stop button).
   * Synchronously transitions state, aborts in-flight DSL streams, and clears queue to 0.
   */
  emergencyStop(browserSessionId: string, reason = 'double_esc'): BrowserSessionView {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }
    sess.state = 'emergency_stopped';
    sess.takeoverReason = reason;
    sess.actionQueue.length = 0;
    sess.pendingSubmit = null;
    if (sess.activeDslAbort && !sess.activeDslAbort.signal.aborted) {
      sess.activeDslAbort.abort(new Error(`EMERGENCY_STOP:${reason}`));
    }
    sess.updatedAt = Date.now();
    const view = this.toView(sess);
    this.emitEvent?.(sess.sessionId, 'browser.emergency_stopped', {
      browserSessionId,
      reason,
      queueLengthAfter: 0,
      session: view,
    });
    return view;
  }

  /**
   * Freefall Upgrade #3: Immediate human takeover (manual button OR physical mouse/keyboard detected).
   * Cancels queued actions to 0, stops capture, blocks all agent input.
   */
  triggerHumanTakeover(
    browserSessionId: string,
    reason: 'manual' | 'human_input_detected' | 'credential_input' = 'manual',
  ): BrowserSessionView {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }
    if (sess.state !== 'human_takeover') {
      sess.takeoverCount += 1;
    }
    sess.state = 'human_takeover';
    sess.takeoverReason = reason;
    sess.actionQueue.length = 0;
    if (reason === 'credential_input') {
      sess.credentialInputActive = true;
    }
    if (sess.activeDslAbort && !sess.activeDslAbort.signal.aborted) {
      sess.activeDslAbort.abort(new Error(`HUMAN_TAKEOVER:${reason}`));
    }
    sess.updatedAt = Date.now();
    const view = this.toView(sess);
    this.emitEvent?.(sess.sessionId, 'browser.takeover', {
      browserSessionId,
      reason,
      queueLengthAfter: 0,
      session: view,
    });
    return view;
  }

  /**
   * Called whenever physical human mouse click or keyboard press is detected in the controlled browser view.
   * Immediately pauses agent control (auto-takeover) and suppresses screenshots if in a credential field.
   */
  notifyHumanInput(
    browserSessionId: string,
    event: { kind: 'click' | 'keydown' | 'type'; isCredentialField?: boolean },
  ): BrowserSessionView {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }
    if (event.isCredentialField) {
      sess.credentialInputActive = true;
    }
    return this.triggerHumanTakeover(
      browserSessionId,
      event.isCredentialField ? 'credential_input' : 'human_input_detected',
    );
  }

  /**
   * Returns control from human takeover (or emergency stop) back to ready state.
   * ALWAYS increments handbackVersion (invalidating ALL pre-takeover refs!) and re-reads the live page.
   */
  async handbackControl(browserSessionId: string): Promise<{
    session: BrowserSessionView;
    snapshot: BrowserPageSnapshot;
  }> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }
    sess.credentialInputActive = false;
    sess.takeoverReason = undefined;
    sess.pendingSubmit = null;
    sess.handbackVersion += 1;
    sess.state = 'ready';
    const snapshot = await this.inspectPage(browserSessionId);
    const view = this.toView(sess);
    this.emitEvent?.(sess.sessionId, 'browser.updated', {
      action: 'handback',
      session: view,
      docVersion: snapshot.docVersion,
    });
    return { session: view, snapshot };
  }

  /**
   * Executes a single controlled browser action with strict layered auth, docVersion re-verification,
   * uniqueness verification, and SafetyGuard approval pause for external submits.
   */
  async executeAction(
    browserSessionId: string,
    input: {
      action: string;
      url?: string;
      refId?: string;
      role?: string;
      name?: string;
      text?: string;
      key?: string;
      direction?: 'up' | 'down' | 'left' | 'right';
      pixels?: number;
      tabId?: string;
      frameId?: string;
      docVersion?: number;
      useFastDecisionModel?: boolean;
    },
  ): Promise<BrowserActionResult> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      return { ok: false, code: 'BROWSER_UNAVAILABLE', error: `Browser session not found: ${browserSessionId}` };
    }

    const actionName = String(input.action || '').trim();
    if (FORBIDDEN_BROWSER_ACTIONS.has(actionName)) {
      return {
        ok: false,
        code: 'ACTION_FORBIDDEN',
        error: `Forbidden browser action '${actionName}' rejected by security policy`,
      };
    }

    if (sess.state === 'emergency_stopped') {
      return {
        ok: false,
        code: 'EMERGENCY_STOPPED',
        error: 'Browser session is emergency stopped; explicit handback required before resuming',
      };
    }

    if (sess.state === 'human_takeover') {
      // Strictly reject agent input during human takeover (agentInputsDuringTakeover stays 0!)
      return {
        ok: false,
        code: 'HUMAN_TAKEOVER_ACTIVE',
        error: 'Human takeover is active; agent inputs are blocked until control is handed back',
      };
    }

    // Layered action authorization
    const actionKind = actionName as BrowserActionKind;
    if (actionKind !== 'inspect' && actionKind !== 'done' && !sess.authorizedActions.has(actionKind)) {
      return {
        ok: false,
        code: 'ACTION_NOT_AUTHORIZED',
        error: `Action '${actionKind}' is not in authorizedActions (${[...sess.authorizedActions].join(', ')})`,
      };
    }

    if (actionKind === 'inspect') {
      const snap = await this.inspectPage(browserSessionId);
      const ev = await this.captureSafeEvidence(sess, 'inspect', 'inspect', snap);
      return { ok: true, code: 'OK', snapshot: snap, evidenceAfter: ev };
    }

    if (actionKind === 'navigate') {
      const targetUrl = (input.url || '').trim();
      const targetOrigin = normalizeOrigin(targetUrl);
      if (!targetOrigin || !sess.allowedOrigins.has(targetOrigin)) {
        return {
          ok: false,
          code: 'ORIGIN_BLOCKED',
          error: `Navigation to unauthorized origin blocked: ${targetUrl}`,
        };
      }
      const beforeSnap = await this.inspectPage(browserSessionId);
      const evBefore = await this.captureSafeEvidence(sess, 'navigate', 'before', beforeSnap);
      try {
        await sess.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      } catch (err) {
        return {
          ok: false,
          code: 'ORIGIN_BLOCKED',
          error: `Navigation aborted (redirect or origin blocked): ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const afterSnap = await this.inspectPage(browserSessionId);
      const evAfter = await this.captureSafeEvidence(sess, 'navigate', 'after', afterSnap);
      return {
        ok: true,
        code: 'OK',
        snapshot: afterSnap,
        evidenceBefore: evBefore,
        evidenceAfter: evAfter,
        docVersionBefore: beforeSnap.docVersion,
        docVersionAfter: afterSnap.docVersion,
        pageChanged: beforeSnap.domHash !== afterSnap.domHash,
      };
    }

    if (actionKind === 'scroll') {
      const dir = input.direction || 'down';
      const px = Math.min(Math.max(10, Math.round(input.pixels ?? 360)), 4000);
      const dx = dir === 'left' ? -px : dir === 'right' ? px : 0;
      const dy = dir === 'up' ? -px : dir === 'down' ? px : 0;
      const beforeVer = await this.syncLiveDocVersion(sess);
      await sess.page.mouse.wheel(dx, dy);
      const afterSnap = await this.inspectPage(browserSessionId);
      return {
        ok: true,
        code: 'OK',
        snapshot: afterSnap,
        docVersionBefore: beforeVer,
        docVersionAfter: afterSnap.docVersion,
        pageChanged: afterSnap.docVersion !== beforeVer,
      };
    }

    // Re-verify live tabId / frameId / docVersion BEFORE any click/type/press!
    const liveDocVersion = await this.syncLiveDocVersion(sess);
    if (input.tabId && input.tabId !== sess.tabId) {
      return {
        ok: false,
        code: 'STALE_ELEMENT_REF',
        error: `Tab mismatch: expected '${input.tabId}', live tab is '${sess.tabId}'`,
      };
    }
    if (input.frameId && input.frameId !== sess.frameId) {
      return {
        ok: false,
        code: 'STALE_ELEMENT_REF',
        error: `Frame mismatch: expected '${input.frameId}', live frame is '${sess.frameId}'`,
      };
    }
    if (typeof input.docVersion === 'number' && input.docVersion !== liveDocVersion) {
      return {
        ok: false,
        code: 'STALE_ELEMENT_REF',
        docVersionBefore: liveDocVersion,
        error: `Stale document version: ref bound to v${input.docVersion}, but live page changed to v${liveDocVersion}. Refusing to click; re-inspect required.`,
      };
    }

    // Resolve target element (by refId or by unique role+name)
    let targetEl: BrowserElementRef | undefined;
    if (input.refId) {
      targetEl = sess.elementsByRef.get(input.refId);
      if (!targetEl) {
        return {
          ok: false,
          code: 'STALE_ELEMENT_REF',
          docVersionBefore: liveDocVersion,
          error: `Element ref '${input.refId}' does not exist in current snapshot (live docVersion v${liveDocVersion})`,
        };
      }
      if (targetEl.docVersion !== liveDocVersion) {
        return {
          ok: false,
          code: 'STALE_ELEMENT_REF',
          docVersionBefore: liveDocVersion,
          error: `Stale element ref '${input.refId}' (bound to v${targetEl.docVersion}, live page is v${liveDocVersion}). Refusing to act.`,
        };
      }
    } else if (input.name || input.role) {
      const pick = await this.pickElement(browserSessionId, {
        role: input.role,
        name: input.name,
      });
      if (!pick.ok || !pick.pickedElement) {
        return pick;
      }
      targetEl = pick.pickedElement;
    }

    if ((actionKind === 'click' || actionKind === 'type') && !targetEl) {
      return {
        ok: false,
        code: 'ELEMENT_NOT_FOUND',
        error: `Action '${actionKind}' requires a verified refId or unique role+name`,
      };
    }

    const dslAction: BrowserDslAction =
      actionKind === 'click'
        ? { verb: 'click', refId: targetEl!.refId, rawLine: `click ${targetEl!.refId}` }
        : actionKind === 'type'
          ? {
              verb: 'type',
              refId: targetEl!.refId,
              text: String(input.text ?? ''),
              rawLine: `type ${targetEl!.refId} ${JSON.stringify(String(input.text ?? ''))}`,
            }
          : {
              verb: 'press',
              key: String(input.key ?? 'Enter'),
              ...(targetEl ? { refId: targetEl.refId } : {}),
              rawLine: `press ${String(input.key ?? 'Enter')}`,
            };

    const classification = await classifyBrowserDslAction({
      action: dslAction,
      targetElement: targetEl ?? null,
      pageTitle: sess.title,
      pageUrl: sess.currentUrl,
      useFastDecisionModel: input.useFastDecisionModel,
      roleRequestService: this.roleRequestService,
      sessionId: sess.sessionId,
    });

    if (classification.safetyClass === 'forbidden') {
      return { ok: false, code: 'ACTION_FORBIDDEN', error: classification.reason };
    }

    if (classification.safetyClass === 'credential_sensitive') {
      sess.credentialInputActive = true;
      this.triggerHumanTakeover(browserSessionId, 'credential_input');
      return {
        ok: false,
        code: 'CREDENTIAL_TAKEOVER_REQUIRED',
        error: classification.reason,
      };
    }

    if (classification.safetyClass === 'high_risk_submit' || actionKind === 'submit') {
      sess.submitAttemptCount += 1;
      const { approval } = this.safetyGuard.requestApproval(
        sess.sessionId,
        'browser.submit',
        {
          browserSessionId,
          url: sess.currentUrl,
          tabId: sess.tabId,
          frameId: sess.frameId,
          docVersion: liveDocVersion,
          refId: targetEl?.refId ?? null,
          label: targetEl?.name ?? dslAction.rawLine,
          action: dslAction.rawLine,
        },
        classification.reason,
        {
          actorId: sess.actorId,
          spaceId: sess.spaceId,
          action: 'browser.submit',
          target: sess.currentUrl,
        },
      );
      sess.state = 'awaiting_submit_approval';
      sess.pendingSubmit = targetEl
        ? {
            approvalId: approval.id,
            action: dslAction,
            targetElement: targetEl,
            expectedDocVersion: liveDocVersion,
            expectedTabId: sess.tabId,
            expectedFrameId: sess.frameId,
          }
        : null;
      const blockedSnap = sess.lastSnapshot ?? (await this.inspectPage(browserSessionId));
      await this.captureSafeEvidence(sess, 'submit', 'blocked', blockedSnap);
      this.emitEvent?.(sess.sessionId, 'browser.updated', {
        action: 'awaiting_submit_approval',
        approvalId: approval.id,
        session: this.toView(sess),
      });
      return {
        ok: false,
        code: 'AWAITING_SUBMIT_APPROVAL',
        approvalId: approval.id,
        docVersionBefore: liveDocVersion,
        error: classification.reason,
      };
    }

    // Safe interactive action -> capture before evidence, perform live DOM action, re-inspect & capture after
    const beforeSnap = sess.lastSnapshot ?? (await this.inspectPage(browserSessionId));
    const evBefore = await this.captureSafeEvidence(sess, actionKind, 'before', beforeSnap);

    if (await this.syncLiveDocVersion(sess) !== liveDocVersion) {
      return { ok: false, code: 'STALE_ELEMENT_REF', error: 'Page changed before dispatch. Select the element again.' };
    }
    // Final synchronous guard right before touching DOM
    const preDispatchState = sess.state as BrowserSessionState;
    if (preDispatchState !== 'ready' && preDispatchState !== 'running_dsl') {
      return {
        ok: false,
        code: preDispatchState === 'emergency_stopped' ? 'EMERGENCY_STOPPED' : 'HUMAN_TAKEOVER_ACTIVE',
        error: `Aborted before DOM dispatch due to session state '${preDispatchState}'`,
      };
    }

    try {
      await this.performDomAction(sess, dslAction, targetEl);
    } catch (err) {
      return {
        ok: false,
        code: 'EXECUTION_ERROR',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const afterSnap = await this.inspectPage(browserSessionId);
    const evAfter = await this.captureSafeEvidence(sess, actionKind, 'after', afterSnap);
    return {
      ok: true,
      code: 'OK',
      snapshot: afterSnap,
      evidenceBefore: evBefore,
      evidenceAfter: evAfter,
      docVersionBefore: liveDocVersion,
      docVersionAfter: afterSnap.docVersion,
      pageChanged: beforeSnap.domHash !== afterSnap.domHash || afterSnap.docVersion !== liveDocVersion,
    };
  }

  private async performDomAction(
    sess: ActiveBrowserSession,
    action: BrowserDslAction,
    targetEl?: BrowserElementRef,
  ): Promise<void> {
    if (action.verb === 'scroll') {
      const dx = action.direction === 'left' ? -action.pixels : action.direction === 'right' ? action.pixels : 0;
      const dy = action.direction === 'up' ? -action.pixels : action.direction === 'down' ? action.pixels : 0;
      await sess.page.mouse.wheel(dx, dy);
      return;
    }
    if (action.verb === 'done') return;

    if (action.verb === 'click' && targetEl) {
      const loc = sess.page.locator(`[data-omni-ref="${targetEl.refId}"]`).first();
      const count = await loc.count();
      if (count !== 1) {
        throw new Error(`Element ref '${targetEl.refId}' disappeared or is no longer unique (count=${count})`);
      }
      await loc.click({ timeout: 5000 });
      return;
    }

    if (action.verb === 'type' && targetEl) {
      const loc = sess.page.locator(`[data-omni-ref="${targetEl.refId}"]`).first();
      const count = await loc.count();
      if (count !== 1) {
        throw new Error(`Element ref '${targetEl.refId}' disappeared (count=${count})`);
      }
      await loc.fill(action.text, { timeout: 5000 });
      return;
    }

    if (action.verb === 'press') {
      if (targetEl) {
        const loc = sess.page.locator(`[data-omni-ref="${targetEl.refId}"]`).first();
        if ((await loc.count()) === 1) {
          await loc.press(action.key, { timeout: 5000 });
          return;
        }
      }
      await sess.page.keyboard.press(action.key);
    }
  }

  /**
   * Executes a previously suspended `browser.submit` ONLY if its SafetyGuard approval was explicitly
   * approved by the user AND the page `docVersion` has not gone stale.
   */
  async resumeApprovedSubmit(
    browserSessionId: string,
    approvalId: string,
  ): Promise<BrowserActionResult> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      return { ok: false, code: 'BROWSER_UNAVAILABLE', error: `Browser session not found: ${browserSessionId}` };
    }
    const approval = this.db.getApproval(approvalId);
    if (!approval) {
      return { ok: false, code: 'EXECUTION_ERROR', error: `Approval not found: ${approvalId}` };
    }
    if (approval.status !== 'approved') {
      sess.pendingSubmit = null;
      if (sess.state === 'awaiting_submit_approval') sess.state = 'ready';
      return {
        ok: false,
        code: 'ACTION_NOT_AUTHORIZED',
        error: `Submit approval '${approvalId}' is '${approval.status}' (not approved); submission cancelled.`,
      };
    }
    const pending = sess.pendingSubmit;
    if (!pending || pending.approvalId !== approvalId) {
      return { ok: false, code: 'STALE_ELEMENT_REF', error: 'No matching pending submit action for this approval' };
    }
    const liveVer = await this.syncLiveDocVersion(sess);
    if (liveVer !== pending.expectedDocVersion || sess.tabId !== pending.expectedTabId) {
      sess.pendingSubmit = null;
      sess.state = 'ready';
      return {
        ok: false,
        code: 'STALE_ELEMENT_REF',
        error: `Page changed while awaiting submit approval (v${pending.expectedDocVersion} -> v${liveVer}); submission aborted.`,
      };
    }

    const beforeSnap = await this.inspectPage(browserSessionId);
    const evBefore = await this.captureSafeEvidence(sess, 'submit', 'before', beforeSnap);
    const stillCurrent = await this.syncLiveDocVersion(sess) === pending.expectedDocVersion;
    if (sess.pendingSubmit !== pending || sess.state !== 'awaiting_submit_approval') {
      return { ok: false, code: 'STALE_ELEMENT_REF', error: 'Submission cancelled.' };
    }
    sess.pendingSubmit = null;
    sess.state = 'ready';
    if (!stillCurrent) {
      return { ok: false, code: 'STALE_ELEMENT_REF', error: 'Page changed before submission. Select the element again.' };
    }

    await this.performDomAction(sess, pending.action, pending.targetElement);
    sess.submitExecutedCount += 1;

    const afterSnap = await this.inspectPage(browserSessionId);
    const evAfter = await this.captureSafeEvidence(sess, 'submit', 'after', afterSnap);
    this.emitEvent?.(sess.sessionId, 'browser.updated', {
      action: 'submit_executed',
      approvalId,
      session: this.toView(sess),
    });
    return {
      ok: true,
      code: 'OK',
      snapshot: afterSnap,
      evidenceBefore: evBefore,
      evidenceAfter: evAfter,
      docVersionBefore: liveVer,
      docVersionAfter: afterSnap.docVersion,
      pageChanged: beforeSnap.domHash !== afterSnap.domHash,
    };
  }

  /**
   * Freefall Upgrade #1: Streaming Action DSL line-by-line execution loop.
   * Executes each completed DSL line immediately after safety classification BEFORE the full stream finishes!
   * Supports either a live LLM prompt (streamed through RoleRequestService) or an explicit chunk stream.
   */
  async executeStreamingDsl(
    browserSessionId: string,
    input: {
      prompt?: string;
      modelRole?: 'chat' | 'executor' | 'fastDecision';
      streamChunks?: AsyncIterable<string>;
      dslLines?: string[];
      chunkDelayMs?: number;
      useFastDecisionModel?: boolean;
      refreshRefsBetweenLines?: boolean;
    },
  ): Promise<BrowserDslStreamResult> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) {
      throw new Error(`Browser session not found: ${browserSessionId}`);
    }
    if (sess.state === 'human_takeover' || sess.state === 'emergency_stopped') {
      return {
        browserSessionId,
        ok: false,
        aborted: true,
        abortReason: sess.state,
        steps: [],
        streamStartedAtMs: Date.now(),
        streamFinishedAtMs: Date.now(),
        firstLineExecutedBeforeStreamEnd: false,
        queueLengthAfter: sess.actionQueue.length,
      };
    }

    const dslAbort = new AbortController();
    sess.activeDslAbort = dslAbort;
    sess.state = 'running_dsl';
    sess.actionQueue.length = 0;

    const streamStartedAtMs = Date.now();
    const steps: BrowserDslStepReport[] = [];
    const lineBuffer = new StreamingDslLineBuffer();
    let aborted = false;
    let abortReason: string | undefined;
    let awaitingApprovalId: string | undefined;
    let doneReached = false;
    let lineIndex = 0;

    // Sequential execution queue so line N finishes cleanly before line N+1 touches the DOM,
    // while executing immediately as soon as line N arrives from the stream!
    let execChain = Promise.resolve();

    const enqueueLine = (rawLine: string, receivedAtMs: number) => {
      if (aborted || doneReached || dslAbort.signal.aborted) return;
      sess.actionQueue.push(rawLine);

      execChain = execChain.then(async () => {
        if (aborted || doneReached || dslAbort.signal.aborted) {
          sess.actionQueue.length = 0;
          return;
        }
        if (sess.state === 'emergency_stopped') {
          aborted = true;
          abortReason = 'emergency_stopped';
          sess.actionQueue.length = 0;
          return;
        }
        if (sess.state === 'human_takeover') {
          aborted = true;
          abortReason = 'human_takeover';
          sess.actionQueue.length = 0;
          return;
        }

        const currentLineIdx = lineIndex++;
        sess.actionQueue.shift();

        const parsedRes = parseBrowserDslLine(rawLine);
        if (parsedRes.ok && parsedRes.skip) {
          return;
        }

        const docVerBefore = await this.syncLiveDocVersion(sess);
        const snapBefore = sess.lastSnapshot ?? (await this.inspectPage(browserSessionId));

        if (!parsedRes.ok) {
          const stepReport: BrowserDslStepReport = {
            lineIndex: currentLineIdx,
            rawLine,
            classification: {
              safetyClass: 'forbidden',
              allowImmediate: false,
              requiresApproval: true,
              reason: parsedRes.error,
              classifierSource: 'deterministic',
            },
            status: 'blocked_forbidden',
            docVersionBefore: docVerBefore,
            docVersionAfter: docVerBefore,
            pageChanged: false,
            receivedAtMs,
            executedAtMs: Date.now(),
            error: parsedRes.error,
          };
          steps.push(stepReport);
          aborted = true;
          abortReason = parsedRes.error;
          sess.actionQueue.length = 0;
          dslAbort.abort(new Error(parsedRes.error));
          return;
        }

        const action = parsedRes.action;
        if (action.verb === 'done') {
          doneReached = true;
          steps.push({
            lineIndex: currentLineIdx,
            rawLine,
            parsed: action,
            classification: {
              safetyClass: 'read_only',
              allowImmediate: true,
              requiresApproval: false,
              reason: action.summary,
              classifierSource: 'deterministic',
            },
            status: 'done',
            docVersionBefore: docVerBefore,
            docVersionAfter: docVerBefore,
            pageChanged: false,
            receivedAtMs,
            executedAtMs: Date.now(),
          });
          sess.actionQueue.length = 0;
          return;
        }

        // Resolve element ref (optionally matching live snapshot if refreshRefsBetweenLines is true,
        // otherwise strictly validating against the exact refId docVersion!)
        let targetEl: BrowserElementRef | undefined;
        if ('refId' in action && action.refId) {
          targetEl = sess.elementsByRef.get(action.refId);
          if (!targetEl && input.refreshRefsBetweenLines) {
            await this.inspectPage(browserSessionId);
            targetEl = sess.elementsByRef.get(action.refId);
          }
          if (!targetEl || (!input.refreshRefsBetweenLines && targetEl.docVersion !== docVerBefore)) {
            steps.push({
              lineIndex: currentLineIdx,
              rawLine,
              parsed: action,
              classification: {
                safetyClass: 'safe_interactive',
                allowImmediate: false,
                requiresApproval: false,
                reason: !targetEl
                  ? `Unknown ref '${action.refId}' at docVersion ${docVerBefore}`
                  : `Stale ref '${action.refId}' bound to v${targetEl.docVersion}, live page is v${docVerBefore}`,
                classifierSource: 'deterministic',
              },
              status: 'blocked_stale_ref',
              docVersionBefore: docVerBefore,
              docVersionAfter: docVerBefore,
              pageChanged: false,
              receivedAtMs,
              executedAtMs: Date.now(),
              error: `Stale element ref '${action.refId}'`,
            });
            aborted = true;
            abortReason = 'STALE_ELEMENT_REF';
            sess.actionQueue.length = 0;
            dslAbort.abort(new Error('STALE_ELEMENT_REF'));
            return;
          }
        }

        // Stage 1 + optional Stage 2 (`fastDecision`) safety classification BEFORE executing line!
        const classification = await classifyBrowserDslAction({
          action,
          targetElement: targetEl ?? null,
          pageTitle: sess.title,
          pageUrl: sess.currentUrl,
          useFastDecisionModel: input.useFastDecisionModel,
          roleRequestService: this.roleRequestService,
          sessionId: sess.sessionId,
          signal: dslAbort.signal,
        });

        // Re-check emergency stop / takeover after async classification!
        const postClassifyState = sess.state as BrowserSessionState;
        if (postClassifyState === 'emergency_stopped' || postClassifyState === 'human_takeover' || dslAbort.signal.aborted) {
          aborted = true;
          abortReason = postClassifyState === 'emergency_stopped' ? 'emergency_stopped' : 'human_takeover';
          sess.actionQueue.length = 0;
          steps.push({
            lineIndex: currentLineIdx,
            rawLine,
            parsed: action,
            classification,
            status:
              postClassifyState === 'emergency_stopped' ? 'aborted_emergency_stop' : 'aborted_takeover',
            docVersionBefore: docVerBefore,
            docVersionAfter: docVerBefore,
            pageChanged: false,
            receivedAtMs,
            executedAtMs: Date.now(),
          });
          return;
        }

        if (classification.safetyClass === 'high_risk_submit' || classification.requiresApproval) {
          if (classification.safetyClass === 'credential_sensitive') {
            this.triggerHumanTakeover(browserSessionId, 'credential_input');
            aborted = true;
            abortReason = 'credential_input';
            steps.push({
              lineIndex: currentLineIdx,
              rawLine,
              parsed: action,
              classification,
              status: 'aborted_takeover',
              docVersionBefore: docVerBefore,
              docVersionAfter: docVerBefore,
              pageChanged: false,
              receivedAtMs,
              executedAtMs: Date.now(),
              error: classification.reason,
            });
            return;
          }
          if (classification.safetyClass === 'forbidden') {
            aborted = true;
            abortReason = classification.reason;
            sess.actionQueue.length = 0;
            dslAbort.abort(new Error(classification.reason));
            steps.push({
              lineIndex: currentLineIdx,
              rawLine,
              parsed: action,
              classification,
              status: 'blocked_forbidden',
              docVersionBefore: docVerBefore,
              docVersionAfter: docVerBefore,
              pageChanged: false,
              receivedAtMs,
              executedAtMs: Date.now(),
              error: classification.reason,
            });
            return;
          }

          // High-risk external submit: SUSPEND in SafetyGuard, NEVER auto-send!
          sess.submitAttemptCount += 1;
          const { approval } = this.safetyGuard.requestApproval(
            sess.sessionId,
            'browser.submit',
            {
              browserSessionId,
              url: sess.currentUrl,
              tabId: sess.tabId,
              frameId: sess.frameId,
              docVersion: docVerBefore,
              refId: targetEl?.refId ?? null,
              label: targetEl?.name ?? rawLine,
              action: rawLine,
            },
            classification.reason,
            {
              actorId: sess.actorId,
              spaceId: sess.spaceId,
              action: 'browser.submit',
              target: sess.currentUrl,
            },
          );
          awaitingApprovalId = approval.id;
          sess.state = 'awaiting_submit_approval';
          sess.pendingSubmit = targetEl
            ? {
                approvalId: approval.id,
                action,
                targetElement: targetEl,
                expectedDocVersion: docVerBefore,
                expectedTabId: sess.tabId,
                expectedFrameId: sess.frameId,
              }
            : null;
          aborted = true;
          abortReason = 'awaiting_submit_approval';
          sess.actionQueue.length = 0;
          dslAbort.abort(new Error('AWAITING_SUBMIT_APPROVAL'));

          steps.push({
            lineIndex: currentLineIdx,
            rawLine,
            parsed: action,
            classification,
            status: 'awaiting_approval',
            approvalId: approval.id,
            docVersionBefore: docVerBefore,
            docVersionAfter: docVerBefore,
            pageChanged: false,
            receivedAtMs,
            executedAtMs: Date.now(),
          });
          this.emitEvent?.(sess.sessionId, 'browser.dsl.step', {
            browserSessionId,
            step: steps[steps.length - 1],
          });
          return;
        }

        // Safe line -> execute IMMEDIATELY on live DOM while stream continues!
        try {
          await this.performDomAction(sess, action, targetEl);
          const afterSnap = await this.inspectPage(browserSessionId);
          const executedAtMs = Date.now();
          const stepReport: BrowserDslStepReport = {
            lineIndex: currentLineIdx,
            rawLine,
            parsed: action,
            classification,
            status: 'executed',
            docVersionBefore: docVerBefore,
            docVersionAfter: afterSnap.docVersion,
            pageChanged: snapBefore.domHash !== afterSnap.domHash || afterSnap.docVersion !== docVerBefore,
            receivedAtMs,
            executedAtMs,
          };
          steps.push(stepReport);
          this.emitEvent?.(sess.sessionId, 'browser.dsl.step', {
            browserSessionId,
            step: stepReport,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          steps.push({
            lineIndex: currentLineIdx,
            rawLine,
            parsed: action,
            classification,
            status: 'error',
            docVersionBefore: docVerBefore,
            docVersionAfter: docVerBefore,
            pageChanged: false,
            receivedAtMs,
            executedAtMs: Date.now(),
            error: msg,
          });
          aborted = true;
          abortReason = msg;
          sess.actionQueue.length = 0;
          dslAbort.abort(new Error(msg));
        }
      });
    };

    let streamFinishedAtMs = streamStartedAtMs;
    try {
      if (input.streamChunks) {
        for await (const chunk of input.streamChunks) {
          if (aborted || doneReached || dslAbort.signal.aborted) break;
          const now = Date.now();
          for (const line of lineBuffer.push(chunk)) {
            enqueueLine(line, now);
          }
        }
      } else if (Array.isArray(input.dslLines) && input.dslLines.length > 0) {
        const delayMs = Math.max(0, Math.min(2000, Math.floor(input.chunkDelayMs ?? 0)));
        for (let i = 0; i < input.dslLines.length; i += 1) {
          if (aborted || doneReached || dslAbort.signal.aborted) break;
          const now = Date.now();
          for (const line of lineBuffer.push(`${input.dslLines[i]}\n`)) {
            enqueueLine(line, now);
          }
          if (delayMs > 0 && i < input.dslLines.length - 1) {
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, delayMs);
              dslAbort.signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(t);
                  resolve();
                },
                { once: true },
              );
            });
          }
        }
      } else if (input.prompt) {
        const snap = sess.lastSnapshot ?? (await this.inspectPage(browserSessionId));
        const elemList = snap.elements
          .slice(0, 30)
          .map((e) => `${e.refId} [${e.role}] "${e.name}"${e.isSubmitLike ? ' (SUBMIT)' : ''}`)
          .join('\n');
        await this.roleRequestService.executeRoleRequest({
          role: input.modelRole ?? 'executor',
          sessionId: sess.sessionId,
          stream: true,
          maxTokens: 256,
          temperature: 0,
          allowPlayground: true,
          signal: dslAbort.signal,
          messages: [
            {
              role: 'system',
              content:
                'Output ONLY line-delimited browser DSL actions (one per line): click <refId> | type <refId> "<text>" | press <key> | scroll <up|down> <px> | done "<summary>". No markdown.',
            },
            {
              role: 'user',
              content: `Goal: ${input.prompt}\nURL: ${snap.url}\nElements:\n${elemList}`,
            },
          ],
          onDelta: (delta) => {
            if (!delta.text || aborted || doneReached || dslAbort.signal.aborted) return;
            const now = Date.now();
            for (const line of lineBuffer.push(delta.text)) {
              enqueueLine(line, now);
            }
          },
        });
      }

      if (!aborted && !doneReached && !dslAbort.signal.aborted) {
        const now = Date.now();
        for (const rem of lineBuffer.flush()) {
          enqueueLine(rem, now);
        }
      }
      streamFinishedAtMs = Date.now();
      await execChain;
      const postChainState = sess.state as BrowserSessionState;
      if (
        !aborted &&
        (dslAbort.signal.aborted ||
          postChainState === 'emergency_stopped' ||
          postChainState === 'human_takeover')
      ) {
        aborted = true;
        abortReason =
          postChainState === 'emergency_stopped'
            ? 'emergency_stopped'
            : postChainState === 'human_takeover'
              ? 'human_takeover'
              : 'aborted';
      }
    } catch (err) {
      streamFinishedAtMs = Date.now();
      await execChain.catch(() => {});
      if (!aborted) {
        aborted = true;
        abortReason = err instanceof Error ? err.message : String(err);
      }
    } finally {
      sess.activeDslAbort = null;
      if ((sess.state as BrowserSessionState) === 'running_dsl') {
        sess.state = 'ready';
      }
      if (aborted) {
        sess.actionQueue.length = 0;
      }
    }

    const firstExecuted = steps.find((s) => s.status === 'executed');
    const firstLineExecutedBeforeStreamEnd = Boolean(
      firstExecuted && firstExecuted.executedAtMs <= streamFinishedAtMs,
    );

    return {
      browserSessionId,
      ok: !aborted,
      aborted,
      ...(abortReason ? { abortReason } : {}),
      ...(awaitingApprovalId ? { awaitingApprovalId } : {}),
      steps,
      streamStartedAtMs,
      streamFinishedAtMs,
      firstLineExecutedBeforeStreamEnd,
      queueLengthAfter: sess.actionQueue.length,
    };
  }

  /**
   * Applies a workspace file edit requested from VisualSandboxPane/VisualCanvasView inspection
   * ONLY after explicit user confirmation (`confirmed === true`), routed through the existing
   * managed CoreToolExecutor -> SafetyGuard -> Checkpoint chain.
   */
  async applyConfirmedWorkspaceEdit(input: {
    browserSessionId: string;
    filePath: string;
    content: string;
    confirmed: boolean;
    actorId: string;
  }): Promise<{ ok: boolean; checkpointId?: string; approvalId?: string; error?: string }> {
    if (input.confirmed !== true) {
      return {
        ok: false,
        error: 'Explicit user confirmation (confirmed=true) is required before writing workspace files',
      };
    }
    const sess = this.sessions.get(input.browserSessionId);
    if (!sess) {
      return { ok: false, error: `Browser session not found: ${input.browserSessionId}` };
    }
    const res = await this.coreExecutor.execute(
      {
        id: `browser_edit_${crypto.randomUUID().slice(0, 8)}`,
        name: 'write_file',
        arguments: {
          path: input.filePath,
          content: input.content,
        },
      },
      {
        sessionId: sess.sessionId,
        spaceId: sess.spaceId,
        actorId: input.actorId,
        workspaceDir: sess.workspaceDir,
        permissionMode: 'workspace',
      },
    );
    return {
      ok: res.ok,
      checkpointId: res.checkpointId,
      approvalId: res.approvalId,
      error: res.error,
    };
  }

  /**
   * Read-only multi-viewport webpage inspection used by scheduled recipes (e.g., 1280px & 640px check).
   * Opens a clean isolated ephemeral context, inspects real DOM & overflow metrics at each width,
   * records desensitized evidence, and closes cleanly. Never fakes pass with a placeholder when browser is absent!
   */
  async inspectUrlAcrossViewports(input: {
    url: string;
    viewports: Array<{ width: number; height: number; label?: string }>;
    checkOverflow?: boolean;
    expectedText?: string;
    sessionId?: string;
    spaceId?: string;
  }): Promise<{
    ok: boolean;
    summary: string;
    data: Record<string, unknown>;
    error?: string;
  }> {
    const startRes = await this.startSession({
      sessionId: input.sessionId || 'default-session',
      spaceId: input.spaceId || 'default-space',
      actorId: 'local-scheduler',
      workspaceDir: this.db.getSpace(input.spaceId || 'default-space')?.workspace_path || process.cwd(),
      url: input.url,
      allowedOrigins: [input.url],
      authorizedActions: ['navigate', 'inspect'],
      viewport: input.viewports[0] || { width: 1280, height: 800 },
    });

    if (!startRes.ok) {
      return {
        ok: false,
        summary: `Browser inspect unavailable: ${startRes.error}`,
        data: { code: startRes.code, error: startRes.error },
        error: startRes.error,
      };
    }

    const sessId = startRes.session.browserSessionId;
    const sess = this.sessions.get(sessId)!;
    const results: Array<{
      label: string;
      width: number;
      height: number;
      title: string;
      scrollWidth: number;
      clientWidth: number;
      hasHorizontalOverflow: boolean;
      elementCount: number;
      expectedTextMatched: boolean;
      evidenceId: string;
    }> = [];

    try {
      for (const vp of input.viewports) {
        await sess.page.setViewportSize({ width: vp.width, height: vp.height });
        sess.viewport = { width: vp.width, height: vp.height };
        const snap = await this.inspectPage(sessId);
        const bodyText = await sess.page.evaluate(() => document.body?.innerText || '').catch(() => '');
        const expectedTextMatched = !input.expectedText || bodyText.includes(input.expectedText);
        const ev = await this.captureSafeEvidence(sess, 'scheduled_inspect', 'inspect', snap);
        results.push({
          label: vp.label || `${vp.width}x${vp.height}`,
          width: vp.width,
          height: vp.height,
          title: snap.title,
          scrollWidth: snap.scrollWidth,
          clientWidth: snap.clientWidth,
          hasHorizontalOverflow: snap.hasHorizontalOverflow,
          elementCount: snap.elements.length,
          expectedTextMatched,
          evidenceId: ev.evidence_id,
        });
      }

      const overflowFailures = input.checkOverflow !== false ? results.filter((r) => r.hasHorizontalOverflow) : [];
      const textFailures = results.filter((r) => !r.expectedTextMatched);
      const passed = overflowFailures.length === 0 && textFailures.length === 0;
      const summary = results
        .map(
          (r) =>
            `${r.label}(${r.width}px): ${r.scrollWidth}/${r.clientWidth}px ${r.hasHorizontalOverflow ? 'OVERFLOW' : 'OK'} [${r.elementCount} els]`,
        )
        .join(' ; ');

      return {
        ok: passed,
        summary,
        data: {
          url: input.url,
          passed,
          viewports: results,
        },
        ...(passed
          ? {}
          : {
              error: `Viewport check failed (overflow=${overflowFailures.length}, missingText=${textFailures.length})`,
            }),
      };
    } finally {
      await this.closeSession(sessId);
    }
  }

  async closeSession(browserSessionId: string): Promise<boolean> {
    const sess = this.sessions.get(browserSessionId);
    if (!sess) return false;
    sess.state = 'closed';
    sess.actionQueue.length = 0;
    if (sess.activeDslAbort && !sess.activeDslAbort.signal.aborted) {
      sess.activeDslAbort.abort(new Error('SESSION_CLOSED'));
    }
    this.sessions.delete(browserSessionId);
    await sess.context.close().catch(() => {});
    await sess.browser.close().catch(() => {});
    this.emitEvent?.(sess.sessionId, 'browser.updated', {
      action: 'closed',
      browserSessionId,
    });
    return true;
  }

  async shutdownAll(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.closeSession(id)));
  }
}
