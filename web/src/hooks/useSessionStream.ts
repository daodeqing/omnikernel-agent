import { chatEfforts, isEffort } from '../../../src/conversation-preferences';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppLocale,
  AppSettings,
  ApprovalRecord,
  ArenaCandidateResult,
  ArtifactRecord,
  AttachmentInput,
  BootstrapPayload,
  CheckpointRecord,
  CitationRecord,
  CrossReviewResult,
  DocumentRecord,
  GitDiffResult,
  GrillSessionState,
  InboxReviewItem,
  MemoryRecord,
  MessageRecord,
  OmarchyPalette,
  PlanProposal,
  QueuedMessage,
  ResearchRunView,
  ResolvedCitationView,
  SendMode,
  SessionInboxItem,
  SkillIndexEntry,
  SkillScanRejection,
  StreamEvent,
  UiMode,
} from '../../../src/types';
import { api, ApiAuthError, getAuthToken, type SideAnswer } from '../lib/api';
import {
  getCachedBootstrap,
  getCachedDraft,
  getCachedTree,
  setCachedDraft,
  setCachedTree,
} from '../lib/local-cache';
import { OmniWsClient, type WsConnectionState } from '../lib/ws-client';
import type { LiveArenaCandidate } from '../components/SplitArenaView';

export interface LiveToolItem {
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

export interface LiveStreamState {
  running: boolean;
  text: string;
  thinking: string;
  tools: LiveToolItem[];
}

export type InspectorTab = 'files' | 'canvas' | 'diff' | 'plan' | 'sources' | 'terminal';
export interface SideQuestion {
  sessionId: string;
  question: string;
  answer?: SideAnswer;
  error?: string;
}

export type SourcesSubTab = 'citations' | 'research' | 'memories' | 'skills';

export function computeAncestryChain(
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

export interface UseSessionStreamOptions {
  pendingRetryId?: string;
  activeSessionId: string;
  activeSession?: SessionInboxItem;
  activeSpaceId: string;
  bootstrapReady: boolean;
  locale: AppLocale;
  settings: AppSettings;
  onSetSessions: React.Dispatch<React.SetStateAction<SessionInboxItem[]>>;
  onSetApprovals: React.Dispatch<React.SetStateAction<ApprovalRecord[]>>;
  onSetBudget: React.Dispatch<React.SetStateAction<BootstrapPayload['budget']>>;
  onSetOmarchyPalette: React.Dispatch<React.SetStateAction<OmarchyPalette | null>>;
  onSetError: (err: string | null) => void;
  onRequireAuth: () => void;
  onApplyBootstrap: (boot: BootstrapPayload) => void;
  onRefreshBootstrap: () => Promise<void>;
  onAutoOpenInspector: (tab?: InspectorTab) => void;
  onOpenUtility: (name: string) => void;
  onOpenSettings: (tab: 'providers' | 'routing' | 'conversation' | 'safety' | 'desktop') => void;
  onTaskEvent: (event: StreamEvent) => void;
  onSavedSettings: (value: AppSettings) => void;
  onSavedHonesty: (enabled: boolean) => void;
  onOpenArena: () => void;
  onOpenHandoff: () => void;
  onOpenAutomationTab?: (tab: 'schedules' | 'swarm') => void;
}

export function useSessionStream(opts: UseSessionStreamOptions) {
  const {
    activeSessionId,
    activeSession,
    activeSpaceId,
    bootstrapReady,
    locale,
    settings,
    onSetSessions,
    onSetApprovals,
    onSetBudget,
    onSetOmarchyPalette,
    onSetError,
    onRequireAuth,
    onApplyBootstrap,
    onRefreshBootstrap,
    onAutoOpenInspector,
    onOpenArena,
    onOpenHandoff,
    onOpenAutomationTab,
  } = opts;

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
  const [spaceDocuments, setSpaceDocuments] = useState<DocumentRecord[]>([]);
  const [sessionCitations, setSessionCitations] = useState<CitationRecord[]>([]);
  const [activeCitation, setActiveCitation] = useState<ResolvedCitationView | null>(null);
  const [citationLoading, setCitationLoading] = useState(false);
  const [grillInterviews, setGrillInterviews] = useState<GrillSessionState[]>([]);
  const [researchRuns, setResearchRuns] = useState<ResearchRunView[]>([]);
  const [spaceMemories, setSpaceMemories] = useState<MemoryRecord[]>([]);
  const [memoryDisabledForTurn, setMemoryDisabledForTurn] = useState(false);
  const [skillsList, setSkillsList] = useState<SkillIndexEntry[]>([]);
  const [skillRejections, setSkillRejections] = useState<SkillScanRejection[]>([]);
  const [inboxReviews, setInboxReviews] = useState<InboxReviewItem[]>([]);
  const [sourcesSubTab, setSourcesSubTab] = useState<SourcesSubTab>('citations');
  const [wave3Busy, setWave3Busy] = useState(false);
  const [liveMap, setLiveMap] = useState<Record<string, LiveStreamState>>({});
  const [arenaLiveCandidates, setArenaLiveCandidates] = useState<
    Record<string, LiveArenaCandidate>
  >({});
  const [wsState, setWsState] = useState<WsConnectionState>('disconnected');
  const [composerText, setComposerText] = useState('');
  const [commandNotice, setCommandNotice] = useState('');
  const savingEffort = useRef(false);
  useEffect(() => { setCommandNotice(''); }, [activeSessionId]);
  useEffect(() => {
    if (!commandNotice) return;
    const timer = window.setTimeout(() => setCommandNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [commandNotice]);
  const [sideQuestion, setSideQuestion] = useState<SideQuestion | null>(null);
  const [skillError, setSkillError] = useState('');
  const latestText = useRef(composerText);
  latestText.current = composerText;
  const sideRequest = useRef<AbortController | null>(null);
  const draftSession = useRef('');
  const dismissSideQuestion = useCallback(() => {
    sideRequest.current?.abort();
    sideRequest.current = null;
    setSideQuestion(null);
  }, []);
  useEffect(() => {
    dismissSideQuestion();
    setSkillError('');
    return () => sideRequest.current?.abort();
  }, [activeSessionId, dismissSideQuestion]);
  const [composerAttachments, setComposerAttachments] = useState<AttachmentInput[]>([]);
  const [automationRefreshSignal, setAutomationRefreshSignal] = useState(0);
  const [filesRefreshSignal, setFilesRefreshSignal] = useState(0);
  const [lastRetryPayload, setLastRetryPayload] = useState<{
    kind: 'chat' | 'plan';
    text: string;
  } | null>(null);
  const [planningBusy, setPlanningBusy] = useState(false);

  const wsRef = useRef<OmniWsClient | null>(null);
  const callbacksRef = useRef(opts);
  callbacksRef.current = opts;
  const activeSessionRef = useRef(activeSessionId);
  activeSessionRef.current = activeSessionId;
  const activeSpaceRef = useRef(activeSpaceId);
  activeSpaceRef.current = activeSpaceId;
  const inspectorClosedByUserRef = useRef<Set<string>>(new Set());
  const autoTabInitializedRef = useRef<Set<string>>(new Set());
  const onOpenHandoffRef = useRef(onOpenHandoff);
  onOpenHandoffRef.current = onOpenHandoff;
  const onAutoOpenInspectorRef = useRef(onAutoOpenInspector);
  onAutoOpenInspectorRef.current = onAutoOpenInspector;
  const localeRef = useRef(locale);
  localeRef.current = locale;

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
  const isRunning = sessionLive.running || activeSession?.status === 'running' || Boolean(opts.pendingRetryId);

  // Another client may have started this turn. Show the current prompt and
  // completed calls while paused, without resetting drafts or moving the inspector.
  useEffect(() => {
    if (!activeSessionId || !opts.pendingRetryId || !bootstrapReady) return;
    let cancelled = false;
    void api.getSessionTree(activeSessionId).then((tree) => {
      if (cancelled || activeSessionRef.current !== activeSessionId) return;
      setNodes(tree.nodes);
      setActiveLeafId(tree.activeLeafId);
      setSessionCitations(tree.citations ?? []);
    }).catch((err) => {
      if (!cancelled && !(err instanceof ApiAuthError)) {
        callbacksRef.current.onSetError(err instanceof Error ? err.message : String(err));
      }
    });
    return () => { cancelled = true; };
  }, [activeSessionId, opts.pendingRetryId, bootstrapReady]);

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

  const refreshGitDiff = useCallback(async (sessionIdOverride?: string) => {
    const sid = sessionIdOverride ?? activeSessionRef.current;
    if (!sid) return;
    setGitDiffLoading(true);
    try {
      const diff = await api.getSessionGitDiff(sid);
      setGitDiff(diff);
      if (
        !diff.clean &&
        diff.files.length > 0 &&
        !inspectorClosedByUserRef.current.has(sid)
      ) {
        onAutoOpenInspectorRef.current();
      }
    } catch {
      // Keep previous diff state gracefully
    } finally {
      setGitDiffLoading(false);
    }
  }, []);

  const refreshDocuments = useCallback(async (spaceIdOverride?: string) => {
    const spId = spaceIdOverride ?? activeSpaceRef.current;
    if (!spId) return;
    try {
      const res = await api.listDocuments({ spaceId: spId });
      if (activeSpaceRef.current === spId) {
        setSpaceDocuments(res.documents ?? []);
      }
    } catch {
      // ignore non-fatal list error
    }
  }, []);

  const refreshWave3Data = useCallback(
    async (sessionIdOverride?: string, spaceIdOverride?: string) => {
      const sid = sessionIdOverride ?? activeSessionRef.current;
      const spId = spaceIdOverride ?? activeSpaceRef.current;
      if (!spId) return;
      try {
        const [grillRes, researchRes, memRes, skillsRes] = await Promise.all([
          sid ? api.listGrills({ sessionId: sid }).catch(() => ({ interviews: [] })) : Promise.resolve({ interviews: [] }),
          sid ? api.listResearch({ sessionId: sid }).catch(() => ({ runs: [] })) : Promise.resolve({ runs: [] }),
          api.listMemories({ spaceId: spId }).catch(() => ({ memories: [] })),
          api.listSkills({ spaceId: spId, sessionId: sid || undefined }).catch(() => ({ skills: [], rejections: [], roots: [] })),
        ]);
        if (activeSpaceRef.current === spId) {
          setSpaceMemories(memRes.memories ?? []);
          setSkillsList(skillsRes.skills ?? []);
          setSkillRejections(skillsRes.rejections ?? []);
        }
        if (sid && activeSessionRef.current === sid) {
          setGrillInterviews(grillRes.interviews ?? []);
          setResearchRuns(researchRes.runs ?? []);
        }
      } catch {
        // non-fatal
      }
    },
    [],
  );

  const refreshInboxReviews = useCallback(async (spaceIdOverride?: string) => {
    const spId = spaceIdOverride ?? activeSpaceRef.current;
    if (!spId) return;
    try {
      const res = await api.listInboxReviews(spId);
      if (activeSpaceRef.current === spId) {
        setInboxReviews(res.items ?? []);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const handleAckScheduleExecution = useCallback(
    async (executionId: string) => {
      try {
        await api.ackScheduleExecution(executionId);
        await refreshInboxReviews();
        setAutomationRefreshSignal((n) => n + 1);
      } catch (err) {
        callbacksRef.current.onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshInboxReviews],
  );

  const handleOpenCitation = useCallback(
    async (citationId: string) => {
      if (!citationId) return;
      setCitationLoading(true);
      setSourcesSubTab('citations');
      inspectorClosedByUserRef.current.delete(activeSessionRef.current);
      onAutoOpenInspectorRef.current('sources');
      try {
        const resolved = await api.getCitation(citationId, activeSpaceRef.current || undefined);
        setActiveCitation(resolved);
      } catch (err) {
        callbacksRef.current.onSetError(err instanceof Error ? err.message : String(err));
      } finally {
        setCitationLoading(false);
      }
    },
    [],
  );

  const handleDeleteDocument = useCallback(
    async (documentId: string) => {
      const spId = activeSpaceRef.current;
      if (!spId) return;
      try {
        await api.deleteDocument(documentId, spId);
        await refreshDocuments(spId);
        setActiveCitation((prev) => {
          if (prev && prev.citation.document_id === documentId) {
            void api
              .getCitation(prev.citation.citation_id, spId)
              .then((next) => setActiveCitation(next))
              .catch(() => {});
          }
          return prev;
        });
      } catch (err) {
        callbacksRef.current.onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshDocuments],
  );

  const loadSessionDetails = useCallback(
    async (sessionId: string) => {
      if (!sessionId) return;

      const [cachedTree, cachedDraft] = await Promise.all([
        getCachedTree(sessionId),
        getCachedDraft(sessionId),
      ]);
      if (cachedTree && activeSessionRef.current === sessionId) {
        setNodes(cachedTree.nodes);
        setActiveLeafId(cachedTree.activeLeafId);
        setCheckpoints(cachedTree.checkpoints);
      }
      if (activeSessionRef.current === sessionId && draftSession.current !== sessionId) {
        draftSession.current = sessionId;
        setComposerText(/^\s*\/btw(?:\s|$)/i.test(cachedDraft) ? '' : cachedDraft);
      }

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
        setSessionCitations(treeRes.citations ?? []);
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

        if (
          !inspectorClosedByUserRef.current.has(sessionId) &&
          !autoTabInitializedRef.current.has(sessionId)
        ) {
          if (artRes.length > 0) {
            autoTabInitializedRef.current.add(sessionId);
            onAutoOpenInspectorRef.current('canvas');
          } else if (nextCheckpoints.length > 0) {
            autoTabInitializedRef.current.add(sessionId);
            onAutoOpenInspectorRef.current('diff');
          } else if (planRes.length > 0) {
            autoTabInitializedRef.current.add(sessionId);
            onAutoOpenInspectorRef.current('plan');
          }
        }
        void refreshGitDiff(sessionId);
        void refreshDocuments();
      } catch (err) {
        if (!(err instanceof ApiAuthError)) {
          callbacksRef.current.onSetError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [refreshGitDiff, refreshDocuments],
  );

  // Mount WebSocket + initial cache + bootstrap sync
  useEffect(() => {
    const token = getAuthToken();
    let disposed = false;
    const ws = new OmniWsClient();
    wsRef.current = ws;

    const unsubState = ws.onStateChange((st) => {
      setWsState(st);
      if (st === 'auth_error') {
        callbacksRef.current.onRequireAuth();
      }
    });

    const unsubEvents = ws.onEvent((event: StreamEvent) => {
      callbacksRef.current.onTaskEvent(event);
      const sid = event.sessionId;
      const payload = event.payload ?? {};

      if (event.type === 'theme.omarchy_updated') {
        const pal = (payload.palette ?? payload) as OmarchyPalette;
        if (pal?.tokens) callbacksRef.current.onSetOmarchyPalette(pal);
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
          callbacksRef.current.onSetApprovals((prev) => [apr, ...prev.filter((x) => x.id !== apr.id)]);
          callbacksRef.current.onSetSessions((prev) =>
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
          callbacksRef.current.onSetApprovals((prev) => prev.map((x) => (x.id === apr.id ? apr : x)));
          // The next request may already be pending. The run or the deciding
          // window will refresh the inbox without racing a second HTTP snapshot.
          callbacksRef.current.onSetSessions((prev) => prev.map((s) => s.id === apr.session_id
            ? { ...s, pending_approvals: Math.max(0, (s.pending_approvals ?? 0) - 1) } : s));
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
          autoTabInitializedRef.current.add(sid);
          onAutoOpenInspectorRef.current('plan');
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
          autoTabInitializedRef.current.add(sid);
          onAutoOpenInspectorRef.current('canvas');
        }
        return;
      }

      if (event.type === 'metrics.tokens') {
        if (payload.budget) {
          callbacksRef.current.onSetBudget(payload.budget as BootstrapPayload['budget']);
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
        callbacksRef.current.onSetSessions((prev) =>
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
          autoTabInitializedRef.current.add(sid);
          onAutoOpenInspectorRef.current('diff');
          setFilesRefreshSignal((n) => n + 1);
          void loadSessionDetails(sid);
        } else if (
          sid === activeSessionRef.current &&
          (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'run_shell')
        ) {
          setFilesRefreshSignal((n) => n + 1);
          void refreshGitDiff(sid);
        }
        return;
      }

      if (event.type === 'live_pilot.updated' || event.type === 'live_pilot.emergency_stopped') {
        window.dispatchEvent(new Event('omni:desktop-changed'));
        return;
      }

      if (event.type === 'document.updated' || event.type === 'citation.created') {
        void refreshDocuments();
        return;
      }

      if (
        event.type === 'grill.updated' ||
        event.type === 'research.updated' ||
        event.type === 'memory.updated' ||
        event.type === 'skill.updated'
      ) {
        void refreshWave3Data();
        return;
      }

      if (
        event.type === 'schedule.updated' ||
        event.type === 'swarm.updated' ||
        event.type === 'browser.updated' ||
        event.type === 'browser.dsl.step' ||
        event.type === 'browser.takeover' ||
        event.type === 'browser.emergency_stopped'
      ) {
        setAutomationRefreshSignal((n) => n + 1);
        void refreshInboxReviews();
        return;
      }

      if (event.type === 'extension.reloaded' || event.type === 'worktree.updated') {
        setAutomationRefreshSignal((n) => n + 1);
        setFilesRefreshSignal((n) => n + 1);
        return;
      }

      if (event.type === 'hook.blocked') {
        const toolName = String(payload.toolName ?? 'tool');
        const reason = String(payload.reason ?? 'Blocked by trigger rule');
        callbacksRef.current.onSetError(`${toolName}: ${reason}`);
        return;
      }

      if (event.type === 'run.finished' || event.type === 'run.error') {
        const status =
          event.type === 'run.error'
            ? 'error'
            : ((payload.status as SessionInboxItem['status']) ?? 'completed');
        if (event.type === 'run.error' && typeof payload.message === 'string') {
          callbacksRef.current.onSetError(payload.message);
        }
        callbacksRef.current.onSetSessions((prev) =>
          prev.map((s) => (s.id === sid ? { ...s, status } : s)),
        );
        setLiveMap((prev) => {
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        if (sid === activeSessionRef.current) {
          void loadSessionDetails(sid);
          void refreshGitDiff(sid);
          setFilesRefreshSignal((n) => n + 1);
        }
        void callbacksRef.current.onRefreshBootstrap();
      }
    });

    if (token && activeSessionRef.current) {
      ws.connect(activeSessionRef.current);
    }

    void (async () => {
      const cached = await getCachedBootstrap();
      if (disposed) return;
      if (cached && !callbacksRef.current.bootstrapReady) {
        callbacksRef.current.onApplyBootstrap(cached);
      }
      if (!token) {
        callbacksRef.current.onRequireAuth();
        return;
      }
      await callbacksRef.current.onRefreshBootstrap();
    })();

    return () => {
      disposed = true;
      unsubState();
      unsubEvents();
      ws.disconnect();
    };
  }, [loadSessionDetails, refreshGitDiff, refreshDocuments, refreshWave3Data, refreshInboxReviews]);

  useEffect(() => {
    setMemoryDisabledForTurn(false);
    if (!activeSessionId) return;
    if (draftSession.current !== activeSessionId) {
      setComposerText('');
      setComposerAttachments([]);
      setNodes([]);
      setActiveLeafId(null);
      setCheckpoints([]);
      setQueuedItems([]);
      setPlans([]);
      setArtifacts([]);
      setActiveArtifactId(null);
      setActiveCitation(null);
      setSessionCitations([]);
      setLatestReview(null);
      setLastRetryPayload(null);
      setGitDiff(null);
    }
    void loadSessionDetails(activeSessionId);
    if (getAuthToken()) {
      wsRef.current?.connect(activeSessionId);
    }
  }, [activeSessionId, loadSessionDetails]);

  useEffect(() => {
    if (!bootstrapReady || !activeSpaceId) return;
    void refreshDocuments(activeSpaceId);
    void refreshWave3Data(activeSessionId, activeSpaceId);
    void refreshInboxReviews(activeSpaceId);
  }, [bootstrapReady, activeSpaceId, activeSessionId, refreshDocuments, refreshWave3Data, refreshInboxReviews]);

  useEffect(() => {
    if (!bootstrapReady || !activeSessionId) return;
    void refreshGitDiff(activeSessionId);
  }, [bootstrapReady, activeSessionId, activeSession?.worktree_path, refreshGitDiff]);

  const handleComposerChange = useCallback(
    (val: string) => {
      draftSession.current = activeSessionId;
      setSkillError('');
      setCommandNotice('');
      setComposerText(val);
      void setCachedDraft(activeSessionId, /^\s*\/btw(?:\s|$)/i.test(val) ? '' : val);
    },
    [activeSessionId],
  );

  const handleForkFromNode = useCallback(
    async (nodeId: string) => {
      if (!activeSessionId) return;
      try {
        await api.forkSession(
          activeSessionId,
          nodeId,
          `branch-${Date.now().toString(36).slice(-4)}`,
        );
        dismissSideQuestion();
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails, onSetError, dismissSideQuestion],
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
      dismissSideQuestion();
      setActiveLeafId(leafId);
      try {
        await api.selectLeaf(activeSessionId, leafId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails, onSetError, dismissSideQuestion],
  );

  const handlePruneNode = useCallback(
    async (nodeId: string) => {
      if (!activeSessionId) return;
      try {
        await api.deleteNode(activeSessionId, nodeId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, loadSessionDetails, onSetError],
  );

  const handleToggleUiMode = useCallback(
    (nextMode: UiMode, setUiModeState: (m: UiMode) => void) => {
      setUiModeState(nextMode);
      if (activeSessionId) {
        void api.updateSession(activeSessionId, { ui_mode: nextMode }).catch(() => {});
      }
    },
    [activeSessionId],
  );

  const handleRevertGitFile = useCallback(
    async (filePath: string) => {
      if (!activeSessionId) return;
      await api.revertSessionGitFile(activeSessionId, filePath);
      await refreshGitDiff(activeSessionId);
      setFilesRefreshSignal((n) => n + 1);
      await loadSessionDetails(activeSessionId);
    },
    [activeSessionId, refreshGitDiff, loadSessionDetails],
  );

  const handleProposePlan = useCallback(
    async (goalText?: string) => {
      const defaultGoal =
        localeRef.current === 'en'
          ? 'Draft an execution plan for this task'
          : '制定当前任务分步执行方案';
      const goal = (goalText ?? composerText).trim() || activeSession?.title || defaultGoal;
      if (!activeSessionId) return;
      if (!goalText && composerText.trim()) {
        setComposerText('');
        void setCachedDraft(activeSessionId, '');
      }
      onSetError(null);
      setPlanningBusy(true);
      try {
        const plan = await api.proposePlan(activeSessionId, {
          goal,
          locale: localeRef.current,
        });
        setPlans((prev) => [...prev, plan]);
        setLastRetryPayload(null);
        inspectorClosedByUserRef.current.delete(activeSessionId);
        onAutoOpenInspectorRef.current('plan');
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        setLastRetryPayload({ kind: 'plan', text: goal });
        onSetError(err instanceof Error ? err.message : String(err));
      } finally {
        setPlanningBusy(false);
      }
    },
    [composerText, activeSession?.title, activeSessionId, loadSessionDetails, onSetError],
  );

  const handleSend = useCallback(
    async (mode: SendMode, explicitText?: string) => {
      const rawContent = (explicitText ?? composerText).trim();
      // Desktop actions must never reach a provider, the budget or a busy session's queue.
      const action = /^\/(settings|model|permissions|effort|desktop|computer|skills|browser|temporary|keybindings)(?:\s+([\s\S]+))?$/i.exec(rawContent);
      if (action) {
        const en = localeRef.current === 'en';
        const command = action[1].toLowerCase();
        const level = action[2]?.trim().toLowerCase();
        if (!level && ['computer', 'browser', 'skills', 'temporary', 'keybindings'].includes(command)) {
          callbacksRef.current.onOpenUtility(command);
        } else if (!level) {
          const tab = command === 'desktop' ? 'desktop' : command === 'permissions' ? 'safety' : command === 'model' ? 'routing'
            : command === 'effort' ? 'conversation' : 'providers';
          callbacksRef.current.onOpenSettings(tab);
        } else if (command !== 'effort') {
          setCommandNotice(en ? 'Use /' + command + ' without arguments.' : '请直接输入 /' + command + '，无需参数。');
          return;
      } else if (isEffort(level)) {
        if (level !== 'default' && !chatEfforts(callbacksRef.current.settings, activeSession?.model_id).includes(level)) {
            setCommandNotice(en ? 'Select a compatible reasoning model first.' : '当前模型不支持此设置，请先选择兼容的推理模型。');
            return;
          }
          if (savingEffort.current) return;
          savingEffort.current = true;
          try {
          const saved = await api.updateSession(activeSessionId, { reasoning_effort: level });
          callbacksRef.current.onSetSessions((prev) => prev.map((s) => s.id === saved.id ? { ...s, reasoning_effort: saved.reasoning_effort } : s));
            if (activeSessionRef.current !== activeSessionId) return;
            const label = { default: '模型默认', none: '关闭推理', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }[level];
            setCommandNotice(en ? 'Reasoning effort for compatible models · ' + level : '兼容模型的推理强度已设为' + label);
          } catch (err) {
            if (activeSessionRef.current === activeSessionId) setCommandNotice(err instanceof Error ? err.message : String(err));
            return;
          } finally {
            savingEffort.current = false;
          }
        } else {
          setCommandNotice(en ? 'Use /effort none, minimal, low, medium, high, xhigh, max or default.' : '可用参数为 /effort none、minimal、low、medium、high、xhigh、max 或 default。');
          return;
        }
        if (!explicitText && latestText.current === composerText) {
          setComposerText('');
          void setCachedDraft(activeSessionId, '');
        }
        return;
      }
      // Route before @file expansion, normal draft handling and the steering queue.
      if (activeSessionId && /^\/btw(?:\s|$)/i.test(rawContent)) {
        if (sideRequest.current) return;
        const question = rawContent.slice(4).trim();
        const en = localeRef.current === 'en';
        if (!question || question.length > 4000) {
          setSideQuestion({ sessionId: activeSessionId, question: '', error: en ? 'Enter a question of 1–4000 characters.' : '请在 /btw 后输入 1–4000 字的问题。' });
          return;
        }
        const controller = new AbortController();
        sideRequest.current = controller;
        const current = { sessionId: activeSessionId, question };
        setSideQuestion(current);
        if (!explicitText) setComposerText('');
        try {
          const result = await api.askSideQuestion(activeSessionId, rawContent, localeRef.current, controller.signal);
          if (controller.signal.aborted || activeSessionRef.current !== activeSessionId) return;
          setSideQuestion({ ...current, answer: result.sideAnswer });
          callbacksRef.current.onSetBudget(result.budget);
        } catch (err) {
          if (!controller.signal.aborted && activeSessionRef.current === activeSessionId) {
            setSideQuestion({ ...current, error: err instanceof Error ? err.message : String(err) });
          }
        } finally {
          if (sideRequest.current === controller) sideRequest.current = null;
        }
        return;
      }
      const isSkill = /^\/skill:/i.test(rawContent);
      if (isSkill && isRunning) {
        setSkillError(localeRef.current === 'en' ? 'Wait for this turn to finish before invoking a skill.' : '请在本轮结束后调用技能，输入已保留。');
        return;
      }
      const outgoingAttachments = !explicitText ? [...composerAttachments] : [];
      if (rawContent && activeSessionId) {
        const mentionMatches = Array.from(rawContent.matchAll(/(?:^|\s)@([a-zA-Z0-9_./-]{2,})/g))
          .map((m) => m[1])
          .filter((p) => p.includes('/') || /\.[a-zA-Z0-9]{1,10}$/.test(p));
        const uniqueMentions = Array.from(new Set(mentionMatches)).slice(0, 4);
        const alreadyAttached = new Set(outgoingAttachments.map((a) => a.name));
        const resolvedAtts = await Promise.all(
          uniqueMentions
            .filter((relPath) => !alreadyAttached.has(relPath))
            .map(async (relPath) => {
              try {
                const fc = await api.readWorkspaceFileContent(activeSessionId, relPath);
                if (!fc.binary && fc.content) {
                  return {
                    name: fc.path,
                    mimeType: 'text/plain',
                    size: fc.size,
                    textContent: fc.content.slice(0, 24_000),
                  };
                }
              } catch {
                // ignore missing or unresolvable @token
              }
              return null;
            }),
        );
        for (const att of resolvedAtts) {
          if (att) outgoingAttachments.push(att);
        }
      }
      const fallbackAttachPrompt =
        localeRef.current === 'en'
          ? 'Please analyze the attached file(s).'
          : '请分析随附的文件与图片内容。';
      const content = rawContent || (outgoingAttachments.length > 0 ? fallbackAttachPrompt : '');
      if (!content || !activeSessionId) return;

      // Keep a skill draft and its attachments until the daemon has checked trust.
      if (!explicitText && !isSkill) {
        setComposerText('');
        void setCachedDraft(activeSessionId, '');
        if (composerAttachments.length > 0) {
          setComposerAttachments([]);
        }
      }
      onSetError(null);
      setLastRetryPayload(null);

      if (content === '/arena') {
        onOpenArena();
        return;
      }
      if (content === '/handoff') {
        onOpenHandoffRef.current();
        return;
      }
      if (content === '/grill-me' || content.startsWith('/grill-me ')) {
        const topic = content.slice('/grill-me'.length).trim() || activeSession?.title || 'Clarify task decisions';
        setWave3Busy(true);
        try {
          await api.startGrill({ sessionId: activeSessionId, topic });
          await refreshWave3Data(activeSessionId, activeSpaceId);
          await loadSessionDetails(activeSessionId);
          inspectorClosedByUserRef.current.delete(activeSessionId);
          onAutoOpenInspectorRef.current('plan');
        } catch (err) {
          onSetError(err instanceof Error ? err.message : String(err));
        } finally {
          setWave3Busy(false);
        }
        return;
      }
      if (content === '/research' || content.startsWith('/research ')) {
        const topic = content.slice('/research'.length).trim() || activeSession?.title || 'Research topic';
        setWave3Busy(true);
        try {
          await api.planResearch({ sessionId: activeSessionId, topic });
          await refreshWave3Data(activeSessionId, activeSpaceId);
          setSourcesSubTab('research');
          inspectorClosedByUserRef.current.delete(activeSessionId);
          onAutoOpenInspectorRef.current('sources');
        } catch (err) {
          onSetError(err instanceof Error ? err.message : String(err));
        } finally {
          setWave3Busy(false);
        }
        return;
      }
      if (content === '/swarm' || content.startsWith('/swarm ')) {
        const goal = content.slice('/swarm'.length).trim() || activeSession?.title || 'Analyze workspace in parallel';
        setWave3Busy(true);
        try {
          await api.startSwarm({
            sessionId: activeSessionId,
            spaceId: activeSpaceId,
            goal,
            maxConcurrency: callbacksRef.current.settings.conversation?.swarmConcurrency,
            maxTurnsPerAgent: callbacksRef.current.settings.conversation?.swarmTurns,
          });
          setAutomationRefreshSignal((n) => n + 1);
          await refreshInboxReviews(activeSpaceId);
          onOpenAutomationTab?.('swarm');
        } catch (err) {
          onSetError(err instanceof Error ? err.message : String(err));
        } finally {
          setWave3Busy(false);
        }
        return;
      }

      try {
        const attachmentIds = outgoingAttachments
          .map((a) => a.documentId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        const lightweightAttachments = outgoingAttachments.filter((a) => !a.documentId);
        const res = await api.sendMessage(activeSessionId, {
          content,
          mode,
          modelOverride: activeSession?.model_id || undefined,
          memoryDisabled: memoryDisabledForTurn,
          locale: localeRef.current,
          attachments: lightweightAttachments.length > 0 ? lightweightAttachments : undefined,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        });
        if (res.command === 'honest' && typeof res.strictHonesty === 'boolean' && activeSessionRef.current === activeSessionId) {
          callbacksRef.current.onSavedHonesty(res.strictHonesty);
        }
        if (res.accepted && !res.command && activeSessionRef.current === activeSessionId) setMemoryDisabledForTurn(false);
        if (isSkill && !explicitText && activeSessionRef.current === activeSessionId && latestText.current === composerText) {
          if (!res.accepted) {
            setSkillError(res.error ?? 'Skill unavailable');
            return;
          }
          setSkillError('');
          setComposerText('');
          void setCachedDraft(activeSessionId, '');
          setComposerAttachments((current) => current.filter((a) => !composerAttachments.includes(a)));
        }
        if (!res.accepted && res.error) {
          setLastRetryPayload({ kind: 'chat', text: content });
          onSetError(res.error);
        }
        if (res.command === 'fork' || res.command === 'clear') {
          dismissSideQuestion();
          await onRefreshBootstrap();
        }
        if (mode === 'normal') {
          await loadSessionDetails(activeSessionId);
        }
      } catch (err) {
        if (isSkill && !explicitText) {
          if (activeSessionRef.current === activeSessionId && latestText.current === composerText) {
            const detail = err instanceof Error ? err.message : String(err);
            setSkillError(localeRef.current === 'en' ? detail : '技能未加载，已保留输入。' + detail);
            void refreshWave3Data(activeSessionId, activeSpaceId);
          }
          return;
        }
        setLastRetryPayload({ kind: 'chat', text: content });
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [
      composerText,
      composerAttachments,
      dismissSideQuestion,
      isRunning,
      activeSessionId,
      activeSpaceId,
      activeSession?.model_id,
      activeSession?.title,
      memoryDisabledForTurn,
      loadSessionDetails,
      refreshWave3Data,
      refreshInboxReviews,
      onRefreshBootstrap,
      onOpenArena,
      onOpenAutomationTab,
      onSetError,
    ],
  );

  const handleRetryLast = useCallback(async () => {
    if (!lastRetryPayload) return;
    if (lastRetryPayload.kind === 'plan') {
      await handleProposePlan(lastRetryPayload.text);
    } else {
      await handleSend('normal', lastRetryPayload.text);
    }
  }, [lastRetryPayload, handleProposePlan, handleSend]);

  const handleStartGrill = useCallback(
    async (topic: string) => {
      if (!activeSessionId) return;
      setWave3Busy(true);
      try {
        await api.startGrill({ sessionId: activeSessionId, topic });
        await refreshWave3Data(activeSessionId, activeSpaceId);
        await loadSessionDetails(activeSessionId);
        inspectorClosedByUserRef.current.delete(activeSessionId);
        onAutoOpenInspectorRef.current('plan');
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      } finally {
        setWave3Busy(false);
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, loadSessionDetails, onSetError],
  );

  const handleAnswerGrill = useCallback(
    async (
      grillId: string,
      answers: Array<{ questionId: string; selectedOptionId?: string; answer?: string; skip?: boolean }>,
    ) => {
      try {
        await api.answerGrill(grillId, answers);
        await refreshWave3Data(activeSessionId, activeSpaceId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, loadSessionDetails, onSetError],
  );

  const handleRejectGrill = useCallback(
    async (grillId: string, reason?: string) => {
      try {
        await api.rejectGrill(grillId, reason);
        await refreshWave3Data(activeSessionId, activeSpaceId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, loadSessionDetails, onSetError],
  );

  const handleCancelGrill = useCallback(
    async (grillId: string) => {
      try {
        await api.cancelGrill(grillId);
        await refreshWave3Data(activeSessionId, activeSpaceId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, loadSessionDetails, onSetError],
  );

  const handlePlanResearch = useCallback(
    async (input: {
      topic: string;
      grillId?: string | null;
      queries?: string[];
      allowedDomains?: string[];
    }) => {
      if (!activeSessionId) return;
      setWave3Busy(true);
      try {
        await api.planResearch({ sessionId: activeSessionId, ...input });
        await refreshWave3Data(activeSessionId, activeSpaceId);
        setSourcesSubTab('research');
        inspectorClosedByUserRef.current.delete(activeSessionId);
        onAutoOpenInspectorRef.current('sources');
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      } finally {
        setWave3Busy(false);
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, onSetError],
  );

  const handleUpdateResearchPlan = useCallback(
    async (
      researchId: string,
      patch: { queries?: string[]; allowedDomains?: string[]; maxRounds?: number; maxPages?: number },
    ) => {
      try {
        await api.updateResearchPlan(researchId, patch);
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, onSetError],
  );

  const handleRunResearch = useCallback(
    async (researchId: string, pauseAfterRound?: number) => {
      setWave3Busy(true);
      try {
        await api.runResearch(researchId, pauseAfterRound ? { pauseAfterRound } : {});
        await refreshWave3Data(activeSessionId, activeSpaceId);
        await refreshDocuments(activeSpaceId);
        await loadSessionDetails(activeSessionId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      } finally {
        setWave3Busy(false);
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, refreshDocuments, loadSessionDetails, onSetError],
  );

  const handlePauseResearch = useCallback(
    async (researchId: string) => {
      try {
        await api.pauseResearch(researchId);
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, onSetError],
  );

  const handleCancelResearch = useCallback(
    async (researchId: string) => {
      try {
        await api.cancelResearch(researchId);
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, activeSpaceId, refreshWave3Data, onSetError],
  );

  const handleExportResearch = useCallback(
    async (researchId: string, filePath: string) => {
      try {
        const res = await api.exportResearch(researchId, { filePath });
        if (!res.ok && res.error) {
          onSetError(res.error);
        }
        await refreshGitDiff(activeSessionId);
        setFilesRefreshSignal((n) => n + 1);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId, refreshGitDiff, onSetError],
  );

  const handleProposeMemory = useCallback(
    async (input: {
      title: string;
      content: string;
      scope?: 'space' | 'branch' | 'worktree';
      branchRef?: string;
      sourceType?: 'manual' | 'research' | 'grill' | 'document' | 'session';
      sourceId?: string;
      sourceCitationId?: string;
    }) => {
      if (!activeSpaceId) return;
      try {
        await api.proposeMemory({
          spaceId: activeSpaceId,
          sessionId: activeSessionId || null,
          ...input,
        });
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleConfirmMemory = useCallback(
    async (memoryId: string) => {
      if (!activeSpaceId) return;
      try {
        await api.confirmMemory(memoryId, activeSpaceId);
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleToggleMemoryStatus = useCallback(
    async (memoryId: string, nextStatus: 'confirmed' | 'disabled') => {
      if (!activeSpaceId) return;
      try {
        await api.updateMemory(memoryId, { spaceId: activeSpaceId, status: nextStatus });
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleForgetMemory = useCallback(
    async (memoryId: string) => {
      if (!activeSpaceId) return;
      try {
        await api.forgetMemory(memoryId, activeSpaceId, true);
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleSearchMemories = useCallback(
    async (query: string) => {
      if (!activeSpaceId) return [];
      const res = await api.searchMemories({
        spaceId: activeSpaceId,
        query,
        disabledForTurn: memoryDisabledForTurn,
      });
      return res.memories ?? [];
    },
    [activeSpaceId, memoryDisabledForTurn],
  );

  const handleTrustSkill = useCallback(
    async (skillKey: string, expectedHash: string) => {
      try {
        await api.trustSkill(skillKey, { spaceId: activeSpaceId, sessionId: activeSessionId, expectedHash });
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleRevokeSkill = useCallback(
    async (skillKey: string) => {
      try {
        await api.revokeSkillTrust(skillKey, { spaceId: activeSpaceId, sessionId: activeSessionId });
        await refreshWave3Data(activeSessionId, activeSpaceId);
      } catch (err) {
        onSetError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpaceId, activeSessionId, refreshWave3Data, onSetError],
  );

  const handleReadSkillBody = useCallback(
    async (skillKey: string) => {
      const res = await api.readSkillBody(skillKey, {
        spaceId: activeSpaceId,
        sessionId: activeSessionId,
      });
      return res.body;
    },
    [activeSpaceId, activeSessionId],
  );

  return {
    wsRef,
    wsState,
    nodes,
    activeLeafId,
    checkpoints,
    plans,
    setPlans,
    artifacts,
    activeArtifactId,
    setActiveArtifactId,
    queuedItems,
    setQueuedItems,
    latestReview,
    setLatestReview,
    reviewing,
    setReviewing,
    gitDiff,
    gitDiffLoading,
    spaceDocuments,
    sessionCitations,
    activeCitation,
    citationLoading,
    grillInterviews,
    researchRuns,
    spaceMemories,
    memoryDisabledForTurn,
    setMemoryDisabledForTurn,
    skillsList,
    skillRejections,
    inboxReviews,
    sourcesSubTab,
    setSourcesSubTab,
    wave3Busy,
    arenaLiveCandidates,
    setArenaLiveCandidates,
    composerText,
    commandNotice,
    skillError,
    sideQuestion: sideQuestion?.sessionId === activeSessionId ? sideQuestion : null,
    dismissSideQuestion,
    composerAttachments,
    setComposerAttachments,
    automationRefreshSignal,
    filesRefreshSignal,
    setFilesRefreshSignal,
    planningBusy,
    lastRetryPayload,
    ancestryChain,
    sessionLive,
    isRunning,
    sessionTokens,
    inspectorClosedByUserRef,
    refreshGitDiff,
    refreshDocuments,
    refreshWave3Data,
    refreshInboxReviews,
    handleAckScheduleExecution,
    handleOpenCitation,
    handleDeleteDocument,
    loadSessionDetails,
    handleComposerChange,
    handleSend,
    handleRetryLast,
    handleForkFromNode,
    handleForkLatest,
    handleSelectLeaf,
    handlePruneNode,
    handleToggleUiMode,
    handleRevertGitFile,
    handleProposePlan,
    handleStartGrill,
    handleAnswerGrill,
    handleRejectGrill,
    handleCancelGrill,
    handlePlanResearch,
    handleUpdateResearchPlan,
    handleRunResearch,
    handlePauseResearch,
    handleCancelResearch,
    handleExportResearch,
    handleProposeMemory,
    handleConfirmMemory,
    handleToggleMemoryStatus,
    handleForgetMemory,
    handleSearchMemories,
    handleTrustSkill,
    handleRevokeSkill,
    handleReadSkillBody,
  };
}
