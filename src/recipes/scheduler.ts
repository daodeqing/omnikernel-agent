import crypto from 'node:crypto';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  InboxReviewItem,
  ScheduleExecutionRecord,
  ScheduleKind,
  ScheduleMisfirePolicy,
  ScheduleOccurrencePreview,
  ScheduleRecord,
  ScheduleView,
  StreamEventType,
} from '../types.js';
import type { RecipeEngine } from './recipe-engine.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DAEMON_RUNTIME_NOTE =
  'Active only while local daemon is running; missed windows while stopped follow misfire policy.';

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function assertValidIanaTimezone(timeZone: string): string {
  const tz = timeZone.trim();
  if (!tz) {
    throw new Error('IANA timezone is required');
  }
  try {
    getFormatter(tz);
  } catch {
    throw new Error(`Invalid IANA timezone: '${tz}'`);
  }
  return tz;
}

export function getZonedParts(utcMs: number, timeZone: string): ZonedParts {
  const fmt = getFormatter(timeZone);
  const parts = fmt.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

export function buildLocalSlotKey(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): string {
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}@${timeZone}`;
}

export function buildLocalDisplay(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): string {
  return `${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)} (${timeZone})`;
}

function getZoneOffsetMs(utcMs: number, timeZone: string): number {
  const z = getZonedParts(utcMs, timeZone);
  const asUtc = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second, 0);
  return asUtc - utcMs;
}

function matchesWallClock(
  utcMs: number,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): boolean {
  const z = getZonedParts(utcMs, timeZone);
  return (
    z.year === year &&
    z.month === month &&
    z.day === day &&
    z.hour === hour &&
    z.minute === minute &&
    z.second === 0
  );
}

/**
 * Resolves a local wall-clock date+time in an IANA timezone into UTC epoch ms.
 * - DST spring-forward gap (non-existent wall-clock time): returns `{ exists: false, skippedGap: true }`.
 * - DST fall-back overlap (ambiguous repeated hour): deterministically returns the earliest UTC instant
 *   and lists all matching UTC instants so callers never double-fire the same wall-clock slot.
 */
export function resolveWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
):
  | { exists: false; skippedGap: true }
  | { exists: true; utcMs: number; ambiguous: boolean; allMatches: number[] } {
  const baseUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const probes = [
    baseUtc - 14 * HOUR_MS,
    baseUtc - 6 * HOUR_MS,
    baseUtc,
    baseUtc + 6 * HOUR_MS,
    baseUtc + 14 * HOUR_MS,
  ];

  const candidateSet = new Set<number>();
  for (const probe of probes) {
    const off1 = getZoneOffsetMs(probe, timeZone);
    const est1 = baseUtc - off1;
    const off2 = getZoneOffsetMs(est1, timeZone);
    const est2 = baseUtc - off2;
    for (const delta of [-2 * HOUR_MS, -HOUR_MS, 0, HOUR_MS, 2 * HOUR_MS]) {
      const c = Math.floor((est2 + delta) / 60_000) * 60_000;
      candidateSet.add(c);
    }
  }

  const matches: number[] = [];
  for (const cand of candidateSet) {
    if (matchesWallClock(cand, year, month, day, hour, minute, timeZone)) {
      matches.push(cand);
    }
  }

  matches.sort((a, b) => a - b);
  if (matches.length === 0) {
    return { exists: false, skippedGap: true };
  }

  return {
    exists: true,
    utcMs: matches[0],
    ambiguous: matches.length > 1,
    allMatches: matches,
  };
}

function parseDailyTime(dailyTime: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(dailyTime.trim());
  if (!m) {
    throw new Error(`Invalid dailyTime '${dailyTime}' (expected HH:MM)`);
  }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error(`Out-of-range dailyTime '${dailyTime}' (expected 00:00..23:59)`);
  }
  return { hour, minute };
}

function parseOnceLocalIso(raw: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const trimmed = raw.trim();
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!localMatch) {
    throw new Error(
      `Invalid onceLocalIso '${raw}' (expected YYYY-MM-DDTHH:MM wall-clock time in schedule timezone)`,
    );
  }
  const year = Number(localMatch[1]);
  const month = Number(localMatch[2]);
  const day = Number(localMatch[3]);
  const hour = Number(localMatch[4]);
  const minute = Number(localMatch[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error(`Invalid calendar date/time in onceLocalIso '${raw}'`);
  }
  return { year, month, day, hour, minute };
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Computes the next N valid occurrences strictly after (or at, when inclusive=true) `fromUtcMs`.
 * - Skips DST spring-forward gaps automatically.
 * - Emits each wall-clock `localSlotKey` at most ONCE across DST fall-back overlaps.
 * - Respects optional `expiresAt` UTC cutoff.
 */
export function computeNextOccurrences(
  spec: {
    scheduleKind: ScheduleKind;
    timezone: string;
    onceLocalIso?: string | null;
    dailyTime?: string | null;
    expiresAt?: number | null;
    excludeSlotKeys?: ReadonlySet<string>;
  },
  fromUtcMs: number,
  count = 3,
  inclusive = true,
): ScheduleOccurrencePreview[] {
  const tz = assertValidIanaTimezone(spec.timezone);
  const limit = Math.max(1, Math.min(Math.floor(count), 10));
  const results: ScheduleOccurrencePreview[] = [];
  const seenKeys = new Set<string>(spec.excludeSlotKeys ?? []);

  if (spec.scheduleKind === 'once') {
    if (!spec.onceLocalIso) return [];
    const parsed = parseOnceLocalIso(spec.onceLocalIso);
    const resolved = resolveWallClockToUtc(
      parsed.year,
      parsed.month,
      parsed.day,
      parsed.hour,
      parsed.minute,
      tz,
    );
    if (!resolved.exists) {
      return [];
    }
    const key = buildLocalSlotKey(
      parsed.year,
      parsed.month,
      parsed.day,
      parsed.hour,
      parsed.minute,
      tz,
    );
    if (seenKeys.has(key)) return [];
    const afterCheck = inclusive ? resolved.utcMs >= fromUtcMs : resolved.utcMs > fromUtcMs;
    const expiryCheck = spec.expiresAt == null || resolved.utcMs <= spec.expiresAt;
    if (afterCheck && expiryCheck) {
      results.push({
        utcMs: resolved.utcMs,
        isoUtc: new Date(resolved.utcMs).toISOString(),
        localSlotKey: key,
        localDisplay: buildLocalDisplay(
          parsed.year,
          parsed.month,
          parsed.day,
          parsed.hour,
          parsed.minute,
          tz,
        ),
      });
    }
    return results;
  }

  // Daily schedule
  if (!spec.dailyTime) return [];
  const { hour, minute } = parseDailyTime(spec.dailyTime);
  const startParts = getZonedParts(fromUtcMs, tz);
  // Begin 1 calendar day prior so UTC-offset / DST overlap boundaries are never missed
  let cursor = addCalendarDays(startParts.year, startParts.month, startParts.day, -1);

  for (let dayOffset = 0; dayOffset < 400 && results.length < limit; dayOffset += 1) {
    const curDay = addCalendarDays(cursor.year, cursor.month, cursor.day, dayOffset);
    const resolved = resolveWallClockToUtc(curDay.year, curDay.month, curDay.day, hour, minute, tz);
    if (!resolved.exists) {
      // DST spring-forward gap: skip non-existent slot!
      continue;
    }
    const slotKey = buildLocalSlotKey(curDay.year, curDay.month, curDay.day, hour, minute, tz);
    if (seenKeys.has(slotKey)) {
      continue;
    }
    const afterCheck = inclusive ? resolved.utcMs >= fromUtcMs : resolved.utcMs > fromUtcMs;
    if (!afterCheck) {
      continue;
    }
    if (spec.expiresAt != null && resolved.utcMs > spec.expiresAt) {
      break;
    }
    seenKeys.add(slotKey);
    results.push({
      utcMs: resolved.utcMs,
      isoUtc: new Date(resolved.utcMs).toISOString(),
      localSlotKey: slotKey,
      localDisplay: buildLocalDisplay(curDay.year, curDay.month, curDay.day, hour, minute, tz),
    });
  }

  return results;
}

/**
 * Enumerates all due slots in the window `[firstDueUtcMs, nowUtcMs]` (inclusive),
 * honoring DST gaps and fall-back single-fire semantics.
 */
export function enumerateDueSlots(
  schedule: ScheduleRecord,
  nowUtcMs: number,
  maxScan = 366,
): ScheduleOccurrencePreview[] {
  if (schedule.next_run_utc === null || schedule.next_run_utc > nowUtcMs) {
    return [];
  }
  const due: ScheduleOccurrencePreview[] = [];
  const seenKeys = new Set<string>();

  if (schedule.schedule_kind === 'once') {
    if (schedule.expires_at !== null && schedule.next_run_utc > schedule.expires_at) {
      return [];
    }
    const slotKey =
      schedule.next_local_slot_key ||
      `${new Date(schedule.next_run_utc).toISOString()}@${schedule.timezone}`;
    due.push({
      utcMs: schedule.next_run_utc,
      isoUtc: new Date(schedule.next_run_utc).toISOString(),
      localSlotKey: slotKey,
      localDisplay: slotKey,
    });
    return due;
  }

  // Daily schedule: walk from schedule.next_run_utc up to nowUtcMs
  let cursorMs = schedule.next_run_utc;
  for (let i = 0; i < maxScan; i += 1) {
    const nextBatch = computeNextOccurrences(
      {
        scheduleKind: 'daily',
        timezone: schedule.timezone,
        dailyTime: schedule.daily_time,
        expiresAt: schedule.expires_at,
        excludeSlotKeys: seenKeys,
      },
      cursorMs,
      1,
      true,
    );
    if (nextBatch.length === 0) break;
    const occ = nextBatch[0];
    if (occ.utcMs > nowUtcMs) break;
    due.push(occ);
    seenKeys.add(occ.localSlotKey);
    cursorMs = occ.utcMs + 60_000;
  }

  return due;
}

export interface CreateScheduleInput {
  spaceId: string;
  sessionId?: string | null;
  actorId?: string;
  name: string;
  recipeId: string;
  params?: Record<string, unknown>;
  scheduleKind: ScheduleKind;
  timezone: string;
  onceLocalIso?: string | null;
  dailyTime?: string | null;
  misfirePolicy?: ScheduleMisfirePolicy;
  expiresAt?: number | null;
  approveReadOnly?: boolean;
  workspaceDir?: string;
}

export interface SchedulerTickReport {
  schedulerInstanceId: string;
  nowMs: number;
  checkedCount: number;
  executedCount: number;
  skippedMisfireCount: number;
  awaitingApprovalCount: number;
  raceLostCount: number;
  executions: ScheduleExecutionRecord[];
}

export class LocalScheduler {
  private readonly db: OmniDatabase;
  private readonly recipeEngine: RecipeEngine;
  private readonly safetyGuard: SafetyGuard;
  private readonly geneCatalog: GeneCatalog;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly resolveWorkspaceDir: (sessionId?: string) => string;
  private readonly now: () => number;
  readonly schedulerInstanceId: string;
  private readonly leaseMs: number;
  private readonly pollIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(deps: {
    db: OmniDatabase;
    recipeEngine: RecipeEngine;
    safetyGuard: SafetyGuard;
    geneCatalog: GeneCatalog;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
    resolveWorkspaceDir: (sessionId?: string) => string;
    now?: () => number;
    schedulerInstanceId?: string;
    leaseMs?: number;
    pollIntervalMs?: number;
  }) {
    this.db = deps.db;
    this.recipeEngine = deps.recipeEngine;
    this.safetyGuard = deps.safetyGuard;
    this.geneCatalog = deps.geneCatalog;
    this.emitEvent = deps.emitEvent;
    this.resolveWorkspaceDir = deps.resolveWorkspaceDir;
    this.now = deps.now ?? (() => Date.now());
    this.schedulerInstanceId =
      deps.schedulerInstanceId?.trim() || `sched_inst_${crypto.randomBytes(4).toString('hex')}`;
    this.leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.geneCatalog.isEnabled('local_scheduler')) {
        return;
      }
      void this.tick().catch(() => {
        // Non-fatal periodic tick failure
      });
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  previewOccurrences(input: {
    scheduleKind: ScheduleKind;
    timezone: string;
    onceLocalIso?: string | null;
    dailyTime?: string | null;
    expiresAt?: number | null;
    fromUtcMs?: number;
    count?: number;
  }): ScheduleOccurrencePreview[] {
    const baseMs = input.fromUtcMs ?? this.now();
    return computeNextOccurrences(
      {
        scheduleKind: input.scheduleKind,
        timezone: input.timezone,
        onceLocalIso: input.onceLocalIso,
        dailyTime: input.dailyTime,
        expiresAt: input.expiresAt,
      },
      baseMs,
      input.count ?? 3,
      true,
    );
  }

  private resolveScheduleWorkspace(schedule: Pick<ScheduleRecord, 'space_id' | 'session_id'>): string {
    const space = this.db.getSpace(schedule.space_id);
    if (space?.workspace_path) return space.workspace_path;
    return this.resolveWorkspaceDir(schedule.session_id ?? undefined);
  }

  toScheduleView(schedule: ScheduleRecord): ScheduleView {
    let parsedParams: Record<string, unknown> = {};
    try {
      parsedParams = JSON.parse(schedule.params_json || '{}') as Record<string, unknown>;
    } catch {
      parsedParams = {};
    }
    const workspaceDir = this.resolveScheduleWorkspace(schedule);
    const inspected = this.recipeEngine.inspectRecipeTemplate(
      schedule.recipe_id,
      parsedParams,
      workspaceDir,
    );
    const fromMs = schedule.next_run_utc ?? this.now();
    const excludeKeys = new Set<string>();
    const recentExecutions = this.db.listScheduleExecutions({
      scheduleId: schedule.schedule_id,
      limit: 10,
    });
    for (const ex of recentExecutions) {
      excludeKeys.add(ex.local_slot_key);
    }

    const nextOccurrences =
      schedule.paused === 1 || schedule.next_run_utc === null
        ? []
        : computeNextOccurrences(
            {
              scheduleKind: schedule.schedule_kind,
              timezone: schedule.timezone,
              onceLocalIso: schedule.once_local_iso,
              dailyTime: schedule.daily_time,
              expiresAt: schedule.expires_at,
              excludeSlotKeys: excludeKeys,
            },
            Math.max(fromMs, this.now()),
            3,
            true,
          );

    const templateApproved = Boolean(
      schedule.approved_template_hash &&
        inspected.found &&
        inspected.readOnly &&
        schedule.approved_template_hash === inspected.templateHash,
    );
    const templateChanged = Boolean(
      schedule.approved_template_hash &&
        (!inspected.found || schedule.approved_template_hash !== inspected.templateHash),
    );

    return {
      ...schedule,
      nextOccurrences,
      templateApproved,
      templateChanged,
      readOnlyVerified: inspected.found && inspected.readOnly,
      daemonRuntimeOnlyNote: DAEMON_RUNTIME_NOTE,
      recentExecutions,
    };
  }

  createSchedule(input: CreateScheduleInput): ScheduleView {
    const tz = assertValidIanaTimezone(input.timezone);
    const nowMs = this.now();
    const name = input.name.trim();
    if (!name) throw new Error('Schedule name is required');
    const recipeId = input.recipeId.trim();
    if (!recipeId) throw new Error('recipeId is required');

    if (input.scheduleKind === 'once' && !input.onceLocalIso) {
      throw new Error('onceLocalIso is required for once schedule');
    }
    if (input.scheduleKind === 'daily' && !input.dailyTime) {
      throw new Error('dailyTime (HH:MM) is required for daily schedule');
    }

    const workspaceDir =
      input.workspaceDir ||
      this.db.getSpace(input.spaceId)?.workspace_path ||
      this.resolveWorkspaceDir(input.sessionId ?? undefined);
    const inspected = this.recipeEngine.inspectRecipeTemplate(recipeId, input.params, workspaceDir);
    if (!inspected.found) {
      throw new Error(`Recipe '${recipeId}' not found`);
    }

    const upcoming = computeNextOccurrences(
      {
        scheduleKind: input.scheduleKind,
        timezone: tz,
        onceLocalIso: input.onceLocalIso,
        dailyTime: input.dailyTime,
        expiresAt: input.expiresAt,
      },
      nowMs,
      3,
      true,
    );

    if (input.scheduleKind === 'once' && upcoming.length === 0) {
      // Check if it fell in a DST spring-forward gap or is already in the past
      const parsed = parseOnceLocalIso(input.onceLocalIso!);
      const resolved = resolveWallClockToUtc(
        parsed.year,
        parsed.month,
        parsed.day,
        parsed.hour,
        parsed.minute,
        tz,
      );
      if (!resolved.exists) {
        throw new Error(
          `Requested one-off time '${input.onceLocalIso}' does not exist in '${tz}' due to DST spring-forward gap`,
        );
      }
      throw new Error(`Requested one-off time '${input.onceLocalIso}' is in the past or past expiresAt`);
    }

    const first = upcoming[0] ?? null;
    const approveNow = input.approveReadOnly === true && inspected.readOnly;
    if (input.approveReadOnly === true && !inspected.readOnly) {
      throw new Error(
        `Cannot pre-approve unattended schedule for non-read-only recipe '${recipeId}': ${inspected.sideEffectReasons.join('; ')}`,
      );
    }

    const created = this.db.createSchedule({
      spaceId: input.spaceId,
      sessionId: input.sessionId ?? null,
      actorId: input.actorId ?? 'local-master',
      name,
      recipeId,
      paramsJson: JSON.stringify(input.params ?? {}),
      templateHash: inspected.templateHash,
      approvedTemplateHash: approveNow ? inspected.templateHash : null,
      approvedBy: approveNow ? (input.actorId ?? 'local-master') : null,
      approvedAt: approveNow ? nowMs : null,
      scheduleKind: input.scheduleKind,
      timezone: tz,
      onceLocalIso: input.onceLocalIso ?? null,
      dailyTime: input.dailyTime ?? null,
      misfirePolicy: input.misfirePolicy ?? 'skip',
      paused: false,
      expiresAt: input.expiresAt ?? null,
      nextRunUtc: first ? first.utcMs : null,
      nextLocalSlotKey: first ? first.localSlotKey : null,
      nowMs,
    });

    const view = this.toScheduleView(created);
    this.emitEvent?.(created.session_id || 'global', 'schedule.updated', {
      action: 'created',
      schedule: view,
    });
    return view;
  }

  approveScheduleTemplate(scheduleId: string, actorId = 'local-master'): ScheduleView {
    const sched = this.db.getSchedule(scheduleId);
    if (!sched) throw new Error(`Schedule not found: ${scheduleId}`);
    let parsedParams: Record<string, unknown> = {};
    try {
      parsedParams = JSON.parse(sched.params_json || '{}') as Record<string, unknown>;
    } catch {
      parsedParams = {};
    }
    const workspaceDir = this.resolveScheduleWorkspace(sched);
    const inspected = this.recipeEngine.inspectRecipeTemplate(
      sched.recipe_id,
      parsedParams,
      workspaceDir,
    );
    if (!inspected.found) {
      throw new Error(`Recipe '${sched.recipe_id}' not found`);
    }
    if (!inspected.readOnly) {
      throw new Error(
        `Unattended pre-approval only permits read-only templates. Side effects found: ${inspected.sideEffectReasons.join('; ')}`,
      );
    }
    const updated = this.db.updateSchedule(scheduleId, {
      templateHash: inspected.templateHash,
      approvedTemplateHash: inspected.templateHash,
      approvedBy: actorId,
      approvedAt: this.now(),
      nowMs: this.now(),
    })!;
    const view = this.toScheduleView(updated);
    this.emitEvent?.(updated.session_id || 'global', 'schedule.updated', {
      action: 'approved',
      schedule: view,
    });
    return view;
  }

  setSchedulePaused(scheduleId: string, paused: boolean): ScheduleView {
    const sched = this.db.getSchedule(scheduleId);
    if (!sched) throw new Error(`Schedule not found: ${scheduleId}`);
    const nowMs = this.now();
    let nextRunUtc = sched.next_run_utc;
    let nextLocalSlotKey = sched.next_local_slot_key;
    if (!paused) {
      // Recompute next future occurrence when resuming so stale past slots don't ambush the user
      const next = computeNextOccurrences(
        {
          scheduleKind: sched.schedule_kind,
          timezone: sched.timezone,
          onceLocalIso: sched.once_local_iso,
          dailyTime: sched.daily_time,
          expiresAt: sched.expires_at,
        },
        nowMs,
        1,
        true,
      )[0];
      nextRunUtc = next ? next.utcMs : null;
      nextLocalSlotKey = next ? next.localSlotKey : null;
    }
    const updated = this.db.updateSchedule(scheduleId, {
      paused,
      nextRunUtc,
      nextLocalSlotKey,
      nowMs,
    })!;
    const view = this.toScheduleView(updated);
    this.emitEvent?.(updated.session_id || 'global', 'schedule.updated', {
      action: paused ? 'paused' : 'resumed',
      schedule: view,
    });
    return view;
  }

  listSchedules(spaceId?: string): ScheduleView[] {
    return this.db.listSchedules(spaceId).map((s) => this.toScheduleView(s));
  }

  getSchedule(scheduleId: string): ScheduleView | undefined {
    const s = this.db.getSchedule(scheduleId);
    return s ? this.toScheduleView(s) : undefined;
  }

  deleteSchedule(scheduleId: string): boolean {
    const sched = this.db.getSchedule(scheduleId);
    const removed = this.db.deleteSchedule(scheduleId);
    if (removed) {
      this.emitEvent?.(sched?.session_id || 'global', 'schedule.updated', {
        action: 'deleted',
        scheduleId,
      });
    }
    return removed;
  }

  listInboxReviews(spaceId?: string): InboxReviewItem[] {
    const items: InboxReviewItem[] = [];
    const schedulesById = new Map<string, ScheduleRecord>();
    for (const s of this.db.listSchedules(spaceId)) {
      schedulesById.set(s.schedule_id, s);
    }

    for (const ex of this.db.listScheduleExecutions({ unacknowledgedOnly: true, limit: 80 })) {
      const sched = schedulesById.get(ex.schedule_id);
      if (spaceId && !sched) continue;
      items.push({
        id: `sched_${ex.execution_id}`,
        kind: 'schedule_execution',
        title: sched ? `${sched.name} (${ex.local_slot_key})` : `Schedule ${ex.schedule_id}`,
        status: ex.status,
        summary: ex.summary || `Scheduled run (${ex.status})`,
        sessionId: sched?.session_id ?? null,
        spaceId: sched?.space_id ?? null,
        scheduleId: ex.schedule_id,
        executionId: ex.execution_id,
        approvalId: ex.approval_id ?? undefined,
        runId: ex.run_id,
        createdAt: ex.created_at,
      });
    }

    for (const patch of this.db.listSwarmCandidatePatches({ spaceId, status: 'pending_review' })) {
      items.push({
        id: `patch_${patch.patch_id}`,
        kind: 'swarm_patch',
        title: `Candidate Patch: ${patch.file_path}`,
        status: patch.status,
        summary: patch.rationale || `Proposed edit for ${patch.file_path}`,
        sessionId: patch.session_id,
        spaceId: patch.space_id,
        swarmId: patch.swarm_id,
        patchId: patch.patch_id,
        createdAt: patch.created_at,
      });
    }

    for (const app of this.db.listApprovals(undefined, 'pending')) {
      if (spaceId && app.space_id && app.space_id !== spaceId) continue;
      items.push({
        id: `appr_${app.id}`,
        kind: 'approval',
        title: `Approval: ${app.tool_name}`,
        status: app.status,
        summary: app.risk_reason,
        sessionId: app.session_id,
        spaceId: app.space_id ?? null,
        approvalId: app.id,
        runId: app.run_id ?? null,
        createdAt: app.created_at,
      });
    }

    items.sort((a, b) => b.createdAt - a.createdAt);
    return items;
  }

  acknowledgeExecution(executionId: string): ScheduleExecutionRecord | undefined {
    const updated = this.db.updateScheduleExecution(executionId, {
      inboxAcknowledged: true,
      nowMs: this.now(),
    });
    if (updated) {
      const sched = this.db.getSchedule(updated.schedule_id);
      this.emitEvent?.(sched?.session_id || 'global', 'schedule.updated', {
        action: 'acknowledged',
        execution: updated,
      });
    }
    return updated;
  }

  /**
   * Evaluates all active schedules at `overrideNowMs ?? this.now()`.
   * Safe to invoke concurrently from multiple LocalScheduler instances sharing the same SQLite DB.
   */
  async tick(overrideNowMs?: number): Promise<SchedulerTickReport> {
    const nowMs = overrideNowMs ?? this.now();
    if (this.ticking) {
      return {
        schedulerInstanceId: this.schedulerInstanceId,
        nowMs,
        checkedCount: 0,
        executedCount: 0,
        skippedMisfireCount: 0,
        awaitingApprovalCount: 0,
        raceLostCount: 0,
        executions: [],
      };
    }

    this.ticking = true;
    const report: SchedulerTickReport = {
      schedulerInstanceId: this.schedulerInstanceId,
      nowMs,
      checkedCount: 0,
      executedCount: 0,
      skippedMisfireCount: 0,
      awaitingApprovalCount: 0,
      raceLostCount: 0,
      executions: [],
    };

    try {
      const schedules = this.db.listSchedules();
      for (const sched of schedules) {
        report.checkedCount += 1;
        if (sched.paused === 1 || sched.next_run_utc === null) {
          continue;
        }
        if (sched.expires_at !== null && nowMs > sched.expires_at && sched.next_run_utc > sched.expires_at) {
          this.db.updateSchedule(sched.schedule_id, {
            nextRunUtc: null,
            nextLocalSlotKey: null,
            nowMs,
          });
          continue;
        }
        if (sched.next_run_utc > nowMs) {
          continue;
        }

        const dueSlots = enumerateDueSlots(sched, nowMs);
        if (dueSlots.length === 0) {
          continue;
        }

        const excludeAfterDue = new Set(dueSlots.map((d) => d.localSlotKey));
        const futureSlot =
          sched.schedule_kind === 'once'
            ? null
            : (computeNextOccurrences(
                {
                  scheduleKind: 'daily',
                  timezone: sched.timezone,
                  dailyTime: sched.daily_time,
                  expiresAt: sched.expires_at,
                  excludeSlotKeys: excludeAfterDue,
                },
                nowMs + 1,
                1,
                true,
              )[0] ?? null);

        // Distinguish normal on-time trigger (within 60s grace) vs offline/sleep misfire window
        const latestDue = dueSlots[dueSlots.length - 1];
        const isSleepMisfireWindow =
          dueSlots.length > 1 || nowMs - latestDue.utcMs > 60_000;

        if (isSleepMisfireWindow && sched.misfire_policy === 'skip') {
          const skipClaim = this.db.claimScheduleSlotAtomic({
            scheduleId: sched.schedule_id,
            expectedVersion: sched.version,
            schedulerInstanceId: this.schedulerInstanceId,
            scheduledForUtc: latestDue.utcMs,
            localSlotKey: latestDue.localSlotKey,
            nextRunUtc: futureSlot ? futureSlot.utcMs : null,
            nextLocalSlotKey: futureSlot ? futureSlot.localSlotKey : null,
            addedMissedCount: dueSlots.length,
            missedSlotsInBatch: dueSlots.length,
            leaseMs: this.leaseMs,
            nowMs,
            skipOnly: true,
          });
          if (skipClaim.claimed) {
            report.skippedMisfireCount += dueSlots.length;
            this.emitEvent?.(sched.session_id || 'global', 'schedule.updated', {
              action: 'misfire_skipped',
              scheduleId: sched.schedule_id,
              missedSlots: dueSlots.length,
              nextRunUtc: futureSlot?.utcMs ?? null,
            });
          } else {
            report.raceLostCount += 1;
          }
          continue;
        }

        // Either on-time single slot OR misfire_policy === 'coalesce_once' (execute latest missed slot strictly once!)
        const missedBeyondCoalesced = isSleepMisfireWindow
          ? Math.max(0, dueSlots.length - 1)
          : 0;

        if (
          this.db.hasScheduleExecutionForSlot(
            sched.schedule_id,
            latestDue.utcMs,
            latestDue.localSlotKey,
          )
        ) {
          // Already executed (e.g., DST fall-back second occurrence or daemon restart after execution)
          this.db.claimScheduleSlotAtomic({
            scheduleId: sched.schedule_id,
            expectedVersion: sched.version,
            schedulerInstanceId: this.schedulerInstanceId,
            scheduledForUtc: latestDue.utcMs,
            localSlotKey: latestDue.localSlotKey,
            nextRunUtc: futureSlot ? futureSlot.utcMs : null,
            nextLocalSlotKey: futureSlot ? futureSlot.localSlotKey : null,
            addedMissedCount: 0,
            missedSlotsInBatch: 0,
            leaseMs: this.leaseMs,
            nowMs,
            skipOnly: true,
          });
          continue;
        }

        const claim = this.db.claimScheduleSlotAtomic({
          scheduleId: sched.schedule_id,
          expectedVersion: sched.version,
          schedulerInstanceId: this.schedulerInstanceId,
          scheduledForUtc: latestDue.utcMs,
          localSlotKey: latestDue.localSlotKey,
          nextRunUtc: futureSlot ? futureSlot.utcMs : null,
          nextLocalSlotKey: futureSlot ? futureSlot.localSlotKey : null,
          addedMissedCount: missedBeyondCoalesced,
          missedSlotsInBatch: isSleepMisfireWindow ? dueSlots.length : 0,
          leaseMs: this.leaseMs,
          nowMs,
          skipOnly: false,
        });

        if (!claim.claimed || !claim.execution) {
          report.raceLostCount += 1;
          continue;
        }

        const finalExec = await this.executeClaimedSlot(sched, claim.execution, nowMs);
        report.executions.push(finalExec);
        if (finalExec.status === 'awaiting_approval') {
          report.awaitingApprovalCount += 1;
        } else if (finalExec.status === 'succeeded' || finalExec.status === 'coalesced') {
          report.executedCount += 1;
        }
      }
    } finally {
      this.ticking = false;
    }

    return report;
  }

  private async executeClaimedSlot(
    sched: ScheduleRecord,
    execution: ScheduleExecutionRecord,
    nowMs: number,
  ): Promise<ScheduleExecutionRecord> {
    let parsedParams: Record<string, unknown> = {};
    try {
      parsedParams = JSON.parse(sched.params_json || '{}') as Record<string, unknown>;
    } catch {
      parsedParams = {};
    }

    const workspaceDir = this.resolveScheduleWorkspace(sched);
    const targetSessionId =
      sched.session_id && this.db.getSession(sched.session_id)
        ? sched.session_id
        : this.db.listSessions(sched.space_id)[0]?.id || 'default-session';

    const inspected = this.recipeEngine.inspectRecipeTemplate(
      sched.recipe_id,
      parsedParams,
      workspaceDir,
    );

    const reasons: string[] = [];
    if (!inspected.found) {
      reasons.push(`Recipe '${sched.recipe_id}' not found on disk`);
    } else {
      if (!inspected.readOnly) {
        reasons.push(`Recipe has side effects: ${inspected.sideEffectReasons.join('; ')}`);
      }
      if (!sched.approved_template_hash) {
        reasons.push('Schedule template has not been pre-approved for unattended read-only execution');
      } else if (sched.approved_template_hash !== inspected.templateHash) {
        reasons.push('Recipe template hash changed since approval; manual review required');
      }
    }

    if (reasons.length > 0) {
      const reason = reasons.join(' | ');
      const { approval } = this.safetyGuard.requestApproval(
        targetSessionId,
        'schedule_unattended_run',
        {
          scheduleId: sched.schedule_id,
          executionId: execution.execution_id,
          recipeId: sched.recipe_id,
          localSlotKey: execution.local_slot_key,
          reason,
        },
        reason,
        {
          actorId: sched.actor_id,
          spaceId: sched.space_id,
          action: 'schedule_unattended_run',
          target: sched.recipe_id,
        },
      );
      const updated = this.db.updateScheduleExecution(execution.execution_id, {
        status: 'awaiting_approval',
        approvalId: approval.id,
        summary: `Pending review: ${reason}`,
        resultJson: JSON.stringify({ awaitingApproval: true, reasons, approvalId: approval.id }),
        releaseScheduleLease: true,
        nowMs,
      })!;
      this.emitEvent?.(targetSessionId, 'schedule.updated', {
        action: 'awaiting_approval',
        scheduleId: sched.schedule_id,
        execution: updated,
        approvalId: approval.id,
      });
      return updated;
    }

    // Pre-approved strictly read-only template -> execute cleanly in readonly unattended mode
    this.db.updateScheduleExecution(execution.execution_id, {
      status: 'running',
      nowMs,
    });

    try {
      const recipeRes = await this.recipeEngine.runRecipe({
        recipeId: sched.recipe_id,
        params: parsedParams,
        sessionId: targetSessionId,
        spaceId: sched.space_id,
        actorId: sched.actor_id,
        permissionMode: 'readonly',
        maxPermissionMode: 'readonly',
        workspaceDir,
        unattended: true,
        pauseOnApproval: true,
      });

      const status =
        recipeRes.status === 'waiting_approval'
          ? 'awaiting_approval'
          : recipeRes.ok
            ? execution.missed_slots > 0
              ? 'coalesced'
              : 'succeeded'
            : 'failed';

      const summary = recipeRes.ok
        ? recipeRes.steps.map((s) => `${s.stepId}: ${s.output.slice(0, 140)}`).join(' | ') ||
          `Completed ${sched.recipe_id}`
        : recipeRes.error || `Scheduled recipe '${sched.recipe_id}' failed`;

      const updated = this.db.updateScheduleExecution(execution.execution_id, {
        status,
        runId: recipeRes.runId || null,
        summary,
        resultJson: JSON.stringify(recipeRes),
        releaseScheduleLease: true,
        nowMs: this.now(),
      })!;

      this.emitEvent?.(targetSessionId, 'schedule.updated', {
        action: 'executed',
        scheduleId: sched.schedule_id,
        execution: updated,
      });
      return updated;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const updated = this.db.updateScheduleExecution(execution.execution_id, {
        status: 'failed',
        summary: `Failed: ${msg}`,
        resultJson: JSON.stringify({ ok: false, error: msg }),
        releaseScheduleLease: true,
        nowMs: this.now(),
      })!;
      this.emitEvent?.(targetSessionId, 'schedule.updated', {
        action: 'failed',
        scheduleId: sched.schedule_id,
        execution: updated,
      });
      return updated;
    }
  }
}
