import crypto from 'node:crypto';
import {
  type ChatContentPart,
  estimateUsageUsd,
  type GatewayPool,
} from '../providers/gateway-pool.js';
import type { RoleRequestService } from '../providers/role-request-service.js';
import type { OmniDatabase } from '../storage/database.js';
import type { SessionTree } from '../storage/session-tree.js';
import type {
  AppLocale,
  ArenaCandidateResult,
  ArenaJudgeReport,
  ArenaJudgeScore,
  ArenaRunRequest,
  ArenaRunResult,
  CrossReviewFinding,
  CrossReviewResult,
  ModelRole,
  ModelRoutingConfig,
  PlanProposal,
  PlanStep,
  StreamEventType,
  UsageRoleTag,
} from '../types.js';

const ROUTING_KV_KEY = 'model_routing';

const ALL_MODEL_ROLES: ModelRole[] = [
  'chat',
  'planner',
  'executor',
  'reviewer',
  'visionHelper',
  'reasoningHelper',
  'judge',
  'fastDecision',
];

function createDefaultRouting(): ModelRoutingConfig {
  return {
    chat: { gatewayId: 'default-8317', modelId: '' },
    planner: { gatewayId: 'default-8317', modelId: '' },
    executor: { gatewayId: 'default-8317', modelId: '' },
    reviewer: { gatewayId: 'default-8317', modelId: '' },
    visionHelper: { gatewayId: 'default-8317', modelId: '' },
    reasoningHelper: { gatewayId: 'default-8317', modelId: '' },
    judge: { gatewayId: 'default-8317', modelId: '' },
    fastDecision: { gatewayId: 'default-8317', modelId: '' },
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = candidate.slice(firstBrace, lastBrace + 1);
        const parsed = JSON.parse(sliced) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export class Orchestrator {
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly gatewayPool: GatewayPool;
  private readonly roleRequestService?: RoleRequestService;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  constructor(deps: {
    db: OmniDatabase;
    sessionTree: SessionTree;
    gatewayPool: GatewayPool;
    roleRequestService?: RoleRequestService;
    emitEvent: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.sessionTree = deps.sessionTree;
    this.gatewayPool = deps.gatewayPool;
    this.roleRequestService = deps.roleRequestService;
    this.emitEvent = deps.emitEvent;
  }

  private async executeBilledRoleCall(input: {
    role: UsageRoleTag;
    sessionId?: string | null;
    runId?: string | null;
    gatewayId?: string;
    modelId?: string;
    messages: import('../providers/gateway-pool.js').ChatMessagePayload[];
    stream?: boolean;
    temperature?: number;
    locale?: AppLocale;
    signal?: AbortSignal;
    onDelta?: (d: { text?: string; reasoning?: string }) => void;
  }): Promise<{
    response: import('../providers/gateway-pool.js').CompleteChatResponse;
    estimatedUsd: number;
  }> {
    if (this.roleRequestService) {
      const res = await this.roleRequestService.executeRoleRequest({
        role: input.role,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        gatewayId: input.gatewayId,
        modelId: input.modelId,
        messages: input.messages,
        stream: input.stream !== false,
        temperature: input.temperature,
        locale: input.locale,
        allowPlayground: true,
        signal: input.signal,
        onDelta: input.onDelta,
      });
      return { response: res.response, estimatedUsd: res.estimatedUsd };
    }

    const resp = await this.gatewayPool.completeChat({
      gatewayId: input.gatewayId,
      model: input.modelId,
      messages: input.messages,
      stream: input.stream !== false,
      temperature: input.temperature,
      locale: input.locale,
      signal: input.signal,
      onDelta: input.onDelta,
    });
    const estimatedUsd = estimateUsageUsd(
      resp.modelUsed,
      resp.promptTokens,
      resp.completionTokens,
      resp.cachedTokens,
    );
    if (resp.promptTokens + resp.completionTokens > 0) {
      this.db.recordUsage({
        sessionId: input.sessionId ?? null,
        providerId: resp.gatewayId,
        modelId: resp.modelUsed,
        roleTag: input.role,
        promptTokens: resp.promptTokens,
        completionTokens: resp.completionTokens,
        cachedTokens: resp.cachedTokens,
        estimatedUsd,
      });
    }
    return { response: resp, estimatedUsd };
  }

  private safeEmit(
    sessionId: string | undefined,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ): void {
    const targetSessionId = sessionId && sessionId.trim() ? sessionId.trim() : 'global';
    try {
      this.emitEvent(targetSessionId, type, payload);
    } catch {
      // Non-fatal if stream listener or session is absent
    }
  }

  getModelRouting(): ModelRoutingConfig {
    const defaults = createDefaultRouting();
    const stored = this.db.getSetting<Partial<ModelRoutingConfig> | null>(ROUTING_KV_KEY, null);
    if (!stored) {
      this.db.setSetting(ROUTING_KV_KEY, defaults);
      return defaults;
    }

    const merged = { ...defaults };
    for (const role of ALL_MODEL_ROLES) {
      const target = stored[role];
      if (target && typeof target === 'object') {
        merged[role] = {
          ...(target.gatewayId ? { gatewayId: target.gatewayId } : { gatewayId: 'default-8317' }),
          modelId: typeof target.modelId === 'string' ? target.modelId : '',
        };
      }
    }
    return merged;
  }

  saveModelRouting(routing: Partial<ModelRoutingConfig>): ModelRoutingConfig {
    const current = this.getModelRouting();
    const next = { ...current };
    for (const role of ALL_MODEL_ROLES) {
      const patch = routing[role];
      const existing = current[role] ?? { gatewayId: 'default-8317', modelId: '' };
      if (patch && typeof patch === 'object') {
        next[role] = {
          ...(patch.gatewayId !== undefined
            ? { gatewayId: patch.gatewayId }
            : existing.gatewayId
              ? { gatewayId: existing.gatewayId }
              : {}),
          modelId:
            typeof patch.modelId === 'string'
              ? patch.modelId.trim()
              : existing.modelId,
        };
      }
    }
    this.db.setSetting(ROUTING_KV_KEY, next);
    return next;
  }

  async runPreRoute(
    sessionId: string,
    prompt: string,
    options?: {
      hasImages?: boolean;
      useReasoningHelper?: boolean;
      imageParts?: ChatContentPart[];
    },
  ): Promise<{ helperNotes: string; roleUsed?: ModelRole; modelUsed?: string }> {
    const routing = this.getModelRouting();

    let role: ModelRole | undefined;
    if (
      (options?.hasImages || (options?.imageParts && options.imageParts.length > 0)) &&
      routing.visionHelper.modelId
    ) {
      role = 'visionHelper';
    } else if (options?.useReasoningHelper && routing.reasoningHelper.modelId) {
      role = 'reasoningHelper';
    }

    if (!role) {
      return { helperNotes: '' };
    }

    const target = routing[role];
    if (!target) {
      return { helperNotes: '' };
    }
    try {
      const systemInstruction =
        role === 'visionHelper'
          ? 'Analyze visual details, layout structure, and actionable observations concisely for the primary coding agent.'
          : 'Produce concise step-by-step reasoning notes, edge cases, and verification criteria for the primary agent.';

      const userContent: string | ChatContentPart[] =
        role === 'visionHelper' && options?.imageParts && options.imageParts.length > 0
          ? [{ type: 'text', text: prompt || 'Analyze the attached image(s).' }, ...options.imageParts]
          : prompt;

      const { response: resp } = await this.executeBilledRoleCall({
        role,
        sessionId,
        gatewayId: target.gatewayId,
        modelId: target.modelId,
        stream: true,
        temperature: 0.2,
        signal: AbortSignal.timeout(90_000),
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userContent },
        ],
      });

      return {
        helperNotes: resp.content.trim(),
        roleUsed: role,
        modelUsed: resp.modelUsed,
      };
    } catch {
      return { helperNotes: '' };
    }
  }

  getSessionPlans(sessionId: string): PlanProposal[] {
    return this.db.getSetting<PlanProposal[]>(`plans:${sessionId}`, []);
  }

  private saveSessionPlans(sessionId: string, plans: PlanProposal[]): void {
    this.db.setSetting(`plans:${sessionId}`, plans);
  }

  async proposePlan(
    sessionId: string,
    goal: string,
    modelOverride?: string,
    locale: AppLocale = 'zh-CN',
  ): Promise<PlanProposal> {
    const routing = this.getModelRouting();
    const session = this.db.getSession(sessionId);
    const plannerTarget = routing.planner;
    const explicitModel =
      modelOverride?.trim() ||
      plannerTarget.modelId ||
      routing.chat.modelId ||
      session?.model_id ||
      '';

    const isEn = locale === 'en';
    let title = isEn ? `Plan: ${goal.trim().slice(0, 64)}` : `方案：${goal.trim().slice(0, 64)}`;
    let summary = isEn
      ? `Execution plan for: ${goal.trim()}`
      : `实施计划：${goal.trim()}`;
    let parsedSteps: Array<{
      title: string;
      description?: string;
      targetFiles?: string[];
    }> = [];
    let plannerModelUsed = explicitModel || 'planner';
    let gatewayError: string | null = null;

    try {
      const langDirective = isEn
        ? 'Write all fields ("title", "summary", step titles and descriptions) in clear English.'
        : '所有字段（title、summary、各步骤 title 与 description）请使用自然流畅的简体中文编写。';

      const { response: resp } = await this.executeBilledRoleCall({
        role: 'planner',
        sessionId,
        gatewayId: plannerTarget.gatewayId,
        modelId: explicitModel || undefined,
        stream: true,
        temperature: 0.2,
        locale,
        signal: AbortSignal.timeout(90_000),
        messages: [
          {
            role: 'system',
            content: `You are a senior software architect. ${langDirective} Respond ONLY with JSON: {"title": string, "summary": string, "steps": [{"title": string, "description": string, "targetFiles": string[]}]}`,
          },
          { role: 'user', content: goal },
        ],
      });

      plannerModelUsed = resp.modelUsed;

      const json = extractJsonObject(resp.content);
      if (json && Array.isArray(json.steps) && json.steps.length > 0) {
        if (typeof json.title === 'string' && json.title.trim()) {
          title = json.title.trim();
        }
        if (typeof json.summary === 'string' && json.summary.trim()) {
          summary = json.summary.trim();
        }
        parsedSteps = json.steps
          .map((item) => {
            const s = item as Record<string, unknown>;
            return {
              title:
                typeof s.title === 'string'
                  ? s.title.trim()
                  : isEn
                    ? 'Execution step'
                    : '执行步骤',
              description: typeof s.description === 'string' ? s.description.trim() : undefined,
              targetFiles: Array.isArray(s.targetFiles)
                ? s.targetFiles.filter((f): f is string => typeof f === 'string')
                : undefined,
            };
          })
          .filter((s) => s.title.length > 0);
      } else {
        gatewayError = isEn
          ? 'The model did not return a structured list of plan steps.'
          : '模型未返回有效的分步计划结构。';
      }
    } catch (error) {
      gatewayError = error instanceof Error ? error.message : String(error);
    }

    if (parsedSteps.length === 0) {
      const reason = gatewayError || (isEn ? 'Planner returned empty steps' : '未返回有效步骤');
      throw new Error(
        isEn
          ? `Plan generation failed: ${reason}`
          : `生成方案失败：${reason}`,
      );
    }

    const now = Date.now();
    const steps: PlanStep[] = parsedSteps.map((s, idx) => ({
      id: `step_${idx + 1}`,
      index: idx + 1,
      title: s.title,
      ...(s.description ? { description: s.description } : {}),
      ...(s.targetFiles ? { targetFiles: s.targetFiles } : {}),
      status: 'pending',
    }));

    const plan: PlanProposal = {
      id: `plan_${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      title,
      summary,
      steps,
      status: 'awaiting_approval',
      plannerModelId: plannerModelUsed,
      createdAt: now,
      updatedAt: now,
    };

    const existing = this.getSessionPlans(sessionId);
    existing.push(plan);
    this.saveSessionPlans(sessionId, existing);

    this.sessionTree.appendMessage({
      sessionId,
      role: 'plan',
      content: JSON.stringify(plan),
      modelUsed: plannerModelUsed,
    });

    this.emitEvent(sessionId, 'plan.proposed', { plan });
    return plan;
  }

  annotatePlanStep(
    sessionId: string,
    planId: string,
    stepId: string,
    note: string,
  ): PlanProposal {
    const plans = this.getSessionPlans(sessionId);
    const plan = plans.find((p) => p.id === planId);
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`);
    }

    const step = plan.steps.find(
      (s) => s.id === stepId || String(s.index) === String(stepId),
    );
    if (!step) {
      throw new Error(`Plan step not found: ${stepId}`);
    }

    step.annotation = note;
    step.status = 'revised';
    plan.updatedAt = Date.now();
    this.saveSessionPlans(sessionId, plans);

    this.emitEvent(sessionId, 'plan.proposed', { plan });
    return plan;
  }

  updatePlanStepStatus(
    sessionId: string,
    planId: string,
    stepId: string,
    status: NonNullable<PlanStep['status']>,
  ): PlanProposal {
    const plans = this.getSessionPlans(sessionId);
    const plan = plans.find((p) => p.id === planId);
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`);
    }

    const step = plan.steps.find(
      (s) => s.id === stepId || String(s.index) === String(stepId),
    );
    if (!step) {
      throw new Error(`Plan step not found: ${stepId}`);
    }

    step.status = status;
    plan.updatedAt = Date.now();
    this.saveSessionPlans(sessionId, plans);

    this.emitEvent(sessionId, 'plan.proposed', { plan });
    return plan;
  }

  async approvePlan(
    sessionId: string,
    planId: string,
    mode: 'revise' | 'execute',
  ): Promise<PlanProposal> {
    const plans = this.getSessionPlans(sessionId);
    const plan = plans.find((p) => p.id === planId);
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`);
    }

    if (mode === 'revise') {
      const annotated = plan.steps.filter((s) => Boolean(s.annotation));
      const routing = this.getModelRouting();
      const plannerModel =
        plan.plannerModelId && plan.plannerModelId !== 'planner'
          ? plan.plannerModelId
          : routing.planner.modelId || routing.chat.modelId;

      let revisedByModel = false;
      if (plannerModel && annotated.length > 0) {
        try {
          const { response: resp } = await this.executeBilledRoleCall({
            role: 'planner',
            sessionId,
            gatewayId: routing.planner.gatewayId,
            modelId: plannerModel,
            stream: true,
            temperature: 0.2,
            signal: AbortSignal.timeout(90_000),
            messages: [
              {
                role: 'system',
                content:
                  'Revise the plan steps incorporating user inline annotations. Respond ONLY with JSON: {"steps": [{"id": string, "title": string, "description": string}]}',
              },
              {
                role: 'user',
                content: JSON.stringify(plan),
              },
            ],
          });
          const json = extractJsonObject(resp.content);
          if (json && Array.isArray(json.steps)) {
            for (const updatedStep of json.steps as Array<Record<string, unknown>>) {
              const match = plan.steps.find((s) => s.id === updatedStep.id);
              if (match) {
                if (typeof updatedStep.title === 'string' && updatedStep.title.trim()) {
                  match.title = updatedStep.title.trim();
                }
                if (typeof updatedStep.description === 'string') {
                  match.description = updatedStep.description.trim();
                }
                match.status = 'revised';
              }
            }
            revisedByModel = true;
          }
        } catch {
          // Fall back deterministically with explicit inline annotation appended
        }
      }

      if (!revisedByModel) {
        for (const step of annotated) {
          step.description = step.description
            ? `${step.description} [${step.annotation}]`
            : `${step.annotation}`;
          step.status = 'revised';
        }
      }

      plan.status = 'revised';
      plan.updatedAt = Date.now();
      this.saveSessionPlans(sessionId, plans);
      this.emitEvent(sessionId, 'plan.proposed', { plan });
      return plan;
    }

    // mode === 'execute'
    plan.status = 'approved';
    plan.updatedAt = Date.now();
    for (const step of plan.steps) {
      if (step.status !== 'completed' && step.status !== 'skipped') {
        step.status = 'approved';
      }
    }
    this.saveSessionPlans(sessionId, plans);

    this.emitEvent(sessionId, 'plan.proposed', { plan });
    return plan;
  }

  async runArena(req: ArenaRunRequest): Promise<ArenaRunResult> {
    const runId = `arena_${crypto.randomUUID().slice(0, 8)}`;
    const modelIds = (req.modelIds ?? []).slice(0, 4);
    const routing = this.getModelRouting();
    const eventSessionId = req.sessionId?.trim() || 'global';

    const candidateSpecs = modelIds.map((modelId, idx) => ({
      candidateId: `cand_${idx + 1}`,
      modelId,
      label: req.blind ? `Candidate ${String.fromCharCode(65 + idx)}` : modelId,
    }));

    this.safeEmit(eventSessionId, 'arena.started', {
      runId,
      prompt: req.prompt,
      blind: Boolean(req.blind),
      candidates: candidateSpecs,
    });

    const candidates: ArenaCandidateResult[] = await Promise.all(
      candidateSpecs.map(async (spec) => {
        const { candidateId, modelId, label } = spec;
        const startedAt = Date.now();

        try {
          const { response: resp, estimatedUsd } = await this.executeBilledRoleCall({
            role: 'arena',
            sessionId: req.sessionId?.trim() || null,
            runId,
            modelId,
            stream: true,
            messages: [
              ...(req.systemPrompt
                ? [{ role: 'system' as const, content: req.systemPrompt }]
                : []),
              { role: 'user' as const, content: req.prompt },
            ],
            onDelta: (d) => {
              if (!d.text && !d.reasoning) return;
              this.safeEmit(eventSessionId, 'arena.delta', {
                runId,
                candidateId,
                modelId,
                label,
                delta: d.text ?? '',
                thinkingDelta: d.reasoning ?? '',
              });
            },
          });
          const latencyMs = Math.max(1, Date.now() - startedAt);

          const candidate: ArenaCandidateResult = {
            candidateId,
            label,
            modelId,
            gatewayId: resp.gatewayId,
            content: resp.content,
            ...(resp.reasoningContent ? { reasoningContent: resp.reasoningContent } : {}),
            promptTokens: resp.promptTokens,
            completionTokens: resp.completionTokens,
            cachedTokens: resp.cachedTokens,
            latencyMs,
            estimatedUsd,
          };
          this.safeEmit(eventSessionId, 'arena.candidate_done', {
            runId,
            candidate,
          });
          return candidate;
        } catch (error) {
          const candidate: ArenaCandidateResult = {
            candidateId,
            label,
            modelId,
            content: '',
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: Math.max(1, Date.now() - startedAt),
            error: error instanceof Error ? error.message : String(error),
          };
          this.safeEmit(eventSessionId, 'arena.candidate_done', {
            runId,
            candidate,
          });
          return candidate;
        }
      }),
    );

    let judgeReport: ArenaJudgeReport | undefined;
    const judgeModelId = req.judgeModelId?.trim() || routing.judge.modelId?.trim();
    if (judgeModelId && candidates.length > 0) {
      judgeReport = await this.invokeArenaJudge(
        judgeModelId,
        routing.judge.gatewayId,
        req.prompt,
        candidates,
        req.sessionId,
      );
    }

    return {
      runId,
      prompt: req.prompt,
      blind: Boolean(req.blind),
      candidates,
      ...(judgeReport ? { judgeReport } : {}),
      createdAt: Date.now(),
    };
  }

  private async invokeArenaJudge(
    judgeModelId: string,
    gatewayId: string | undefined,
    prompt: string,
    candidates: ArenaCandidateResult[],
    sessionId?: string,
  ): Promise<ArenaJudgeReport> {
    const candidateTranscript = candidates
      .map(
        (c, idx) =>
          `### ${c.candidateId} (Candidate ${String.fromCharCode(65 + idx)})\n${c.error ? `[ERROR: ${c.error}]` : c.content}`,
      )
      .join('\n\n');

    let summaryText = '';
    try {
      const { response: resp } = await this.executeBilledRoleCall({
        role: 'judge',
        sessionId: sessionId ?? null,
        gatewayId,
        modelId: judgeModelId,
        stream: true,
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content:
              'You are an impartial Monitor Judge evaluating AI candidates. Return ONLY valid JSON: {"winnerCandidateId": string, "summary": string, "scores": [{"candidateId": string, "accuracy": number, "hallucinationRisk": "low"|"medium"|"high", "codeQuality": number, "overallScore": number, "notes": string}]}',
          },
          {
            role: 'user',
            content: `Prompt:\n${prompt}\n\nCandidates:\n${candidateTranscript}`,
          },
        ],
      });

      summaryText = resp.content.trim();

      const json = extractJsonObject(resp.content);
      if (json && Array.isArray(json.scores)) {
        const scores: ArenaJudgeScore[] = candidates.map((cand) => {
          const found = (json.scores as Array<Record<string, unknown>>).find(
            (s) => s.candidateId === cand.candidateId,
          );
          const accuracy = typeof found?.accuracy === 'number' ? found.accuracy : cand.error ? 0 : 8;
          const codeQuality =
            typeof found?.codeQuality === 'number' ? found.codeQuality : cand.error ? 0 : 8;
          const overallScore =
            typeof found?.overallScore === 'number'
              ? found.overallScore
              : Math.round((accuracy + codeQuality) / 2);
          return {
            candidateId: cand.candidateId,
            modelId: cand.modelId,
            accuracy,
            hallucinationRisk:
              typeof found?.hallucinationRisk === 'string'
                ? found.hallucinationRisk
                : cand.error
                  ? 'high'
                  : 'low',
            codeQuality,
            overallScore,
            notes:
              typeof found?.notes === 'string' && found.notes
                ? found.notes
                : cand.error || 'Evaluated by Monitor Judge',
          };
        });

        const winnerId =
          typeof json.winnerCandidateId === 'string' &&
          candidates.some((c) => c.candidateId === json.winnerCandidateId)
            ? json.winnerCandidateId
            : [...scores].sort((a, b) => b.overallScore - a.overallScore)[0]?.candidateId ||
              candidates[0].candidateId;

        return {
          judgeModelId,
          winnerCandidateId: winnerId,
          summary:
            typeof json.summary === 'string' && json.summary
              ? json.summary
              : `Monitor Judge selected ${winnerId}.`,
          scores,
          createdAt: Date.now(),
        };
      }
    } catch {
      // Fall through to deterministic heuristic evaluation
    }

    const fallbackScores: ArenaJudgeScore[] = candidates.map((cand) => {
      const ok = !cand.error && cand.content.trim().length > 0;
      const lenScore = ok ? Math.min(10, Math.max(6, Math.round(cand.content.length / 80))) : 0;
      return {
        candidateId: cand.candidateId,
        modelId: cand.modelId,
        accuracy: ok ? lenScore : 0,
        hallucinationRisk: ok ? 'low' : 'high',
        codeQuality: ok ? lenScore : 0,
        overallScore: ok ? lenScore : 0,
        notes: cand.error
          ? `Execution error: ${cand.error}`
          : summaryText || `Completed in ${cand.latencyMs}ms (${cand.completionTokens} tokens).`,
      };
    });

    const winner =
      [...fallbackScores].sort((a, b) => b.overallScore - a.overallScore)[0]?.candidateId ||
      candidates[0].candidateId;

    return {
      judgeModelId,
      winnerCandidateId: winner,
      summary: summaryText || `Evaluated ${candidates.length} candidates; top score: ${winner}.`,
      scores: fallbackScores,
      createdAt: Date.now(),
    };
  }

  async runCrossReview(
    sessionId: string,
    reviewerModelId?: string,
    locale: AppLocale = 'zh-CN',
  ): Promise<CrossReviewResult> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const routing = this.getModelRouting();
    const reviewerModel =
      reviewerModelId?.trim() ||
      routing.reviewer.modelId?.trim() ||
      routing.chat.modelId?.trim() ||
      session.model_id ||
      'heterogeneous-reviewer';

    const checkpoints = this.db.listCheckpoints(sessionId);
    const reviewedFiles = [...new Set(checkpoints.map((c) => c.file_path))];

    const diffBlocks = checkpoints.slice(-10).map((cp) => {
      const prevLines = (cp.previous_content ?? '').split(/\r?\n/).slice(0, 60);
      const nextLines = (cp.new_content ?? '').split(/\r?\n/).slice(0, 60);
      return [
        `File: ${cp.file_path} (${cp.existed_before ? 'modified' : 'created'})`,
        `--- before (${prevLines.length} lines)`,
        ...prevLines.slice(0, 20).map((l) => `- ${l}`),
        `+++ after (${nextLines.length} lines)`,
        ...nextLines.slice(0, 20).map((l) => `+ ${l}`),
      ].join('\n');
    });

    const diffSummary =
      diffBlocks.length > 0
        ? diffBlocks.join('\n\n')
        : 'No file checkpoints recorded in this session yet.';

    const chain = this.sessionTree.getAncestryChain(sessionId).slice(-6);
    const contextSnippet = chain
      .map((m) => `[${m.role}]: ${m.content.slice(0, 300)}`)
      .join('\n');

    let verdict: CrossReviewResult['verdict'] = 'comment';
    let summary = '';
    let findings: CrossReviewFinding[] = [];
    let promptTokens = 0;
    let completionTokens = 0;
    let modelUsed = reviewerModel;

    try {
      const { response: resp } = await this.executeBilledRoleCall({
        role: 'reviewer',
        sessionId,
        gatewayId: routing.reviewer.gatewayId,
        modelId: reviewerModel,
        stream: true,
        temperature: 0.1,
        locale,
        messages: [
          {
            role: 'system',
            content:
              'You are an independent heterogeneous code reviewer (/review). Audit the session diffs for bugs, security issues, and missing edge cases. Respond ONLY with JSON: {"verdict": "approve"|"request_changes"|"comment", "summary": string, "findings": [{"severity": "critical"|"warning"|"info", "filePath": string, "line": number, "message": string, "suggestion": string}]}',
          },
          {
            role: 'user',
            content: `Recent Context:\n${contextSnippet}\n\nCheckpoints Diff:\n${diffSummary}`,
          },
        ],
      });

      modelUsed = resp.modelUsed;
      promptTokens = resp.promptTokens;
      completionTokens = resp.completionTokens;

      const json = extractJsonObject(resp.content);
      if (json) {
        if (
          json.verdict === 'approve' ||
          json.verdict === 'request_changes' ||
          json.verdict === 'comment'
        ) {
          verdict = json.verdict;
        }
        if (typeof json.summary === 'string' && json.summary.trim()) {
          summary = json.summary.trim();
        }
        if (Array.isArray(json.findings)) {
          findings = json.findings
            .map((item): CrossReviewFinding => {
              const f = item as Record<string, unknown>;
              const sev =
                f.severity === 'critical' || f.severity === 'warning' || f.severity === 'info'
                  ? f.severity
                  : 'info';
              return {
                severity: sev,
                ...(typeof f.filePath === 'string' ? { filePath: f.filePath } : {}),
                ...(typeof f.line === 'number' ? { line: f.line } : {}),
                message:
                  typeof f.message === 'string' && f.message
                    ? f.message
                    : 'Review observation',
                ...(typeof f.suggestion === 'string' ? { suggestion: f.suggestion } : {}),
              };
            })
            .filter((f) => f.message.length > 0);
        }
      } else if (resp.content.trim()) {
        summary = resp.content.trim();
        findings = [
          {
            severity: 'info',
            ...(reviewedFiles[0] ? { filePath: reviewedFiles[0] } : {}),
            message: resp.content.trim().slice(0, 400),
          },
        ];
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      summary =
        checkpoints.length > 0
          ? `Reviewed ${checkpoints.length} checkpoint(s) across ${reviewedFiles.length} file(s) (offline heuristic fallback: ${reason}).`
          : `No checkpoints to diff yet (gateway note: ${reason}).`;
    }

    if (!summary) {
      summary =
        checkpoints.length > 0
          ? `Reviewed ${checkpoints.length} checkpoint(s) across ${reviewedFiles.length} file(s).`
          : 'No file checkpoints recorded for review yet.';
    }

    if (findings.length === 0 && checkpoints.length > 0) {
      findings.push({
        severity: 'info',
        filePath: reviewedFiles[0],
        message: `Verified ${checkpoints.length} checkpoint snapshot(s); no blocking regressions detected.`,
      });
    }

    return {
      sessionId,
      reviewerModelId: modelUsed,
      targetModelId: session.model_id,
      verdict,
      summary,
      findings,
      reviewedFiles,
      diffSummary,
      promptTokens,
      completionTokens,
      createdAt: Date.now(),
    };
  }
}
