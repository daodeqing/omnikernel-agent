import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, GitCompare, KeyRound, MessageSquare, X } from 'lucide-react';
import type {
  AppSettings,
  HandoffDraft,
  PermissionMode,
  ReasoningEffort,
  PlanStep,
  UiMode,
} from '../../src/types';
import { api, setAuthToken, type MobilePairingInfo } from './lib/api';
import { legacySendKey, needsModifier, systemLanguage, watchLanguage } from './lib/input-preferences';
import { defaultBindings } from '../../src/desktop-shortcuts';
import { desktopPreferences } from '../../src/desktop-preferences';
import { BroadcastView } from './components/BroadcastView';
import { useDesktopAlerts } from './hooks/useDesktopAlerts';
import { chatOptions, PLAYGROUND_BASE_URL } from '../../src/model-selection';
import { I18nProvider, localizeDefaultName, useI18n } from './lib/i18n';
import { withModeFonts, workspaceStyles } from './lib/desktop-theme';
import { containsCredential } from './lib/credential-guard';
import { applyThemeState } from './lib/ws-client';
import { useProjectNavigation } from './hooks/useProjectNavigation';
import { requestedTier } from '../../src/inference-speed';
import { chatEfforts, defaultConversation, effortLevels, supportsPersistent } from '../../src/conversation-preferences';
import { useBootstrap } from './hooks/useBootstrap';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useSessionStream, type InspectorTab } from './hooks/useSessionStream';
import { AutomationDrawer, type AutoTab } from './components/AutomationDrawer';
import { ApprovalBanner, type ApprovalBannerProps } from './components/ApprovalBanner';
import { ChatDisplay } from './components/ChatViewport';
import { ChatMessageList } from './components/ChatMessageList';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { DualComposer } from './components/DualComposer';
import { ConversationSearch, SearchButton } from './components/ConversationSearch';
import { EcosystemPanel } from './components/EcosystemPanel';
import type { SettingsTab } from './components/GatewaySettings';
import { GeneMatrixDrawer } from './components/GeneMatrixDrawer';
import { HandoffModal } from './components/HandoffModal';
import { InboxTreeSidebar } from './components/InboxTreeSidebar';
import { InspectorPane } from './components/InspectorPane';
import { MobileCompanion } from './components/MobileCompanion';
import { MobileQrModal } from './components/MobileQrModal';
import { SplitArenaView } from './components/SplitArenaView';
import { TopBar } from './components/TopBar';
import { TemporaryChat } from './components/TemporaryChat';
import { WindowAccessNotice } from './components/WindowAccessNotice';
import { VisualCanvasView } from './components/VisualCanvasView';

const GatewaySettings = React.lazy(() => import('./components/GatewaySettings').then(m => ({default:m.GatewaySettings})));

function AppInner({ boot }: { boot: ReturnType<typeof useBootstrap> }) {
  const { locale, t } = useI18n();

  const isMobileRoute = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname.startsWith('/mobile') || params.get('view') === 'mobile';
  }, []);

  const [systemLight, setSystemLight] = useState(() => window.matchMedia('(prefers-color-scheme: light)').matches);
  const { themeMode } = boot.settings;
  const desktop = useMemo(() => {
    const prefs = desktopPreferences(boot.settings.desktop);
    return themeMode === 'omarchy' ? prefs
      : withModeFonts(prefs, themeMode === 'dark' || (themeMode === 'system' && !systemLight));
  }, [boot.settings.desktop, themeMode, systemLight]);
  // Never reveal a protected window because another window changed a setting.
  const [shield, setShield] = useState(false);
  const presenting = !isMobileRoute && (shield || desktop.broadcast);
  useEffect(() => { if (boot.bootstrapReady && desktop.broadcast) setShield(true); }, [desktop.broadcast, boot.bootstrapReady]);
  const alerts = useDesktopAlerts(desktop, locale, isMobileRoute || presenting || !boot.bootstrapReady);
  const [uiMode, setUiMode] = useState<UiMode>('control');
  const [rightTab, setRightTab] = useState<InspectorTab>('files');
  const [rightInspectorOpen, setRightInspectorOpen] = useState(false);
  const [arenaOpen, setArenaOpen] = useState(false);
  const [genesOpen, setGenesOpen] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationInitialTab, setAutomationInitialTab] = useState<AutoTab>('worktrees');
  const [browserOpenSignal, setBrowserOpenSignal] = useState(0);
  const bindings = desktop.shortcuts ?? defaultBindings;
  useEffect(() => {
    if (!boot.bootstrapReady || boot.settings.themeMode !== 'system') return;
    const system = window.matchMedia('(prefers-color-scheme: light)');
    const update = () => {
      setSystemLight(system.matches);
      applyThemeState('system');
    };
    update();
    system.addEventListener('change', update);
    return () => system.removeEventListener('change', update);
  }, [boot.settings.themeMode, boot.bootstrapReady]);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => { if (presenting) setTemporary(false); }, [presenting]);
  const [pilotSignal, setPilotSignal] = useState(0);
  const openComputer = useCallback(() => { setPilotSignal(n => n + 1); setEcosystemOpen(true); }, []);
  const [ecosystemOpen, setEcosystemOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers');
  useEffect(() => { if (!settingsOpen) setSettingsTab('providers'); }, [settingsOpen]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffDraft, setHandoffDraft] = useState<HandoffDraft | null>(null);
  const [mobileQrOpen, setMobileQrOpen] = useState(false);
  const [mobileQrLoading, setMobileQrLoading] = useState(false);
  const [mobilePairing, setMobilePairing] = useState<MobilePairingInfo | null>(null);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  // Keep the same inspector (including edited forms and browser state) when
  // the window crosses the split-tiling breakpoint.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const width = React.useSyncExternalStore(observeWorkspace, workspaceBreakpoint);
  const narrow = width < 960;
  const docked = width >= 1440 || (width >= 1120 && !rightInspectorOpen);
  const showDrawer = !docked && leftDrawerOpen;
  const rightDrawerOpen = narrow && rightInspectorOpen && uiMode === 'control';

  useEffect(() => { if (docked) setLeftDrawerOpen(false); }, [docked]);
  const toggleLeft = useCallback(() => {
    if (uiMode === 'visual') setVisualRailOpen(v => !v);
    else if (docked) setSidebarCollapsed(v => !v);
    else {
      if (narrow) setRightInspectorOpen(false);
      setLeftDrawerOpen(v => !v);
    }
  }, [uiMode, narrow, docked]);
  const [visualRailOpen, setVisualRailOpen] = useState(true);
  const [tokenInput, setTokenInput] = useState('');
  const [strictHonesty, setStrictHonesty] = useState(false);
  const [legacyKey] = useState(legacySendKey);
  const sendKey = desktop.sendKey ?? legacyKey;
  const [findSignal, setFindSignal] = useState(0);
  const openFind = useCallback(() => {
    setArenaOpen(false);
    if (uiMode === 'visual') setVisualRailOpen(true);
    setFindSignal((previous) => previous + 1);
  }, [uiMode]);
  const closeFind = useCallback(() => {
    setFindSignal(0);
    document.querySelector<HTMLTextAreaElement>('[data-testid="message-composer"]')?.focus({ preventScroll: true });
  }, []);
  const find = { focusSignal: findSignal, onOpen: openFind, onClose: closeFind };
  useEffect(() => { setFindSignal(0); }, [boot.activeSessionId, uiMode]);


  const handleOpenAutomationTab = useCallback((tab: AutoTab) => {
    setAutomationInitialTab(tab);
    setAutomationOpen(true);
  }, []);

  const handleAutoOpenInspector = useCallback((tab?: InspectorTab) => {
    if (tab) setRightTab(tab);
    setLeftDrawerOpen(false);
    setRightInspectorOpen(true);
  }, []);

  const sessionApprovals = useMemo(
    () => boot.approvals.filter((a) => a.session_id === boot.activeSessionId),
    [boot.approvals, boot.activeSessionId],
  );

  const pendingRetryId = sessionApprovals.find((a) => a.status === 'pending' && a.action === 'repeat_tool')?.id;

  const stream = useSessionStream({
    pendingRetryId,
    onTaskEvent: alerts.eventReceived,
    activeSessionId: boot.activeSessionId,
    activeSession: boot.activeSession,
    activeSpaceId: boot.activeSpace?.id ?? boot.activeSpaceId,
    bootstrapReady: boot.bootstrapReady,
    locale,
    settings: boot.settings,
    onSetSessions: boot.setSessions,
    onSetApprovals: boot.setApprovals,
    onSetBudget: boot.setBudget,
    onSetOmarchyPalette: boot.setOmarchyPalette,
    onSetError: boot.setErrorBanner,
    onRequireAuth: () => boot.setAuthModalOpen(true),
    onApplyBootstrap: boot.applyBootstrapData,
    onRefreshBootstrap: boot.refreshBootstrap,
    onAutoOpenInspector: handleAutoOpenInspector,
    onOpenUtility: openUtility,
    onOpenSettings: (tab) => { setSettingsTab(tab); setSettingsOpen(true); },
    onSavedSettings: boot.setSettings,
    onSavedHonesty: setStrictHonesty,
    onOpenArena: () => setArenaOpen(true),
    onOpenHandoff: () => void handleOpenHandoff(),
    onOpenAutomationTab: handleOpenAutomationTab,
  });

  useEffect(() => {
    if (!boot.bootstrapReady || !boot.activeSessionId) {
      setStrictHonesty(false);
      return;
    }
    let cancelled = false;
    void api
      .getSessionHonest(boot.activeSessionId)
      .then((res) => {
        if (!cancelled) setStrictHonesty(Boolean(res.strictHonesty));
      })
      .catch(() => {
        if (!cancelled) setStrictHonesty(false);
      });
    return () => {
      cancelled = true;
    };
  }, [boot.bootstrapReady, boot.activeSessionId, stream.ancestryChain.length]);

  const onToggleStrictHonesty = useCallback(async () => {
    if (!boot.activeSessionId) return;
    const next = !strictHonesty;
    setStrictHonesty(next);
    try {
      const res = await api.setSessionHonest(boot.activeSessionId, next);
      setStrictHonesty(Boolean(res.strictHonesty));
    } catch (err) {
      setStrictHonesty(!next);
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, [boot, strictHonesty]);

  useEffect(() => {
    if (pendingRetryId && uiMode === 'visual') setVisualRailOpen(true);
  }, [pendingRetryId, uiMode]);

  const handleDecideApproval: ApprovalBannerProps['onDecide'] = async (id, decision, note) => {
    try {
      const saved = await api.decideApproval(id, decision, note);
      boot.setApprovals((items) => items.map((approval) => approval.id === id ? saved : approval));
    } catch (err) {
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
    }
    await boot.refreshBootstrap();
  };

  const pendingApprovalsTotal = useMemo(
    () => boot.approvals.filter((a) => a.status === 'pending').length,
    [boot.approvals],
  );

  const diffBadgeCount = (stream.gitDiff?.files.length ?? 0) + stream.checkpoints.length;
  const inspectorBadgeCount = stream.artifacts.length + stream.plans.length + diffBadgeCount;
  const turnCount = useMemo(
    () => stream.ancestryChain.filter((m) => m.role === 'user').length,
    [stream.ancestryChain],
  );

  const handleOpenHandoff = useCallback(async () => {
    if (!boot.activeSessionId) return;
    setHandoffOpen(true);
    setHandoffLoading(true);
    try {
      const draft = await api.draftHandoff(boot.activeSessionId, boot.activeSession?.model_id || boot.settings.modelRouting.chat.modelId || undefined);
      setHandoffDraft(draft);
    } catch (err) {
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
      setHandoffOpen(false);
    } finally {
      setHandoffLoading(false);
    }
  }, [boot]);

  const handleOpenMobileQr = useCallback(async () => {
    setMobileQrOpen(true);
    setMobileQrLoading(true);
    try {
      const info = await api.getMobilePairing();
      setMobilePairing(info);
    } catch (err) {
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setMobileQrLoading(false);
    }
  }, [boot]);

  const handleToggleRightInspector = useCallback(() => {
    setLeftDrawerOpen(false);
    setRightInspectorOpen((prev) => {
      const next = !prev;
      if (next) {
        stream.inspectorClosedByUserRef.current.delete(boot.activeSessionId);
      } else {
        stream.inspectorClosedByUserRef.current.add(boot.activeSessionId);
      }
      return next;
    });
  }, [boot.activeSessionId, stream.inspectorClosedByUserRef]);

  const handleCloseDesktopInspector = useCallback(() => {
    stream.inspectorClosedByUserRef.current.add(boot.activeSessionId);
    setRightInspectorOpen(false);
  }, [boot.activeSessionId, stream.inspectorClosedByUserRef]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      boot.setActiveSessionId(sessionId);
      setArenaOpen(false);
      setLeftDrawerOpen(false);
    },
    [boot],
  );

  const handleToggleUiMode = useCallback(
    (nextMode: UiMode) => {
      stream.handleToggleUiMode(nextMode, setUiMode);
    },
    [stream],
  );

  const openSkills = useCallback(() => {
    if (uiMode === 'visual') handleToggleUiMode('control');
    stream.setSourcesSubTab('skills');
    void stream.refreshWave3Data(boot.activeSessionId, boot.activeSpace?.id ?? boot.activeSpaceId);
    handleAutoOpenInspector('sources');
  }, [uiMode, handleToggleUiMode, stream, boot.activeSessionId, boot.activeSpace?.id, boot.activeSpaceId, handleAutoOpenInspector]);

  const navigation = useProjectNavigation(boot, uiMode, locale, desktop, presenting || isMobileRoute,
    handleSelectSession, () => setTemporary(true),
    () => { setSettingsTab('safety'); setSettingsOpen(true); setLeftDrawerOpen(false); },
    () => {
      if (uiMode === 'visual') handleToggleUiMode('control');
      if (narrow) setRightInspectorOpen(false);
      if (docked) setSidebarCollapsed(false);
      else setLeftDrawerOpen(true);
    });
  const { projects } = navigation;
  const openedChat = React.useRef('');
  useEffect(() => {
    if (!boot.bootstrapReady || !boot.activeSession || openedChat.current === boot.activeSession.id) return;
    openedChat.current = boot.activeSession.id;
    if (desktop.fullView && !boot.activeSession.message_count && !narrow && !isMobileRoute && !presenting && uiMode === 'control') {
      handleAutoOpenInspector('files');
    }
  }, [boot.bootstrapReady, boot.activeSession, desktop.fullView, narrow, isMobileRoute, presenting, uiMode, handleAutoOpenInspector]);
  const previousPrompts = useMemo(() => desktop.predictions ? stream.ancestryChain
    .filter(m => m.role === 'user' && m.content.length <= 300 && !containsCredential(m.content) && !m.content.startsWith('/'))
    .map(m => m.content).slice(-25).reverse() : [], [stream.ancestryChain, desktop.predictions]);
  type SaveStatus = 'saving' | 'saved' | 'failed';
  const [choiceSaves, setChoiceSaves] = useState<Record<string, SaveStatus>>({});
  const choiceSave = choiceSaves[boot.activeSessionId];
  const savingChoice = choiceSave === 'saving';
  const context = useMemo(() => desktop.contextMeter ? ({
    used: stream.ancestryChain.reduce((sum, m) => sum + Math.ceil((m.content.length + 12) / 3.5), 0),
    limit: boot.settings.conversation?.compactAtTokens ?? defaultConversation.compactAtTokens,
  }) : undefined, [desktop.contextMeter, stream.ancestryChain, boot.settings.conversation?.compactAtTokens]);

  function openUtility(name: string) {
    switch (name) {
      case 'newChatAlt':
      case 'newChat': projects.newChat(boot.activeSpace?.id ?? boot.activeSpaceId); break;
      case 'newProject': projects.newProject(); break;
      case 'independent': projects.newIndependent(); break;
      case 'searchChats': navigation.search(); break;
      case 'keybindings': setSettingsTab('shortcuts'); setSettingsOpen(true); break;
      case 'temporary': setTemporary(true); break;
      case 'computer': openComputer(); break;
      case 'skills': openSkills(); break;
      case 'hooks': case 'worktrees': case 'extensions': handleOpenAutomationTab(name); break;
      case 'files': case 'terminal': case 'diff': case 'review':
        if (uiMode === 'visual') handleToggleUiMode('control');
        handleAutoOpenInspector(name === 'review' ? 'diff' : name);
        break;
      case 'browser':
        setBrowserOpenSignal(n => n + 1);
        if (uiMode === 'control') handleAutoOpenInspector('canvas');
        break;
    }
  }

  useKeyboardShortcuts({
    disabled: isMobileRoute || presenting || temporary || Boolean(navigation.dialog) || !boot.bootstrapReady,
    bindings,
    onUtility: openUtility,
    uiMode,
    modals: {
      paletteOpen,
      handoffOpen,
      settingsOpen,
      genesOpen,
      automationOpen,
      ecosystemOpen,
      mobileQrOpen,
      leftDrawerOpen,
      rightDrawerOpen,
    },
    onCloseTopModal: () => {
      if (paletteOpen) setPaletteOpen(false);
      else if (handoffOpen) setHandoffOpen(false);
      else if (settingsOpen) setSettingsOpen(false);
      else if (genesOpen) setGenesOpen(false);
      else if (automationOpen) setAutomationOpen(false);
      else if (ecosystemOpen) setEcosystemOpen(false);
      else if (mobileQrOpen) setMobileQrOpen(false);
      else if (leftDrawerOpen) setLeftDrawerOpen(false);
      else if (rightDrawerOpen) handleCloseDesktopInspector();
    },
    onTogglePalette: () => setPaletteOpen((v) => !v),
    onFind: openFind,
    onCloseFind: findSignal ? closeFind : undefined,
    onToggleUiMode: handleToggleUiMode,
    onForkLatest: stream.handleForkLatest,
    onOpenHandoff: () => void handleOpenHandoff(),
    onToggleSettings: () => setSettingsOpen((v) => !v),
    onToggleLeftRailOrDrawer: toggleLeft,
    onCollapseSidebars: () => {
      setLeftDrawerOpen(false);
      if (uiMode === 'visual') setVisualRailOpen(false);
      else {
        setSidebarCollapsed(true);
        if (rightInspectorOpen) handleCloseDesktopInspector();
      }
    },
    onToggleRightInspector: handleToggleRightInspector,
  });

  const handleRightResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const onMove = (ev: PointerEvent) => {
      const nextWidth = Math.min(
        Math.max(300, window.innerWidth - ev.clientX),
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

  const paletteActions: PaletteAction[] = useMemo(() => {
    const base: PaletteAction[] = [
      { id: 'new-project', group: t.palette.groupTasks, label: locale === 'en' ? 'New project' : '新建项目', run: projects.newProject },
      { id: 'independent', group: t.palette.groupTasks, label: locale === 'en' ? 'New standalone chat' : '新建独立聊天', run: projects.newIndependent },
      { id: 'search-chats', group: t.palette.groupView, label: locale === 'en' ? 'Search chats' : '搜索聊天', run: navigation.search },
      {
        id: 'new-session',
        group: t.palette.groupTasks,
        label: t.sidebar.newChat,
        run: () =>
          void boot.handleCreateSession(uiMode, locale, () => {
            setArenaOpen(false);
            setLeftDrawerOpen(false);
          }),
      },
      {
        id: 'find-in-branch',
        group: t.palette.groupView,
        label: locale === 'en' ? 'Find in branch' : '搜索分支',
        keywords: ['Find in this branch', '搜索当前分支'],
        shortcut: 'Ctrl+F',
        run: openFind,
      },
      {
        id: 'toggle-mode',
        group: t.palette.groupMode,
        label: uiMode === 'control' ? t.palette.switchCanvas : t.palette.switchCode,
        shortcut: bindings.mode || undefined,
        run: () => handleToggleUiMode(uiMode === 'control' ? 'visual' : 'control'),
      },
      {
        id: 'toggle-inspector',
        group: t.palette.groupView,
        label: rightInspectorOpen ? t.palette.closeInspector : t.palette.openInspector,
        shortcut: bindings.inspector || undefined,
        run: handleToggleRightInspector,
      },
      {
        id: 'open-sources',
        group: t.palette.groupView,
        label: t.palette.openSources,
        run: () => {
          stream.setSourcesSubTab('citations');
          handleAutoOpenInspector('sources');
        },
      },
      {
        id: 'open-pty-terminal',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Terminal' : '终端',
        keywords: ['PTY', 'Interactive Terminal', '交互式终端'],
        run: () => handleAutoOpenInspector('terminal'),
      },
      {
        id: 'open-grill-interview',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Decision Interview' : '决策访谈',
        keywords: ['grill', '/grill-me', '发起决策访谈'],
        run: () => {
          void stream.refreshWave3Data(boot.activeSessionId, boot.activeSpace?.id ?? boot.activeSpaceId);
          handleAutoOpenInspector('plan');
        },
      },
      {
        id: 'open-research-panel',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Research' : '来源研究',
        keywords: ['research', '/research', 'Cited Research', '受控有来源研究'],
        run: () => {
          stream.setSourcesSubTab('research');
          void stream.refreshWave3Data(boot.activeSessionId, boot.activeSpace?.id ?? boot.activeSpaceId);
          handleAutoOpenInspector('sources');
        },
      },
      {
        id: 'open-memories-panel',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Memory' : '管理记忆',
        run: () => {
          stream.setSourcesSubTab('memories');
          void stream.refreshWave3Data(boot.activeSessionId, boot.activeSpace?.id ?? boot.activeSpaceId);
          handleAutoOpenInspector('sources');
        },
      },
      {
        id: 'open-skills-panel',
        shortcut: bindings.skills || undefined,
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Skills' : '技能',
        keywords: ['SKILL.md', '技能'],
        run: openSkills,
      },
      {
        id: 'open-schedules',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Schedules' : '定时调度',
        keywords: ['Local Task Scheduler', 'Schedules', '本地计划调度'],
        run: () => handleOpenAutomationTab('schedules'),
      },
      {
        id: 'open-swarm',
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Parallel Swarm' : '并行协作',
        keywords: ['swarm', '/swarm', 'Read-Only Parallel Swarm', '只读并行协作'],
        run: () => handleOpenAutomationTab('swarm'),
      },
      {
        id: 'new-temporary-chat',
        shortcut: bindings.temporary || undefined,
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Temporary chat' : '临时聊天',
        keywords: ['no local history', '不保存正文'],
        run: () => setTemporary(true),
      },
      {
        id: 'open-computer',
        shortcut: bindings.computer || undefined,
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Window control' : '窗口控制',
        keywords: ['Computer control', '电脑控制', '选择窗口'],
        run: openComputer,
      },
      {
        id: 'open-controlled-browser',
        shortcut: bindings.browser || undefined,
        group: t.palette.groupTools,
        label: locale === 'en' ? 'Isolated browser' : '隔离浏览器',
        keywords: ['隔离受控浏览器', 'browser'],
        run: () => {
          setBrowserOpenSignal((n) => n + 1);
          if (uiMode === 'control') {
            handleAutoOpenInspector('canvas');
          }
        },
      },
      {
        id: 'fork-latest',
        group: t.palette.groupBranch,
        label: t.palette.forkCurrent,
        shortcut: bindings.fork || undefined,
        run: stream.handleForkLatest,
      },
      {
        id: 'open-handoff',
        group: t.palette.groupBranch,
        label: t.palette.openHandoff,
        shortcut: bindings.handoff || undefined,
        run: () => void handleOpenHandoff(),
      },
      {
        id: 'toggle-arena',
        group: t.palette.groupTools,
        label: arenaOpen ? t.palette.closeArena : t.palette.openArena,
        run: () => setArenaOpen((v) => !v),
      },
      {
        id: 'open-genes',
        group: t.palette.groupTools,
        label: t.palette.openCapabilities,
        run: () => setGenesOpen(true),
      },
      {
        id: 'open-automation',
        group: t.palette.groupTools,
        label: t.palette.openAutomation,
        run: () => setAutomationOpen(true),
      },
      {
        id: 'open-ecosystem',
        group: t.palette.groupTools,
        label: t.palette.openIntegrations,
        run: () => setEcosystemOpen(true),
      },
      {
        id: 'desktop-settings',
        group: t.palette.groupView,
        label: locale === 'en' ? 'Appearance' : '外观',
        keywords: ['Theme', 'streamer', 'notifications', '主题', '主播模式', '通知'],
        run: () => { setSettingsTab('desktop'); setSettingsOpen(true); },
      },
      {
        id: 'shortcut-settings',
        group: t.palette.groupView,
        label: locale === 'en' ? 'Keyboard shortcuts' : '快捷键',
        run: () => { setSettingsTab('shortcuts'); setSettingsOpen(true); },
      },
      {
        id: 'open-settings',
        group: t.palette.groupTools,
        label: t.palette.openSettings,
        shortcut: bindings.settings || undefined,
        run: () => setSettingsOpen(true),
      },
      {
        id: 'open-qr',
        group: t.palette.groupTools,
        label: t.palette.openMobileQr,
        run: () => void handleOpenMobileQr(),
      },
    ];

    for (const s of boot.sessions) {
      if (s.archived_at) continue;
      const activeHint =
        s.status === 'running'
          ? t.sidebar.statusRunning
          : s.status === 'awaiting_approval'
            ? t.sidebar.statusApproval
            : s.status === 'error'
              ? t.sidebar.statusError
              : undefined;
      base.push({
        id: `session-${s.id}`,
        group: t.palette.groupSessions,
        label: localizeDefaultName(s.title, locale),
        hint: activeHint,
        run: () => handleSelectSession(s.id),
      });
    }
    return base;
  }, [
    t,
    locale,
    boot,
    openFind,
    openSkills,
    openComputer,
    bindings,
    uiMode,
    rightInspectorOpen,
    arenaOpen,
    handleToggleUiMode,
    handleToggleRightInspector,
    handleAutoOpenInspector,
    handleOpenAutomationTab,
    stream,
    handleOpenHandoff,
    handleOpenMobileQr,
    handleSelectSession,
  ]);

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setAuthToken(tokenInput.trim());
    setTokenInput('');
    await boot.refreshBootstrap();
    stream.wsRef.current?.connect(boot.activeSessionId);
  };

  const renderAuthModal = () =>
    boot.authModalOpen && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[color-mix(in_srgb,var(--bg-canvas)_80%,transparent)] backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-label={t.auth.title}
      >
        <form
          onSubmit={handleTokenSubmit}
          className="w-full max-w-md p-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] space-y-3.5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.5} />
            <span>{t.auth.title}</span>
          </div>
          <p className="text-xs text-[var(--fg-muted)] leading-relaxed">{t.auth.desc}</p>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder={t.auth.placeholder}
            className="w-full px-3 py-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono focus:outline-none focus:border-[var(--accent)]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              className="px-4 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer"
            >
              {t.auth.submitBtn}
            </button>
          </div>
        </form>
      </div>
    );

  const saveSessionChoice = async (patch: { permission_mode?: PermissionMode; model_id?: string | null; reasoning_effort?: ReasoningEffort | null }) => {
    const id = boot.activeSessionId;
    if (!id || savingChoice) return;
    const mark = (status: SaveStatus) => setChoiceSaves(prev => ({ ...prev, [id]: status }));
    mark('saving');
    try {
      const saved = await api.updateSession(id, patch);
      boot.updateSessionChoice((prev) => prev.map((s) => s.id === id ? {
        ...s, reasoning_effort: saved.reasoning_effort, ...(patch.permission_mode !== undefined ? { permission_mode: saved.permission_mode } : {}),
        ...(patch.model_id !== undefined ? { model_id: saved.model_id } : {}),
      } : s));
      mark('saved');
    } catch (err) {
      mark('failed');
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };
  const onChangePermission = (mode: PermissionMode) => saveSessionChoice({ permission_mode: mode });
  const onChangeModel = (id: string) => saveSessionChoice({ model_id: id || null });

  const chosenModel = boot.activeSession?.model_id || boot.settings.modelRouting.chat.modelId;
  const forced = boot.settings.gateways.find(g => chosenModel.startsWith(g.id + '/'));
  const chosenProvider = forced || boot.settings.gateways.find(g => g.id === boot.settings.modelRouting.chat.gatewayId);
  const composerPreferences = {
    bindings, previousPrompts, spellcheck: desktop.spellcheck,
    smartPunctuation: desktop.smartPunctuation,
    reasoning: {
      busy: savingChoice, context,
      confirmed: choiceSave === 'saved',
      persistent: !!boot.settings.conversation?.persistent && !presenting && !stream.memoryDisabledForTurn &&
        supportsPersistent(chosenProvider, forced ? chosenModel.slice(forced.id.length + 1) : chosenModel),
      tier: requestedTier(boot.settings.conversation?.speed, chosenProvider, forced ? chosenModel.slice(forced.id.length + 1) : chosenModel),
      levels: chatEfforts(boot.settings, boot.activeSession?.model_id), shown: desktop.reasoningLevels ?? effortLevels,
      override: boot.activeSession?.reasoning_effort, fallback: boot.settings.conversation?.reasoningEffort ?? 'default' as const,
      onChange: (value: ReasoningEffort | null) => void saveSessionChoice({ reasoning_effort: value }),
      onSettings: () => { setSettingsTab('providers'); setSettingsOpen(true); },
    },
    defaultModelId: boot.settings.modelRouting.chat.modelId,
    commandNotice: stream.commandNotice,
    voiceInputEnabled: Boolean(boot.genes.find((g) => g.id === 'voice_input')?.enabled),
    waitingForRetry: Boolean(pendingRetryId),
    modifiedEnter: needsModifier(sendKey, stream.composerText),
    busySendMode: boot.settings.conversation?.busySendMode,
    sideQuestionContext: boot.settings.conversation?.sideQuestionContext,
    blockKeyPaste: desktop.blockKeyPaste,
    mustQueue: stream.memoryDisabledForTurn || stream.composerAttachments.length > 0,
    skillsEnabled: Boolean(boot.genes.find((g) => g.id === 'skills_registry')?.enabled),
    skills: stream.skillsList,
    skillError: stream.skillError,
    openSkills,
    sideQuestion: stream.sideQuestion,
    dismissSideQuestion: stream.dismissSideQuestion,
  };

  if (isMobileRoute) {
    return (
      <>
        <MobileCompanion
          wsState={stream.wsState}
          sessions={boot.sessions}
          activeSessionId={boot.activeSessionId}
          onSelectSession={handleSelectSession}
          approvals={boot.approvals}
          onDecideApproval={handleDecideApproval}
          messages={stream.ancestryChain}
          streamingText={stream.sessionLive.text}
          isRunning={stream.isRunning}
          activeModelId={boot.activeSession?.model_id || boot.settings.modelRouting.chat?.modelId || ''}
          todaySpendUsd={boot.budget.todaySpendUsd}
          onSendMessage={async (text) => {
            await stream.handleSend(stream.isRunning ? 'inject' : 'normal', text);
          }}
          onAbortRun={async () => {
            await api.abortRun(boot.activeSessionId);
          }}
          artifacts={stream.artifacts}
          activeArtifactId={stream.activeArtifactId}
          onSelectArtifact={stream.setActiveArtifactId}
          onCaptureSnapshot={async (artifactId) => {
            await api.captureArtifactSnapshot(artifactId);
            await stream.loadSessionDetails(boot.activeSessionId);
          }}
        />
        {renderAuthModal()}
      </>
    );
  }

  // IndexedDB can be older than the saved desktop privacy preference. Do not
  // paint history, titles or other cached content until the daemon responds.
  if (!boot.bootstrapReady) {
    return <div className="h-dvh grid place-items-center bg-[var(--bg-canvas)] text-[var(--fg-muted)]">
      {renderAuthModal()}
      {boot.errorBanner && !boot.authModalOpen
        ? <button type="button" onClick={() => void boot.refreshBootstrap()} className="text-sm cursor-pointer">{t.common.retry}</button>
        : <span className="text-sm">OmniKernel</span>}
    </div>;
  }
  if (presenting) {
    return <>
      <BroadcastView key={boot.activeSessionId} sessionId={boot.activeSessionId} model={boot.activeSession?.model_id ?? undefined}
        messages={stream.ancestryChain} running={stream.isRunning}
        approval={sessionApprovals.some(a => a.status === 'pending')}
        failure={boot.activeSession?.status === 'error'} fontSize={desktop.chatFontSize} sendKey={sendKey}
        onRefresh={boot.refreshBootstrap} onExit={async () => {
          const merged = await api.saveSettings({ desktop: { broadcast: false } });
          if (merged.desktop?.broadcast !== false) throw new Error();
          boot.setSettings(merged);
          setShield(false);
          setSettingsOpen(false);
          setPaletteOpen(false);
          await boot.refreshBootstrap();
        }} />
      {renderAuthModal()}
    </>;
  }

  const realGateways = boot.settings.gateways.filter(
    (g) => g.enabled && g.baseUrl !== PLAYGROUND_BASE_URL,
  );
  const chatRoute = boot.settings.modelRouting.chat;
  const composerModels = chatOptions(boot.settings.gateways, chatRoute);
  const activeModelId = boot.activeSession?.model_id || chatRoute.modelId || '';
  const prefix = activeModelId.includes('/') ? activeModelId.split('/')[0] : '';
  const selectedId = boot.settings.gateways.some((g) => g.id === prefix) ? prefix : chatRoute.gatewayId;
  const selectedGateway = selectedId
    ? realGateways.find((g) => g.id === selectedId)
    : realGateways.find((g) => g.models?.includes(activeModelId)) ?? realGateways[0];
  const hasRealModel = Boolean(selectedGateway && activeModelId && !activeModelId.startsWith('omnikernel-playground'));
  const gatewayLabel = (() => {
    const first = selectedGateway;
    if (!first) return '';
    try {
      const u = new URL(first.baseUrl);
      return u.host;
    } catch {
      return first.name;
    }
  })();

  const handlePlanStepStatus = async (
    planId: string,
    stepId: string,
    status: NonNullable<PlanStep['status']>,
  ) => {
    const updated = await api.updatePlanStepStatus(boot.activeSessionId, {
      planId,
      stepId,
      status,
    });
    stream.setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handlePlanAnnotate = async (planId: string, stepId: string, note: string) => {
    const updated = await api.annotatePlanStep(boot.activeSessionId, {
      planId,
      stepId,
      note,
    });
    stream.setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handlePlanApprove = async (planId: string, mode: 'execute' | 'revise') => {
    const updated = await api.approvePlan(boot.activeSessionId, { planId, mode });
    stream.setPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (mode === 'execute') {
      const msg =
        locale === 'en'
          ? `Execute the approved plan "${updated.title}" following all annotations.`
          : `请按已批准方案 "${updated.title}" 开始执行（严格遵循全部批注要求）。`;
      await stream.handleSend('normal', msg);
    }
  };

  const handleFixSandboxError = async (summaryPrompt: string) => {
    await stream.handleSend(stream.isRunning ? 'inject' : 'normal', summaryPrompt);
  };

  const handleUnbindWorktree = async () => {
    if (!boot.activeSessionId) return;
    await api.bindSessionWorktree(boot.activeSessionId, { unbind: true });
    await boot.refreshBootstrap();
    await stream.refreshGitDiff(boot.activeSessionId);
    stream.setFilesRefreshSignal((n) => n + 1);
  };

  const handleCiteFile = (filePath: string) => {
    const citation = `@${filePath} `;
    const cur = stream.composerText;
    const next = cur ? (cur.endsWith(' ') || cur.endsWith('\n') ? `${cur}${citation}` : `${cur} ${citation}`) : citation;
    stream.handleComposerChange(next);
  };

  const fullWorkspacePath = boot.activeSession?.worktree_path || boot.activeSpace?.workspace_path || '';
  const workspaceBasename = !boot.activeSession?.worktree_path && boot.activeSpace &&
    fullWorkspacePath.endsWith(boot.activeSpace.id) ? boot.activeSpace.name :
    fullWorkspacePath
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .split('/')
      .filter(Boolean)
      .pop() || '';

  const activePermissionMode =
    boot.activeSession?.permission_mode ?? boot.settings.defaultPermissionMode;



  const onTogglePii = async () => {
    try {
      boot.setSettings(await api.saveSettings({ piiRedaction: !boot.settings.piiRedaction }));
      await boot.refreshBootstrap();
    } catch (err) {
      boot.setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const inspectorSharedProps = {
    activeSessionId: boot.activeSessionId,
    activeSpaceId: boot.activeSpace?.id ?? boot.activeSpaceId,
    activeSession: boot.activeSession,
    rightTab,
    onSelectTab: setRightTab,
    artifacts: stream.artifacts,
    activeArtifactId: stream.activeArtifactId,
    onSelectArtifact: stream.setActiveArtifactId,
    onCaptureSnapshot: async (artifactId: string) => {
      await api.captureArtifactSnapshot(artifactId);
      await stream.loadSessionDetails(boot.activeSessionId);
    },
    onQuickCreatePreview: () =>
      void stream.handleSend(
        'normal',
        locale === 'en'
          ? 'Create an interactive web demo preview in canvas.'
          : '请创建一个可以交互体验的网页预览画布作品。',
      ),
    onFixSandboxError: handleFixSandboxError,
    browserOpenSignal,
    onWorkspaceEdited: async () => {
      await stream.loadSessionDetails(boot.activeSessionId);
      await stream.refreshGitDiff(boot.activeSessionId);
      stream.setFilesRefreshSignal((n) => n + 1);
    },
    checkpoints: stream.checkpoints,
    latestReview: stream.latestReview,
    reviewing: stream.reviewing,
    gitDiff: stream.gitDiff,
    gitDiffLoading: stream.gitDiffLoading,
    onRefreshGitDiff: () => stream.refreshGitDiff(boot.activeSessionId),
    onRevertGitFile: stream.handleRevertGitFile,
    onRunReview: async () => {
      stream.setReviewing(true);
      try {
        const res = await api.runCrossReview(boot.activeSessionId);
        stream.setLatestReview(res);
      } catch (err) {
        boot.setErrorBanner(err instanceof Error ? err.message : String(err));
      } finally {
        stream.setReviewing(false);
      }
    },
    onUndoCheckpoint: async (cpId: string) => {
      await api.undoCheckpoint(cpId);
      await stream.loadSessionDetails(boot.activeSessionId);
      await stream.refreshGitDiff(boot.activeSessionId);
    },
    onSend: stream.handleSend,
    plans: stream.plans,
    planningBusy: stream.planningBusy,
    onProposePlan: stream.handleProposePlan,
    onAnnotatePlanStep: handlePlanAnnotate,
    onTogglePlanStepStatus: handlePlanStepStatus,
    onApprovePlan: handlePlanApprove,
    onUnbindWorktree: handleUnbindWorktree,
    onCiteFile: handleCiteFile,
    filesRefreshSignal: stream.filesRefreshSignal,
    spaceDocuments: stream.spaceDocuments,
    activeCitation: stream.activeCitation,
    citationLoading: stream.citationLoading,
    onDeleteDocument: stream.handleDeleteDocument,
    onRefreshDocuments: () => stream.refreshDocuments(boot.activeSpace?.id ?? boot.activeSpaceId),
    sourcesSubTab: stream.sourcesSubTab,
    onSelectSourcesSubTab: stream.setSourcesSubTab,
    wave3Busy: stream.wave3Busy,
    grillInterviews: stream.grillInterviews,
    onStartGrill: stream.handleStartGrill,
    onAnswerGrill: stream.handleAnswerGrill,
    onRejectGrill: stream.handleRejectGrill,
    onCancelGrill: stream.handleCancelGrill,
    researchRuns: stream.researchRuns,
    onPlanResearch: stream.handlePlanResearch,
    onUpdateResearchPlan: stream.handleUpdateResearchPlan,
    onRunResearch: stream.handleRunResearch,
    onPauseResearch: stream.handlePauseResearch,
    onCancelResearch: stream.handleCancelResearch,
    onExportResearch: stream.handleExportResearch,
    onOpenCitation: stream.handleOpenCitation,
    spaceMemories: stream.spaceMemories,
    memoryDisabledForTurn: stream.memoryDisabledForTurn,
    onToggleMemoryDisabledForTurn: () => stream.setMemoryDisabledForTurn((v) => !v),
    onRefreshWave3: () =>
      stream.refreshWave3Data(boot.activeSessionId, boot.activeSpace?.id ?? boot.activeSpaceId),
    onProposeMemory: stream.handleProposeMemory,
    onConfirmMemory: stream.handleConfirmMemory,
    onToggleMemoryStatus: stream.handleToggleMemoryStatus,
    onForgetMemory: stream.handleForgetMemory,
    onSearchMemories: stream.handleSearchMemories,
    skillsList: stream.skillsList,
    skillRejections: stream.skillRejections,
    onUseSkill: (key: string) => {
      stream.handleComposerChange('/skill:' + key + ' ' + stream.composerText.replace(/^\s*\/skill:[^\s]*\s*/i, ''));
      if (rightDrawerOpen) handleCloseDesktopInspector();
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="message-composer"]')?.focus());
    },
    onTrustSkill: stream.handleTrustSkill,
    onRevokeSkill: stream.handleRevokeSkill,
    onReadSkillBody: stream.handleReadSkillBody,
  };

  const windowAccess = boot.genes.some(g => g.id === 'live_pilot' && g.enabled) &&
    <WindowAccessNotice sessionId={boot.activeSessionId} open={temporary ? undefined : openComputer} />;

  return (
    <div className="omni-workbench h-dvh w-full max-w-[100vw] flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden"
      data-contrast={!isMobileRoute && desktop.highContrast ? 'more' : undefined}
      data-motion={desktop.motion} data-pointer={desktop.pointerCursor} data-glass={desktop.translucentSidebar}
      data-markers={desktop.diffMarkers} data-palette={boot.settings.themeMode !== 'omarchy'}
      data-adjust-contrast={desktop.contrast !== 45} style={workspaceStyles(desktop)}>
      {temporary ? <TemporaryChat accessNotice={windowAccess} settings={boot.settings} sendKey={sendKey}
        setBudget={boot.setBudget} close={() => setTemporary(false)} /> : windowAccess}
      {alerts.banner}
      <TopBar
        modeShortcut={bindings.mode}
        spaces={boot.spaces}
        activeSpaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
        onSelectSpace={projects.selectProject}
        onCreateSpace={projects.newProject}
        onDeleteSpace={boot.handleDeleteSpace}
        uiMode={uiMode}
        onToggleUiMode={handleToggleUiMode}
        arenaOpen={arenaOpen}
        onToggleArena={() => setArenaOpen((v) => !v)}
        genes={boot.genes}
        onOpenGenes={() => setGenesOpen(true)}
        onOpenAutomation={() => setAutomationOpen(true)}
        onOpenEcosystem={() => setEcosystemOpen(true)}
        onOpenMobileQr={() => void handleOpenMobileQr()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        coldStart={boot.coldStart}
        budget={boot.budget}
        sessionTokens={stream.sessionTokens}
        routing={boot.settings.modelRouting}
        activeModelId={activeModelId}
        hasRealModel={hasRealModel}
        gatewayLabel={gatewayLabel}
        wsState={stream.wsState}
        localPlaygroundEnabled={Boolean(boot.settings.localPlaygroundEnabled)}
        onToggleLeftDrawer={toggleLeft}
        onToggleRightDrawer={handleToggleRightInspector}
        rightInspectorOpen={rightInspectorOpen}
        inspectorBadgeCount={inspectorBadgeCount}
        pendingApprovalsCount={pendingApprovalsTotal}
      />

      <ChatDisplay.Provider value={desktop}>
      {uiMode === 'visual' ? (
        <VisualCanvasView
          sessionId={boot.activeSessionId}
          spaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
          visualRailOpen={visualRailOpen}
          find={find}
          composerPreferences={composerPreferences}
          onCloseRail={() => { setFindSignal(0); setVisualRailOpen(false); }}
          sessionApprovals={sessionApprovals}
          onDecideApproval={handleDecideApproval}
          ancestryChain={stream.ancestryChain}
          sessionLive={stream.sessionLive}
          isRunning={stream.isRunning}
          onSwitchToCode={handleToggleUiMode}
          composerText={stream.composerText}
          onComposerChange={stream.handleComposerChange}
          composerAttachments={stream.composerAttachments}
          onChangeAttachments={stream.setComposerAttachments}
          permissionMode={activePermissionMode}
          onChangePermissionMode={onChangePermission}
          modelId={boot.activeSession?.model_id || ''}
          availableModels={composerModels}
          onChangeModel={onChangeModel}
          piiRedaction={boot.settings.piiRedaction}
          onTogglePii={onTogglePii}
          queuedItems={stream.queuedItems}
          onCancelQueued={async (itemId) => {
            await api.cancelQueued(boot.activeSessionId, itemId);
            stream.setQueuedItems((prev) => prev.filter((q) => q.id !== itemId));
          }}
          onSend={stream.handleSend}
          onAbort={() => api.abortRun(boot.activeSessionId).then(() => undefined)}
          onForkLatest={stream.handleForkLatest}
          onOpenHandoff={() => void handleOpenHandoff()}
          onProposePlan={() => void stream.handleProposePlan()}
          artifacts={stream.artifacts}
          activeArtifactId={stream.activeArtifactId}
          onSelectArtifact={stream.setActiveArtifactId}
          onCaptureSnapshot={async (artifactId) => {
            await api.captureArtifactSnapshot(artifactId);
            await stream.loadSessionDetails(boot.activeSessionId);
          }}
          onQuickCreatePreview={inspectorSharedProps.onQuickCreatePreview}
          onFixSandboxError={handleFixSandboxError}
          browserOpenSignal={browserOpenSignal}
          onWorkspaceEdited={inspectorSharedProps.onWorkspaceEdited}
        />
      ) : (
        <div
          data-dock={docked && !sidebarCollapsed ? 'full' : 'rail'}
          className={`omni-workspace-grid ${
            rightInspectorOpen ? 'omni-workspace-grid--inspector-open' : ''
          } flex-1 min-h-0 overflow-hidden relative`}
        >
          {showDrawer && (
            <div aria-hidden="true" onClick={() => setLeftDrawerOpen(false)}
              className="fixed inset-x-0 top-[var(--topbar-height)] bottom-0 z-30 backdrop-blur-[1px]"
              style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 68%, transparent)' }} />
          )}
          <div className={showDrawer
            ? 'omni-tiling-drawer fixed top-[var(--topbar-height)] bottom-0 left-0 z-40 w-[min(320px,88vw)] bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden'
            : 'omni-mobile-hide omni-tiling-hide h-full min-h-0 overflow-hidden flex flex-col'}>
            {showDrawer && (
              <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between text-xs">
                <span className="font-medium">{t.sidebar.drawerTitle}</span>
                <button
                  type="button"
                  onClick={() => setLeftDrawerOpen(false)}
                  aria-label={t.common.close}
                  className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}
            <div className="flex-1 min-h-0">
              <InboxTreeSidebar projects={projects} newChatShortcut={bindings.newChat || bindings.newChatAlt} compactRail={!showDrawer && (!docked || sidebarCollapsed)}
                  drawerOpen={showDrawer}
                  onExpandRail={toggleLeft}
                activeSpace={boot.activeSpace}
                sessions={boot.sessions}
                activeSessionId={boot.activeSessionId}
                nodes={stream.nodes}
                activeLeafId={stream.activeLeafId}
                inboxReviews={stream.inboxReviews}
                onAckScheduleExecution={stream.handleAckScheduleExecution}
                onOpenScheduleOrSwarm={handleOpenAutomationTab}
                onSelectSession={handleSelectSession}
                onCreateSession={() =>
                  void boot.handleCreateSession(uiMode, locale, () => {
                    setArenaOpen(false);
                    setLeftDrawerOpen(false);
                  })
                }
                onRenameSession={boot.handleRenameSession}
                onDeleteSession={boot.handleDeleteSession}
                onOpenCommandPalette={() => setPaletteOpen(true)}
                onSelectLeaf={stream.handleSelectLeaf}
                onForkFromNode={stream.handleForkFromNode}
                onPruneNode={stream.handlePruneNode}
                onSaveMemoryBank={async (spaceId, md) => {
                  await api.updateSpace(spaceId, { memoryBankMd: md });
                  await boot.refreshBootstrap();
                }}
              />
            </div>
          </div>

          {/* Center Pane */}
          <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--bg-canvas)]">
            {arenaOpen ? (
              <SplitArenaView
                availableModels={boot.availableModels}
                defaultJudgeModelId={boot.settings.modelRouting.judge?.modelId || ''}
                sessionId={boot.activeSessionId}
                liveCandidates={stream.arenaLiveCandidates}
                onRunArena={(req) => {
                  stream.setArenaLiveCandidates({});
                  return api.runArena(req);
                }}
                onAdoptCandidate={async (cand, arenaPrompt) => {
                  const msg =
                    locale === 'en'
                      ? `[Adopted Arena Reply (${cand.modelId})] Question: ${arenaPrompt}\n\nAdopted response:\n${cand.content}\n\nPlease continue from this solution.`
                      : `[采纳对比回复 (${cand.modelId})] 原问题：${arenaPrompt}\n\n采纳内容：\n${cand.content}\n\n请基于以上方案继续推进当前对话。`;
                  await stream.handleSend(stream.isRunning ? 'inject' : 'normal', msg);
                  setArenaOpen(false);
                }}
                onClose={() => setArenaOpen(false)}
              />
            ) : (
              <>
                <div className="chat-titlebar h-10 px-5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3 text-xs shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare
                      className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                      strokeWidth={1.5}
                    />
                    <span className="font-semibold text-[var(--fg-primary)] truncate">
                      {localizeDefaultName(boot.activeSession?.title ?? 'Main Session', locale)}
                    </span>
                    {workspaceBasename && (
                      <span
                        title={fullWorkspacePath}
                        className="text-[11px] omni-mono text-[var(--fg-muted)] hidden min-[760px]:inline truncate"
                      >
                        {workspaceBasename}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-[var(--fg-muted)] tabular-nums shrink-0">
                    <button type="button" className="chat-header-action" data-testid="open-changes"
                    onClick={() => handleAutoOpenInspector('diff')} aria-label={locale === 'en' ? 'Changes' : '变更'}>
                    <GitCompare size={15} /><span className="hidden min-[880px]:inline">{locale === 'en' ? 'Changes' : '变更'}</span>
                  </button>
                  <button type="button" className="chat-header-action" data-testid="open-sources"
                    onClick={() => { stream.setSourcesSubTab('citations'); handleAutoOpenInspector('sources'); }}
                    aria-label={locale === 'en' ? 'Sources' : '来源'}>
                    <BookOpen size={15}/><span className="hidden min-[880px]:inline">{locale === 'en' ? 'Sources' : '来源'}</span>
                  </button>
                  <SearchButton onOpen={openFind} />
                    {turnCount > 0 && <span>{turnCount} {t.chat.turnsUnit}</span>}
                  </div>
                </div>

                {findSignal > 0 && <ConversationSearch {...find} messages={stream.ancestryChain} live={stream.sessionLive.text} />}
                <ChatMessageList
                  ancestryChain={stream.ancestryChain}
                  plans={stream.plans}
                  sessionCitations={stream.sessionCitations}
                  activeSpaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
                  activeSessionId={boot.activeSessionId}
                  sessionLive={desktop.showThinking ? stream.sessionLive : { ...stream.sessionLive, thinking: '' }}
                  isRunning={stream.isRunning}
                  waitingForRetry={Boolean(pendingRetryId)}
                  bootstrapReady={boot.bootstrapReady}
                  availableModels={boot.availableModels}
                  localPlaygroundEnabled={Boolean(boot.settings.localPlaygroundEnabled)}
                  onboardingBusy={boot.onboardingBusy}
                  onboardingDismissed={boot.onboardingDismissed}
                  coldStart={boot.coldStart}
                  errorBanner={boot.errorBanner}
                  hasRetryAction={Boolean(stream.lastRetryPayload)}
                  inspectorShowingPlan={rightInspectorOpen && rightTab === 'plan'}
                  onJumpToInspectorPlan={() => handleAutoOpenInspector('plan')}
                  onOpenCitation={(cid) => void stream.handleOpenCitation(cid)}
                  onDismissError={() => boot.setErrorBanner(null)}
                  onRetryLast={stream.handleRetryLast}
                  onDismissOnboarding={() => boot.setOnboardingDismissed(true)}
                  onDiscoverGateways={() => boot.handleDiscoverGateways(false)}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onTogglePlayground={boot.handleTogglePlayground}
                  onForkFromNode={stream.handleForkFromNode}
                  onAnnotatePlanStep={handlePlanAnnotate}
                  onTogglePlanStepStatus={handlePlanStepStatus}
                  onApprovePlan={handlePlanApprove}
                  onSend={stream.handleSend}
                  onSuggestion={desktop.homeSuggestions && !stream.composerText && !stream.isRunning ? text => {
                    stream.handleComposerChange(text);
                    document.querySelector<HTMLTextAreaElement>('[data-testid=message-composer]')?.focus();
                  } : undefined}
                  searching={findSignal > 0}
                />

                <ApprovalBanner approvals={sessionApprovals} onDecide={handleDecideApproval} />
                <DualComposer
                  {...composerPreferences}
                  sessionId={boot.activeSessionId}
                  spaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
                  value={stream.composerText}
                  onChange={stream.handleComposerChange}
                  attachments={stream.composerAttachments}
                  onChangeAttachments={stream.setComposerAttachments}
                  onDocumentUploaded={() =>
                    void stream.refreshDocuments(boot.activeSpace?.id ?? boot.activeSpaceId)
                  }
                  isRunning={stream.isRunning}
                  permissionMode={activePermissionMode}
                  onChangePermissionMode={onChangePermission}
                  modelId={boot.activeSession?.model_id || ''}
                  availableModels={composerModels}
                  onChangeModel={onChangeModel}
                  piiRedaction={boot.settings.piiRedaction}
                  onTogglePii={onTogglePii}
                  strictHonesty={strictHonesty}
                  onToggleStrictHonesty={() => void onToggleStrictHonesty()}
                  queuedItems={stream.queuedItems}
                  onCancelQueued={async (itemId) => {
                    await api.cancelQueued(boot.activeSessionId, itemId);
                    stream.setQueuedItems((prev) => prev.filter((q) => q.id !== itemId));
                  }}
                  onSend={(mode) => void stream.handleSend(mode)}
                  onAbort={() => void api.abortRun(boot.activeSessionId)}
                  onForkLatest={stream.handleForkLatest}
                  onOpenHandoff={() => void handleOpenHandoff()}
                  onProposePlan={() => void stream.handleProposePlan()}
                />
              </>
            )}
          </main>

          {rightInspectorOpen && (
            <InspectorPane
              variant={narrow ? 'drawer' : 'desktop'}
              {...inspectorSharedProps}
              onClose={handleCloseDesktopInspector}
              onResizeStart={handleRightResizeStart}
            />
          )}

          {rightDrawerOpen && (
            <div
              aria-hidden="true"
              onClick={handleCloseDesktopInspector}
              className="fixed inset-x-0 top-[var(--topbar-height)] bottom-0 z-30 backdrop-blur-[1px] min-[960px]:hidden"
              style={{ backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 68%, transparent)' }}
            />
          )}
        </div>
      )}

      </ChatDisplay.Provider>

      {/* Drawers & Modals */}
      {navigation.dialog}
      <GeneMatrixDrawer
        open={genesOpen}
        genes={boot.genes}
        onToggleGene={async (id, enabled) => {
          const updated = await api.patchGene(id, { enabled });
          boot.setGenes((prev) => prev.map((g) => (g.id === id ? updated : g)));
          const cs = await api.getColdStartMetrics().catch(() => null);
          if (cs) boot.setColdStart(cs);
        }}
        onClose={() => setGenesOpen(false)}
      />

      {settingsOpen && <React.Suspense fallback={
        <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-[var(--bg-canvas)] text-[var(--fg-muted)]">
          {locale === 'en' ? 'Loading…' : '加载中…'}
        </div>
      }><GatewaySettings
        sendKey={sendKey}
        open={settingsOpen}
        initialTab={settingsTab}
        onOpenTool={openUtility}
        localData={{ activeId: boot.activeSessionId, sessions: boot.sessions, space: boot.activeSpace, refresh: boot.refreshBootstrap,
          terminalFamily: boot.terminalFamily, defaultFolder: boot.spaces.find(s => s.id === 'default-space')?.workspace_path ?? undefined }}
        settings={boot.settings}
        genes={boot.genes}
        probedModels={boot.availableModels}
        onToggleGene={async (id, enabled) => {
          const updated = await api.patchGene(id, { enabled });
          boot.setGenes((prev) => prev.map((g) => (g.id === id ? updated : g)));
          const cs = await api.getColdStartMetrics().catch(() => null);
          if (cs) boot.setColdStart(cs);
        }}
        onProbeModels={api.probeGatewayModels}
        onCheckFinished={boot.refreshBootstrap}
        onSaveAll={async ({ gateways, routing, settings: patch }) => {
          const merged = await api.saveSettings({ ...patch, gateways, modelRouting: routing });
          boot.setSettings(merged);
          applyThemeState(merged.themeMode, boot.omarchyPalette);
          stream.wsRef.current?.setThemeMode(merged.themeMode);
          await boot.refreshBootstrap();
        }}
        onDiscoverGateways={async () => {
          const result = await api.discoverGateways(true);
          await boot.refreshBootstrap();
          return result;
        }}
        onTogglePlayground={async (enabled) => {
          await api.togglePlayground(enabled);
          await boot.refreshBootstrap();
        }}
        onClose={() => setSettingsOpen(false)}
      /></React.Suspense>}

      <HandoffModal
        open={handoffOpen}
        draft={handoffDraft}
        loading={handoffLoading}
        spaces={boot.spaces}
        activeSpaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
        availableModels={boot.availableModels}
        onClose={() => setHandoffOpen(false)}
        onCommit={async (input) => {
          const res = await api.commitHandoff(boot.activeSessionId, input);
          await boot.refreshBootstrap();
          boot.setActiveSessionId(res.session.id);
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
          await boot.refreshBootstrap();
        }}
        onClose={() => setMobileQrOpen(false)}
      />

      <CommandPalette
        open={paletteOpen}
        actions={paletteActions}
        onClose={() => setPaletteOpen(false)}
      />

      <AutomationDrawer
        swarmLimits={boot.settings.conversation}
        open={automationOpen}
        initialTab={automationInitialTab}
        activeSpaceId={boot.activeSpace?.id ?? boot.activeSpaceId}
        activeSessionId={boot.activeSessionId}
        activeSession={boot.activeSession}
        onSessionWorktreeChanged={async () => {
          await boot.refreshBootstrap();
          await stream.refreshGitDiff(boot.activeSessionId);
          stream.setFilesRefreshSignal((n) => n + 1);
        }}
        onInboxChanged={() =>
          void stream.refreshInboxReviews(boot.activeSpace?.id ?? boot.activeSpaceId)
        }
        onClose={() => setAutomationOpen(false)}
        refreshSignal={stream.automationRefreshSignal}
      />

      <EcosystemPanel
        open={ecosystemOpen}
        pilotSignal={pilotSignal}
        activeSessionId={boot.activeSessionId}
        activeSpacePath={boot.activeSession?.worktree_path || boot.activeSpace?.workspace_path}
        livePilotEnabled={Boolean(boot.genes.find((g) => g.id === 'live_pilot')?.enabled)}
        onEnableLivePilot={async () => {
          await api.patchGene('live_pilot', { enabled: true });
          await boot.refreshBootstrap();
        }}
        onInsertPrompt={(text) => {
          stream.handleComposerChange(
            stream.composerText ? `${stream.composerText}\n${text}` : text,
          );
          setEcosystemOpen(false);
        }}
        onClose={() => setEcosystemOpen(false)}
      />

      {renderAuthModal()}
    </div>
  );
}

function workspaceBreakpoint() {
  const w = window.innerWidth;
  return w < 960 ? 600 : w < 1120 ? 960 : w < 1440 ? 1120 : 1440;
}

function observeWorkspace(onResize: () => void) {
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

export function App() {
  const boot = useBootstrap();
  const autoLocale = React.useSyncExternalStore(watchLanguage, systemLanguage);

  return (
    <I18nProvider
      initialLocale={boot.settings.desktop?.followLanguage ? autoLocale : boot.settings.locale}
      onLocalePersist={boot.persistLocaleSetting}
    >
      <AppInner boot={boot} />
    </I18nProvider>
  );
}

export default App;
