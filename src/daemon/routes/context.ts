import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../../config.js';
import type { A2aBridgeManager } from '../../ecosystem/a2a-bridge.js';
import type { AcpManager } from '../../ecosystem/acp-adapter.js';
import type { ControlledBrowserManager } from '../../ecosystem/browser-controller.js';
import type { DocumentService } from '../../ecosystem/document-parser.js';
import type { ImBridgeManager } from '../../ecosystem/im-bridge.js';
import type { LocalRagEngine } from '../../ecosystem/local-rag.js';
import type { LspManager } from '../../ecosystem/lsp-manager.js';
import type { McpClientManager } from '../../ecosystem/mcp-client.js';
import type { RepoMapService } from '../../ecosystem/repo-map.js';
import type { WebResearchClient } from '../../ecosystem/web-research-client.js';
import type { ExtensionManager } from '../../extensions/extension-manager.js';
import type { GeneCatalog } from '../../genes/gene-catalog.js';
import type { Orchestrator } from '../../genes/orchestrator.js';
import type { ResearchEngine } from '../../genes/research-engine.js';
import type { SwarmCoordinator } from '../../genes/swarm-coordinator.js';
import type { AgentLoop } from '../../harness/agent-loop.js';
import type { CoreToolExecutor } from '../../harness/core-tools.js';
import type { HandoffManager } from '../../harness/handoff.js';
import type { ToolRegistry } from '../../harness/tool-registry.js';
import type { GatewayPool } from '../../providers/gateway-pool.js';
import type { LocalModelLifecycleManager } from '../../providers/local-model-lifecycle.js';
import type { RoleRequestService } from '../../providers/role-request-service.js';
import type { RecipeEngine } from '../../recipes/recipe-engine.js';
import type { LocalScheduler } from '../../recipes/scheduler.js';
import type { HookManager } from '../../runtime/hook-manager.js';
import type { LivePilotBridge } from '../../runtime/live-pilot-bridge.js';
import type { OmarchyThemeWatcher } from '../../runtime/omarchy-theme.js';
import type { PiiRedactor } from '../../runtime/pii-redactor.js';
import type { PtyManager } from '../../runtime/pty-manager.js';
import type { SafetyGuard } from '../../runtime/safety-guard.js';
import type { ScriptSandbox } from '../../runtime/script-sandbox.js';
import type { VoiceInputAdapter } from '../../runtime/voice-adapter.js';
import type { WorktreeManager } from '../../runtime/worktree-manager.js';
import type { GrillManager } from '../../skills/grill-manager.js';
import type { SkillRegistry } from '../../skills/skill-registry.js';
import type { OmniDatabase } from '../../storage/database.js';
import type { MemoryService } from '../../storage/memory-service.js';
import type { ObjectStore } from '../../storage/object-store.js';
import type { SessionTree } from '../../storage/session-tree.js';
import type {
  AppLocale,
  AppSettings,
  ArtifactCategory,
  CallerPrincipal,
  PermissionMode,
  StreamEventType,
  ThemeMode,
  UiMode,
} from '../../types.js';
import type { McpAppSandboxManager } from './sandbox.js';

export const MAX_JSON_BODY_BYTES = 10 * 1024 * 1024;
export const PAIRING_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PAIRING_TOKENS = 64;

export const MOBILE_ALLOWED_SCOPES = [
  'read:bootstrap',
  'read:sessions',
  'read:approvals',
  'write:approvals',
  'write:session_send',
  'read:runs',
  'read:sandbox',
  'read:snapshots',
  'read:documents',
  'ws:subscribe',
] as const;

const requestPrincipals = new WeakMap<IncomingMessage, CallerPrincipal>();

export function setRequestPrincipal(req: IncomingMessage, principal: CallerPrincipal): void {
  requestPrincipals.set(req, principal);
}

export function getRequestPrincipal(req: IncomingMessage): CallerPrincipal {
  return (
    requestPrincipals.get(req) ?? {
      actorId: 'local-master',
      role: 'master',
      scopes: ['*'],
      tokenId: 'master',
    }
  );
}

/**
 * External IM principals can ONLY check status or submit inbound IM events.
 * They can NEVER approve SafetyGuard actions or access local admin APIs.
 */
export function isImChannelRouteAllowed(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' && pathname === '/api/im/status') return true;
  if (m === 'POST' && /^\/api\/im\/channels\/[^/]+\/events$/.test(pathname)) return true;
  return false;
}

export function isMobileRouteAllowed(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET') {
    if (
      pathname === '/api/bootstrap' ||
      pathname === '/api/sessions' ||
      pathname === '/api/approvals' ||
      pathname === '/api/runs' ||
      pathname === '/api/metrics/cold-start' ||
      pathname === '/api/genes' ||
      pathname === '/api/settings' ||
      pathname === '/api/routing' ||
      pathname === '/api/documents'
    ) {
      return true;
    }
    if (
      /^\/api\/sessions\/[^/]+\/(?:tree|artifacts|queue|plans|checkpoints|citations|attachments)$/.test(
        pathname,
      )
    ) {
      return true;
    }
    if (/^\/api\/documents\/[^/]+(?:\/read)?$/.test(pathname)) {
      return true;
    }
    if (/^\/api\/citations\/[^/]+$/.test(pathname)) {
      return true;
    }
    if (/^\/api\/tool-outputs\/[^/]+\/read$/.test(pathname)) {
      return true;
    }
    if (/^\/api\/runs\/[^/]+(?:\/events)?$/.test(pathname)) {
      return true;
    }
    if (pathname.startsWith('/sandbox/') || pathname.startsWith('/snapshots/')) {
      return true;
    }
    return false;
  }

  if (m === 'POST') {
    // Existing mobile companion approval + session send/abort flows ONLY
    if (/^\/api\/approvals\/[^/]+\/decide$/.test(pathname)) {
      return true;
    }
    if (/^\/api\/sessions\/[^/]+\/(?:send|abort)$/.test(pathname)) {
      return true;
    }
    return false;
  }

  return false;
}

export function assertMasterPrincipal(req: IncomingMessage, actionLabel: string): CallerPrincipal {
  const principal = getRequestPrincipal(req);
  if (principal.role !== 'master') {
    throw new HttpRequestError(
      403,
      `Forbidden: ${principal.role} credential (${principal.actorId}) cannot perform ${actionLabel}`,
    );
  }
  return principal;
}

export const VALID_ARTIFACT_CATEGORIES = new Set<ArtifactCategory>([
  'web',
  'game',
  'poster',
  'motion',
  'blueprint',
]);

export class HttpRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface DaemonRouteContext {
  config: AppConfig;
  token: string;
  getBoundHost: () => string;
  getBoundPort: () => number;
  db: OmniDatabase;
  objectStore: ObjectStore;
  documentService: DocumentService;
  sessionTree: SessionTree;
  safetyGuard: SafetyGuard;
  piiRedactor: PiiRedactor;
  omarchyWatcher: OmarchyThemeWatcher;
  geneCatalog: GeneCatalog;
  gatewayPool: GatewayPool;
  roleRequestService: RoleRequestService;
  orchestrator: Orchestrator;
  toolRegistry: ToolRegistry;
  handoff: HandoffManager;
  agentLoop: AgentLoop;
  coreExecutor: CoreToolExecutor;
  scriptSandbox: ScriptSandbox;
  hookManager: HookManager;
  worktreeManager: WorktreeManager;
  recipeEngine: RecipeEngine;
  extensionManager: ExtensionManager;
  acpManager: AcpManager;
  lspManager: LspManager;
  ragEngine: LocalRagEngine;
  mcpClient: McpClientManager;
  skillRegistry: SkillRegistry;
  grillManager: GrillManager;
  webResearchClient: WebResearchClient;
  researchEngine: ResearchEngine;
  memoryService: MemoryService;
  localScheduler: LocalScheduler;
  swarmCoordinator: SwarmCoordinator;
  browserManager: ControlledBrowserManager;
  ptyManager: PtyManager;
  livePilotBridge: LivePilotBridge;
  voiceAdapter: VoiceInputAdapter;
  repoMapService: RepoMapService;
  localModelLifecycle: LocalModelLifecycleManager;
  imBridge: ImBridgeManager;
  a2aBridge: A2aBridgeManager;
  mcpAppSandbox: McpAppSandboxManager;
  emitEvent: (sessionId: string, type: StreamEventType, payload: Record<string, unknown>) => void;
  resolveWorkspaceDir: (sessionId?: string) => string;
  getAppSettings: (includePersonal?: boolean) => AppSettings;
  saveAppSettings: (patch: Record<string, unknown>) => AppSettings;
  detectLanIpv4Host: () => string;
  issuePairingToken: () => string;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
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
  return { _value: parsed };
}

export function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpRequestError(400, 'Malformed URL segment');
  }
}

export function isValidThemeMode(v: unknown): v is ThemeMode {
  return v === 'omarchy' || v === 'system' || v === 'dark' || v === 'light';
}

export function isValidUiMode(v: unknown): v is UiMode {
  return v === 'control' || v === 'visual';
}

export function isValidPermissionMode(v: unknown): v is PermissionMode {
  return v === 'readonly' || v === 'workspace' || v === 'auto';
}

export function isValidLocale(v: unknown): v is AppLocale {
  return v === 'zh-CN' || v === 'en';
}

export function createPairingToken(): string {
  return crypto.randomBytes(32).toString('hex');
}
