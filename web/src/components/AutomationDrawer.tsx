import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Code2,
  FileCode2,
  GitBranch,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import type {
  ExtensionSummary,
  HookDefinition,
  HookLayer,
  RecipeRunResult,
  RecipeSummary,
  ScriptRunResult,
  WorktreeInfo,
} from '../../../src/types';
import { api } from '../lib/api';
import { MemoMarkdown } from './MemoMarkdown';

export interface AutomationDrawerProps {
  open: boolean;
  activeSessionId: string;
  onClose: () => void;
  refreshSignal?: number;
}

type AutomationTab = 'worktrees' | 'extensions' | 'hooks' | 'recipes' | 'script';

const SAMPLE_SCRIPT = `// 无网隔离 node:vm 沙箱批处理示例 (Script Mode)
// 禁止 fetch / fs / process / require；仅允许调用 tools.*
const files = await tools.read_file({ path: "package.json", startLine: 1, endLine: 20 });
console.log("Loaded package.json snippet:", files.slice(0, 120));
return { ok: true, previewLength: files.length };`;

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AutomationDrawer: React.FC<AutomationDrawerProps> = ({
  open,
  activeSessionId,
  onClose,
  refreshSignal = 0,
}) => {
  const [tab, setTab] = useState<AutomationTab>('worktrees');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Worktrees
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [baseBranch, setBaseBranch] = useState('');
  const [gcSummary, setGcSummary] = useState<string | null>(null);

  // Extensions
  const [extensions, setExtensions] = useState<ExtensionSummary[]>([]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideMd, setGuideMd] = useState('');
  const [reloadStatus, setReloadStatus] = useState<string | null>(null);

  // Hooks
  const [hooks, setHooks] = useState<HookDefinition[]>([]);
  const [newHookName, setNewHookName] = useState('');
  const [newHookLayer, setNewHookLayer] = useState<HookLayer>('PreToolUse');
  const [newHookMatcher, setNewHookMatcher] = useState('run_shell');
  const [newHookType, setNewHookType] = useState<HookDefinition['type']>('shell');
  const [newHookTarget, setNewHookTarget] = useState('');

  // Recipes
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [recipeParams, setRecipeParams] = useState<Record<string, Record<string, string>>>({});
  const [recipeResult, setRecipeResult] = useState<RecipeRunResult | null>(null);

  // Script Mode
  const [scriptCode, setScriptCode] = useState(SAMPLE_SCRIPT);
  const [scriptTimeoutMs, setScriptTimeoutMs] = useState(5000);
  const [scriptResult, setScriptResult] = useState<ScriptRunResult | null>(null);

  const loadAll = async () => {
    setError(null);
    const [wtRes, extRes, hookRes, recRes] = await Promise.allSettled([
      api.listWorktrees(),
      api.listExtensions(),
      api.listHooks(),
      api.listRecipes(),
    ]);
    if (wtRes.status === 'fulfilled') setWorktrees(wtRes.value);
    if (extRes.status === 'fulfilled') setExtensions(extRes.value);
    if (hookRes.status === 'fulfilled') setHooks(hookRes.value);
    if (recRes.status === 'fulfilled') {
      setRecipes(recRes.value);
      setRecipeParams((prev) => {
        const next = { ...prev };
        for (const r of recRes.value) {
          if (!next[r.id]) {
            const defaults: Record<string, string> = {};
            for (const [k, spec] of Object.entries(r.parameters ?? {})) {
              defaults[k] = spec.default ?? '';
            }
            next[r.id] = defaults;
          }
        }
        return next;
      });
    }
  };

  useEffect(() => {
    if (open) {
      void loadAll();
    }
  }, [open, refreshSignal]);

  if (!open) return null;

  const handleCreateWorktree = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createWorktree({
        sessionId: activeSessionId,
        baseBranch: baseBranch.trim() || undefined,
      });
      setWorktrees((prev) => [created, ...prev.filter((w) => w.id !== created.id)]);
      setBaseBranch('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGcWorktrees = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.gcWorktrees({});
      setGcSummary(`已回收 ${res.prunedIds.length} 个过期 Worktree`);
      if (res.remaining) setWorktrees(res.remaining);
      else await loadAll();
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
      setReloadStatus(`已热重载 ${res.extensions.length} 个扩展（无需重启 Daemon）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleGuide = async () => {
    if (!guideOpen && !guideMd) {
      try {
        const md = await api.getExtensionGuide();
        setGuideMd(md);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    setGuideOpen((v) => !v);
  };

  const handleAddHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHookName.trim() || !newHookTarget.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const nextHooks: HookDefinition[] = [
        ...hooks,
        {
          id: `hook_${Date.now().toString(36)}`,
          name: newHookName.trim(),
          layer: newHookLayer,
          matcher: newHookMatcher.trim() || undefined,
          type: newHookType,
          target: newHookTarget.trim(),
          enabled: true,
        },
      ];
      const saved = await api.saveHooks(nextHooks);
      setHooks(saved);
      setNewHookName('');
      setNewHookTarget('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHook = async (id: string) => {
    const next = hooks.map((h) => (h.id === id ? { ...h, enabled: !h.enabled } : h));
    setHooks(next);
    try {
      setHooks(await api.saveHooks(next));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteHook = async (id: string) => {
    const next = hooks.filter((h) => h.id !== id);
    setHooks(next);
    try {
      setHooks(await api.saveHooks(next));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunRecipe = async (recipeId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.runRecipe({
        recipeId,
        params: recipeParams[recipeId] ?? {},
        sessionId: activeSessionId,
      });
      setRecipeResult(res);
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

  const TABS: Array<{ id: AutomationTab; label: string; icon: React.ReactNode }> = [
    { id: 'worktrees', label: 'Worktrees', icon: <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'extensions', label: '扩展 /reload', icon: <FileCode2 className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'hooks', label: '3层 Hooks', icon: <Shield className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'recipes', label: 'YAML Recipes', icon: <Workflow className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'script', label: 'Script Mode', icon: <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Phase 2 隔离、自进化扩展与确定性自动化中心"
    >
      <div className="w-full max-w-3xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] text-[var(--fg-primary)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Zap className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                自动化与自进化内核 (Worktrees · /reload · Hooks · Recipes · Script)
              </h2>
              <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                Phase 2 并发隔离、进程内热重载扩展与无网沙箱批处理
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭自动化中心"
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap gap-1.5 shrink-0">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
                tab === t.id
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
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
          {tab === 'worktrees' && (
            <div className="space-y-3.5 text-xs">
              <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder="可选基准分支 (默认当前 HEAD)"
                    className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCreateWorktree}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>惰性创建隔离 Worktree</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleGcWorktrees}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>配额 GC 清理</span>
                </button>
              </div>

              {gcSummary && (
                <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] text-[var(--status-ok)]">
                  {gcSummary}
                </div>
              )}

              {worktrees.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">
                  尚无隔离 Git Worktree。多任务并行写码时可按需创建，自动零拷贝共享{' '}
                  <code className="omni-mono">node_modules</code>。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {worktrees.map((wt) => (
                    <div
                      key={wt.id}
                      className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold omni-mono text-[var(--accent)]">
                          {wt.branchName}
                        </span>
                        <div className="flex items-center gap-1.5 tabular-nums">
                          {wt.linkedNodeModules && (
                            <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] text-[10px]">
                              node_modules ({wt.linkType ?? 'link'})
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px]">
                            {formatBytes(wt.diskUsageBytes)}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px]">
                            {wt.status}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] omni-mono text-[var(--fg-muted)] break-all">
                        {wt.worktreePath}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2. Extensions + /reload + Guide */}
          {tab === 'extensions' && (
            <div className="space-y-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleReloadExtensions}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                  <span>一键 /reload 热重载 TS 扩展</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleGuide}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5 text-[var(--status-info)]" strokeWidth={1.5} />
                  <span>{guideOpen ? '收起扩展开发指南' : '查看 SDK 指南 (EXTENSION_API.md)'}</span>
                </button>
              </div>

              {reloadStatus && (
                <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]">
                  {reloadStatus}
                </div>
              )}

              {guideOpen && (
                <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] max-h-80 overflow-y-auto">
                  <MemoMarkdown content={guideMd || 'Loading guide...'} />
                </div>
              )}

              {extensions.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">
                  未发现已加载的进程内 TS/JS 扩展。将脚本放入{' '}
                  <code className="omni-mono">.omnikernel/extensions/*.ts</code> 后点击{' '}
                  <code className="omni-mono">/reload</code> 即可实时生效。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {extensions.map((ext) => (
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
                          {ext.error ? '加载异常' : '热加载就绪'}
                        </span>
                      </div>
                      {ext.description && (
                        <p className="text-[var(--fg-muted)]">{ext.description}</p>
                      )}
                      <div className="text-[11px] omni-mono text-[var(--fg-muted)] truncate">
                        {ext.filePath}
                      </div>
                      {ext.error && (
                        <div className="text-[11px] text-[var(--status-danger)] omni-mono">
                          {ext.error}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1 pt-1">
                        {ext.toolsRegistered.map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] omni-mono text-[10px]"
                          >
                            tool:{t}
                          </span>
                        ))}
                        {ext.hooksRegistered.map((h) => (
                          <span
                            key={h}
                            className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] omni-mono text-[10px] text-[var(--status-info)]"
                          >
                            hook:{h}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 3. 3-Layer Hooks */}
          {tab === 'hooks' && (
            <div className="space-y-3.5 text-xs">
              <form
                onSubmit={handleAddHook}
                className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
              >
                <div className="font-semibold text-[var(--fg-primary)]">
                  注册确定性生命周期 Hook
                </div>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newHookName}
                    onChange={(e) => setNewHookName(e.target.value)}
                    placeholder="Hook 名称 (如: lint-on-edit)"
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <select
                    value={newHookLayer}
                    onChange={(e) => setNewHookLayer(e.target.value as HookLayer)}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="PreToolUse">PreToolUse (工具前拦截)</option>
                    <option value="PostToolUse">PostToolUse (工具后检验)</option>
                    <option value="TurnEnd">TurnEnd (回合结束钩子)</option>
                  </select>
                  <input
                    type="text"
                    value={newHookMatcher}
                    onChange={(e) => setNewHookMatcher(e.target.value)}
                    placeholder="工具正则 Matcher (如: run_shell|write_file)"
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  />
                  <select
                    value={newHookType}
                    onChange={(e) => setNewHookType(e.target.value as HookDefinition['type'])}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="shell">shell 命令</option>
                    <option value="http">http POST 回调</option>
                    <option value="builtin">builtin 内置</option>
                    <option value="script">script 脚本</option>
                  </select>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newHookTarget}
                    onChange={(e) => setNewHookTarget(e.target.value)}
                    placeholder="命令或 URL (如: npm run typecheck)"
                    className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    disabled={busy || !newHookName.trim() || !newHookTarget.trim()}
                    className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer"
                  >
                    添加 Hook
                  </button>
                </div>
              </form>

              {hooks.length === 0 ? (
                <div className="py-8 text-center text-[var(--fg-muted)]">
                  暂未配置确定性 Hooks（也可通过 <code className="omni-mono">.omnikernel/hooks.json</code> 版本化托管）。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {hooks.map((h) => (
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
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] omni-mono">
                            {h.type}
                          </span>
                          {h.matcher && (
                            <span className="text-[11px] omni-mono text-[var(--fg-muted)]">
                              /{h.matcher}/
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] omni-mono text-[var(--fg-muted)] truncate">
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
                          {h.enabled ? '已启用' : '已停用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteHook(h.id)}
                          aria-label={`删除 Hook ${h.name}`}
                          className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 4. YAML Recipes */}
          {tab === 'recipes' && (
            <div className="space-y-3.5 text-xs">
              {recipes.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">
                  未扫描到 YAML Recipes。在 <code className="omni-mono">.omnikernel/recipes/*.yaml</code>{' '}
                  添加声明式工作流即可在此一键带参执行。
                </div>
              ) : (
                recipes.map((r) => (
                  <div
                    key={r.id}
                    className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm">{r.name}</div>
                        <div className="text-[11px] text-[var(--fg-muted)]">{r.description}</div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRunRecipe(r.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                        <span>执行 Recipe ({r.steps.length} 步)</span>
                      </button>
                    </div>

                    {r.parameters && Object.keys(r.parameters).length > 0 && (
                      <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                        {Object.entries(r.parameters).map(([pKey, spec]) => (
                          <label key={pKey} className="space-y-1">
                            <span className="text-[11px] omni-mono text-[var(--fg-muted)] block">
                              {pKey} {spec.required ? '*' : ''}
                            </span>
                            <input
                              type="text"
                              value={recipeParams[r.id]?.[pKey] ?? ''}
                              onChange={(e) =>
                                setRecipeParams((prev) => ({
                                  ...prev,
                                  [r.id]: { ...(prev[r.id] ?? {}), [pKey]: e.target.value },
                                }))
                              }
                              placeholder={spec.description || spec.default || ''}
                              className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                            />
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}

              {recipeResult && (
                <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                  <div className="flex items-center justify-between font-semibold">
                    <span>执行结果: {recipeResult.recipeId}</span>
                    <span
                      className={`inline-flex items-center gap-1 ${
                        recipeResult.ok ? 'text-[var(--status-ok)]' : 'text-[var(--status-danger)]'
                      }`}
                    >
                      {recipeResult.ok ? (
                        <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                      ) : (
                        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>{recipeResult.ok ? '全部完成' : '存在失败步骤'}</span>
                    </span>
                  </div>
                  {recipeResult.steps.map((st) => (
                    <div
                      key={st.stepId}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-1"
                    >
                      <div className="flex justify-between tabular-nums">
                        <span className="omni-mono font-medium">{st.stepId}</span>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            st.ok ? 'text-[var(--status-ok)]' : 'text-[var(--status-danger)]'
                          }`}
                        >
                          {st.ok ? (
                            <Check className="w-3 h-3" strokeWidth={1.5} />
                          ) : (
                            <X className="w-3 h-3" strokeWidth={1.5} />
                          )}
                          <span>{st.durationMs}ms</span>
                        </span>
                      </div>
                      <pre className="omni-mono text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap m-0">
                        {st.error || st.output}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 5. Script Mode Playground */}
          {tab === 'script' && (
            <div className="space-y-3.5 text-xs">
              <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                <span>
                  在隔离 <code className="omni-mono text-[var(--accent)]">node:vm</code> 沙箱中执行编程式工具编排：零网络、零{' '}
                  <code className="omni-mono">fs/process/require</code>，削减 40% 工具往返 Token。
                </span>
              </div>

              <textarea
                rows={9}
                value={scriptCode}
                onChange={(e) => setScriptCode(e.target.value)}
                className="w-full p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-xs text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-[var(--fg-muted)]">
                  <span>超时 (ms):</span>
                  <input
                    type="number"
                    min={500}
                    max={30000}
                    step={500}
                    value={scriptTimeoutMs}
                    onChange={(e) => setScriptTimeoutMs(Number(e.target.value))}
                    className="w-24 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono tabular-nums focus:outline-none focus:border-[var(--accent)]"
                  />
                </label>

                <button
                  type="button"
                  disabled={busy || !scriptCode.trim()}
                  onClick={handleRunScript}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                  <span>{busy ? '沙箱执行中...' : '运行 Script Mode'}</span>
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
                      <span>{scriptResult.ok ? '沙箱执行成功' : '沙箱拦截 / 执行失败'}</span>
                    </span>
                    <span className="text-[var(--fg-muted)]">
                      {scriptResult.durationMs}ms · {scriptResult.toolCallsCount} tool calls
                    </span>
                  </div>
                  {scriptResult.error && (
                    <pre className="p-2.5 rounded bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)] omni-mono whitespace-pre-wrap m-0">
                      {scriptResult.error}
                    </pre>
                  )}
                  {scriptResult.logs.length > 0 && (
                    <pre className="p-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[var(--fg-muted)] whitespace-pre-wrap m-0">
                      {scriptResult.logs.join('\n')}
                    </pre>
                  )}
                  {scriptResult.result !== undefined && (
                    <pre className="p-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[var(--fg-primary)] whitespace-pre-wrap m-0">
                      {JSON.stringify(scriptResult.result, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
