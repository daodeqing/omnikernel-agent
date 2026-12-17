import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitBranch,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Wrench,
  WrapText,
} from 'lucide-react';
import type {
  CheckpointRecord,
  CrossReviewFinding,
  CrossReviewResult,
  GitDiffFile,
  GitDiffResult,
} from '../../../src/types';
import { useI18n } from '../lib/i18n';
import {
  detectLanguage,
  SYNTAX_TOKEN_CLASS,
  tokenizeLine,
} from '../lib/syntax-highlight';

export interface DiffReviewPaneProps {
  checkpoints: CheckpointRecord[];
  latestReview: CrossReviewResult | null;
  reviewing: boolean;
  onRunReview: () => Promise<void>;
  onUndoCheckpoint: (checkpointId: string) => Promise<void>;
  onApplyReviewFix: (finding: CrossReviewFinding) => void;
  gitDiff?: GitDiffResult | null;
  gitDiffLoading?: boolean;
  onRefreshGitDiff?: () => Promise<void>;
  onRevertGitFile?: (filePath: string) => Promise<void>;
}

interface DiffLine {
  kind: 'context' | 'add' | 'del';
  text: string;
  oldLine?: number;
  newLine?: number;
}

type DiffSubTab = 'git' | 'checkpoints';

function compactPath(raw: string): string {
  const norm = raw.replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/)/.test(norm)) return norm;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 2) return norm;
  return `.../${parts.slice(-2).join('/')}`;
}

function computeSimpleDiff(beforeText: string | null, afterText: string | null): DiffLine[] {
  const a = (beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = (afterText ?? '').replace(/\r\n/g, '\n').split('\n');
  if (a.length === 1 && a[0] === '' && beforeText === null) {
    return b.map((text, idx) => ({ kind: 'add', text, newLine: idx + 1 }));
  }
  if (b.length === 1 && b[0] === '' && afterText === null) {
    return a.map((text, idx) => ({ kind: 'del', text, oldLine: idx + 1 }));
  }

  const maxLines = 220;
  const aClip = a.slice(0, maxLines);
  const bClip = b.slice(0, maxLines);
  const m = aClip.length;
  const n = bClip.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        aClip[i] === bClip[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let oldNum = 1;
  let newNum = 1;
  while (i < m && j < n) {
    if (aClip[i] === bClip[j]) {
      lines.push({ kind: 'context', text: aClip[i], oldLine: oldNum++, newLine: newNum++ });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'del', text: aClip[i], oldLine: oldNum++ });
      i++;
    } else {
      lines.push({ kind: 'add', text: bClip[j], newLine: newNum++ });
      j++;
    }
  }
  while (i < m) lines.push({ kind: 'del', text: aClip[i++], oldLine: oldNum++ });
  while (j < n) lines.push({ kind: 'add', text: bClip[j++], newLine: newNum++ });
  return lines;
}

const GIT_STATUS_STYLE: Record<
  GitDiffFile['status'],
  { label: string; badgeClass: string }
> = {
  modified: {
    label: 'M',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]',
  },
  added: {
    label: 'A',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]',
  },
  deleted: {
    label: 'D',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]',
  },
  renamed: {
    label: 'R',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)]',
  },
  untracked: {
    label: 'U',
    badgeClass: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  },
};

export const DiffReviewPane: React.FC<DiffReviewPaneProps> = ({
  checkpoints,
  latestReview,
  reviewing,
  onRunReview,
  onUndoCheckpoint,
  onApplyReviewFix,
  gitDiff = null,
  gitDiffLoading = false,
  onRefreshGitDiff,
  onRevertGitFile,
}) => {
  const { locale, t } = useI18n();
  const [manualTab, setManualTab] = useState<DiffSubTab | null>(null);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [expandedGitPaths, setExpandedGitPaths] = useState<Record<string, boolean>>({});
  const [wrapLines, setWrapLines] = useState(false);

  const gitFiles = gitDiff?.files ?? [];
  const activeSubTab: DiffSubTab = manualTab ?? (gitFiles.length > 0 ? 'git' : 'checkpoints');

  const ordered = useMemo(
    () => [...checkpoints].sort((a, b) => b.created_at - a.created_at),
    [checkpoints],
  );

  const handleUndo = async (id: string) => {
    setUndoingId(id);
    try {
      await onUndoCheckpoint(id);
    } finally {
      setUndoingId(null);
    }
  };

  const handleRevertFile = async (filePath: string) => {
    if (!onRevertGitFile) return;
    setRevertingPath(filePath);
    try {
      await onRevertGitFile(filePath);
    } finally {
      setRevertingPath(null);
    }
  };

  const verdictLabel = (v: CrossReviewResult['verdict']) => {
    if (v === 'approve') return t.diff.verdictApprove;
    if (v === 'request_changes') return t.diff.verdictChanges;
    return t.diff.verdictComment;
  };

  const severityLabel = (sev: CrossReviewFinding['severity']) => {
    if (sev === 'critical') return t.diff.severityCritical;
    if (sev === 'warning') return t.diff.severityWarning;
    return t.diff.severityInfo;
  };

  const renderHighlightedDiffText = (text: string, lang: ReturnType<typeof detectLanguage>) => {
    const tokens = tokenizeLine(text, lang);
    if (tokens.length === 0) return ' ';
    return tokens.map((tok, ti) => (
      <span
        key={ti}
        className={`omni-syn-${tok.kind} ${SYNTAX_TOKEN_CLASS[tok.kind]}`}
      >
        {tok.text}
      </span>
    ));
  };

  return (
    <div className="h-full flex flex-col min-w-0 bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Header Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col gap-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium min-w-0">
            <FileDiff className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <span className="truncate">{t.inspector.tabDiff}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setWrapLines((v) => !v)}
              aria-pressed={wrapLines}
              title={t.files.wrapToggle}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border text-[11px] cursor-pointer ${
                wrapLines
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <WrapText className="w-3 h-3" strokeWidth={1.5} />
              <span className="hidden min-[440px]:inline">{t.files.wrapToggle}</span>
            </button>
            {onRefreshGitDiff && (
              <button
                type="button"
                disabled={gitDiffLoading}
                onClick={() => void onRefreshGitDiff()}
                title={t.common.refresh}
                aria-label={t.common.refresh}
                className="inline-flex items-center justify-center p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${gitDiffLoading ? 'animate-spin' : ''}`}
                  strokeWidth={1.5}
                />
              </button>
            )}
            <button
              type="button"
              disabled={reviewing}
              onClick={() => void onRunReview()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-medium border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-info)_12%,var(--bg-elevated))] text-[var(--status-info)] hover:border-[var(--status-info)] disabled:opacity-50 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{reviewing ? t.diff.reviewingBtn : t.diff.runReviewBtn}</span>
            </button>
          </div>
        </div>

        {/* Segmented Sub-tabs */}
        <div
          role="tablist"
          aria-label={t.inspector.tabDiff}
          className="grid grid-cols-2 p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'git'}
            onClick={() => setManualTab('git')}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-[4px] transition-colors cursor-pointer ${
              activeSubTab === 'git'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.diff.gitChangesTitle}</span>
            {gitFiles.length > 0 && (
              <span className="tabular-nums text-[11px] text-[var(--fg-muted)]">
                ({gitFiles.length})
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'checkpoints'}
            onClick={() => setManualTab('checkpoints')}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-[4px] transition-colors cursor-pointer ${
              activeSubTab === 'checkpoints'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.diff.checkpointsTitle}</span>
            {ordered.length > 0 && (
              <span className="tabular-nums text-[11px] text-[var(--fg-muted)]">
                ({ordered.length})
              </span>
            )}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Independent Code Review Card */}
        {latestReview && (
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-info)_8%,var(--bg-surface))] flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-[var(--status-info)] min-w-0">
                <Sparkles className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                <span className="truncate">
                  {locale === 'en' ? 'Code Review' : '代码审查'} · {latestReview.reviewerModelId}
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${
                  latestReview.verdict === 'approve'
                    ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                    : latestReview.verdict === 'request_changes'
                      ? 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                }`}
              >
                {verdictLabel(latestReview.verdict)}
              </span>
            </div>

            <div className="p-3.5 space-y-2.5 text-xs">
              <p className="text-[var(--fg-primary)] leading-relaxed">{latestReview.summary}</p>
              {latestReview.findings.length === 0 ? (
                <div className="flex items-center gap-1.5 text-[var(--status-ok)]">
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{locale === 'en' ? 'No issues' : '无阻断问题'}</span>
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {latestReview.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="py-2.5 first:pt-0 last:pb-0 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-semibold ${
                              f.severity === 'critical'
                                ? 'bg-[color-mix(in_srgb,var(--status-danger)_16%,transparent)] text-[var(--status-danger)]'
                                : f.severity === 'warning'
                                  ? 'bg-[color-mix(in_srgb,var(--status-warn)_16%,transparent)] text-[var(--status-warn)]'
                                  : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            }`}
                          >
                            {severityLabel(f.severity)}
                          </span>
                          {f.filePath && (
                            <span className="omni-mono text-[11px] text-[var(--fg-muted)] truncate">
                              {f.filePath}
                              {f.line ? `:${f.line}` : ''}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onApplyReviewFix(f)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 shrink-0 cursor-pointer"
                        >
                          <Wrench className="w-3 h-3" strokeWidth={1.5} />
                          <span>{t.diff.applyFixBtn}</span>
                        </button>
                      </div>
                      <p className="text-[var(--fg-primary)] leading-relaxed">{f.message}</p>
                      {f.suggestion && (
                        <p className="text-[var(--fg-muted)] leading-relaxed">
                          {locale === 'en' ? 'Suggestion: ' : '建议：'}
                          {f.suggestion}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Sub-tab 1: Real Workspace Git Diff */}
        {activeSubTab === 'git' && (
          <div className="space-y-3">
            {!gitDiff ? (
              <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                {gitDiffLoading ? t.common.loading : t.diff.cleanRepo}
              </div>
            ) : !gitDiff.isGitRepo ? (
              <div className="py-10 text-center text-xs text-[var(--fg-muted)] space-y-1">
                <p className="text-[var(--fg-primary)] font-medium">
                  {locale === 'en' ? 'Not a Git repository' : '非 Git 仓库'}
                </p>
                <p className="omni-mono text-[11px] truncate" title={gitDiff.workspacePath}>
                  {gitDiff.workspacePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''}
                </p>
              </div>
            ) : (
              <>
                <div className="px-3 py-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] omni-mono text-[11px] text-[var(--fg-primary)]">
                      <GitBranch className="w-3 h-3 text-[var(--accent)]" strokeWidth={1.5} />
                      <span>{gitDiff.branch || 'HEAD'}</span>
                    </span>
                    {gitFiles.length > 0 && (
                      <span className="text-[var(--fg-muted)] tabular-nums">
                        {gitFiles.length} {locale === 'en' ? 'files' : '个文件'}
                      </span>
                    )}
                  </div>
                  {(gitDiff.totalAdditions > 0 || gitDiff.totalDeletions > 0) && (
                    <div className="flex items-center gap-2 tabular-nums text-[11px] omni-mono">
                      {gitDiff.totalAdditions > 0 && (
                        <span className="text-[var(--status-ok)]">+{gitDiff.totalAdditions}</span>
                      )}
                      {gitDiff.totalDeletions > 0 && (
                        <span className="text-[var(--status-danger)]">-{gitDiff.totalDeletions}</span>
                      )}
                    </div>
                  )}
                </div>

                {gitDiff.error && (
                  <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
                    {gitDiff.error}
                  </div>
                )}

                {gitFiles.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                    {t.diff.cleanRepo}
                  </div>
                ) : (
                  gitFiles.map((file, idx) => {
                    const isExpanded = expandedGitPaths[file.filePath] ?? idx === 0;
                    const statusStyle = GIT_STATUS_STYLE[file.status] ?? GIT_STATUS_STYLE.modified;
                    const isReverting = revertingPath === file.filePath;
                    const fileLang = detectLanguage(file.filePath);
                    return (
                      <div
                        key={file.filePath}
                        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden"
                      >
                        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedGitPaths((prev) => ({
                                ...prev,
                                [file.filePath]: !isExpanded,
                              }))
                            }
                            className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            {isExpanded ? (
                              <ChevronDown
                                className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                                strokeWidth={1.5}
                              />
                            ) : (
                              <ChevronRight
                                className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                                strokeWidth={1.5}
                              />
                            )}
                            <span
                              className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-semibold omni-mono shrink-0 ${statusStyle.badgeClass}`}
                              title={file.status}
                            >
                              {statusStyle.label}
                            </span>
                            {file.staged && (
                              <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                                {locale === 'en' ? 'staged' : '已暂存'}
                              </span>
                            )}
                            <span
                              title={file.filePath}
                              className="omni-mono font-medium truncate text-[var(--fg-primary)]"
                            >
                              {compactPath(file.filePath)}
                            </span>
                            {(file.additions > 0 || file.deletions > 0) && (
                              <span className="tabular-nums text-[11px] shrink-0 space-x-1">
                                {file.additions > 0 && (
                                  <span className="text-[var(--status-ok)]">+{file.additions}</span>
                                )}
                                {file.deletions > 0 && (
                                  <span className="text-[var(--status-danger)]">-{file.deletions}</span>
                                )}
                              </span>
                            )}
                          </button>

                          {onRevertGitFile && (
                            <button
                              type="button"
                              disabled={isReverting}
                              title={
                                locale === 'en'
                                  ? 'Revert file to HEAD, discarding uncommitted changes'
                                  : '还原该文件至 HEAD，丢弃未提交修改'
                              }
                              onClick={() => void handleRevertFile(file.filePath)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--status-warn)] text-[var(--status-warn)] disabled:opacity-50 shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                              <span>{isReverting ? t.common.running : t.diff.revertFileBtn}</span>
                            </button>
                          )}
                        </div>

                        {isExpanded && (
                          <div className="max-h-80 overflow-auto bg-[var(--bg-canvas)] text-xs omni-mono">
                            {file.binary ? (
                              <div className="px-3 py-3 text-[var(--fg-muted)]">
                                {t.files.binaryNotice}
                              </div>
                            ) : file.hunks.length === 0 ? (
                              <div className="px-3 py-3 text-[var(--fg-muted)]">
                                {t.common.empty}
                              </div>
                            ) : (
                              <div className="min-w-full inline-block align-top">
                                {file.hunks.map((hunk, hi) => (
                                  <div key={hi} className="border-b border-[var(--border-subtle)] last:border-b-0">
                                    <div className="px-3 py-1 bg-[color-mix(in_srgb,var(--accent)_8%,var(--bg-surface))] text-[11px] text-[var(--fg-muted)] border-b border-[var(--border-subtle)]">
                                      {hunk.header ||
                                        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`}
                                    </div>
                                    {hunk.lines.map((line, li) => (
                                      <div
                                        key={li}
                                        className={`diff-source-line flex items-stretch leading-5 ${
                                          line.kind === 'add'
                                            ? 'bg-[color-mix(in_srgb,var(--status-ok)_11%,transparent)]'
                                            : line.kind === 'del'
                                              ? 'bg-[color-mix(in_srgb,var(--status-danger)_11%,transparent)]'
                                              : ''
                                        }`}
                                      >
                                        <span className="w-9 px-1.5 text-right select-none opacity-55 tabular-nums shrink-0 border-r border-[var(--border-subtle)] text-[var(--fg-muted)]">
                                          {line.oldLine ?? ''}
                                        </span>
                                        <span className="w-9 px-1.5 text-right select-none opacity-55 tabular-nums shrink-0 border-r border-[var(--border-subtle)] text-[var(--fg-muted)]">
                                          {line.newLine ?? ''}
                                        </span>
                                        <span
                                          className={`px-2 flex-1 min-w-0 ${
                                            wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                                          } ${
                                            line.kind === 'context'
                                              ? 'text-[var(--fg-muted)]'
                                              : 'text-[var(--fg-primary)]'
                                          }`}
                                        >
                                          <span
                                            className={`diff-marker inline-block w-3.5 select-none font-semibold ${
                                              line.kind === 'add'
                                                ? 'text-[var(--status-ok)]'
                                                : line.kind === 'del'
                                                  ? 'text-[var(--status-danger)]'
                                                  : 'opacity-40'
                                            }`}
                                          >
                                            {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                                          </span>
                                          {renderHighlightedDiffText(line.text, fileLang)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        )}

        {/* Sub-tab 2: Snapshots */}
        {activeSubTab === 'checkpoints' && (
          <div className="space-y-3">
            {ordered.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                {t.diff.noChangesTitle}
              </div>
            ) : (
              ordered.map((cp, index) => {
                const diffLines = computeSimpleDiff(cp.previous_content, cp.new_content);
                const adds = diffLines.filter((l) => l.kind === 'add').length;
                const dels = diffLines.filter((l) => l.kind === 'del').length;
                const isExpanded = expandedIds[cp.id] ?? index === 0;
                const cpLang = detectLanguage(cp.file_path);

                return (
                  <div
                    key={cp.id}
                    className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden"
                  >
                    <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [cp.id]: !isExpanded }))
                        }
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronDown
                            className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                            strokeWidth={1.5}
                          />
                        ) : (
                          <ChevronRight
                            className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0"
                            strokeWidth={1.5}
                          />
                        )}
                        <span
                          title={cp.file_path}
                          className="omni-mono font-medium truncate text-[var(--fg-primary)]"
                        >
                          {compactPath(cp.file_path)}
                        </span>
                        {(adds > 0 || dels > 0) && (
                          <span className="tabular-nums text-[11px] shrink-0 space-x-1">
                            {adds > 0 && <span className="text-[var(--status-ok)]">+{adds}</span>}
                            {dels > 0 && <span className="text-[var(--status-danger)]">-{dels}</span>}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={undoingId === cp.id}
                        title={
                          locale === 'en'
                            ? 'Restore file content saved before this edit'
                            : '恢复此次修改前的快照内容'
                        }
                        onClick={() => void handleUndo(cp.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--status-warn)] text-[var(--status-warn)] disabled:opacity-50 shrink-0 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                        <span>
                          {undoingId === cp.id ? t.common.running : t.diff.undoCheckpointBtn}
                        </span>
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="max-h-72 overflow-auto bg-[var(--bg-canvas)] text-xs omni-mono">
                        <div className="min-w-full inline-block align-top">
                          {diffLines.map((line, li) => (
                            <div
                              key={li}
                              className={`diff-source-line flex items-stretch leading-5 ${
                                line.kind === 'add'
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_11%,transparent)]'
                                  : line.kind === 'del'
                                    ? 'bg-[color-mix(in_srgb,var(--status-danger)_11%,transparent)]'
                                    : ''
                              }`}
                            >
                              <span className="w-9 px-1.5 text-right select-none opacity-55 tabular-nums shrink-0 border-r border-[var(--border-subtle)] text-[var(--fg-muted)]">
                                {line.oldLine ?? ''}
                              </span>
                              <span className="w-9 px-1.5 text-right select-none opacity-55 tabular-nums shrink-0 border-r border-[var(--border-subtle)] text-[var(--fg-muted)]">
                                {line.newLine ?? ''}
                              </span>
                              <span
                                className={`px-2 flex-1 min-w-0 ${
                                  wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                                } ${
                                  line.kind === 'context'
                                    ? 'text-[var(--fg-muted)]'
                                    : 'text-[var(--fg-primary)]'
                                }`}
                              >
                                <span
                                  className={`diff-marker inline-block w-3.5 select-none font-semibold ${
                                    line.kind === 'add'
                                      ? 'text-[var(--status-ok)]'
                                      : line.kind === 'del'
                                        ? 'text-[var(--status-danger)]'
                                        : 'opacity-40'
                                  }`}
                                >
                                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                                </span>
                                {renderHighlightedDiffText(line.text, cpLang)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
