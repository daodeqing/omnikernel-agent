import type {
  A2aArtifactRecord,
  A2aEndpointRecord,
  A2aTaskRecord,
  AcpWorkerInfo,
  AppLocale,
  AppSettings,
  ApprovalRecord,
  ArenaRunRequest,
  ArenaRunResult,
  ArtifactCategory,
  ArtifactRecord,
  AttachmentInput,
  BootstrapPayload,
  BrowserActionKind,
  BrowserAdapterMode,
  BrowserDslStreamResult,
  BrowserElementRef,
  BrowserEvidenceRecord,
  BrowserPageSnapshot,
  BrowserSessionView,
  CheckpointRecord,
  CitationRecord,
  ColdStartBreakdown,
  CrossReviewResult,
  DocumentParserConfig,
  DocumentRecord,
  DocumentVersionRecord,
  DurableRunDetail,
  DurableRunEventRecord,
  DurableRunRecord,
  DurableRunStatus,
  ExtensionSummary,
  GatewayEndpoint,
  GatewayProtocol,
  GeneDefinition,
  GitDiffResult,
  GrillSessionState,
  HandoffDraft,
  HookDefinition,
  ImChannelRecord,
  ImInboxDraftRecord,
  ImPlatform,
  InboxReviewItem,
  LivePilotAuditRecord,
  LivePilotCapabilities,
  DesktopWindow,
  DesktopSnapshot,
  LivePilotSessionView,
  LocalModelLifecycleStatus,
  LspDiagnostic,
  LspStatus,
  McpAppInstanceView,
  McpServerRecord,
  McpTransport,
  McpUiResource,
  MemoryRecord,
  MemoryScope,
  MemorySourceType,
  MemoryStatus,
  MessageAttachmentRecord,
  MessageRecord,
  ModelRole,
  ModelRoutingConfig,
  PermissionMode,
  PlanProposal,
  PlanStep,
  PtyBackendKind,
  PtyReconnectResult,
  PtySessionView,
  QueuedMessage,
  RagChunk,
  RagQueryResult,
  RagStatus,
  RecipeRunResult,
  RecipeSummary,
  RepoMapResult,
  RepoSymbolEntry,
  ResearchRunView,
  ResolvedCitationView,
  ScheduleExecutionRecord,
  ScheduleKind,
  ScheduleMisfirePolicy,
  ScheduleOccurrencePreview,
  ScheduleView,
  ScriptRunResult,
  SendMode,
  SessionInboxItem,
  SessionRecord,
  SkillIndexEntry,
  SkillRootConfig,
  SkillScanRejection,
  SpaceRecord,
  SwarmCandidatePatchRecord,
  SwarmRunRecord,
  SwarmRunView,
  UiMode,
  UploadSessionRecord,
  VoiceInputConfig,
  VoiceInputStatus,
  VoiceProviderMode,
  WebFetchOutcome,
  WebSearchConfig,
  WebSearchResultItem,
  WorkspaceFileContent,
  WorkspaceFileEntry,
  WorktreeInfo,
} from '../../../src/types';

export type { GatewayProtocol, GitDiffResult };

export interface TauriDaemonBridge {
  token?: string;
  baseUrl?: string;
  isTauri?: boolean;
  openStandalone?: (url: string, title?: string) => Promise<void>;
}

interface TauriInvokeLike {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __OMNIKERNEL_DAEMON__?: TauriDaemonBridge;
    __TAURI__?: { core?: TauriInvokeLike };
    __TAURI_INTERNALS__?: TauriInvokeLike;
  }
}

export interface MobilePairingInfo {
  url: string;
  lanHost: string;
  port: number;
  pairingToken: string;
  allowedLan: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class ApiAuthError extends ApiError {
  constructor(status: number, message = 'Unauthorized') {
    super(status, message, 'UNAUTHORIZED');
    this.name = 'ApiAuthError';
  }
}

const TOKEN_STORAGE_KEY = 'omnikernel_daemon_token';
let inMemoryToken: string | null = null;
const unauthorizedListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && window.__OMNIKERNEL_DAEMON__?.baseUrl) {
    return window.__OMNIKERNEL_DAEMON__.baseUrl.replace(/\/+$/, '');
  }
  return '';
}

export function resolveDaemonUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalized}` : normalized;
}

export async function openTauriSandboxWindow(url: string, title: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (window.__OMNIKERNEL_DAEMON__?.openStandalone) {
    await window.__OMNIKERNEL_DAEMON__.openStandalone(url, title);
    return true;
  }
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke === 'function') {
    try {
      await invoke('open_sandbox_window', { url, title });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function getAuthToken(): string {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken && urlToken.trim().length > 0) {
      inMemoryToken = urlToken.trim();
      try {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, inMemoryToken);
      } catch {
        // Ignore storage restrictions
      }
      params.delete('token');
      const remaining = params.toString();
      const nextUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
      return inMemoryToken;
    }

    const tauriToken = window.__OMNIKERNEL_DAEMON__?.token;
    if (tauriToken && tauriToken.trim().length > 0) {
      inMemoryToken = tauriToken.trim();
      return inMemoryToken;
    }

    if (inMemoryToken) {
      return inMemoryToken;
    }

    try {
      const stored = sessionStorage.getItem(TOKEN_STORAGE_KEY);
      if (stored && stored.trim().length > 0) {
        inMemoryToken = stored.trim();
        return inMemoryToken;
      }
    } catch {
      // Ignore storage restrictions
    }
  }
  return inMemoryToken ?? '';
}

export function setAuthToken(token: string): void {
  const clean = token.trim();
  inMemoryToken = clean;
  if (typeof window !== 'undefined') {
    try {
      if (clean) {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, clean);
      } else {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch {
      // Ignore storage restrictions
    }
  }
}

export function clearAuthToken(): void {
  setAuthToken('');
}

export function buildAuthorizedUrl(path: string): string {
  const resolved = resolveDaemonUrl(path);
  const token = getAuthToken();
  if (!token || /[?&]token=/.test(resolved)) {
    return resolved;
  }
  const sep = resolved.includes('?') ? '&' : '?';
  return `${resolved}${sep}token=${encodeURIComponent(token)}`;
}

export interface SideAnswer {
  includedMessages?: number;
  truncated?: boolean;
  text: string;
  model: string;
  gatewayId: string;
  promptTokens: number;
  completionTokens: number;
  estimatedUsd: number;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  requireAuth = true,
  handledCodes: readonly string[] = [],
): Promise<T> {
  const token = getAuthToken();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (requireAuth && token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(resolveDaemonUrl(path), {
    ...options,
    headers,
  });

  if (res.status === 401) {
    for (const listener of unauthorizedListeners) {
      listener();
    }
    throw new ApiAuthError(res.status, 'Daemon authentication required (401)');
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : await res.text().catch(() => '');

  if (!res.ok) {
    const errObj = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    const msg =
      (typeof errObj.error === 'string' && errObj.error) ||
      (typeof errObj.message === 'string' && errObj.message) ||
      (typeof data === 'string' && data) ||
      `HTTP ${res.status}`;
    const code = typeof errObj.code === 'string' ? errObj.code : undefined;
    if (code && errObj.ok === false && handledCodes.includes(code)) return data as T;
    throw new ApiError(res.status, msg, code);
  }

  return data as T;
}

function unwrapField<T>(val: unknown, key: string): T {
  if (val && typeof val === 'object' && !Array.isArray(val) && key in val) {
    return (val as Record<string, unknown>)[key] as T;
  }
  return val as T;
}

export const api = {
  getHealth(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>('/healthz', {}, false);
  },

  getBootstrap(): Promise<BootstrapPayload> {
    return requestJson<BootstrapPayload>('/api/bootstrap');
  },

  createProject(input: { name: string; workspacePath?: string; instructions?: string; uiMode: UiMode }) {
    return requestJson<{ space: SpaceRecord; session: SessionRecord }>('/api/desktop/projects', { method: 'POST', body: JSON.stringify(input) });
  },
  newIndependentChat(uiMode: UiMode) {
    return requestJson<SessionRecord>('/api/desktop/chat', { method: 'POST', body: JSON.stringify({ uiMode }) });
  },
  searchChats(query: string) {
    return requestJson<{ ids: string[] }>('/api/desktop/search', { method: 'POST', body: JSON.stringify({ query }) });
  },
  previewArchive(activeId: string) {
    return requestJson<{ candidates: { id: string; updatedAt: number; spaceId: string; project: string; title: string }[];
      skipped: number }>('/api/desktop/archive-batch', { method: 'POST', body: JSON.stringify({ activeId, action: 'preview' }) });
  },
  changeArchive(activeId: string, items: { id: string; updatedAt: number }[], undoAt?: number) {
    return requestJson<{ changed: { id: string; updatedAt: number }[]; archivedAt: number }>('/api/desktop/archive-batch', {
      method: 'POST', body: JSON.stringify({ action: undoAt === undefined ? 'archive' : 'undo', activeId,
        confirmed: true, items: items.map(({ id, updatedAt }) => ({ id, updatedAt })), archivedAt: undoAt }),
    });
  },
  autoArchive(activeId: string) {
    return requestJson<{ archived: number }>('/api/desktop/auto-archive', { method: 'POST', body: JSON.stringify({ activeId }) });
  },
  folders(path: string) {
    return requestJson<{ folder: string; parent: string; children: { name: string; path: string }[] }>(
      '/api/desktop/folders', { method: 'POST', body: JSON.stringify({ path }) });
  },
  checkWorkspaceTools() {
    return requestJson<{ node: string; sqlite: string; arch: string; platform: string;
      terminal: { preferredBackend: string; rustPortablePtyAvailable: boolean; pythonPtyHelperAvailable: boolean } }>('/api/desktop/tools');
  },
  desktopStorage() {
    return requestJson<{ messages: number; chats: number; databaseBytes: number; documents: number; platform: string; defaultFolder: string }>('/api/desktop/storage');
  },
  importChat(input: { spaceId: string; title: string; confirmed: true; messages: { role: string; content: string }[] }) {
    return requestJson<SessionRecord>('/api/desktop/import', { method: 'POST', body: JSON.stringify(input) });
  },

  async createSpace(input: {
    name: string;
    workspacePath: string;
    memoryBankMd?: string;
  }): Promise<SpaceRecord> {
    const res = await requestJson<SpaceRecord | { space: SpaceRecord }>('/api/spaces', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrapField<SpaceRecord>(res, 'space');
  },

  async updateSpace(
    id: string,
    patch: { name?: string; workspacePath?: string; memoryBankMd?: string; projectInstructions?: string },
  ): Promise<SpaceRecord> {
    const res = await requestJson<SpaceRecord | { space: SpaceRecord }>(
      `/api/spaces/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
    return unwrapField<SpaceRecord>(res, 'space');
  },

  deleteSpace(id: string): Promise<{ deleted: boolean; reason?: string }> {
    return requestJson(`/api/spaces/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getSpaceGitDiff(spaceId: string): Promise<GitDiffResult> {
    return requestJson<GitDiffResult>(`/api/spaces/${encodeURIComponent(spaceId)}/git-diff`);
  },

  revertSpaceGitFile(
    spaceId: string,
    filePath: string,
  ): Promise<{ ok: boolean; filePath: string; action: 'checkout' | 'removed' }> {
    return requestJson(`/api/spaces/${encodeURIComponent(spaceId)}/git-revert`, {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    });
  },

  async listSessions(spaceId?: string): Promise<SessionInboxItem[]> {
    const query = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    const res = await requestJson<SessionInboxItem[] | { sessions: SessionInboxItem[] }>(
      `/api/sessions${query}`,
    );
    return unwrapField<SessionInboxItem[]>(res, 'sessions');
  },

  async createSession(input: {
    spaceId?: string;
    title: string;
    autoTitle?: boolean;
    uiMode?: UiMode;
    permissionMode?: PermissionMode;
    modelId?: string | null;
  }): Promise<SessionRecord> {
    const res = await requestJson<SessionRecord | { session: SessionRecord }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrapField<SessionRecord>(res, 'session');
  },

  async updateSession(
    id: string,
    patch: Partial<
      Pick<
        SessionRecord,
        'title' | 'status' | 'active_leaf_id' | 'ui_mode' | 'permission_mode' | 'model_id' | 'reasoning_effort'
      >
    > & { pinned?: boolean; archived?: boolean },
  ): Promise<SessionRecord> {
    const res = await requestJson<SessionRecord | { session: SessionRecord }>(
      `/api/sessions/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
    return unwrapField<SessionRecord>(res, 'session');
  },

  deleteSession(id: string): Promise<{ deleted: boolean; replacementSession?: SessionRecord }> {
    return requestJson(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getSessionTree(sessionId: string): Promise<{
    sessionId: string;
    activeLeafId: string | null;
    nodes: MessageRecord[];
    checkpoints: CheckpointRecord[];
    attachments?: MessageAttachmentRecord[];
    citations?: CitationRecord[];
  }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/tree`);
  },

  forkSession(
    sessionId: string,
    fromMessageId: string,
    branchLabel?: string,
  ): Promise<{ branchNode: MessageRecord; activeLeafId: string; parentId: string }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST',
      body: JSON.stringify({ fromMessageId, branchLabel }),
    });
  },

  async selectLeaf(sessionId: string, leafId: string): Promise<SessionRecord> {
    const res = await requestJson<SessionRecord | { session: SessionRecord }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/select-leaf`,
      {
        method: 'POST',
        body: JSON.stringify({ leafId }),
      },
    );
    return unwrapField<SessionRecord>(res, 'session');
  },

  deleteNode(
    sessionId: string,
    nodeId: string,
  ): Promise<{ deletedIds: string[]; newActiveLeafId: string | null }> {
    return requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'DELETE',
      },
    );
  },

  bindSessionWorktree(
    sessionId: string,
    input: { worktreeId?: string | null; unbind?: boolean; baseBranch?: string; branchName?: string },
  ): Promise<{ session: SessionRecord; worktree: WorktreeInfo | null }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/worktree`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getSessionGitDiff(sessionId: string): Promise<GitDiffResult> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/git-diff`);
  },

  revertSessionGitFile(
    sessionId: string,
    filePath: string,
  ): Promise<{ reverted: boolean; action: 'restored' | 'deleted'; filePath: string }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/git-revert`, {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    });
  },

  listWorkspaceFiles(
    sessionId: string,
    dir = '',
  ): Promise<{ workspacePath: string; dir: string; entries: WorkspaceFileEntry[] }> {
    const q = dir ? `?dir=${encodeURIComponent(dir)}` : '';
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/files${q}`);
  },

  readWorkspaceFileContent(sessionId: string, filePath: string): Promise<WorkspaceFileContent> {
    return requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/file-content?path=${encodeURIComponent(filePath)}`,
    );
  },

  searchWorkspaceFiles(
    sessionId: string,
    query = '',
    limit = 20,
  ): Promise<{ files: Array<{ path: string; name: string; score: number }> }> {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    params.set('limit', String(limit));
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/files/search?${params.toString()}`);
  },

  writeWorkspaceFile(
    sessionId: string,
    filePath: string,
    content: string,
  ): Promise<{ ok: boolean; path: string; size: number; checkpointId: string }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/files/write`, {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content }),
    });
  },

  temporaryChat(input: {
    gatewayId: string; modelId: string; baseUrl: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  }, signal: AbortSignal): Promise<{ text: string; truncated: boolean; model: string; estimatedUsd: number; budget: BootstrapPayload['budget'] }> {
    return requestJson('/api/temporary-chat', { method: 'POST', signal, cache: 'no-store', body: JSON.stringify(input) });
  },

  askSideQuestion(sessionId: string, content: string, locale: AppLocale, signal: AbortSignal):
    Promise<{ sideAnswer: SideAnswer; budget: BootstrapPayload['budget'] }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/send`, {
      method: 'POST', signal, body: JSON.stringify({ content, locale }),
    });
  },

  sendMessage(
    sessionId: string,
    input: {
      content: string;
      mode?: SendMode;
      roleOverride?: ModelRole;
      modelOverride?: string;
      piiRedaction?: boolean;
      memoryDisabled?: boolean;
      attachments?: AttachmentInput[];
      attachmentIds?: string[];
      locale?: AppLocale;
    },
  ): Promise<{
    accepted: boolean;
    mode: SendMode;
    runId?: string;
    message?: MessageRecord;
    queued?: QueuedMessage;
    command?: string;
    strictHonesty?: boolean;
    plan?: PlanProposal;
    review?: CrossReviewResult;
    error?: string;
  }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/send`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getQueue(sessionId: string): Promise<{ steeringCount: number; queued: QueuedMessage[] }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/queue`);
  },

  cancelQueued(sessionId: string, itemId: string): Promise<{ ok: boolean }> {
    return requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    );
  },

  abortRun(sessionId: string): Promise<{ aborted: boolean }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async listPlans(sessionId: string): Promise<PlanProposal[]> {
    const res = await requestJson<PlanProposal[] | { plans: PlanProposal[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plans`,
    );
    return unwrapField<PlanProposal[]>(res, 'plans');
  },

  async proposePlan(
    sessionId: string,
    input: { goal: string; modelOverride?: string; locale?: AppLocale },
  ): Promise<PlanProposal> {
    const res = await requestJson<PlanProposal | { plan: PlanProposal }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<PlanProposal>(res, 'plan');
  },

  async annotatePlanStep(
    sessionId: string,
    input: { planId: string; stepId: string; note: string },
  ): Promise<PlanProposal> {
    const res = await requestJson<PlanProposal | { plan: PlanProposal }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/annotate`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<PlanProposal>(res, 'plan');
  },

  async updatePlanStepStatus(
    sessionId: string,
    input: { planId: string; stepId: string; status: NonNullable<PlanStep['status']> },
  ): Promise<PlanProposal> {
    const res = await requestJson<PlanProposal | { plan: PlanProposal }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/step`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<PlanProposal>(res, 'plan');
  },

  async approvePlan(
    sessionId: string,
    input: { planId: string; mode: 'execute' | 'revise' },
  ): Promise<PlanProposal> {
    const res = await requestJson<PlanProposal | { plan: PlanProposal }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/approve`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<PlanProposal>(res, 'plan');
  },

  async draftHandoff(sessionId: string, suggestedTargetModelId?: string): Promise<HandoffDraft> {
    const res = await requestJson<HandoffDraft | { draft: HandoffDraft }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/handoff/draft`,
      {
        method: 'POST',
        body: JSON.stringify({ suggestedTargetModelId }),
      },
    );
    return unwrapField<HandoffDraft>(res, 'draft');
  },

  commitHandoff(
    sessionId: string,
    input: {
      markdown: string;
      targetModelId?: string;
      targetSpaceId?: string;
      title?: string;
    },
  ): Promise<{ session: SessionRecord; initialMessage: MessageRecord }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/handoff/commit`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async runCrossReview(sessionId: string, reviewerModelId?: string): Promise<CrossReviewResult> {
    const res = await requestJson<CrossReviewResult | { review: CrossReviewResult }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/review`,
      {
        method: 'POST',
        body: JSON.stringify({ reviewerModelId }),
      },
    );
    return unwrapField<CrossReviewResult>(res, 'review');
  },

  async runArena(req: ArenaRunRequest): Promise<ArenaRunResult> {
    const res = await requestJson<ArenaRunResult | { result: ArenaRunResult }>('/api/arena/run', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    return unwrapField<ArenaRunResult>(res, 'result');
  },

  async listApprovals(sessionId?: string): Promise<ApprovalRecord[]> {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    const res = await requestJson<ApprovalRecord[] | { approvals: ApprovalRecord[] }>(
      `/api/approvals${q}`,
    );
    return unwrapField<ApprovalRecord[]>(res, 'approvals');
  },

  async decideApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ): Promise<ApprovalRecord> {
    const res = await requestJson<ApprovalRecord | { approval: ApprovalRecord }>(
      `/api/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      },
    );
    return unwrapField<ApprovalRecord>(res, 'approval');
  },

  async listCheckpoints(sessionId: string): Promise<CheckpointRecord[]> {
    const res = await requestJson<CheckpointRecord[] | { checkpoints: CheckpointRecord[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
    );
    return unwrapField<CheckpointRecord[]>(res, 'checkpoints');
  },

  undoCheckpoint(
    checkpointId: string,
  ): Promise<{ checkpoint: CheckpointRecord; restoredPath: string; action: 'restored' | 'deleted' }> {
    return requestJson(`/api/checkpoints/${encodeURIComponent(checkpointId)}/undo`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async listArtifacts(sessionId: string): Promise<ArtifactRecord[]> {
    const res = await requestJson<ArtifactRecord[] | { artifacts: ArtifactRecord[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`,
    );
    return unwrapField<ArtifactRecord[]>(res, 'artifacts');
  },

  async createArtifact(
    sessionId: string,
    input: { title: string; category: ArtifactCategory; html: string; stepCaption?: string },
  ): Promise<ArtifactRecord> {
    const res = await requestJson<ArtifactRecord | { artifact: ArtifactRecord }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<ArtifactRecord>(res, 'artifact');
  },

  captureArtifactSnapshot(artifactId: string): Promise<{
    artifact: ArtifactRecord;
    snapshot?: { filename: string; filePath: string; mimeType: string; fallback: boolean };
  }> {
    return requestJson(`/api/artifacts/${encodeURIComponent(artifactId)}/snapshot`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async getGateways(): Promise<GatewayEndpoint[]> {
    const res = await requestJson<GatewayEndpoint[] | { gateways: GatewayEndpoint[] }>(
      '/api/gateways',
    );
    return unwrapField<GatewayEndpoint[]>(res, 'gateways');
  },

  async saveGateways(gateways: GatewayEndpoint[]): Promise<GatewayEndpoint[]> {
    const res = await requestJson<GatewayEndpoint[] | { gateways: GatewayEndpoint[] }>(
      '/api/gateways',
      {
        method: 'PUT',
        body: JSON.stringify({ gateways }),
      },
    );
    return unwrapField<GatewayEndpoint[]>(res, 'gateways');
  },

  probeGatewayModels(gateways: GatewayEndpoint[]): Promise<{ endpoints: GatewayEndpoint[]; models: string[] }> {
    return requestJson('/api/gateways/models', { method: 'POST', body: JSON.stringify({ gateways }) });
  },

  checkChat(target: { gatewayId: string; baseUrl: string; modelId: string }): Promise<{
    ok: true; latencyMs: number; promptTokens: number; completionTokens: number;
    estimatedUsd: number | null; budget: BootstrapPayload['budget'];
  }> {
    return requestJson('/api/gateways/check-chat', { method: 'POST', body: JSON.stringify(target) });
  },

  discoverGateways(autoAssign = true): Promise<{
    endpoints: GatewayEndpoint[];
    models: string[];
    discoveredProviders: string[];
    routing: ModelRoutingConfig;
  }> {
    return requestJson('/api/gateways/discover', {
      method: 'POST',
      body: JSON.stringify({ autoAssign }),
    });
  },

  togglePlayground(enabled: boolean): Promise<{
    enabled: boolean;
    gateways: GatewayEndpoint[];
    settings: AppSettings;
  }> {
    return requestJson('/api/gateways/playground', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  getDaemonLogs(lines = 120): Promise<{ logPath: string; lines: string[] }> {
    return requestJson(`/api/logs?lines=${lines}`);
  },

  async getRouting(): Promise<ModelRoutingConfig> {
    const res = await requestJson<ModelRoutingConfig | { routing: ModelRoutingConfig }>(
      '/api/routing',
    );
    return unwrapField<ModelRoutingConfig>(res, 'routing');
  },

  async saveRouting(routing: ModelRoutingConfig): Promise<ModelRoutingConfig> {
    const res = await requestJson<ModelRoutingConfig | { routing: ModelRoutingConfig }>(
      '/api/routing',
      {
        method: 'PUT',
        body: JSON.stringify(routing),
      },
    );
    return unwrapField<ModelRoutingConfig>(res, 'routing');
  },

  async getSettings(): Promise<AppSettings> {
    const res = await requestJson<AppSettings | { settings: AppSettings }>('/api/settings');
    return unwrapField<AppSettings>(res, 'settings');
  },

  async saveSettings(settings: Omit<Partial<AppSettings>, 'conversation' | 'desktop'> & {
    desktop?: Partial<AppSettings['desktop']>;
    conversation?: Partial<AppSettings['conversation']>;
  }): Promise<AppSettings> {
    const res = await requestJson<AppSettings | { settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    return unwrapField<AppSettings>(res, 'settings');
  },

  async listGenes(): Promise<GeneDefinition[]> {
    const res = await requestJson<GeneDefinition[] | { genes: GeneDefinition[] }>('/api/genes');
    return unwrapField<GeneDefinition[]>(res, 'genes');
  },

  async patchGene(
    id: string,
    patch: { enabled?: boolean; config?: Record<string, unknown> },
  ): Promise<GeneDefinition> {
    const res = await requestJson<GeneDefinition | { gene: GeneDefinition }>(
      `/api/genes/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
    return unwrapField<GeneDefinition>(res, 'gene');
  },

  getColdStartMetrics(): Promise<ColdStartBreakdown> {
    return requestJson('/api/metrics/cold-start');
  },

  getMobilePairing(): Promise<MobilePairingInfo> {
    return requestJson('/api/mobile/pairing');
  },

  // --- Worktrees, Extensions (/reload), Hooks, Recipes, Batch Scripts ---

  async listWorktrees(): Promise<WorktreeInfo[]> {
    const res = await requestJson<WorktreeInfo[] | { worktrees: WorktreeInfo[] }>('/api/worktrees');
    return unwrapField<WorktreeInfo[]>(res, 'worktrees');
  },

  async createWorktree(input: {
    sessionId: string;
    baseBranch?: string;
    branchName?: string;
  }): Promise<WorktreeInfo> {
    const res = await requestJson<WorktreeInfo | { worktree: WorktreeInfo }>('/api/worktrees', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrapField<WorktreeInfo>(res, 'worktree');
  },

  gcWorktrees(input: {
    maxAgeMs?: number;
    maxDiskBytes?: number;
    forceAllIdle?: boolean;
  } = {}): Promise<{ prunedIds: string[]; reclaimedBytes?: number; remaining?: WorktreeInfo[] }> {
    return requestJson('/api/worktrees/gc', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listExtensions(): Promise<ExtensionSummary[]> {
    const res = await requestJson<ExtensionSummary[] | { extensions: ExtensionSummary[] }>(
      '/api/extensions',
    );
    return unwrapField<ExtensionSummary[]>(res, 'extensions');
  },

  reloadExtensions(): Promise<{
    extensions: ExtensionSummary[];
    reloadedAt?: number;
    toolsCount?: number;
  }> {
    return requestJson('/api/extensions/reload', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async getExtensionGuide(): Promise<string> {
    const res = await requestJson<string | { markdown?: string; guide?: string; content?: string }>(
      '/api/extensions/guide',
    );
    if (typeof res === 'string') return res;
    return res.markdown ?? res.guide ?? res.content ?? '';
  },

  async listHooks(): Promise<HookDefinition[]> {
    const res = await requestJson<HookDefinition[] | { hooks: HookDefinition[] }>('/api/hooks');
    return unwrapField<HookDefinition[]>(res, 'hooks');
  },

  async saveHooks(hooks: HookDefinition[]): Promise<HookDefinition[]> {
    const res = await requestJson<HookDefinition[] | { hooks: HookDefinition[] }>('/api/hooks', {
      method: 'PUT',
      body: JSON.stringify({ hooks }),
    });
    return unwrapField<HookDefinition[]>(res, 'hooks');
  },

  async listRecipes(): Promise<RecipeSummary[]> {
    const res = await requestJson<RecipeSummary[] | { recipes: RecipeSummary[] }>('/api/recipes');
    return unwrapField<RecipeSummary[]>(res, 'recipes');
  },

  async runRecipe(input: {
    recipeId: string;
    params?: Record<string, unknown>;
    sessionId?: string;
    pauseOnApproval?: boolean;
  }): Promise<RecipeRunResult> {
    const res = await requestJson<RecipeRunResult | { result: RecipeRunResult }>(
      '/api/recipes/run',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    if (res && typeof res === 'object' && 'recipeId' in res && 'steps' in res) {
      return res;
    }
    return unwrapField<RecipeRunResult>(res, 'result');
  },

  async listRuns(filter?: {
    sessionId?: string;
    status?: DurableRunStatus;
    limit?: number;
  }): Promise<DurableRunRecord[]> {
    const qs = new URLSearchParams();
    if (filter?.sessionId) qs.set('sessionId', filter.sessionId);
    if (filter?.status) qs.set('status', filter.status);
    if (filter?.limit) qs.set('limit', String(filter.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await requestJson<{ runs: DurableRunRecord[] }>(`/api/runs${suffix}`);
    return Array.isArray(res?.runs) ? res.runs : [];
  },

  createRun(input: {
    recipeId: string;
    params?: Record<string, unknown>;
    sessionId?: string;
    pauseOnApproval?: boolean;
  }): Promise<RecipeRunResult & { run?: DurableRunRecord }> {
    return requestJson('/api/runs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getRun(runId: string): Promise<DurableRunDetail> {
    return requestJson(`/api/runs/${encodeURIComponent(runId)}`);
  },

  getRunEvents(
    runId: string,
    afterSeq = 0,
    limit = 500,
  ): Promise<{ runId: string; events: DurableRunEventRecord[]; nextSeq: number }> {
    return requestJson(
      `/api/runs/${encodeURIComponent(runId)}/events?afterSeq=${afterSeq}&limit=${limit}`,
    );
  },

  cancelRun(runId: string): Promise<{ run: DurableRunRecord }> {
    return requestJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  resumeRun(
    runId: string,
    input: { pauseOnApproval?: boolean } = {},
  ): Promise<RecipeRunResult & { run?: DurableRunRecord }> {
    return requestJson(`/api/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  replayRun(runId: string): Promise<{
    sourceRunId: string;
    replayRunId: string;
    offline: true;
    requestsSent: 0;
    status: DurableRunStatus;
    steps: Array<{
      stepId: string;
      status: string;
      modelRole: string | null;
      modelId: string | null;
      outputData?: unknown;
      outputText: string | null;
      promptTokens: number;
      completionTokens: number;
      microUsd: number;
    }>;
  }> {
    return requestJson(`/api/runs/${encodeURIComponent(runId)}/replay`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async runScriptMode(input: {
    code: string;
    sessionId?: string;
    timeoutMs?: number;
  }): Promise<ScriptRunResult> {
    const res = await requestJson<ScriptRunResult | { data: ScriptRunResult }>(
      '/api/script-mode/run',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    if (res && typeof res === 'object' && 'logs' in res && 'ok' in res) {
      return res;
    }
    return unwrapField<ScriptRunResult>(res, 'data');
  },

  // --- External CLIs, On-Demand Diagnostics, Local Docs ---

  async listAcpWorkers(): Promise<AcpWorkerInfo[]> {
    const res = await requestJson<AcpWorkerInfo[] | { workers: AcpWorkerInfo[] }>(
      '/api/acp/workers',
    );
    return unwrapField<AcpWorkerInfo[]>(res, 'workers');
  },

  async detectAcpWorkers(): Promise<AcpWorkerInfo[]> {
    const res = await requestJson<AcpWorkerInfo[] | { workers: AcpWorkerInfo[] }>(
      '/api/acp/workers/detect',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    );
    return unwrapField<AcpWorkerInfo[]>(res, 'workers');
  },

  async registerAcpWorker(input: {
    id?: string;
    name: string;
    provider?: AcpWorkerInfo['provider'];
    protocol?: 'acp' | 'cli';
    command: string;
    args?: string[];
  }): Promise<AcpWorkerInfo> {
    const res = await requestJson<AcpWorkerInfo | { worker: AcpWorkerInfo }>(
      '/api/acp/workers',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapField<AcpWorkerInfo>(res, 'worker');
  },

  removeAcpWorker(workerId: string): Promise<{ removed: boolean }> {
    return requestJson(`/api/acp/workers/${encodeURIComponent(workerId)}`, {
      method: 'DELETE',
    });
  },

  promptAcpWorker(
    workerId: string,
    input: { prompt: string; cwd?: string; timeoutMs?: number },
  ): Promise<{
    ok: boolean;
    output: string;
    sessionId?: string;
    error?: string;
    latencyMs?: number;
  }> {
    return requestJson(`/api/acp/workers/${encodeURIComponent(workerId)}/prompt`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async getLspStatus(): Promise<LspStatus> {
    const res = await requestJson<LspStatus | { status: LspStatus }>('/api/lsp/status');
    if (res && typeof res === 'object' && 'servers' in res && 'active' in res) {
      return res;
    }
    return unwrapField<LspStatus>(res, 'status');
  },

  diagnoseFile(input: {
    filePath: string;
    workspaceDir?: string;
  }): Promise<{ diagnostics: LspDiagnostic[]; formatted: string; status: LspStatus }> {
    return requestJson('/api/lsp/diagnose', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async sleepLsp(): Promise<LspStatus> {
    const res = await requestJson<LspStatus | { status: LspStatus }>('/api/lsp/sleep', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res && typeof res === 'object' && 'servers' in res && 'active' in res) {
      return res;
    }
    return unwrapField<LspStatus>(res, 'status');
  },

  async getRagStatus(): Promise<RagStatus> {
    const res = await requestJson<RagStatus | { status: RagStatus }>('/api/rag/status');
    if (res && typeof res === 'object' && 'documentsCount' in res && 'chunksCount' in res) {
      return res;
    }
    return unwrapField<RagStatus>(res, 'status');
  },

  async indexRagDirectory(input: {
    dirPath?: string;
    workspaceDir?: string;
  } = {}): Promise<RagStatus> {
    const res = await requestJson<RagStatus | { status: RagStatus }>('/api/rag/index', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    if (res && typeof res === 'object' && 'documentsCount' in res && 'chunksCount' in res) {
      return res;
    }
    return unwrapField<RagStatus>(res, 'status');
  },

  queryRag(input: { query: string; topK?: number }): Promise<RagQueryResult> {
    return requestJson('/api/rag/query', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listRagChunks(
    limit = 20,
    offset = 0,
  ): Promise<{ chunks: RagChunk[]; total?: number }> {
    return requestJson(`/api/rag/chunks?limit=${limit}&offset=${offset}`);
  },

  async sleepRag(): Promise<RagStatus> {
    const res = await requestJson<RagStatus | { status: RagStatus }>('/api/rag/sleep', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res && typeof res === 'object' && 'documentsCount' in res && 'chunksCount' in res) {
      return res;
    }
    return unwrapField<RagStatus>(res, 'status');
  },

  mergeWorktree(
    worktreeId: string,
    input: { workspaceDir?: string; commitMessage?: string } = {},
  ): Promise<{ ok: boolean; mergedBranch: string; baseBranch: string; summary: string }> {
    return requestJson(`/api/worktrees/${encodeURIComponent(worktreeId)}/merge`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  removeWorktree(worktreeId: string): Promise<{ removed: boolean }> {
    return requestJson(`/api/worktrees/${encodeURIComponent(worktreeId)}`, {
      method: 'DELETE',
    });
  },

  async listMcpServers(): Promise<McpServerRecord[]> {
    const res = await requestJson<McpServerRecord[] | { servers: McpServerRecord[] }>(
      '/api/mcp/servers',
    );
    return unwrapField<McpServerRecord[]>(res, 'servers');
  },

  saveMcpServer(input: {
    id?: string;
    name: string;
    transport: McpTransport;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
    enabled?: boolean;
    connect?: boolean;
  }): Promise<McpServerRecord> {
    return requestJson('/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  connectMcpServer(serverId: string): Promise<McpServerRecord> {
    return requestJson(`/api/mcp/servers/${encodeURIComponent(serverId)}/connect`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  disconnectMcpServer(serverId: string): Promise<McpServerRecord> {
    return requestJson(`/api/mcp/servers/${encodeURIComponent(serverId)}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  removeMcpServer(serverId: string): Promise<{ removed: boolean }> {
    return requestJson(`/api/mcp/servers/${encodeURIComponent(serverId)}`, {
      method: 'DELETE',
    });
  },

  async uploadFileResumable(
    file: File,
    opts: {
      spaceId?: string;
      sessionId?: string;
      onProgress?: (state: {
        stage: 'uploading' | 'parsing' | 'ready';
        progress: number;
        uploadId?: string;
      }) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<{
    upload: UploadSessionRecord;
    document: DocumentRecord;
    version: DocumentVersionRecord;
  }> {
    const token = getAuthToken();
    const createRes = await requestJson<{ upload: UploadSessionRecord }>('/api/uploads', {
      method: 'POST',
      body: JSON.stringify({
        spaceId: opts.spaceId,
        sessionId: opts.sessionId,
        filename: file.name || 'attachment.bin',
        mimeType: file.type || 'application/octet-stream',
        expectedSize: file.size,
      }),
      signal: opts.signal,
    });

    const upload = createRes.upload;
    const chunkSize = upload.chunk_size || 4 * 1024 * 1024;
    let offset = upload.received_bytes || 0;
    opts.onProgress?.({ stage: 'uploading', progress: 0, uploadId: upload.upload_id });

    try {
      while (offset < file.size) {
        if (opts.signal?.aborted) {
          throw new DOMException('Upload aborted', 'AbortError');
        }
        const nextEnd = Math.min(file.size, offset + chunkSize);
        const slice = file.slice(offset, nextEnd);
        const headers = new Headers({
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': String(offset),
        });
        if (token) headers.set('Authorization', `Bearer ${token}`);
        if (opts.spaceId) headers.set('X-Space-Id', opts.spaceId);

        const patchRes = await fetch(
          resolveDaemonUrl(`/api/uploads/${encodeURIComponent(upload.upload_id)}`),
          {
            method: 'PATCH',
            headers,
            body: slice,
            signal: opts.signal,
          },
        );

        if (patchRes.status === 409) {
          const headHeaders = new Headers();
          if (token) headHeaders.set('Authorization', `Bearer ${token}`);
          if (opts.spaceId) headHeaders.set('X-Space-Id', opts.spaceId);
          const headRes = await fetch(
            resolveDaemonUrl(`/api/uploads/${encodeURIComponent(upload.upload_id)}`),
            { method: 'HEAD', headers: headHeaders, signal: opts.signal },
          );
          const serverOffset = Number(headRes.headers.get('Upload-Offset') ?? '');
          if (Number.isInteger(serverOffset) && serverOffset >= 0 && serverOffset !== offset) {
            offset = serverOffset;
            continue;
          }
          const errData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
          throw new ApiError(409, String(errData.error || 'Upload offset conflict'), 'OFFSET_MISMATCH');
        }

        if (!patchRes.ok) {
          const errData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
          throw new ApiError(
            patchRes.status,
            String(errData.error || `Upload chunk failed (${patchRes.status})`),
            typeof errData.code === 'string' ? errData.code : undefined,
          );
        }

        const headerOffset = Number(patchRes.headers.get('Upload-Offset') ?? nextEnd);
        offset = Number.isInteger(headerOffset) ? headerOffset : nextEnd;
        const pct = file.size > 0 ? Math.min(99, Math.round((offset / file.size) * 100)) : 99;
        opts.onProgress?.({ stage: 'uploading', progress: pct, uploadId: upload.upload_id });
      }

      opts.onProgress?.({ stage: 'parsing', progress: 100, uploadId: upload.upload_id });
      const completeRes = await requestJson<{
        upload: UploadSessionRecord;
        document: DocumentRecord;
        version: DocumentVersionRecord;
      }>(`/api/uploads/${encodeURIComponent(upload.upload_id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          ...(opts.spaceId ? { spaceId: opts.spaceId } : {}),
        }),
        signal: opts.signal,
      });

      opts.onProgress?.({ stage: 'ready', progress: 100, uploadId: upload.upload_id });
      return completeRes;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        void requestJson(`/api/uploads/${encodeURIComponent(upload.upload_id)}`, {
          method: 'DELETE',
        }).catch(() => {});
      }
      throw err;
    }
  },

  cancelUpload(uploadId: string, spaceId?: string): Promise<{ ok: boolean }> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return requestJson(`/api/uploads/${encodeURIComponent(uploadId)}${q}`, {
      method: 'DELETE',
    });
  },

  listDocuments(input: {
    spaceId?: string;
    sessionId?: string;
    includeDeleted?: boolean;
  } = {}): Promise<{
    spaceId: string;
    documents: DocumentRecord[];
    quota: { usedBytes: number; quotaBytes: number; maxFileBytes: number; chunkSizeBytes: number };
  }> {
    const params = new URLSearchParams();
    if (input.spaceId) params.set('spaceId', input.spaceId);
    if (input.sessionId) params.set('sessionId', input.sessionId);
    if (input.includeDeleted) params.set('includeDeleted', '1');
    const q = params.toString();
    return requestJson(`/api/documents${q ? `?${q}` : ''}`);
  },

  getDocument(
    documentId: string,
    spaceId?: string,
  ): Promise<{ document: DocumentRecord; versions: DocumentVersionRecord[]; chunksCount: number }> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return requestJson(`/api/documents/${encodeURIComponent(documentId)}${q}`);
  },

  deleteDocument(
    documentId: string,
    spaceId?: string,
  ): Promise<{ deleted: boolean; document: DocumentRecord }> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return requestJson(`/api/documents/${encodeURIComponent(documentId)}${q}`, {
      method: 'DELETE',
    });
  },

  reparseDocument(
    documentId: string,
    spaceId?: string,
  ): Promise<{ document: DocumentRecord; version: DocumentVersionRecord }> {
    return requestJson(`/api/documents/${encodeURIComponent(documentId)}/reparse`, {
      method: 'POST',
      body: JSON.stringify({ ...(spaceId ? { spaceId } : {}) }),
    });
  },

  getCitation(citationId: string, spaceId?: string): Promise<ResolvedCitationView> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return requestJson(`/api/citations/${encodeURIComponent(citationId)}${q}`);
  },

  listSessionCitations(sessionId: string): Promise<{ citations: CitationRecord[] }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/citations`);
  },

  readToolOutput(
    outputId: string,
    opts: {
      spaceId?: string;
      sessionId?: string;
      startLine?: number;
      endLine?: number;
      tailLines?: number;
      startByte?: number;
      query?: string;
      maxBytes?: number;
    } = {},
  ): Promise<{
    outputId: string;
    toolName: string;
    byteSize: number;
    lineCount: number;
    text: string;
    startLine?: number;
    endLine?: number;
    truncated: boolean;
    matches?: Array<{ line: number; text: string; byteOffset: number }>;
  }> {
    const params = new URLSearchParams();
    if (opts.spaceId) params.set('spaceId', opts.spaceId);
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    if (opts.startLine !== undefined) params.set('startLine', String(opts.startLine));
    if (opts.endLine !== undefined) params.set('endLine', String(opts.endLine));
    if (opts.tailLines !== undefined) params.set('tailLines', String(opts.tailLines));
    if (opts.startByte !== undefined) params.set('startByte', String(opts.startByte));
    if (opts.query) params.set('query', opts.query);
    if (opts.maxBytes !== undefined) params.set('maxBytes', String(opts.maxBytes));
    const q = params.toString();
    return requestJson(
      `/api/tool-outputs/${encodeURIComponent(outputId)}/read${q ? `?${q}` : ''}`,
    );
  },

  getDocumentParserConfig(): Promise<{ config: DocumentParserConfig }> {
    return requestJson('/api/documents/parser-config');
  },

  saveDocumentParserConfig(
    patch: Partial<DocumentParserConfig>,
  ): Promise<{ config: DocumentParserConfig }> {
    return requestJson('/api/documents/parser-config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  // --- Wave 3: Declarative Skills, /grill-me, Controlled Web Research, Long-Term Memories ---

  listSkills(opts: { spaceId?: string; sessionId?: string; query?: string } = {}): Promise<{
    skills: SkillIndexEntry[];
    rejections: SkillScanRejection[];
    roots: SkillRootConfig[];
  }> {
    const params = new URLSearchParams();
    if (opts.spaceId) params.set('spaceId', opts.spaceId);
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    if (opts.query) params.set('query', opts.query);
    const q = params.toString();
    return requestJson(`/api/skills${q ? `?${q}` : ''}`);
  },

  skillDirectories(sessionId: string): Promise<{
    roots: (SkillRootConfig & { exists: boolean })[];
    choices: Array<Pick<SkillRootConfig, 'scope' | 'path'> & { label: string }>;
  }> {
    return requestJson('/api/skills/directories?sessionId=' + encodeURIComponent(sessionId));
  },

  removeSkillRoot(id: string): Promise<{ removed: boolean }> {
    return requestJson('/api/skills/roots/' + encodeURIComponent(id), { method: 'DELETE' });
  },

  previewSkill(key: string, sessionId: string): Promise<{ body: string; contentHash: string }> {
    return requestJson('/api/skills/' + encodeURIComponent(key) + '/preview?sessionId=' + encodeURIComponent(sessionId));
  },

  addSkillRoot(input: { checkDirectory?: boolean; scope: 'project' | 'user'; path: string; spaceId?: string }): Promise<{
    root: SkillRootConfig;
    roots: SkillRootConfig[];
  }> {
    return requestJson('/api/skills/roots', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  trustSkill(
    skillKey: string,
    opts: { spaceId?: string; sessionId?: string; expectedHash?: string } = {},
  ): Promise<{ skill: SkillIndexEntry }> {
    return requestJson(`/api/skills/${encodeURIComponent(skillKey)}/trust`, {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  },

  revokeSkillTrust(
    skillKey: string,
    opts: { spaceId?: string; sessionId?: string } = {},
  ): Promise<{ skill: SkillIndexEntry }> {
    return requestJson(`/api/skills/${encodeURIComponent(skillKey)}/revoke`, {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  },

  readSkillBody(
    skillKey: string,
    opts: { spaceId?: string; sessionId?: string } = {},
  ): Promise<{ skill: SkillIndexEntry; body: string; note: string }> {
    const params = new URLSearchParams();
    if (opts.spaceId) params.set('spaceId', opts.spaceId);
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    const q = params.toString();
    return requestJson(`/api/skills/${encodeURIComponent(skillKey)}/body${q ? `?${q}` : ''}`);
  },

  listGrills(opts: { sessionId?: string; spaceId?: string } = {}): Promise<{
    interviews: GrillSessionState[];
  }> {
    const params = new URLSearchParams();
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    if (opts.spaceId) params.set('spaceId', opts.spaceId);
    const q = params.toString();
    return requestJson(`/api/grill${q ? `?${q}` : ''}`);
  },

  startGrill(input: { sessionId: string; topic: string }): Promise<{
    interview: GrillSessionState;
  }> {
    return requestJson('/api/grill/start', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  answerGrill(
    grillId: string,
    answers: Array<{ questionId: string; selectedOptionId?: string; answer?: string; skip?: boolean }>,
  ): Promise<{ interview: GrillSessionState }> {
    return requestJson(`/api/grill/${encodeURIComponent(grillId)}/answer`, {
      method: 'POST',
      body: JSON.stringify({ answers }),
    });
  },

  rejectGrill(grillId: string, reason?: string): Promise<{ interview: GrillSessionState }> {
    return requestJson(`/api/grill/${encodeURIComponent(grillId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ ...(reason ? { reason } : {}) }),
    });
  },

  cancelGrill(grillId: string): Promise<{ interview: GrillSessionState }> {
    return requestJson(`/api/grill/${encodeURIComponent(grillId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getWebSearchConfig(): Promise<{ config: WebSearchConfig }> {
    return requestJson('/api/research/search-config');
  },

  saveWebSearchConfig(patch: Partial<WebSearchConfig>): Promise<{ config: WebSearchConfig }> {
    return requestJson('/api/research/search-config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  webSearch(input: { query: string; allowedDomains?: string[]; limit?: number }): Promise<{
    mode: WebSearchConfig['mode'];
    query: string;
    results: WebSearchResultItem[];
    filteredOutCount: number;
  }> {
    return requestJson('/api/research/search', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  webFetch(input: { url: string; allowedDomains?: string[] }): Promise<{ outcome: WebFetchOutcome }> {
    return requestJson('/api/research/fetch', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listResearch(opts: { sessionId?: string; spaceId?: string } = {}): Promise<{
    runs: ResearchRunView[];
  }> {
    const params = new URLSearchParams();
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    if (opts.spaceId) params.set('spaceId', opts.spaceId);
    const q = params.toString();
    return requestJson(`/api/research${q ? `?${q}` : ''}`);
  },

  planResearch(input: {
    sessionId: string;
    topic: string;
    grillId?: string | null;
    queries?: string[];
    allowedDomains?: string[];
    documentIds?: string[];
    maxRounds?: number;
    maxPages?: number;
    concurrency?: number;
    budgetUsd?: number;
  }): Promise<{ research: ResearchRunView }> {
    return requestJson('/api/research/plan', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateResearchPlan(
    researchId: string,
    patch: {
      queries?: string[];
      allowedDomains?: string[];
      documentIds?: string[];
      maxRounds?: number;
      maxPages?: number;
      concurrency?: number;
      budgetUsd?: number;
    },
  ): Promise<{ research: ResearchRunView }> {
    return requestJson(`/api/research/${encodeURIComponent(researchId)}/plan`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  runResearch(
    researchId: string,
    opts: { pauseAfterRound?: number } = {},
  ): Promise<{ research: ResearchRunView }> {
    return requestJson(`/api/research/${encodeURIComponent(researchId)}/run`, {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  },

  pauseResearch(researchId: string): Promise<{ research: ResearchRunView }> {
    return requestJson(`/api/research/${encodeURIComponent(researchId)}/pause`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  cancelResearch(researchId: string): Promise<{ research: ResearchRunView }> {
    return requestJson(`/api/research/${encodeURIComponent(researchId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  exportResearch(
    researchId: string,
    input: { filePath: string; permissionMode?: PermissionMode },
  ): Promise<{ ok: boolean; output: string; checkpointId?: string; approvalId?: string; error?: string }> {
    return requestJson(`/api/research/${encodeURIComponent(researchId)}/export`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listMemories(opts: {
    spaceId: string;
    status?: MemoryStatus;
    scope?: MemoryScope;
    branchRef?: string;
    includeForgotten?: boolean;
  }): Promise<{ memories: MemoryRecord[] }> {
    const params = new URLSearchParams();
    params.set('spaceId', opts.spaceId);
    if (opts.status) params.set('status', opts.status);
    if (opts.scope) params.set('scope', opts.scope);
    if (opts.branchRef) params.set('branchRef', opts.branchRef);
    if (opts.includeForgotten) params.set('includeForgotten', 'true');
    return requestJson(`/api/memories?${params.toString()}`);
  },

  proposeMemory(input: {
    spaceId: string;
    sessionId?: string | null;
    scope?: MemoryScope;
    branchRef?: string | null;
    title: string;
    content: string;
    tags?: string[];
    sourceType?: MemorySourceType;
    sourceId?: string | null;
    sourceCitationId?: string | null;
    expiresAt?: number | null;
  }): Promise<{ memory: MemoryRecord }> {
    return requestJson('/api/memories', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  searchMemories(input: {
    spaceId: string;
    query: string;
    branchRef?: string | null;
    limit?: number;
    disabledForTurn?: boolean;
  }): Promise<{ memories: Array<MemoryRecord & { score: number }>; disabledForTurn?: boolean }> {
    return requestJson('/api/memories/search', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  confirmMemory(memoryId: string, spaceId: string): Promise<{ memory: MemoryRecord }> {
    return requestJson(`/api/memories/${encodeURIComponent(memoryId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ spaceId }),
    });
  },

  updateMemory(
    memoryId: string,
    input: {
      spaceId: string;
      title?: string;
      content?: string;
      status?: 'confirmed' | 'disabled';
      expiresAt?: number | null;
      supersede?: boolean;
    },
  ): Promise<{ memory: MemoryRecord }> {
    return requestJson(`/api/memories/${encodeURIComponent(memoryId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  forgetMemory(
    memoryId: string,
    spaceId: string,
    blockSourceRecreation = false,
  ): Promise<{ memory: MemoryRecord; forgotten: boolean }> {
    return requestJson(`/api/memories/${encodeURIComponent(memoryId)}/forget`, {
      method: 'POST',
      body: JSON.stringify({ spaceId, blockSourceRecreation }),
    });
  },

  // --- Wave 4: Local Scheduler, Read-Only /swarm, Isolated Controlled Browser ---

  listSchedules(opts?: { spaceId?: string }): Promise<{
    enabled: boolean;
    schedules: ScheduleView[];
  }> {
    const qs = new URLSearchParams();
    if (opts?.spaceId) qs.set('spaceId', opts.spaceId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson(`/api/schedules${suffix}`);
  },

  previewSchedule(input: {
    scheduleKind: ScheduleKind;
    timezone: string;
    onceLocalIso?: string | null;
    dailyTime?: string | null;
    expiresAt?: number | null;
    fromUtcMs?: number;
    count?: number;
  }): Promise<{
    scheduleKind: ScheduleKind;
    timezone: string;
    nextOccurrences: ScheduleOccurrencePreview[];
  }> {
    return requestJson('/api/schedules/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  createSchedule(input: {
    spaceId: string;
    sessionId?: string | null;
    name: string;
    recipeId: string;
    params?: Record<string, unknown>;
    scheduleKind: ScheduleKind;
    timezone: string;
    onceLocalIso?: string | null;
    dailyTime?: string | null;
    misfirePolicy?: ScheduleMisfirePolicy;
    expiresAt?: number | null;
    approveReadOnly?: boolean;
  }): Promise<{ schedule: ScheduleView }> {
    return requestJson('/api/schedules', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  approveScheduleTemplate(scheduleId: string): Promise<{ schedule: ScheduleView }> {
    return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  updateSchedule(
    scheduleId: string,
    patch: {
      paused?: boolean;
      misfirePolicy?: ScheduleMisfirePolicy;
      expiresAt?: number | null;
      name?: string;
    },
  ): Promise<{ schedule: ScheduleView }> {
    return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteSchedule(scheduleId: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
      method: 'DELETE',
    });
  },

  tickSchedules(nowMs?: number): Promise<{
    schedulerInstanceId: string;
    nowMs: number;
    checkedCount: number;
    executedCount: number;
    skippedMisfireCount: number;
    awaitingApprovalCount: number;
    raceLostCount: number;
    executions: ScheduleExecutionRecord[];
  }> {
    return requestJson('/api/schedules/tick', {
      method: 'POST',
      body: JSON.stringify(nowMs !== undefined ? { nowMs } : {}),
    });
  },

  listInboxReviews(spaceId?: string): Promise<{ items: InboxReviewItem[] }> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return requestJson(`/api/schedules/inbox${q}`);
  },

  ackScheduleExecution(executionId: string): Promise<{ execution: ScheduleExecutionRecord }> {
    return requestJson(
      `/api/schedules/executions/${encodeURIComponent(executionId)}/ack`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  listSwarmRuns(opts?: { spaceId?: string; sessionId?: string; limit?: number }): Promise<{
    enabled: boolean;
    swarms: SwarmRunRecord[];
    activeWorkers: number;
  }> {
    const qs = new URLSearchParams();
    if (opts?.spaceId) qs.set('spaceId', opts.spaceId);
    if (opts?.sessionId) qs.set('sessionId', opts.sessionId);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson(`/api/swarm${suffix}`);
  },

  startSwarm(input: {
    sessionId: string;
    spaceId?: string;
    goal: string;
    tasks?: Array<{ title: string; prompt: string; allowedTools?: string[] }>;
    depth?: number;
    maxConcurrency?: number;
    maxTurnsPerAgent?: number;
    budgetMicroUsd?: number;
    deadlineMs?: number;
    waitForCompletion?: boolean;
  }): Promise<SwarmRunView> {
    return requestJson('/api/swarm', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getSwarm(swarmId: string): Promise<SwarmRunView> {
    return requestJson(`/api/swarm/${encodeURIComponent(swarmId)}`);
  },

  cancelSwarm(swarmId: string, reason?: string): Promise<SwarmRunView> {
    return requestJson(`/api/swarm/${encodeURIComponent(swarmId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  applySwarmPatch(patchId: string): Promise<{
    ok: boolean;
    patch?: SwarmCandidatePatchRecord;
    checkpointId?: string;
    error?: string;
  }> {
    return requestJson(`/api/swarm/patches/${encodeURIComponent(patchId)}/apply`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  rejectSwarmPatch(patchId: string): Promise<{ patch: SwarmCandidatePatchRecord }> {
    return requestJson(`/api/swarm/patches/${encodeURIComponent(patchId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getBrowserCapabilities(): Promise<{
    enabled: boolean;
    available: boolean;
    adapterMode: BrowserAdapterMode;
    driverAvailable?: boolean;
    restrictedToLocalTestOrigins?: boolean;
    executablePath?: string | null;
    reason?: string;
  }> {
    return requestJson('/api/browser/capabilities');
  },

  listBrowserSessions(sessionId?: string): Promise<{
    enabled: boolean;
    sessions: BrowserSessionView[];
  }> {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return requestJson(`/api/browser/sessions${q}`);
  },

  startBrowserSession(input: {
    sessionId: string;
    spaceId?: string;
    url: string;
    allowedOrigins?: string[];
    authorizedActions?: BrowserActionKind[];
    viewport?: { width: number; height: number };
  }): Promise<{
    ok: boolean;
    session?: BrowserSessionView;
    snapshot?: BrowserPageSnapshot;
    code?: string;
    error?: string;
  }> {
    return requestJson('/api/browser/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  inspectBrowserSession(browserSessionId: string): Promise<{
    session: BrowserSessionView;
    snapshot: BrowserPageSnapshot;
  }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/inspect`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  pickBrowserElement(
    browserSessionId: string,
    query: { refId?: string; role?: string; name?: string; x?: number; y?: number },
  ): Promise<{
    ok: boolean;
    code?: string;
    pickedElement?: BrowserElementRef;
    candidates?: BrowserElementRef[];
    snapshot?: BrowserPageSnapshot;
    error?: string;
  }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/pick`, {
      method: 'POST',
      body: JSON.stringify(query),
    }, true, ['AMBIGUOUS_ELEMENT_REF', 'ELEMENT_NOT_FOUND']);
  },

  executeBrowserAction(
    browserSessionId: string,
    input: {
      action: BrowserActionKind;
      url?: string;
      refId?: string;
      docVersion?: number;
      tabId?: string;
      frameId?: string;
      text?: string;
      key?: string;
      direction?: 'up' | 'down' | 'left' | 'right';
      pixels?: number;
      useFastDecisionModel?: boolean;
    },
  ): Promise<{
    ok: boolean;
    code?: string;
    approvalId?: string;
    error?: string;
    session?: BrowserSessionView;
  }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/action`, {
      method: 'POST',
      body: JSON.stringify(input),
    }, true, ['STALE_ELEMENT_REF', 'ELEMENT_NOT_FOUND']);
  },

  streamBrowserDsl(
    browserSessionId: string,
    input: {
      dslLines?: string[];
      prompt?: string;
      chunkDelayMs?: number;
      useFastDecisionModel?: boolean;
      refreshRefsBetweenLines?: boolean;
    },
  ): Promise<BrowserDslStreamResult & { session?: BrowserSessionView }> {
    return requestJson(
      `/api/browser/sessions/${encodeURIComponent(browserSessionId)}/stream-dsl`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  browserTakeover(
    browserSessionId: string,
    reason: 'manual' | 'human_input_detected' | 'credential_input' = 'manual',
  ): Promise<{ session: BrowserSessionView }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  browserHumanInput(
    browserSessionId: string,
    kind: 'click' | 'keydown' | 'type' = 'click',
    isCredentialField = false,
  ): Promise<{ session: BrowserSessionView }> {
    return requestJson(
      `/api/browser/sessions/${encodeURIComponent(browserSessionId)}/human-input`,
      {
        method: 'POST',
        body: JSON.stringify({ kind, isCredentialField }),
      },
    );
  },

  browserHandback(browserSessionId: string): Promise<{
    session: BrowserSessionView;
    snapshot?: BrowserPageSnapshot;
  }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/handback`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  browserEmergencyStop(
    browserSessionId: string,
    reason = 'double_esc',
  ): Promise<{ session: BrowserSessionView }> {
    return requestJson(
      `/api/browser/sessions/${encodeURIComponent(browserSessionId)}/emergency-stop`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
    );
  },

  browserApplyEdit(
    browserSessionId: string,
    input: { filePath: string; content: string; confirmed: boolean },
  ): Promise<{ ok: boolean; checkpointId?: string; approvalId?: string; error?: string }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/apply-edit`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listBrowserEvidence(browserSessionId: string): Promise<{ evidence: BrowserEvidenceRecord[] }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}/evidence`);
  },

  closeBrowserSession(browserSessionId: string): Promise<{ closed: boolean }> {
    return requestJson(`/api/browser/sessions/${encodeURIComponent(browserSessionId)}`, {
      method: 'DELETE',
    });
  },

  // --- Wave 5: Interactive PTY, LivePilot Sidecar & Voice Input ---

  getPtyCapabilities(): Promise<{
    enabled: boolean;
    preferredBackend: PtyBackendKind;
    rustPortablePtyAvailable: boolean;
    pythonPtyHelperAvailable: boolean;
    nodeNativeAddonsUsed: false;
  }> {
    return requestJson('/api/pty/capabilities');
  },

  listPtySessions(sessionId?: string): Promise<{ enabled: boolean; sessions: PtySessionView[] }> {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return requestJson(`/api/pty/sessions${q}`);
  },

  createPtySession(input: {
    sessionId: string;
    cwd?: string;
    shell?: string;
    cols?: number;
    rows?: number;
  }): Promise<{ pty: PtySessionView }> {
    return requestJson('/api/pty/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  reconnectPtySession(ptyId: string, afterSeq = 0): Promise<PtyReconnectResult> {
    return requestJson(
      `/api/pty/sessions/${encodeURIComponent(ptyId)}/reconnect?afterSeq=${Math.max(0, afterSeq)}`,
    );
  },

  sendPtyInput(
    ptyId: string,
    input: { data: string; source?: 'human' | 'agent'; sensitive?: boolean },
  ): Promise<{ ok: boolean; seq?: number; redacted?: boolean; blocked?: boolean; reason?: string }> {
    return requestJson(`/api/pty/sessions/${encodeURIComponent(ptyId)}/input`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  resizePtySession(ptyId: string, cols: number, rows: number): Promise<{ pty: PtySessionView }> {
    return requestJson(`/api/pty/sessions/${encodeURIComponent(ptyId)}/resize`, {
      method: 'POST',
      body: JSON.stringify({ cols, rows }),
    });
  },

  sendPtySignal(
    ptyId: string,
    signal: 'SIGINT' | 'SIGTERM' = 'SIGINT',
  ): Promise<{ pty: PtySessionView; signal: string }> {
    return requestJson(`/api/pty/sessions/${encodeURIComponent(ptyId)}/signal`, {
      method: 'POST',
      body: JSON.stringify({ signal }),
    });
  },

  setPtyTakeover(
    ptyId: string,
    active: boolean,
    reason?: string,
  ): Promise<{ session: PtySessionView; clearedAgentQueueCount: number }> {
    return requestJson(`/api/pty/sessions/${encodeURIComponent(ptyId)}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ active, reason }),
    });
  },

  closePtySession(ptyId: string): Promise<{ pty: PtySessionView }> {
    return requestJson(`/api/pty/sessions/${encodeURIComponent(ptyId)}/close`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getLivePilotCapabilities(): Promise<{ enabled: boolean; capabilities: LivePilotCapabilities }> {
    return requestJson('/api/live-pilot/capabilities');
  },

  listLivePilotSessions(
    sessionId?: string,
  ): Promise<{ enabled: boolean; sessions: LivePilotSessionView[] }> {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return requestJson(`/api/live-pilot/sessions${q}`);
  },

  desktopWindows(): Promise<{ windows: DesktopWindow[] }> {
    return requestJson('/api/live-pilot/windows');
  },

  desktopSnapshot(id: string, op: 'snapshot' | 'inspect' | 'propose', values?: { controlId: string; text?: string }): Promise<DesktopSnapshot> {
    return requestJson('/api/live-pilot/sessions/' + encodeURIComponent(id) + '/' + op, {
      method: 'POST', body: JSON.stringify(values ?? {}),
    });
  },

  decideWindowAction(pilotId: string, id: string, accept: boolean): Promise<{ snapshot: DesktopSnapshot; status: string }> {
    return requestJson('/api/live-pilot/sessions/' + encodeURIComponent(pilotId) + '/decide', {
      method: 'POST', body: JSON.stringify({ id, accept }),
    });
  },

  startLivePilotSession(input: {
    ownerSelected?: boolean;
    shareWithAgent?: boolean;
    sessionId: string;
    lockedWindowId?: string;
    lockedWindowTitle?: string;
    desktopTarget?: 'native' | 'isolated_virtual_desktop';
  }): Promise<{ pilot: LivePilotSessionView }> {
    return requestJson('/api/live-pilot/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  emergencyStopLivePilot(
    pilotSessionId: string,
    reason?: string,
  ): Promise<{ session: LivePilotSessionView; clearedQueueCount: number }> {
    return requestJson(
      `/api/live-pilot/sessions/${encodeURIComponent(pilotSessionId)}/emergency-stop`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    );
  },

  stopLivePilotSession(pilotSessionId: string): Promise<{ pilot: LivePilotSessionView }> {
    return requestJson(`/api/live-pilot/sessions/${encodeURIComponent(pilotSessionId)}/stop`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  getLivePilotAudit(
    pilotSessionId: string,
    limit = 50,
  ): Promise<{ audit: LivePilotAuditRecord[] }> {
    return requestJson(
      `/api/live-pilot/sessions/${encodeURIComponent(pilotSessionId)}/audit?limit=${limit}`,
    );
  },

  getVoiceStatus(): Promise<VoiceInputStatus> {
    return requestJson('/api/voice/status');
  },

  saveVoiceConfig(patch: Partial<VoiceInputConfig>): Promise<{
    config: VoiceInputConfig;
    status: VoiceInputStatus;
  }> {
    return requestJson('/api/voice/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  transcribeVoice(input: {
    sessionId?: string;
    configVersion?: string;
    audioBase64?: string;
    mimeType?: string;
    language?: string;
    provider?: VoiceProviderMode;
    browserTranscript?: string;
  }, signal?: AbortSignal): Promise<{
    text: string;
    draftOnly: true;
    autoSend: false;
    deviceReleased: true;
    audioRetained: false;
    residualAudioFiles: number;
  }> {
    return requestJson('/api/voice/transcribe', {
      method: 'POST',
      signal,
      body: JSON.stringify(input),
    });
  },

  stopVoice(): Promise<{ released: true; activeSessions: number; residualAudioFiles: number }> {
    return requestJson('/api/voice/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  // --- Wave 6: /honest Mode, Repo Symbol Map, Local Model Residency & Idle TTL ---

  getSessionHonest(sessionId: string): Promise<{ sessionId: string; strictHonesty: boolean }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/honest`);
  },

  setSessionHonest(
    sessionId: string,
    enabled: boolean,
  ): Promise<{ sessionId: string; strictHonesty: boolean }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/honest`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
  },

  getRepoMap(params: {
    sessionId?: string;
    query?: string;
    tokenBudget?: number;
    maxSymbols?: number;
    forceFallback?: boolean;
  } = {}): Promise<RepoMapResult> {
    const qs = new URLSearchParams();
    if (params.sessionId) qs.set('sessionId', params.sessionId);
    if (params.query) qs.set('query', params.query);
    if (params.tokenBudget) qs.set('tokenBudget', String(params.tokenBudget));
    if (params.maxSymbols) qs.set('maxSymbols', String(params.maxSymbols));
    if (params.forceFallback) qs.set('forceFallback', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson(`/api/repo-map${suffix}`);
  },

  queryRepoMap(input: {
    sessionId?: string;
    workspaceDir?: string;
    query?: string;
    focusFiles?: string[];
    tokenBudget?: number;
    maxSymbols?: number;
    unsavedOverlays?: Record<string, string>;
    forceFallback?: boolean;
  }): Promise<RepoMapResult> {
    return requestJson('/api/repo-map/query', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getLocalModelsStatus(): Promise<LocalModelLifecycleStatus> {
    return requestJson('/api/gateways/local-models/status');
  },

  loadLocalModel(input: {
    gatewayId: string;
    modelId: string;
    ttlSeconds?: number;
  }): Promise<{
    instance: LocalModelLifecycleStatus['supportedGateways'][number]['instances'][number];
    reused: boolean;
    loadedFresh: boolean;
  }> {
    return requestJson('/api/gateways/local-models/load', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  setLocalModelTtl(input: {
    gatewayId: string;
    modelId?: string;
    ttlSeconds: number;
  }): Promise<{ updated: number; ttlSeconds: number }> {
    return requestJson('/api/gateways/local-models/ttl', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  evictLocalModel(input: {
    gatewayId: string;
    modelId: string;
  }): Promise<{ evicted: boolean; modelId: string }> {
    return requestJson('/api/gateways/local-models/evict', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  sweepLocalModels(nowMs?: number): Promise<{ evictedKeys: string[]; skippedExternalCount: number }> {
    return requestJson('/api/gateways/local-models/sweep', {
      method: 'POST',
      body: JSON.stringify(nowMs !== undefined ? { nowMs } : {}),
    });
  },

  // --- Wave 7: IM External Task Entry, A2A v1.0 Bridge, MCP Apps ---

  getImStatus(): Promise<{
    enabled: boolean;
    channelsCount: number;
    pendingDraftsCount: number;
    pollingActive: boolean;
  }> {
    return requestJson('/api/im/status');
  },

  listImChannels(): Promise<{ enabled: boolean; channels: ImChannelRecord[] }> {
    return requestJson('/api/im/channels');
  },

  createImChannel(input: {
    name: string;
    platform: ImPlatform;
    enabled?: boolean;
    config?: Record<string, unknown>;
  }): Promise<{ channel: ImChannelRecord }> {
    return requestJson('/api/im/channels', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteImChannel(channelId: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/im/channels/${encodeURIComponent(channelId)}`, {
      method: 'DELETE',
    });
  },

  listImDrafts(status?: string): Promise<{ enabled: boolean; drafts: ImInboxDraftRecord[] }> {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson(`/api/im/drafts${q}`);
  },

  previewImReply(draftId: string, replyText: string): Promise<{ draft: ImInboxDraftRecord }> {
    return requestJson(`/api/im/drafts/${encodeURIComponent(draftId)}/preview-reply`, {
      method: 'POST',
      body: JSON.stringify({ replyText }),
    });
  },

  sendImReply(
    draftId: string,
    confirmed: boolean,
  ): Promise<{ draft: ImInboxDraftRecord; delivered: boolean; destination: string }> {
    return requestJson(`/api/im/drafts/${encodeURIComponent(draftId)}/send-reply`, {
      method: 'POST',
      body: JSON.stringify({ confirmed }),
    });
  },

  getA2aStatus(): Promise<{
    enabled: boolean;
    endpointsCount: number;
    tasksCount: number;
    needsReconcileCount: number;
  }> {
    return requestJson('/api/a2a/status');
  },

  listA2aEndpoints(): Promise<{ enabled: boolean; endpoints: A2aEndpointRecord[] }> {
    return requestJson('/api/a2a/endpoints');
  },

  upsertA2aEndpoint(input: {
    endpointId?: string;
    name: string;
    baseUrl: string;
    agentCardUrl?: string;
    authHeaderName?: string;
    authToken?: string;
    enabled?: boolean;
  }): Promise<{ endpoint: A2aEndpointRecord }> {
    return requestJson('/api/a2a/endpoints', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteA2aEndpoint(endpointId: string): Promise<{ deleted: boolean }> {
    return requestJson(`/api/a2a/endpoints/${encodeURIComponent(endpointId)}`, {
      method: 'DELETE',
    });
  },

  listA2aTasks(sessionId?: string): Promise<{ enabled: boolean; tasks: A2aTaskRecord[] }> {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return requestJson(`/api/a2a/tasks${q}`);
  },

  dispatchA2aTask(input: {
    endpointId: string;
    sessionId: string;
    contextId?: string;
    prompt: string;
  }): Promise<{ task: A2aTaskRecord; artifacts: A2aArtifactRecord[] }> {
    return requestJson('/api/a2a/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listMcpAppResources(
    serverId?: string,
  ): Promise<{ enabled: boolean; resources: McpUiResource[]; instances: McpAppInstanceView[] }> {
    const q = serverId ? `?serverId=${encodeURIComponent(serverId)}` : '';
    return requestJson(`/api/mcp-apps/resources${q}`);
  },

  renderMcpApp(input: {
    serverId: string;
    resourceUri: string;
    sessionId?: string;
    clientSupportsIsolation?: boolean;
    isolationAvailable?: boolean;
  }): Promise<{ instance: McpAppInstanceView }> {
    return requestJson('/api/mcp-apps/render', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};

export type { RepoSymbolEntry };
