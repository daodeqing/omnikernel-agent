import React, { useState } from 'react';
import {
  ChevronDown,
  Cpu,
  Dna,
  Globe,
  LayoutPanelLeft,
  PanelRight,
  Plus,
  Settings,
  Smartphone,
  Swords,
  AlertTriangle,
  Trash2,
  Wifi,
  WifiOff,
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
import type { WsConnectionState } from '../lib/ws-client';

export interface TopBarProps {
  spaces: SpaceRecord[];
  activeSpaceId: string;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: (input: { name: string; workspacePath: string }) => Promise<void>;
  onDeleteSpace?: (spaceId: string) => Promise<void>;
  uiMode: UiMode;
  onToggleUiMode: (mode: UiMode) => void;
  arenaOpen: boolean;
  onToggleArena: () => void;
  genes: GeneDefinition[];
  onOpenGenes: () => void;
  onOpenAutomation: () => void;
  onOpenEcosystem: () => void;
  onOpenMobileQr: () => void;
  onOpenSettings: () => void;
  coldStart: ColdStartBreakdown;
  budget: BudgetStatus;
  sessionTokens: { promptTokens: number; completionTokens: number; cachedTokens: number };
  routing: ModelRoutingConfig;
  activeModelId: string;
  gatewayLabel: string;
  localPlaygroundEnabled?: boolean;
  wsState: WsConnectionState;
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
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
  onToggleUiMode,
  arenaOpen,
  onToggleArena,
  genes,
  onOpenGenes,
  onOpenAutomation,
  onOpenEcosystem,
  onOpenMobileQr,
  onOpenSettings,
  coldStart,
  budget,
  sessionTokens,
  routing,
  activeModelId,
  gatewayLabel,
  localPlaygroundEnabled = false,
  wsState,
  onToggleLeftDrawer,
  onToggleRightDrawer,
  pendingApprovalsCount,
}) => {
  const [spaceMenuOpen, setSpaceMenuOpen] = useState(false);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [newSpacePath, setNewSpacePath] = useState('');
  const [microHover, setMicroHover] = useState(false);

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

  return (
    <header
      className="relative z-30 flex items-center justify-between gap-2 px-2.5 h-[var(--topbar-height)] min-h-[44px] border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] select-none shrink-0"
      style={{ maxWidth: '100vw' }}
    >
      {/* Left: Drawer trigger (tiling) + Brand + Space selector */}
      <div className="flex items-center gap-1.5 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onToggleLeftDrawer}
          title="切换左侧收件箱与分支树 (Alt+1)"
          className="inline-flex min-[1440px]:hidden items-center justify-center w-8 h-8 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer relative"
        >
          <LayoutPanelLeft className="w-4 h-4" />
          {pendingApprovalsCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-3.5 h-3.5 px-1 rounded-full text-[10px] leading-3.5 text-center font-semibold bg-[var(--status-warn)] text-[var(--bg-canvas)] tabular-nums">
              {pendingApprovalsCount}
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5 px-1.5 py-1 rounded-[var(--radius-sm)]">
          <span
            aria-hidden="true"
            className="w-2.5 h-2.5 rounded-full bg-[var(--accent)] inline-block shrink-0"
          />
          <span className="font-semibold text-xs tracking-tight hidden min-[760px]:inline">
            OmniKernel
          </span>
        </div>

        {/* Space dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setSpaceMenuOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] max-w-[140px] min-[960px]:max-w-[180px] cursor-pointer"
          >
            <span className="text-[var(--fg-muted)] hidden min-[960px]:inline">Space:</span>
            <span className="truncate font-medium">{activeSpace?.name ?? 'Default'}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" />
          </button>

          {spaceMenuOpen && (
            <div
              className="absolute left-0 top-full mt-1 w-72 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg p-1.5 z-50"
              onMouseLeave={() => {
                if (!creatingSpace) setSpaceMenuOpen(false);
              }}
            >
              <div className="px-2 py-1 text-[11px] font-medium text-[var(--fg-muted)] flex items-center justify-between">
                <span>项目工作空间 (Spaces)</span>
                <button
                  type="button"
                  onClick={() => setCreatingSpace((v) => !v)}
                  className="inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>新建</span>
                </button>
              </div>

              <div className="max-h-48 overflow-y-auto space-y-0.5">
                {spaces.map((sp) => (
                  <div
                    key={sp.id}
                    className={`flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-sm)] text-xs ${
                      sp.id === activeSpaceId
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'hover:bg-[var(--bg-elevated)] text-[var(--fg-primary)]'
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
                      <span className="font-medium truncate">{sp.name}</span>
                      <span className="text-[11px] text-[var(--fg-muted)] omni-mono truncate">
                        {sp.workspace_path}
                      </span>
                    </button>
                    {onDeleteSpace && spaces.length > 1 && (
                      <button
                        type="button"
                        title={`删除工作空间 ${sp.name}`}
                        onClick={() => void onDeleteSpace(sp.id)}
                        className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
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
                    placeholder="空间名称 (如: api-service)"
                    className="w-full px-2 py-1 text-xs rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="text"
                    value={newSpacePath}
                    onChange={(e) => setNewSpacePath(e.target.value)}
                    placeholder="工作目录绝对路径"
                    className="w-full px-2 py-1 text-xs omni-mono rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setCreatingSpace(false)}
                      className="px-2 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="px-2 py-1 text-[11px] rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium cursor-pointer"
                    >
                      创建
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Center: Mode Switch + Arena + Genes */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div
          role="group"
          aria-label="界面工作模式切换"
          className="inline-flex items-center p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0"
        >
          <button
            type="button"
            onClick={() => onToggleUiMode('control')}
            title="🛠️ 掌控态 (Ctrl+Shift+M)"
            className={`px-2 py-1 rounded-[4px] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              uiMode === 'control'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <span aria-hidden="true">🛠️</span>
            <span className="hidden min-[720px]:inline ml-1">掌控态</span>
          </button>
          <button
            type="button"
            onClick={() => onToggleUiMode('visual')}
            title="🎨 创造态 (Ctrl+Shift+M)"
            className={`px-2 py-1 rounded-[4px] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              uiMode === 'visual'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <span aria-hidden="true">🎨</span>
            <span className="hidden min-[720px]:inline ml-1">创造态</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleArena}
          title="多模型同屏盲测竞技场"
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border transition-colors cursor-pointer shrink-0 ${
            arenaOpen
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
          }`}
        >
          <Swords className="w-3.5 h-3.5" />
          <span className="hidden min-[820px]:inline">盲测</span>
        </button>

        <button
          type="button"
          onClick={onOpenGenes}
          title="百家基因插件仓 (0-Token 惰性加载)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer shrink-0 tabular-nums"
        >
          <Dna className="w-3.5 h-3.5 text-[var(--status-info)]" />
          <span className="hidden min-[900px]:inline">基因仓</span>
          <span className="text-[11px] text-[var(--fg-muted)]">({enabledGenesCount})</span>
        </button>

        <button
          type="button"
          onClick={onOpenAutomation}
          title="Phase 2 自动化中心 (Worktrees / 扩展 /reload / Hooks / Recipes / Script Mode)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer shrink-0"
        >
          <Workflow className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span className="hidden min-[960px]:inline">自动化</span>
        </button>

        <button
          type="button"
          onClick={onOpenEcosystem}
          title="Phase 3 开放生态中心 (ACP Workers / 按需 LSP / 本地透明 RAG)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer shrink-0"
        >
          <Globe className="w-3.5 h-3.5 text-[var(--status-ok)]" />
          <span className="hidden min-[1024px]:inline">生态</span>
        </button>
      </div>

      {/* Right: Token Microscope + Remote + Gateway 8317 + Right Drawer */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Token Microscope */}
        <div
          className="relative hidden min-[660px]:block"
          onMouseEnter={() => setMicroHover(true)}
          onMouseLeave={() => setMicroHover(false)}
        >
          <button
            type="button"
            onClick={() => setMicroHover((v) => !v)}
            className={`flex items-center gap-2 px-2 py-1 rounded-[var(--radius-sm)] border text-[11px] tabular-nums cursor-pointer ${
              coldStartOverBudget
                ? 'border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] text-[var(--status-warn)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:border-[var(--accent)]'
            }`}
          >
            {/* 4-color compact bar */}
            <span
              className="w-12 h-2 rounded-full overflow-hidden flex bg-[var(--bg-elevated)] shrink-0"
              aria-hidden="true"
            >
              <span style={{ width: `${sysPct}%`, backgroundColor: 'var(--accent)' }} />
              <span style={{ width: `${toolPct}%`, backgroundColor: 'var(--status-info)' }} />
              <span style={{ width: `${histPct}%`, backgroundColor: 'var(--status-warn)' }} />
              <span style={{ width: `${cachePctBar}%`, backgroundColor: 'var(--status-ok)' }} />
            </span>

            <span className="hidden min-[1180px]:inline text-[var(--fg-primary)]">
              Sys {fmtK(coldStart.totalTokens)}
            </span>
            <span className="hidden min-[1280px]:inline text-[var(--status-ok)]">
              Lazy {coldStart.lazyToolsTokens}
            </span>
            <span className="hidden min-[1180px]:inline">Hist {fmtK(historyTokens)}</span>
            <span className="hidden min-[1360px]:inline">Cache {cacheHitPct}%</span>
            <span className="font-medium text-[var(--fg-primary)]">
              ${budget.todaySpendUsd.toFixed(3)}
            </span>
            {coldStartOverBudget && <AlertTriangle className="w-3 h-3 text-[var(--status-warn)]" />}
          </button>

          {microHover && (
            <div className="absolute right-0 top-full mt-1.5 w-80 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-3 z-50 text-xs space-y-2 tabular-nums">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
                <span className="font-semibold flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" />
                  Token 与算力透明度显微镜
                </span>
                <span
                  className={`text-[11px] font-medium ${
                    coldStartOverBudget ? 'text-[var(--status-warn)]' : 'text-[var(--status-ok)]'
                  }`}
                >
                  {coldStartOverBudget ? '⚠ 超出冷启动预算' : '✓ Pi 微内核预算达标'}
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--accent)]" />
                    Base System Prompt
                  </span>
                  <span>{coldStart.systemPromptTokens} tok</span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-info)]" />4 Core Tools + Search
                  </span>
                  <span>{coldStart.coreToolsTokens} tok</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">Cold-Start Total</span>
                  <span className={coldStartOverBudget ? 'text-[var(--status-warn)] font-semibold' : ''}>
                    {coldStart.totalTokens} / {coldStart.budgetLimit} tok
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">Lazy Genes Initial Schema</span>
                  <span className="text-[var(--status-ok)] font-medium">
                    {coldStart.lazyToolsTokens} tok
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-warn)]" />
                    Session History
                  </span>
                  <span>{historyTokens.toLocaleString()} tok</span>
                </div>
                <div className="flex justify-between">
                  <span className="flex items-center gap-1.5 text-[var(--fg-muted)]">
                    <span className="w-2 h-2 rounded-xs bg-[var(--status-ok)]" />
                    Prompt Cache Hit
                  </span>
                  <span>{cacheHitPct}%</span>
                </div>
              </div>

              <div className="pt-1.5 border-t border-[var(--border-subtle)] space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-[var(--fg-muted)]">今日消费 / 熔断上限</span>
                  <span className={budget.exceeded ? 'text-[var(--status-danger)] font-semibold' : ''}>
                    ${budget.todaySpendUsd.toFixed(4)} / ${budget.dailyBudgetUsd.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--fg-muted)] shrink-0">显式当前对话模型</span>
                  <span className="omni-mono truncate text-[var(--accent)]">
                    {activeModelId || routing.chat?.modelId || 'unset'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenMobileQr}
          title="手机扫码局域网遥控 (/mobile)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
        >
          <Smartphone className="w-3.5 h-3.5 text-[var(--fg-muted)]" />
          <span className="hidden min-[1024px]:inline">遥控</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="网关池、显式角色路由与主题设置 (Ctrl+,)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer tabular-nums"
        >
          {wsState === 'connected' ? (
            <Wifi className="w-3.5 h-3.5 text-[var(--status-ok)]" />
          ) : (
            <WifiOff className="w-3.5 h-3.5 text-[var(--status-warn)]" />
          )}
          <Settings className="w-3.5 h-3.5 text-[var(--fg-muted)]" />
          <span className="hidden min-[700px]:inline omni-mono text-[11px]">
            {localPlaygroundEnabled ? '演练' : gatewayLabel}
          </span>
        </button>

        {uiMode === 'control' && (
          <button
            type="button"
            onClick={onToggleRightDrawer}
            title="切换右侧画布 / Diff / 计划面板 (Alt+3)"
            className="inline-flex min-[960px]:hidden items-center justify-center w-8 h-8 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <PanelRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
