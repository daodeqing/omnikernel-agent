import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  AppLocale,
  AppSettings,
  ApprovalRecord,
  BootstrapPayload,
  ColdStartBreakdown,
  GeneDefinition,
  OmarchyPalette,
  SessionInboxItem,
  SpaceRecord,
  UiMode,
} from '../../../src/types';
import { api, ApiAuthError } from '../lib/api';
import { setCachedBootstrap } from '../lib/local-cache';
import { applyThemeState } from '../lib/ws-client';

export const DEFAULT_SETTINGS: AppSettings = {
  locale: 'zh-CN',
  themeMode: 'dark',
  uiMode: 'control',
  defaultPermissionMode: 'workspace',
  dailyBudgetUsd: 10,
  piiRedaction: false,
  telemetry: false,
  allowLanRemote: false,
  gateways: [
    {
      id: 'default-8317',
      name: 'Local Gateway',
      baseUrl: 'http://127.0.0.1:8317/v1',
      apiKeys: [],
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
    fastDecision: { gatewayId: 'default-8317', modelId: '' },
  },
};

export const DEFAULT_COLD_START: ColdStartBreakdown = {
  systemPromptTokens: 0,
  coreToolsTokens: 0,
  totalTokens: 0,
  lazyToolsTokens: 0,
  budgetLimit: 1400,
  withinBudget: true,
};

export function useBootstrap(onSetThemeMode?: (mode: AppSettings['themeMode']) => void) {
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [activeSpaceId, setActiveSpaceId] = useState<string>('default-space');
  const [sessions, setSessions] = useState<SessionInboxItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try { return localStorage.getItem('omnikernel.lastChat') || 'default-session'; }
    catch { return 'default-session'; }
  });
  const [genes, setGenes] = useState<GeneDefinition[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [terminalFamily, setTerminalFamily] = useState<BootstrapPayload['terminalFamily']>();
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
  const [approvals, replaceApprovals] = useState<ApprovalRecord[]>([]);
  const snapshotRevision = useRef(0);
  const bootstrapGeneration = useRef(0);
  const setApprovals = useCallback((next: React.SetStateAction<ApprovalRecord[]>) => {
    snapshotRevision.current++;
    replaceApprovals(next);
  }, []);
  const updateSessionChoice = useCallback((change: (prev: SessionInboxItem[]) => SessionInboxItem[]) => {
    // A bootstrap fetched before the PATCH returned can still hold the old model.
    snapshotRevision.current++;
    setSessions(change);
  }, []);
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [bootstrapReady, setBootstrapReady] = useState(false);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const autoDiscoveryRef = useRef(false);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId && !s.archived_at) ?? sessions.find(s => !s.archived_at),
    [sessions, activeSessionId],
  );

  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === (activeSession?.space_id ?? activeSpaceId)) ?? spaces[0],
    [spaces, activeSession, activeSpaceId],
  );

  const availableModels = useMemo(() => {
    const list = [
      ...probedModels,
      ...settings.gateways.filter((g) => g.enabled).flatMap((g) => g.models ?? []),
      ...Object.values(settings.modelRouting).map((r) => r?.modelId),
      activeSession?.model_id,
    ].filter((m): m is string => Boolean(m && m.trim()));
    return Array.from(new Set(list));
  }, [probedModels, settings, activeSession?.model_id]);

  const applyBootstrapData = useCallback(
    (data: BootstrapPayload, authoritative = false) => {
      setSpaces(data.spaces);
      setSessions(data.sessions);
      setGenes(data.genes);
      setSettings(data.settings);
      setTerminalFamily(data.terminalFamily);
      setOmarchyPalette(data.omarchyPalette);
      setBudget(data.budget);
      setColdStart(data.coldStart);
      if (authoritative) replaceApprovals(data.approvals);

      applyThemeState(data.settings.themeMode, data.omarchyPalette);
      onSetThemeMode?.(data.settings.themeMode);

      const discovered = data.settings.gateways.filter((g) => g.enabled).flatMap((g) => g.models ?? []);
      setProbedModels(Array.from(new Set(discovered)));

      setActiveSessionId((prev) => {
        if (prev && data.sessions.some((s) => s.id === prev && !s.archived_at)) return prev;
        return data.sessions.find(s => !s.archived_at)?.id ?? 'default-session';
      });

      setActiveSpaceId((prev) => {
        if (prev && data.spaces.some((s) => s.id === prev)) return prev;
        return data.spaces[0]?.id ?? 'default-space';
      });
    },
    [onSetThemeMode],
  );

  const refreshBootstrap = useCallback(async (): Promise<void> => {
    const generation = ++bootstrapGeneration.current;
    try {
      // A new approval or an acknowledged chat preference can invalidate a snapshot in flight.
      let revision: number;
      let boot: BootstrapPayload;
      do {
        revision = snapshotRevision.current;
        boot = await api.getBootstrap();
        if (generation !== bootstrapGeneration.current) return;
      } while (revision !== snapshotRevision.current);
      applyBootstrapData(boot, true);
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
              await refreshBootstrap();
            }
          } catch {
            // Silent auto-probe failure on clean first launch
          }
        })();
      }
    } catch (err) {
      if (generation !== bootstrapGeneration.current) return;
      if (err instanceof ApiAuthError) {
        setAuthModalOpen(true);
      } else {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
  }, [applyBootstrapData]);

  const handleCreateSession = useCallback(
    async (uiMode: UiMode, locale: AppLocale, onCreated?: (id: string) => void, spaceId?: string) => {
      try {
        const titlePrefix = locale === 'en' ? 'Chat' : '对话';
        const created = await api.createSession({
          spaceId: spaceId ?? activeSpace?.id ?? activeSpaceId,
          title: `${titlePrefix} ${sessions.length + 1}`, autoTitle: true,
          uiMode,
          permissionMode: settings.defaultPermissionMode,
        });
        await refreshBootstrap();
        setActiveSpaceId(created.space_id);
        setActiveSessionId(created.id);
        onCreated?.(created.id);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSpace?.id, activeSpaceId, sessions.length, settings.defaultPermissionMode, refreshBootstrap],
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
        const res = await api.discoverGateways(true);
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

  const persistLocaleSetting = useCallback((nextLocale: AppLocale) => {
    setSettings((prev) => ({ ...prev, locale: nextLocale,
      desktop: prev.desktop ? { ...prev.desktop, followLanguage: false } : undefined }));
    if (typeof window !== 'undefined' && api) {
      void api.saveSettings({ locale: nextLocale, desktop: { followLanguage: false } }).catch(() => {});
    }
  }, []);

  return {
    spaces,
    setSpaces,
    activeSpaceId,
    setActiveSpaceId,
    sessions,
    setSessions,
    updateSessionChoice,
    activeSessionId,
    setActiveSessionId,
    genes,
    setGenes,
    settings,
    setSettings,
    omarchyPalette,
    terminalFamily,
    setOmarchyPalette,
    budget,
    setBudget,
    coldStart,
    setColdStart,
    approvals,
    setApprovals,
    probedModels,
    setProbedModels,
    authModalOpen,
    setAuthModalOpen,
    bootstrapReady,
    onboardingBusy,
    onboardingDismissed,
    setOnboardingDismissed,
    errorBanner,
    setErrorBanner,
    activeSession,
    activeSpace,
    availableModels,
    applyBootstrapData,
    refreshBootstrap,
    handleCreateSession,
    handleRenameSession,
    handleDeleteSession,
    handleDeleteSpace,
    handleDiscoverGateways,
    handleTogglePlayground,
    persistLocaleSetting,
  };
}
