import React, { useEffect, useState } from 'react';
import { ArrowRight, Loader2, Split, X } from 'lucide-react';
import type { HandoffDraft, SpaceRecord } from '../../../src/types';
import { localizeDefaultName, useI18n } from '../lib/i18n';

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
  const { locale, t } = useI18n();
  const [committing, setCommitting] = useState(false);
  const [title, setTitle] = useState('');
  const [targetSpaceId, setTargetSpaceId] = useState(activeSpaceId);
  const [targetModelId, setTargetModelId] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTargetSpaceId(activeSpaceId || spaces[0]?.id || 'default-space');
    setError(null);
    if (draft) {
      setTitle(
        draft.goal
          ? `${locale === 'en' ? 'Handoff' : '交接'} · ${draft.goal.slice(0, 36)}`
          : locale === 'en'
            ? 'Handoff Session'
            : '交接新对话',
      );
      setTargetModelId(draft.suggestedTargetModelId || draft.sourceModelId || '');
      setMarkdown(draft.markdown || '');
    }
  }, [open, draft, activeSpaceId, spaces, availableModels, locale]);

  if (!open) return null;

  const estimatedTokens =
    draft?.estimatedTokens || Math.max(1, Math.ceil(markdown.length / 4));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markdown.trim() || committing) return;
    setCommitting(true);
    setError(null);
    try {
      await onCommit({
        markdown,
        targetModelId: targetModelId || undefined,
        targetSpaceId: targetSpaceId || undefined,
        title: title.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[color-mix(in_srgb,var(--bg-canvas)_70%,transparent)] backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.handoff.title}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Split className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">{t.handoff.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs">
          {error && (
            <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[var(--fg-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" strokeWidth={1.5} />
              <span>{t.common.loading}</span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[var(--fg-muted)] block">{t.handoff.newTitleLabel}</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                        e.preventDefault();
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[var(--fg-muted)] block">{t.handoff.targetSpaceLabel}</span>
                  <select
                    value={targetSpaceId}
                    onChange={(e) => setTargetSpaceId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    {spaces.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {localizeDefaultName(sp.name, locale)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[var(--fg-muted)] block">{t.handoff.targetModelLabel}</span>
                  <select
                    value={targetModelId}
                    onChange={(e) => setTargetModelId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="">{t.settings.autoSelect}</option>
                    {availableModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="space-y-1 block">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--fg-muted)]">{t.handoff.markdownLabel}</span>
                  <span className="text-[11px] text-[var(--fg-muted)] tabular-nums omni-mono">
                    ~{estimatedTokens} tok
                  </span>
                </div>
                <textarea
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                  rows={10}
                  className="w-full p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-xs leading-relaxed focus:outline-none focus:border-[var(--accent)]"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] cursor-pointer"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={committing || !markdown.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <span>{committing ? t.handoff.committing : t.handoff.commitBtn}</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
};
