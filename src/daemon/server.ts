import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { type AppConfig, ensureDaemonToken, loadConfig } from '../config.js';
import { AcpManager } from '../ecosystem/acp-adapter.js';
import { LocalRagEngine } from '../ecosystem/local-rag.js';
import { LspManager } from '../ecosystem/lsp-manager.js';
import { ExtensionManager } from '../extensions/extension-manager.js';
import { GeneCatalog } from '../genes/gene-catalog.js';
import { Orchestrator } from '../genes/orchestrator.js';
import { AgentLoop } from '../harness/agent-loop.js';
import { CoreToolExecutor } from '../harness/core-tools.js';
import { HandoffManager } from '../harness/handoff.js';
import { ToolRegistry } from '../harness/tool-registry.js';
import {
  GatewayPool,
  PLAYGROUND_BASE_URL,
  PLAYGROUND_MODELS,
} from '../providers/gateway-pool.js';
import { RecipeEngine } from '../recipes/recipe-engine.js';
import {
  GitDiffError,
  getWorkspaceGitDiff,
  revertWorkspaceGitFile,
} from '../runtime/git-diff.js';
import { HookManager } from '../runtime/hook-manager.js';
import { OmarchyThemeWatcher } from '../runtime/omarchy-theme.js';
import { PiiRedactor } from '../runtime/pii-redactor.js';
import { SafetyGuard } from '../runtime/safety-guard.js';
import { captureScreenshot } from '../runtime/screenshot.js';
import { ScriptSandbox } from '../runtime/script-sandbox.js';
import { WorktreeManager } from '../runtime/worktree-manager.js';
import { OmniDatabase } from '../storage/database.js';
import { SessionTree } from '../storage/session-tree.js';
import type {
  AcpWorkerInfo,
  AppSettings,
  ApprovalStatus,
  ArenaRunRequest,
  ArtifactCategory,
  AttachmentInput,
  GatewayEndpoint,
  HookDefinition,
  ModelRole,
  ModelRoutingConfig,
  PermissionMode,
  SendMode,
  StreamEvent,
  StreamEventType,
  ThemeMode,
  UiMode,
} from '../types.js';
import { StreamBuffer } from './stream-buffer.js';

const MAX_JSON_BODY_BYTES = 10 * 1024 * 1024;
const PAIRING_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PAIRING_TOKENS = 64;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

const VALID_ARTIFACT_CATEGORIES = new Set<ArtifactCategory>([
  'web',
  'game',
  'poster',
  'motion',
  'blueprint',
]);

const DEFAULT_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#0d0f14"/>
  <polygon points="32,10 52,21 52,43 32,54 12,43 12,21" stroke="#58a6ff" stroke-width="3.5" fill="none"/>
  <circle cx="32" cy="32" r="7" fill="#58a6ff"/>
</svg>
`;

const FALLBACK_WEB_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>OmniKernel Agent</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; background: #0d0f14; color: #e6edf3; display: grid; place-items: center; min-height: 100vh; }
      main { max-width: 560px; padding: 24px; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; background: #141821; }
      code { background: #1b2130; padding: 2px 6px; border-radius: 4px; color: #58a6ff; }
    </style>
  </head>
  <body>
    <main>
      <h1>OmniKernel Agent Daemon</h1>
      <p>The local microkernel daemon is running, but the frontend bundle (<code>web/dist</code>) has not been built yet.</p>
      <p>Run <code>npm run build:web</code> and refresh this page.</p>
    </main>
  </body>
</html>
`;

class HttpRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface WsClientState {
  sessionId: string;
  lastSentSeq: number;
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const maxLen = Math.max(bufA.length, bufB.length, 1);
  const paddedA = Buffer.alloc(maxLen);
  const paddedB = Buffer.alloc(maxLen);
  bufA.copy(paddedA);
  bufB.copy(paddedB);
  const equalBytes = crypto.timingSafeEqual(paddedA, paddedB);
  return equalBytes && bufA.length === bufB.length;
}

function resolveWebDistDir(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const envDir = process.env.OMNIKERNEL_WEB_DIST_DIR?.trim();
  const candidates = [
    ...(envDir ? [path.resolve(envDir)] : []),
    path.resolve(moduleDir, 'web-dist'),
    path.resolve(moduleDir, '..', 'web', 'dist'),
    path.resolve(moduleDir, '../..', 'web', 'dist'),
    path.resolve(process.cwd(), 'web', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

function resolveWebPublicFavicon(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const envDir = process.env.OMNIKERNEL_WEB_DIST_DIR?.trim();
  const candidates = [
    ...(envDir ? [path.resolve(envDir, 'favicon.svg')] : []),
    path.resolve(moduleDir, 'web-dist', 'favicon.svg'),
    path.resolve(moduleDir, '..', 'web', 'public', 'favicon.svg'),
    path.resolve(moduleDir, '../..', 'web', 'public', 'favicon.svg'),
    path.resolve(process.cwd(), 'web', 'public', 'favicon.svg'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return file;
    }
  }
  return null;
}

function isPrivateLanHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === '127.0.0.1' || lower === 'localhost' || lower === '::1') {
    return true;
  }
  if (lower.endsWith('.local')) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT
  }

  // Also check against host's own non-internal network interfaces
  try {
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      if (!list) continue;
      for (const net of list) {
        if (!net.internal && net.address.toLowerCase() === lower) {
          return true;
        }
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function isAllowedOriginHeader(
  originHeader: string | string[] | undefined,
  allowLanRemote: boolean,
): boolean {
  if (originHeader === undefined) {
    return true;
  }
  const rawOrigin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const trimmed = rawOrigin?.trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed === 'null') {
    return false;
  }

  if (
    trimmed === 'tauri://localhost' ||
    trimmed === 'https://tauri.localhost' ||
    trimmed === 'http://tauri.localhost'
  ) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') {
    return true;
  }

  if (allowLanRemote && isPrivateLanHostname(host)) {
    return true;
  }

  return false;
}

function detectLanIpv4Host(): string {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        candidates.push(net.address);
      }
    }
  }
  const rfc1918 = candidates.find(
    (ip) =>
      ip.startsWith('192.168.') ||
      ip.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(ip),
  );
  if (rfc1918) return rfc1918;
  const tailscale = candidates.find((ip) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip));
  if (tailscale) return tailscale;
  return candidates[0] || '127.0.0.1';
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpRequestError(413, 'Request body too large');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpRequestError(400, 'Invalid JSON body');
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  // Support top-level array bodies cleanly via wrapper key if ever sent
  return { _value: parsed };
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpRequestError(400, 'Malformed URL segment');
  }
}

function extractBearerToken(req: IncomingMessage): string {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

function isValidThemeMode(v: unknown): v is ThemeMode {
  return v === 'omarchy' || v === 'dark' || v === 'light';
}

function isValidUiMode(v: unknown): v is UiMode {
  return v === 'control' || v === 'visual';
}

function isValidPermissionMode(v: unknown): v is PermissionMode {
  return v === 'readonly' || v === 'workspace' || v === 'auto';
}

export function createDaemonServer(overrides: Partial<AppConfig> = {}) {
  const config = loadConfig(overrides);
  const token = ensureDaemonToken(config.dataDir, config.daemonToken);
  const db = new OmniDatabase(config.dataDir, config.workspaceDir);
  const streamBuffer = new StreamBuffer(2000);

  const emitEvent = (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ): void => {
    streamBuffer.push(sessionId, type, payload);
  };

  const sessionTree = new SessionTree(db, config.dataDir);
  const safetyGuard = new SafetyGuard(db, (event, approval) => {
    emitEvent(
      approval.session_id,
      event === 'requested' ? 'approval.requested' : 'approval.resolved',
      { approval },
    );
  });
  const piiRedactor = new PiiRedactor();
  const geneCatalog = new GeneCatalog(db);
  const gatewayPool = new GatewayPool(db, config);
  const coreExecutor = new CoreToolExecutor({ db, sessionTree, safetyGuard });
  const handoff = new HandoffManager({ db, sessionTree, gatewayPool });
  const orchestrator = new Orchestrator({ db, sessionTree, gatewayPool, emitEvent });
  const toolRegistry = new ToolRegistry({
    coreExecutor,
    geneCatalog,
    db,
    sessionTree,
    dataDir: config.dataDir,
    emitArtifact: (sessionId, artifact) => {
      emitEvent(sessionId, 'artifact.updated', { artifact });
    },
    handoffManager: handoff,
    orchestrator,
  });
  const agentLoop = new AgentLoop({
    config,
    db,
    sessionTree,
    toolRegistry,
    gatewayPool,
    piiRedactor,
    orchestrator,
    emitEvent,
  });

  const scriptSandbox = new ScriptSandbox();
  const hookManager = new HookManager(db, config.workspaceDir, { scriptSandbox });
  const worktreeManager = new WorktreeManager(db, config.dataDir, {
    onEvent: (sessionId, worktree) => {
      emitEvent(sessionId, 'worktree.updated', { worktree });
    },
  });
  const recipeEngine = new RecipeEngine({
    dataDir: config.dataDir,
    workspaceDir: config.workspaceDir,
    safetyGuard,
    gatewayPool,
  });
  const extensionManager = new ExtensionManager({
    dataDir: config.dataDir,
    workspaceDir: config.workspaceDir,
    toolRegistry,
    emitEvent,
  });

  const lspIdleRaw = process.env.OMNIKERNEL_LSP_IDLE_MS?.trim();
  const lspIdleMs =
    lspIdleRaw && Number.isFinite(Number(lspIdleRaw)) && Number(lspIdleRaw) > 0
      ? Number(lspIdleRaw)
      : undefined;
  const acpManager = new AcpManager(db);
  const lspManager = new LspManager({
    workspaceDir: config.workspaceDir,
    ...(lspIdleMs !== undefined ? { idleSleepMs: lspIdleMs } : {}),
  });
  const ragEngine = new LocalRagEngine(config.dataDir);

  toolRegistry.setRecipeEngine(recipeEngine);
  toolRegistry.setScriptSandbox(scriptSandbox);
  toolRegistry.setWorktreeManager(worktreeManager);
  toolRegistry.setExtensionManager(extensionManager);
  toolRegistry.setAcpManager(acpManager);
  toolRegistry.setLspManager(lspManager);
  toolRegistry.setRagEngine(ragEngine);

  agentLoop.setHookManager(hookManager);
  agentLoop.setExtensionHooks(extensionManager);

  function resolveWorkspaceDir(sessionId?: string): string {
    if (sessionId) {
      const sess = db.getSession(sessionId);
      if (sess) {
        const space = db.getSpace(sess.space_id);
        if (space?.workspace_path) {
          return space.workspace_path;
        }
      }
    }
    return db.getSpace('default-space')?.workspace_path || config.workspaceDir;
  }

  const omarchyWatcher = new OmarchyThemeWatcher(config.omarchyThemePath, (palette) => {
    emitEvent('*', 'theme.omarchy_updated', palette as unknown as Record<string, unknown>);
  });

  const pairingTokens = new Map<string, number>();

  function pruneExpiredPairingTokens(): void {
    const now = Date.now();
    for (const [tok, expiresAt] of pairingTokens.entries()) {
      if (expiresAt <= now) {
        pairingTokens.delete(tok);
      }
    }
    while (pairingTokens.size > MAX_PAIRING_TOKENS) {
      const oldestKey = pairingTokens.keys().next().value;
      if (!oldestKey) break;
      pairingTokens.delete(oldestKey);
    }
  }

  function isValidAuthToken(candidate: string): boolean {
    if (!candidate) return false;
    let matched = constantTimeEqual(candidate, token);
    const now = Date.now();
    for (const [pToken, expiresAt] of pairingTokens.entries()) {
      if (expiresAt > now && constantTimeEqual(candidate, pToken)) {
        matched = true;
      }
    }
    return matched;
  }

  function getAppSettings(): AppSettings {
    const stored = db.getSetting<Partial<AppSettings>>('settings', {});
    const gateways = gatewayPool.getGateways();
    const hasPlaygroundGw = gateways.some(
      (g) => g.enabled && g.baseUrl === PLAYGROUND_BASE_URL,
    );
    return {
      themeMode: isValidThemeMode(stored.themeMode) ? stored.themeMode : 'omarchy',
      uiMode: isValidUiMode(stored.uiMode) ? stored.uiMode : 'control',
      defaultPermissionMode: isValidPermissionMode(stored.defaultPermissionMode)
        ? stored.defaultPermissionMode
        : config.defaultPermissionMode,
      dailyBudgetUsd:
        typeof stored.dailyBudgetUsd === 'number' &&
        Number.isFinite(stored.dailyBudgetUsd) &&
        stored.dailyBudgetUsd >= 0
          ? stored.dailyBudgetUsd
          : config.dailyBudgetUsd,
      piiRedaction:
        typeof stored.piiRedaction === 'boolean' ? stored.piiRedaction : config.piiRedaction,
      telemetry: false as const,
      allowLanRemote:
        typeof stored.allowLanRemote === 'boolean'
          ? stored.allowLanRemote
          : config.allowLanRemote,
      localPlaygroundEnabled:
        typeof stored.localPlaygroundEnabled === 'boolean'
          ? stored.localPlaygroundEnabled && hasPlaygroundGw
          : hasPlaygroundGw,
      gateways,
      modelRouting: orchestrator.getModelRouting(),
    };
  }

  function saveAppSettings(patch: Record<string, unknown>): AppSettings {
    const current = db.getSetting<Partial<AppSettings>>('settings', {});
    const nextStored: Partial<AppSettings> = {
      ...current,
      telemetry: false as const,
    };

    if (isValidThemeMode(patch.themeMode)) {
      nextStored.themeMode = patch.themeMode;
    }
    if (isValidUiMode(patch.uiMode)) {
      nextStored.uiMode = patch.uiMode;
    }
    if (isValidPermissionMode(patch.defaultPermissionMode)) {
      nextStored.defaultPermissionMode = patch.defaultPermissionMode;
    }
    if (
      typeof patch.dailyBudgetUsd === 'number' &&
      Number.isFinite(patch.dailyBudgetUsd) &&
      patch.dailyBudgetUsd >= 0
    ) {
      nextStored.dailyBudgetUsd = patch.dailyBudgetUsd;
    }
    if (typeof patch.piiRedaction === 'boolean') {
      nextStored.piiRedaction = patch.piiRedaction;
    }
    if (typeof patch.allowLanRemote === 'boolean') {
      nextStored.allowLanRemote = patch.allowLanRemote;
    }
    if (typeof patch.localPlaygroundEnabled === 'boolean') {
      nextStored.localPlaygroundEnabled = patch.localPlaygroundEnabled;
    }

    db.setSetting('settings', nextStored);

    if (Array.isArray(patch.gateways)) {
      gatewayPool.saveGateways(patch.gateways as GatewayEndpoint[]);
    }
    if (patch.modelRouting && typeof patch.modelRouting === 'object') {
      orchestrator.saveModelRouting(patch.modelRouting as Partial<ModelRoutingConfig>);
    }

    return getAppSettings();
  }

  let boundPort = config.port;
  let boundHost = config.host;
  let isStarted = false;
  let isStopped = false;

  function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
    const rawOrigin = Array.isArray(req.headers.origin)
      ? req.headers.origin[0]
      : req.headers.origin;
    if (rawOrigin) {
      res.setHeader('Access-Control-Allow-Origin', rawOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
  }

  async function handleApiRoute(
    method: string,
    pathname: string,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const segments = pathname.split('/').filter(Boolean).map(decodeSegment);

    // GET /api/bootstrap
    if (method === 'GET' && pathname === '/api/bootstrap') {
      sendJson(res, 200, {
        spaces: db.listSpaces(),
        sessions: db.listSessions(),
        genes: geneCatalog.listGenes(),
        settings: getAppSettings(),
        omarchyPalette: omarchyWatcher.getCurrentPalette(),
        budget: agentLoop.getBudgetStatus(),
        coldStart: toolRegistry.getColdStartBreakdown(),
        approvals: safetyGuard.listPending(),
      });
      return;
    }

    // POST /api/spaces
    if (method === 'POST' && pathname === '/api/spaces') {
      const body = await readJsonBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const workspacePath =
        typeof body.workspacePath === 'string' ? body.workspacePath.trim() : '';
      if (!name || !workspacePath) {
        throw new HttpRequestError(400, 'Both name and workspacePath are required');
      }
      const space = db.createSpace({
        name,
        workspacePath,
        memoryBankMd: typeof body.memoryBankMd === 'string' ? body.memoryBankMd : undefined,
      });
      sendJson(res, 201, space);
      return;
    }

    // PATCH /api/spaces/:id
    if (method === 'PATCH' && segments.length === 3 && segments[1] === 'spaces') {
      const spaceId = segments[2];
      const body = await readJsonBody(req);
      const updated = db.updateSpace(spaceId, {
        ...(typeof body.name === 'string' ? { name: body.name.trim() } : {}),
        ...(typeof body.workspacePath === 'string'
          ? { workspacePath: body.workspacePath.trim() }
          : {}),
        ...(typeof body.memoryBankMd === 'string' ? { memoryBankMd: body.memoryBankMd } : {}),
      });
      if (!updated) {
        throw new HttpRequestError(404, `Space not found: ${spaceId}`);
      }
      sendJson(res, 200, updated);
      return;
    }

    // DELETE /api/spaces/:id
    if (method === 'DELETE' && segments.length === 3 && segments[1] === 'spaces') {
      const spaceId = segments[2];
      const result = db.deleteSpace(spaceId);
      if (!result.deleted) {
        throw new HttpRequestError(400, result.reason || `Unable to delete space: ${spaceId}`);
      }
      sendJson(res, 200, result);
      return;
    }

    // GET /api/spaces/:id/git-diff
    if (
      method === 'GET' &&
      segments.length === 4 &&
      segments[1] === 'spaces' &&
      segments[3] === 'git-diff'
    ) {
      const spaceId = segments[2];
      const space = db.getSpace(spaceId);
      if (!space) {
        throw new HttpRequestError(404, `Space not found: ${spaceId}`);
      }
      const diff = await getWorkspaceGitDiff(space.workspace_path);
      sendJson(res, 200, diff);
      return;
    }

    // POST /api/spaces/:id/git-revert
    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[1] === 'spaces' &&
      segments[3] === 'git-revert'
    ) {
      const spaceId = segments[2];
      const space = db.getSpace(spaceId);
      if (!space) {
        throw new HttpRequestError(404, `Space not found: ${spaceId}`);
      }
      const body = await readJsonBody(req);
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      if (!filePath) {
        throw new HttpRequestError(400, 'filePath is required');
      }
      try {
        const result = await revertWorkspaceGitFile(space.workspace_path, filePath);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof GitDiffError) {
          throw new HttpRequestError(err.status, err.message);
        }
        throw err;
      }
      return;
    }

    // GET /api/sessions
    if (method === 'GET' && pathname === '/api/sessions') {
      const spaceId = url.searchParams.get('spaceId') || undefined;
      sendJson(res, 200, { sessions: db.listSessions(spaceId) });
      return;
    }

    // POST /api/sessions
    if (method === 'POST' && pathname === '/api/sessions') {
      const body = await readJsonBody(req);
      const requestedSpaceId =
        typeof body.spaceId === 'string' && body.spaceId.trim()
          ? body.spaceId.trim()
          : db.listSpaces()[0]?.id || 'default-space';
      const space = db.getSpace(requestedSpaceId);
      if (!space) {
        throw new HttpRequestError(404, `Space not found: ${requestedSpaceId}`);
      }
      const title =
        typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'New Session';
      const settings = getAppSettings();
      const session = db.createSession({
        spaceId: requestedSpaceId,
        title,
        uiMode: isValidUiMode(body.uiMode) ? body.uiMode : settings.uiMode,
        permissionMode: isValidPermissionMode(body.permissionMode)
          ? body.permissionMode
          : settings.defaultPermissionMode,
        modelId:
          body.modelId === null
            ? null
            : typeof body.modelId === 'string' && body.modelId.trim()
              ? body.modelId.trim()
              : null,
      });
      sendJson(res, 201, session);
      return;
    }

    // /api/sessions/:id/...
    if (segments.length >= 3 && segments[1] === 'sessions') {
      const sessionId = segments[2];

      // DELETE /api/sessions/:id
      if (method === 'DELETE' && segments.length === 3) {
        if (agentLoop.isRunning(sessionId)) {
          agentLoop.abortRun(sessionId);
        }
        const result = db.deleteSession(sessionId);
        if (!result.deleted) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, result);
        return;
      }

      // PATCH /api/sessions/:id
      if (method === 'PATCH' && segments.length === 3) {
        const body = await readJsonBody(req);
        const updated = db.updateSession(sessionId, {
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.status === 'string'
            ? { status: body.status as 'idle' | 'running' | 'awaiting_approval' | 'completed' | 'error' }
            : {}),
          ...(body.active_leaf_id !== undefined
            ? {
                active_leaf_id:
                  typeof body.active_leaf_id === 'string' ? body.active_leaf_id : null,
              }
            : {}),
          ...(isValidUiMode(body.ui_mode) ? { ui_mode: body.ui_mode } : {}),
          ...(isValidUiMode(body.uiMode) ? { ui_mode: body.uiMode } : {}),
          ...(isValidPermissionMode(body.permission_mode)
            ? { permission_mode: body.permission_mode }
            : {}),
          ...(isValidPermissionMode(body.permissionMode)
            ? { permission_mode: body.permissionMode }
            : {}),
          ...(body.model_id !== undefined
            ? { model_id: typeof body.model_id === 'string' ? body.model_id : null }
            : body.modelId !== undefined
              ? { model_id: typeof body.modelId === 'string' ? body.modelId : null }
              : {}),
        });
        if (!updated) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, updated);
        return;
      }

      // GET /api/sessions/:id/tree
      if (method === 'GET' && segments.length === 4 && segments[3] === 'tree') {
        const tree = sessionTree.getSessionTree(sessionId);
        const checkpoints = db.listCheckpoints(sessionId);
        sendJson(res, 200, {
          sessionId: tree.sessionId,
          activeLeafId: tree.activeLeafId,
          nodes: tree.nodes,
          checkpoints,
        });
        return;
      }

      // POST /api/sessions/:id/fork
      if (method === 'POST' && segments.length === 4 && segments[3] === 'fork') {
        const body = await readJsonBody(req);
        const fromMessageId =
          typeof body.fromMessageId === 'string' ? body.fromMessageId.trim() : '';
        if (!fromMessageId) {
          throw new HttpRequestError(400, 'fromMessageId is required');
        }
        const branchLabel =
          typeof body.branchLabel === 'string' ? body.branchLabel : undefined;
        const result = sessionTree.forkSession(sessionId, fromMessageId, branchLabel);
        sendJson(res, 200, result);
        return;
      }

      // POST /api/sessions/:id/select-leaf
      if (method === 'POST' && segments.length === 4 && segments[3] === 'select-leaf') {
        const body = await readJsonBody(req);
        const leafId = typeof body.leafId === 'string' ? body.leafId.trim() : '';
        if (!leafId) {
          throw new HttpRequestError(400, 'leafId is required');
        }
        const updated = sessionTree.selectLeaf(sessionId, leafId);
        sendJson(res, 200, updated);
        return;
      }

      // DELETE /api/sessions/:id/nodes/:nodeId
      if (method === 'DELETE' && segments.length === 5 && segments[3] === 'nodes') {
        const nodeId = segments[4];
        const result = sessionTree.pruneSubtree(sessionId, nodeId);
        sendJson(res, 200, result);
        return;
      }

      // POST /api/sessions/:id/send
      if (method === 'POST' && segments.length === 4 && segments[3] === 'send') {
        const body = await readJsonBody(req);
        const content = typeof body.content === 'string' ? body.content : '';
        const attachments = Array.isArray(body.attachments)
          ? (body.attachments as AttachmentInput[]).filter(
              (a) => a && typeof a.name === 'string' && typeof a.mimeType === 'string',
            )
          : undefined;
        if (!content.trim() && (!attachments || attachments.length === 0)) {
          throw new HttpRequestError(400, 'content or attachments is required');
        }

        const effectiveContent = content.trim()
          ? content
          : `请结合附件进行分析：${attachments!.map((a) => a.name).join(', ')}`;
        const trimmedContent = effectiveContent.trim();

        if (trimmedContent === '/reload' || trimmedContent.startsWith('/reload ')) {
          const sess = db.getSession(sessionId);
          if (!sess) {
            throw new HttpRequestError(404, `Session not found: ${sessionId}`);
          }
          const workspaceDir = resolveWorkspaceDir(sessionId);
          const extensions = await extensionManager.reload({ sessionId, workspaceDir });
          const summary =
            extensions.length > 0
              ? extensions
                  .map((e) => `${e.name}${e.error ? ` (error: ${e.error})` : ''}`)
                  .join(', ')
              : 'none';
          const summaryText = `Reloaded ${extensions.length} extension(s): ${summary}`;
          const noteMsg = sessionTree.appendMessage({
            sessionId,
            role: 'system_note',
            branchLabel: 'reload',
            content: summaryText,
          });
          emitEvent(sessionId, 'run.finished', {
            sessionId,
            status: sess.status === 'running' ? 'running' : 'idle',
            reloaded: true,
          });
          sendJson(res, 200, {
            accepted: true,
            mode: 'normal',
            reloaded: true,
            extensions,
            message: noteMsg,
          });
          return;
        }

        if (trimmedContent.startsWith('/')) {
          const spaceIdx = trimmedContent.indexOf(' ');
          const cmdName = (spaceIdx === -1 ? trimmedContent : trimmedContent.slice(0, spaceIdx))
            .slice(1)
            .toLowerCase();
          const argsText = spaceIdx === -1 ? '' : trimmedContent.slice(spaceIdx + 1).trim();
          const sess = db.getSession(sessionId);
          if (!sess) {
            throw new HttpRequestError(404, `Session not found: ${sessionId}`);
          }

          if (cmdName === 'help') {
            const helpMsg = sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: 'help',
              content:
                '可用斜杠命令：`/plan <目标>` 生成可批注计划 · `/fork [分支名]` 从当前节点分叉 · `/review` 异构交叉审查 · `/clear` 从根重启洁净支路（保留原分支） · `/reload` 热重载 TS 扩展',
            });
            sendJson(res, 200, { accepted: true, mode: 'normal', command: 'help', message: helpMsg });
            return;
          }

          if (cmdName === 'clear') {
            const updated = db.updateSession(sessionId, { active_leaf_id: null, status: 'idle' });
            emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', cleared: true });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: 'clear',
              session: updated,
            });
            return;
          }

          if (cmdName === 'fork') {
            const leafId = sess.active_leaf_id;
            if (!leafId) {
              throw new HttpRequestError(400, '当前会话暂无消息节点可分叉');
            }
            const forked = sessionTree.forkSession(
              sessionId,
              leafId,
              argsText || `fork-${Date.now().toString(36).slice(-4)}`,
            );
            emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', forked: true });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: 'fork',
              fork: forked,
              message: forked.branchNode,
            });
            return;
          }

          if (cmdName === 'plan') {
            const goal = argsText || sess.title || '制定当前任务执行计划';
            const plan = await orchestrator.proposePlan(sessionId, goal);
            sendJson(res, 200, { accepted: true, mode: 'normal', command: 'plan', plan });
            return;
          }

          if (cmdName === 'review') {
            const review = await orchestrator.runCrossReview(sessionId);
            const reviewMsg = sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: 'review',
              content: `异构交叉审查 (${review.reviewerModelId}) [${review.verdict}]：${review.summary}`,
            });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: 'review',
              review,
              message: reviewMsg,
            });
            return;
          }

          const workspaceDir = resolveWorkspaceDir(sessionId);
          const cmdRes = await extensionManager.runCommand(cmdName, argsText, {
            sessionId,
            workspaceDir,
          });
          if (cmdRes.found) {
            const outText = cmdRes.error
              ? `/${cmdName} error: ${cmdRes.error}`
              : cmdRes.output || `Command /${cmdName} completed`;
            const noteMsg = sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: cmdName,
              content: outText,
            });
            emitEvent(sessionId, 'run.finished', {
              sessionId,
              status: sess.status === 'running' ? 'running' : 'idle',
            });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: cmdName,
              output: outText,
              message: noteMsg,
            });
            return;
          }
        }
        const mode: SendMode =
          body.mode === 'inject' || body.mode === 'queue' || body.mode === 'normal'
            ? body.mode
            : 'normal';
        const roleOverride =
          typeof body.roleOverride === 'string' ? (body.roleOverride as ModelRole) : undefined;
        const modelOverride =
          typeof body.modelOverride === 'string' ? body.modelOverride : undefined;
        const piiRedaction =
          typeof body.piiRedaction === 'boolean' ? body.piiRedaction : undefined;

        const result = await agentLoop.sendMessage({
          sessionId,
          content: effectiveContent,
          mode,
          roleOverride,
          modelOverride,
          piiRedaction,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        });

        if (!result.accepted) {
          const status =
            result.error === 'DAILY_BUDGET_EXCEEDED'
              ? 402
              : result.error?.includes('not found')
                ? 404
                : 400;
          sendJson(res, status, result);
          return;
        }

        sendJson(res, 200, result);
        return;
      }

      // GET /api/sessions/:id/queue
      if (method === 'GET' && segments.length === 4 && segments[3] === 'queue') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, agentLoop.getQueueState(sessionId));
        return;
      }

      // DELETE /api/sessions/:id/queue/:itemId
      if (method === 'DELETE' && segments.length === 5 && segments[3] === 'queue') {
        const itemId = segments[4];
        sendJson(res, 200, { ok: agentLoop.cancelQueued(sessionId, itemId) });
        return;
      }

      // POST /api/sessions/:id/abort
      if (method === 'POST' && segments.length === 4 && segments[3] === 'abort') {
        sendJson(res, 200, { aborted: agentLoop.abortRun(sessionId) });
        return;
      }

      // GET /api/sessions/:id/plans
      if (method === 'GET' && segments.length === 4 && segments[3] === 'plans') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, { plans: orchestrator.getSessionPlans(sessionId) });
        return;
      }

      // POST /api/sessions/:id/plan
      if (method === 'POST' && segments.length === 4 && segments[3] === 'plan') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        const body = await readJsonBody(req);
        const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
        if (!goal) {
          throw new HttpRequestError(400, 'goal is required');
        }
        const modelOverride =
          typeof body.modelOverride === 'string' ? body.modelOverride : undefined;
        const plan = await orchestrator.proposePlan(sessionId, goal, modelOverride);
        sendJson(res, 200, plan);
        return;
      }

      // POST /api/sessions/:id/plan/annotate
      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[3] === 'plan' &&
        segments[4] === 'annotate'
      ) {
        const body = await readJsonBody(req);
        const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
        const stepId = typeof body.stepId === 'string' ? body.stepId.trim() : String(body.stepId ?? '');
        const note = typeof body.note === 'string' ? body.note : '';
        if (!planId || !stepId) {
          throw new HttpRequestError(400, 'planId and stepId are required');
        }
        const plan = orchestrator.annotatePlanStep(sessionId, planId, stepId, note);
        sendJson(res, 200, plan);
        return;
      }

      // POST /api/sessions/:id/plan/approve
      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[3] === 'plan' &&
        segments[4] === 'approve'
      ) {
        const body = await readJsonBody(req);
        const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
        if (!planId) {
          throw new HttpRequestError(400, 'planId is required');
        }
        const mode: 'execute' | 'revise' = body.mode === 'revise' ? 'revise' : 'execute';
        const plan = await orchestrator.approvePlan(sessionId, planId, mode);
        sendJson(res, 200, plan);
        return;
      }

      // POST /api/sessions/:id/handoff/draft
      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[3] === 'handoff' &&
        segments[4] === 'draft'
      ) {
        const body = await readJsonBody(req);
        const target =
          typeof body.suggestedTargetModelId === 'string'
            ? body.suggestedTargetModelId
            : undefined;
        const draft = await handoff.draftHandoff(sessionId, target);
        sendJson(res, 200, draft);
        return;
      }

      // POST /api/sessions/:id/handoff/commit
      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[3] === 'handoff' &&
        segments[4] === 'commit'
      ) {
        const body = await readJsonBody(req);
        const markdown = typeof body.markdown === 'string' ? body.markdown : '';
        if (!markdown.trim()) {
          throw new HttpRequestError(400, 'markdown is required');
        }
        const committed = handoff.commitHandoff({
          sourceSessionId: sessionId,
          markdown,
          targetModelId:
            typeof body.targetModelId === 'string' ? body.targetModelId : undefined,
          targetSpaceId:
            typeof body.targetSpaceId === 'string' ? body.targetSpaceId : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
        });
        sendJson(res, 201, committed);
        return;
      }

      // POST /api/sessions/:id/review
      if (method === 'POST' && segments.length === 4 && segments[3] === 'review') {
        const body = await readJsonBody(req);
        const reviewerModelId =
          typeof body.reviewerModelId === 'string' ? body.reviewerModelId : undefined;
        const review = await orchestrator.runCrossReview(sessionId, reviewerModelId);
        sendJson(res, 200, review);
        return;
      }

      // GET /api/sessions/:id/checkpoints
      if (method === 'GET' && segments.length === 4 && segments[3] === 'checkpoints') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, { checkpoints: db.listCheckpoints(sessionId) });
        return;
      }

      // GET /api/sessions/:id/artifacts
      if (method === 'GET' && segments.length === 4 && segments[3] === 'artifacts') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        sendJson(res, 200, { artifacts: db.listArtifacts(sessionId) });
        return;
      }

      // POST /api/sessions/:id/artifacts
      if (method === 'POST' && segments.length === 4 && segments[3] === 'artifacts') {
        if (!db.getSession(sessionId)) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        const body = await readJsonBody(req);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const html = typeof body.html === 'string' ? body.html : '';
        if (!title || !html) {
          throw new HttpRequestError(400, 'Both title and html are required');
        }
        const rawCat = typeof body.category === 'string' ? body.category.trim() : 'web';
        const category: ArtifactCategory = VALID_ARTIFACT_CATEGORIES.has(
          rawCat as ArtifactCategory,
        )
          ? (rawCat as ArtifactCategory)
          : 'web';

        const existing = db.listArtifacts(sessionId);
        const stepIndex = existing.length + 1;
        const artifactId = `art_${crypto.randomUUID().slice(0, 10)}`;
        const artifactsDir = path.join(config.dataDir, 'artifacts', sessionId);
        await fs.promises.mkdir(artifactsDir, { recursive: true });
        const entryFile = path.join(artifactsDir, `${artifactId}.html`);
        await fs.promises.writeFile(entryFile, html, 'utf8');

        const artifact = db.createArtifact({
          id: artifactId,
          session_id: sessionId,
          title,
          category,
          entry_file: entryFile,
          step_index: stepIndex,
          step_caption:
            typeof body.stepCaption === 'string' && body.stepCaption.trim()
              ? body.stepCaption.trim()
              : `Step ${stepIndex}: ${title}`,
          snapshot_path: null,
        });

        emitEvent(sessionId, 'artifact.updated', { artifact });
        sendJson(res, 201, artifact);
        return;
      }
    }

    // POST /api/arena/run
    if (method === 'POST' && pathname === '/api/arena/run') {
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      const modelIds = Array.isArray(body.modelIds)
        ? body.modelIds.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : [];
      if (!prompt.trim() || modelIds.length === 0) {
        throw new HttpRequestError(400, 'prompt and non-empty modelIds are required');
      }
      const arenaReq: ArenaRunRequest = {
        prompt,
        modelIds,
        blind: Boolean(body.blind),
        ...(typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
          ? { judgeModelId: body.judgeModelId.trim() }
          : {}),
        ...(typeof body.sessionId === 'string' && body.sessionId.trim()
          ? { sessionId: body.sessionId.trim() }
          : {}),
        ...(typeof body.systemPrompt === 'string' && body.systemPrompt.trim()
          ? { systemPrompt: body.systemPrompt }
          : {}),
      };
      const result = await orchestrator.runArena(arenaReq);
      sendJson(res, 200, result);
      return;
    }

    // GET /api/approvals
    if (method === 'GET' && pathname === '/api/approvals') {
      const sessionId = url.searchParams.get('sessionId') || undefined;
      const statusParam = url.searchParams.get('status') || undefined;
      const status: ApprovalStatus | undefined =
        statusParam === 'pending' || statusParam === 'approved' || statusParam === 'rejected'
          ? statusParam
          : undefined;
      sendJson(res, 200, { approvals: db.listApprovals(sessionId, status) });
      return;
    }

    // POST /api/approvals/:id/decide
    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[1] === 'approvals' &&
      segments[3] === 'decide'
    ) {
      const approvalId = segments[2];
      const body = await readJsonBody(req);
      const decision = body.decision;
      if (decision !== 'approved' && decision !== 'rejected') {
        throw new HttpRequestError(400, "decision must be 'approved' or 'rejected'");
      }
      const note = typeof body.note === 'string' ? body.note : undefined;
      const updated = safetyGuard.decideApproval(approvalId, decision, note);
      sendJson(res, 200, updated);
      return;
    }

    // POST /api/checkpoints/:id/undo
    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[1] === 'checkpoints' &&
      segments[3] === 'undo'
    ) {
      const checkpointId = segments[2];
      const result = sessionTree.undoCheckpoint(checkpointId);
      sendJson(res, 200, result);
      return;
    }

    // POST /api/artifacts/:id/snapshot
    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[1] === 'artifacts' &&
      segments[3] === 'snapshot'
    ) {
      const artifactId = segments[2];
      const artifact = db.getArtifact(artifactId);
      if (!artifact) {
        throw new HttpRequestError(404, `Artifact not found: ${artifactId}`);
      }

      const connectHost =
        boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
      const targetUrl =
        boundPort > 0
          ? `http://${connectHost}:${boundPort}/sandbox/${encodeURIComponent(artifact.id)}?token=${encodeURIComponent(token)}`
          : pathToFileURL(path.resolve(artifact.entry_file)).href;

      const shot = await captureScreenshot({
        url: targetUrl,
        outputDir: path.join(config.dataDir, 'snapshots'),
        title: artifact.title,
        timeoutMs: 8000,
      });

      const updated = db.updateArtifactSnapshot(artifact.id, shot.filePath) ?? artifact;
      emitEvent(updated.session_id, 'artifact.updated', { artifact: updated });
      sendJson(res, 200, { artifact: updated, snapshot: shot });
      return;
    }

    // GET /api/gateways
    if (method === 'GET' && pathname === '/api/gateways') {
      sendJson(res, 200, { gateways: gatewayPool.getGateways() });
      return;
    }

    // PUT /api/gateways
    if (method === 'PUT' && pathname === '/api/gateways') {
      const body = await readJsonBody(req);
      const list = Array.isArray(body._value)
        ? body._value
        : Array.isArray(body.gateways)
          ? body.gateways
          : null;
      if (!list) {
        throw new HttpRequestError(400, 'gateways array is required');
      }
      const saved = gatewayPool.saveGateways(list as GatewayEndpoint[]);
      sendJson(res, 200, { gateways: saved });
      return;
    }

    // GET /api/gateways/models
    if (method === 'GET' && pathname === '/api/gateways/models') {
      const probed = await gatewayPool.probeModels();
      const modelNames = Array.from(new Set(probed.models.map((m) => m.id)));
      sendJson(res, 200, {
        endpoints: probed.endpoints,
        models: modelNames,
        probedModels: probed.models,
      });
      return;
    }

    // POST /api/gateways/discover
    if (method === 'POST' && pathname === '/api/gateways/discover') {
      const body = await readJsonBody(req);
      const autoAssign = body.autoAssign !== false;
      const discovered = await gatewayPool.discoverLocalGateways();
      const modelNames = Array.from(new Set(discovered.models.map((m) => m.id)));

      let routing = orchestrator.getModelRouting();
      if (autoAssign && discovered.models.length > 0) {
        const first = discovered.models[0];
        const second = discovered.models[1] ?? first;
        const patch: Partial<ModelRoutingConfig> = {};
        if (!routing.chat.modelId) patch.chat = { gatewayId: first.gatewayId, modelId: first.id };
        if (!routing.planner.modelId) patch.planner = { gatewayId: first.gatewayId, modelId: first.id };
        if (!routing.executor.modelId) patch.executor = { gatewayId: first.gatewayId, modelId: first.id };
        if (!routing.reviewer.modelId) patch.reviewer = { gatewayId: second.gatewayId, modelId: second.id };
        if (!routing.judge.modelId) patch.judge = { gatewayId: second.gatewayId, modelId: second.id };
        if (Object.keys(patch).length > 0) {
          routing = orchestrator.saveModelRouting(patch);
        }
      }

      sendJson(res, 200, {
        endpoints: discovered.endpoints,
        models: modelNames,
        probedModels: discovered.models,
        discoveredProviders: discovered.discoveredProviders,
        routing,
      });
      return;
    }

    // POST /api/gateways/playground
    if (method === 'POST' && pathname === '/api/gateways/playground') {
      const body = await readJsonBody(req);
      const enabled = body.enabled !== false;
      const current = gatewayPool.getGateways();
      const withoutPg = current.filter((g) => g.baseUrl !== PLAYGROUND_BASE_URL);
      let nextGateways = withoutPg;

      if (enabled) {
        nextGateways = [
          ...withoutPg,
          {
            id: 'local-playground',
            name: 'Local Interactive Playground (0 Cost Demo)',
            baseUrl: PLAYGROUND_BASE_URL,
            apiKeys: ['playground'],
            enabled: true,
            models: [...PLAYGROUND_MODELS],
            latencyMs: 1,
          },
        ];
      }

      const savedGateways = gatewayPool.saveGateways(nextGateways);
      const routing = orchestrator.getModelRouting();
      if (enabled) {
        const patch: Partial<ModelRoutingConfig> = {};
        for (const role of [
          'chat',
          'planner',
          'executor',
          'reviewer',
          'visionHelper',
          'reasoningHelper',
          'judge',
        ] as ModelRole[]) {
          if (!routing[role]?.modelId) {
            patch[role] = {
              gatewayId: 'local-playground',
              modelId:
                role === 'judge'
                  ? 'omnikernel-playground-judge'
                  : role === 'executor'
                    ? 'omnikernel-playground-fast'
                    : 'omnikernel-playground',
            };
          }
        }
        if (Object.keys(patch).length > 0) {
          orchestrator.saveModelRouting(patch);
        }
      } else {
        const patch: Partial<ModelRoutingConfig> = {};
        for (const role of [
          'chat',
          'planner',
          'executor',
          'reviewer',
          'visionHelper',
          'reasoningHelper',
          'judge',
        ] as ModelRole[]) {
          if (routing[role]?.gatewayId === 'local-playground') {
            patch[role] = { gatewayId: 'default-8317', modelId: '' };
          }
        }
        if (Object.keys(patch).length > 0) {
          orchestrator.saveModelRouting(patch);
        }
      }

      const savedSettings = saveAppSettings({ localPlaygroundEnabled: enabled });
      sendJson(res, 200, {
        enabled,
        gateways: savedGateways,
        settings: savedSettings,
      });
      return;
    }

    // GET /api/logs
    if (method === 'GET' && pathname === '/api/logs') {
      const rawLines = Number(url.searchParams.get('lines') ?? '120');
      const maxLines = Number.isFinite(rawLines) && rawLines > 0 ? Math.min(rawLines, 500) : 120;
      const logPath = path.join(config.dataDir, 'daemon.log');
      if (!fs.existsSync(logPath)) {
        sendJson(res, 200, { logPath, lines: [] });
        return;
      }
      const text = fs.readFileSync(logPath, 'utf8');
      const allLines = text.split(/\r?\n/).filter(Boolean);
      sendJson(res, 200, {
        logPath,
        lines: allLines.slice(-maxLines),
      });
      return;
    }

    // GET /api/routing
    if (method === 'GET' && pathname === '/api/routing') {
      sendJson(res, 200, orchestrator.getModelRouting());
      return;
    }

    // PUT /api/routing
    if (method === 'PUT' && pathname === '/api/routing') {
      const body = await readJsonBody(req);
      const patch =
        body.modelRouting && typeof body.modelRouting === 'object'
          ? (body.modelRouting as Partial<ModelRoutingConfig>)
          : body.routing && typeof body.routing === 'object'
            ? (body.routing as Partial<ModelRoutingConfig>)
            : (body as Partial<ModelRoutingConfig>);
      const saved = orchestrator.saveModelRouting(patch);
      sendJson(res, 200, saved);
      return;
    }

    // GET /api/settings
    if (method === 'GET' && pathname === '/api/settings') {
      sendJson(res, 200, getAppSettings());
      return;
    }

    // PUT /api/settings
    if (method === 'PUT' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const patch =
        body.settings && typeof body.settings === 'object'
          ? (body.settings as Record<string, unknown>)
          : body;
      const saved = saveAppSettings(patch);
      sendJson(res, 200, saved);
      return;
    }

    // GET /api/genes
    if (method === 'GET' && pathname === '/api/genes') {
      sendJson(res, 200, { genes: geneCatalog.listGenes() });
      return;
    }

    // PATCH /api/genes/:id
    if (method === 'PATCH' && segments.length === 3 && segments[1] === 'genes') {
      const geneId = segments[2];
      const body = await readJsonBody(req);
      let gene = geneCatalog.getGene(geneId);
      if (!gene) {
        throw new HttpRequestError(404, `Gene not found: ${geneId}`);
      }
      if (typeof body.enabled === 'boolean') {
        gene = geneCatalog.setGeneEnabled(geneId, body.enabled) ?? gene;
      }
      if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
        gene = geneCatalog.updateGeneConfig(geneId, body.config as Record<string, unknown>) ?? gene;
      }
      sendJson(res, 200, gene);
      return;
    }

    // GET /api/metrics/cold-start
    if (method === 'GET' && pathname === '/api/metrics/cold-start') {
      sendJson(res, 200, toolRegistry.getColdStartBreakdown());
      return;
    }

    // GET /api/mobile/pairing
    if (method === 'GET' && pathname === '/api/mobile/pairing') {
      pruneExpiredPairingTokens();
      const pairingToken = crypto.randomBytes(32).toString('hex');
      pairingTokens.set(pairingToken, Date.now() + PAIRING_TOKEN_TTL_MS);

      const lanHost = detectLanIpv4Host();
      const port = boundPort > 0 ? boundPort : config.port;
      const settings = getAppSettings();
      const pairingUrl = `http://${lanHost}:${port}/mobile?token=${encodeURIComponent(pairingToken)}`;

      sendJson(res, 200, {
        url: pairingUrl,
        lanHost,
        port,
        pairingToken,
        allowedLan: settings.allowLanRemote,
      });
      return;
    }

    // --- Phase 2: Worktrees, Extensions (/reload), 3-Layer Hooks, YAML Recipes, Script Mode ---

    // GET /api/worktrees
    if (method === 'GET' && pathname === '/api/worktrees') {
      const sessionId = url.searchParams.get('sessionId') || undefined;
      sendJson(res, 200, {
        worktrees: worktreeManager.listWorktrees(sessionId),
        diskStats: worktreeManager.getDiskStats(),
      });
      return;
    }

    // POST /api/worktrees
    if (method === 'POST' && pathname === '/api/worktrees') {
      const body = await readJsonBody(req);
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : 'default-session';
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : resolveWorkspaceDir(sessionId);
      const worktree = await worktreeManager.createWorktree({
        sessionId,
        workspaceDir,
        ...(typeof body.baseBranch === 'string' && body.baseBranch.trim()
          ? { baseBranch: body.baseBranch.trim() }
          : {}),
        ...(typeof body.branchName === 'string' && body.branchName.trim()
          ? { branchName: body.branchName.trim() }
          : {}),
        ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
        ...(typeof body.copyEnv === 'boolean' ? { copyEnv: body.copyEnv } : {}),
        ...(typeof body.linkNodeModules === 'boolean'
          ? { linkNodeModules: body.linkNodeModules }
          : {}),
      });
      sendJson(res, 201, worktree);
      return;
    }

    // POST /api/worktrees/gc
    if (method === 'POST' && pathname === '/api/worktrees/gc') {
      const body = await readJsonBody(req);
      const ttlMs =
        typeof body.ttlMs === 'number'
          ? body.ttlMs
          : typeof body.maxAgeMs === 'number'
            ? body.maxAgeMs
            : undefined;
      const maxTotalBytes =
        typeof body.maxTotalBytes === 'number'
          ? body.maxTotalBytes
          : typeof body.maxDiskBytes === 'number'
            ? body.maxDiskBytes
            : undefined;
      const maxWorktrees =
        typeof body.maxWorktrees === 'number' ? body.maxWorktrees : undefined;
      const forceAllIdle =
        typeof body.forceAllIdle === 'boolean' ? body.forceAllIdle : undefined;
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : resolveWorkspaceDir(sessionId);

      const gcResult = await worktreeManager.gcWorktrees({
        ttlMs,
        maxTotalBytes,
        maxWorktrees,
        forceAllIdle,
        workspaceDir,
      });

      sendJson(res, 200, {
        prunedIds: gcResult.pruned.map((p) => p.id),
        pruned: gcResult.pruned,
        reclaimedBytes: gcResult.freedBytes,
        freedBytes: gcResult.freedBytes,
        remaining: gcResult.remaining,
      });
      return;
    }

    // DELETE /api/worktrees/:id
    if (method === 'DELETE' && segments.length === 3 && segments[1] === 'worktrees') {
      const worktreeId = segments[2];
      const workspaceDir = url.searchParams.get('workspaceDir') || resolveWorkspaceDir();
      const removed = await worktreeManager.removeWorktree(worktreeId, { workspaceDir });
      sendJson(res, 200, { removed });
      return;
    }

    // GET /api/extensions
    if (method === 'GET' && pathname === '/api/extensions') {
      sendJson(res, 200, { extensions: extensionManager.listExtensions() });
      return;
    }

    // POST /api/extensions/reload
    if (method === 'POST' && pathname === '/api/extensions/reload') {
      const body = await readJsonBody(req);
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : sessionId
            ? resolveWorkspaceDir(sessionId)
            : undefined;
      const extensions = await extensionManager.reload({
        ...(sessionId ? { sessionId } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
      });
      const toolsCount = extensions.reduce((sum, ext) => sum + ext.toolsRegistered.length, 0);
      sendJson(res, 200, {
        extensions,
        reloadedAt: Date.now(),
        toolsCount,
      });
      return;
    }

    // GET /api/extensions/guide
    if (method === 'GET' && pathname === '/api/extensions/guide') {
      sendJson(res, 200, { markdown: extensionManager.getExtensionGuide() });
      return;
    }

    // GET /api/hooks
    if (method === 'GET' && pathname === '/api/hooks') {
      const sessionId = url.searchParams.get('sessionId') || undefined;
      const workspaceDir = url.searchParams.get('workspaceDir') || resolveWorkspaceDir(sessionId);
      sendJson(res, 200, { hooks: hookManager.listHooks(workspaceDir) });
      return;
    }

    // PUT /api/hooks
    if (method === 'PUT' && pathname === '/api/hooks') {
      const body = await readJsonBody(req);
      const list = Array.isArray(body._value)
        ? body._value
        : Array.isArray(body.hooks)
          ? body.hooks
          : null;
      if (!list) {
        throw new HttpRequestError(400, 'hooks array is required');
      }
      const saved = hookManager.saveHooks(list as HookDefinition[]);
      sendJson(res, 200, { hooks: saved });
      return;
    }

    // GET /api/recipes
    if (method === 'GET' && pathname === '/api/recipes') {
      const sessionId = url.searchParams.get('sessionId') || undefined;
      const workspaceDir = url.searchParams.get('workspaceDir') || resolveWorkspaceDir(sessionId);
      sendJson(res, 200, { recipes: recipeEngine.listRecipes(workspaceDir) });
      return;
    }

    // POST /api/recipes/run
    if (method === 'POST' && pathname === '/api/recipes/run') {
      const body = await readJsonBody(req);
      const recipeId = typeof body.recipeId === 'string' ? body.recipeId.trim() : '';
      if (!recipeId) {
        throw new HttpRequestError(400, 'recipeId is required');
      }
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : resolveWorkspaceDir(sessionId);
      const session = sessionId ? db.getSession(sessionId) : undefined;
      const permissionMode = isValidPermissionMode(body.permissionMode)
        ? body.permissionMode
        : session?.permission_mode ?? getAppSettings().defaultPermissionMode;
      const params =
        body.params && typeof body.params === 'object' && !Array.isArray(body.params)
          ? Object.fromEntries(
              Object.entries(body.params as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
            )
          : undefined;

      const result = await recipeEngine.runRecipe({
        recipeId,
        params,
        sessionId,
        permissionMode,
        workspaceDir,
      });
      sendJson(res, 200, result);
      return;
    }

    // POST /api/script-mode/run
    if (method === 'POST' && pathname === '/api/script-mode/run') {
      const body = await readJsonBody(req);
      const code = typeof body.code === 'string' ? body.code : '';
      if (!code.trim()) {
        throw new HttpRequestError(400, 'code is required');
      }
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : 'default-session';
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : resolveWorkspaceDir(sessionId);
      const session = db.getSession(sessionId);
      const permissionMode = session?.permission_mode ?? getAppSettings().defaultPermissionMode;

      const makeBridgeTool =
        (name: string) => async (toolArgs: Record<string, unknown>) => {
          const toolRes = await coreExecutor.execute(
            {
              id: `script_${name}_${Date.now()}`,
              name,
              arguments: toolArgs && typeof toolArgs === 'object' ? toolArgs : {},
            },
            {
              sessionId,
              workspaceDir,
              permissionMode,
            },
          );
          if (!toolRes.ok) {
            throw new Error(toolRes.error || `${name} failed`);
          }
          return toolRes.output;
        };

      const toolsBridge = {
        read_file: makeBridgeTool('read_file'),
        write_file: makeBridgeTool('write_file'),
        edit_file: makeBridgeTool('edit_file'),
        run_shell: makeBridgeTool('run_shell'),
      };

      const allowedTools = Array.isArray(body.allowedTools)
        ? body.allowedTools.filter((t): t is string => typeof t === 'string')
        : undefined;
      const timeoutMs =
        typeof body.timeoutMs === 'number' && body.timeoutMs > 0 ? body.timeoutMs : undefined;
      const maxToolCalls =
        typeof body.maxToolCalls === 'number' && body.maxToolCalls > 0
          ? body.maxToolCalls
          : undefined;

      const result = await scriptSandbox.runScript({
        code,
        toolsBridge,
        allowedTools,
        timeoutMs,
        maxToolCalls,
      });
      sendJson(res, 200, result);
      return;
    }

    // --- Phase 3: ACP External Workers, On-Demand LSP, Transparent Local RAG ---

    // GET /api/acp/workers
    if (method === 'GET' && pathname === '/api/acp/workers') {
      sendJson(res, 200, { workers: acpManager.listWorkers() });
      return;
    }

    // POST /api/acp/workers
    if (method === 'POST' && pathname === '/api/acp/workers') {
      const body = await readJsonBody(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!name || !command) {
        throw new HttpRequestError(400, 'Both name and command are required');
      }
      const worker = acpManager.registerWorker({
        ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
        name,
        ...(typeof body.provider === 'string' && body.provider.trim()
          ? { provider: body.provider.trim() as AcpWorkerInfo['provider'] }
          : {}),
        command,
        ...(Array.isArray(body.args)
          ? { args: body.args.map((a) => String(a)) }
          : {}),
      });
      sendJson(res, 201, worker);
      return;
    }

    // POST /api/acp/workers/detect
    if (method === 'POST' && pathname === '/api/acp/workers/detect') {
      const workers = await acpManager.detectWorkers();
      sendJson(res, 200, { workers });
      return;
    }

    // DELETE /api/acp/workers/:id
    if (
      method === 'DELETE' &&
      segments.length === 4 &&
      segments[1] === 'acp' &&
      segments[2] === 'workers'
    ) {
      const workerId = segments[3];
      sendJson(res, 200, { removed: acpManager.removeWorker(workerId) });
      return;
    }

    // POST /api/acp/workers/:id/prompt
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[1] === 'acp' &&
      segments[2] === 'workers' &&
      segments[4] === 'prompt'
    ) {
      const workerId = segments[3];
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      if (!prompt.trim()) {
        throw new HttpRequestError(400, 'prompt is required');
      }
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : typeof body.cwd === 'string' && body.cwd.trim()
            ? path.resolve(body.cwd.trim())
            : resolveWorkspaceDir(sessionId);
      const timeoutMs =
        typeof body.timeoutMs === 'number' && body.timeoutMs > 0 ? body.timeoutMs : undefined;

      const startedAt = Date.now();
      const result = await acpManager.promptWorker(workerId, prompt, {
        sessionId,
        workspaceDir,
        timeoutMs,
      });
      sendJson(res, 200, {
        ok: true,
        workerId: result.workerId,
        sessionId: result.sessionId,
        output: result.output,
        notifications: result.notifications,
        latencyMs: Math.max(1, Date.now() - startedAt),
      });
      return;
    }

    // GET /api/lsp/status
    if (method === 'GET' && pathname === '/api/lsp/status') {
      sendJson(res, 200, lspManager.getStatus());
      return;
    }

    // POST /api/lsp/diagnose
    if (method === 'POST' && pathname === '/api/lsp/diagnose') {
      const body = await readJsonBody(req);
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      if (!filePath) {
        throw new HttpRequestError(400, 'filePath is required');
      }
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : resolveWorkspaceDir(sessionId);

      const diagResult = await lspManager.diagnose(filePath, workspaceDir);
      sendJson(res, 200, diagResult);
      return;
    }

    // POST /api/lsp/sleep
    if (method === 'POST' && pathname === '/api/lsp/sleep') {
      const status = await lspManager.sleep();
      sendJson(res, 200, status);
      return;
    }

    // GET /api/rag/status
    if (method === 'GET' && pathname === '/api/rag/status') {
      sendJson(res, 200, ragEngine.getStatus());
      return;
    }

    // POST /api/rag/index
    if (method === 'POST' && pathname === '/api/rag/index') {
      const body = await readJsonBody(req);
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : undefined;
      const dirPath =
        typeof body.dirPath === 'string' && body.dirPath.trim()
          ? path.resolve(body.dirPath.trim())
          : typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
            ? path.resolve(body.workspaceDir.trim())
            : resolveWorkspaceDir(sessionId);
      const maxFiles =
        typeof body.maxFiles === 'number' && body.maxFiles > 0 ? body.maxFiles : undefined;
      const extensions = Array.isArray(body.extensions)
        ? body.extensions.filter((e): e is string => typeof e === 'string')
        : undefined;

      const status = await ragEngine.indexDirectory(dirPath, { maxFiles, extensions });
      sendJson(res, 200, status);
      return;
    }

    // POST /api/rag/query
    if (method === 'POST' && pathname === '/api/rag/query') {
      const body = await readJsonBody(req);
      const query = typeof body.query === 'string' ? body.query : '';
      if (!query.trim()) {
        throw new HttpRequestError(400, 'query is required');
      }
      const topK = typeof body.topK === 'number' && body.topK > 0 ? body.topK : 5;
      sendJson(res, 200, ragEngine.query(query, topK));
      return;
    }

    // GET /api/rag/chunks
    if (method === 'GET' && pathname === '/api/rag/chunks') {
      const rawLimit = Number(url.searchParams.get('limit') ?? '50');
      const rawOffset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
      sendJson(res, 200, {
        chunks: ragEngine.listChunks(limit, offset),
        total: ragEngine.getStatus().chunksCount,
      });
      return;
    }

    // POST /api/rag/sleep
    if (method === 'POST' && pathname === '/api/rag/sleep') {
      sendJson(res, 200, ragEngine.sleep());
      return;
    }

    throw new HttpRequestError(404, `API endpoint not found: ${method} ${pathname}`);
  }

  function handleSandboxRoute(pathname: string, res: ServerResponse): void {
    const rawId = pathname.slice('/sandbox/'.length);
    const artifactId = decodeSegment(rawId.split('/')[0] || '');
    const artifact = artifactId ? db.getArtifact(artifactId) : undefined;
    if (!artifact) {
      sendJson(res, 404, { error: 'Artifact not found' });
      return;
    }
    const entryPath = path.resolve(artifact.entry_file);
    if (!fs.existsSync(entryPath)) {
      sendJson(res, 404, { error: 'Artifact HTML file missing' });
      return;
    }
    const html = fs.readFileSync(entryPath, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  }

  function handleSnapshotRoute(pathname: string, res: ServerResponse): void {
    const rawName = decodeSegment(pathname.slice('/snapshots/'.length));
    if (
      !rawName ||
      rawName.includes('/') ||
      rawName.includes('\\') ||
      rawName.includes('..') ||
      rawName !== path.basename(rawName)
    ) {
      sendJson(res, 400, { error: 'Invalid snapshot filename' });
      return;
    }

    const snapshotsDir = path.resolve(config.dataDir, 'snapshots');
    const resolvedFile = path.resolve(snapshotsDir, rawName);
    const rel = path.relative(snapshotsDir, resolvedFile);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      sendJson(res, 403, { error: 'Forbidden snapshot path' });
      return;
    }

    if (!fs.existsSync(resolvedFile) || !fs.statSync(resolvedFile).isFile()) {
      sendJson(res, 404, { error: 'Snapshot not found' });
      return;
    }

    const ext = path.extname(resolvedFile).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(resolvedFile);
    res.writeHead(200, {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  }

  function handleStaticUi(pathname: string, res: ServerResponse): void {
    const webDistDir = resolveWebDistDir();

    if (pathname === '/favicon.svg') {
      const distIcon = webDistDir ? path.join(webDistDir, 'favicon.svg') : null;
      const publicIcon = resolveWebPublicFavicon();
      const iconPath =
        distIcon && fs.existsSync(distIcon)
          ? distIcon
          : publicIcon && fs.existsSync(publicIcon)
            ? publicIcon
            : null;
      if (iconPath) {
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(fs.readFileSync(iconPath));
      } else {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(DEFAULT_FAVICON_SVG);
      }
      return;
    }

    if (webDistDir) {
      const cleanRel = pathname.replace(/^\/+/, '');
      if (cleanRel) {
        const candidate = path.resolve(webDistDir, cleanRel);
        const rel = path.relative(webDistDir, candidate);
        if (
          !rel.startsWith('..') &&
          !path.isAbsolute(rel) &&
          fs.existsSync(candidate) &&
          fs.statSync(candidate).isFile()
        ) {
          const ext = path.extname(candidate).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
          });
          res.end(fs.readFileSync(candidate));
          return;
        }
      }

      // If request looks like a missing static asset, return 404 instead of HTML
      if (pathname.startsWith('/assets/') || path.extname(pathname)) {
        sendJson(res, 404, { error: 'Asset not found' });
        return;
      }

      const indexHtmlPath = path.join(webDistDir, 'index.html');
      if (fs.existsSync(indexHtmlPath)) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(fs.readFileSync(indexHtmlPath));
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
    res.end(FALLBACK_WEB_HTML);
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { error: 'Invalid request URL' });
      return;
    }

    const pathname = url.pathname;

    // 1. Public unauthenticated healthcheck (leaks zero secrets or state)
    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }

    const isApi = pathname.startsWith('/api/');
    const isSandbox = pathname.startsWith('/sandbox/');
    const isSnapshot = pathname.startsWith('/snapshots/');
    const isWsHttp = pathname === '/ws';

    // 2. Protected routes enforce Origin + Bearer/Query token validation
    if (isApi || isSandbox || isSnapshot || isWsHttp) {
      const settings = getAppSettings();
      if (!isAllowedOriginHeader(req.headers.origin, settings.allowLanRemote)) {
        sendJson(res, 403, { error: 'Forbidden origin' });
        return;
      }

      applyCorsHeaders(req, res);
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const bearerToken = extractBearerToken(req);
      const queryToken =
        !isApi ? url.searchParams.get('token')?.trim() || '' : '';
      const candidateToken = bearerToken || queryToken;

      if (!isValidAuthToken(candidateToken)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      try {
        if (isApi) {
          await handleApiRoute(method, pathname, url, req, res);
        } else if (isSandbox) {
          if (method !== 'GET') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }
          handleSandboxRoute(pathname, res);
        } else if (isSnapshot) {
          if (method !== 'GET') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }
          handleSnapshotRoute(pathname, res);
        } else {
          sendJson(res, 426, { error: 'Upgrade Required' });
        }
      } catch (err) {
        if (err instanceof HttpRequestError) {
          sendJson(res, err.status, { error: err.message });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (/not found/i.test(message)) {
          sendJson(res, 404, { error: message });
          return;
        }
        sendJson(res, 500, { error: message });
      }
      return;
    }

    // 3. Static web UI & SPA fallback
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    handleStaticUi(pathname, res);
  });

  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Map<WebSocket, WsClientState>();

  function sendWsEvent(ws: WebSocket, event: StreamEvent): void {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // Ignore send errors on closing sockets
    }
  }

  function replaySessionEvents(ws: WebSocket, state: WsClientState, sinceSeq: number): void {
    if (!state.sessionId) {
      return;
    }
    const missed = streamBuffer.getSince(state.sessionId, sinceSeq);
    for (const ev of missed) {
      if (ev.seq > state.lastSentSeq) {
        sendWsEvent(ws, ev);
        state.lastSentSeq = ev.seq;
      }
    }
  }

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const settings = getAppSettings();
    if (!isAllowedOriginHeader(req.headers.origin, settings.allowLanRemote)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const candidateToken =
      extractBearerToken(req) || url.searchParams.get('token')?.trim() || '';
    if (!isValidAuthToken(candidateToken)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const initialSessionId = url.searchParams.get('sessionId')?.trim() || '';
    const rawLastSeq = Number(url.searchParams.get('lastSeq') ?? '0');
    const initialLastSeq = Number.isFinite(rawLastSeq) && rawLastSeq >= 0 ? rawLastSeq : 0;

    wss.handleUpgrade(req, socket, head, (ws) => {
      const state: WsClientState = {
        sessionId: initialSessionId,
        lastSentSeq: initialLastSeq,
      };
      wsClients.set(ws, state);

      // Replay missed events synchronously before subscribing to avoid gaps or duplicates
      replaySessionEvents(ws, state, initialLastSeq);

      const unsubscribe = streamBuffer.subscribe((event) => {
        if (event.type === 'theme.omarchy_updated') {
          sendWsEvent(ws, event);
          return;
        }
        const isArenaEvent =
          event.type === 'arena.started' ||
          event.type === 'arena.delta' ||
          event.type === 'arena.candidate_done';
        if (
          event.type === 'extension.reloaded' ||
          event.type === 'worktree.updated' ||
          (isArenaEvent && (!state.sessionId || event.sessionId === 'global'))
        ) {
          if (state.sessionId && event.sessionId === state.sessionId) {
            if (event.seq <= state.lastSentSeq) {
              return;
            }
            state.lastSentSeq = event.seq;
          }
          sendWsEvent(ws, event);
          return;
        }
        if (!state.sessionId || event.sessionId !== state.sessionId) {
          return;
        }
        if (event.seq <= state.lastSentSeq) {
          return;
        }
        sendWsEvent(ws, event);
        state.lastSentSeq = event.seq;
      });

      ws.on('message', (data) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        } catch {
          return;
        }
        if (parsed.type === 'subscribe' && typeof parsed.sessionId === 'string') {
          const nextSessionId = parsed.sessionId.trim();
          const reqLastSeq =
            typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) && parsed.lastSeq >= 0
              ? parsed.lastSeq
              : 0;
          state.sessionId = nextSessionId;
          state.lastSentSeq = reqLastSeq;
          replaySessionEvents(ws, state, reqLastSeq);
        } else if (parsed.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          }
        }
      });

      const cleanup = () => {
        unsubscribe();
        wsClients.delete(ws);
      };

      ws.on('close', cleanup);
      ws.on('error', cleanup);
    });
  });

  async function start(): Promise<{ host: string; port: number; token: string }> {
    if (isStarted) {
      return { host: boundHost, port: boundPort, token };
    }
    if (isStopped) {
      throw new Error('Cannot restart a stopped DaemonServer instance');
    }

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          boundPort = addr.port;
          boundHost = addr.address;
        }
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(config.port, config.host);
    });

    omarchyWatcher.start();
    await extensionManager.reload({ workspaceDir: resolveWorkspaceDir() });
    isStarted = true;
    return { host: boundHost, port: boundPort, token };
  }

  async function stop(): Promise<void> {
    if (isStopped) {
      return;
    }
    isStopped = true;

    omarchyWatcher.stop();
    await acpManager.stopAll().catch(() => {});
    await lspManager.sleep().catch(() => {});
    try {
      ragEngine.sleep();
    } catch {
      // ignore
    }

    try {
      safetyGuard.rejectAllPending('Daemon stopping');
    } catch {
      // ignore if DB already closing
    }

    for (const session of db.listSessions()) {
      if (agentLoop.isRunning(session.id)) {
        agentLoop.abortRun(session.id);
      }
    }

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    wsClients.clear();

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }

    db.close();
  }

  return {
    server,
    wss,
    config,
    token,
    get port() {
      return boundPort;
    },
    get host() {
      return boundHost;
    },
    db,
    sessionTree,
    safetyGuard,
    piiRedactor,
    omarchyWatcher,
    geneCatalog,
    gatewayPool,
    orchestrator,
    toolRegistry,
    handoff,
    agentLoop,
    streamBuffer,
    worktreeManager,
    hookManager,
    scriptSandbox,
    extensionManager,
    recipeEngine,
    acpManager,
    lspManager,
    ragEngine,
    start,
    stop,
  };
}
