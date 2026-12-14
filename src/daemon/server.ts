import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';
import { type AppConfig, ensureDaemonToken, loadConfig } from '../config.js';
import { McpClientManager } from '../ecosystem/mcp-client.js';
import { ExtensionManager } from '../extensions/extension-manager.js';
import { GeneCatalog } from '../genes/gene-catalog.js';
import { Orchestrator } from '../genes/orchestrator.js';
import { AgentLoop } from '../harness/agent-loop.js';
import { CoreToolExecutor } from '../harness/core-tools.js';
import { HandoffManager } from '../harness/handoff.js';
import { ToolRegistry } from '../harness/tool-registry.js';
import { GatewayPool } from '../providers/gateway-pool.js';
import { HookManager } from '../runtime/hook-manager.js';
import { OmarchyThemeWatcher } from '../runtime/omarchy-theme.js';
import { PiiRedactor } from '../runtime/pii-redactor.js';
import { SafetyGuard } from '../runtime/safety-guard.js';
import { WorkspaceConsoleManager } from '../runtime/workspace-console.js';
import { WorktreeManager } from '../runtime/worktree-manager.js';
import { OmniDatabase } from '../storage/database.js';
import { SessionTree } from '../storage/session-tree.js';
import type {
  AppSettings,
  GatewayEndpoint,
  ModelRoutingConfig,
  StreamEvent,
  StreamEventType,
} from '../types.js';
import { handleAutomationRoutes } from './routes/automation.js';
import { handleConsoleRoutes, isLoopbackClient } from './routes/console.js';
import {
  createPairingToken,
  type DaemonRouteContext,
  decodeSegment,
  HttpRequestError,
  isValidLocale,
  isValidPermissionMode,
  isValidThemeMode,
  isValidUiMode,
  MAX_PAIRING_TOKENS,
  PAIRING_TOKEN_TTL_MS,
  sendJson,
} from './routes/context.js';
import { handleEcosystemRoutes } from './routes/ecosystem.js';
import { handleGatewayRoutes } from './routes/gateways.js';
import { handleSandboxRoute, handleSnapshotRoute, handleStaticUi } from './routes/sandbox.js';
import { handleSessionRoutes } from './routes/sessions.js';
import { StreamBuffer } from './stream-buffer.js';
import crypto from 'node:crypto';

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
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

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

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') {
    return true;
  }

  if (allowLanRemote && isPrivateLanHostname(hostname)) {
    return true;
  }

  return false;
}

function detectLanIpv4Host(): string {
  const candidates: string[] = [];
  try {
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      if (!list) continue;
      for (const net of list) {
        if (net.family === 'IPv4' && !net.internal) {
          candidates.push(net.address);
        }
      }
    }
  } catch {
    // ignore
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

function extractBearerToken(req: IncomingMessage): string {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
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
    geneCatalog,
    emitEvent,
  });

  const hookManager = new HookManager(db, config.workspaceDir);
  const worktreeManager = new WorktreeManager(db, config.dataDir, {
    onEvent: (sessionId, worktree) => {
      emitEvent(sessionId, 'worktree.updated', { worktree });
    },
  });
  const extensionManager = new ExtensionManager({
    dataDir: config.dataDir,
    workspaceDir: config.workspaceDir,
    toolRegistry,
    emitEvent,
  });
  const mcpClient = new McpClientManager({ db, toolRegistry });
  const workspaceConsole = new WorkspaceConsoleManager();

  toolRegistry.setWorktreeManager(worktreeManager);
  toolRegistry.setExtensionManager(extensionManager);

  agentLoop.setHookManager(hookManager);
  agentLoop.setExtensionHooks(extensionManager);

  function resolveWorkspaceDir(sessionId?: string): string {
    if (sessionId) {
      const sess = db.getSession(sessionId);
      if (sess) {
        if (sess.worktree_path && fs.existsSync(sess.worktree_path)) {
          return sess.worktree_path;
        }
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

  function issuePairingToken(): string {
    pruneExpiredPairingTokens();
    const pairingToken = createPairingToken();
    pairingTokens.set(pairingToken, Date.now() + PAIRING_TOKEN_TTL_MS);
    return pairingToken;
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
    return {
      locale: isValidLocale(stored.locale) ? stored.locale : 'zh-CN',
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

    if (isValidLocale(patch.locale)) {
      nextStored.locale = patch.locale;
    }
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

  const routeCtx: DaemonRouteContext = {
    config,
    token,
    getBoundHost: () => boundHost,
    getBoundPort: () => boundPort,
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
    coreExecutor,
    hookManager,
    worktreeManager,
    extensionManager,
    mcpClient,
    workspaceConsole,
    emitEvent,
    resolveWorkspaceDir,
    getAppSettings,
    saveAppSettings,
    detectLanIpv4Host,
    issuePairingToken,
  };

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

    if (await handleSessionRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleGatewayRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleAutomationRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleEcosystemRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleConsoleRoutes(routeCtx, method, pathname, segments, url, req, res)) return;

    throw new HttpRequestError(404, `API endpoint not found: ${method} ${pathname}`);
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

    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }

    const isApi = pathname.startsWith('/api/');
    const isSandbox = pathname.startsWith('/sandbox/');
    const isSnapshot = pathname.startsWith('/snapshots/');
    const isWsHttp = pathname === '/ws';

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
      const queryToken = !isApi ? url.searchParams.get('token')?.trim() || '' : '';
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
          handleSandboxRoute(routeCtx, pathname, res);
        } else if (isSnapshot) {
          if (method !== 'GET') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }
          handleSnapshotRoute(routeCtx, pathname, res);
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
      // Ignore send error on closing socket
    }
  }

  function replaySessionEvents(ws: WebSocket, state: WsClientState, lastSeq: number): void {
    if (!state.sessionId) {
      return;
    }
    const missed = streamBuffer.getSince(state.sessionId, lastSeq);
    for (const event of missed) {
      if (event.seq > state.lastSentSeq) {
        sendWsEvent(ws, event);
        state.lastSentSeq = event.seq;
      }
    }
  }

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const isConsoleWs = url.pathname.startsWith('/ws/console/');
    if (url.pathname !== '/ws' && !isConsoleWs) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const settings = getAppSettings();
    if (!isAllowedOriginHeader(req.headers.origin, settings.allowLanRemote)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const queryToken = url.searchParams.get('token')?.trim() || '';
    const bearerToken = extractBearerToken(req);
    const candidate = queryToken || bearerToken;

    if (!isValidAuthToken(candidate)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (isConsoleWs) {
      if (!isLoopbackClient(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const consoleId = decodeSegment(url.pathname.slice('/ws/console/'.length));
      const ownerSessionId = workspaceConsole.getOwnerSessionId(consoleId);
      if (!ownerSessionId) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const ownerSess = db.getSession(ownerSessionId);
      if (ownerSess?.permission_mode === 'readonly') {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        const sendJsonFrame = (payload: Record<string, unknown>) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.send(JSON.stringify(payload));
          } catch {
            // ignore closing socket
          }
        };

        const info = workspaceConsole.getInfo(consoleId);
        const replay = workspaceConsole.getReplayBuffer(consoleId);
        sendJsonFrame({
          type: 'replay',
          consoleId,
          info,
          data: replay,
        });

        const unsub = workspaceConsole.subscribe(consoleId, (packet) => {
          sendJsonFrame(packet as unknown as Record<string, unknown>);
        });

        ws.on('message', (raw) => {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
          } catch {
            return;
          }
          const latestSess = db.getSession(ownerSessionId);
          if (latestSess?.permission_mode === 'readonly') {
            sendJsonFrame({
              type: 'error',
              message: 'Workspace Console input blocked while permission mode is readonly.',
            });
            return;
          }
          if (parsed.type === 'input' && typeof parsed.data === 'string') {
            workspaceConsole.write(consoleId, parsed.data);
          } else if (parsed.type === 'kill') {
            workspaceConsole.kill(consoleId, false);
          }
        });

        ws.on('close', () => {
          unsub();
        });
      });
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

    if (geneCatalog.isEnabled('omarchy_theme_sync')) {
      omarchyWatcher.start();
    }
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
    workspaceConsole.shutdownAll();
    await mcpClient.shutdownAll().catch(() => {});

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
    extensionManager,
    mcpClient,
    workspaceConsole,
    start,
    stop,
  };
}
