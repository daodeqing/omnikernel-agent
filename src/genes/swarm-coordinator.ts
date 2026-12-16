import { conversationPreferences } from '../conversation-preferences.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentLoop } from '../harness/agent-loop.js';
import type { CoreToolExecutor } from '../harness/core-tools.js';
import type { RoleRequestService } from '../providers/role-request-service.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  AppSettings,
  ModelRole,
  StreamEventType,
  SwarmCandidatePatchRecord,
  SwarmRunRecord,
  SwarmRunView,
  SwarmTaskRecord,
  SwarmTaskResult,
} from '../types.js';
import type { Orchestrator } from './orchestrator.js';

export const MAX_SWARM_DEPTH = 1;
export const MAX_SWARM_CONCURRENCY = 2;
export const MAX_SWARM_TURNS_PER_AGENT = 6;
export const DEFAULT_SWARM_LEASE_MS = 15_000;
export const DEFAULT_SWARM_DEADLINE_MS = 90_000;

export const SWARM_READONLY_TOOLS = [
  'read_file',
  'document_find',
  'document_read',
  'result_read',
  'rag_search',
  'browser_inspect',
  'memory_search',
  'propose_candidate_patch',
] as const;

const SWARM_READONLY_TOOL_SET = new Set<string>(SWARM_READONLY_TOOLS);

export interface SwarmSubtaskSpec {
  title: string;
  prompt: string;
  dependsOn?: string[];
  modelRole?: ModelRole;
  gatewayId?: string;
  modelId?: string;
  allowedTools?: string[];
  inputRefs?: string[];
  maxTurns?: number;
  deadlineMs?: number;
}

export interface StartSwarmInput {
  sessionId: string;
  spaceId: string;
  actorId: string;
  goal: string;
  tasks?: SwarmSubtaskSpec[];
  depth?: number;
  maxConcurrency?: number;
  maxTurnsPerAgent?: number;
  budgetMicroUsd?: number;
  deadlineMs?: number;
  inputRefs?: string[];
  workspaceDir: string;
  leaseMs?: number;
  /** If true, creates tasks in pending state without auto-running workers (useful for explicit claim tests). */
  manualClaimOnly?: boolean;
}

function isSharedDependencyOrEscapePath(workspaceDir: string, rawPath: string): {
  blocked: boolean;
  reason?: string;
  resolvedPath: string;
} {
  const norm = rawPath.replace(/\\/g, '/').trim();
  if (!norm || norm.includes('\0')) {
    return { blocked: true, reason: 'Invalid file path', resolvedPath: '' };
  }
  const segments = norm.split('/').filter(Boolean);
  if (
    segments.some(
      (s) =>
        s === 'node_modules' ||
        s === '.git' ||
        s === '..' ||
        s.toLowerCase() === 'daemon-token.secret',
    )
  ) {
    return {
      blocked: true,
      reason: `Candidate patch forbidden on shared dependency or protected path: ${rawPath}`,
      resolvedPath: '',
    };
  }

  const resolvedWs = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(resolvedWs, rawPath);
  const rel = path.relative(resolvedWs, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      blocked: true,
      reason: `Candidate patch escapes workspace boundary: ${rawPath}`,
      resolvedPath: resolvedTarget,
    };
  }

  // Check symlink/junction escape on existing parent or target
  try {
    if (fs.existsSync(resolvedWs)) {
      const realWs = fs.realpathSync(resolvedWs);
      let cursor = resolvedTarget;
      while (!fs.existsSync(cursor)) {
        const parent = path.dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }
      if (fs.existsSync(cursor)) {
        const realCur = fs.realpathSync(cursor);
        const realRel = path.relative(realWs, realCur);
        if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
          return {
            blocked: true,
            reason: `Candidate patch targets symlink/junction outside workspace: ${rawPath}`,
            resolvedPath: resolvedTarget,
          };
        }
      }
    }
  } catch {
    // ignore realpath check error if parent missing
  }

  return { blocked: false, resolvedPath: resolvedTarget };
}

function buildDefaultSubtasks(goal: string, inputRefs?: string[]): SwarmSubtaskSpec[] {
  return [
    {
      title: 'Inspect Evidence & Context',
      prompt: `Read-only task 1/2 for goal: "${goal}". Inspect relevant files/evidence, summarize verified findings, list sources, and note open questions. Do NOT modify files directly.`,
      modelRole: 'executor',
      allowedTools: ['read_file', 'document_find', 'document_read', 'rag_search'],
      inputRefs: inputRefs ?? [],
      maxTurns: MAX_SWARM_TURNS_PER_AGENT,
    },
    {
      title: 'Cross-Check Risks & Candidate Proposals',
      prompt: `Read-only task 2/2 for goal: "${goal}". Identify edge cases, layout/logic risks, and if edits are needed, emit candidate patches via propose_candidate_patch (never write disk directly).`,
      modelRole: 'reviewer',
      allowedTools: ['read_file', 'document_read', 'result_read', 'propose_candidate_patch'],
      inputRefs: inputRefs ?? [],
      maxTurns: MAX_SWARM_TURNS_PER_AGENT,
    },
  ];
}

export class SwarmCoordinator {
  private readonly db: OmniDatabase;
  private readonly agentLoop: AgentLoop;
  private readonly orchestrator: Orchestrator;
  private readonly roleRequestService: RoleRequestService;
  private readonly coreExecutor: CoreToolExecutor;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  private readonly activeSwarms = new Map<
    string,
    {
      parentController: AbortController;
      workerControllers: Set<AbortController>;
      activeWorkerCount: number;
      completionPromise?: Promise<SwarmRunView>;
    }
  >();

  constructor(deps: {
    db: OmniDatabase;
    agentLoop: AgentLoop;
    orchestrator: Orchestrator;
    roleRequestService: RoleRequestService;
    coreExecutor: CoreToolExecutor;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.agentLoop = deps.agentLoop;
    this.orchestrator = deps.orchestrator;
    this.roleRequestService = deps.roleRequestService;
    this.coreExecutor = deps.coreExecutor;
    this.emitEvent = deps.emitEvent;
  }

  getActiveWorkerCount(swarmId?: string): number {
    if (swarmId) {
      return this.activeSwarms.get(swarmId)?.activeWorkerCount ?? 0;
    }
    let total = 0;
    for (const entry of this.activeSwarms.values()) {
      total += entry.activeWorkerCount;
    }
    return total;
  }

  private isSwarmChildSession(sessionId: string): boolean {
    const sess = this.db.getSession(sessionId);
    return Boolean(sess && sess.title.startsWith('[swarm-child]'));
  }

  getSwarmView(swarmId: string): SwarmRunView | undefined {
    const swarm = this.db.getSwarmRun(swarmId);
    if (!swarm) return undefined;
    const tasks = this.db.listSwarmTasks(swarmId);
    const patches = this.db.listSwarmCandidatePatches({ swarmId });
    return {
      swarm,
      tasks,
      patches,
      activeWorkers: this.getActiveWorkerCount(swarmId),
    };
  }

  listSwarms(opts?: { sessionId?: string; spaceId?: string; limit?: number }): SwarmRunView[] {
    return this.db
      .listSwarmRuns(opts)
      .map((s) => this.getSwarmView(s.swarm_id)!)
      .filter(Boolean);
  }

  /**
   * Exposed atomic task claim/renew/complete operations for both internal workers and race verification.
   */
  claimTask(input: {
    taskId: string;
    workerId: string;
    leaseMs?: number;
    nowMs?: number;
  }): { claimed: boolean; task?: SwarmTaskRecord; reason?: string } {
    return this.db.claimSwarmTaskAtomic({
      taskId: input.taskId,
      workerId: input.workerId,
      leaseMs: input.leaseMs ?? DEFAULT_SWARM_LEASE_MS,
      nowMs: input.nowMs,
    });
  }

  renewTaskLease(input: {
    taskId: string;
    workerId: string;
    expectedVersion: number;
    leaseMs?: number;
    nextStatus?: 'claimed' | 'running';
    nowMs?: number;
  }): { ok: boolean; task?: SwarmTaskRecord; reason?: string } {
    return this.db.renewSwarmTaskLeaseAtomic({
      taskId: input.taskId,
      workerId: input.workerId,
      expectedVersion: input.expectedVersion,
      leaseMs: input.leaseMs ?? DEFAULT_SWARM_LEASE_MS,
      nextStatus: input.nextStatus,
      nowMs: input.nowMs,
    });
  }

  completeTask(input: {
    taskId: string;
    workerId: string;
    expectedVersion: number;
    status: 'completed' | 'failed' | 'cancelled' | 'timed_out';
    turnsUsed?: number;
    spentMicroUsd?: number;
    result?: SwarmTaskResult;
    errorMessage?: string | null;
    nowMs?: number;
  }): { ok: boolean; task?: SwarmTaskRecord; reason?: string } {
    return this.db.completeSwarmTaskAtomic({
      taskId: input.taskId,
      workerId: input.workerId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      turnsUsed: input.turnsUsed,
      spentMicroUsd: input.spentMicroUsd,
      resultJson: input.result ? JSON.stringify(input.result) : null,
      errorMessage: input.errorMessage ?? null,
      nowMs: input.nowMs,
    });
  }

  async startSwarm(
    input: StartSwarmInput,
    options?: { waitForCompletion?: boolean },
  ): Promise<SwarmRunView> {
    const requestedDepth = input.depth ?? 1;
    if (requestedDepth > MAX_SWARM_DEPTH || this.isSwarmChildSession(input.sessionId)) {
      throw new Error(
        `SWARM_DEPTH_EXCEEDED: Read-only /swarm enforces max depth ${MAX_SWARM_DEPTH}; nested subagent spawning is forbidden.`,
      );
    }

    const goal = input.goal.trim();
    if (!goal) {
      throw new Error('Swarm goal is required');
    }

    // Clamp once, before tasks are created. This applies to panel, /swarm,
    // tool and API callers and leaves running task contracts unchanged.
    const caps = conversationPreferences(this.db.getSetting<Partial<AppSettings>>('settings', {}).conversation);
    const maxConcurrency = Math.min(
      Math.max(1, Math.floor(input.maxConcurrency ?? MAX_SWARM_CONCURRENCY)),
      MAX_SWARM_CONCURRENCY, caps.swarmConcurrency,
    );
    const maxTurnsPerAgent = Math.min(
      Math.max(1, Math.floor(input.maxTurnsPerAgent ?? MAX_SWARM_TURNS_PER_AGENT)),
      MAX_SWARM_TURNS_PER_AGENT, caps.swarmTurns,
    );
    const deadlineMs = Math.min(
      Math.max(500, Math.floor(input.deadlineMs ?? DEFAULT_SWARM_DEADLINE_MS)),
      300_000,
    );
    const now = Date.now();
    const deadlineAt = now + deadlineMs;

    // Shared parent micro-USD budget bounded by global remaining daily budget
    const globalBudget = this.roleRequestService.getBudgetStatus();
    const globalRemainingMicro =
      globalBudget.dailyBudgetMicroUsd && globalBudget.dailyBudgetMicroUsd > 0
        ? Math.max(
            0,
            globalBudget.dailyBudgetMicroUsd -
              (globalBudget.todaySettledMicroUsd ?? 0) -
              (globalBudget.heldMicroUsd ?? 0),
          )
        : 5_000_000;
    const requestedBudgetMicro =
      typeof input.budgetMicroUsd === 'number' && Number.isFinite(input.budgetMicroUsd)
        ? Math.max(0, Math.floor(input.budgetMicroUsd))
        : Math.min(globalRemainingMicro, 250_000);
    const effectiveBudgetMicro = Math.min(requestedBudgetMicro, globalRemainingMicro);

    const parentRun = this.db.createDurableRun({
      kind: 'swarm',
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      role: 'swarm_parent',
      permissionSummary: 'readonly:depth=1:concurrency<=2:turns<=6',
      status: 'running',
      paramsJson: JSON.stringify({
        goal,
        maxConcurrency,
        maxTurnsPerAgent,
        budgetMicroUsd: effectiveBudgetMicro,
        deadlineMs,
      }),
    });

    const swarm = this.db.createSwarmRun({
      parentRunId: parentRun.run_id,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      goal,
      depth: 1,
      maxConcurrency,
      maxTurnsPerAgent,
      budgetMicroUsd: effectiveBudgetMicro,
      deadlineAt,
      status: input.manualClaimOnly ? 'queued' : 'running',
    });

    const routing = this.orchestrator.getModelRouting();
    const specs =
      input.tasks && input.tasks.length > 0
        ? input.tasks.slice(0, 6)
        : buildDefaultSubtasks(goal, input.inputRefs);

    for (let idx = 0; idx < specs.length; idx += 1) {
      const spec = specs[idx];
      const role: ModelRole = spec.modelRole ?? 'executor';
      const roleTarget = routing[role] ?? routing.chat;
      const filteredTools = (
        spec.allowedTools && spec.allowedTools.length > 0
          ? spec.allowedTools
          : ['read_file', 'document_read', 'propose_candidate_patch']
      ).filter((t) => SWARM_READONLY_TOOL_SET.has(t));

      const childSession = this.db.createSession({
        spaceId: input.spaceId,
        title: `[swarm-child] ${swarm.swarm_id.slice(-6)} · ${spec.title.slice(0, 40)}`,
        uiMode: 'control',
        permissionMode: 'readonly',
        modelId: spec.modelId || roleTarget?.modelId || null,
      });

      this.db.createSwarmTask({
        swarmId: swarm.swarm_id,
        childSessionId: childSession.id,
        title: spec.title.trim() || `Subtask ${idx + 1}`,
        prompt: spec.prompt.trim() || goal,
        dependsOn: spec.dependsOn ?? [],
        modelRole: role,
        gatewayId: spec.gatewayId ?? roleTarget?.gatewayId ?? null,
        modelId: spec.modelId ?? roleTarget?.modelId ?? null,
        allowedTools: filteredTools.length > 0 ? filteredTools : ['read_file'],
        inputRefs: spec.inputRefs ?? input.inputRefs ?? [],
        maxTurns: Math.min(spec.maxTurns ?? maxTurnsPerAgent, maxTurnsPerAgent),
        deadlineAt: spec.deadlineMs ? Math.min(now + spec.deadlineMs, deadlineAt) : deadlineAt,
      });
    }

    this.emitEvent?.(input.sessionId, 'swarm.updated', {
      action: 'started',
      swarm: this.getSwarmView(swarm.swarm_id),
    });

    if (input.manualClaimOnly) {
      return this.getSwarmView(swarm.swarm_id)!;
    }

    const parentController = new AbortController();
    const state = {
      parentController,
      workerControllers: new Set<AbortController>(),
      activeWorkerCount: 0,
      completionPromise: undefined as Promise<SwarmRunView> | undefined,
    };
    this.activeSwarms.set(swarm.swarm_id, state);

    const overallTimer = setTimeout(() => {
      this.abortSwarmInternal(swarm.swarm_id, 'SWARM_DEADLINE_EXCEEDED', 'timed_out');
    }, deadlineMs);
    overallTimer.unref?.();

    const execPromise = this.runWorkerPool(
      swarm.swarm_id,
      input.workspaceDir,
      input.leaseMs ?? DEFAULT_SWARM_LEASE_MS,
      state,
    ).finally(() => {
      clearTimeout(overallTimer);
      this.activeSwarms.delete(swarm.swarm_id);
    });
    state.completionPromise = execPromise;

    if (options?.waitForCompletion !== false) {
      return execPromise;
    }
    return this.getSwarmView(swarm.swarm_id)!;
  }

  private abortSwarmInternal(
    swarmId: string,
    reason: string,
    terminalStatus: 'cancelled' | 'timed_out',
  ): SwarmRunView | undefined {
    const swarm = this.db.getSwarmRun(swarmId);
    if (!swarm) return undefined;

    this.db.updateSwarmRun(swarmId, {
      status: terminalStatus,
      cancelRequested: terminalStatus === 'cancelled',
    });
    this.db.updateDurableRunWithEvent(
      swarm.parent_run_id,
      {
        status: terminalStatus === 'cancelled' ? 'cancelled' : 'failed',
        cancelRequested: true,
        errorMessage: reason,
        finishedAt: Date.now(),
      },
      { type: 'run.updated', payload: { status: terminalStatus, reason } },
    );

    const active = this.activeSwarms.get(swarmId);
    if (active) {
      if (!active.parentController.signal.aborted) {
        active.parentController.abort(new Error(reason));
      }
      for (const wc of active.workerControllers) {
        if (!wc.signal.aborted) {
          wc.abort(new Error(reason));
        }
      }
    }

    this.db.forceCancelSwarmTasks(swarmId, reason);
    const view = this.getSwarmView(swarmId);
    if (view) {
      this.emitEvent?.(swarm.session_id, 'swarm.updated', {
        action: terminalStatus,
        swarm: view,
        reason,
      });
    }
    return view;
  }

  async cancelSwarm(swarmId: string, reason = 'Cancelled by user'): Promise<SwarmRunView | undefined> {
    const active = this.activeSwarms.get(swarmId);
    const view = this.abortSwarmInternal(swarmId, reason, 'cancelled');
    if (active?.completionPromise) {
      await active.completionPromise.catch(() => {});
    }
    return this.getSwarmView(swarmId) ?? view;
  }

  async stopAll(): Promise<void> {
    const ids = [...this.activeSwarms.keys()];
    await Promise.all(ids.map((id) => this.cancelSwarm(id, 'Daemon stopping')));
  }

  private async runWorkerPool(
    swarmId: string,
    workspaceDir: string,
    leaseMs: number,
    state: {
      parentController: AbortController;
      workerControllers: Set<AbortController>;
      activeWorkerCount: number;
    },
  ): Promise<SwarmRunView> {
    const swarm = this.db.getSwarmRun(swarmId);
    if (!swarm) {
      throw new Error(`Swarm not found: ${swarmId}`);
    }

    const runSingleWorker = async (workerIdx: number): Promise<void> => {
      const workerId = `worker_${swarmId.slice(-6)}_${workerIdx}_${crypto.randomBytes(2).toString('hex')}`;

      while (!state.parentController.signal.aborted) {
        const curSwarm = this.db.getSwarmRun(swarmId);
        if (!curSwarm || curSwarm.cancel_requested === 1) break;

        const allTasks = this.db.listSwarmTasks(swarmId);
        const completedIds = new Set(
          allTasks.filter((t) => t.status === 'completed').map((t) => t.task_id),
        );

        const nextPending = allTasks.find((t) => {
          if (t.status !== 'pending') return false;
          let deps: string[] = [];
          try {
            deps = JSON.parse(t.depends_on_json || '[]') as string[];
          } catch {
            deps = [];
          }
          return deps.every((d) => completedIds.has(d));
        });

        if (!nextPending) {
          break;
        }

        const claim = this.claimTask({
          taskId: nextPending.task_id,
          workerId,
          leaseMs,
        });
        if (!claim.claimed || !claim.task) {
          // Lost race to sibling worker — loop and look for another pending task
          continue;
        }

        let currentTask = claim.task;
        const renewRunning = this.renewTaskLease({
          taskId: currentTask.task_id,
          workerId,
          expectedVersion: currentTask.version,
          leaseMs,
          nextStatus: 'running',
        });
        if (!renewRunning.ok || !renewRunning.task) {
          continue;
        }
        currentTask = renewRunning.task;

        const workerController = new AbortController();
        const onParentAbort = () => {
          if (!workerController.signal.aborted) {
            workerController.abort(state.parentController.signal.reason);
          }
        };
        state.parentController.signal.addEventListener('abort', onParentAbort, { once: true });
        state.workerControllers.add(workerController);
        state.activeWorkerCount += 1;

        const remainingTaskMs = Math.max(100, currentTask.deadline_at - Date.now());
        let timedOut = false;
        const taskTimer = setTimeout(() => {
          timedOut = true;
          if (!workerController.signal.aborted) {
            workerController.abort(new Error('SWARM_TASK_TIMEOUT'));
          }
        }, remainingTaskMs);
        taskTimer.unref?.();

        try {
          let allowedTools: string[] = ['read_file'];
          let inputRefs: string[] = [];
          try {
            allowedTools = JSON.parse(currentTask.allowed_tools_json || '[]') as string[];
            inputRefs = JSON.parse(currentTask.input_refs_json || '[]') as string[];
          } catch {
            // fallback defaults
          }

          const subRes = await this.agentLoop.runIsolatedReadOnlySubtask({
            childSessionId: currentTask.child_session_id || swarm.session_id,
            spaceId: swarm.space_id,
            parentRunId: swarm.parent_run_id,
            taskId: currentTask.task_id,
            actorId: swarm.actor_id,
            workspaceDir,
            prompt: currentTask.prompt,
            inputRefs,
            allowedTools,
            modelRole: currentTask.model_role,
            gatewayId: currentTask.gateway_id,
            modelId: currentTask.model_id,
            maxTurns: currentTask.max_turns,
            signal: workerController.signal,
            onHeartbeat: () => {
              const renewed = this.renewTaskLease({
                taskId: currentTask.task_id,
                workerId,
                expectedVersion: currentTask.version,
                leaseMs,
                nextStatus: 'running',
              });
              if (renewed.ok && renewed.task) {
                currentTask = renewed.task;
                return true;
              }
              return false;
            },
            onReserveBudget: (estimateMicroUsd) => {
              const res = this.db.reserveSwarmBudgetAtomic(swarmId, estimateMicroUsd);
              if (!res.ok) {
                return {
                  ok: false,
                  reservedMicroUsd: 0,
                  reason: `SWARM_BUDGET_EXHAUSTED: remaining ${res.remainingMicroUsd} micro-USD < needed ${estimateMicroUsd} micro-USD`,
                };
              }
              return { ok: true, reservedMicroUsd: estimateMicroUsd };
            },
            onSettleBudget: (reserved, actual) => {
              this.db.settleSwarmBudgetAtomic(swarmId, reserved, actual);
            },
            onReleaseBudget: (reserved) => {
              this.db.releaseSwarmBudgetAtomic(swarmId, reserved);
            },
          });

          // Persist any candidate patches (never direct disk writes!)
          const patchIds: string[] = [];
          for (const cand of subRes.candidatePatches) {
            const pathCheck = isSharedDependencyOrEscapePath(workspaceDir, cand.filePath);
            const rec = this.db.createSwarmCandidatePatch({
              swarmId,
              taskId: currentTask.task_id,
              sessionId: swarm.session_id,
              spaceId: swarm.space_id,
              filePath: cand.filePath,
              unifiedDiff: cand.unifiedDiff,
              proposedContent: cand.proposedContent ?? null,
              rationale: pathCheck.blocked
                ? pathCheck.reason || 'Blocked shared dependency write'
                : (cand.rationale ?? null),
              status: pathCheck.blocked ? 'blocked_shared_dep' : 'pending_review',
            });
            patchIds.push(rec.patch_id);
          }

          const taskStatus = timedOut
            ? 'timed_out'
            : subRes.aborted || state.parentController.signal.aborted
              ? 'cancelled'
              : subRes.ok
                ? 'completed'
                : 'failed';

          const structuredResult: SwarmTaskResult = {
            conclusion: subRes.conclusion,
            sources: subRes.sources,
            costMicroUsd: subRes.spentMicroUsd,
            openQuestions: subRes.openQuestions,
            candidatePatchIds: patchIds,
          };

          this.completeTask({
            taskId: currentTask.task_id,
            workerId,
            expectedVersion: currentTask.version,
            status: taskStatus,
            turnsUsed: subRes.turnsUsed,
            spentMicroUsd: subRes.spentMicroUsd,
            result: structuredResult,
            errorMessage: subRes.ok ? null : subRes.error || taskStatus,
          });

          if (subRes.budgetExhausted) {
            this.db.updateSwarmRun(swarmId, { status: 'budget_exhausted' });
          }

          this.emitEvent?.(swarm.session_id, 'swarm.updated', {
            action: 'task_updated',
            swarm: this.getSwarmView(swarmId),
            taskId: currentTask.task_id,
          });
        } finally {
          clearTimeout(taskTimer);
          state.parentController.signal.removeEventListener('abort', onParentAbort);
          state.workerControllers.delete(workerController);
          state.activeWorkerCount = Math.max(0, state.activeWorkerCount - 1);
        }
      }
    };

    const workers = Array.from({ length: swarm.max_concurrency }, (_, i) => runSingleWorker(i + 1));
    await Promise.all(workers);

    const latest = this.db.getSwarmRun(swarmId)!;
    const finalTasks = this.db.listSwarmTasks(swarmId);
    let finalStatus = latest.status;
    if (latest.cancel_requested === 1 || latest.status === 'cancelled') {
      finalStatus = 'cancelled';
    } else if (latest.status === 'budget_exhausted') {
      finalStatus = 'budget_exhausted';
    } else if (finalTasks.some((t) => t.status === 'timed_out')) {
      finalStatus = 'timed_out';
    } else if (finalTasks.every((t) => t.status === 'completed')) {
      finalStatus = 'completed';
    } else if (finalTasks.some((t) => t.status === 'failed')) {
      finalStatus = 'failed';
    }

    const summary = {
      conclusions: finalTasks.map((t) => {
        let parsed: SwarmTaskResult | null = null;
        try {
          parsed = t.result_json ? (JSON.parse(t.result_json) as SwarmTaskResult) : null;
        } catch {
          parsed = null;
        }
        return {
          taskId: t.task_id,
          title: t.title,
          status: t.status,
          conclusion: parsed?.conclusion ?? t.error_message ?? '',
          sources: parsed?.sources ?? [],
          costMicroUsd: t.spent_micro_usd,
          openQuestions: parsed?.openQuestions ?? [],
        };
      }),
      totalSpentMicroUsd: latest.spent_micro_usd,
      patchCount: this.db.listSwarmCandidatePatches({ swarmId }).length,
    };

    this.db.updateSwarmRun(swarmId, {
      status: finalStatus,
      summaryJson: JSON.stringify(summary),
    });
    this.db.updateDurableRunWithEvent(
      latest.parent_run_id,
      {
        status:
          finalStatus === 'completed'
            ? 'succeeded'
            : finalStatus === 'cancelled'
              ? 'cancelled'
              : 'failed',
        resultJson: JSON.stringify(summary),
        finishedAt: Date.now(),
      },
      { type: 'run.updated', payload: { status: finalStatus, swarmId } },
    );

    const finalView = this.getSwarmView(swarmId)!;
    this.emitEvent?.(latest.session_id, 'swarm.updated', {
      action: 'finished',
      swarm: finalView,
    });
    return finalView;
  }

  /**
   * Explicitly applies a human-confirmed candidate patch through the managed CoreToolExecutor
   * write chain (SafetyGuard + Checkpoint Undo). Rejects shared dependencies and symlink escapes.
   */
  async applyCandidatePatch(input: {
    patchId: string;
    actorId: string;
    workspaceDir: string;
  }): Promise<{ ok: boolean; patch: SwarmCandidatePatchRecord; checkpointId?: string; error?: string }> {
    const patch = this.db.getSwarmCandidatePatch(input.patchId);
    if (!patch) {
      throw new Error(`Candidate patch not found: ${input.patchId}`);
    }
    if (patch.status === 'blocked_shared_dep') {
      return {
        ok: false,
        patch,
        error: `Patch '${patch.patch_id}' targets a forbidden shared dependency or protected path`,
      };
    }
    if (patch.status !== 'pending_review') {
      throw new Error(`Patch '${patch.patch_id}' is already in status '${patch.status}'`);
    }
    if (patch.proposed_content === null) {
      throw new Error(
        `Patch '${patch.patch_id}' has diff preview only (no proposedContent) and must be reviewed manually.`,
      );
    }

    const pathCheck = isSharedDependencyOrEscapePath(input.workspaceDir, patch.file_path);
    if (pathCheck.blocked) {
      const blockedPatch = this.db.updateSwarmCandidatePatch(patch.patch_id, {
        status: 'blocked_shared_dep',
      })!;
      return {
        ok: false,
        patch: blockedPatch,
        error: pathCheck.reason,
      };
    }

    const writeRes = await this.coreExecutor.execute(
      {
        id: `swarm_patch_${patch.patch_id}`,
        name: 'write_file',
        arguments: {
          path: patch.file_path,
          content: patch.proposed_content,
        },
      },
      {
        sessionId: patch.session_id,
        spaceId: patch.space_id,
        actorId: input.actorId,
        workspaceDir: input.workspaceDir,
        permissionMode: 'workspace',
      },
    );

    if (!writeRes.ok) {
      return {
        ok: false,
        patch,
        error: writeRes.error || 'Managed write_file rejected patch application',
      };
    }

    const applied = this.db.updateSwarmCandidatePatch(patch.patch_id, {
      status: 'applied',
      checkpointId: writeRes.checkpointId ?? null,
    })!;
    this.emitEvent?.(patch.session_id, 'swarm.updated', {
      action: 'patch_applied',
      patch: applied,
    });
    return {
      ok: true,
      patch: applied,
      checkpointId: writeRes.checkpointId,
    };
  }

  rejectCandidatePatch(patchId: string): SwarmCandidatePatchRecord {
    const patch = this.db.getSwarmCandidatePatch(patchId);
    if (!patch) {
      throw new Error(`Candidate patch not found: ${patchId}`);
    }
    const updated = this.db.updateSwarmCandidatePatch(patchId, { status: 'rejected' })!;
    this.emitEvent?.(patch.session_id, 'swarm.updated', {
      action: 'patch_rejected',
      patch: updated,
    });
    return updated;
  }
}
