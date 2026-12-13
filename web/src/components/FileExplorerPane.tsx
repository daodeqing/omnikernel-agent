import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  RefreshCw,
} from 'lucide-react';
import type { WorkspaceFileContent, WorkspaceFileEntry } from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface FileExplorerPaneProps {
  sessionId: string;
  boundWorktreeId?: string | null;
  boundWorktreePath?: string | null;
  refreshSignal?: number;
}

export const FileExplorerPane: React.FC<FileExplorerPaneProps> = ({
  sessionId,
  boundWorktreeId,
  boundWorktreePath,
  refreshSignal = 0,
}) => {
  const { t } = useI18n();
  const [currentDir, setCurrentDir] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [selectedFile, setSelectedFile] = useState<WorkspaceFileContent | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDirectory = async (dirPath: string) => {
    if (!sessionId) return;
    setLoadingDir(true);
    setError(null);
    try {
      const res = await api.listWorkspaceFiles(sessionId, dirPath);
      setWorkspaceRoot(res.workspacePath);
      setCurrentDir(res.dir);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDir(false);
    }
  };

  useEffect(() => {
    setSelectedFile(null);
    void loadDirectory('');
  }, [sessionId, boundWorktreePath, refreshSignal]);

  const handleOpenEntry = async (entry: WorkspaceFileEntry) => {
    if (entry.type === 'dir') {
      await loadDirectory(entry.path);
      return;
    }
    setLoadingFile(true);
    setError(null);
    try {
      const content = await api.readWorkspaceFileContent(sessionId, entry.path);
      setSelectedFile(content);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
    }
  };

  const breadcrumbs = currentDir ? currentDir.split('/').filter(Boolean) : [];
  const fileLines = selectedFile && !selectedFile.binary ? selectedFile.content.split(/\r?\n/) : [];

  return (
    <div className="h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Toolbar: Worktree Badge + Breadcrumbs + Refresh */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => void loadDirectory('')}
            title={workspaceRoot || t.files.rootLabel}
            className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-medium shrink-0 cursor-pointer transition-colors ${
              !currentDir
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            {t.files.rootLabel}
          </button>
          {breadcrumbs.map((seg, idx) => {
            const pathUpToHere = breadcrumbs.slice(0, idx + 1).join('/');
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={pathUpToHere}>
                <ChevronRight className="w-3 h-3 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
                <button
                  type="button"
                  onClick={() => void loadDirectory(pathUpToHere)}
                  className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] omni-mono shrink-0 cursor-pointer transition-colors ${
                    isLast
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                      : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                  }`}
                >
                  {seg}
                </button>
              </React.Fragment>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {boundWorktreeId && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--status-info)]/40 bg-[color-mix(in_srgb,var(--status-info)_12%,transparent)] text-[var(--status-info)] text-[10px]">
              <GitBranch className="w-2.5 h-2.5" strokeWidth={1.5} />
              <span>{t.common.worktreeTag}</span>
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadDirectory(currentDir)}
            title={t.files.refreshFiles}
            aria-label={t.files.refreshFiles}
            className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingDir ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 text-[11px] text-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] border-b border-[var(--border-subtle)]">
          {error}
        </div>
      )}

      {/* Top Directory Listing */}
      <div className="max-h-[42%] overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 divide-y divide-[var(--border-subtle)]/60">
        {currentDir && (
          <button
            type="button"
            onClick={() => {
              const parent = breadcrumbs.slice(0, -1).join('/');
              void loadDirectory(parent);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 text-xs text-left text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <span className="omni-mono">..</span>
          </button>
        )}

        {entries.length === 0 && !loadingDir ? (
          <div className="px-3 py-6 text-center text-xs text-[var(--fg-muted)]">
            {t.files.emptyDir}
          </div>
        ) : (
          entries.map((entry) => {
            const active = selectedFile?.path === entry.path;
            return (
              <button
                key={entry.path}
                type="button"
                onClick={() => void handleOpenEntry(entry)}
                className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-left cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {entry.type === 'dir' ? (
                    <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                  ) : (
                    <FileCode2
                      className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                      strokeWidth={1.5}
                    />
                  )}
                  <span className="omni-mono truncate">{entry.name}</span>
                </span>
                {entry.type === 'file' && entry.size !== undefined && (
                  <span className="text-[10px] omni-mono text-[var(--fg-muted)] tabular-nums shrink-0">
                    {entry.size < 1024
                      ? `${entry.size}B`
                      : `${(entry.size / 1024).toFixed(1)}K`}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>

      {/* Bottom Read-Only Code Viewer */}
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
            <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 text-[11px] shrink-0">
              <span className="omni-mono font-medium text-[var(--fg-primary)] truncate">
                {selectedFile.path}
              </span>
              <span className="omni-mono text-[var(--fg-muted)] tabular-nums shrink-0">
                {fileLines.length} {t.files.linesLabel}
              </span>
            </div>
            {selectedFile.truncated && (
              <div className="px-3 py-1 text-[10px] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] border-b border-[var(--border-subtle)]">
                {t.files.truncatedNotice}
              </div>
            )}
            <div className="flex-1 overflow-auto p-2 text-[11px] omni-mono leading-relaxed">
              <table className="w-full border-collapse">
                <tbody>
                  {fileLines.map((line, i) => (
                    <tr key={i} className="hover:bg-[var(--bg-hover)]">
                      <td className="select-none pr-3 pl-1 text-right text-[var(--fg-muted)]/65 w-10 align-top tabular-nums">
                        {i + 1}
                      </td>
                      <td className="whitespace-pre text-[var(--fg-primary)] pr-2">
                        {line || ' '}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
