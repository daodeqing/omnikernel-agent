import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  FileDiff,
  Layers,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  RecipeSummary,
  ScheduleExecutionRecord,
  ScheduleKind,
  ScheduleMisfirePolicy,
  ScheduleOccurrencePreview,
  ScheduleView,
  SwarmRunRecord,
  SwarmRunView,
  SwarmTaskResult,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

function formatMicroUsd(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toFixed(4)}`;
}

function parseTaskConclusion(resultJson: string | null): string | null {
  if (!resultJson) return null;
  try {
    const parsed = JSON.parse(resultJson) as Partial<SwarmTaskResult>;
    return typeof parsed.conclusion === 'string' && parsed.conclusion.trim()
      ? parsed.conclusion.trim()
      : null;
  } catch {
    return null;
  }
}

export interface SchedulesPanelProps {
  spaceId: string;
  sessionId: string;
  recipes: RecipeSummary[];
  refreshSignal?: number;
  onInboxChanged?: () => void;
}

export const SchedulesPanel: React.FC<SchedulesPanelProps> = ({
  spaceId,
  sessionId,
  recipes,
  refreshSignal = 0,
  onInboxChanged,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';

  const defaultTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const [schedules, setSchedules] = useState<ScheduleView[]>([]);
  const [name, setName] = useState('');
  const [recipeId, setRecipeId] = useState(recipes[0]?.id ?? '');
  const [kind, setKind] = useState<ScheduleKind>('daily');
  const [timeZone, setTimeZone] = useState(defaultTz);
  const [timeOfDay, setTimeOfDay] = useState('09:00');
  const [onceLocalIso, setOnceLocalIso] = useState(() =>
    new Date(Date.now() + 3600_000).toISOString().slice(0, 16),
  );
  const [misfirePolicy, setMisfirePolicy] = useState<ScheduleMisfirePolicy>('skip');
  const [approveReadOnly, setApproveReadOnly] = useState(true);
  const [preview, setPreview] = useState<ScheduleOccurrencePreview[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!recipeId && recipes.length > 0) {
      setRecipeId(recipes[0].id);
    }
  }, [recipes, recipeId]);

  const loadSchedules = useCallback(async () => {
    try {
      const res = await api.listSchedules({ spaceId });
      setSchedules(res.schedules ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [spaceId]);

  useEffect(() => {
    void loadSchedules();
  }, [loadSchedules, refreshSignal]);

  const recentExecutions: ScheduleExecutionRecord[] = schedules
    .flatMap((s) => s.recentExecutions ?? [])
    .sort((a, b) => b.scheduled_for_utc - a.scheduled_for_utc)
    .slice(0, 12);

  const handlePreview = async () => {
    setError(null);
    try {
      const res = await api.previewSchedule({
        scheduleKind: kind,
        timezone: timeZone.trim() || 'UTC',
        dailyTime: kind === 'daily' ? timeOfDay : null,
        onceLocalIso: kind === 'once' ? onceLocalIso : null,
        count: 3,
      });
      setPreview(res.nextOccurrences ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreate = async () => {
    if (!name.trim() || !recipeId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.createSchedule({
        spaceId,
        sessionId,
        name: name.trim(),
        recipeId,
        scheduleKind: kind,
        timezone: timeZone.trim() || 'UTC',
        dailyTime: kind === 'daily' ? timeOfDay : null,
        onceLocalIso: kind === 'once' ? onceLocalIso : null,
        misfirePolicy,
        approveReadOnly,
      });
      setPreview(res.schedule.nextOccurrences ?? []);
      setName('');
      setNotice(
        res.schedule.readOnlyVerified
          ? isEn
            ? 'Schedule created (read-only template verified).'
            : '定时计划已创建（只读模板校验通过）。'
          : isEn
            ? 'Schedule created (non-read-only template: runs will pause in SafetyGuard for approval).'
            : '定时计划已创建（含写操作模板，触发时将挂起在安全审批队列）。',
      );
      await loadSchedules();
      onInboxChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveTemplate = async (scheduleId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.approveScheduleTemplate(scheduleId);
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePause = async (sched: ScheduleView) => {
    setBusy(true);
    setError(null);
    try {
      await api.updateSchedule(sched.schedule_id, {
        paused: sched.paused === 0,
      });
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (scheduleId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteSchedule(scheduleId);
      await loadSchedules();
      onInboxChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTickNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.tickSchedules();
      setNotice(
        isEn
          ? `Checked ${res.checkedCount} schedule(s), executed ${res.executedCount}.`
          : `已检查 ${res.checkedCount} 个计划，触发 ${res.executedCount} 次执行。`,
      );
      await loadSchedules();
      onInboxChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAckExecution = async (executionId: string) => {
    try {
      await api.ackScheduleExecution(executionId);
      await loadSchedules();
      onInboxChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-4 text-xs" data-testid="schedules-panel">
      <div className="px-3 py-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)] flex items-center justify-between gap-2">
        <span>
          {isEn
            ? 'Local scheduler runs only while this daemon is active. Unattended runs are strictly limited to pre-approved read-only templates.'
            : '本地调度仅在本机后台服务在线时触发；无人值守仅允许运行事先批准的只读模板，结果汇总至左侧收件箱。'}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleTickNow()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)] shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Check Due' : '检查到期'}</span>
        </button>
      </div>

      {notice && (
        <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)]">
          {error}
        </div>
      )}

      {/* Create Schedule Form */}
      <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isEn ? 'Schedule name (e.g. Daily UI check)' : '计划名称（如 每日页面巡检）'}
            className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
          />
          <select
            value={recipeId}
            onChange={(e) => setRecipeId(e.target.value)}
            aria-label={isEn ? 'Workflow template' : '工作流模板'}
            className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
          >
            {recipes.length === 0 ? (
              <option value="">{isEn ? 'No YAML workflow found' : '未发现 YAML 模板'}</option>
            ) : (
              recipes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.id})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="grid grid-cols-1 min-[600px]:grid-cols-4 gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ScheduleKind)}
            aria-label={isEn ? 'Cadence' : '调度类型'}
            className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <option value="daily">{isEn ? 'Daily' : '每日定时'}</option>
            <option value="once">{isEn ? 'Once' : '一次性'}</option>
          </select>

          {kind === 'daily' ? (
            <input
              type="time"
              value={timeOfDay}
              onChange={(e) => setTimeOfDay(e.target.value)}
              aria-label={isEn ? 'Time of day' : '每日时间'}
              className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
            />
          ) : (
            <input
              type="datetime-local"
              value={onceLocalIso}
              onChange={(e) => setOnceLocalIso(e.target.value)}
              aria-label={isEn ? 'Run date and time' : '执行时间'}
              className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
            />
          )}

          <input
            type="text"
            value={timeZone}
            onChange={(e) => setTimeZone(e.target.value)}
            placeholder="Asia/Shanghai"
            aria-label={isEn ? 'IANA Timezone' : 'IANA 时区'}
            className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
          />

          <select
            value={misfirePolicy}
            onChange={(e) => setMisfirePolicy(e.target.value as ScheduleMisfirePolicy)}
            aria-label={isEn ? 'Sleep policy' : '休眠补跑策略'}
            className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <option value="skip">{isEn ? 'Sleep: Skip missed' : '休眠：略过错失'}</option>
            <option value="coalesce_once">{isEn ? 'Sleep: Run once' : '休眠：合并补跑一次'}</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={approveReadOnly}
              onChange={(e) => setApproveReadOnly(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>
              {isEn
                ? 'Pre-approve read-only template hash for unattended runs'
                : '预先批准只读模板散列（允许无人值守自动执行）'}
            </span>
          </label>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handlePreview()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{isEn ? 'Preview Next 3' : '预览下三次触发'}</span>
            </button>
            <button
              type="button"
              disabled={busy || !name.trim() || !recipeId}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{isEn ? 'Create Schedule' : '新建定时计划'}</span>
            </button>
          </div>
        </div>

        {preview.length > 0 && (
          <div
            data-testid="schedule-next3-preview"
            className="pt-2 border-t border-[var(--border-subtle)] space-y-1 text-[11px] omni-mono"
          >
            <div className="text-[var(--fg-muted)] font-sans">
              {isEn ? `Next ${preview.length} trigger(s) (${timeZone}):` : `未来 ${preview.length} 次触发预览（${timeZone}）：`}
            </div>
            {preview.map((p, idx) => (
              <div key={p.utcMs} className="flex items-center justify-between gap-2 text-[var(--fg-primary)]">
                <span>
                  #{idx + 1} {p.localDisplay}
                </span>
                <span className="text-[var(--fg-muted)]">{p.isoUtc}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Existing Schedules */}
      <div className="space-y-2">
        {schedules.length === 0 ? (
          <div className="p-4 text-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)]">
            {isEn ? 'No local schedules configured yet.' : '尚未创建本地定时计划。'}
          </div>
        ) : (
          schedules.map((sc) => {
            const isActive = sc.paused === 0;
            return (
              <div
                key={sc.schedule_id}
                className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[var(--fg-primary)]">{sc.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] omni-mono text-[10px]">
                      {sc.schedule_kind === 'daily' ? `daily ${sc.daily_time}` : 'once'} · {sc.timezone}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        isActive
                          ? 'text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)]'
                          : 'text-[var(--fg-muted)] bg-[var(--bg-elevated)]'
                      }`}
                    >
                      {isActive ? (isEn ? 'active' : '运行中') : isEn ? 'paused' : '已暂停'}
                    </span>
                    {sc.templateApproved && !sc.templateChanged ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--status-ok)]">
                        <ShieldCheck className="w-3 h-3" strokeWidth={1.5} />
                        <span>{isEn ? 'Read-Only Approved' : '只读已批准'}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--status-warn)]">
                        <ShieldAlert className="w-3 h-3" strokeWidth={1.5} />
                        <span>
                          {sc.templateChanged
                            ? isEn
                              ? 'Template Changed'
                              : '模板已变更需重批'
                            : isEn
                              ? 'Needs Approval'
                              : '需人工批准'}
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--fg-muted)] omni-mono">
                    recipe: {sc.recipe_id} · misfire: {sc.misfire_policy} · missed: {sc.missed_count}
                    {sc.next_run_utc ? ` · next UTC: ${new Date(sc.next_run_utc).toISOString()}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {(!sc.templateApproved || sc.templateChanged) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproveTemplate(sc.schedule_id)}
                      className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-ok)] text-[var(--status-ok)] text-[11px] cursor-pointer"
                    >
                      {isEn ? 'Approve Read-Only' : '批准只读模板'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleTogglePause(sc)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] cursor-pointer"
                  >
                    {isActive ? (
                      <>
                        <Pause className="w-3 h-3" strokeWidth={1.5} />
                        <span>{isEn ? 'Pause' : '暂停'}</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" strokeWidth={1.5} />
                        <span>{isEn ? 'Resume' : '恢复'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(sc.schedule_id)}
                    aria-label={isEn ? 'Delete schedule' : '删除计划'}
                    className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Recent Executions */}
      {recentExecutions.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-[var(--fg-muted)]">
            {isEn ? 'Recent Scheduled Executions' : '近期调度执行记录'}
          </div>
          {recentExecutions.map((ex) => (
            <div
              key={ex.execution_id}
              className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2 text-[11px]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="omni-mono text-[10px] text-[var(--fg-muted)]">
                    {new Date(ex.scheduled_for_utc).toISOString()}
                  </span>
                  <span className="px-1.5 py-0.2 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px]">
                    {ex.status}
                  </span>
                </div>
                {ex.summary && (
                  <p className="text-[var(--fg-primary)] truncate mt-0.5">{ex.summary}</p>
                )}
              </div>
              {ex.inbox_acknowledged === 0 && (
                <button
                  type="button"
                  onClick={() => void handleAckExecution(ex.execution_id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Check className="w-3 h-3" strokeWidth={1.5} />
                  <span>{isEn ? 'Ack' : '已读'}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export interface SwarmPanelProps {
  limits?: import('../../../src/types').ConversationPreferences;
  spaceId: string;
  sessionId: string;
  refreshSignal?: number;
  onPatchApplied?: () => Promise<void>;
}

export const SwarmPanel: React.FC<SwarmPanelProps> = ({
  limits,
  spaceId,
  sessionId,
  refreshSignal = 0,
  onPatchApplied,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';

  const [runs, setRuns] = useState<SwarmRunRecord[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<SwarmRunView | null>(null);
  const [goal, setGoal] = useState('');
  const [budgetUsd, setBudgetUsd] = useState('0.25');
  const concurrency = limits?.swarmConcurrency ?? 2;
  const turns = limits?.swarmTurns ?? 6;
  const budgetValid = Number(budgetUsd) >= 0.01 && Number(budgetUsd) <= 10 && /^\d+(?:\.\d{1,6})?$/.test(budgetUsd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedSwarmId = selectedDetail?.swarm.swarm_id ?? null;

  const loadRuns = useCallback(async () => {
    try {
      const res = await api.listSwarmRuns({ spaceId, limit: 20 });
      const list = res.swarms ?? [];
      setRuns(list);
      if (selectedSwarmId) {
        const refreshed = await api.getSwarm(selectedSwarmId).catch(() => null);
        if (refreshed) setSelectedDetail(refreshed);
      } else if (list.length > 0) {
        const first = await api.getSwarm(list[0].swarm_id).catch(() => null);
        if (first) setSelectedDetail(first);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [spaceId, selectedSwarmId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns, refreshSignal]);

  const handleStartSwarm = async () => {
    if (!goal.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (!budgetValid) throw new Error(isEn ? 'Set a budget from $0.01 to $10.' : '请填写 0.01 到 10 美元的共享预算。');
      const microUsd = Math.round(Number(budgetUsd) * 1_000_000);
      const view = await api.startSwarm({
        sessionId,
        goal: goal.trim(),
        maxConcurrency: concurrency,
        maxTurnsPerAgent: turns,
        budgetMicroUsd: microUsd,
      });
      setGoal('');
      setSelectedDetail(view);
      await loadRuns();
      setNotice(
        isEn
          ? `Read-only /swarm completed (${view.tasks.length} subtask(s), shared cap ${formatMicroUsd(view.swarm.budget_micro_usd)}).`
          : `只读 /swarm 并行协作完成（${view.tasks.length} 个子任务，共享预算上限 ${formatMicroUsd(view.swarm.budget_micro_usd)}）。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSelectSwarm = async (swarmId: string) => {
    try {
      const view = await api.getSwarm(swarmId);
      setSelectedDetail(view);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancel = async (swarmId: string) => {
    setBusy(true);
    try {
      const view = await api.cancelSwarm(swarmId);
      setSelectedDetail(view);
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApplyPatch = async (swarmId: string, patchId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.applySwarmPatch(patchId);
      if (!res.ok) {
        setError(res.error || (isEn ? 'Patch apply blocked' : '应用候选补丁被拒绝'));
      } else {
        setNotice(
          isEn
            ? `Patch applied safely via Checkpoint Undo (${res.checkpointId ?? 'saved'}).`
            : `候选补丁已通过受控写入链落盘并生成回退快照（${res.checkpointId ?? '已保存'}）。`,
        );
        await onPatchApplied?.();
      }
      await handleSelectSwarm(swarmId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRejectPatch = async (swarmId: string, patchId: string) => {
    setBusy(true);
    try {
      await api.rejectSwarmPatch(patchId);
      await handleSelectSwarm(swarmId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-xs" data-testid="swarm-panel">
      <div className="px-3 py-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)]">
        {isEn
          ? `Read-only · Max depth 1 · Max concurrency ${concurrency} · Up to ${turns} model calls per agent · Shared budget. Patches require review.`
          : `默认只读 · 最大深度 1 · 最多 ${concurrency} 个并发任务 · 每个子代理最多调用 ${turns} 次模型。共用预算，候选补丁需人工确认。`}
      </div>

      {notice && (
        <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)]">
          {error}
        </div>
      )}

      {/* Launch Form */}
      {!budgetValid && <p role="alert" className="text-[var(--status-warn)]">
        {isEn ? 'Enter $0.01–$10, up to six decimal places.' : '预算应在 0.01 到 10 美元之间，最多六位小数。'}
      </p>}
      <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
        <textarea
          rows={2}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder={
            isEn
              ? 'Describe parallel read-only analysis goal (e.g. audit error paths and propose safe patch)...'
              : '输入并行只读分析目标（如 排查鉴权与状态一致性问题，并输出候选补丁）...'
          }
          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
            <span>{isEn ? 'Shared Budget (USD):' : '共享预算上限 (USD):'}</span>
            <input
              type="number"
              min="0.01"
              max="10"
              step="0.000001"
              data-testid="swarm-budget"
              aria-invalid={!budgetValid}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(e.target.value)}
              className="w-20 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono tabular-nums"
            />
          </label>
          <button
            type="button"
            disabled={busy || !goal.trim() || !budgetValid}
            data-testid="swarm-run"
            onClick={() => void handleStartSwarm()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{isEn ? 'Run /swarm' : '启动只读 /swarm'}</span>
          </button>
        </div>
      </div>

      {/* Runs List & Selected Detail */}
      <div className="grid grid-cols-1 min-[680px]:grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-[var(--fg-muted)]">
            {isEn ? `Swarm Runs (${runs.length})` : `协作记录（${runs.length}）`}
          </div>
          {runs.length === 0 ? (
            <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)]">
              {isEn ? 'No swarm runs yet.' : '暂无只读协作记录。'}
            </div>
          ) : (
            runs.map((r) => (
              <button
                key={r.swarm_id}
                type="button"
                onClick={() => void handleSelectSwarm(r.swarm_id)}
                className={`w-full text-left p-2.5 rounded-[var(--radius-sm)] border cursor-pointer space-y-1 ${
                  selectedDetail?.swarm.swarm_id === r.swarm_id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent)]/50'
                }`}
              >
                <div className="font-medium text-[var(--fg-primary)] truncate">{r.goal}</div>
                <div className="flex items-center justify-between text-[10px] omni-mono text-[var(--fg-muted)]">
                  <span>{r.status}</span>
                  <span>
                    {formatMicroUsd(r.spent_micro_usd)} / {formatMicroUsd(r.budget_micro_usd)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="min-[680px]:col-span-2 space-y-3">
          {selectedDetail ? (
            <>
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--fg-primary)] truncate">
                      {selectedDetail.swarm.goal}
                    </div>
                    <div className="text-[10px] omni-mono text-[var(--fg-muted)]">
                      {selectedDetail.swarm.swarm_id} · depth {selectedDetail.swarm.depth} · conc{' '}
                      {selectedDetail.swarm.max_concurrency} · spent{' '}
                      {formatMicroUsd(selectedDetail.swarm.spent_micro_usd)} /{' '}
                      {formatMicroUsd(selectedDetail.swarm.budget_micro_usd)}
                    </div>
                  </div>
                  {(selectedDetail.swarm.status === 'running' ||
                    selectedDetail.swarm.status === 'queued') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancel(selectedDetail.swarm.swarm_id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--status-danger)] text-[var(--status-danger)] text-[11px] cursor-pointer shrink-0"
                    >
                      <Square className="w-3 h-3" strokeWidth={1.5} />
                      <span>{isEn ? 'Cancel All' : '取消全部'}</span>
                    </button>
                  )}
                </div>

                {/* Subtasks */}
                <div className="space-y-1.5">
                  {selectedDetail.tasks.map((tk) => {
                    const conclusion = parseTaskConclusion(tk.result_json);
                    return (
                      <div
                        key={tk.task_id}
                        className="p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--fg-primary)]">{tk.title}</span>
                          <span className="omni-mono text-[10px] text-[var(--fg-muted)]">
                            {tk.status} · {tk.turns_used}/{tk.max_turns} turns ·{' '}
                            {formatMicroUsd(tk.spent_micro_usd)}
                          </span>
                        </div>
                        {conclusion && (
                          <p className="text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap break-words">
                            {conclusion}
                          </p>
                        )}
                        {tk.error_message && (
                          <p className="text-[11px] text-[var(--status-danger)]">{tk.error_message}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Candidate Patches */}
              {selectedDetail.patches.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--fg-primary)]">
                    <FileDiff className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                    <span>
                      {isEn
                        ? `Candidate Patches (${selectedDetail.patches.length})`
                        : `候选补丁待人工确认（${selectedDetail.patches.length}）`}
                    </span>
                  </div>
                  {selectedDetail.patches.map((p) => (
                    <div
                      key={p.patch_id}
                      className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="omni-mono font-medium text-[var(--fg-primary)]">
                          {p.file_path}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px]">
                          {p.status}
                        </span>
                      </div>
                      {p.rationale && (
                        <p className="text-[11px] text-[var(--fg-muted)]">{p.rationale}</p>
                      )}
                      <pre className="p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[10px] overflow-x-auto max-h-36 m-0">
                        {p.unified_diff}
                      </pre>
                      {p.status === 'pending_review' && (
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRejectPatch(selectedDetail.swarm.swarm_id, p.patch_id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] cursor-pointer"
                          >
                            <X className="w-3 h-3" strokeWidth={1.5} />
                            <span>{isEn ? 'Reject' : '忽略'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleApplyPatch(selectedDetail.swarm.swarm_id, p.patch_id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-[11px] cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" strokeWidth={1.5} />
                            <span>{isEn ? 'Confirm & Apply (Checkpoint)' : '确认并受控应用'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="p-6 text-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)]">
              {isEn
                ? 'Launch or select a read-only /swarm run to inspect subtasks and candidate patches.'
                : '启动或选择一条只读 /swarm 记录以查看子任务结论与候选补丁。'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
