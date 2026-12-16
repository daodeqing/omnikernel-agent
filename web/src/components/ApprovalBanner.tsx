import React, { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalRecord } from '../../../src/types';
import { useI18n } from '../lib/i18n';

export interface ApprovalBannerProps {
  approvals: ApprovalRecord[];
  onDecide: (id: string, decision: 'approved' | 'rejected', note?: string) => Promise<void>;
}

export const ApprovalBanner: React.FC<ApprovalBannerProps> = ({ approvals, onDecide }) => {
  const { locale, t } = useI18n();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const pending = approvals.filter((a) => a.status === 'pending');
  if (pending.length === 0) return null;

  const handleDecision = async (id: string, decision: 'approved' | 'rejected') => {
    setSubmittingId(id);
    try {
      await onDecide(id, decision, notes[id]?.trim() || undefined);
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <div key={pending[0].id} className="shrink-0 w-full max-w-[780px] mx-auto max-h-[38vh] overflow-y-auto px-3 py-1 space-y-2.5">
      {pending.map((item) => {
        let prettyArgs = item.args_json;
        try {
          prettyArgs = JSON.stringify(JSON.parse(item.args_json), null, 2);
        } catch {
          // keep raw args
        }
        const busy = submittingId === item.id;

        return (
          <div
            key={item.id}
            data-testid="approval-banner"
            data-approval-action={item.action ?? item.tool_name}
            className="[overflow-wrap:anywhere] rounded-xl border border-[var(--status-warn)]/60 bg-[color-mix(in_srgb,var(--status-warn)_10%,var(--bg-surface))] p-3 space-y-2 text-xs shadow-[var(--shadow-sm)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="w-4 h-4 text-[var(--status-warn)] shrink-0" strokeWidth={1.5} />
                <span className="font-semibold text-[var(--fg-primary)]">
                  {item.action === 'repeat_tool'
                    ? (locale === 'en' ? 'Repeated tool call' : '重复调用确认')
                    : t.auth.approvalBannerTitle}
                </span>
                <span className="min-w-0 truncate px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] omni-mono text-[11px] text-[var(--status-warn)]">
                  {item.tool_name}
                </span>
              </div>
              <span className="text-[11px] text-[var(--fg-muted)]">
                {locale === 'en' ? 'Paused for confirmation' : '已暂停等待确认'}
              </span>
            </div>

            {item.risk_reason && (
              <p className="text-[var(--fg-primary)] leading-relaxed">{item.risk_reason}</p>
            )}

            <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] text-[var(--fg-muted)] overflow-auto max-h-[12vh] m-0">
              {prettyArgs}
            </pre>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={notes[item.id] ?? ''}
                onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                placeholder={t.mobile.notePlaceholder}
                className="flex-[1_1_210px] min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDecision(item.id, 'rejected')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/60 text-[var(--status-danger)] bg-[var(--bg-canvas)] hover:bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--bg-canvas))] font-medium disabled:opacity-50 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{t.auth.approvalReject}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDecision(item.id, 'approved')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[var(--status-ok)] text-[var(--bg-canvas)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{t.auth.approvalApprove}</span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
