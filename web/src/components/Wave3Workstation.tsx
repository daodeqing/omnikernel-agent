import React, { useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  Brain,
  Check,
  CheckCircle2,
  Compass,
  FileOutput,
  Globe,
  HelpCircle,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GrillSessionState,
  MemoryRecord,
  ResearchRunView,
  SkillIndexEntry,
  SkillScanRejection,
} from '../../../src/types';
import { useI18n } from '../lib/i18n';
import { api } from '../lib/api';
import { SkillDirectories } from './SkillDirectories';

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

function shortId(id: string): string {
  return id.length > 10 ? id.slice(0, 8) : id;
}

const DISABLED_PRIMARY_BTN =
  'disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100';

export interface GrillInterviewPanelProps {
  interviews: GrillSessionState[];
  busy: boolean;
  onStartGrill: (topic: string) => Promise<void>;
  onAnswerGrill: (
    grillId: string,
    answers: Array<{ questionId: string; selectedOptionId?: string; answer?: string; skip?: boolean }>,
  ) => Promise<void>;
  onRejectGrill: (grillId: string, reason?: string) => Promise<void>;
  onCancelGrill: (grillId: string) => Promise<void>;
  onStartResearchFromBrief: (grill: GrillSessionState) => Promise<void>;
}

export const GrillInterviewPanel: React.FC<GrillInterviewPanelProps> = ({
  interviews,
  busy,
  onStartGrill,
  onAnswerGrill,
  onRejectGrill,
  onCancelGrill,
  onStartResearchFromBrief,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const [topic, setTopic] = useState('');
  const [draftAnswers, setDraftAnswers] = useState<Record<string, { optionId?: string; text: string }>>({});
  const [revisingId, setRevisingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const active = interviews[0] ?? null;

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic.trim() || busy) return;
    const t = topic.trim();
    setTopic('');
    await onStartGrill(t);
  };

  const handleSubmitActiveRound = async () => {
    if (!active || submitting) return;
    const activeQuestions = active.questions.filter((q) => active.activeQuestionIds.includes(q.id));
    const payload = activeQuestions.map((q) => {
      const d = draftAnswers[q.id];
      if (d?.text?.trim()) {
        return { questionId: q.id, answer: d.text.trim(), selectedOptionId: d.optionId };
      }
      return {
        questionId: q.id,
        selectedOptionId: d?.optionId || q.recommendation,
      };
    });
    if (payload.length === 0) return;
    setSubmitting(true);
    try {
      await onAnswerGrill(active.grillId, payload);
      setDraftAnswers({});
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkipQuestion = async (questionId: string) => {
    if (!active || submitting) return;
    setSubmitting(true);
    try {
      await onAnswerGrill(active.grillId, [{ questionId, skip: true }]);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviseSubmit = async (questionId: string) => {
    if (!active || submitting) return;
    const d = draftAnswers[questionId];
    if (!d?.optionId && !d?.text?.trim()) return;
    setSubmitting(true);
    try {
      await onAnswerGrill(active.grillId, [
        {
          questionId,
          ...(d.optionId ? { selectedOptionId: d.optionId } : {}),
          ...(d.text?.trim() ? { answer: d.text.trim() } : {}),
        },
      ]);
      setRevisingId(null);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-3 text-xs"
      data-testid="grill-interview-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--fg-primary)] min-w-0">
          <HelpCircle className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <span className="truncate">
            {isEn ? 'Decision Interview' : '决策访谈'}
          </span>
        </div>
        {active && (
          <span
            data-testid="grill-status-badge"
            className="px-2 py-0.5 rounded-full text-[10px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] shrink-0"
          >
            {active.status} · R{active.currentRound}
          </span>
        )}
      </div>

      <form
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
        }}
        onSubmit={(e) => void handleStart(e)}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          data-testid="grill-topic-input"
          placeholder={isEn ? 'Interview topic' : '访谈主题'}
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={!topic.trim() || busy}
          data-testid="grill-start-btn"
          className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
        >
          {isEn ? 'Start' : '发起访谈'}
        </button>
      </form>

      {active && (
        <div className="space-y-2.5">
          <div className="text-[11px] text-[var(--fg-muted)] flex flex-wrap items-center justify-between gap-1">
            <span
              className="font-medium text-[var(--fg-primary)] truncate"
              title={`${active.topic} (${active.formTransport})`}
            >
              {active.topic}
            </span>
          </div>

          {active.facts.length > 0 && (
            <details className="rounded-lg bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px]">
              <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-[var(--fg-muted)] select-none">
                {isEn
                  ? `Checked facts (${active.facts.length})`
                  : `已核查事实 (${active.facts.length})`}
              </summary>
              <div className="mt-1.5 space-y-1">
                {active.facts.map((f) => (
                  <div key={f.id} className="text-[11px] text-[var(--fg-muted)] leading-snug">
                    • [{f.source}] {f.summary}
                  </div>
                ))}
              </div>
            </details>
          )}

          {active.status === 'waiting_input' && (
            <div className="space-y-2">
              {active.questions
                .filter((q) => active.activeQuestionIds.includes(q.id))
                .map((q) => {
                  const currentDraft = draftAnswers[q.id] ?? {
                    optionId: q.selectedOptionId || q.recommendation,
                    text: '',
                  };
                  return (
                    <div
                      key={q.id}
                      data-grill-question={q.id}
                      className="rounded-lg bg-[var(--bg-canvas)] p-2.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium text-[var(--fg-primary)] leading-snug">
                          {q.prompt}
                        </div>
                        {q.status === 'needs_reconfirm' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] border border-[var(--status-warn)]/40 text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] shrink-0">
                            {isEn ? 'Needs reconfirm' : '待复核'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--fg-muted)]">{q.tradeoff}</div>
                      <div className="space-y-1">
                        {q.options.map((opt) => {
                          const selected = currentDraft.optionId === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-grill-option={`${q.id}:${opt.id}`}
                              onClick={() =>
                                setDraftAnswers((prev) => ({
                                  ...prev,
                                  [q.id]: { optionId: opt.id, text: prev[q.id]?.text ?? '' },
                                }))
                              }
                              className={`w-full text-left px-2 py-1.5 rounded-[var(--radius-sm)] border text-[11px] cursor-pointer transition-colors ${
                                selected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--fg-primary)]'
                                  : 'border-transparent bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-medium">{opt.label}</span>
                                {q.recommendation === opt.id && (
                                  <span className="text-[10px] text-[var(--accent)] shrink-0">
                                    {isEn ? 'Recommended' : '建议'}
                                  </span>
                                )}
                              </div>
                              {opt.tradeoff && (
                                <div className="text-[10px] text-[var(--fg-muted)] mt-0.5">
                                  {opt.tradeoff}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={currentDraft.text}
                          onChange={(e) =>
                            setDraftAnswers((prev) => ({
                              ...prev,
                              [q.id]: {
                                optionId: currentDraft.optionId,
                                text: e.target.value,
                              },
                            }))
                          }
                          placeholder={isEn ? 'Custom answer' : '自定义回答'}
                          className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSkipQuestion(q.id)}
                          className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer shrink-0"
                        >
                          {isEn ? 'Skip' : '跳过'}
                        </button>
                      </div>
                    </div>
                  );
                })}

              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="grill-reject-btn"
                    onClick={() => void onRejectGrill(active.grillId)}
                    className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 text-[var(--status-danger)] text-[11px] cursor-pointer"
                  >
                    {isEn ? 'Reject' : '拒绝'}
                  </button>
                  <button
                    type="button"
                    data-testid="grill-cancel-btn"
                    onClick={() => void onCancelGrill(active.grillId)}
                    className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--fg-muted)] text-[11px] cursor-pointer"
                  >
                    {isEn ? 'Cancel' : '取消'}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  data-testid="grill-submit-round-btn"
                  onClick={() => void handleSubmitActiveRound()}
                  className={`px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                >
                  {isEn ? 'Confirm Round' : '确认本轮决定'}
                </button>
              </div>
            </div>
          )}

          {/* Answered decisions with revision support */}
          {(() => {
            const answeredQs = active.questions.filter(
              (q) => q.status === 'answered' || q.status === 'skipped',
            );
            if (answeredQs.length === 0) return null;
            return (
              <details
                open={active.status !== 'waiting_input'}
                className="rounded-lg bg-[var(--bg-canvas)] px-2.5 py-2 space-y-1.5"
              >
                <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-[var(--fg-muted)] select-none">
                  {isEn
                    ? `Recorded Decisions (${answeredQs.length})`
                    : `已记录决策 (${answeredQs.length})`}
                </summary>
                <div className="mt-1.5 space-y-1.5">
                  {answeredQs.map((q) => (
                    <div key={q.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-[var(--fg-primary)] truncate">
                          {q.id}: {q.answer || '(skipped)'}
                        </span>
                        {active.status !== 'cancelled' && active.status !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => setRevisingId(revisingId === q.id ? null : q.id)}
                            className="text-[10px] text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                          >
                            {isEn ? 'Revise' : '改答'}
                          </button>
                        )}
                      </div>
                      {revisingId === q.id && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={draftAnswers[q.id]?.text ?? ''}
                            onChange={(e) =>
                              setDraftAnswers((prev) => ({
                                ...prev,
                                [q.id]: { text: e.target.value },
                              }))
                            }
                            placeholder={isEn ? 'New decision' : '修改决定'}
                            className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-surface)] text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => void handleReviseSubmit(q.id)}
                            className="px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] cursor-pointer"
                          >
                            {isEn ? 'Apply' : '更新'}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            );
          })()}

          {active.status === 'completed' && active.brief && (
            <div
              className="rounded-lg border border-[var(--status-ok)]/35 bg-[color-mix(in_srgb,var(--status-ok)_6%,var(--bg-canvas))] p-2.5 space-y-2"
              data-testid="grill-brief-card"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--status-ok)] inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{isEn ? 'Decision Brief Ready' : '决策摘要已生成'}</span>
                </span>
                <span className="text-[10px] text-[var(--fg-muted)]">
                  {isEn ? 'Not auto-run' : '未自动授权执行'}
                </span>
              </div>
              <div className="space-y-1 text-[11px] text-[var(--fg-primary)]">
                <div>
                  <strong>{isEn ? 'Goals:' : '目标：'}</strong> {active.brief.goals.join(' · ')}
                </div>
                <div>
                  <strong>{isEn ? 'Non-Goals:' : '非目标：'}</strong>{' '}
                  {active.brief.nonGoals.join(' · ')}
                </div>
                <div>
                  <strong>{isEn ? 'Constraints:' : '约束：'}</strong>{' '}
                  {active.brief.constraints.join(' · ')}
                </div>
                <div>
                  <strong>{isEn ? 'Acceptance:' : '验收：'}</strong>{' '}
                  {active.brief.acceptanceCriteria.join(' · ')}
                </div>
              </div>
              <button
                type="button"
                data-testid="grill-start-research-btn"
                onClick={() => void onStartResearchFromBrief(active)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium cursor-pointer"
              >
                <Compass className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{isEn ? 'Start Research' : '进入研究'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export interface ResearchPanelProps {
  runs: ResearchRunView[];
  busy: boolean;
  onPlanResearch: (input: { topic: string; queries?: string[]; allowedDomains?: string[] }) => Promise<void>;
  onUpdatePlan: (
    researchId: string,
    patch: { queries?: string[]; allowedDomains?: string[]; maxRounds?: number; maxPages?: number },
  ) => Promise<void>;
  onRunResearch: (researchId: string, pauseAfterRound?: number) => Promise<void>;
  onPauseResearch: (researchId: string) => Promise<void>;
  onCancelResearch: (researchId: string) => Promise<void>;
  onExportResearch: (researchId: string, filePath: string) => Promise<void>;
  onOpenCitation: (citationId: string) => Promise<void>;
  onSaveMemoryCandidate: (input: {
    title: string;
    content: string;
    sourceId: string;
    sourceCitationId?: string;
  }) => Promise<void>;
}

export const ResearchPanel: React.FC<ResearchPanelProps> = ({
  runs,
  busy,
  onPlanResearch,
  onUpdatePlan,
  onRunResearch,
  onPauseResearch,
  onCancelResearch,
  onExportResearch,
  onOpenCitation,
  onSaveMemoryCandidate,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const [topic, setTopic] = useState('');
  const [domainsDraft, setDomainsDraft] = useState('');
  const [queriesDraft, setQueriesDraft] = useState('');
  const [exportPath, setExportPath] = useState('research-report.md');
  const [editingRunId, setEditingRunId] = useState<string | null>(null);

  const active = runs[0] ?? null;

  const beginEdit = (run: ResearchRunView) => {
    setEditingRunId(run.researchId);
    setDomainsDraft(run.config.allowedDomains.join(', '));
    setQueriesDraft(run.config.queries.join('\n'));
  };

  const handleSavePlan = async () => {
    if (!active) return;
    const allowedDomains = domainsDraft
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const queries = queriesDraft
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    await onUpdatePlan(active.researchId, { allowedDomains, queries });
    setEditingRunId(null);
  };

  return (
    <div className="space-y-3 text-xs" data-testid="research-panel">
      <form
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!topic.trim() || busy) return;
          const t = topic.trim();
          setTopic('');
          void onPlanResearch({ topic: t });
        }}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          data-testid="research-topic-input"
          placeholder={isEn ? 'Research topic' : '研究主题'}
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={!topic.trim() || busy}
          data-testid="research-plan-btn"
          className={`px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
        >
          {isEn ? 'Plan' : '拟定计划'}
        </button>
      </form>

      {!active ? (
        <div className="py-6 text-center text-[var(--fg-muted)]">
          {isEn ? 'No research runs' : '暂无研究'}
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--fg-primary)] truncate">{active.topic}</div>
              {(active.status !== 'planned' ||
                active.config.completedRounds > 0 ||
                active.config.fetchedPages > 0) && (
                <div className="text-[10px] text-[var(--fg-muted)] omni-mono mt-0.5">
                  {active.config.completedRounds}/{active.config.maxRounds} rounds ·{' '}
                  {active.config.fetchedPages}/{active.config.maxPages} pages
                </div>
              )}
            </div>
            <span
              data-testid="research-status-badge"
              className="px-2 py-0.5 rounded-full text-[10px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] shrink-0"
            >
              {active.status}
            </span>
          </div>

          <details
            open={active.status !== 'completed' || editingRunId === active.researchId}
            className="rounded-lg bg-[var(--bg-canvas)] p-2.5 space-y-1.5 text-[11px]"
          >
            <summary className="cursor-pointer list-none flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--fg-primary)] inline-flex items-center gap-1">
                <Globe className="w-3 h-3 text-[var(--accent)]" strokeWidth={1.5} />
                <span>{isEn ? 'Scope & Queries' : '域名与查询'}</span>
              </span>
              {active.status !== 'completed' && active.status !== 'cancelled' && (
                <button
                  type="button"
                  data-testid="research-edit-plan-btn"
                  onClick={(e) => {
                    e.preventDefault();
                    if (editingRunId === active.researchId) setEditingRunId(null);
                    else beginEdit(active);
                  }}
                  className="text-[10px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {editingRunId === active.researchId
                    ? isEn
                      ? 'Close'
                      : '收起'
                    : isEn
                      ? 'Edit Scope'
                      : '修改范围'}
                </button>
              )}
            </summary>

            {editingRunId === active.researchId ? (
              <div className="space-y-1.5 pt-1">
                <label className="block text-[10px] text-[var(--fg-muted)]">
                  {isEn ? 'Allowed domains' : '允许域名'}
                </label>
                <input
                  type="text"
                  value={domainsDraft}
                  onChange={(e) => setDomainsDraft(e.target.value)}
                  data-testid="research-domains-input"
                  placeholder="example.com"
                  className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-surface)] text-[11px] omni-mono"
                />
                <label className="block text-[10px] text-[var(--fg-muted)]">
                  {isEn ? 'Queries' : '查询词'}
                </label>
                <textarea
                  rows={2}
                  value={queriesDraft}
                  onChange={(e) => setQueriesDraft(e.target.value)}
                  data-testid="research-queries-input"
                  placeholder={isEn ? 'Queries' : '查询词'}
                  className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] omni-mono"
                />
                <button
                  type="button"
                  data-testid="research-save-plan-btn"
                  onClick={() => void handleSavePlan()}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium cursor-pointer"
                >
                  {isEn ? 'Save' : '保存'}
                </button>
              </div>
            ) : (
              <div className="space-y-0.5 text-[var(--fg-muted)] break-all pt-1">
                <div>
                  <strong>{isEn ? 'Domains:' : '允许域：'}</strong>{' '}
                  {active.config.allowedDomains.length > 0
                    ? active.config.allowedDomains.join(', ')
                    : isEn
                      ? 'Local only'
                      : '仅本地'}
                </div>
                <div>
                  <strong>{isEn ? 'Queries:' : '查询词：'}</strong>{' '}
                  {active.config.queries.join(' | ')}
                </div>
              </div>
            )}
          </details>

          <div className="flex flex-wrap items-center gap-1.5">
            {(active.status === 'planned' || active.status === 'paused') && (
              <button
                type="button"
                disabled={busy}
                data-testid="research-run-btn"
                onClick={() => void onRunResearch(active.researchId)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium disabled:opacity-50 cursor-pointer"
              >
                <Play className="w-3 h-3" strokeWidth={1.5} />
                <span>
                  {active.status === 'paused'
                    ? isEn
                      ? 'Resume Research'
                      : '继续研究'
                    : isEn
                      ? 'Run Research'
                      : '开始研究'}
                </span>
              </button>
            )}
            {active.status === 'planned' && active.config.queries.length > 1 && (
              <button
                type="button"
                disabled={busy}
                data-testid="research-step-round-btn"
                onClick={() => void onRunResearch(active.researchId, 1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] text-[11px] cursor-pointer"
              >
                <Pause className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Run 1 Round & Pause' : '跑 1 轮后暂停'}</span>
              </button>
            )}
            {active.status === 'running' && (
              <button
                type="button"
                data-testid="research-pause-btn"
                onClick={() => void onPauseResearch(active.researchId)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/40 text-[var(--status-warn)] text-[11px] cursor-pointer"
              >
                <Pause className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Pause' : '暂停'}</span>
              </button>
            )}
            {active.status !== 'completed' && active.status !== 'cancelled' && (
              <button
                type="button"
                data-testid="research-cancel-btn"
                onClick={() => void onCancelResearch(active.researchId)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--fg-muted)] text-[11px] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Cancel' : '取消'}</span>
              </button>
            )}
          </div>

          {active.report && (
            <div className="space-y-3 pt-1 border-t border-[var(--border-subtle)]" data-testid="research-report-view">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] omni-mono text-[var(--fg-muted)]">
                <span>
                  {isEn ? 'Sources' : '来源'}: {active.report.sources.length}
                  {active.report.deduplicatedCount > 0
                    ? ` (${isEn ? 'dedup' : '去重'}: ${active.report.deduplicatedCount})`
                    : ''}
                </span>
                <span
                  className={
                    active.report.allCitationsVerified
                      ? 'text-[var(--status-ok)]'
                      : 'text-[var(--status-warn)]'
                  }
                >
                  {active.report.allCitationsVerified
                    ? isEn
                      ? 'Citations verified'
                      : '引用校验通过'
                    : isEn
                      ? 'Citation warning'
                      : '引用需复核'}
                </span>
              </div>

              {/* Claims */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
                  {isEn ? 'Claims & Evidence' : '主张与证据'}
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {active.report.claims.map((c) => (
                    <div
                      key={c.claimId}
                      data-claim-status={c.status}
                      className="py-2 first:pt-0 last:pb-0 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                            c.status === 'direct_support'
                              ? 'bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]'
                              : c.status === 'conflict'
                                ? 'bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[var(--status-danger)]'
                                : c.status === 'inference'
                                  ? 'bg-[color-mix(in_srgb,var(--status-info)_12%,transparent)] text-[var(--status-info)]'
                                  : 'bg-[color-mix(in_srgb,var(--status-warn)_12%,transparent)] text-[var(--status-warn)]'
                          }`}
                        >
                          {c.status}
                        </span>
                        {c.status === 'direct_support' && (
                          <button
                            type="button"
                            data-testid="research-save-memory-btn"
                            onClick={() =>
                              void onSaveMemoryCandidate({
                                title: active.topic.slice(0, 80),
                                content: c.statement,
                                sourceId: active.researchId,
                                sourceCitationId: c.citationIds[0],
                              })
                            }
                            className="text-[10px] text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                          >
                            {isEn ? '+ Memory' : '+ 存为记忆'}
                          </button>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--fg-primary)] leading-snug break-words">
                        {c.statement}
                      </div>
                      {c.conflictDetails && (
                        <div className="text-[10px] text-[var(--status-danger)]">
                          {c.conflictDetails}
                        </div>
                      )}
                      {c.citationIds.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {c.citationIds.map((cid) => (
                            <button
                              key={cid}
                              type="button"
                              title={cid}
                              data-research-citation-id={cid}
                              onClick={() => void onOpenCitation(cid)}
                              className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] omni-mono text-[10px] hover:underline cursor-pointer"
                            >
                              [{shortId(cid)}]
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Gaps */}
              {active.report.gaps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--status-warn)]">
                    {isEn ? 'Gaps / Unreachable Links' : '证据缺口与不可访问链接'} (
                    {active.report.gaps.length})
                  </div>
                  {active.report.gaps.map((g, idx) => (
                    <div
                      key={idx}
                      className="rounded border border-[var(--status-warn)]/30 bg-[color-mix(in_srgb,var(--status-warn)_8%,var(--bg-canvas))] px-2 py-1 text-[10px] text-[var(--status-warn)] break-all"
                    >
                      [{g.reason}] {g.url || g.query || ''} — {g.detail}
                    </div>
                  ))}
                </div>
              )}

              {/* Guarded export */}
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={exportPath}
                  onChange={(e) => setExportPath(e.target.value)}
                  placeholder={isEn ? 'Export path' : '导出路径'}
                  className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono"
                />
                <button
                  type="button"
                  onClick={() => void onExportResearch(active.researchId, exportPath)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] text-[11px] cursor-pointer shrink-0"
                >
                  <FileOutput className="w-3 h-3" strokeWidth={1.5} />
                  <span>{isEn ? 'Export' : '导出文件'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface MemoryPanelProps {
  memories: MemoryRecord[];
  disabledForTurn: boolean;
  onToggleDisableForTurn: () => void;
  onRefresh: () => Promise<void>;
  onPropose: (input: { title: string; content: string; scope?: 'space' | 'branch' | 'worktree'; branchRef?: string }) => Promise<void>;
  onConfirm: (memoryId: string) => Promise<void>;
  onDisable: (memoryId: string, nextStatus: 'confirmed' | 'disabled') => Promise<void>;
  onForget: (memoryId: string) => Promise<void>;
  onSearch: (query: string) => Promise<MemoryRecord[]>;
}

export const MemoryPanel: React.FC<MemoryPanelProps> = ({
  memories,
  disabledForTurn,
  onToggleDisableForTurn,
  onRefresh,
  onPropose,
  onConfirm,
  onDisable,
  onForget,
  onSearch,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState<MemoryRecord[] | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await onSearch(searchQ);
    setSearchResults(res);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;
    await onPropose({ title: newTitle.trim(), content: newContent.trim(), scope: 'space' });
    setNewTitle('');
    setNewContent('');
    setShowAddForm(false);
    setSearchResults(null);
  };

  const displayed = searchResults ?? memories;
  const activeMemories = displayed.filter((m) => m.status !== 'disabled');
  const disabledMemories = displayed.filter((m) => m.status === 'disabled');
  const shouldFoldDisabled =
    searchResults === null && activeMemories.length > 0 && disabledMemories.length > 0;
  const visibleMemories = shouldFoldDisabled
    ? showDisabled
      ? [...activeMemories, ...disabledMemories]
      : activeMemories
    : displayed;

  return (
    <div className="space-y-3 text-xs" data-testid="memory-panel">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--fg-primary)] inline-flex items-center gap-1.5">
          <Brain className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span>{isEn ? 'Memory' : '长期记忆'}</span>
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className={`px-2 py-0.5 rounded-[var(--radius-sm)] border text-[10px] cursor-pointer ${
              showAddForm
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            {isEn ? '+ Add' : '+ 添加'}
          </button>
          <button
            type="button"
            data-testid="memory-next-turn"
            aria-pressed={disabledForTurn}
            onClick={onToggleDisableForTurn}
            className={`px-2 py-0.5 rounded-[var(--radius-sm)] border text-[10px] cursor-pointer ${
              disabledForTurn
                ? 'border-[var(--status-warn)] text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)]'
                : 'border-[var(--border-subtle)] text-[var(--fg-muted)]'
            }`}
          >
            {disabledForTurn
              ? isEn
                ? 'Off next turn'
                : '下次停用'
              : isEn
                ? 'Skip once'
                : '下次禁用'}
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchResults(null);
              void onRefresh();
            }}
            aria-label={isEn ? 'Refresh memories' : '刷新记忆'}
            className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <form
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
        }}
        onSubmit={(e) => void handleSearch(e)}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          data-testid="memory-search-input"
          placeholder={isEn ? 'Search memories' : '搜索记忆'}
          className="flex-1 min-w-0 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs"
        />
        <button
          type="submit"
          data-testid="memory-search-btn"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs cursor-pointer shrink-0"
        >
          <Search className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Recall' : '检索'}</span>
        </button>
      </form>

      {showAddForm && (
        <form
          onKeyDown={(e) => {
            if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-1.5"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder={isEn ? 'Title' : '标题'}
            className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px]"
          />
          <div className="flex gap-1.5">
            <input
              type="text"
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder={isEn ? 'Content' : '记忆内容'}
              className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px]"
            />
            <button
              type="submit"
              disabled={!newTitle.trim() || !newContent.trim()}
              className={`px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
            >
              {isEn ? 'Propose' : '添加'}
            </button>
          </div>
        </form>
      )}

      {displayed.length === 0 ? (
        <div className="py-6 text-center text-[var(--fg-muted)]">
          {isEn ? 'No memories' : '暂无记忆'}
        </div>
      ) : (
        <div className="space-y-2">
          {visibleMemories.map((m) => (
            <div
              key={m.memory_id}
              data-memory-row={m.memory_id}
              data-memory-status={m.status}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-[var(--fg-primary)] truncate">{m.title}</div>
                  <div className="text-[10px] text-[var(--fg-muted)] omni-mono">
                    {m.scope}
                    {m.branch_ref ? `:${m.branch_ref}` : ''} · {m.source_type}
                  </div>
                </div>
                <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--bg-canvas)] text-[var(--fg-muted)] shrink-0">
                  {m.status}
                </span>
              </div>
              <div className="text-[11px] text-[var(--fg-primary)] break-words leading-snug">
                {m.content}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {m.status === 'candidate' && (
                  <button
                    type="button"
                    data-memory-confirm={m.memory_id}
                    onClick={() => void onConfirm(m.memory_id)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] cursor-pointer"
                  >
                    <Check className="w-3 h-3" strokeWidth={1.5} />
                    <span>{isEn ? 'Confirm' : '确认记住'}</span>
                  </button>
                )}
                {(m.status === 'confirmed' || m.status === 'disabled') && (
                  <button
                    type="button"
                    onClick={() =>
                      void onDisable(
                        m.memory_id,
                        m.status === 'confirmed' ? 'disabled' : 'confirmed',
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] text-[var(--fg-muted)] cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5" strokeWidth={1.5} />
                    <span>
                      {m.status === 'confirmed'
                        ? isEn
                          ? 'Disable'
                          : '停用'
                        : isEn
                          ? 'Re-enable'
                          : '启用'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-memory-forget={m.memory_id}
                  title={isEn ? 'Permanently deletes this memory' : '永久删除此记忆'}
                  onClick={() => void onForget(m.memory_id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--status-danger)]/35 text-[10px] text-[var(--status-danger)] cursor-pointer"
                >
                  <Trash2 className="w-2.5 h-2.5" strokeWidth={1.5} />
                  <span>{isEn ? 'Forget' : '彻底遗忘'}</span>
                </button>
              </div>
            </div>
          ))}
          {shouldFoldDisabled && (
            <button
              type="button"
              onClick={() => setShowDisabled((v) => !v)}
              className="w-full py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              {showDisabled
                ? isEn
                  ? 'Hide disabled'
                  : '收起已停用'
                : `+${disabledMemories.length} ${isEn ? 'disabled' : '已停用'}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export interface SkillsPanelProps {
  skills: SkillIndexEntry[];
  rejections: SkillScanRejection[];
  onRefresh: () => Promise<void>;
  sessionId: string;
  spaceId?: string;
  onUseSkill?: (skillKey: string) => void;
  onTrustSkill: (skillKey: string, expectedHash: string) => Promise<void>;
  onRevokeSkill: (skillKey: string) => Promise<void>;
  onReadSkillBody: (skillKey: string) => Promise<string>;
}

export const SkillsPanel: React.FC<SkillsPanelProps> = ({
  skills,
  rejections,
  onRefresh,
  onTrustSkill,
  sessionId,
  spaceId,
  onUseSkill,
  onRevokeSkill,
  onReadSkillBody,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewBody, setPreviewBody] = useState<string>('');
  const [previewError, setPreviewError] = useState<string>('');

  const [reviewedHash, setReviewedHash] = useState('');
  const [filter, setFilter] = useState('');
  const handleRead = async (skill: SkillIndexEntry) => {
    const { skillKey } = skill;
    setPreviewError('');
    setReviewedHash('');
    setPreviewKey(null);
    try {
      const review = skill.trustStatus === 'trusted'
        ? { body: await onReadSkillBody(skillKey), contentHash: skill.contentHash }
        : await api.previewSkill(skillKey, sessionId);
      if (review.contentHash !== skill.contentHash) {
        await onRefresh();
        throw new Error(isEn ? 'Version changed. Preview again.' : '文件已变化，请重新预览。');
      }
      setPreviewKey(skillKey);
      setReviewedHash(review.contentHash);
      setPreviewBody(review.body);
    } catch (err) {
      setPreviewKey(skillKey);
      setPreviewBody('');
      setPreviewError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-3 text-xs" data-testid="skills-panel">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--fg-primary)] inline-flex items-center gap-1.5">
          <BookMarked className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span>{isEn ? 'Skills' : '技能'}</span>
        </span>
        <button
          type="button"
          onClick={() => void onRefresh()}
          aria-label={isEn ? 'Rescan skills' : '重新扫描技能'}
          className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
        </button>
      </div>

      <SkillDirectories sessionId={sessionId} spaceId={spaceId} onRefresh={onRefresh} />
      <input type="search" data-testid="skill-filter" value={filter} onChange={e => setFilter(e.target.value)}
        aria-label={isEn ? 'Filter skills' : '筛选技能'} placeholder={isEn ? 'Filter skills' : '筛选技能'}
        className="w-full min-w-0 p-2 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)]" />
      <div className="space-y-2 [overflow-wrap:anywhere]">
        {skills.filter(s => (s.name + ' ' + s.description).toLowerCase().includes(filter.trim().toLowerCase())).map((s) => (
          <div
            key={s.skillKey}
            data-skill-row={s.skillKey}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-1.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-[var(--fg-primary)] flex items-center gap-1.5">
                  <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                  <span className="truncate">{s.name}</span>
                  <span className="text-[10px] omni-mono text-[var(--fg-muted)]">{isEn ? { project: 'Project', user: 'Personal', builtin: 'Built-in' }[s.scope] : { project: '当前项目', user: '个人', builtin: '内置' }[s.scope]}</span>
                </div>
                <details className="text-[10px] text-[var(--fg-muted)] mt-1">
                  <summary className="cursor-pointer select-none">{isEn ? 'Version' : '文件与版本'}</summary>
                  {(s.references.length > 0 || s.scripts.length > 0) && (
                    <div>
                      {s.references.length > 0 && `${isEn ? 'Refs' : '参考'} ${s.references.length}`}
                      {s.references.length > 0 && s.scripts.length > 0 ? ' · ' : ''}
                      {s.scripts.length > 0 &&
                        `${isEn ? 'Scripts' : '脚本'} ${s.scripts.length}`}
                    </div>
                  )}
                  <div className="omni-mono" title={s.contentHash}>
                    SHA-256 {s.contentHash.slice(0, 12)}
                  </div>
                </details>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                  s.trustStatus === 'trusted'
                    ? 'text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)]'
                    : 'text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)]'
                }`}
              >
                {s.trustStatus === 'trusted' ? (
                  <ShieldCheck className="w-3 h-3" strokeWidth={1.5} />
                ) : (
                  <ShieldAlert className="w-3 h-3" strokeWidth={1.5} />
                )}
                <span>{isEn ? { trusted: 'Trusted', untrusted: 'Not trusted', trust_stale: 'Changed' }[s.trustStatus]
                  : { trusted: '已信任', untrusted: '未信任', trust_stale: '内容已更改' }[s.trustStatus]}</span>
              </span>
            </div>

            {s.hasConflict && (
              <div className="text-[10px] text-[var(--status-warn)] inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span>
                  {isEn ? 'Name conflict with' : '同名冲突：'} {s.conflictsWith.join(', ')}
                </span>
              </div>
            )}

            <div className="text-[11px] text-[var(--fg-muted)] leading-snug">{s.description}</div>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {s.scope !== 'builtin' && s.trustStatus !== 'trusted' && (
                <button
                  type="button"
                  data-testid="trust-reviewed"
                  disabled={previewKey !== s.skillKey || reviewedHash !== s.contentHash}
                  title={isEn ? 'Review the current version first' : '请先预览当前版本'}
                  onClick={() => void onTrustSkill(s.skillKey, reviewedHash)}
                  className="px-2 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] cursor-pointer disabled:opacity-50"
                >
                  {s.trustStatus === 'trust_stale'
                    ? isEn
                      ? 'Re-trust'
                      : '变更后重新信任'
                    : isEn
                      ? 'Trust'
                      : '信任技能'}
                </button>
              )}
              {s.scope !== 'builtin' && s.trustStatus === 'trusted' && (
                <button
                  type="button"
                  onClick={() => void onRevokeSkill(s.skillKey)}
                  className="px-2 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] text-[var(--fg-muted)] cursor-pointer"
                >
                  {isEn ? 'Revoke' : '撤销信任'}
                </button>
              )}
              {s.trustStatus === 'trusted' && onUseSkill && (
                <button type="button" data-testid="use-skill" className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]"
                  onClick={() => onUseSkill(s.skillKey)}>{isEn ? 'Insert' : '插入对话'}</button>
              )}
              <button
                type="button" data-testid="review-skill"
                onClick={() => void handleRead(s)}
                className="px-2 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] text-[var(--fg-primary)] cursor-pointer"
              >
                {s.trustStatus === 'trusted' ? (isEn ? 'Read' : '查看内容') : (isEn ? 'Preview' : '预览内容')}
              </button>
            </div>

            {previewKey === s.skillKey && (previewError || reviewedHash === s.contentHash) && (
              <div className="pt-1">
                {previewError ? (
                  <div className="text-[10px] text-[var(--status-danger)]">{previewError}</div>
                ) : (
                  <pre data-testid="skill-review" className="m-0 rounded bg-[var(--bg-canvas)] p-2 omni-mono text-[10px] whitespace-pre-wrap [overflow-wrap:anywhere] max-h-52 overflow-y-auto">
                    {previewBody}
                  </pre>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {rejections.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold uppercase text-[var(--status-danger)]">
            {isEn ? 'Rejected Skill Entries' : '已拦截的异常技能项'} ({rejections.length})
          </div>
          {rejections.map((r, i) => (
            <div
              key={i}
              className="rounded border border-[var(--status-danger)]/35 bg-[color-mix(in_srgb,var(--status-danger)_8%,var(--bg-canvas))] px-2 py-1 text-[10px] text-[var(--status-danger)] break-all"
            >
              [{r.code}] {r.reason}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
