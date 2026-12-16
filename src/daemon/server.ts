import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';
import { type AppConfig, ensureDaemonToken, loadConfig } from '../config.js';
import { A2aBridgeManager } from '../ecosystem/a2a-bridge.js';
import { AcpManager } from '../ecosystem/acp-adapter.js';
import { ControlledBrowserManager } from '../ecosystem/browser-controller.js';
import { DocumentService } from '../ecosystem/document-parser.js';
import { ImBridgeManager } from '../ecosystem/im-bridge.js';
import { LocalRagEngine } from '../ecosystem/local-rag.js';
import { LspManager } from '../ecosystem/lsp-manager.js';
import { McpClientManager } from '../ecosystem/mcp-client.js';
import { RepoMapService } from '../ecosystem/repo-map.js';
import { WebResearchClient } from '../ecosystem/web-research-client.js';
import { ExtensionManager } from '../extensions/extension-manager.js';
import { GeneCatalog } from '../genes/gene-catalog.js';
import { Orchestrator } from '../genes/orchestrator.js';
import { ResearchEngine } from '../genes/research-engine.js';
import { SwarmCoordinator } from '../genes/swarm-coordinator.js';
import { AgentLoop } from '../harness/agent-loop.js';
import { CoreToolExecutor } from '../harness/core-tools.js';
import { HandoffManager } from '../harness/handoff.js';
import { ToolRegistry } from '../harness/tool-registry.js';
import { desktopPreferences, parseDesktop } from '../desktop-preferences.js';
import { conversationPreferences, parseConversation } from '../conversation-preferences.js';
import { parseCustomPricing } from '../model-pricing.js';
import { GatewayDraftError, GatewayPool, PLAYGROUND_BASE_URL, publicGateways } from '../providers/gateway-pool.js';
import { LocalModelLifecycleManager } from '../providers/local-model-lifecycle.js';
import { RoleRequestService } from '../providers/role-request-service.js';
import { RecipeEngine } from '../recipes/recipe-engine.js';
import { LocalScheduler } from '../recipes/scheduler.js';
import { HookManager } from '../runtime/hook-manager.js';
import { LivePilotBridge } from '../runtime/live-pilot-bridge.js';
import { OmarchyThemeWatcher } from '../runtime/omarchy-theme.js';
import { PiiRedactor } from '../runtime/pii-redactor.js';
import { PtyManager } from '../runtime/pty-manager.js';
import { SafetyGuard } from '../runtime/safety-guard.js';
import { ScriptSandbox } from '../runtime/script-sandbox.js';
import { VoiceInputAdapter } from '../runtime/voice-adapter.js';
import { WorktreeManager } from '../runtime/worktree-manager.js';
import { GrillManager } from '../skills/grill-manager.js';
import { SkillRegistry } from '../skills/skill-registry.js';
import { OmniDatabase } from '../storage/database.js';
import { MemoryService } from '../storage/memory-service.js';
import { ObjectStore, ObjectStoreError } from '../storage/object-store.js';
import { SessionTree } from '../storage/session-tree.js';
import type {
  AppSettings,
  CallerPrincipal,
  DurableRunEventRecord,
  GatewayEndpoint,
  ModelRoutingConfig,
  StreamEvent,
  StreamEventType,
} from '../types.js';
import { handleAttachmentRoutes } from './routes/attachments.js';
import { handleAutomationRoutes } from './routes/automation.js';
import {
  createPairingToken,
  type DaemonRouteContext,
  decodeSegment,
  HttpRequestError,
  isImChannelRouteAllowed,
  isMobileRouteAllowed,
  isValidLocale,
  isValidPermissionMode,
  isValidThemeMode,
  isValidUiMode,
  MAX_PAIRING_TOKENS,
  MOBILE_ALLOWED_SCOPES,
  PAIRING_TOKEN_TTL_MS,
  sendJson,
  setRequestPrincipal,
} from './routes/context.js';
import { handleEcosystemRoutes } from './routes/ecosystem.js';
import { handleGatewayRoutes } from './routes/gateways.js';
import {
  handleSandboxRoute,
  handleSnapshotRoute,
  handleStaticUi,
  McpAppSandboxManager,
} from './routes/sandbox.js';
import { existingFolder, handleDesktopRoutes } from './routes/desktop.js';
import { handleSessionRoutes } from './routes/sessions.js';
import { handleWave3Routes } from './routes/wave3.js';
import { handleWave4Routes } from './routes/wave4.js';
import { handleWave5Routes } from './routes/wave5.js';
import { handleWave6Routes } from './routes/wave6.js';
import { handleWave7Routes } from './routes/wave7.js';
import { StreamBuffer } from './stream-buffer.js';
import crypto from 'node:crypto';

interface WsClientState {
  sessionId: string;
  lastSentSeq: number;
  runId: string;
  lastRunSeq: number;
  principal: CallerPrincipal;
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
  const roleRequestService = new RoleRequestService({ db, config, gatewayPool });
  const coreExecutor = new CoreToolExecutor({ db, sessionTree, safetyGuard });
  const handoff = new HandoffManager({ db, sessionTree, gatewayPool, roleRequestService });
  const orchestrator = new Orchestrator({
    db,
    sessionTree,
    gatewayPool,
    roleRequestService,
    emitEvent,
  });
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
    safetyGuard,
    db,
    sessionTree,
    toolRegistry,
    gatewayPool,
    roleRequestService,
    piiRedactor,
    orchestrator,
    geneCatalog,
    emitEvent,
  });

  const scriptSandbox = new ScriptSandbox();
  const hookManager = new HookManager(db, config.workspaceDir, { scriptSandbox });
  const worktreeManager = new WorktreeManager(db, config.dataDir, {
    onEvent: (sessionId, worktree) => {
      emitEvent(sessionId, 'worktree.updated', { worktree });
    },
  });

  let broadcastRunEvent: ((event: DurableRunEventRecord) => void) | undefined;
  const recipeEngine = new RecipeEngine({
    dataDir: config.dataDir,
    workspaceDir: config.workspaceDir,
    safetyGuard,
    gatewayPool,
    roleRequestService,
    db,
    emitEvent,
    onRunEvent: (eventRecord) => {
      broadcastRunEvent?.(eventRecord);
    },
  });
  const extensionManager = new ExtensionManager({
    enabled: () => geneCatalog.isEnabled('ts_extensions'),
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
  const mcpClient = new McpClientManager({ db, toolRegistry, safetyGuard, geneCatalog });

  const parsePositiveEnvInt = (name: string): number | undefined => {
    const raw = process.env[name]?.trim();
    if (!raw) return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : undefined;
  };
  const spaceQuotaBytes = parsePositiveEnvInt('OMNIKERNEL_SPACE_QUOTA_BYTES');
  const maxFileBytes = parsePositiveEnvInt('OMNIKERNEL_MAX_FILE_BYTES');
  const chunkSizeBytes = parsePositiveEnvInt('OMNIKERNEL_UPLOAD_CHUNK_BYTES');
  const uploadTtlMs = parsePositiveEnvInt('OMNIKERNEL_UPLOAD_TTL_MS');

  const objectStore = new ObjectStore(db, {
    dataDir: config.dataDir,
    ...(spaceQuotaBytes !== undefined ? { spaceQuotaBytes } : {}),
    ...(maxFileBytes !== undefined ? { maxFileBytes } : {}),
    ...(chunkSizeBytes !== undefined ? { chunkSizeBytes } : {}),
    ...(uploadTtlMs !== undefined ? { uploadTtlMs } : {}),
  });
  const documentService = new DocumentService({
    db,
    objectStore,
    mcpClient,
    emitEvent,
  });

  const skillRegistry = new SkillRegistry(db);
  const grillManager = new GrillManager({ db, sessionTree, mcpClient, emitEvent });
  const webResearchClient = new WebResearchClient({ db, mcpClient });
  const researchEngine = new ResearchEngine({
    db,
    objectStore,
    documentService,
    webClient: webResearchClient,
    coreExecutor,
    roleRequestService,
    emitEvent,
  });
  const memoryService = new MemoryService({ db, emitEvent });

  let boundPort = config.port;
  let boundHost = config.host;
  let isStarted = false;
  let isStopped = false;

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

  const browserManager = new ControlledBrowserManager({
    db,
    safetyGuard,
    piiRedactor,
    roleRequestService,
    coreExecutor,
    dataDir: config.dataDir,
    getDaemonPort: () => boundPort,
    getDaemonToken: () => token,
    emitEvent,
  });
  const swarmCoordinator = new SwarmCoordinator({
    db,
    agentLoop,
    orchestrator,
    roleRequestService,
    coreExecutor,
    emitEvent,
  });
  const localScheduler = new LocalScheduler({
    db,
    recipeEngine,
    safetyGuard,
    geneCatalog,
    emitEvent,
    resolveWorkspaceDir,
  });
  const ptyManager = new PtyManager({
    db,
    safetyGuard,
    emitEvent,
  });
  const livePilotBridge = new LivePilotBridge({
    db,
    geneCatalog,
    safetyGuard,
    piiRedactor,
    roleRequestService,
    emitEvent,
  });
  const voiceAdapter = new VoiceInputAdapter({
    db,
    geneCatalog,
    gatewayPool,
    dataDir: config.dataDir,
    emitEvent,
  });
  const repoMapService = new RepoMapService({
    lspManager,
    geneCatalog,
  });
  const localModelLifecycle = new LocalModelLifecycleManager({
    db,
    gatewayPool,
    geneCatalog,
  });
  const imBridge = new ImBridgeManager({
    db,
    geneCatalog,
    emitEvent,
  });
  const a2aBridge = new A2aBridgeManager({
    db,
    geneCatalog,
    daemonMasterToken: token,
    emitEvent,
  });
  const mcpAppSandbox = new McpAppSandboxManager();

  recipeEngine.setBrowserInspector(async (inspectInput) => {
    if (!geneCatalog.isEnabled('controlled_browser')) {
      return {
        ok: false,
        summary: 'Capability disabled: controlled_browser',
        data: { code: 'CAPABILITY_DISABLED' },
        error: 'Capability disabled: controlled_browser',
      };
    }
    return browserManager.inspectUrlAcrossViewports(inspectInput);
  });

  documentService.setOnDocumentDeleted((spaceId, documentId) => {
    memoryService.invalidateBySource(spaceId, 'document', documentId);
  });

  // Automatic silent post-write/edit diagnostics self-correction loop (zero noise when clean)
  coreExecutor.setAutoDiagnose(async (filePath, workspaceDir) => {
    if (!geneCatalog.isEnabled('lsp_ondemand')) {
      return null;
    }
    const diagRes = await lspManager.diagnose(filePath, workspaceDir);
    const errors = (diagRes.diagnostics || []).filter((d) => d.severity === 'error');
    if (errors.length === 0) {
      return null;
    }
    const details = errors
      .slice(0, 8)
      .map(
        (d) =>
          `- L${d.line}:${d.column} [${d.code ?? d.source ?? 'typecheck'}] ${d.message}`,
      )
      .join('\n');
    return `[Auto-Diagnostics (${errors.length} error(s) in ${filePath})]\n${details}`;
  });

  toolRegistry.setRecipeEngine(recipeEngine);
  toolRegistry.setScriptSandbox(scriptSandbox);
  toolRegistry.setWorktreeManager(worktreeManager);
  toolRegistry.setExtensionManager(extensionManager);
  toolRegistry.setAcpManager(acpManager);
  toolRegistry.setLspManager(lspManager);
  toolRegistry.setRagEngine(ragEngine);
  toolRegistry.setDocumentService(documentService);
  toolRegistry.setSkillRegistry(skillRegistry);
  toolRegistry.setGrillManager(grillManager);
  toolRegistry.setWebResearchClient(webResearchClient);
  toolRegistry.setResearchEngine(researchEngine);
  toolRegistry.setMemoryService(memoryService);
  toolRegistry.setLocalScheduler(localScheduler);
  toolRegistry.setSwarmCoordinator(swarmCoordinator);
  toolRegistry.setBrowserManager(browserManager);
  toolRegistry.setPtyManager(ptyManager);
  toolRegistry.setLivePilotBridge(livePilotBridge);
  toolRegistry.setRepoMapService(repoMapService);
  toolRegistry.setLocalModelLifecycle(localModelLifecycle);
  toolRegistry.setA2aBridge(a2aBridge);

  agentLoop.setHookManager(hookManager);
  agentLoop.setExtensionHooks(extensionManager);
  agentLoop.setObjectStore(objectStore);

  const omarchyWatcher = new OmarchyThemeWatcher(config.omarchyThemePath, (palette) => {
    emitEvent('*', 'theme.omarchy_updated', palette as unknown as Record<string, unknown>);
  });

  const pairingTokens = new Map<string, { id: string; expiresAt: number }>();

  function pruneExpiredPairingTokens(): void {
    const now = Date.now();
    for (const [tok, meta] of pairingTokens.entries()) {
      if (meta.expiresAt <= now) {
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
    const id = `mobile_${crypto.randomBytes(6).toString('hex')}`;
    pairingTokens.set(pairingToken, { id, expiresAt: Date.now() + PAIRING_TOKEN_TTL_MS });
    return pairingToken;
  }

  function authenticateToken(candidate: string): CallerPrincipal | null {
    if (!candidate) return null;
    if (constantTimeEqual(candidate, token)) {
      return {
        actorId: 'local-master',
        role: 'master',
        scopes: ['*'],
        tokenId: 'master',
      };
    }
    const now = Date.now();
    let matchedMeta: { id: string; expiresAt: number } | null = null;
    for (const [pToken, meta] of pairingTokens.entries()) {
      if (meta.expiresAt > now && constantTimeEqual(candidate, pToken)) {
        matchedMeta = meta;
      }
    }
    if (matchedMeta) {
      return {
        actorId: matchedMeta.id,
        role: 'mobile_pairing',
        scopes: [...MOBILE_ALLOWED_SCOPES],
        tokenId: matchedMeta.id,
      };
    }
    const imPrincipal = imBridge.authenticateImToken(candidate);
    if (imPrincipal) {
      return imPrincipal;
    }
    return null;
  }

  function getAppSettings(includePersonal = true): AppSettings {
    const stored = db.getSetting<Partial<AppSettings>>('settings', {});
    const gateways = gatewayPool.getGateways();
    const hasPlaygroundGw = gateways.some(
      (g) => g.enabled && g.baseUrl === PLAYGROUND_BASE_URL,
    );
    return {
      locale: isValidLocale(stored.locale) ? stored.locale : 'zh-CN',
      themeMode: isValidThemeMode(stored.themeMode) ? stored.themeMode : process.platform === 'linux' ? 'omarchy' : 'dark',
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
      strictBudget: typeof stored.strictBudget === 'boolean' ? stored.strictBudget : false,
      defaultStrictHonesty:
        typeof stored.defaultStrictHonesty === 'boolean' ? stored.defaultStrictHonesty : false,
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
      gateways: includePersonal ? publicGateways(gateways) : [],
      ...(includePersonal ? {
        desktop: desktopPreferences(stored.desktop),
        conversation: conversationPreferences(stored.conversation),
        customPricing: roleRequestService.getCustomPricing(),
      } : {}),
      modelRouting: orchestrator.getModelRouting(),
    };
  }

  function saveAppSettings(patch: Record<string, unknown>): AppSettings {
    const current = db.getSetting<Partial<AppSettings>>('settings', {});
    const nextStored: Partial<AppSettings> = {
      ...current,
      telemetry: false as const,
    };
    let securityPolicyChanged = false;
    const gateways = Array.isArray(patch.gateways)
      ? gatewayPool.resolveDrafts(patch.gateways as GatewayEndpoint[]) : null;
    let pricing: AppSettings['customPricing'];
    if (patch.customPricing !== undefined) {
      try {
        pricing = parseCustomPricing(patch.customPricing);
      } catch (err) {
        throw new HttpRequestError(400, (err as Error).message);
      }
    }
    if (patch.desktop !== undefined) {
      try {
        nextStored.desktop = parseDesktop(patch.desktop, desktopPreferences(current.desktop));
        const folder = nextStored.desktop.independentFolder;
        if (folder && folder !== current.desktop?.independentFolder) nextStored.desktop.independentFolder = existingFolder(folder);
        const shell = nextStored.desktop.terminalShell;
        if (shell && shell !== 'default' && (process.platform === 'win32') !== ['cmd', 'powershell'].includes(shell)) {
          throw new Error('Unsupported shell on this operating system.');
        }
      } catch (err) {
        throw new HttpRequestError(400, (err as Error).message);
      }
    }
    if (patch.conversation !== undefined) {
      const previous = conversationPreferences(current.conversation);
      try {
        nextStored.conversation = parseConversation(patch.conversation, previous);
      } catch (err) {
        throw new HttpRequestError(400, (err as Error).message);
      }
      if (previous.reviewAgentChanges !== nextStored.conversation.reviewAgentChanges ||
          previous.memoryTools !== nextStored.conversation.memoryTools) securityPolicyChanged = true;
    }
    if ('dailyBudgetUsd' in patch && (typeof patch.dailyBudgetUsd !== 'number' ||
        !Number.isFinite(patch.dailyBudgetUsd) || patch.dailyBudgetUsd < 0 ||
        (patch.dailyBudgetUsd > 0 && patch.dailyBudgetUsd < 0.000001))) {
      throw new HttpRequestError(400, 'Daily budget must be 0 (unlimited) or at least USD 0.000001.');
    }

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
      if (patch.defaultPermissionMode !== current.defaultPermissionMode) {
        securityPolicyChanged = true;
      }
      nextStored.defaultPermissionMode = patch.defaultPermissionMode;
    }
    if (
      typeof patch.dailyBudgetUsd === 'number' &&
      Number.isFinite(patch.dailyBudgetUsd) &&
      patch.dailyBudgetUsd >= 0
    ) {
      nextStored.dailyBudgetUsd = patch.dailyBudgetUsd;
    }
    if (typeof patch.strictBudget === 'boolean') {
      if (patch.strictBudget !== current.strictBudget) {
        securityPolicyChanged = true;
      }
      nextStored.strictBudget = patch.strictBudget;
    }
    if (typeof patch.defaultStrictHonesty === 'boolean') {
      nextStored.defaultStrictHonesty = patch.defaultStrictHonesty;
    }
    if (typeof patch.piiRedaction === 'boolean') {
      if (patch.piiRedaction !== current.piiRedaction) {
        securityPolicyChanged = true;
      }
      nextStored.piiRedaction = patch.piiRedaction;
      if (geneCatalog.isEnabled('pii_redactor') !== patch.piiRedaction) {
        geneCatalog.setGeneEnabled('pii_redactor', patch.piiRedaction);
      }
    }
    if (typeof patch.allowLanRemote === 'boolean') {
      if (patch.allowLanRemote !== current.allowLanRemote) {
        securityPolicyChanged = true;
      }
      nextStored.allowLanRemote = patch.allowLanRemote;
    }
    if (typeof patch.localPlaygroundEnabled === 'boolean') {
      nextStored.localPlaygroundEnabled = patch.localPlaygroundEnabled;
    }

    db.setSetting('settings', nextStored);
    if (pricing) roleRequestService.setCustomPricing(pricing);

    if (gateways) {
      gatewayPool.saveGateways(gateways);
      securityPolicyChanged = true;
    }
    if (patch.modelRouting && typeof patch.modelRouting === 'object') {
      orchestrator.saveModelRouting(patch.modelRouting as Partial<ModelRoutingConfig>);
    }

    if (securityPolicyChanged) {
      safetyGuard.bumpPolicyVersion();
    }

    return getAppSettings();
  }

  const routeCtx: DaemonRouteContext = {
    config,
    token,
    getBoundHost: () => boundHost,
    getBoundPort: () => boundPort,
    db,
    objectStore,
    documentService,
    sessionTree,
    safetyGuard,
    piiRedactor,
    omarchyWatcher,
    geneCatalog,
    gatewayPool,
    roleRequestService,
    orchestrator,
    toolRegistry,
    handoff,
    agentLoop,
    coreExecutor,
    scriptSandbox,
    hookManager,
    worktreeManager,
    recipeEngine,
    extensionManager,
    acpManager,
    lspManager,
    ragEngine,
    mcpClient,
    skillRegistry,
    grillManager,
    webResearchClient,
    researchEngine,
    memoryService,
    localScheduler,
    swarmCoordinator,
    browserManager,
    ptyManager,
    livePilotBridge,
    voiceAdapter,
    repoMapService,
    localModelLifecycle,
    imBridge,
    a2aBridge,
    mcpAppSandbox,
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
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Upload-Offset, Upload-Length, Upload-Sha256, Upload-Chunk-Size, X-Space-Id, X-Session-Id',
      );
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Upload-Offset, Upload-Length, Upload-Chunk-Size, Upload-Status',
      );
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

    if (await handleAttachmentRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleWave3Routes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleWave4Routes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleWave5Routes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleWave6Routes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleWave7Routes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleDesktopRoutes(routeCtx, method, pathname, req, res)) return;
    if (await handleSessionRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleGatewayRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleAutomationRoutes(routeCtx, method, pathname, segments, url, req, res)) return;
    if (await handleEcosystemRoutes(routeCtx, method, pathname, segments, url, req, res)) return;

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

    // Isolated MCP Apps sandbox route: authenticated strictly by ephemeral renderTicket (NEVER master Bearer token)
    if (pathname.startsWith('/sandbox/mcp-app/')) {
      const settings = getAppSettings();
      if (!isAllowedOriginHeader(req.headers.origin, settings.allowLanRemote)) {
        sendJson(res, 403, { error: 'Forbidden origin' });
        return;
      }
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      if (url.searchParams.has('token') || extractBearerToken(req)) {
        sendJson(res, 400, {
          error: 'Daemon master token is strictly forbidden on MCP App sandbox routes; use ephemeral render ticket',
          code: 'MASTER_TOKEN_FORBIDDEN_IN_SANDBOX',
        });
        return;
      }
      handleSandboxRoute(routeCtx, pathname, res, url);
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
      const principal = authenticateToken(candidateToken);

      if (!principal) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      setRequestPrincipal(req, principal);

      if (principal.role === 'mobile_pairing' && !isMobileRouteAllowed(method, pathname)) {
        sendJson(res, 403, {
          error: `Forbidden: mobile pairing token (${principal.actorId}) cannot access ${method} ${pathname}`,
        });
        return;
      }

      if (principal.role === 'im_channel' && !isImChannelRouteAllowed(method, pathname)) {
        const isApprovalAttempt = pathname.includes('/approvals/');
        sendJson(res, 403, {
          error: isApprovalAttempt
            ? `Forbidden: IM identity (${principal.actorId}) cannot approve SafetyGuard actions`
            : `Forbidden: IM identity (${principal.actorId}) cannot access ${method} ${pathname}`,
          code: isApprovalAttempt ? 'IM_APPROVAL_FORBIDDEN' : 'IM_ROUTE_FORBIDDEN',
        });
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
          handleSandboxRoute(routeCtx, pathname, res, url);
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
        if (err instanceof ObjectStoreError) {
          if (typeof err.meta?.expectedOffset === 'number') {
            res.setHeader('Upload-Offset', String(err.meta.expectedOffset));
          }
          sendJson(res, err.status, {
            error: err.message,
            code: err.code,
            ...(err.meta ?? {}),
          });
          return;
        }
        if (err instanceof GatewayDraftError) {
          sendJson(res, 400, { error: err.message });
          return;
        }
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

  function convertDurableRunEvent(record: DurableRunEventRecord): StreamEvent {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(record.payload_json) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return {
      seq: record.seq,
      sessionId: record.session_id || 'global',
      type: (record.type as StreamEventType) || 'run.updated',
      timestamp: record.created_at,
      payload: {
        ...payload,
        runId: record.run_id,
        runSeq: record.seq,
        durable: true,
      },
    };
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

  function replayDurableRunEvents(ws: WebSocket, state: WsClientState, lastRunSeq: number): void {
    if (!state.runId) {
      return;
    }
    let cursor = lastRunSeq;
    const pageSize = 1000;
    while (true) {
      const batch = db.listRunEvents(state.runId, cursor, pageSize);
      if (batch.length === 0) break;
      for (const rec of batch) {
        if (rec.seq > state.lastRunSeq) {
          sendWsEvent(ws, convertDurableRunEvent(rec));
          state.lastRunSeq = rec.seq;
        }
        cursor = rec.seq;
      }
      if (batch.length < pageSize) break;
    }
  }

  broadcastRunEvent = (record: DurableRunEventRecord): void => {
    const event = convertDurableRunEvent(record);
    for (const [ws, state] of wsClients.entries()) {
      if (state.runId && state.runId === record.run_id && record.seq > state.lastRunSeq) {
        sendWsEvent(ws, event);
        state.lastRunSeq = record.seq;
      }
    }
  };

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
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
    const principal = authenticateToken(candidate);

    if (!principal) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (principal.role === 'im_channel') {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const initialSessionId = url.searchParams.get('sessionId')?.trim() || '';
    const initialRunId = url.searchParams.get('runId')?.trim() || '';
    const rawLastSeq = Number(url.searchParams.get('lastSeq') ?? '0');
    const initialLastSeq = Number.isFinite(rawLastSeq) && rawLastSeq >= 0 ? rawLastSeq : 0;

    wss.handleUpgrade(req, socket, head, (ws) => {
      const state: WsClientState = {
        sessionId: initialSessionId,
        lastSentSeq: initialRunId ? 0 : initialLastSeq,
        runId: initialRunId,
        lastRunSeq: initialRunId ? initialLastSeq : 0,
        principal,
      };
      wsClients.set(ws, state);

      if (initialRunId) {
        replayDurableRunEvents(ws, state, initialLastSeq);
      }
      if (initialSessionId) {
        replaySessionEvents(ws, state, initialRunId ? 0 : initialLastSeq);
      }

      const unsubscribe = streamBuffer.subscribe((event) => {
        // Avoid duplicating run events if the client is explicitly subscribed to runId durable stream
        if (
          state.runId &&
          (event.type === 'run.updated' || event.type === 'run.step.updated') &&
          event.payload?.runId === state.runId
        ) {
          return;
        }
        if (event.type === 'theme.omarchy_updated') {
          sendWsEvent(ws, event);
          return;
        }
        const isArenaEvent =
          event.type === 'arena.started' ||
          event.type === 'arena.delta' ||
          event.type === 'arena.candidate_done';
        const isGlobalWave4Event =
          event.type === 'schedule.updated' ||
          event.type === 'swarm.updated' ||
          event.type === 'browser.updated' ||
          event.type === 'browser.dsl.step' ||
          event.type === 'browser.takeover' ||
          event.type === 'browser.emergency_stopped' ||
          event.type === 'im.draft_created' ||
          event.type === 'im.updated' ||
          event.type === 'a2a.task_updated' ||
          event.type === 'mcp_app.updated';
        if (
          event.type === 'extension.reloaded' ||
          event.type === 'worktree.updated' ||
          (isGlobalWave4Event && (!state.sessionId || event.sessionId === 'global')) ||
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
        if (parsed.type === 'subscribe') {
          const reqLastSeq =
            typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) && parsed.lastSeq >= 0
              ? parsed.lastSeq
              : 0;
          if (typeof parsed.runId === 'string' && parsed.runId.trim()) {
            state.runId = parsed.runId.trim();
            state.lastRunSeq = reqLastSeq;
            replayDurableRunEvents(ws, state, reqLastSeq);
          }
          if (typeof parsed.sessionId === 'string') {
            const nextSessionId = parsed.sessionId.trim();
            state.sessionId = nextSessionId;
            state.lastSentSeq = typeof parsed.runId === 'string' ? 0 : reqLastSeq;
            replaySessionEvents(ws, state, state.lastSentSeq);
          }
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

    // Recover any interrupted durable runs and prune expired incomplete uploads before accepting traffic
    recipeEngine.recoverInterruptedRuns();
    objectStore.pruneExpiredUploads();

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
    if (geneCatalog.isEnabled('local_scheduler')) {
      localScheduler.start();
    }
    localModelLifecycle.startSweepLoop();
    imBridge.startPolling();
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
    localScheduler.stop();
    localModelLifecycle.stop();
    imBridge.stop();
    await swarmCoordinator.stopAll().catch(() => {});
    await browserManager.shutdownAll().catch(() => {});
    await ptyManager.shutdownAll().catch(() => {});
    try {
      livePilotBridge.stopAll();
    } catch {
      // ignore
    }
    try {
      voiceAdapter.stopAll();
    } catch {
      // ignore
    }
    await mcpClient.shutdownAll().catch(() => {});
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
    objectStore,
    documentService,
    sessionTree,
    safetyGuard,
    piiRedactor,
    omarchyWatcher,
    geneCatalog,
    gatewayPool,
    roleRequestService,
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
    mcpClient,
    localScheduler,
    swarmCoordinator,
    browserManager,
    ptyManager,
    livePilotBridge,
    voiceAdapter,
    repoMapService,
    localModelLifecycle,
    imBridge,
    a2aBridge,
    mcpAppSandbox,
    start,
    stop,
  };
}
