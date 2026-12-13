import React, { useState } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';
import type { ApprovalRecord } from '../../../src/types';

export interface ApprovalBannerProps {
  approvals: ApprovalRecord[];
  onDecide: (approvalId: string, decision: 'approved' | 'rejected', note?: string) => Promise<void>;
}

function formatArgs(argsJson: string): string {
  try {
    return JSON.stringify(JSON.parse(argsJson), null, 2);
  } catch {
    return argsJson;
  }
}

export const ApprovalBanner: React.FC<ApprovalBannerProps> = ({ approvals, onDecide }) => {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<string | null>(null);

  const pending = approvals.filter((a) => a.status === 'pending');
  if (pending.length === 0) return null;

  const handleDecision = async (id: string, decision: 'approved' | 'rejected') => {
    setSubmitting(id);
    try {
      await onDecide(id, decision, notes[id]?.trim() || undefined);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div className="space-y-2.5 my-2" role="region" aria-label="安全熔断审批">
      {pending.map((item) => {
        const busy = submitting === item.id;
        return (
          <div
            key={item.id}
            className="rounded-[var(--radius-md)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_8%,var(--bg-surface))] p-3.5 space-y-3"
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <ShieldAlert
                  className="w-4 h-4 text-[var(--status-danger)] shrink-0 mt-0.5"
                  strokeWidth={1.5}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--fg-primary)] flex flex-wrap items-center gap-2">
                    <span>安全护栏拦截 · 等待人类确认</span>
                    <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] omni-mono text-[11px] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]">
                      {item.tool_name}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--status-warn)] mt-1 break-words leading-relaxed">
                    {item.risk_reason}
                  </p>
                </div>
              </div>
              <span className="text-[11px] text-[var(--fg-muted)] tabular-nums shrink-0">
                {new Date(item.created_at).toLocaleTimeString()}
              </span>
            </div>

            <pre className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono text-[var(--fg-primary)] overflow-x-auto max-h-40 m-0">
              {formatArgs(item.args_json)}
            </pre>

            <div className="flex flex-col min-[640px]:flex-row items-stretch min-[640px]:items-center gap-2">
              <input
                type="text"
                value={notes[item.id] ?? ''}
                onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                placeholder="可选：填写拒绝原因或替代指示..."
                className="flex-1 px-2.5 py-1.5 text-xs rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)]"
              />

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDecision(item.id, 'rejected')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>拒绝并告诉原因</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDecision(item.id, 'approved')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium border border-[var(--status-warn)] bg-[var(--bg-elevated)] text-[var(--status-warn)] hover:bg-[color-mix(in_srgb,var(--status-warn)_16%,transparent)] disabled:opacity-50 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>仅本次放行</span>
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
