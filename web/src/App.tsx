import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ClipboardList,
  Eye,
  FileDiff,
  FlaskConical,
  GitFork,
  KeyRound,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  Radar,
  Send,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  ApprovalRecord,
  ArenaCandidateResult,
  ArtifactRecord,
  AttachmentInput,
  BootstrapPayload,
  CheckpointRecord,
  ColdStartBreakdown,
  CrossReviewFinding,
  CrossReviewResult,
  GeneDefinition,
  GitDiffResult,
  HandoffDraft,
  MessageRecord,
  OmarchyPalette,
  PermissionMode,
  PlanProposal,
  QueuedMessage,
  SendMode,
  SessionInboxItem,
  SpaceRecord,
  StreamEvent,
  ToolCall,
  UiMode,
} from '../../src/types';
import {
  api,
  ApiAuthError,
  getAuthToken,
  onUnauthorized,
  setAuthToken,
  type MobilePairingInfo,
} from './lib/api';
import {
  getCachedBootstrap,
  getCachedDraft,
  getCachedTree,
  setCachedBootstrap,
  setCachedDraft,
  setCachedTree,
} from './lib/local-cache';
import { applyThemeState, OmniWsClient, type WsConnectionState } from './lib/ws-client';
import { ApprovalBanner } from './components/ApprovalBanner';
import { AutomationDrawer } from './components/AutomationDrawer';
import { CommandBlock } from './components/CommandBlock';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { DiffReviewPane } from './components/DiffReviewPane';
import { DualComposer } from './components/DualComposer';
import { EcosystemPanel } from './components/EcosystemPanel';
import { GatewaySettings } from './components/GatewaySettings';
import { GeneMatrixDrawer } from './components/GeneMatrixDrawer';
import { HandoffModal } from './components/HandoffModal';
import { InboxTreeSidebar } from './components/InboxTreeSidebar';
import { MemoMarkdown } from './components/MemoMarkdown';
import { MobileCompanion } from './components/MobileCompanion';
import { MobileQrModal } from './components/MobileQrModal';
import { PlanReviewCard } from './components/PlanReviewCard';
import { SplitArenaView, type LiveArenaCandidate } from './components/SplitArenaView';
import { TopBar } from './components/TopBar';
import { VisualSandboxPane } from './components/VisualSandboxPane';

interface LiveToolItem {
  toolCallId: string;
  name: string;
  arguments: Record<string, unknown>;
  output: string;
  running: boolean;
  ok?: boolean;
  exitCode?: number;
  durationMs?: number;
  error?: string;
}

interface LiveStreamState {
  running: boolean;
  text: string;
  thinking: string;
  tools: LiveToolItem[];
}

const DEFAULT_SETTINGS: AppSettings = {
  themeMode: 'omarchy',
  uiMode: 'control',
  defaultPermissionMode: 'workspace',
  dailyBudgetUsd: 10,
  piiRedaction: false,
  telemetry: false,
  allowLanRemote: false,
  gateways: [
    {
      id: 'default-8317',
      name: 'Local 8317 CLIProxyAPI',
      baseUrl: 'http://127.0.0.1:8317/v1',
      apiKeys: ['sk-local-gateway'],
      enabled: true,
    },
  ],
  modelRouting: {
    chat: { gatewayId: 'default-8317', modelId: '' },
    planner: { gatewayId: 'default-8317', modelId: '' },
    executor: { gatewayId: 'default-8317', modelId: '' },
    reviewer: { gatewayId: 'default-8317', modelId: '' },
    visionHelper: { gatewayId: 'default-8317', modelId: '' },
    reasoningHelper: { gatewayId: 'default-8317', modelId: '' },
    judge: { gatewayId: 'default-8317', modelId: '' },
  },
};

const DEFAULT_COLD_START: ColdStartBreakdown = {
  systemPromptTokens: 0,
  coreToolsTokens: 0,
  totalTokens: 0,
  lazyToolsTokens: 0,
  budgetLimit: 1400,
  withinBudget: true,
};

function computeAncestryChain(
  nodes: MessageRecord[],
  activeLeafId: string | null,
): MessageRecord[] {
  if (nodes.length === 0) return [];
  const map = new Map<string, MessageRecord>();
  for (const n of nodes) map.set(n.id, n);

  let cursor = activeLeafId ? map.get(activeLeafId) : undefined;
  if (!cursor) {
    cursor = [...nodes].sort((a, b) => a.created_at - b.created_at)[nodes.length - 1];
  }

  const chain: MessageRecord[] = [];
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.push(cursor);
    cursor = cursor.parent_id ? map.get(cursor.parent_id) : undefined;
  }
  return chain.reverse();
}

function parseToolCalls(json: string | null): ToolCall[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? (arr as ToolCall[]) : [];
  } catch {
    return [];
  }
}

export function App() {
  const isMobileRoute = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname.startsWith('/mobile') || params.get('view') === 'mobile';
  }, []);

  // Core hydrated state
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string>('default-space');
  const [sessions, setSessions] = useState<SessionInboxItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('default-session');
  const [genes, setGenes] = useState<GeneDefinition[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [omarchyPalette, setOmarchyPalette] = useState<OmarchyPalette | null>(null);
  const [budget, setBudget] = useState<BootstrapPayload['budget']>({
    dailyBudgetUsd: 10,
    todaySpendUsd: 0,
    remainingUsd: 10,
    exceeded: false,
    todayPromptTokens: 0,
    todayCompletionTokens: 0,
    todayCachedTokens: 0,
    cacheHitRate: 0,
  });
  const [coldStart, setColdStart] = useState<ColdStartBreakdown>(DEFAULT_COLD_START);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);

  // Per-session tree, checkpoints, plans, artifacts, queue, git diff
  const [nodes, setNodes] = useState<MessageRecord[]>([]);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [plans, setPlans] = useState<PlanProposal[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [queuedItems, setQueuedItems] = useState<QueuedMessage[]>([]);
  const [latestReview, setLatestReview] = useState<CrossReviewResult | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [gitDiff, setGitDiff] = useState<GitDiffResult | null>(null);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);

  // Live WS streaming buffer state per session & Arena streaming state
  const [liveMap, setLiveMap] = useState<Record<string, LiveStreamState>>({});
  const [arenaLiveCandidates, setArenaLiveCandidates] = useState<Record<string, LiveArenaCandidate>>({});
  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');

  // UI controls & drawers/modals (Progressive Disclosure: rightInspectorOpen starts FALSE on cold start)
  const [uiMode, setUiMode] = useState<UiMode>('control');
  const [rightTab, setRightTab] = useState<'canvas' | 'diff' | 'plan'>('canvas');
  const [rightInspectorOpen, setRightInspectorOpen] = useState(false);
  const [arenaOpen, setArenaOpen] = useState(false);
  const [genesOpen, setGenesOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationRefreshSignal, setAutomationRefreshSignal] = useState(0);
  const [ecosystemOpen, setEcosystemOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffDraft, setHandoffDraft] = useState<HandoffDraft | null>(null);
  const [mobileQrOpen, setMobileQrOpen] = useState(false);
  const [mobileQrLoading, setMobileQrLoading] = useState(false);
  const [mobilePairing, setMobilePairing] = useState<MobilePairingInfo | null>(null);

  // Responsive drawer overlays for < 1440px / 600-959px tiling
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [visualRailOpen, setVisualRailOpen] = useState(true);

  // Auth modal & status banners
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Composer draft
  const [composerText, setComposerText] = useState('');
  const [composerAttachments, setComposerAttachments] = useState<AttachmentInput[]>([]);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [bootstrapReady, setBootstrapReady] = useState(false);
  const autoDiscoveryRef = useRef(false);
  const openHandoffRef = useRef<() => void>(() => {});
  const inspectorClosedByUserRef = useRef<Set<string>>(new Set());
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [newPlanGoal, setNewPlanGoal] = useState('');

  const wsRef = useRef<OmniWsClient | null>(null);
  const activeSessionRef = useRef(activeSessionId);
  activeSessionRef.current = activeSessionId;
  const activeSpaceRef = useRef(activeSpaceId);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );

  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === (activeSession?.space_id ?? activeSpaceId)) ?? spaces[0],
    [spaces, activeSession, activeSpaceId],
  );
  activeSpaceRef.current = activeSpace?.id ?? activeSpaceId;

  const availableModels = useMemo(() => {
    const list = [
      ...probedModels,
      ...settings.gateways.flatMap((g) => g.models ?? []),
      ...Object.values(settings.modelRouting).map((r) => r?.modelId),
      activeSession?.model_id,
    ].filter((m): m is string => Boolean(m && m.trim()));
    return Array.from(new Set(list));
  }, [probedModels, settings, activeSession?.model_id]);

  const ancestryChain = useMemo(
    () => computeAncestryChain(nodes, activeLeafId),
    [nodes, activeLeafId],
  );

  const sessionLive: LiveStreamState = liveMap[activeSessionId] ?? {
    running: activeSession?.status === 'running',
    text: '',
    thinking: '',
    tools: [],
  };
  const isRunning = sessionLive.running || activeSession?.status === 'running';

  const sessionTokens = useMemo(() => {
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;
    for (const m of ancestryChain) {
      promptTokens += m.prompt_tokens || 0;
      completionTokens += m.completion_tokens || 0;
      cachedTokens += m.cached_tokens || 0;
    }
    return { promptTokens, completionTokens, cachedTokens };
  }, [ancestryChain]);

  const sessionApprovals = useMemo(
    () => approvals.filter((a) => a.session_id === activeSessionId),
    [approvals, activeSessionId],
  );

  const pendingApprovalsTotal = useMemo(
    () => approvals.filter((a) => a.status === 'pending').length,
    [approvals],
  );

  const diffBadgeCount = (gitDiff?.files.length ?? 0) + checkpoints.length;
  const inspectorBadgeCount = artifacts.length + plans.length + diffBadgeCount;

  const refreshGitDiff = useCallback(async (spaceIdOverride?: string) => {
    const targetSpaceId = spaceIdOverride ?? activeSpaceRef.current;
    if (!targetSpaceId) return;
    setGitDiffLoading(true);
    try {
      const diff = await api.getSpaceGitDiff(targetSpaceId);
      setGitDiff(diff);
      if (
        !diff.clean &&
        diff.files.length > 0 &&
        !inspectorClosedByUserRef.current.has(activeSessionRef.current)
      ) {
        setRightInspectorOpen(true);
      }
    } catch {
      // Keep existing state gracefully if git diff endpoint is unavailable
    } finally {
      setGitDiffLoading(false);
    }
  }, []);

  const applyBootstrapData = useCallback((data: BootstrapPayload) => {
    setSpaces(data.spaces);
    setSessions(data.sessions);
    setGenes(data.genes);
    setSettings(data.settings);
    setOmarchyPalette(data.omarchyPalette);
    setBudget(data.budget);
    setColdStart(data.coldStart);
    setApprovals(data.approvals);

    applyThemeState(data.settings.themeMode, data.omarchyPalette);
    wsRef.current?.setThemeMode(data.settings.themeMode);

    const discovered = data.settings.gateways.flatMap((g) => g.models ?? []);
    if (discovered.length > 0) {
      setProbedModels((prev) => Array.from(new Set([...prev, ...discovered])));
    }

    setActiveSessionId((prev) => {
      if (prev && data.sessions.some((s) => s.id === prev)) return prev;
      return data.sessions[0]?.id ?? 'default-session';
    });

    setActiveSpaceId((prev) => {
      if (prev && data.spaces.some((s) => s.id === prev)) return prev;
      return data.spaces[0]?.id ?? 'default-space';
    });
  }, []);

  const loadSessionDetails = useCallback(async (sessionId: string) => {
    if (!sessionId) return;

    // 1. Instant <20ms hydration from IndexedDB cache
    const [cachedTree, cachedDraft] = await Promise.all([
      getCachedTree(sessionId),
      getCachedDraft(sessionId),
    ]);
    if (cachedTree && activeSessionRef.current === sessionId) {
      setNodes(cachedTree.nodes);
      setActiveLeafId(cachedTree.activeLeafId);
      setCheckpoints(cachedTree.checkpoints);
    }
    if (activeSessionRef.current === sessionId) {
      setComposerText(cachedDraft);
    }

    // 2. Fresh sync from Daemon
    try {
      const [treeRes, planRes, artRes, queueRes] = await Promise.all([
        api.getSessionTree(sessionId),
        api.listPlans(sessionId),
        api.listArtifacts(sessionId),
        api.getQueue(sessionId),
      ]);
      if (activeSessionRef.current !== sessionId) return;
      const nextCheckpoints = treeRes.checkpoints ?? [];
      setNodes(treeRes.nodes);
      setActiveLeafId(treeRes.activeLeafId);
      setCheckpoints(nextCheckpoints);
      setPlans(planRes);
      setArtifacts(artRes);
      setActiveArtifactId((prev) =>
        prev && artRes.some((a) => a.id === prev) ? prev : artRes[artRes.length - 1]?.id ?? null,
      );
      setQueuedItems(queueRes.queued ?? []);
      void setCachedTree({
        sessionId,
        activeLeafId: treeRes.activeLeafId,
        nodes: treeRes.nodes,
        checkpoints: nextCheckpoints,
      });

      const hasInspectorItems =
        artRes.length > 0 || nextCheckpoints.length > 0 || planRes.length > 0;
      if (hasInspectorItems && !inspectorClosedByUserRef.current.has(sessionId)) {
        setRightInspectorOpen(true);
      }
      void refreshGitDiff();
    } catch (err) {
      if (!(err instanceof ApiAuthError)) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
  }, [refreshGitDiff]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const boot = await api.getBootstrap();
      applyBootstrapData(boot);
      void setCachedBootstrap(boot);
      setAuthModalOpen(false);
      setBootstrapReady(true);
      if (
        !autoDiscoveryRef.current &&
        !boot.settings?.localPlaygroundEnabled &&
        !boot.settings?.modelRouting?.chat?.modelId
      ) {
        autoDiscoveryRef.current = true;
        void (async () => {
          try {
            const disc = await api.discoverGateways(true);
            if (disc.models.length > 0) {
              setProbedModels((prev) => Array.from(new Set([...prev, ...disc.models])));
              const refreshed = await api.getBootstrap();
              applyBootstrapData(refreshed);
              void setCachedBootstrap(refreshed);
            }
          } catch {
            // ignore silent local probe failure
          }
        })();
      }
    } catch (err) {
      if (err instanceof ApiAuthError) {
        setAuthModalOpen(true);
      } else {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
  }, [applyBootstrapData]);

  // Initial mount: read URL token -> hydrate IndexedDB -> fetch bootstrap -> connect WS
  useEffect(() => {
    const token = getAuthToken();
    const unsubAuth = onUnauthorized(() => setAuthModalOpen(true));

    const ws = new OmniWsClient();
    wsRef.current = ws;
    const unsubState = ws.onStateChange((st) => {
      setWsState(st);
      if (st === 'auth_error') {
        setAuthModalOpen(true);
      }
    });

    const unsubEvents = ws.onEvent((event: StreamEvent) => {
      const sid = event.sessionId;
      const payload = event.payload ?? {};

      if (event.type === 'theme.omarchy_updated') {
        const pal = (payload.palette ?? payload) as OmarchyPalette;
        if (pal?.tokens) setOmarchyPalette(pal);
        return;
      }

      if (event.type === 'arena.started') {
        const rawCandidates = Array.isArray(payload.candidates)
          ? (payload.candidates as Array<Record<string, unknown>>)
          : [];
        const initMap: Record<string, LiveArenaCandidate> = {};
        for (const c of rawCandidates) {
          const cid = String(c.candidateId ?? '');
          if (!cid) continue;
          initMap[cid] = {
            content: '',
            thinking: '',
            done: false,
            modelId: typeof c.modelId === 'string' ? c.modelId : undefined,
            label: typeof c.label === 'string' ? c.label : undefined,
          };
        }
        setArenaLiveCandidates(initMap);
        return;
      }

      if (event.type === 'arena.delta') {
        const cid = String(payload.candidateId ?? '');
        if (!cid) return;
        const delta = typeof payload.delta === 'string' ? payload.delta : '';
        const thinkingDelta = typeof payload.thinkingDelta === 'string' ? payload.thinkingDelta : '';
        setArenaLiveCandidates((prev) => {
          const cur = prev[cid] ?? {
            content: '',
            thinking: '',
            done: false,
            modelId: typeof payload.modelId === 'string' ? payload.modelId : undefined,
            label: typeof payload.label === 'string' ? payload.label : undefined,
          };
          return {
            ...prev,
            [cid]: {
              ...cur,
              content: cur.content + delta,
              thinking: (cur.thinking ?? '') + thinkingDelta,
              modelId: typeof payload.modelId === 'string' ? payload.modelId : cur.modelId,
              label: typeof payload.label === 'string' ? payload.label : cur.label,
            },
          };
        });
        return;
      }

      if (event.type === 'arena.candidate_done') {
        const cand = (payload.candidate ?? payload) as Partial<ArenaCandidateResult>;
        const cid = String(cand.candidateId ?? payload.candidateId ?? '');
        if (!cid) return;
        setArenaLiveCandidates((prev) => {
          const cur = prev[cid] ?? { content: '', thinking: '' };
          return {
            ...prev,
            [cid]: {
              ...cur,
              content: typeof cand.content === 'string' && cand.content ? cand.content : cur.content,
              thinking:
                typeof cand.reasoningContent === 'string' && cand.reasoningContent
                  ? cand.reasoningContent
                  : cur.thinking,
              done: true,
              modelId: cand.modelId ?? cur.modelId,
              label: cand.label ?? cur.label,
              latencyMs: cand.latencyMs ?? cur.latencyMs,
              error: cand.error ?? cur.error,
            },
          };
        });
        return;
      }

      if (event.type === 'approval.requested') {
        const apr = (payload.approval ?? payload) as ApprovalRecord;
        if (apr?.id) {
          setApprovals((prev) => [apr, ...prev.filter((x) => x.id !== apr.id)]);
          setSessions((prev) =>
            prev.map((s) =>
              s.id === apr.session_id
                ? {
                    ...s,
                    status: 'awaiting_approval',
                    pending_approvals: (s.pending_approvals ?? 0) + 1,
                  }
                : s,
            ),
          );
        }
        return;
      }

      if (event.type === 'approval.resolved') {
        const apr = (payload.approval ?? payload) as ApprovalRecord;
        if (apr?.id) {
          setApprovals((prev) => prev.map((x) => (x.id === apr.id ? apr : x)));
          void refreshBootstrap();
        }
        return;
      }

      if (event.type === 'plan.proposed') {
        const plan = (payload.plan ?? payload) as PlanProposal;
        if (plan?.id && sid === activeSessionRef.current) {
          setPlans((prev) => {
            const idx = prev.findIndex((p) => p.id === plan.id);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = plan;
              return next;
            }
            return [...prev, plan];
          });
          inspectorClosedByUserRef.current.delete(sid);
          setRightTab('plan');
          setRightInspectorOpen(true);
          void loadSessionDetails(sid);
        }
        return;
      }

      if (event.type === 'artifact.updated') {
        const art = (payload.artifact ?? payload) as ArtifactRecord;
        if (art?.id && sid === activeSessionRef.current) {
          setArtifacts((prev) => {
            const idx = prev.findIndex((a) => a.id === art.id);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = art;
              return next;
            }
            return [...prev, art];
          });
          setActiveArtifactId(art.id);
          inspectorClosedByUserRef.current.delete(sid);
          setRightTab('canvas');
          setRightInspectorOpen(true);
        }
        return;
      }

      if (event.type === 'metrics.tokens') {
        if (payload.budget) {
          setBudget(payload.budget as BootstrapPayload['budget']);
        }
        return;
      }

      if (event.type === 'queue.updated') {
        if (sid === activeSessionRef.current) {
          setQueuedItems((payload.queued as QueuedMessage[]) ?? []);
        }
        return;
      }

      if (event.type === 'run.started') {
        setSessions((prev) =>
          prev.map((s) => (s.id === sid ? { ...s, status: 'running' } : s)),
        );
        setLiveMap((prev) => ({
          ...prev,
          [sid]: { running: true, text: '', thinking: '', tools: [] },
        }));
        return;
      }

      if (event.type === 'text.delta') {
        const delta = typeof payload.delta === 'string' ? payload.delta : '';
        if (!delta) return;
        setLiveMap((prev) => {
          const cur = prev[sid] ?? { running: true, text: '', thinking: '', tools: [] };
          return { ...prev, [sid]: { ...cur, running: true, text: cur.text + delta } };
        });
        return;
      }

      if (event.type === 'thinking.delta') {
        const delta = typeof payload.delta === 'string' ? payload.delta : '';
        if (!delta) return;
        setLiveMap((prev) => {
          const cur = prev[sid] ?? { running: true, text: '', thinking: '', tools: [] };
          return { ...prev, [sid]: { ...cur, running: true, thinking: cur.thinking + delta } };
        });
        return;
      }

      if (event.type === 'tool.started') {
        const callId = String(payload.toolCallId ?? `tc_${Date.now()}`);
        const name = String(payload.name ?? 'tool');
        const args = (payload.arguments as Record<string, unknown>) ?? {};
        setLiveMap((prev) => {
          const cur = prev[sid] ?? { running: true, text: '', thinking: '', tools: [] };
          return {
            ...prev,
            [sid]: {
              ...cur,
              tools: [
                ...cur.tools,
                { toolCallId: callId, name, arguments: args, output: '', running: true },
              ],
            },
          };
        });
        return;
      }

      if (event.type === 'tool.output') {
        const callId = String(payload.toolCallId ?? '');
        const chunk = String(payload.chunk ?? '');
        if (!callId || !chunk) return;
        setLiveMap((prev) => {
          const cur = prev[sid];
          if (!cur) return prev;
          return {
            ...prev,
            [sid]: {
              ...cur,
              tools: cur.tools.map((t) =>
                t.toolCallId === callId ? { ...t, output: t.output + chunk } : t,
              ),
            },
          };
        });
        return;
      }

      if (event.type === 'tool.finished') {
        const callId = String(payload.toolCallId ?? '');
        const toolName = String(payload.name ?? '');
        setLiveMap((prev) => {
          const cur = prev[sid];
          if (!cur) return prev;
          return {
            ...prev,
            [sid]: {
              ...cur,
              tools: cur.tools.map((t) =>
                t.toolCallId === callId
                  ? {
                      ...t,
                      running: false,
                      ok: Boolean(payload.ok),
                      exitCode:
                        typeof payload.exitCode === 'number' ? payload.exitCode : undefined,
                      durationMs:
                        typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
                      output:
                        typeof payload.output === 'string' && payload.output
                          ? payload.output
                          : t.output,
                      error: typeof payload.error === 'string' ? payload.error : undefined,
                    }
                  : t,
              ),
            },
          };
        });
        if (payload.checkpointId && sid === activeSessionRef.current) {
          inspectorClosedByUserRef.current.delete(sid);
          setRightInspectorOpen(true);
          void loadSessionDetails(sid);
        } else if (
          sid === activeSessionRef.current &&
          (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'run_shell')
        ) {
          void refreshGitDiff();
        }
        return;
      }

      if (event.type === 'extension.reloaded' || event.type === 'worktree.updated') {
        setAutomationRefreshSignal((n) => n + 1);
        return;
      }

      if (event.type === 'hook.blocked') {
        const toolName = String(payload.toolName ?? 'tool');
        const reason = String(payload.reason ?? 'Blocked by deterministic PreToolUse hook');
        setErrorBanner(`Hook 拦截 (${toolName}): ${reason}`);
        return;
      }

      if (event.type === 'run.finished' || event.type === 'run.error') {
        const status =
          event.type === 'run.error'
            ? 'error'
            : ((payload.status as SessionInboxItem['status']) ?? 'completed');
        if (event.type === 'run.error' && typeof payload.message === 'string') {
          setErrorBanner(payload.message);
        }
        setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, status } : s)));
        setLiveMap((prev) => {
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        if (sid === activeSessionRef.current) {
          void loadSessionDetails(sid);
          void refreshGitDiff();
        }
        void refreshBootstrap();
      }
    });

    void (async () => {
      const cached = await getCachedBootstrap();
      if (cached) {
        applyBootstrapData(cached);
      }
      if (!token) {
        setAuthModalOpen(true);
        return;
      }
      await refreshBootstrap();
    })();

    return () => {
      unsubAuth();
      unsubState();
      unsubEvents();
      ws.disconnect();
    };
  }, [applyBootstrapData, loadSessionDetails, refreshBootstrap, refreshGitDiff]);

  // Switch active session tree & WS subscription
  useEffect(() => {
    if (!activeSessionId) return;
    void loadSessionDetails(activeSessionId);
    if (getAuthToken()) {
      wsRef.current?.connect(activeSessionId);
    }
  }, [activeSessionId, loadSessionDetails]);

  // Refresh git diff when active space changes
  useEffect(() => {
    if (!bootstrapReady || !activeSpace?.id) return;
    void refreshGitDiff(activeSpace.id);
  }, [bootstrapReady, activeSpace?.id, refreshGitDiff]);

  // Persist composer draft per session
  const handleComposerChange = (val: string) => {
    setComposerText(val);
    void setCachedDraft(activeSessionId, val);
  };

  // Auto-scroll message stream during live updates
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [ancestryChain.length, sessionLive.text]);

  // Actions
  const handleToggleUiMode = useCallback(
    (nextMode: UiMode) => {
      setUiMode(nextMode);
      if (activeSessionId) {
        void api.updateSession(activeSessionId, { ui_mode: nextMode }).catch(() => {});
      }
    },
    [activeSessionId],
  );

  const handleSelectSession = useCallback((sessionId: string) => {
    setActiveSessionId(sessionId);
    setArenaOpen(false);
    setLeftDrawerOpen(false);
  }, []);

  const handleCreateSession = useCallback(async () => {
    try {
      const created = await api.createSession({
        spaceId: activeSpace?.id ?? activeSpaceId,
        title: `任务 ${sessions.length + 1}`,
        uiMode,
        permissionMode: settings.defaultPermissionMode,
      });
      await refreshBootstrap();
      setActiveSessionId(created.id);
      setArenaOpen(false);
      setLeftDrawerOpen(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, [activeSpace?.id, activeSpaceId, sessions.length, uiMode, settings.defaultPermissionMode, refreshBootstrap]);

  const handleForkFromNode = useCallback(
    async (nodeId: string) => {
      if (!activeSessionId) return;
      try {
        await api.forkSession(activeSessionId, nodeId, `branch-${Date.now().toString(36).slice(-4)}`);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails],
  );

  const handleForkLatest = useCallback(() => {
    const targetId = activeLeafId || ancestryChain[ancestryChain.length - 1]?.id;
    if (targetId) {
      void handleForkFromNode(targetId);
    }
  }, [activeLeafId, ancestryChain, handleForkFromNode]);

  const handleSelectLeaf = useCallback(
    async (leafId: string) => {
      if (!activeSessionId) return;
      setActiveLeafId(leafId);
      try {
        await api.selectLeaf(activeSessionId, leafId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails],
  );

  const handlePruneNode = useCallback(
    async (nodeId: string) => {
      if (!activeSessionId) return;
      try {
        await api.deleteNode(activeSessionId, nodeId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails],
  );

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      try {
        await api.updateSession(sessionId, { title });
        await refreshBootstrap();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshBootstrap],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      try {
        await api.deleteSession(sessionId);
        await refreshBootstrap();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshBootstrap],
  );

  const handleDeleteSpace = useCallback(
    async (spaceId: string) => {
      try {
        await api.deleteSpace(spaceId);
        await refreshBootstrap();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshBootstrap],
  );

  const handleDiscoverGateways = useCallback(
    async (silent = false) => {
      if (!silent) setOnboardingBusy(true);
      try {
        const res = await api.discoverGateways(silent);
        if (res.models.length > 0) {
          setProbedModels(res.models);
        }
        await refreshBootstrap();
        return res;
      } catch (err) {
        if (!silent) {
          setErrorBanner(err instanceof Error ? err.message : String(err));
        }
        return {
          endpoints: [],
          models: [],
          discoveredProviders: [],
          routing: settings.modelRouting,
        };
      } finally {
        if (!silent) setOnboardingBusy(false);
      }
    },
    [refreshBootstrap, settings.modelRouting],
  );

  const handleTogglePlayground = useCallback(
    async (enabled: boolean): Promise<void> => {
      setOnboardingBusy(true);
      try {
        await api.togglePlayground(enabled);
        setOnboardingDismissed(enabled);
        await refreshBootstrap();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      } finally {
        setOnboardingBusy(false);
      }
    },
    [refreshBootstrap],
  );

  const handleSend = useCallback(
    async (mode: SendMode, explicitText?: string) => {
      const rawContent = (explicitText ?? composerText).trim();
      const outgoingAttachments = !explicitText && mode === 'normal' ? composerAttachments : [];
      const content =
        rawContent || (outgoingAttachments.length > 0 ? '请结合附件内容进行分析与处理。' : '');
      if (!content || !activeSessionId) return;

      if (!explicitText) {
        setComposerText('');
        void setCachedDraft(activeSessionId, '');
        if (mode === 'normal' && composerAttachments.length > 0) {
          setComposerAttachments([]);
        }
      }
      setErrorBanner(null);

      if (content === '/arena') {
        setArenaOpen(true);
        return;
      }
      if (content === '/handoff') {
        openHandoffRef.current();
        return;
      }

      try {
        const res = await api.sendMessage(activeSessionId, {
          content,
          mode,
          modelOverride: activeSession?.model_id || undefined,
          piiRedaction: settings.piiRedaction,
          attachments: outgoingAttachments.length > 0 ? outgoingAttachments : undefined,
        });
        if (!res.accepted && res.error) {
          setErrorBanner(res.error);
        }
        if (res.command === 'fork' || res.command === 'clear') {
          await refreshBootstrap();
        }
        if (mode === 'normal') {
          await loadSessionDetails(activeSessionId);
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [
      composerText,
      composerAttachments,
      activeSessionId,
      activeSession?.model_id,
      settings.piiRedaction,
      loadSessionDetails,
      refreshBootstrap,
    ],
  );

  const handleOpenHandoff = useCallback(async () => {
    if (!activeSessionId) return;
    setHandoffOpen(true);
    setHandoffLoading(true);
    try {
      const draft = await api.draftHandoff(activeSessionId, availableModels[0]);
      setHandoffDraft(draft);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
      setHandoffOpen(false);
    } finally {
      setHandoffLoading(false);
    }
  }, [activeSessionId, availableModels]);

  openHandoffRef.current = () => {
    void handleOpenHandoff();
  };

  const handleProposePlan = useCallback(
    async (goalText?: string) => {
      const goal = (goalText ?? composerText).trim() || activeSession?.title || '制定当前任务执行计划';
      if (!activeSessionId) return;
      if (!goalText && composerText.trim()) {
        setComposerText('');
        void setCachedDraft(activeSessionId, '');
      }
      try {
        const plan = await api.proposePlan(activeSessionId, { goal });
        setPlans((prev) => [...prev, plan]);
        inspectorClosedByUserRef.current.delete(activeSessionId);
        setRightTab('plan');
        setRightInspectorOpen(true);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [composerText, activeSession?.title, activeSessionId, loadSessionDetails],
  );

  const handleOpenMobileQr = useCallback(async () => {
    setMobileQrOpen(true);
    setMobileQrLoading(true);
    try {
      const info = await api.getMobilePairing();
      setMobilePairing(info);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setMobileQrLoading(false);
    }
  }, []);

  const handleToggleRightInspector = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 960) {
      setRightDrawerOpen((v) => !v);
      return;
    }
    setRightInspectorOpen((prev) => {
      const next = !prev;
      if (next) {
        inspectorClosedByUserRef.current.delete(activeSessionId);
      } else {
        inspectorClosedByUserRef.current.add(activeSessionId);
      }
      return next;
    });
  }, [activeSessionId]);

  const handleCloseDesktopInspector = useCallback(() => {
    inspectorClosedByUserRef.current.add(activeSessionId);
    setRightInspectorOpen(false);
  }, [activeSessionId]);

  const handleRevertGitFile = useCallback(
    async (filePath: string) => {
      const spaceId = activeSpace?.id ?? activeSpaceId;
      if (!spaceId) return;
      await api.revertSpaceGitFile(spaceId, filePath);
      await refreshGitDiff(spaceId);
      if (activeSessionId) {
        await loadSessionDetails(activeSessionId);
      }
    },
    [activeSpace?.id, activeSpaceId, activeSessionId, refreshGitDiff, loadSessionDetails],
  );

  // Global keyboard shortcuts (docs/UI_DESIGN_SPEC.md §5)
  useEffect(() => {
    if (isMobileRoute) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (e.key === 'Escape') {
        if (paletteOpen) setPaletteOpen(false);
        else if (handoffOpen) setHandoffOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (genesOpen) setGenesOpen(false);
        else if (automationOpen) setAutomationOpen(false);
        else if (ecosystemOpen) setEcosystemOpen(false);
        else if (mobileQrOpen) setMobileQrOpen(false);
        else if (leftDrawerOpen) setLeftDrawerOpen(false);
        else if (rightDrawerOpen) setRightDrawerOpen(false);
        return;
      }

      if (mod && !e.shiftKey && lower === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (mod && e.shiftKey && lower === 'm') {
        e.preventDefault();
        handleToggleUiMode(uiMode === 'control' ? 'visual' : 'control');
        return;
      }

      if (mod && e.shiftKey && lower === 'f') {
        e.preventDefault();
        handleForkLatest();
        return;
      }

      if (mod && e.shiftKey && lower === 'h') {
        e.preventDefault();
        void handleOpenHandoff();
        return;
      }

      if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }

      if (e.altKey && e.key === '1') {
        e.preventDefault();
        if (uiMode === 'visual') setVisualRailOpen((v) => !v);
        else setLeftDrawerOpen((v) => !v);
        return;
      }

      if (e.altKey && e.key === '2') {
        e.preventDefault();
        setLeftDrawerOpen(false);
        setRightDrawerOpen(false);
        return;
      }

      if (e.altKey && e.key === '3') {
        e.preventDefault();
        handleToggleRightInspector();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMobileRoute,
    paletteOpen,
    handoffOpen,
    settingsOpen,
    genesOpen,
    automationOpen,
    ecosystemOpen,
    mobileQrOpen,
    leftDrawerOpen,
    rightDrawerOpen,
    uiMode,
    handleToggleUiMode,
    handleForkLatest,
    handleOpenHandoff,
    handleToggleRightInspector,
  ]);

  // Right-pane pointer drag handle updating CSS custom property directly (0 React re-renders!)
  const handleRightResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const onMove = (ev: PointerEvent) => {
      const nextWidth = Math.min(
        Math.max(280, window.innerWidth - ev.clientX),
        Math.floor(window.innerWidth * 0.55),
      );
      document.documentElement.style.setProperty('--right-pane-width', `${nextWidth}px`);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Command palette actions (zero emojis)
  const paletteActions: PaletteAction[] = useMemo(() => {
    const base: PaletteAction[] = [
      {
        id: 'new-session',
        group: '任务',
        label: '新建异步任务会话',
        run: () => void handleCreateSession(),
      },
      {
        id: 'toggle-mode',
        group: '双态',
        label: uiMode === 'control' ? '切换到创造态视觉工坊' : '切换到掌控态工作台',
        shortcut: 'Ctrl+Shift+M',
        run: () => handleToggleUiMode(uiMode === 'control' ? 'visual' : 'control'),
      },
      {
        id: 'toggle-inspector',
        group: '视图',
        label: rightInspectorOpen ? '收起右侧检视面板' : '打开右侧检视面板 (画布 / Diff / 计划)',
        shortcut: 'Alt+3',
        run: () => handleToggleRightInspector(),
      },
      {
        id: 'fork-latest',
        group: '分叉',
        label: '从当前最新叶节点执行 /fork',
        shortcut: 'Ctrl+Shift+F',
        run: () => handleForkLatest(),
      },
      {
        id: 'open-handoff',
        group: '交接',
        label: '打开 Amp 可编辑结构化交接 (Handoff)',
        shortcut: 'Ctrl+Shift+H',
        run: () => void handleOpenHandoff(),
      },
      {
        id: 'toggle-arena',
        group: '竞技场',
        label: arenaOpen ? '关闭多模型盲测视图' : '打开多模型同屏盲测竞技场',
        run: () => setArenaOpen((v) => !v),
      },
      {
        id: 'open-genes',
        group: '基因仓',
        label: '打开百家基因热插拔抽屉',
        run: () => setGenesOpen(true),
      },
      {
        id: 'open-automation',
        group: '自动化',
        label: '打开 Phase 2 自动化中心 (Worktrees / /reload / Hooks / Recipes / Script)',
        run: () => setAutomationOpen(true),
      },
      {
        id: 'open-ecosystem',
        group: '生态',
        label: '打开 Phase 3 开放生态中心 (ACP Workers / 按需 LSP / 本地透明 RAG)',
        run: () => setEcosystemOpen(true),
      },
      {
        id: 'open-settings',
        group: '设置',
        label: '打开 8317 网关池与角色路由设置',
        shortcut: 'Ctrl+,',
        run: () => setSettingsOpen(true),
      },
      {
        id: 'open-qr',
        group: '遥控',
        label: '打开手机局域网扫码遥控二维码',
        run: () => void handleOpenMobileQr(),
      },
    ];

    for (const s of sessions) {
      base.push({
        id: `session-${s.id}`,
        group: '切换会话',
        label: s.title,
        hint: s.status,
        run: () => handleSelectSession(s.id),
      });
    }
    return base;
  }, [
    uiMode,
    rightInspectorOpen,
    arenaOpen,
    sessions,
    handleCreateSession,
    handleToggleUiMode,
    handleToggleRightInspector,
    handleForkLatest,
    handleOpenHandoff,
    handleOpenMobileQr,
    handleSelectSession,
  ]);

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setAuthToken(tokenInput.trim());
    setTokenInput('');
    await refreshBootstrap();
    wsRef.current?.connect(activeSessionId);
  };

  const renderAuthModal = () =>
    authModalOpen && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[color-mix(in_srgb,var(--bg-canvas)_80%,transparent)] backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-label="守护进程鉴权凭证"
      >
        <form
          onSubmit={handleTokenSubmit}
          className="w-full max-w-md p-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] space-y-3.5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.5} />
            <span>输入本地 Daemon 鉴权 Token (防 RCE 保护)</span>
          </div>
          <p className="text-xs text-[var(--fg-muted)] leading-relaxed">
            未检测到有效 Bearer Token（401）。请粘贴{' '}
            <code className="omni-mono text-[var(--accent)]">daemon-token.secret</code>{' '}
            或使用启动器带 Token 打开页面。
          </p>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="粘贴 64 位十六进制 Bearer Token..."
            className="w-full px-3 py-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono focus:outline-none focus:border-[var(--accent)]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              className="px-4 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--bg-canvas)] text-xs font-medium cursor-pointer"
            >
              验证并连接
            </button>
          </div>
        </form>
      </div>
    );

  // Mobile Companion View (/mobile or ?view=mobile)
  if (isMobileRoute) {
    return (
      <>
        <MobileCompanion
          wsState={wsState}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onSelectSession={handleSelectSession}
          approvals={approvals}
          onDecideApproval={async (id, decision, note) => {
            await api.decideApproval(id, decision, note);
            await refreshBootstrap();
          }}
          messages={ancestryChain}
          streamingText={sessionLive.text}
          isRunning={isRunning}
          onSendMessage={async (text) => {
            await handleSend(isRunning ? 'inject' : 'normal', text);
          }}
          onAbortRun={async () => {
            await api.abortRun(activeSessionId);
          }}
          artifacts={artifacts}
          activeArtifactId={activeArtifactId}
          onSelectArtifact={setActiveArtifactId}
          onCaptureSnapshot={async (artifactId) => {
            await api.captureArtifactSnapshot(artifactId);
            await loadSessionDetails(activeSessionId);
          }}
        />
        {renderAuthModal()}
      </>
    );
  }

  const gatewayLabel = (() => {
    try {
      const u = new URL(settings.gateways[0]?.baseUrl || 'http://127.0.0.1:8317/v1');
      return u.port || u.hostname;
    } catch {
      return '8317';
    }
  })();

  const renderMessageItem = (msg: MessageRecord, idx: number) => {
    if (msg.role === 'plan') {
      let parsedPlan: PlanProposal | null = null;
      try {
        const raw = JSON.parse(msg.content) as PlanProposal;
        parsedPlan = plans.find((p) => p.id === raw.id) ?? raw;
      } catch {
        parsedPlan = null;
      }
      if (parsedPlan) {
        return (
          <PlanReviewCard
            key={msg.id}
            plan={parsedPlan}
            onAnnotateStep={async (planId, stepId, note) => {
              const updated = await api.annotatePlanStep(activeSessionId, {
                planId,
                stepId,
                note,
              });
              setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
            }}
            onApprovePlan={async (planId, mode) => {
              const updated = await api.approvePlan(activeSessionId, { planId, mode });
              setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
              if (mode === 'execute') {
                await handleSend(
                  'normal',
                  `请按已批准的计划 "${updated.title}" 执行（遵循全部行内批注约束）。`,
                );
              }
            }}
          />
        );
      }
    }

    if (msg.role === 'tool') {
      const prevAssistant = ancestryChain[idx - 1];
      if (prevAssistant?.role === 'assistant' && prevAssistant.tool_calls_json) {
        const calls = parseToolCalls(prevAssistant.tool_calls_json);
        if (calls.some((c) => c.id === msg.tool_call_id)) {
          return null;
        }
      }
      return (
        <div
          key={msg.id}
          className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs omni-mono text-[var(--fg-muted)]"
        >
          {msg.content}
        </div>
      );
    }

    if (msg.role === 'system_note') {
      return (
        <div
          key={msg.id}
          className="px-3.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 text-xs text-[var(--fg-muted)] flex items-center justify-between gap-2"
        >
          <span className="truncate">{msg.content}</span>
          <button
            type="button"
            onClick={() => handleForkFromNode(msg.id)}
            title="从此节点分叉 (/fork)"
            className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline shrink-0 cursor-pointer"
          >
            <GitFork className="w-3 h-3" strokeWidth={1.5} />
            <span>/fork</span>
          </button>
        </div>
      );
    }

    if (msg.role === 'user') {
      return (
        <div key={msg.id} className="group flex flex-col items-end">
          <div className="max-w-[85%] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-sm)]">
            {msg.content && <MemoMarkdown content={msg.content} />}
          </div>
          <div className="mt-1 px-1 flex items-center gap-2 text-[11px] text-[var(--fg-muted)]">
            {msg.branch_label && (
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--status-info)]">
                {msg.branch_label}
              </span>
            )}
            <button
              type="button"
              onClick={() => handleForkFromNode(msg.id)}
              title="从此消息分叉新分支 (/fork)"
              aria-label="从此消息分叉新分支"
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] hover:bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--accent)] transition-opacity cursor-pointer"
            >
              <GitFork className="w-3 h-3" strokeWidth={1.5} />
              <span>/fork</span>
            </button>
          </div>
        </div>
      );
    }

    // Assistant message: borderless calm Markdown prose directly on --bg-canvas
    const toolCalls = parseToolCalls(msg.tool_calls_json);
    const pairedToolResults = new Map<string, MessageRecord>();
    if (toolCalls.length > 0) {
      for (let k = idx + 1; k < ancestryChain.length; k++) {
        const cand = ancestryChain[k];
        if (cand.role !== 'tool') break;
        if (cand.tool_call_id) pairedToolResults.set(cand.tool_call_id, cand);
      }
    }

    return (
      <div key={msg.id} className="group w-full py-1">
        {(msg.model_used ||
          msg.branch_label ||
          msg.prompt_tokens > 0 ||
          msg.completion_tokens > 0) && (
          <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px] text-[var(--fg-muted)]">
            <div className="flex items-center gap-2 min-w-0">
              {msg.model_used && (
                <span className="omni-mono truncate text-[var(--fg-muted)]">{msg.model_used}</span>
              )}
              {msg.branch_label && (
                <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--status-info)]">
                  {msg.branch_label}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0 tabular-nums">
              {(msg.prompt_tokens > 0 || msg.completion_tokens > 0) && (
                <span>{msg.prompt_tokens + msg.completion_tokens} tok</span>
              )}
              <button
                type="button"
                onClick={() => handleForkFromNode(msg.id)}
                title="从此消息分叉新分支 (/fork)"
                aria-label="从此消息分叉新分支"
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--accent)] transition-opacity cursor-pointer"
              >
                <GitFork className="w-3 h-3" strokeWidth={1.5} />
                <span>/fork</span>
              </button>
            </div>
          </div>
        )}

        {msg.content && <MemoMarkdown content={msg.content} />}

        {toolCalls.map((tc) => {
          const resultMsg = pairedToolResults.get(tc.id);
          if (tc.name === 'run_shell') {
            const cmd = String(tc.arguments?.command ?? '');
            const exitMatch = resultMsg?.content.match(/exitCode[:=]\s*(-?\d+)/i);
            const exitCode = exitMatch ? Number(exitMatch[1]) : resultMsg ? 0 : undefined;
            return (
              <CommandBlock
                key={tc.id}
                command={cmd}
                exitCode={exitCode}
                output={resultMsg?.content ?? ''}
                onAskFix={(command, code, output) => {
                  void handleSend(
                    isRunning ? 'inject' : 'normal',
                    `命令 \`${command}\` 失败 (exit ${code})，请分析错误并修复：\n\`\`\`\n${output.slice(0, 1500)}\n\`\`\``,
                  );
                }}
              />
            );
          }

          return (
            <div
              key={tc.id}
              className="mt-2.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs omni-mono"
            >
              <div className="flex items-center justify-between gap-2 text-[var(--fg-primary)]">
                <span className="inline-flex items-center gap-1.5 text-[var(--accent)]">
                  <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{tc.name}</span>
                </span>
                <span className="text-[11px] text-[var(--fg-muted)] truncate">
                  {String(tc.arguments?.path ?? tc.arguments?.query ?? '')}
                </span>
              </div>
              {resultMsg && (
                <div className="mt-1 text-[11px] text-[var(--fg-muted)] truncate">
                  {resultMsg.content.slice(0, 160)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="h-dvh w-full max-w-[100vw] flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      <TopBar
        spaces={spaces}
        activeSpaceId={activeSpace?.id ?? activeSpaceId}
        onSelectSpace={(id) => {
          setActiveSpaceId(id);
          const match = sessions.find((s) => s.space_id === id);
          if (match) setActiveSessionId(match.id);
        }}
        onCreateSpace={async (input) => {
          const sp = await api.createSpace(input);
          await refreshBootstrap();
          setActiveSpaceId(sp.id);
        }}
        onDeleteSpace={handleDeleteSpace}
        uiMode={uiMode}
        onToggleUiMode={handleToggleUiMode}
        arenaOpen={arenaOpen}
        onToggleArena={() => setArenaOpen((v) => !v)}
        genes={genes}
        onOpenGenes={() => setGenesOpen(true)}
        onOpenAutomation={() => setAutomationOpen(true)}
        onOpenEcosystem={() => setEcosystemOpen(true)}
        onOpenMobileQr={() => void handleOpenMobileQr()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        coldStart={coldStart}
        budget={budget}
        sessionTokens={sessionTokens}
        routing={settings.modelRouting}
        activeModelId={activeSession?.model_id || settings.modelRouting.chat?.modelId || ''}
        gatewayLabel={gatewayLabel}
        wsState={wsState}
        localPlaygroundEnabled={Boolean(settings.localPlaygroundEnabled)}
        onToggleLeftDrawer={() => {
          if (uiMode === 'visual') setVisualRailOpen((v) => !v);
          else setLeftDrawerOpen((v) => !v);
        }}
        onToggleRightDrawer={handleToggleRightInspector}
        rightInspectorOpen={rightInspectorOpen}
        inspectorBadgeCount={inspectorBadgeCount}
        pendingApprovalsCount={pendingApprovalsTotal}
      />

      {errorBanner && (
        <div className="px-4 py-1.5 bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--bg-surface))] border-b border-[var(--status-danger)]/40 text-xs text-[var(--status-danger)] flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="关闭错误提示"
            className="p-0.5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* Main Content Area: Visual Mode vs Control Mode */}
      {uiMode === 'visual' ? (
        <div className="flex-1 flex min-h-0 overflow-hidden relative">
          {/* Streamlined 320px Visual Prompt Rail */}
          {visualRailOpen && (
            <aside className="w-[320px] max-w-[88vw] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col overflow-hidden z-20 max-[759px]:fixed max-[759px]:top-[var(--topbar-height)] max-[759px]:bottom-0 max-[759px]:left-0">
              <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between text-xs font-medium">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                  <span>创造态指令流</span>
                </span>
                <button
                  type="button"
                  onClick={() => setVisualRailOpen(false)}
                  title="折叠指令栏 (Alt+1)"
                  aria-label="折叠指令栏"
                  className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                >
                  <PanelLeftClose className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
                <ApprovalBanner
                  approvals={sessionApprovals}
                  onDecide={async (id, decision, note) => {
                    await api.decideApproval(id, decision, note);
                    await refreshBootstrap();
                  }}
                />

                {ancestryChain
                  .filter((m) => m.role === 'user' || m.role === 'assistant')
                  .map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 rounded-xl border ${
                        m.role === 'user'
                          ? 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                      }`}
                    >
                      <div className="text-[10px] omni-mono text-[var(--fg-muted)] mb-1">
                        {m.role === 'user' ? '我的需求' : '创作进展'}
                      </div>
                      <MemoMarkdown content={m.content} />
                    </div>
                  ))}

                {sessionLive.text && (
                  <div className="p-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-canvas)]">
                    <MemoMarkdown content={sessionLive.text} streaming />
                  </div>
                )}
              </div>

              <div className="p-3 border-t border-[var(--border-subtle)] space-y-2 bg-[var(--bg-surface)]">
                <div className="flex flex-wrap gap-1 text-[11px]">
                  {[
                    { label: '做网站', text: '帮我做一个高颜值的单页交互网站并实时渲染到视觉画布' },
                    { label: '小游戏', text: '生成一个可以直接在沙盒里试玩的 HTML5 小游戏' },
                    { label: '海报', text: '设计一张现代极简风格的高清活动海报 HTML 工件' },
                    { label: '工具', text: '构建一个可交互的数据可视化小工具面板' },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleComposerChange(preset.text)}
                      className="px-2.5 py-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer transition-colors"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="flex gap-1.5">
                  <textarea
                    rows={2}
                    value={composerText}
                    onChange={(e) => handleComposerChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleSend(isRunning ? 'inject' : 'normal');
                      }
                    }}
                    placeholder="用一句话描述想要的画面或改动..."
                    className="flex-1 px-3 py-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs resize-none focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    disabled={!composerText.trim()}
                    onClick={() => void handleSend(isRunning ? 'inject' : 'normal')}
                    aria-label="发送创意指令"
                    className="px-3 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--bg-canvas)] disabled:opacity-40 cursor-pointer flex items-center justify-center"
                  >
                    <Send className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            </aside>
          )}

          {/* Full-Stage Visual Canvas */}
          <main className="flex-1 min-w-0 h-full overflow-hidden">
            <VisualSandboxPane
              artifacts={artifacts}
              activeArtifactId={activeArtifactId}
              onSelectArtifact={setActiveArtifactId}
              onCaptureSnapshot={async (artifactId) => {
                await api.captureArtifactSnapshot(artifactId);
                await loadSessionDetails(activeSessionId);
              }}
              onQuickCreatePreview={() =>
                void handleSend(
                  'normal',
                  '请创建一个炫酷的交互式网页工件（使用 create_artifact），让我可以直接在视觉画布试玩。',
                )
              }
            />
          </main>
        </div>
      ) : (
        /* Engineer Control Mode: 2-column default, 3-column ONLY when rightInspectorOpen */
        <div
          className={`flex-1 omni-workspace-grid min-h-0 overflow-hidden relative ${
            rightInspectorOpen ? 'omni-workspace-grid--inspector-open' : ''
          }`}
        >
          {/* Left Pane (Full at >=1440px, Compact 56px rail at 960-1439px, Drawer on <960px) */}
          <div className="omni-tiling-hide omni-mobile-hide h-full min-h-0 overflow-hidden">
            <div className="hidden min-[1440px]:block h-full">
              <InboxTreeSidebar
                activeSpace={activeSpace}
                sessions={sessions}
                activeSessionId={activeSessionId}
                nodes={nodes}
                activeLeafId={activeLeafId}
                onSelectSession={handleSelectSession}
                onCreateSession={handleCreateSession}
                onRenameSession={handleRenameSession}
                onDeleteSession={handleDeleteSession}
                onOpenCommandPalette={() => setPaletteOpen(true)}
                onSelectLeaf={handleSelectLeaf}
                onForkFromNode={handleForkFromNode}
                onPruneNode={handlePruneNode}
                onSaveMemoryBank={async (spaceId, md) => {
                  await api.updateSpace(spaceId, { memoryBankMd: md });
                  await refreshBootstrap();
                }}
              />
            </div>
            <div className="hidden min-[960px]:block min-[1440px]:hidden h-full">
              <InboxTreeSidebar
                compactRail
                activeSpace={activeSpace}
                sessions={sessions}
                activeSessionId={activeSessionId}
                nodes={nodes}
                activeLeafId={activeLeafId}
                onSelectSession={handleSelectSession}
                onCreateSession={handleCreateSession}
                onRenameSession={handleRenameSession}
                onDeleteSession={handleDeleteSession}
                onOpenCommandPalette={() => setPaletteOpen(true)}
                onSelectLeaf={handleSelectLeaf}
                onForkFromNode={handleForkFromNode}
                onPruneNode={handlePruneNode}
                onSaveMemoryBank={async () => {}}
                onExpandRail={() => setLeftDrawerOpen(true)}
              />
            </div>
          </div>

          {/* Left Slide-Over Drawer for <=1439px / Hyprland 600-959px */}
          {leftDrawerOpen && (
            <div
              aria-hidden="true"
              onClick={() => setLeftDrawerOpen(false)}
              className="fixed inset-x-0 top-[var(--topbar-height)] bottom-0 z-30 backdrop-blur-[1px] min-[1440px]:hidden"
              style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 68%, transparent)' }}
            />
          )}
          {leftDrawerOpen && (
            <div className="omni-tiling-drawer fixed top-[var(--topbar-height)] bottom-0 left-0 z-40 w-[min(320px,88vw)] bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden min-[1440px]:hidden">
              <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between text-xs">
                <span className="font-medium">任务收件箱与分支树</span>
                <button
                  type="button"
                  onClick={() => setLeftDrawerOpen(false)}
                  aria-label="关闭左侧收件箱抽屉"
                  className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
              <div className="flex-1 min-h-0">
                <InboxTreeSidebar
                  activeSpace={activeSpace}
                  sessions={sessions}
                  activeSessionId={activeSessionId}
                  nodes={nodes}
                  activeLeafId={activeLeafId}
                  onSelectSession={handleSelectSession}
                  onCreateSession={handleCreateSession}
                  onRenameSession={handleRenameSession}
                  onDeleteSession={handleDeleteSession}
                  onOpenCommandPalette={() => setPaletteOpen(true)}
                  onSelectLeaf={handleSelectLeaf}
                  onForkFromNode={handleForkFromNode}
                  onPruneNode={handlePruneNode}
                  onSaveMemoryBank={async (spaceId, md) => {
                    await api.updateSpace(spaceId, { memoryBankMd: md });
                    await refreshBootstrap();
                  }}
                />
              </div>
            </div>
          )}

          {/* Center Pane: Conversation Stream or Split Arena */}
          <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--bg-canvas)]">
            {arenaOpen ? (
              <SplitArenaView
                availableModels={availableModels}
                defaultJudgeModelId={settings.modelRouting.judge?.modelId || ''}
                sessionId={activeSessionId}
                liveCandidates={arenaLiveCandidates}
                onRunArena={(req) => {
                  setArenaLiveCandidates({});
                  return api.runArena(req);
                }}
                onAdoptCandidate={async (cand, arenaPrompt) => {
                  await handleSend(
                    isRunning ? 'inject' : 'normal',
                    `[采纳盲测优胜模型 ${cand.modelId}] 原问题：${arenaPrompt}\n\n采纳回答：\n${cand.content}\n\n请基于以上方案继续推进当前会话。`,
                  );
                  setArenaOpen(false);
                }}
                onClose={() => setArenaOpen(false)}
              />
            ) : (
              <>
                {/* Quiet Center Header */}
                <div className="h-10 px-5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3 text-xs shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare
                      className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                      strokeWidth={1.5}
                    />
                    <span className="font-medium text-[var(--fg-primary)] truncate">
                      {activeSession?.title ?? 'Main Session'}
                    </span>
                    <span className="text-[11px] omni-mono text-[var(--fg-muted)] hidden min-[760px]:inline truncate">
                      {activeSpace?.workspace_path}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--fg-muted)] tabular-nums shrink-0">
                    {ancestryChain.length} 节点
                  </span>
                </div>

                {/* Spacious Centered Conversation Feed */}
                <div className="flex-1 overflow-y-auto min-h-0">
                  <div className="max-w-[780px] mx-auto w-full px-5 py-6 space-y-6">
                    <ApprovalBanner
                      approvals={sessionApprovals}
                      onDecide={async (id, decision, note) => {
                        await api.decideApproval(id, decision, note);
                        await refreshBootstrap();
                      }}
                    />

                    {ancestryChain.length === 0 && !sessionLive.text ? (
                      bootstrapReady &&
                      availableModels.length === 0 &&
                      !settings.localPlaygroundEnabled &&
                      !onboardingDismissed ? (
                        <div className="py-10 flex flex-col items-center justify-center">
                          <div className="w-full max-w-[540px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-md)] space-y-5">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-3">
                                <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)] shrink-0">
                                  <Sparkles className="w-4 h-4" strokeWidth={1.5} />
                                </div>
                                <div className="space-y-1">
                                  <h2 className="text-sm font-semibold text-[var(--fg-primary)] tracking-tight">
                                    OmniKernel 微内核已就绪（冷启动 {coldStart.totalTokens} Tokens）
                                  </h2>
                                  <p className="text-xs text-[var(--fg-muted)] leading-relaxed">
                                    尚未检测到可用模型渠道。可一键探测本地网关、接入 BYOK Key，或显式开启零成本本地演练模式立即体验全链路功能。
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setOnboardingDismissed(true)}
                                className="p-1 rounded-lg text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                                title="稍后配置"
                                aria-label="关闭引导卡片"
                              >
                                <X className="w-4 h-4" strokeWidth={1.5} />
                              </button>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={onboardingBusy}
                                onClick={() => void handleDiscoverGateways(false)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)]/60 disabled:opacity-50 cursor-pointer transition-colors"
                              >
                                <Radar className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                                <span>自动探测 8317 / Ollama</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setSettingsOpen(true)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)]/60 cursor-pointer transition-colors"
                              >
                                <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                                <span>配置 API Key</span>
                              </button>
                              <button
                                type="button"
                                disabled={onboardingBusy}
                                onClick={() => void handleTogglePlayground(true)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50 cursor-pointer transition-opacity"
                              >
                                <FlaskConical className="w-3.5 h-3.5" strokeWidth={1.5} />
                                <span>开启本地演练模式 Playground</span>
                              </button>
                            </div>

                            <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
                              提示：本地演练模式 (
                              <code className="omni-mono">omnikernel://playground</code>
                              ) 仅作为显式沙盒体验渠道，绝不静默伪造付费模型；输入{' '}
                              <kbd className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono">
                                /
                              </kbd>{' '}
                              可唤起内置斜杠指令，或按{' '}
                              <kbd className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono">
                                Ctrl+K
                              </kbd>{' '}
                              打开命令面板。
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="py-16 flex flex-col items-center justify-center text-center text-xs text-[var(--fg-muted)] space-y-3">
                          <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent)]">
                            <Sparkles className="w-5 h-5" strokeWidth={1.5} />
                          </div>
                          <p className="text-sm font-medium text-[var(--fg-primary)] tracking-tight">
                            OmniKernel 微内核已就绪（冷启动 {coldStart.totalTokens} Tokens）
                          </p>
                          {settings.localPlaygroundEnabled && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                              <FlaskConical className="w-3 h-3" strokeWidth={1.5} />
                              <span>本地演练模式已启用 · $0 沙盒</span>
                            </span>
                          )}
                          <p className="max-w-md leading-relaxed">
                            仅加载 4 把原子核心工具 + ToolSearch。在下方输入指令，或按{' '}
                            <kbd className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono">
                              Ctrl+K
                            </kbd>{' '}
                            打开命令面板。
                          </p>
                        </div>
                      )
                    ) : (
                      ancestryChain.map((msg, idx) => renderMessageItem(msg, idx))
                    )}

                    {/* Active Streaming Block (Borderless directly on --bg-canvas) */}
                    {(isRunning ||
                      sessionLive.text ||
                      sessionLive.thinking ||
                      sessionLive.tools.length > 0) && (
                      <div className="w-full py-1 space-y-2.5">
                        <div className="flex items-center gap-2 text-[11px] text-[var(--accent)]">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                          <span className="font-medium">正在生成回复</span>
                        </div>
                        {sessionLive.thinking && (
                          <details className="text-xs text-[var(--fg-muted)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-3">
                            <summary className="cursor-pointer font-medium">
                              推理思考过程 (Thinking)
                            </summary>
                            <div className="mt-2 whitespace-pre-wrap omni-mono text-[11px] leading-relaxed">
                              {sessionLive.thinking}
                            </div>
                          </details>
                        )}
                        {sessionLive.tools.map((t) =>
                          t.name === 'run_shell' ? (
                            <CommandBlock
                              key={t.toolCallId}
                              command={String(t.arguments?.command ?? '')}
                              running={t.running}
                              exitCode={t.exitCode}
                              durationMs={t.durationMs}
                              output={t.error || t.output}
                            />
                          ) : (
                            <div
                              key={t.toolCallId}
                              className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs omni-mono flex items-center justify-between gap-2"
                            >
                              <span className="inline-flex items-center gap-1.5 text-[var(--accent)]">
                                <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                                <span>{t.name}</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--fg-muted)]">
                                {t.running ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
                                    <span>执行中...</span>
                                  </>
                                ) : t.ok ? (
                                  <>
                                    <Check
                                      className="w-3 h-3 text-[var(--status-ok)]"
                                      strokeWidth={1.5}
                                    />
                                    <span className="text-[var(--status-ok)]">完成</span>
                                  </>
                                ) : (
                                  <>
                                    <AlertCircle
                                      className="w-3 h-3 text-[var(--status-danger)]"
                                      strokeWidth={1.5}
                                    />
                                    <span className="text-[var(--status-danger)]">拦截/失败</span>
                                  </>
                                )}
                              </span>
                            </div>
                          ),
                        )}
                        <MemoMarkdown content={sessionLive.text} streaming={isRunning} />
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>
                </div>

                {/* Centered Floating Dual-Action Composer */}
                <DualComposer
                  value={composerText}
                  onChange={handleComposerChange}
                  attachments={composerAttachments}
                  onChangeAttachments={setComposerAttachments}
                  isRunning={isRunning}
                  permissionMode={activeSession?.permission_mode ?? settings.defaultPermissionMode}
                  onChangePermissionMode={async (mode: PermissionMode) => {
                    if (!activeSessionId) return;
                    setSessions((prev) =>
                      prev.map((s) =>
                        s.id === activeSessionId ? { ...s, permission_mode: mode } : s,
                      ),
                    );
                    await api.updateSession(activeSessionId, { permission_mode: mode });
                  }}
                  modelId={activeSession?.model_id || settings.modelRouting.chat?.modelId || ''}
                  availableModels={availableModels}
                  onChangeModel={async (modelId) => {
                    if (!activeSessionId) return;
                    setSessions((prev) =>
                      prev.map((s) => (s.id === activeSessionId ? { ...s, model_id: modelId } : s)),
                    );
                    await api.updateSession(activeSessionId, { model_id: modelId });
                  }}
                  piiRedaction={settings.piiRedaction}
                  onTogglePii={async () => {
                    const next = !settings.piiRedaction;
                    setSettings((prev) => ({ ...prev, piiRedaction: next }));
                    await api.saveSettings({ piiRedaction: next });
                  }}
                  queuedItems={queuedItems}
                  onCancelQueued={async (itemId) => {
                    await api.cancelQueued(activeSessionId, itemId);
                    setQueuedItems((prev) => prev.filter((q) => q.id !== itemId));
                  }}
                  onSend={(mode) => void handleSend(mode)}
                  onAbort={() => void api.abortRun(activeSessionId)}
                  onForkLatest={handleForkLatest}
                  onOpenHandoff={() => void handleOpenHandoff()}
                  onProposePlan={() => void handleProposePlan()}
                />
              </>
            )}
          </main>

          {/* Right Inspector Pane (mounted ONLY when rightInspectorOpen is true on >=960px) */}
          {rightInspectorOpen && (
            <div className="omni-tiling-hide omni-mobile-hide relative h-full min-h-0 flex border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {/* Pointer drag handle */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖拽调整右侧面板宽度"
                onPointerDown={handleRightResizeStart}
                className="w-1 h-full cursor-col-resize hover:bg-[var(--accent)]/60 transition-colors shrink-0"
              />
              <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
                <div className="h-10 px-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 text-xs shrink-0">
                  <div className="flex-1 grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => setRightTab('canvas')}
                      className={`inline-flex items-center justify-center gap-1 py-1 rounded-[var(--radius-sm)] cursor-pointer transition-colors ${
                        rightTab === 'canvas'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>画布</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRightTab('diff');
                        void refreshGitDiff();
                      }}
                      className={`inline-flex items-center justify-center gap-1 py-1 rounded-[var(--radius-sm)] cursor-pointer transition-colors ${
                        rightTab === 'diff'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                    >
                      <FileDiff className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span className="tabular-nums">±Diff ({diffBadgeCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRightTab('plan')}
                      className={`inline-flex items-center justify-center gap-1 py-1 rounded-[var(--radius-sm)] cursor-pointer transition-colors ${
                        rightTab === 'plan'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                    >
                      <ClipboardList className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span className="tabular-nums">计划 ({plans.length})</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCloseDesktopInspector}
                    title="关闭检视面板 (Alt+3)"
                    aria-label="关闭右侧检视面板"
                    className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-hidden">
                  {rightTab === 'canvas' && (
                    <VisualSandboxPane
                      artifacts={artifacts}
                      activeArtifactId={activeArtifactId}
                      onSelectArtifact={setActiveArtifactId}
                      onCaptureSnapshot={async (artifactId) => {
                        await api.captureArtifactSnapshot(artifactId);
                        await loadSessionDetails(activeSessionId);
                      }}
                      onQuickCreatePreview={() =>
                        void handleSend(
                          'normal',
                          '请生成一个可以交互体验的网页/小游戏工件（调用 create_artifact）。',
                        )
                      }
                    />
                  )}

                  {rightTab === 'diff' && (
                    <DiffReviewPane
                      checkpoints={checkpoints}
                      latestReview={latestReview}
                      reviewing={reviewing}
                      gitDiff={gitDiff}
                      gitDiffLoading={gitDiffLoading}
                      onRefreshGitDiff={() => refreshGitDiff()}
                      onRevertGitFile={handleRevertGitFile}
                      onRunReview={async () => {
                        setReviewing(true);
                        try {
                          const res = await api.runCrossReview(activeSessionId);
                          setLatestReview(res);
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setReviewing(false);
                        }
                      }}
                      onUndoCheckpoint={async (cpId) => {
                        await api.undoCheckpoint(cpId);
                        await loadSessionDetails(activeSessionId);
                        await refreshGitDiff();
                      }}
                      onApplyReviewFix={(finding: CrossReviewFinding) => {
                        void handleSend(
                          isRunning ? 'inject' : 'normal',
                          `请修复异构审查官提出的问题（${finding.severity}${finding.filePath ? ` @ ${finding.filePath}${finding.line ? `:${finding.line}` : ''}` : ''}）：${finding.message}${finding.suggestion ? `\n建议：${finding.suggestion}` : ''}`,
                        );
                      }}
                    />
                  )}

                  {rightTab === 'plan' && (
                    <div className="h-full overflow-y-auto p-3.5 space-y-3 bg-[var(--bg-canvas)]">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!newPlanGoal.trim()) return;
                          const g = newPlanGoal.trim();
                          setNewPlanGoal('');
                          void handleProposePlan(g);
                        }}
                        className="flex gap-1.5"
                      >
                        <input
                          type="text"
                          value={newPlanGoal}
                          onChange={(e) => setNewPlanGoal(e.target.value)}
                          placeholder="输入目标，生成可逐行批注的计划..."
                          className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs focus:outline-none focus:border-[var(--accent)]"
                        />
                        <button
                          type="submit"
                          disabled={!newPlanGoal.trim()}
                          className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          生成计划
                        </button>
                      </form>

                      {plans.length === 0 ? (
                        <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                          尚无计划卡片。可在上方输入目标或点击输入框底部 Plan 按钮触发。
                        </div>
                      ) : (
                        [...plans].reverse().map((plan) => (
                          <PlanReviewCard
                            key={plan.id}
                            plan={plan}
                            onAnnotateStep={async (planId, stepId, note) => {
                              const updated = await api.annotatePlanStep(activeSessionId, {
                                planId,
                                stepId,
                                note,
                              });
                              setPlans((prev) =>
                                prev.map((p) => (p.id === updated.id ? updated : p)),
                              );
                            }}
                            onApprovePlan={async (planId, mode) => {
                              const updated = await api.approvePlan(activeSessionId, {
                                planId,
                                mode,
                              });
                              setPlans((prev) =>
                                prev.map((p) => (p.id === updated.id ? updated : p)),
                              );
                              if (mode === 'execute') {
                                await handleSend(
                                  'normal',
                                  `请按已批准计划 "${updated.title}" 执行（包含所有批注要求）。`,
                                );
                              }
                            }}
                          />
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Right Slide-Over Drawer for Hyprland 600-959px / <960px */}
          {rightDrawerOpen && (
            <div
              aria-hidden="true"
              onClick={() => setRightDrawerOpen(false)}
              className="fixed inset-x-0 top-[var(--topbar-height)] bottom-0 z-30 backdrop-blur-[1px] min-[960px]:hidden"
              style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 68%, transparent)' }}
            />
          )}
          {rightDrawerOpen && (
            <div className="omni-tiling-drawer fixed top-[var(--topbar-height)] bottom-0 right-0 z-40 w-[min(380px,90vw)] bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden min-[960px]:hidden">
              <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between text-xs">
                <div className="flex items-center gap-1">
                  {(['canvas', 'diff', 'plan'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setRightTab(t);
                        if (t === 'diff') void refreshGitDiff();
                      }}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        rightTab === t
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--fg-muted)]'
                      }`}
                    >
                      {t === 'canvas' ? '画布' : t === 'diff' ? 'Diff' : '计划'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setRightDrawerOpen(false)}
                  aria-label="关闭右侧检视抽屉"
                  className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                {rightTab === 'canvas' && (
                  <VisualSandboxPane
                    artifacts={artifacts}
                    activeArtifactId={activeArtifactId}
                    onSelectArtifact={setActiveArtifactId}
                    onCaptureSnapshot={async (artifactId) => {
                      await api.captureArtifactSnapshot(artifactId);
                      await loadSessionDetails(activeSessionId);
                    }}
                  />
                )}
                {rightTab === 'diff' && (
                  <DiffReviewPane
                    checkpoints={checkpoints}
                    latestReview={latestReview}
                    reviewing={reviewing}
                    gitDiff={gitDiff}
                    gitDiffLoading={gitDiffLoading}
                    onRefreshGitDiff={() => refreshGitDiff()}
                    onRevertGitFile={handleRevertGitFile}
                    onRunReview={async () => {
                      setReviewing(true);
                      try {
                        setLatestReview(await api.runCrossReview(activeSessionId));
                      } finally {
                        setReviewing(false);
                      }
                    }}
                    onUndoCheckpoint={async (cpId) => {
                      await api.undoCheckpoint(cpId);
                      await loadSessionDetails(activeSessionId);
                      await refreshGitDiff();
                    }}
                    onApplyReviewFix={(f) =>
                      void handleSend('normal', `修复审查意见：${f.message}`)
                    }
                  />
                )}
                {rightTab === 'plan' && (
                  <div className="h-full overflow-y-auto p-3 space-y-3 bg-[var(--bg-canvas)]">
                    {[...plans].reverse().map((plan) => (
                      <PlanReviewCard
                        key={plan.id}
                        plan={plan}
                        onAnnotateStep={async (planId, stepId, note) => {
                          const updated = await api.annotatePlanStep(activeSessionId, {
                            planId,
                            stepId,
                            note,
                          });
                          setPlans((prev) =>
                            prev.map((p) => (p.id === updated.id ? updated : p)),
                          );
                        }}
                        onApprovePlan={async (planId, mode) => {
                          const updated = await api.approvePlan(activeSessionId, { planId, mode });
                          setPlans((prev) =>
                            prev.map((p) => (p.id === updated.id ? updated : p)),
                          );
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Drawers & Modals */}
      <GeneMatrixDrawer
        open={genesOpen}
        genes={genes}
        onToggleGene={async (id, enabled) => {
          const updated = await api.patchGene(id, { enabled });
          setGenes((prev) => prev.map((g) => (g.id === id ? updated : g)));
          const cs = await api.getColdStartMetrics().catch(() => null);
          if (cs) setColdStart(cs);
        }}
        onClose={() => setGenesOpen(false)}
      />

      <GatewaySettings
        open={settingsOpen}
        settings={settings}
        probedModels={availableModels}
        onProbeModels={async () => {
          const res = await api.probeGatewayModels();
          if (res.models?.length) {
            setProbedModels((prev) => Array.from(new Set([...prev, ...res.models])));
          }
          return res;
        }}
        onSaveAll={async ({ gateways, routing, settings: patch }) => {
          const [savedGw, savedRt, savedSettings] = await Promise.all([
            api.saveGateways(gateways),
            api.saveRouting(routing),
            api.saveSettings(patch),
          ]);
          const merged: AppSettings = {
            ...savedSettings,
            gateways: savedGw,
            modelRouting: savedRt,
          };
          setSettings(merged);
          applyThemeState(merged.themeMode, omarchyPalette);
          wsRef.current?.setThemeMode(merged.themeMode);
          await refreshBootstrap();
        }}
        onDiscoverGateways={() => handleDiscoverGateways(false)}
        onTogglePlayground={handleTogglePlayground}
        onClose={() => setSettingsOpen(false)}
      />

      <HandoffModal
        open={handoffOpen}
        draft={handoffDraft}
        loading={handoffLoading}
        spaces={spaces}
        activeSpaceId={activeSpace?.id ?? activeSpaceId}
        availableModels={availableModels}
        onClose={() => setHandoffOpen(false)}
        onCommit={async (input) => {
          const res = await api.commitHandoff(activeSessionId, input);
          await refreshBootstrap();
          setActiveSessionId(res.session.id);
        }}
      />

      <MobileQrModal
        open={mobileQrOpen}
        pairing={mobilePairing}
        loading={mobileQrLoading}
        onEnableLanRemote={async () => {
          await api.saveSettings({ allowLanRemote: true });
          const next = await api.getMobilePairing();
          setMobilePairing(next);
          await refreshBootstrap();
        }}
        onClose={() => setMobileQrOpen(false)}
      />

      <CommandPalette
        open={paletteOpen}
        actions={paletteActions}
        onClose={() => setPaletteOpen(false)}
      />

      <AutomationDrawer
        open={automationOpen}
        activeSessionId={activeSessionId}
        onClose={() => setAutomationOpen(false)}
        refreshSignal={automationRefreshSignal}
      />

      <EcosystemPanel
        open={ecosystemOpen}
        activeSpacePath={activeSpace?.workspace_path}
        onInsertPrompt={(text) => {
          handleComposerChange(composerText ? `${composerText}\n${text}` : text);
          setEcosystemOpen(false);
        }}
        onClose={() => setEcosystemOpen(false)}
      />

      {renderAuthModal()}
    </div>
  );
}

export default App;
