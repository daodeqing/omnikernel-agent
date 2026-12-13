import React, { useState } from 'react';
import { CheckCircle2, ClipboardList, MessageSquarePlus, Play, RefreshCw } from 'lucide-react';
import type { PlanProposal } from '../../../src/types';

export interface PlanReviewCardProps {
  plan: PlanProposal;
  onAnnotateStep: (planId: string, stepId: string, note: string) => Promise<void>;
  onApprovePlan: (planId: string, mode: 'execute' | 'revise') => Promise<void>;
}

const STATUS_BADGE: Record<PlanProposal['status'], { label: string; colorClass: string }> = {
  draft: {
    label: '草稿待审',
    colorClass: 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]',
  },
  awaiting_approval: {
    label: '待批注放行',
    colorClass:
      'bg-[color-mix(in_srgb,var(--status-warn)_15%,transparent)] text-[var(--status-warn)]',
  },
  revised: {
    label: '已按批注修订',
    colorClass:
      'bg-[color-mix(in_srgb,var(--status-info)_15%,transparent)] text-[var(--status-info)]',
  },
  approved: {
    label: '已批准执行',
    colorClass:
      'bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]',
  },
  rejected: {
    label: '已驳回',
    colorClass:
      'bg-[color-mix(in_srgb,var(--status-danger)_15%,transparent)] text-[var(--status-danger)]',
  },
};

export const PlanReviewCard: React.FC<PlanReviewCardProps> = ({
  plan,
  onAnnotateStep,
  onApprovePlan,
}) => {
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const badge = STATUS_BADGE[plan.status] ?? STATUS_BADGE.awaiting_approval;
  const isFinalized = plan.status === 'approved' || plan.status === 'rejected';

  const openEditor = (stepId: string, existing?: string) => {
    setEditingStepId(stepId);
    setDraftNote(existing ?? '');
  };

  const handleSaveNote = async (stepId: string) => {
    setBusyAction(stepId);
    try {
      await onAnnotateStep(plan.id, stepId, draftNote.trim());
      setEditingStepId(null);
      setDraftNote('');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDecision = async (mode: 'revise' | 'execute') => {
    setBusyAction(mode);
    try {
      await onApprovePlan(plan.id, mode);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="my-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ClipboardList className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
            {plan.title}
          </span>
          {plan.plannerModelId && (
            <span className="text-[11px] omni-mono text-[var(--fg-muted)] hidden min-[720px]:inline truncate">
              · {plan.plannerModelId}
            </span>
          )}
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${badge.colorClass}`}>
          {badge.label}
        </span>
      </div>

      {plan.summary && (
        <div className="px-3 py-2 text-xs text-[var(--fg-muted)] border-b border-[var(--border-subtle)]">
          {plan.summary}
        </div>
      )}

      <div className="divide-y divide-[var(--border-subtle)]">
        {plan.steps.map((step) => {
          const isEditing = editingStepId === step.id;
          return (
            <div key={step.id} className="px-3 py-2 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--fg-primary)]">
                    <span className="omni-mono text-[var(--accent)] tabular-nums">
                      {step.index}.
                    </span>
                    <span>{step.title}</span>
                    {step.status === 'completed' && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-ok)] shrink-0" />
                    )}
                  </div>
                  {step.description && (
                    <p className="text-xs text-[var(--fg-muted)] mt-0.5 pl-4">
                      {step.description}
                    </p>
                  )}
                  {step.targetFiles && step.targetFiles.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1 pl-4">
                      {step.targetFiles.map((f) => (
                        <span
                          key={f}
                          className="px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[10px] omni-mono bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--fg-muted)]"
                        >
                          {f}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {!isFinalized && (
                  <button
                    type="button"
                    onClick={() =>
                      isEditing ? setEditingStepId(null) : openEditor(step.id, step.annotation)
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] shrink-0 cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3 h-3 text-[var(--status-warn)]" />
                    <span>💬 批注</span>
                  </button>
                )}
              </div>

              {step.annotation && !isEditing && (
                <div className="ml-4 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] text-xs text-[var(--status-warn)]">
                  💬 批注：{step.annotation}
                </div>
              )}

              {isEditing && (
                <div className="ml-4 flex items-center gap-1.5">
                  <input
                    type="text"
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSaveNote(step.id);
                      }
                    }}
                    placeholder="输入对此步骤的修改意见或约束..."
                    className="flex-1 px-2 py-1 text-xs rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyAction === step.id}
                    onClick={() => handleSaveNote(step.id)}
                    className="px-2.5 py-1 rounded-[var(--radius-sm)] text-xs bg-[var(--accent)] text-[var(--bg-canvas)] font-medium cursor-pointer"
                  >
                    保存
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!isFinalized && (
        <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleDecision('revise')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] text-[var(--status-warn)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>🔄 按批注修订计划</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleDecision('execute')}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--status-ok)] text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>▶ 带着批注放行执行</span>
          </button>
        </div>
      )}
    </div>
  );
};
