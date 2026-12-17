import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Check,
  Code2,
  GitBranch,
  GitMerge,
  Layers,
  ListTree,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import type {
  DurableRunDetail,
  DurableRunRecord,
  ExtensionSummary,
  HookDefinition,
  HookLayer,
  RecipeParameterSpec,
  RecipeRunResult,
  RecipeSummary,
  ScriptRunResult,
  SessionInboxItem,
  WorktreeInfo,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { MemoMarkdown } from './MemoMarkdown';
import { SchedulesPanel, SwarmPanel } from './Wave4AutomationPanels';

export type AutoTab =
  | 'worktrees'
  | 'extensions'
  | 'hooks'
  | 'recipes'
  | 'script'
  | 'schedules'
  | 'swarm';

export interface AutomationDrawerProps {
  swarmLimits?: import('../../../src/types').ConversationPreferences;
  open: boolean;
  initialTab?: AutoTab;
  activeSpaceId?: string;
  activeSessionId: string;
  activeSession?: SessionInboxItem;
  onSessionWorktreeChanged?: () => Promise<void>;
  onInboxChanged?: () => void;
  onClose: () => void;
  refreshSignal?: number;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortId(id: string): string {
  return id.length > 10 ? id.slice(0, 8) : id;
}

function compactPath(raw: string): string {
  const norm = raw.replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/)/.test(norm)) return norm;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 2) return norm;
  return `.../${parts.slice(-2).join('/')}`;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

const DISABLED_PRIMARY_BTN =
  'disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100';
const VISIBLE_UNBOUND_WORKTREES = 4;
const VISIBLE_EXT_TAGS = 4;
const VISIBLE_HISTORY_RUNS = 3;

function coerceRecipeParams(
  raw: Record<string, string> | undefined,
  specs: Record<string, RecipeParameterSpec> | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!raw) return result;
  for (const [k, v] of Object.entries(raw)) {
    if (v === '') continue;
    const spec = specs?.[k];
    if (spec?.type === 'number') {
      const n = Number(v);
      result[k] = Number.isFinite(n) ? n : v;
    } else if (spec?.type === 'boolean') {
      result[k] = v.trim().toLowerCase() === 'true';
    } else if (spec?.type === 'object' || spec?.type === 'array') {
      try {
        result[k] = JSON.parse(v);
      } catch {
        result[k] = v;
      }
    } else {
      result[k] = v;
    }
  }
  return result;
}

export const AutomationDrawer: React.FC<AutomationDrawerProps> = ({
  open,
  initialTab,
  swarmLimits,
  activeSpaceId = 'default-space',
  activeSessionId,
  activeSession,
  onSessionWorktreeChanged,
  onInboxChanged,
  onClose,
  refreshSignal = 0,
}) => {
  const { locale, t } = useI18n();
  const [tab, setTab] = useState<AutoTab>(initialTab ?? 'worktrees');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && initialTab) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  // Worktrees
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [baseBranch, setBaseBranch] = useState('');
  const [branchName, setBranchName] = useState('');
  const [showCreateWorktree, setShowCreateWorktree] = useState(false);
  const [showAllWorktrees, setShowAllWorktrees] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Extensions
  const [extensions, setExtensions] = useState<ExtensionSummary[]>([]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideMd, setGuideMd] = useState('');
  const [reloadStatus, setReloadStatus] = useState<string | null>(null);
  const [expandedExtTags, setExpandedExtTags] = useState<Record<string, boolean>>({});

  // Hooks
  const [hooks, setHooks] = useState<HookDefinition[]>([]);
  const [showAddHook, setShowAddHook] = useState(false);
  const [showDisabledHooks, setShowDisabledHooks] = useState(false);
  const [newHookName, setNewHookName] = useState('');
  const [newHookLayer, setNewHookLayer] = useState<HookLayer>('PostToolUse');
  const [newHookType, setNewHookType] = useState<HookDefinition['type']>('shell');
  const [newHookMatcher, setNewHookMatcher] = useState('write_file|edit_file');
  const [newHookTarget, setNewHookTarget] = useState('');

  // Recipes & Durable Runs
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [recipeParams, setRecipeParams] = useState<Record<string, Record<string, string>>>({});
  const [recipeResult, setRecipeResult] = useState<RecipeRunResult | null>(null);
  const [runs, setRuns] = useState<DurableRunRecord[]>([]);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [selectedRunDetail, setSelectedRunDetail] = useState<DurableRunDetail | null>(null);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);

  // Batch Scripts
  const [scriptCode, setScriptCode] = useState(
    `const pkg = await tools.read_file({ path: 'package.json' });\nlog('bytes:', pkg.length);\nreturn { bytes: pkg.length };`,
  );
  const [scriptTimeoutMs, setScriptTimeoutMs] = useState(6000);
  const [scriptResult, setScriptResult] = useState<ScriptRunResult | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [wtRes, extRes, hookRes, recRes, runsRes] = await Promise.all([
        api.listWorktrees(),
        api.listExtensions(),
        api.listHooks(),
        api.listRecipes(),
        api.listRuns({ limit: 20 }).catch(() => [] as DurableRunRecord[]),
      ]);
      setWorktrees(wtRes);
      setExtensions(extRes);
      setHooks(hookRes);
      setRecipes(recRes);
      setRuns(runsRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowCreateWorktree(false);
    setShowAllWorktrees(false);
    setShowAddHook(false);
    setShowDisabledHooks(false);
    setShowAllRuns(false);
    void loadAll();
  }, [open, refreshSignal, loadAll]);

  if (!open) return null;

  const handleCreateAndBindWorktree = async () => {
    setBusy(true);
    setError(null);
    setActionNotice(null);
    try {
      await api.bindSessionWorktree(activeSessionId, {
        ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
        ...(branchName.trim() ? { branchName: branchName.trim() } : {}),
      });
      setBaseBranch('');
      setBranchName('');
      setShowCreateWorktree(false);
      await onSessionWorktreeChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBindExisting = async (worktreeId: string) => {
    setBusy(true);
    setError(null);
    setActionNotice(null);
    try {
      await api.bindSessionWorktree(activeSessionId, { worktreeId });
      await onSessionWorktreeChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnbindCurrent = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.bindSessionWorktree(activeSessionId, { unbind: true });
      await onSessionWorktreeChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMergeWorktree = async (worktreeId: string) => {
    setBusy(true);
    setError(null);
    setActionNotice(null);
    try {
      const merged = await api.mergeWorktree(worktreeId);
      setActionNotice(
        merged.summary ||
          (locale === 'en'
            ? `Merged ${merged.mergedBranch} into ${merged.baseBranch}`
            : `已将 ${merged.mergedBranch} 合并回 ${merged.baseBranch}`),
      );
      await onSessionWorktreeChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveWorktree = async (worktreeId: string) => {
    setBusy(true);
    setError(null);
    setActionNotice(null);
    try {
      await api.removeWorktree(worktreeId);
      await onSessionWorktreeChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGcWorktrees = async () => {
    setBusy(true);
    setError(null);
    setActionNotice(null);
    try {
      const gc = await api.gcWorktrees({});
      setActionNotice(
        locale === 'en'
          ? `Cleaned ${gc.prunedIds.length} item(s), reclaimed ${formatBytes(gc.reclaimedBytes)}`
          : `已清理 ${gc.prunedIds.length} 个过期目录，释放 ${formatBytes(gc.reclaimedBytes)}`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReloadExtensions = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.reloadExtensions();
      setExtensions(res.extensions);
      setReloadStatus(
        locale === 'en'
          ? `Reloaded ${res.extensions.length}`
          : `已重载 ${res.extensions.length} 个扩展`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleGuide = async () => {
    if (guideOpen) {
      setGuideOpen(false);
      return;
    }
    try {
      const guideText = await api.getExtensionGuide();
      setGuideMd(guideText);
      setGuideOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHookName.trim() || !newHookTarget.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const next: HookDefinition[] = [
        ...hooks,
        {
          id: `hook_${Date.now()}`,
          name: newHookName.trim(),
          layer: newHookLayer,
          type: newHookType,
          matcher: newHookMatcher.trim() || undefined,
          target: newHookTarget.trim(),
          enabled: true,
        },
      ];
      const saved = await api.saveHooks(next);
      setHooks(saved);
      setNewHookName('');
      setNewHookTarget('');
      setShowAddHook(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHook = async (id: string) => {
    const next = hooks.map((h) => (h.id === id ? { ...h, enabled: !h.enabled } : h));
    const saved = await api.saveHooks(next);
    setHooks(saved);
  };

  const handleDeleteHook = async (id: string) => {
    const next = hooks.filter((h) => h.id !== id);
    const saved = await api.saveHooks(next);
    setHooks(saved);
  };

  const handleInspectRun = async (runId: string) => {
    setError(null);
    setReplayNotice(null);
    try {
      const detail = await api.getRun(runId);
      setSelectedRunDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunRecipe = async (recipe: RecipeSummary) => {
    setBusy(true);
    setError(null);
    setReplayNotice(null);
    try {
      const typedParams = coerceRecipeParams(recipeParams[recipe.id], recipe.parameters);
      const res = await api.createRun({
        recipeId: recipe.id,
        params: typedParams,
        sessionId: activeSessionId,
        pauseOnApproval: true,
      });
      setRecipeResult(res);
      const runsRes = await api.listRuns({ limit: 20 }).catch(() => [] as DurableRunRecord[]);
      setRuns(runsRes);
      if (res.runId) {
        const detail = await api.getRun(res.runId).catch(() => null);
        if (detail) setSelectedRunDetail(detail);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResumeRun = async (runId: string) => {
    setBusy(true);
    setError(null);
    setReplayNotice(null);
    try {
      const res = await api.resumeRun(runId, { pauseOnApproval: true });
      setRecipeResult(res);
      const [runsRes, detail] = await Promise.all([
        api.listRuns({ limit: 20 }).catch(() => [] as DurableRunRecord[]),
        api.getRun(runId).catch(() => null),
      ]);
      setRuns(runsRes);
      if (detail) setSelectedRunDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.cancelRun(runId);
      const [runsRes, detail] = await Promise.all([
        api.listRuns({ limit: 20 }).catch(() => [] as DurableRunRecord[]),
        api.getRun(runId).catch(() => null),
      ]);
      setRuns(runsRes);
      if (detail) setSelectedRunDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReplayRun = async (runId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.replayRun(runId);
      setReplayNotice(t.automation.offlineReplayNotice);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunScript = async () => {
    if (!scriptCode.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.runScriptMode({
        code: scriptCode,
        sessionId: activeSessionId,
        timeoutMs: scriptTimeoutMs,
      });
      setScriptResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ id: AutoTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'worktrees',
      label: t.automation.tabWorktrees,
      icon: <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'extensions',
      label: t.automation.tabExtensions,
      icon: <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'hooks',
      label: t.automation.tabHooks,
      icon: <Shield className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'recipes',
      label: t.automation.tabRecipes,
      icon: <Workflow className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'script',
      label: t.automation.tabScripts,
      icon: <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'schedules',
      label: t.automation.tabSchedules,
      icon: <CalendarClock className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
    {
      id: 'swarm',
      label: t.automation.tabSwarm,
      icon: <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.automation.title}
    >
      <div
        className="w-full max-w-3xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ListTree className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">{t.automation.title}</h2>
              {activeSession?.worktree_id && (
                <p
                  className="text-[11px] text-[var(--status-info)] mt-0.5 truncate"
                  title={activeSession.worktree_id}
                >
                  {t.inspector.boundWorktreePrefix}
                  {shortId(activeSession.worktree_id)}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap gap-1.5 shrink-0">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`automation-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
                tab === item.id
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
            {error}
          </div>
        )}

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* 1. Worktrees */}
          {tab === 'worktrees' && (() => {
            const boundWts = worktrees.filter((wt) => activeSession?.worktree_id === wt.id);
            const unboundWts = worktrees.filter((wt) => activeSession?.worktree_id !== wt.id);
            const orderedWts = [...boundWts, ...unboundWts];
            const visibleCount = boundWts.length + VISIBLE_UNBOUND_WORKTREES;
            const visibleWts = showAllWorktrees ? orderedWts : orderedWts.slice(0, visibleCount);
            const hiddenWtCount = Math.max(0, orderedWts.length - visibleWts.length);
            const showWtForm = worktrees.length === 0 || showCreateWorktree;
            return (
              <div className="space-y-3.5 text-xs">
                {worktrees.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCreateWorktree((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer ${
                        showCreateWorktree
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.automation.createWorktree}</span>
                    </button>
                    <div className="flex items-center gap-2">
                      {activeSession?.worktree_id && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUnbindCurrent()}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer shrink-0"
                        >
                          <span>{t.inspector.unbindWorktree}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleGcWorktrees()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>{t.automation.gcBtn}</span>
                      </button>
                    </div>
                  </div>
                )}

                {showWtForm && (
                  <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                    <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={baseBranch}
                        onChange={(e) => setBaseBranch(e.target.value)}
                        placeholder={t.automation.baseBranchPlaceholder}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                      />
                      <input
                        type="text"
                        value={branchName}
                        onChange={(e) => setBranchName(e.target.value)}
                        placeholder={t.automation.branchNamePlaceholder}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCreateAndBindWorktree()}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
                      >
                        <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>{t.automation.createWorktree}</span>
                      </button>

                      {worktrees.length === 0 && (
                        <div className="flex items-center gap-2">
                          {activeSession?.worktree_id && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleUnbindCurrent()}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer shrink-0"
                            >
                              <span>{t.inspector.unbindWorktree}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleGcWorktrees()}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>{t.automation.gcBtn}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {actionNotice && (
                  <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] text-[var(--status-ok)]">
                    {actionNotice}
                  </div>
                )}

                {worktrees.length === 0 ? (
                  <div className="py-10 text-center text-[var(--fg-muted)]">
                    {t.automation.noWorktrees}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {visibleWts.map((wt) => {
                      const isBound = activeSession?.worktree_id === wt.id;
                      return (
                        <div
                          key={wt.id}
                          className={`p-3.5 rounded-[var(--radius-md)] border bg-[var(--bg-canvas)] space-y-2 ${
                            isBound ? 'border-[var(--status-info)]' : 'border-[var(--border-subtle)]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-semibold omni-mono text-[var(--accent)] truncate">
                                {wt.branchName}
                              </span>
                              {isBound && (
                                <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] text-[10px] font-medium">
                                  {t.automation.boundBadge}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 tabular-nums shrink-0">
                              {wt.linkedNodeModules && (
                                <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] text-[10px]">
                                  deps ({wt.linkType ?? 'link'})
                                </span>
                              )}
                              {wt.diskUsageBytes !== undefined && wt.diskUsageBytes > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] text-[var(--fg-muted)]">
                                  {formatBytes(wt.diskUsageBytes)}
                                </span>
                              )}
                            </div>
                          </div>

                          <div
                            className="text-[11px] omni-mono text-[var(--fg-muted)] truncate"
                            title={wt.worktreePath}
                          >
                            {compactPath(wt.worktreePath)}
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                            {!isBound && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleBindExisting(wt.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer"
                              >
                                <GitBranch className="w-3 h-3" strokeWidth={1.5} />
                                <span>{t.automation.bindSessionBtn}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleMergeWorktree(wt.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--status-ok)]/50 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)] hover:opacity-90 cursor-pointer"
                            >
                              <GitMerge className="w-3 h-3" strokeWidth={1.5} />
                              <span>{t.automation.mergeToBaseBtn}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              title={
                                locale === 'en'
                                  ? 'Removes this worktree directory and uncommitted changes'
                                  : '移除将删除该隔离目录及未合并变更'
                              }
                              onClick={() => void handleRemoveWorktree(wt.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--status-danger)] hover:border-[var(--status-danger)] cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                              <span>{t.automation.deleteWorktreeBtn}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {(hiddenWtCount > 0 || (showAllWorktrees && orderedWts.length > visibleCount)) && (
                      <button
                        type="button"
                        onClick={() => setShowAllWorktrees((v) => !v)}
                        className="w-full py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                      >
                        {showAllWorktrees
                          ? locale === 'en'
                            ? 'Show less'
                            : '收起'
                          : `+${hiddenWtCount} ${locale === 'en' ? 'more' : '更多'}`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* 2. Extensions */}
          {tab === 'extensions' && (
            <div className="space-y-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReloadExtensions()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                  <span>{t.automation.reloadExtensionsBtn}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleGuide()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5 text-[var(--status-info)]" strokeWidth={1.5} />
                  <span>{t.automation.extensionsGuideBtn}</span>
                </button>
              </div>

              {reloadStatus && (
                <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]">
                  {reloadStatus}
                </div>
              )}

              {guideOpen && (
                <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] max-h-80 overflow-y-auto">
                  <MemoMarkdown content={guideMd || t.common.loading} />
                </div>
              )}

              {extensions.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">
                  {t.automation.noExtensions}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {extensions.map((ext) => {
                    const allTags = [
                      ...ext.toolsRegistered.map((name) => ({ kind: 'tool' as const, name })),
                      ...ext.hooksRegistered.map((name) => ({ kind: 'hook' as const, name })),
                    ];
                    const tagsExpanded = Boolean(expandedExtTags[ext.id]);
                    const visibleTags = tagsExpanded ? allTags : allTags.slice(0, VISIBLE_EXT_TAGS);
                    return (
                      <div
                        key={ext.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold truncate">{ext.name}</span>
                            {ext.version && (
                              <span className="text-[11px] omni-mono text-[var(--fg-muted)]">
                                v{ext.version}
                              </span>
                            )}
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              ext.error
                                ? 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                                : 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                            }`}
                          >
                            {ext.error ? t.common.failed : t.common.enabled}
                          </span>
                        </div>
                        {ext.description && (
                          <p className="text-[var(--fg-muted)] truncate" title={ext.description}>
                            {ext.description}
                          </p>
                        )}
                        <div
                          className="text-[11px] omni-mono text-[var(--fg-muted)] truncate"
                          title={ext.filePath}
                        >
                          {compactPath(ext.filePath)}
                        </div>
                        {ext.error && (
                          <div className="text-[11px] text-[var(--status-danger)] omni-mono">
                            {ext.error}
                          </div>
                        )}
                        {allTags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {visibleTags.map((tag) => (
                              <span
                                key={`${tag.kind}:${tag.name}`}
                                className={
                                  tag.kind === 'tool'
                                    ? 'px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] omni-mono text-[10px]'
                                    : 'px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] omni-mono text-[10px] text-[var(--status-info)]'
                                }
                              >
                                {tag.kind}:{tag.name}
                              </span>
                            ))}
                            {allTags.length > VISIBLE_EXT_TAGS && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedExtTags((prev) => ({
                                    ...prev,
                                    [ext.id]: !tagsExpanded,
                                  }))
                                }
                                className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] text-[10px] cursor-pointer"
                              >
                                {tagsExpanded
                                  ? locale === 'en'
                                    ? 'Less'
                                    : '收起'
                                  : `+${allTags.length - VISIBLE_EXT_TAGS}`}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 3. Trigger Hooks */}
          {tab === 'hooks' && (() => {
            const enabledHooks = hooks.filter((h) => h.enabled);
            const disabledHooks = hooks.filter((h) => !h.enabled);
            const visibleHooks = showDisabledHooks
              ? [...enabledHooks, ...disabledHooks]
              : enabledHooks;
            const showHookForm = hooks.length === 0 || showAddHook;
            return (
              <div className="space-y-3.5 text-xs">
                {hooks.length > 0 && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setShowAddHook((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer ${
                        showAddHook
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.automation.addHookBtn}</span>
                    </button>
                  </div>
                )}

                {showHookForm && (
                  <form
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                    }}
                    onSubmit={(e) => void handleAddHook(e)}
                    className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                  >
                    <div className="font-semibold text-[var(--fg-primary)]">
                      {t.automation.addHookBtn}
                    </div>
                    <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={newHookName}
                        onChange={(e) => setNewHookName(e.target.value)}
                        placeholder={locale === 'en' ? 'Name' : '规则名'}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      />
                      <select
                        value={newHookLayer}
                        onChange={(e) => setNewHookLayer(e.target.value as HookLayer)}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="PreToolUse">PreToolUse</option>
                        <option value="PostToolUse">PostToolUse</option>
                        <option value="TurnEnd">TurnEnd</option>
                      </select>
                      <input
                        type="text"
                        value={newHookMatcher}
                        onChange={(e) => setNewHookMatcher(e.target.value)}
                        placeholder={locale === 'en' ? 'Matcher' : '匹配工具'}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                      />
                      <select
                        value={newHookType}
                        onChange={(e) => setNewHookType(e.target.value as HookDefinition['type'])}
                        className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="shell">shell</option>
                        <option value="http">http</option>
                        <option value="builtin">builtin</option>
                        <option value="script">script</option>
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newHookTarget}
                        onChange={(e) => setNewHookTarget(e.target.value)}
                        placeholder={locale === 'en' ? 'Target' : '执行目标'}
                        className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="submit"
                        disabled={busy || !newHookName.trim() || !newHookTarget.trim()}
                        className={`px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                      >
                        {t.automation.saveHooksBtn}
                      </button>
                    </div>
                  </form>
                )}

                {hooks.length === 0 ? (
                  <div className="py-8 text-center text-[var(--fg-muted)]">{t.common.empty}</div>
                ) : (
                  <div className="space-y-2.5">
                    {visibleHooks.map((h) => (
                      <div
                        key={h.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold">{h.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] omni-mono">
                              {h.layer}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                              {h.type}
                            </span>
                            {h.matcher && (
                              <span className="text-[11px] omni-mono text-[var(--fg-muted)]">
                                /{h.matcher}/
                              </span>
                            )}
                          </div>
                          <div
                            className="text-[11px] omni-mono text-[var(--fg-muted)] truncate"
                            title={h.target}
                          >
                            {h.target}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleToggleHook(h.id)}
                            className={`px-2 py-1 rounded-[var(--radius-sm)] border text-[11px] cursor-pointer ${
                              h.enabled
                                ? 'border-[var(--status-ok)] text-[var(--status-ok)]'
                                : 'border-[var(--border-subtle)] text-[var(--fg-muted)]'
                            }`}
                          >
                            {h.enabled ? t.common.enabled : t.common.disabled}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteHook(h.id)}
                            aria-label={`${t.common.delete} ${h.name}`}
                            className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>
                    ))}

                    {disabledHooks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowDisabledHooks((v) => !v)}
                        className="w-full py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                      >
                        {showDisabledHooks
                          ? locale === 'en'
                            ? 'Hide disabled'
                            : '收起已停用'
                          : `+${disabledHooks.length} ${locale === 'en' ? 'disabled' : '已停用'}`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* 4. YAML Workflows */}
          {tab === 'recipes' && (() => {
            const activeRuns = runs.filter(
              (r) => r.status === 'running' || r.status === 'waiting_approval' || r.status === 'queued',
            );
            const otherRuns = runs.filter(
              (r) => r.status !== 'running' && r.status !== 'waiting_approval' && r.status !== 'queued',
            );
            const orderedRuns = [...activeRuns, ...otherRuns];
            const minVisible = Math.max(VISIBLE_HISTORY_RUNS, activeRuns.length);
            const visibleRuns = showAllRuns ? orderedRuns : orderedRuns.slice(0, minVisible);
            const hiddenRunCount = Math.max(0, orderedRuns.length - visibleRuns.length);
            return (
              <div className="space-y-3.5 text-xs">
                {recipes.length === 0 ? (
                  <div className="py-10 text-center text-[var(--fg-muted)]">
                    {t.automation.noRecipes}
                  </div>
                ) : (
                  recipes.map((r) => {
                    const paramEntries = r.parameters ? Object.entries(r.parameters) : [];
                    return (
                      <div
                        key={r.id}
                        data-testid={`recipe-card-${r.id}`}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-sm">{r.name}</span>
                              <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                                v{r.version ?? '1'}
                              </span>
                            </div>
                            {r.description && (
                              <div
                                className="text-[11px] text-[var(--fg-muted)] truncate"
                                title={r.description}
                              >
                                {r.description}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            data-testid={`run-recipe-${r.id}`}
                            disabled={busy}
                            onClick={() => void handleRunRecipe(r)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
                          >
                            <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                            <span>
                              {t.automation.runRecipeBtn}
                              {r.steps.length > 0 ? ` (${r.steps.length})` : ''}
                            </span>
                          </button>
                        </div>

                        {paramEntries.length > 0 && (
                          <details
                            open={paramEntries.some(([, spec]) => Boolean(spec.required))}
                            className="text-[11px]"
                          >
                            <summary className="cursor-pointer text-[var(--fg-muted)] select-none">
                              {locale === 'en'
                                ? `Parameters (${paramEntries.length})`
                                : `参数 (${paramEntries.length})`}
                            </summary>
                            <div className="mt-2 grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                              {paramEntries.map(([pKey, spec]) => (
                                <label key={pKey} className="space-y-1">
                                  <span className="text-[11px] omni-mono text-[var(--fg-muted)] block">
                                    {pKey}
                                    {spec.required ? ' *' : ''}
                                  </span>
                                  <input
                                    type="text"
                                    data-testid={`recipe-param-${r.id}-${pKey}`}
                                    value={recipeParams[r.id]?.[pKey] ?? ''}
                                    onChange={(e) =>
                                      setRecipeParams((prev) => ({
                                        ...prev,
                                        [r.id]: { ...(prev[r.id] ?? {}), [pKey]: e.target.value },
                                      }))
                                    }
                                    placeholder={
                                      spec.default !== undefined ? String(spec.default) : pKey
                                    }
                                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                                  />
                                </label>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    );
                  })
                )}

                {recipeResult && (
                  <div
                    data-testid="recipe-latest-result"
                    className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                      <span
                        className="omni-mono"
                        title={recipeResult.runId ?? recipeResult.recipeId}
                      >
                        {recipeResult.recipeId}
                        {recipeResult.runId ? ` · ${shortId(recipeResult.runId)}` : ''}
                      </span>
                      <span
                        data-testid="recipe-result-status"
                        className={`inline-flex items-center gap-1 ${
                          recipeResult.ok ? 'text-[var(--status-ok)]' : 'text-[var(--status-danger)]'
                        }`}
                      >
                        {recipeResult.ok ? (
                          <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                        ) : (
                          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>
                          {recipeResult.status ?? (recipeResult.ok ? t.common.done : t.common.failed)}
                        </span>
                      </span>
                    </div>
                    {recipeResult.error && (
                      <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)] omni-mono text-[11px] break-all">
                        {recipeResult.error}
                      </div>
                    )}
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {recipeResult.steps.map((st) => (
                        <div
                          key={st.stepId}
                          data-testid={`recipe-result-step-${st.stepId}`}
                          className="py-2 first:pt-0 last:pb-0 space-y-1.5"
                        >
                          <div className="flex flex-wrap justify-between gap-2 tabular-nums">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="omni-mono font-medium">{st.stepId}</span>
                              {st.modelRole && (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] omni-mono">
                                  {st.modelRole}
                                </span>
                              )}
                              {st.modelId && (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                                  {st.modelId}
                                </span>
                              )}
                            </div>
                            <span
                              className={`inline-flex items-center gap-1.5 shrink-0 ${
                                st.ok ? 'text-[var(--status-ok)]' : 'text-[var(--status-danger)]'
                              }`}
                            >
                              {((st.promptTokens ?? 0) > 0 || (st.completionTokens ?? 0) > 0) && (
                                <span className="text-[10px] text-[var(--fg-muted)] omni-mono">
                                  {st.promptTokens ?? 0}+{st.completionTokens ?? 0} tok
                                  {st.microUsd !== undefined
                                    ? ` · $${(st.microUsd / 1_000_000).toFixed(6)}`
                                    : ''}
                                </span>
                              )}
                              {st.ok ? (
                                <Check className="w-3 h-3" strokeWidth={1.5} />
                              ) : (
                                <X className="w-3 h-3" strokeWidth={1.5} />
                              )}
                              <span>{st.durationMs}ms</span>
                            </span>
                          </div>
                          <pre className="omni-mono text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap break-words m-0">
                            {st.error ||
                              (st.outputData !== undefined
                                ? JSON.stringify(st.outputData, null, 2)
                                : st.output)}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Durable Run History & Verifiable Step Detail */}
                <div
                  data-testid="durable-runs-section"
                  className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--fg-primary)]">
                      {t.automation.runHistoryHeading}
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadAll()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
                      <span>{t.common.refresh}</span>
                    </button>
                  </div>

                  {replayNotice && (
                    <div
                      data-testid="offline-replay-notice"
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-ok)] text-[var(--status-ok)] text-[11px]"
                    >
                      {replayNotice}
                    </div>
                  )}

                  {runs.length === 0 ? (
                    <div className="py-4 text-center text-[var(--fg-muted)]">
                      {t.automation.noRuns}
                    </div>
                  ) : (
                    <div className="space-y-1.5" data-testid="durable-runs-list">
                      {visibleRuns.map((run) => {
                        const isSelected = selectedRunDetail?.run.run_id === run.run_id;
                        return (
                          <button
                            key={run.run_id}
                            type="button"
                            data-testid={`durable-run-item-${run.run_id}`}
                            title={run.run_id}
                            onClick={() => void handleInspectRun(run.run_id)}
                            className={`w-full flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] text-left cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="omni-mono font-medium truncate text-[var(--fg-primary)]">
                                {run.recipe_id || run.kind}
                              </span>
                              <span className="text-[10px] omni-mono text-[var(--fg-muted)] truncate">
                                {shortId(run.run_id)}
                              </span>
                            </div>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] omni-mono shrink-0 ${
                                run.status === 'succeeded'
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                                  : run.status === 'failed' || run.status === 'needs_reconcile'
                                    ? 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                                    : 'bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                              }`}
                            >
                              {run.status}
                            </span>
                          </button>
                        );
                      })}
                      {(hiddenRunCount > 0 || (showAllRuns && orderedRuns.length > minVisible)) && (
                        <button
                          type="button"
                          onClick={() => setShowAllRuns((v) => !v)}
                          className="w-full py-1 text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                        >
                          {showAllRuns
                            ? locale === 'en'
                              ? 'Show less'
                              : '收起'
                            : `+${hiddenRunCount} ${locale === 'en' ? 'older' : '更早记录'}`}
                        </button>
                      )}
                    </div>
                  )}

                  {selectedRunDetail && (
                    <div
                      data-testid="durable-run-detail"
                      className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div
                          className="omni-mono text-[11px] font-semibold"
                          title={selectedRunDetail.run.run_id}
                        >
                          {shortId(selectedRunDetail.run.run_id)} · {selectedRunDetail.run.status}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(selectedRunDetail.run.status === 'waiting_approval' ||
                            selectedRunDetail.run.status === 'queued') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleResumeRun(selectedRunDetail.run.run_id)}
                              className={`px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                            >
                              {t.automation.resumeRunBtn}
                            </button>
                          )}
                          {(selectedRunDetail.run.status === 'running' ||
                            selectedRunDetail.run.status === 'waiting_approval') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleCancelRun(selectedRunDetail.run.run_id)}
                              className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)] text-[var(--status-danger)] text-[11px] cursor-pointer"
                            >
                              {t.automation.cancelRunBtn}
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="replay-run-btn"
                            disabled={busy}
                            onClick={() => void handleReplayRun(selectedRunDetail.run.run_id)}
                            className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] hover:border-[var(--accent)] cursor-pointer"
                          >
                            {t.automation.replayOfflineBtn}
                          </button>
                        </div>
                      </div>

                      <div className="divide-y divide-[var(--border-subtle)]">
                        {selectedRunDetail.steps.map((step) => (
                          <div
                            key={`${step.step_id}-${step.attempt}`}
                            data-testid={`durable-run-step-${step.step_id}`}
                            className="py-2 first:pt-0 last:pb-0 space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                              <span className="omni-mono font-medium">
                                {step.step_id} · {step.status}
                              </span>
                              <span className="text-[10px] omni-mono text-[var(--fg-muted)]">
                                {t.automation.stepModelLabel}:{' '}
                                {step.model_role ? `${step.model_role}/` : ''}
                                {step.model_id ?? step.kind}
                                {(step.prompt_tokens > 0 || step.completion_tokens > 0) && (
                                  <>
                                    {' · '}
                                    {t.automation.stepTokensLabel}: {step.prompt_tokens}+
                                    {step.completion_tokens} tok ($
                                    {(step.micro_usd / 1_000_000).toFixed(6)})
                                  </>
                                )}
                              </span>
                            </div>
                            {(step.output_data_json || step.output_text || step.error_message) && (
                              <pre className="omni-mono text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap break-words m-0">
                                {step.error_message || step.output_data_json || step.output_text}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 5. Batch Scripts */}
          {tab === 'script' && (
            <div className="space-y-3.5 text-xs">
              <textarea
                rows={9}
                value={scriptCode}
                onChange={(e) => setScriptCode(e.target.value)}
                className="w-full p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-xs text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <details className="text-[11px] text-[var(--fg-muted)]">
                  <summary className="cursor-pointer select-none">
                    {locale === 'en' ? 'Advanced' : '高级'}
                  </summary>
                  <label className="mt-1.5 inline-flex items-center gap-2">
                    <span>{locale === 'en' ? 'Timeout (ms)' : '超时 (ms)'}</span>
                    <input
                      type="number"
                      min={500}
                      max={30000}
                      step={500}
                      value={scriptTimeoutMs}
                      onChange={(e) => setScriptTimeoutMs(Number(e.target.value))}
                      className="w-24 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono tabular-nums focus:outline-none focus:border-[var(--accent)]"
                    />
                  </label>
                </details>

                <button
                  type="button"
                  disabled={busy || !scriptCode.trim()}
                  onClick={() => void handleRunScript()}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                >
                  <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                  <span>{busy ? t.common.running : t.automation.runScriptBtn}</span>
                </button>
              </div>

              {scriptResult && (
                <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        scriptResult.ok ? 'text-[var(--status-ok)]' : 'text-[var(--status-danger)]'
                      }`}
                    >
                      {scriptResult.ok ? (
                        <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                      ) : (
                        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>{t.automation.scriptOutputLabel}</span>
                    </span>
                    <span className="text-[var(--fg-muted)]">
                      {scriptResult.durationMs}ms
                      {scriptResult.toolCallsCount > 0 ? ` · ${scriptResult.toolCallsCount} ops` : ''}
                    </span>
                  </div>
                  {scriptResult.error && (
                    <pre className="p-2.5 rounded bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)] omni-mono whitespace-pre-wrap m-0">
                      {scriptResult.error}
                    </pre>
                  )}
                  {scriptResult.logs.length > 0 && (
                    <pre className="p-2.5 rounded bg-[var(--bg-surface)] omni-mono text-[var(--fg-muted)] whitespace-pre-wrap m-0">
                      {scriptResult.logs.join('\n')}
                    </pre>
                  )}
                  {scriptResult.result !== undefined && (
                    <pre className="p-2.5 rounded bg-[var(--bg-surface)] omni-mono text-[var(--fg-primary)] whitespace-pre-wrap m-0">
                      {JSON.stringify(scriptResult.result, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 6. Local Schedules */}
          {tab === 'schedules' && (
            <SchedulesPanel
              spaceId={activeSpaceId}
              sessionId={activeSessionId}
              recipes={recipes}
              refreshSignal={refreshSignal}
              onInboxChanged={onInboxChanged}
            />
          )}

          {/* 7. Read-Only Swarm */}
          {tab === 'swarm' && (
            <SwarmPanel
              limits={swarmLimits}
              spaceId={activeSpaceId}
              sessionId={activeSessionId}
              refreshSignal={refreshSignal}
              onPatchApplied={onSessionWorktreeChanged}
            />
          )}
        </div>
      </div>
    </div>
  );
};
