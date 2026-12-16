import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Blocks,
  Check,
  ChevronDown,
  Command,
  Cpu,
  Dna,
  Globe,
  Languages,
  LayoutPanelLeft,
  LayoutPanelTop,
  PanelRight,
  Plus,
  Settings,
  Smartphone,
  Swords,
  TerminalSquare,
  Trash2,
  Workflow,
} from 'lucide-react';
import type {
  BudgetStatus,
  ColdStartBreakdown,
  GeneDefinition,
  ModelRoutingConfig,
  SpaceRecord,
  UiMode,
} from '../../../src/types';
import { localizeDefaultName, useI18n } from '../lib/i18n';
import type { WsConnectionState } from '../lib/ws-client';

export interface TopBarProps {
  spaces: SpaceRecord[];
  activeSpaceId: string;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: (input: { name: string; workspacePath: string }) => Promise<void>;
  onDeleteSpace?: (spaceId: string) => Promise<void>;
  uiMode: UiMode;
  modeShortcut: string;
  onToggleUiMode: (mode: UiMode) => void;
  arenaOpen: boolean;
  onToggleArena: () => void;
  genes: GeneDefinition[];
  onOpenGenes: () => void;
  onOpenAutomation: () => void;
  onOpenEcosystem: () => void;
  onOpenMobileQr: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette?: () => void;
  coldStart: ColdStartBreakdown;
  budget: BudgetStatus;
  sessionTokens: { promptTokens: number; completionTokens: number; cachedTokens: number };
  routing: ModelRoutingConfig;
  activeModelId: string;
  hasRealModel: boolean;
  gatewayLabel: string;
  localPlaygroundEnabled?: boolean;
  wsState: WsConnectionState;
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
  rightInspectorOpen?: boolean;
  inspectorBadgeCount?: number;
  pendingApprovalsCount: number;
}

function fmtK(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const TopBar: React.FC<TopBarProps> = ({
  spaces,
  activeSpaceId,
  onSelectSpace,
  onCreateSpace,
  onDeleteSpace,
  uiMode,
  modeShortcut,
  onToggleUiMode,
  arenaOpen,
  onToggleArena,
  genes,
  onOpenGenes,
  onOpenAutomation,
  onOpenEcosystem,
  onOpenMobileQr,
  onOpenSettings,
  onOpenCommandPalette,
  coldStart,
  budget,
  sessionTokens,
  routing,
  activeModelId,
  hasRealModel,
  gatewayLabel,
  localPlaygroundEnabled = false,
  wsState,
  onToggleLeftDrawer,
  onToggleRightDrawer,
  rightInspectorOpen = false,
  inspectorBadgeCount = 0,
  pendingApprovalsCount,
}) => {
  const { locale, toggleLocale, t } = useI18n();
  const [spaceMenuOpen, setSpaceMenuOpen] = useState(false);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [newSpacePath, setNewSpacePath] = useState('');
  const [microOpen, setMicroOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const spaceMenuRef = useRef<HTMLDivElement | null>(null);
  const microRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (spaceMenuOpen && spaceMenuRef.current && target && !spaceMenuRef.current.contains(target)) {
        setSpaceMenuOpen(false);
        setCreatingSpace(false);
      }
      if (microOpen && microRef.current && target && !microRef.current.contains(target)) {
        setMicroOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && target && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [spaceMenuOpen, microOpen, moreMenuOpen]);

  const activeSpace = spaces.find((s) => s.id === activeSpaceId) ?? spaces[0];
  const enabledGenesCount = genes.filter((g) => g.enabled).length;

  const sysTokens = coldStart.systemPromptTokens;
  const toolTokens = coldStart.coreToolsTokens;
  const historyTokens = sessionTokens.promptTokens + sessionTokens.completionTokens;
  const totalBar = Math.max(1, sysTokens + toolTokens + historyTokens + sessionTokens.cachedTokens);
  const sysPct = Math.max(4, (sysTokens / totalBar) * 100);
  const toolPct = Math.max(4, (toolTokens / totalBar) * 100);
  const histPct = Math.max(0, (historyTokens / totalBar) * 100);
  const cachePctBar = Math.max(0, (sessionTokens.cachedTokens / totalBar) * 100);
  const cacheHitPct = Math.round((budget.cacheHitRate || 0) * 100);
  const coldStartOverBudget = coldStart.totalTokens >= coldStart.budgetLimit;

  const handleCreateSpaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSpaceName.trim()) return;
    await onCreateSpace({
      name: newSpaceName.trim(),
      workspacePath: newSpacePath.trim() || activeSpace?.workspace_path || '.',
    });
    setNewSpaceName('');
    setNewSpacePath('');
    setCreatingSpace(false);
    setSpaceMenuOpen(false);
  };

  // A daemon connection and a saved route do not prove that a model can reply.
  const configured = locale === 'en' ? 'Configured' : '已配置';
  const withShortcut = (title: string) => modeShortcut ? title + ' (' + modeShortcut + ')' : title;
  const connectionStatusText =
    wsState !== 'connected'
      ? t.topbar.statusReconnecting
      : hasRealModel
        ? gatewayLabel
          ? `${configured} · ${gatewayLabel}`
          : configured
        : localPlaygroundEnabled
          ? t.topbar.statusDemo
          : t.topbar.statusNoModel;

  return (
    <header
      className="relative z-30 flex items-center justify-between gap-2 px-3 h-[var(--topbar-height)] min-h-[44px] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] select-none shrink-0"
      style={{ maxWidth: '100vw' }}
    >
      {/* Left: Drawer Button + Brand + Workspace Dropdown */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleLeftDrawer}
          title={t.topbar.toggleLeftDrawer}
          aria-label={t.topbar.toggleLeftDrawer}
          className="inline-flex min-[1440px]:hidden shrink-0 items-center justify-center w-8 h-8 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer relative transition-colors"
        >
          <LayoutPanelLeft className="w-4 h-4" strokeWidth={1.5} />
          {pendingApprovalsCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-3.5 h-3.5 px-1 rounded-full text-[10px] leading-3.5 text-center font-semibold bg-[var(--status-warn)] text-[var(--bg-canvas)] tabular-nums">
              {pendingApprovalsCount}
            </span>
          )}
        </button>

        <div className="hidden min-[760px]:flex items-center gap-2 px-1 py-1">
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full bg-[var(--accent)] inline-block shrink-0"
          />
          <span className="font-semibold text-[13px] tracking-tight hidden min-[1024px]:inline">
            OmniKernel
          </span>
        </div>

        <div className="relative min-w-0" ref={spaceMenuRef}>
          <button
            type="button"
            onClick={() => setSpaceMenuOpen((v) => !v)}
            aria-label={t.topbar.switchWorkspace}
            className="inline-flex items-center gap-1 min-[760px]:gap-1.5 px-2 min-[760px]:px-2.5 py-1 rounded-[var(--radius-md)] text-xs bg-[var(--bg-canvas)]/70 hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] max-w-[min(100%,96px)] min-[760px]:max-w-[min(100%,140px)] min-[960px]:max-w-[min(100%,190px)] cursor-pointer transition-colors"
          >
            <span className="truncate font-medium text-[var(--fg-primary)]">
              {localizeDefaultName(activeSpace?.name ?? 'Default Workspace', locale)}
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          </button>

          {spaceMenuOpen && (
            <div className="absolute left-0 top-full mt-1.5 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] p-1.5 z-50">
              <div className="px-2 py-1 text-[11px] font-medium text-[var(--fg-muted)] flex items-center justify-between">
                <span>{t.topbar.workspacesHeading}</span>
                <button
                  type="button"
                  onClick={() => setCreatingSpace((v) => !v)}
                  className="inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" strokeWidth={1.5} />
                  <span>{t.topbar.newWorkspace}</span>
                </button>
              </div>

              <div className="max-h-48 overflow-y-auto space-y-0.5">
                {spaces.map((sp) => (
                  <div
                    key={sp.id}
                    className={`flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-sm)] text-xs transition-colors ${
                      sp.id === activeSpaceId
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSpace(sp.id);
                        setSpaceMenuOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left flex flex-col cursor-pointer"
                    >
                      <span className="font-medium truncate">
                        {localizeDefaultName(sp.name, locale)}
                      </span>
                      <span className="text-[11px] text-[var(--fg-muted)] omni-mono truncate">
                        {sp.workspace_path}
                      </span>
                    </button>
                    {onDeleteSpace && spaces.length > 1 && (
                      <button
                        type="button"
                        title={t.topbar.deleteWorkspaceLabel}
                        aria-label={`${t.topbar.deleteWorkspaceLabel} ${sp.name}`}
                        onClick={() => void onDeleteSpace(sp.id)}
                        className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {creatingSpace && (
                <form
                  onSubmit={handleCreateSpaceSubmit}
                  className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)] space-y-1.5 px-1"
                >
                  <input
                    type="text"
                    value={newSpaceName}
                    onChange={(e) => setNewSpaceName(e.target.value)}
                    placeholder={t.topbar.workspaceNamePlaceholder}
                    className="w-full px-2 py-1 text-xs rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="text"
                    value={newSpacePath}
                    onChange={(e) => setNewSpacePath(e.target.value)}
                    placeholder={t.topbar.workspacePathPlaceholder}
                    className="w-full px-2 py-1 text-xs omni-mono rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setCreatingSpace(false)}
                      className="px-2 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] cursor-pointer"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="submit"
                      className="px-2 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                    >
                      {t.common.create}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Center: Code / Canvas Mode Switcher */}
      <div className="flex items-center shrink-0">
        <div
          role="group"
          aria-label={t.topbar.modeCodeTitle}
          className="inline-flex items-center p-0.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0"
        >
          <button
            type="button"
            data-testid="mode-control"
            onClick={() => onToggleUiMode('control')}
            title={withShortcut(t.topbar.modeCodeTitle)}
            className={`inline-flex items-center gap-1 min-[760px]:gap-1.5 px-2 min-[760px]:px-2.5 py-1 rounded-[5px] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              uiMode === 'control'
                ? 'bg-[var(--bg-elevated)] text-[var(--fg-primary)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <TerminalSquare className="hidden min-[680px]:block w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.topbar.modeCode}</span>
          </button>
          <button
            type="button"
            data-testid="mode-visual"
            onClick={() => onToggleUiMode('visual')}
            title={withShortcut(t.topbar.modeCanvasTitle)}
            className={`inline-flex items-center gap-1 min-[760px]:gap-1.5 px-2 min-[760px]:px-2.5 py-1 rounded-[5px] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              uiMode === 'visual'
                ? 'bg-[var(--bg-elevated)] text-[var(--fg-primary)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <LayoutPanelTop className="hidden min-[680px]:block w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.topbar.modeCanvas}</span>
          </button>
        </div>
      </div>

      {/* Right: Context & Cost, Language Toggle, Tools Menu, Status/Settings, Inspector Toggle */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Context & Cost Trigger (visible from 600px Hyprland tiling up) */}
        <div
          className="relative hidden min-[600px]:block"
          ref={microRef}
          onMouseEnter={() => setMicroOpen(true)}
          onMouseLeave={() => setMicroOpen(false)}
        >
          <button
            type="button"
            data-testid="context-cost-trigger"
            onClick={() => setMicroOpen((v) => !v)}
            aria-label={t.topbar.contextCostTitle}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-[var(--radius-md)] border text-[11px] tabular-nums cursor-pointer transition-colors ${
              coldStartOverBudget
                ? 'border-[var(--status-warn)]/60 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)]'
            }`}
          >
            <span
              className="w-6 min-[860px]:w-8 h-1.5 rounded-full overflow-hidden hidden min-[760px]:flex bg-[var(--bg-elevated)] shrink-0"
              aria-hidden="true"
            >
              <span style={{ width: `${sysPct}%`, backgroundColor: 'var(--accent)' }} />
              <span style={{ width: `${toolPct}%`, backgroundColor: 'var(--status-info)' }} />
              <span style={{ width: `${histPct}%`, backgroundColor: 'var(--status-warn)' }} />
              <span style={{ width: `${cachePctBar}%`, backgroundColor: 'var(--status-ok)' }} />
            </span>
            <span className="text-[var(--fg-primary)] font-medium whitespace-nowrap">
              {historyTokens > 0
                ? `${fmtK(historyTokens)} tok`
                : `$${budget.todaySpendUsd.toFixed(2)}`}
            </span>
            {historyTokens > 0 && (
              <>
                <span className="hidden min-[860px]:inline" aria-hidden="true">·</span>
                <span className="hidden min-[860px]:inline">${budget.todaySpendUsd.toFixed(3)}</span>
              </>
            )}
            {coldStartOverBudget && (
              <AlertTriangle className="w-3 h-3 text-[var(--status-warn)]" strokeWidth={1.5} />
            )}
          </button>

          {microOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-80 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] p-3.5 z-50 text-xs space-y-2.5 tabular-nums">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                  <span>{t.topbar.contextCostTitle}</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                    coldStartOverBudget ? 'text-[var(--status-warn)]' : 'text-[var(--status-ok)]'
                  }`}
                >
                  {coldStartOverBudget ? (
                    <AlertTriangle className="w-3 h-3" strokeWidth={1.5} />
                  ) : (
                    <Check className="w-3 h-3" strokeWidth={1.5} />
                  )}
                  <span>
                    {coldStartOverBudget ? t.topbar.budgetExceeded : t.topbar.budgetHealthy}
                  </span>
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--accent)]" />
                    {t.topbar.systemPrompt}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span
                      data-testid="cold-start-meter-badge"
                      className="px-1 py-0.5 rounded text-[9px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-muted)]"
                    >
                      {coldStart.countingMethod === 'measured'
                        ? t.topbar.badgeMeasured
                        : t.topbar.badgeEstimated}
                    </span>
                    <span>{coldStart.systemPromptTokens} tok</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-info)]" />
                    {t.topbar.coreTools}
                  </span>
                  <span>{coldStart.coreToolsTokens} tok</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">{t.topbar.coldStartTotal}</span>
                  <span className={coldStartOverBudget ? 'text-[var(--status-warn)] font-semibold' : ''}>
                    {coldStart.totalTokens} / {coldStart.budgetLimit} tok
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">{t.topbar.onDemandTools}</span>
                  <span className="text-[var(--status-ok)] font-medium">
                    {coldStart.lazyToolsTokens} tok
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-warn)]" />
                    {t.topbar.historyMessages}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {historyTokens > 0 && (
                      <span
                        data-testid="session-meter-badge"
                        className="px-1 py-0.5 rounded text-[9px] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]"
                      >
                        {t.topbar.badgeMeasured}
                      </span>
                    )}
                    <span>{historyTokens.toLocaleString()} tok</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-ok)]" />
                    {t.topbar.cacheHit}
                  </span>
                  <span>{cacheHitPct}%</span>
                </div>
              </div>

              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">{t.topbar.todaySpend}</span>
                  <span className={budget.exceeded ? 'text-[var(--status-danger)] font-semibold' : ''}>
                    ${budget.todaySpendUsd.toFixed(4)} / {budget.dailyBudgetUsd === 0
                      ? (locale === 'en' ? 'Unlimited' : '不限额')
                      : '$' + budget.dailyBudgetUsd.toFixed(budget.dailyBudgetUsd < 0.01 ? 6 : 2)}
                  </span>
                </div>
                {(budget.heldMicroUsd ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">{t.topbar.heldBudget}</span>
                    <span className="text-[var(--status-warn)]">
                      ${((budget.heldMicroUsd ?? 0) / 1_000_000).toFixed(4)}
                    </span>
                  </div>
                )}
                {(budget.needsReconcileMicroUsd ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">{t.topbar.reconcilePending}</span>
                    <span className="text-[var(--status-warn)] font-medium">
                      ${((budget.needsReconcileMicroUsd ?? 0) / 1_000_000).toFixed(4)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--fg-muted)] shrink-0">{t.topbar.activeModel}</span>
                  <span className="omni-mono truncate text-[var(--accent)]">
                    {activeModelId || routing.chat?.modelId || t.composer.noModelOption}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Language Quick Switch (中 / EN) */}
        <button
          type="button"
          data-testid="locale-toggle"
          onClick={toggleLocale}
          title={t.topbar.langToggleTitle}
          aria-label={t.topbar.langToggleTitle}
          className="inline-flex items-center gap-0.5 p-0.5 h-8 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)] text-[11px] font-medium cursor-pointer transition-colors shrink-0"
        >
          <Languages className="w-3.5 h-3.5 text-[var(--fg-muted)] ml-1 mr-0.5 hidden min-[900px]:inline" strokeWidth={1.5} />
          <span
            className={`px-1.5 py-0.5 rounded-[4px] transition-colors ${
              locale === 'zh-CN'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                : 'text-[var(--fg-muted)]'
            }`}
          >
            中
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-[4px] transition-colors ${
              locale === 'en'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                : 'text-[var(--fg-muted)]'
            }`}
          >
            EN
          </span>
        </button>

        {/* Compact Tools Dropdown */}
        <div className="relative" ref={moreMenuRef}>
          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            aria-label={t.topbar.extensionsMenu}
            aria-expanded={moreMenuOpen}
            title={t.topbar.extensionsMenu}
            className={`inline-flex items-center gap-1 px-2 h-8 rounded-[var(--radius-md)] border text-xs cursor-pointer transition-colors ${
              moreMenuOpen || arenaOpen
                ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)]'
            }`}
          >
            <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span className="hidden min-[1024px]:inline">{t.topbar.extensionsMenu}</span>
            <ChevronDown className="w-3 h-3 opacity-75 hidden min-[760px]:inline" strokeWidth={1.5} />
          </button>

          {moreMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] p-1.5 z-50 text-xs space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onToggleArena();
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left cursor-pointer transition-colors ${
                  arenaOpen
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--fg-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Swords className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                  <span>{t.topbar.arena}</span>
                </span>
                {arenaOpen && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenGenes();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Dna className="w-3.5 h-3.5 text-[var(--status-info)]" strokeWidth={1.5} />
                  <span>{t.topbar.capabilities}</span>
                </span>
                <span className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                  {enabledGenesCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenAutomation();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Workflow className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                  <span>{t.topbar.automation}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenEcosystem();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-[var(--status-ok)]" strokeWidth={1.5} />
                  <span>{t.topbar.integrations}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenMobileQr();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Smartphone className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                  <span>{t.topbar.mobileRemote}</span>
                </span>
              </button>

              <div className="my-1 border-t border-[var(--border-subtle)]" />

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  if (onOpenCommandPalette) {
                    onOpenCommandPalette();
                  } else {
                    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
                  }
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Command className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                  <span>{t.topbar.commandPalette}</span>
                </span>
                <kbd className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] omni-mono text-[var(--fg-muted)]">
                  Ctrl+K
                </kbd>
              </button>
            </div>
          )}
        </div>

        {/* Settings Button */}
        <button
          type="button"
          data-testid="open-settings"
          data-ws-state={wsState}
          onClick={onOpenSettings}
          title={t.topbar.openSettings}
          aria-label={t.topbar.openSettings}
          className="inline-flex items-center gap-1.5 px-2 h-8 rounded-[var(--radius-md)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] cursor-pointer tabular-nums transition-colors"
        >
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              wsState !== 'connected'
                ? 'bg-[var(--status-warn)]'
                : hasRealModel
                  ? 'bg-[var(--accent)]'
                  : 'bg-[var(--fg-muted)]'
            }`}
          />
          <Settings className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
          <span className="hidden min-[960px]:inline text-[11px] text-[var(--fg-muted)] max-w-[110px] truncate">
            {connectionStatusText}
          </span>
        </button>

        {/* Right Inspector Toggle */}
        {uiMode === 'control' && (
          <button
            type="button"
            data-testid="toggle-inspector"
            onClick={onToggleRightDrawer}
            title={t.topbar.toggleInspector}
            aria-label={t.topbar.toggleInspector}
            aria-pressed={rightInspectorOpen}
            className={`relative inline-flex items-center justify-center w-8 h-8 rounded-[var(--radius-md)] border cursor-pointer transition-colors ${
              rightInspectorOpen
                ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)]'
            }`}
          >
            <PanelRight className="w-4 h-4" strokeWidth={1.5} />
            {inspectorBadgeCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-3.5 h-3.5 px-1 rounded-full text-[10px] leading-3.5 text-center font-medium bg-[var(--accent)] text-[var(--accent-fg)] tabular-nums">
                {inspectorBadgeCount}
              </span>
            )}
          </button>
        )}
      </div>
    </header>
  );
};
