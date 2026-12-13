import React, { useEffect, useState } from 'react';
import { Handshake, Rocket, X } from 'lucide-react';
import type { HandoffDraft, SpaceRecord } from '../../../src/types';

export interface HandoffModalProps {
  open: boolean;
  draft: HandoffDraft | null;
  loading: boolean;
  spaces: SpaceRecord[];
  activeSpaceId: string;
  availableModels: string[];
  onClose: () => void;
  onCommit: (input: {
    markdown: string;
    targetModelId?: string;
    targetSpaceId?: string;
    title?: string;
  }) => Promise<void>;
}

export const HandoffModal: React.FC<HandoffModalProps> = ({
  open,
  draft,
  loading,
  spaces,
  activeSpaceId,
  availableModels,
  onClose,
  onCommit,
}) => {
  const [markdown, setMarkdown] = useState('');
  const [targetModelId, setTargetModelId] = useState('');
  const [targetSpaceId, setTargetSpaceId] = useState(activeSpaceId);
  const [title, setTitle] = useState('');
  const [committing, setCommitting] = useState(false);

  useEffect(() => {
    if (draft) {
      setMarkdown(draft.markdown);
      setTargetModelId(draft.suggestedTargetModelId || availableModels[0] || '');
      setTitle(draft.goal ? `Handoff: ${draft.goal.slice(0, 40)}` : 'Handoff Clean Session');
    }
  }, [draft, availableModels]);

  useEffect(() => {
    setTargetSpaceId(activeSpaceId);
  }, [activeSpaceId]);

  if (!open) return null;

  const modelOptions = Array.from(
    new Set(
      [targetModelId, draft?.suggestedTargetModelId, ...availableModels].filter(
        Boolean,
      ) as string[],
    ),
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markdown.trim()) return;
    setCommitting(true);
    try {
      await onCommit({
        markdown: markdown.trim(),
        targetModelId: targetModelId || undefined,
        targetSpaceId: targetSpaceId || undefined,
        title: title.trim() || undefined,
      });
      onClose();
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[color-mix(in_srgb,var(--bg-canvas)_74%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Amp 结构化可编辑交接"
    >
      <div className="w-full max-w-3xl rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Handshake className="w-4 h-4 text-[var(--status-info)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">
              Amp 可编辑结构化交接 (Editable Handoff)
            </h2>
            {draft && (
              <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] tabular-nums shrink-0">
                ~{draft.estimatedTokens} tok
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭交接弹窗"
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col overflow-hidden p-5 gap-3.5">
          {loading ? (
            <div className="py-12 text-center text-xs text-[var(--fg-muted)]">
              正在提炼当前线程的目标、已完成改动、关键文件与下一步计划...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 min-[640px]:grid-cols-3 gap-3 text-xs">
                <label className="flex flex-col gap-1.5">
                  <span className="text-[var(--fg-muted)]">新线程标题</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="干净新线程标题"
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-[var(--fg-muted)]">跨厂商接力目标模型</span>
                  <select
                    value={targetModelId}
                    onChange={(e) => setTargetModelId(e.target.value)}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  >
                    {modelOptions.length === 0 ? (
                      <option value="">沿用默认模型</option>
                    ) : (
                      modelOptions.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-[var(--fg-muted)]">目标工作空间 (Space)</span>
                  <select
                    value={targetSpaceId}
                    onChange={(e) => setTargetSpaceId(e.target.value)}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    {spaces.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {draft?.keyFiles && draft.keyFiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-[var(--fg-muted)]">关联关键文件：</span>
                  {draft.keyFiles.map((file) => (
                    <span
                      key={file}
                      className="px-2 py-0.5 rounded-[var(--radius-sm)] omni-mono bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-primary)]"
                    >
                      {file}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex-1 flex flex-col min-h-[220px]">
                <span className="text-[11px] text-[var(--fg-muted)] mb-1.5">
                  可直接删改增补 Markdown 交接书（替代黑盒压缩，确保零上下文腐化）：
                </span>
                <textarea
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                  className="flex-1 w-full p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)] resize-none leading-relaxed"
                />
              </div>
            </>
          )}

          <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={loading || committing || !markdown.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--accent)] text-[var(--bg-canvas)] hover:opacity-95 disabled:opacity-40 cursor-pointer"
            >
              <Rocket className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{committing ? '开启中...' : '开启洁净新线程'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
