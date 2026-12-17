import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  Pencil,
  RefreshCw,
  Save,
  Search,
  WrapText,
  X,
} from 'lucide-react';
import type {
  RepoMapResult,
  RepoSymbolEntry,
  WorkspaceFileContent,
  WorkspaceFileEntry,
} from '../../../src/types';
import { api } from '../lib/api';
import { desktopInvoke } from '../lib/login-launch';
import { ChatDisplay } from './ChatViewport';
import { useI18n } from '../lib/i18n';
import {
  detectLanguage,
  SYNTAX_TOKEN_CLASS,
  tokenizeLine,
} from '../lib/syntax-highlight';

export interface FileExplorerPaneProps {
  sessionId: string;
  boundWorktreeId?: string | null;
  boundWorktreePath?: string | null;
  refreshSignal?: number;
  onCiteFile?: (filePath: string) => void;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

export const FileExplorerPane: React.FC<FileExplorerPaneProps> = ({
  sessionId,
  boundWorktreeId,
  boundWorktreePath,
  refreshSignal = 0,
  onCiteFile,
}) => {
  const { locale, t } = useI18n();
  const [viewMode, setViewMode] = useState<'files' | 'symbols'>('files');
  const { fileLocation } = React.useContext(ChatDisplay);
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [dirCache, setDirCache] = useState<Record<string, WorkspaceFileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDir, setLoadingDir] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<string[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [repoMap, setRepoMap] = useState<RepoMapResult | null>(null);
  const [loadingSymbols, setLoadingSymbols] = useState(false);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);

  const [selectedFile, setSelectedFile] = useState<WorkspaceFileContent | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const lineRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const overlayRef = useRef<Record<string, string> | undefined>(undefined);
  const symbolFilteredRef = useRef(false);

  useEffect(() => {
    overlayRef.current = editing && selectedFile ? { [selectedFile.path]: draftContent } : undefined;
  }, [editing, selectedFile, draftContent]);

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!sessionId) return;
      setLoadingDir(dirPath);
      setError(null);
      try {
        const res = await api.listWorkspaceFiles(sessionId, dirPath);
        if (!dirPath) {
          setWorkspaceRoot(res.workspacePath);
        }
        setDirCache((prev) => ({ ...prev, [dirPath]: res.entries }));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDir((cur) => (cur === dirPath ? null : cur));
      }
    },
    [sessionId],
  );

  const loadSymbols = useCallback(
    async (queryText?: string) => {
      if (!sessionId) return;
      setLoadingSymbols(true);
      setError(null);
      try {
        const trimmed = queryText?.trim() || undefined;
        symbolFilteredRef.current = Boolean(trimmed);
        const map = await api.queryRepoMap({
          sessionId,
          query: trimmed,
          maxSymbols: 80,
          tokenBudget: 2400,
          unsavedOverlays: overlayRef.current,
        });
        setRepoMap(map);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingSymbols(false);
      }
    },
    [sessionId],
  );

  const executeSearch = useCallback(
    async (rawQuery: string) => {
      if (!sessionId) return;
      const q = rawQuery.trim();
      if (viewMode === 'symbols') {
        await loadSymbols(q);
        return;
      }
      if (!q) {
        setSearchMatches(null);
        setSearching(false);
        return;
      }
      setSearching(true);
      setError(null);
      try {
        const res = await api.searchWorkspaceFiles(sessionId, q, 40);
        setSearchMatches(res.files.map((f) => f.path));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSearching(false);
      }
    },
    [sessionId, viewMode, loadSymbols],
  );

  useEffect(() => {
    setSelectedFile(null);
    setHighlightedLine(null);
    setEditing(false);
    setExpandedDirs({});
    setDirCache({});
    void loadDirectory('');
  }, [sessionId, boundWorktreePath, refreshSignal, loadDirectory]);

  useEffect(() => {
    if (viewMode !== 'symbols') return;
    void loadSymbols();
  }, [viewMode, refreshSignal, loadSymbols]);

  useEffect(() => {
    if (viewMode !== 'files') {
      setSearchMatches(null);
      setSearching(false);
    }
  }, [viewMode]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const openFilePath = async (filePath: string, targetLine?: number) => {
    if (!sessionId) return;
    setLoadingFile(true);
    setEditing(false);
    setSavedNotice(false);
    setError(null);
    try {
      const content = await api.readWorkspaceFileContent(sessionId, filePath);
      setSelectedFile(content);
      setDraftContent(content.content);
      setHighlightedLine(targetLine ?? null);
      if (targetLine && targetLine > 0) {
        window.setTimeout(() => {
          const row = lineRefs.current.get(targetLine);
          row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 40);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
    }
  };

  const openItem = async (relative: string, directory: boolean, shiftKey: boolean) => {
    const invoke = desktopInvoke();
    if (!invoke || (fileLocation === 'manager') === shiftKey) {
      return directory ? handleToggleDir(relative) : openFilePath(relative);
    }
    // Use only project entries returned by the daemon. Never open or run a file association.
    const parts = relative.split(/[\\/]/);
    if (!workspaceRoot || parts.some(part => !part || part === '..' || part === '.' || part.includes(':'))) {
      setError(locale === 'en' ? 'Invalid project entry' : '项目路径无效');
      return;
    }
    const sep = workspaceRoot.includes('\\') ? '\\' : '/';
    const path = [workspaceRoot.replace(/[\\/]+$/, ''), ...parts].join(sep);
    try { await invoke('plugin:opener|reveal_item_in_dir', { paths: [path] }); }
    catch { setError(locale === 'en' ? 'Cannot locate file' : '无法定位文件'); }
  };

  const handleJumpSymbol = (sym: RepoSymbolEntry) => {
    void openFilePath(sym.filePath, sym.line);
  };

  const handleToggleDir = async (dirPath: string) => {
    const nextOpen = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: nextOpen }));
    if (nextOpen && !dirCache[dirPath]) {
      await loadDirectory(dirPath);
    }
  };

  const handleRefreshAll = async () => {
    if (viewMode === 'symbols') {
      await loadSymbols(searchQuery);
    }
    const openPaths = Object.entries(expandedDirs)
      .filter(([, isOpen]) => isOpen)
      .map(([p]) => p);
    await loadDirectory('');
    for (const p of openPaths) {
      await loadDirectory(p);
    }
    if (selectedFile && !editing) {
      await openFilePath(selectedFile.path, highlightedLine ?? undefined);
    }
  };

  const handleCopy = async () => {
    const text = editing ? draftContent : selectedFile?.content ?? '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleSaveEdit = async () => {
    if (!selectedFile || !sessionId || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.writeWorkspaceFile(sessionId, selectedFile.path, draftContent);
      setSelectedFile({
        ...selectedFile,
        content: draftContent,
        size: draftContent.length,
        truncated: false,
      });
      setEditing(false);
      setSavedNotice(true);
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setSavedNotice(false), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const rootEntries = dirCache[''] ?? [];
  const fileLanguage = useMemo(
    () => (selectedFile ? detectLanguage(selectedFile.path) : 'plain'),
    [selectedFile],
  );
  const fileLines = useMemo(() => {
    if (!selectedFile || selectedFile.binary) return [];
    return selectedFile.content.split(/\r?\n/);
  }, [selectedFile]);

  const workspaceBase =
    workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean).pop() ||
    t.files.rootLabel;

  const renderTreeNodes = (dirPath: string, depth: number): React.ReactNode => {
    const list = dirCache[dirPath] ?? [];
    if (list.length === 0 && loadingDir !== dirPath && depth > 0) {
      return (
        <div
          style={{ paddingLeft: `${12 + depth * 14}px` }}
          className="py-1 text-[11px] text-[var(--fg-muted)] italic"
        >
          {t.files.emptyDir}
        </div>
      );
    }
    return list.map((entry) => {
      if (entry.type === 'dir') {
        const isOpen = Boolean(expandedDirs[entry.path]);
        return (
          <div key={entry.path}>
            <button
              type="button"
              onClick={event => void openItem(entry.path, true, event.shiftKey)}
              style={{ paddingLeft: `${10 + depth * 14}px` }}
              className="w-full pr-2.5 py-1.5 flex items-center gap-1.5 text-xs text-left hover:bg-[var(--bg-hover)] text-[var(--fg-primary)] cursor-pointer transition-colors"
            >
              {isOpen ? (
                <ChevronDown className="w-3 h-3 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
              ) : (
                <ChevronRight className="w-3 h-3 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
              )}
              {isOpen ? (
                <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              ) : (
                <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              )}
              <span className="omni-mono truncate">{entry.name}</span>
            </button>
            {isOpen && renderTreeNodes(entry.path, depth + 1)}
          </div>
        );
      }

      const active = selectedFile?.path === entry.path;
      return (
        <button
          key={entry.path}
          type="button"
          onClick={event => void openItem(entry.path, false, event.shiftKey)}
          style={{ paddingLeft: `${26 + depth * 14}px` }}
          className={`w-full pr-2.5 py-1.5 flex items-center justify-between gap-2 text-xs text-left cursor-pointer transition-colors ${
            active
              ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
              : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <FileCode2
              className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[var(--accent)]' : 'text-[var(--fg-muted)]'}`}
              strokeWidth={1.5}
            />
            <span className="omni-mono truncate">{entry.name}</span>
          </span>
          {entry.size !== undefined && (
            <span className="text-[10px] omni-mono text-[var(--fg-muted)] tabular-nums shrink-0">
              {entry.size < 1024 ? `${entry.size}B` : `${(entry.size / 1024).toFixed(1)}K`}
            </span>
          )}
        </button>
      );
    });
  };

  return (
    <div className="h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Toolbar: Workspace Root + Search + Refresh */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-1.5 text-xs shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <span
              title={workspaceRoot || t.files.rootLabel}
              className="text-[11px] font-medium omni-mono truncate"
            >
              {workspaceBase}
            </span>
            {boundWorktreeId && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--status-info)]/40 bg-[color-mix(in_srgb,var(--status-info)_12%,transparent)] text-[var(--status-info)] text-[10px] shrink-0">
                <GitBranch className="w-2.5 h-2.5" strokeWidth={1.5} />
                <span>{t.common.worktreeTag}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <div className="inline-flex items-center p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px]">
              <button
                type="button"
                data-testid="explorer-mode-files"
                onClick={() => setViewMode('files')}
                className={`px-1.5 py-0.5 rounded-[3px] cursor-pointer transition-colors ${
                  viewMode === 'files'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {locale === 'en' ? 'Files' : '文件'}
              </button>
              <button
                type="button"
                data-testid="explorer-mode-symbols"
                onClick={() => setViewMode('symbols')}
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[3px] cursor-pointer transition-colors ${
                  viewMode === 'symbols'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <Code2 className="w-2.5 h-2.5" strokeWidth={1.5} />
                <span>{locale === 'en' ? 'Symbols' : '符号'}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              title={t.files.refreshFiles}
              aria-label={t.files.refreshFiles}
              className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingDir !== null || loadingSymbols ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-3.5 h-3.5 text-[var(--fg-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.5}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                const next = e.target.value;
                setSearchQuery(next);
                if (!next.trim()) {
                  setSearchMatches(null);
                  if (viewMode === 'symbols' && symbolFilteredRef.current) {
                    void loadSymbols('');
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isImeComposing(e)) {
                  e.preventDefault();
                  void executeSearch(searchQuery);
                }
              }}
              placeholder={
                viewMode === 'symbols'
                  ? locale === 'en'
                    ? 'Search symbols'
                    : '搜索符号'
                  : t.files.searchPlaceholder
              }
              aria-label={
                viewMode === 'symbols'
                  ? locale === 'en'
                    ? 'Search symbols'
                    : '搜索符号'
                  : t.files.searchPlaceholder
              }
              className="w-full h-7 pl-7 pr-6 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchMatches(null);
                  if (viewMode === 'symbols' && symbolFilteredRef.current) {
                    void loadSymbols('');
                  }
                }}
                aria-label={t.common.close}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={searching || loadingSymbols || !searchQuery.trim()}
            onClick={() => void executeSearch(searchQuery)}
            aria-label={locale === 'en' ? 'Search' : '搜索'}
            className="h-7 px-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)] hover:border-[var(--accent)] disabled:text-[var(--fg-muted)] disabled:cursor-default cursor-pointer shrink-0"
          >
            {locale === 'en' ? 'Search' : '搜索'}
          </button>
        </div>
      </div>

      {error && (
        <div className="px-3 py-1.5 text-[11px] text-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-0.5 hover:opacity-80 cursor-pointer shrink-0"
          >
            <X className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* Collapsible Directory Tree, File Search, or Repo Symbol Map */}
      <div className="max-h-[38%] overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 divide-y divide-[var(--border-subtle)]/40 shrink-0">
        {viewMode === 'symbols' ? (
          loadingSymbols && !repoMap ? (
            <div className="px-3 py-4 text-center text-xs text-[var(--fg-muted)]">
              {t.common.loading}
            </div>
          ) : !repoMap || repoMap.symbols.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-[var(--fg-muted)]">
              {locale === 'en' ? 'No symbols' : '暂无符号'}
            </div>
          ) : (
            <div data-testid="repo-symbols-list">
              <div className="px-3 py-1 bg-[var(--bg-elevated)] text-[10px] text-[var(--fg-muted)] flex items-center justify-between gap-2">
                <span className="truncate">
                  {repoMap.symbols.length}/{repoMap.totalSymbolsFound}{' '}
                  {locale === 'en' ? 'symbols' : '个符号'}
                </span>
                <span
                  data-testid="repo-symbols-source-badge"
                  title={repoMap.degradedReason || ''}
                  className={`px-1.5 py-0.5 rounded-[3px] shrink-0 ${
                    repoMap.degraded
                      ? 'bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                      : 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                  }`}
                >
                  {repoMap.degraded
                    ? locale === 'en'
                      ? 'Degraded (regex)'
                      : '降级（正则）'
                    : 'LSP AST'}
                </span>
              </div>
              {repoMap.symbols.map((sym) => {
                const active =
                  selectedFile?.path === sym.filePath && highlightedLine === sym.line;
                return (
                  <button
                    key={`${sym.filePath}:${sym.line}:${sym.name}`}
                    type="button"
                    data-testid="repo-symbol-item"
                    onClick={() => handleJumpSymbol(sym)}
                    className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-left cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                        : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="px-1 py-0.2 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[9px] omni-mono text-[var(--fg-muted)] shrink-0">
                          {sym.kind}
                        </span>
                        <span className="omni-mono truncate">{sym.disambiguatedLabel || sym.name}</span>
                        {sym.unsavedOverlay && (
                          <span className="text-[9px] text-[var(--status-warn)] shrink-0">
                            {locale === 'en' ? 'unsaved' : '未保存'}
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[10px] omni-mono text-[var(--fg-muted)] truncate mt-0.5"
                        title={`${sym.filePath}:${sym.line}`}
                      >
                        {sym.filePath}:{sym.line}
                      </div>
                    </div>
                    {sym.referenceCount !== undefined && sym.referenceCount > 0 && (
                      <span className="text-[10px] omni-mono text-[var(--fg-muted)] tabular-nums shrink-0">
                        {sym.referenceCount} {locale === 'en' ? 'refs' : '引用'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )
        ) : searchMatches !== null ? (
          searching ? (
            <div className="px-3 py-4 text-center text-xs text-[var(--fg-muted)]">
              {t.common.loading}
            </div>
          ) : searchMatches.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-[var(--fg-muted)]">
              {t.files.emptyDir}
            </div>
          ) : (
            searchMatches.map((relPath) => {
              const active = selectedFile?.path === relPath;
              return (
                <button
                  key={relPath}
                  type="button"
                  onClick={event => void openItem(relPath, false, event.shiftKey)}
                  className={`w-full px-3 py-1.5 flex items-center gap-2 text-xs text-left cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                      : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
                  <span className="omni-mono truncate">{relPath}</span>
                </button>
              );
            })
          )
        ) : rootEntries.length === 0 && loadingDir !== '' ? (
          <div className="px-3 py-5 text-center text-xs text-[var(--fg-muted)]">
            {t.files.emptyDir}
          </div>
        ) : (
          renderTreeNodes('', 0)
        )}
      </div>

      {/* Bottom Code Viewer & Editor */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
        {loadingFile ? (
          <div className="p-6 text-center text-xs text-[var(--fg-muted)]">{t.common.loading}</div>
        ) : !selectedFile ? (
          <div className="flex-1 flex items-center justify-center p-6 text-center text-xs text-[var(--fg-muted)]">
            {t.files.selectPrompt}
          </div>
        ) : selectedFile.binary ? (
          <div className="p-6 text-center text-xs text-[var(--fg-muted)]">
            <p className="omni-mono font-medium text-[var(--fg-primary)] mb-1">
              {selectedFile.path}
            </p>
            <p>{t.files.binaryNotice}</p>
          </div>
        ) : (
          <>
            <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-nowrap items-center justify-between gap-2 text-[11px] shrink-0 overflow-x-auto">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  title={selectedFile.path}
                  className="omni-mono font-medium text-[var(--fg-primary)] truncate"
                >
                  {selectedFile.path}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] omni-mono text-[var(--fg-muted)] shrink-0">
                  {fileLanguage}
                </span>
                <span className="omni-mono text-[var(--fg-muted)] tabular-nums shrink-0 hidden min-[420px]:inline">
                  {fileLines.length} {t.files.linesLabel}
                </span>
                {savedNotice && (
                  <span
                    data-testid="file-saved-badge"
                    className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)] text-[10px] font-medium shrink-0"
                  >
                    {t.files.savedBadge}
                  </span>
                )}
              </div>

              <div className="flex flex-nowrap items-center gap-1 shrink-0">
                {onCiteFile && (
                  <button
                    type="button"
                    onClick={() => onCiteFile(selectedFile.path)}
                    title={t.files.citeBtn}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[var(--accent)] hover:bg-[var(--bg-hover)] text-[10px] cursor-pointer whitespace-nowrap"
                  >
                    <AtSign className="w-3 h-3" strokeWidth={1.5} />
                    <span>{t.files.citeBtn.replace(/^@/, '')}</span>
                  </button>
                )}

                {!editing && (
                  <button
                    type="button"
                    onClick={() => setWrapLines((v) => !v)}
                    aria-pressed={wrapLines}
                    title={t.files.wrapToggle}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[10px] cursor-pointer whitespace-nowrap ${
                      wrapLines
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                        : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <WrapText className="w-3 h-3" strokeWidth={1.5} />
                    <span>{t.files.wrapToggle}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] text-[10px] cursor-pointer whitespace-nowrap"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-[var(--status-ok)]" strokeWidth={1.5} />
                  ) : (
                    <Copy className="w-3 h-3" strokeWidth={1.5} />
                  )}
                  <span>{copied ? t.files.copiedBtn : t.files.copyBtn}</span>
                </button>

                {editing ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(false);
                        setDraftContent(selectedFile.content);
                      }}
                      className="px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] text-[10px] cursor-pointer whitespace-nowrap"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      data-testid="file-save-btn"
                      onClick={() => void handleSaveEdit()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-[10px] disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 cursor-pointer whitespace-nowrap"
                    >
                      <Save className="w-3 h-3" strokeWidth={1.5} />
                      <span>{t.files.saveFileBtn}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="file-edit-btn"
                    onClick={() => {
                      setDraftContent(selectedFile.content);
                      setEditing(true);
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] text-[10px] cursor-pointer whitespace-nowrap"
                  >
                    <Pencil className="w-3 h-3" strokeWidth={1.5} />
                    <span>{t.files.editBtn}</span>
                  </button>
                )}
              </div>
            </div>

            {selectedFile.truncated && (
              <div className="px-3 py-1 text-[10px] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] border-b border-[var(--border-subtle)]">
                {t.files.truncatedNotice}
              </div>
            )}

            {editing ? (
              <textarea
                data-testid="file-editor-textarea"
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void handleSaveEdit();
                  }
                }}
                spellCheck={false}
                className="flex-1 w-full p-3 bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono text-[11px] leading-relaxed resize-none focus:outline-none"
              />
            ) : (
              <div className="flex-1 overflow-auto p-2 text-[11px] omni-mono leading-relaxed">
                <table className="w-full border-collapse">
                  <tbody>
                    {fileLines.map((line, i) => {
                      const lineNo = i + 1;
                      const isTarget = highlightedLine === lineNo;
                      const tokens = tokenizeLine(line, fileLanguage);
                      return (
                        <tr
                          key={i}
                          ref={(el) => {
                            if (el) lineRefs.current.set(lineNo, el);
                            else lineRefs.current.delete(lineNo);
                          }}
                          data-testid={isTarget ? 'highlighted-code-line' : undefined}
                          className={
                            isTarget
                              ? 'bg-[var(--accent-soft)]'
                              : 'hover:bg-[var(--bg-hover)]'
                          }
                        >
                          <td className="select-none pr-3 pl-1 text-right text-[var(--fg-muted)]/65 w-10 align-top tabular-nums">
                            {lineNo}
                          </td>
                          <td
                            className={`pr-3 text-[var(--fg-primary)] ${
                              wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                            }`}
                          >
                            {tokens.length === 0
                              ? ' '
                              : tokens.map((tok, ti) => (
                                  <span
                                    key={ti}
                                    className={`omni-syn-${tok.kind} ${SYNTAX_TOKEN_CLASS[tok.kind]}`}
                                  >
                                    {tok.text}
                                  </span>
                                ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
