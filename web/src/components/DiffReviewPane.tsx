import React, { useMemo, useState } from 'react';
import { CheckCircle2, FileDiff, RotateCcw, Search, Sparkles, Wrench } from 'lucide-react';
import type { CheckpointRecord, CrossReviewFinding, CrossReviewResult } from '../../../src/types';

export interface DiffReviewPaneProps {
  checkpoints: CheckpointRecord[];
  latestReview: CrossReviewResult | null;
  reviewing: boolean;
  onRunReview: () => Promise<void>;
  onUndoCheckpoint: (checkpointId: string) => Promise<void>;
  onApplyReviewFix: (finding: CrossReviewFinding) => void;
}

interface DiffLine {
  kind: 'context' | 'add' | 'del';
  text: string;
}

function computeSimpleDiff(beforeText: string | null, afterText: string | null): DiffLine[] {
  const a = (beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = (afterText ?? '').replace(/\r\n/g, '\n').split('\n');
  if (a.length === 1 && a[0] === '' && beforeText === null) {
    return b.map((text) => ({ kind: 'add', text }));
  }
  if (b.length === 1 && b[0] === '' && afterText === null) {
    return a.map((text) => ({ kind: 'del', text }));
  }

  // Bounded LCS diff for readable inline review without heavy bundle cost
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
  while (i < m && j < n) {
    if (aClip[i] === bClip[j]) {
      lines.push({ kind: 'context', text: aClip[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'del', text: aClip[i] });
      i++;
    } else {
      lines.push({ kind: 'add', text: bClip[j] });
      j++;
    }
  }
  while (i < m) lines.push({ kind: 'del', text: aClip[i++] });
  while (j < n) lines.push({ kind: 'add', text: bClip[j++] });
  return lines;
}

export const DiffReviewPane: React.FC<DiffReviewPaneProps> = ({
  checkpoints,
  latestReview,
  reviewing,
  onRunReview,
  onUndoCheckpoint,
  onApplyReviewFix,
}) => {
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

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

  return (
    <div className="h-full flex flex-col min-w-0 bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Header Toolbar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <FileDiff className="w-4 h-4 text-[var(--accent)]" />
          <span>审查队列与文件快照 ({ordered.length})</span>
        </div>

        <button
          type="button"
          disabled={reviewing}
          onClick={onRunReview}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-medium border border-[var(--status-info)] bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          <Search className="w-3.5 h-3.5" />
          <span>{reviewing ? '交叉审查中...' : '🔍 召唤异构模型 /review'}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* Oracle Cross-Review Card */}
        {latestReview && (
          <div className="rounded-[var(--radius-md)] border border-[var(--status-info)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-info)_10%,var(--bg-surface))] flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--status-info)]">
                <Sparkles className="w-3.5 h-3.5" />
                <span>异构审查官意见 (Oracle · {latestReview.reviewerModelId})</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  latestReview.verdict === 'approve'
                    ? 'bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]'
                    : latestReview.verdict === 'request_changes'
                      ? 'bg-[color-mix(in_srgb,var(--status-danger)_15%,transparent)] text-[var(--status-danger)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                }`}
              >
                {latestReview.verdict}
              </span>
            </div>

            <div className="p-3 space-y-2 text-xs">
              <p className="text-[var(--fg-primary)]">{latestReview.summary}</p>
              {latestReview.findings.length === 0 ? (
                <div className="flex items-center gap-1.5 text-[var(--status-ok)]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>未发现明显逻辑隐患或越权缺陷。</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {latestReview.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="p-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded-[4px] text-[10px] uppercase font-semibold ${
                              f.severity === 'critical'
                                ? 'bg-[color-mix(in_srgb,var(--status-danger)_16%,transparent)] text-[var(--status-danger)]'
                                : f.severity === 'warning'
                                  ? 'bg-[color-mix(in_srgb,var(--status-warn)_16%,transparent)] text-[var(--status-warn)]'
                                  : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            }`}
                          >
                            {f.severity}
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
                          <Wrench className="w-3 h-3" />
                          <span>一键发送修复指令</span>
                        </button>
                      </div>
                      <p className="text-[var(--fg-primary)]">{f.message}</p>
                      {f.suggestion && (
                        <p className="text-[var(--fg-muted)]">建议：{f.suggestion}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Checkpoints & Inline Unified Diffs */}
        {ordered.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
            当前会话尚未产生文件改动快照（Checkpoint）。每次写入/编辑都会自动记录以便秒级 Undo。
          </div>
        ) : (
          ordered.map((cp, index) => {
            const diffLines = computeSimpleDiff(cp.previous_content, cp.new_content);
            const adds = diffLines.filter((l) => l.kind === 'add').length;
            const dels = diffLines.filter((l) => l.kind === 'del').length;
            const isExpanded = expandedIds[cp.id] ?? index === 0;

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
                    <span className="omni-mono font-medium truncate text-[var(--fg-primary)]">
                      {cp.file_path}
                    </span>
                    <span className="tabular-nums text-[11px] shrink-0">
                      <span className="text-[var(--status-ok)]">+{adds}</span>{' '}
                      <span className="text-[var(--status-danger)]">-{dels}</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={undoingId === cp.id}
                    onClick={() => handleUndo(cp.id)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[11px] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] text-[var(--status-warn)] hover:opacity-90 disabled:opacity-50 shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{undoingId === cp.id ? '回滚中...' : '↩️ 回滚到此步 Checkpoint'}</span>
                  </button>
                </div>

                {isExpanded && (
                  <div className="max-h-72 overflow-auto bg-[var(--bg-canvas)] text-xs omni-mono">
                    {diffLines.map((line, li) => (
                      <div
                        key={li}
                        className={`px-3 py-0.5 whitespace-pre-wrap break-all ${
                          line.kind === 'add'
                            ? 'bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]'
                            : line.kind === 'del'
                              ? 'bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[var(--status-danger)]'
                              : 'text-[var(--fg-muted)]'
                        }`}
                      >
                        <span className="inline-block w-4 select-none opacity-75">
                          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                        </span>
                        {line.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
