import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { McpClientManager } from '../ecosystem/mcp-client.js';
import type { OmniDatabase } from '../storage/database.js';
import type { SessionTree } from '../storage/session-tree.js';
import type {
  GrillBrief,
  GrillFact,
  GrillQuestion,
  GrillSessionState,
  PlanProposal,
  PlanStep,
  StreamEventType,
} from '../types.js';

const SENSITIVE_FIELD_RE =
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key|bearer\s+token|credential)\b|密码|密钥|访问令牌/i;

const MAX_QUESTIONS_PER_ROUND = 3;

export interface GrillAnswerInput {
  questionId: string;
  selectedOptionId?: string;
  answer?: string;
  skip?: boolean;
}

export class GrillManager {
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly mcpClient?: McpClientManager;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  constructor(deps: {
    db: OmniDatabase;
    sessionTree: SessionTree;
    mcpClient?: McpClientManager;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.sessionTree = deps.sessionTree;
    this.mcpClient = deps.mcpClient;
    this.emitEvent = deps.emitEvent;
  }

  private gatherAuthorizedFacts(spaceId: string, workspaceDir?: string): GrillFact[] {
    const facts: GrillFact[] = [];
    const docs = this.db.listDocuments(spaceId).filter((d) => d.status !== 'deleted');
    if (docs.length > 0) {
      facts.push({
        id: 'fact_docs',
        source: 'document',
        summary: `${docs.length} authorized document(s) already indexed in space: ${docs
          .slice(0, 5)
          .map((d) => d.display_name)
          .join(', ')}`,
        ref: docs[0].document_id,
      });
    } else {
      facts.push({
        id: 'fact_no_docs',
        source: 'document',
        summary: 'No uploaded documents in this space yet.',
      });
    }

    if (workspaceDir && fs.existsSync(workspaceDir)) {
      try {
        const names = fs
          .readdirSync(workspaceDir)
          .filter((n) => !n.startsWith('.') && n !== 'node_modules')
          .slice(0, 12);
        if (names.length > 0) {
          facts.push({
            id: 'fact_workspace',
            source: 'workspace',
            summary: `Workspace entries inspected (${names.length} shown): ${names.join(', ')}`,
            ref: path.basename(workspaceDir),
          });
        }
      } catch {
        // ignore unreadable workspace
      }
    }

    const searchCfg = this.db.getSetting<{ mode?: string; defaultAllowedDomains?: string[] }>(
      'research:search_config',
      { mode: 'none', defaultAllowedDomains: [] },
    );
    facts.push({
      id: 'fact_search',
      source: 'config',
      summary:
        searchCfg.mode && searchCfg.mode !== 'none'
          ? `Configured web search mode: ${searchCfg.mode}`
          : 'Web search provider is not configured (local-only research mode by default).',
    });

    return facts;
  }

  private buildDefaultQuestions(topic: string, facts: GrillFact[]): GrillQuestion[] {
    const hasDocs = facts.some((f) => f.id === 'fact_docs');
    return [
      {
        id: 'q_scope',
        round: 1,
        dependsOn: [],
        prompt: `What is the exact goal boundary for "${topic}"?`,
        recommendation: 'focused_evidence',
        tradeoff:
          'Narrow scope yields higher verification accuracy and lower token/page cost, while broad sweeps risk shallow coverage.',
        options: [
          {
            id: 'focused_evidence',
            label: 'Focused evidence audit & comparison',
            tradeoff: 'Best precision within <= 12 pages and 3 rounds',
          },
          {
            id: 'architecture_tradeoff',
            label: 'Architecture & risk tradeoff decision',
            tradeoff: 'Highlights constraints, conflicts, and non-goals',
          },
          {
            id: 'implementation_spec',
            label: 'Actionable engineering checklist',
            tradeoff: 'Requires clear acceptance criteria before execution',
          },
        ],
        allowFreeText: true,
        status: 'pending',
      },
      {
        id: 'q_sources',
        round: 1,
        dependsOn: [],
        prompt: 'Which source boundaries should be allowed?',
        recommendation: hasDocs ? 'mixed_allowlist' : 'allowlist_only',
        tradeoff:
          'Restricting to allowlisted domains or local space files prevents low-quality reposts and prompt-injection noise.',
        options: [
          {
            id: 'allowlist_only',
            label: 'Allowlisted primary domains only',
            tradeoff: 'Strictest source hygiene; may miss unlisted blogs',
          },
          {
            id: 'local_only',
            label: 'Authorized local space documents only',
            tradeoff: 'Zero outbound web requests; limited to uploaded files',
          },
          {
            id: 'mixed_allowlist',
            label: 'Local space documents + allowlisted domains',
            tradeoff: 'Combines internal files with controlled external verification',
          },
        ],
        allowFreeText: true,
        status: 'pending',
      },
      {
        id: 'q_freshness',
        round: 1,
        dependsOn: [],
        prompt: 'How should conflicting dates or unverified links be handled?',
        recommendation: 'flag_conflicts',
        tradeoff:
          'Strict flagging exposes contradictions and gaps transparently instead of silently picking one side.',
        options: [
          {
            id: 'flag_conflicts',
            label: 'Flag all conflicts with publication dates & list gaps',
            tradeoff: 'Highest auditability; requires human review of conflicts',
          },
          {
            id: 'prefer_newest',
            label: 'Prefer latest verified publication date and note older claims',
            tradeoff: 'Faster reading; still keeps older evidence visible',
          },
        ],
        allowFreeText: true,
        status: 'pending',
      },
      {
        id: 'q_depth',
        round: 2,
        dependsOn: ['q_scope', 'q_sources'],
        prompt: 'Given your scope and source boundary, what verification bar defines acceptance?',
        recommendation: 'strict_fulltext',
        tradeoff:
          'Full-text verified citations prevent hallucinated references, at the cost of marking unreachable links as gaps.',
        options: [
          {
            id: 'strict_fulltext',
            label: 'Every direct claim must map to verified full-text excerpt',
            tradeoff: 'Zero fabricated citations; unreachable pages listed in Gaps',
          },
          {
            id: 'key_claims',
            label: 'Verify core quantitative claims and dates; mark rest as inference',
            tradeoff: 'Faster synthesis while preserving explicit inference labels',
          },
        ],
        allowFreeText: true,
        status: 'pending',
      },
      {
        id: 'q_non_goals',
        round: 2,
        dependsOn: ['q_scope', 'q_freshness'],
        prompt: 'What should explicitly remain out of scope (non-goals) for this task?',
        recommendation: 'no_auto_exec',
        tradeoff:
          'Explicit non-goals prevent scope creep and keep file mutations behind explicit approval.',
        options: [
          {
            id: 'no_auto_exec',
            label: 'Do not auto-modify workspace files or auto-save memories',
            tradeoff: 'Keeps research read-only until explicit export/confirm',
          },
          {
            id: 'no_external_crawl',
            label: 'Exclude third-party reposts and unverified social commentary',
            tradeoff: 'Reduces noise and duplicate sources',
          },
        ],
        allowFreeText: true,
        status: 'pending',
      },
    ];
  }

  private assertNoSensitiveFields(questions: GrillQuestion[]): void {
    for (const q of questions) {
      if (SENSITIVE_FIELD_RE.test(q.prompt)) {
        throw new Error(
          `Grill interview form cannot collect sensitive credentials/secrets: "${q.prompt}"`,
        );
      }
      for (const opt of q.options) {
        if (SENSITIVE_FIELD_RE.test(opt.label)) {
          throw new Error(
            `Grill interview option cannot request sensitive credentials/secrets: "${opt.label}"`,
          );
        }
      }
    }
  }

  private computeActiveQuestions(questions: GrillQuestion[]): {
    activeIds: string[];
    currentRound: number;
  } {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const isResolved = (id: string): boolean => {
      const q = byId.get(id);
      return Boolean(q && (q.status === 'answered' || q.status === 'skipped'));
    };

    const ready = questions.filter(
      (q) =>
        (q.status === 'pending' || q.status === 'needs_reconfirm') &&
        q.dependsOn.every((depId) => isResolved(depId)),
    );

    if (ready.length === 0) {
      const maxRound = questions.reduce((m, q) => Math.max(m, q.round), 1);
      return { activeIds: [], currentRound: maxRound };
    }

    // Prioritize needs_reconfirm or earliest round, keeping active questions mutually independent (<= 3)
    ready.sort((a, b) => {
      const prioA = a.status === 'needs_reconfirm' ? 0 : 1;
      const prioB = b.status === 'needs_reconfirm' ? 0 : 1;
      if (prioA !== prioB) return prioA - prioB;
      return a.round - b.round;
    });

    const selected: GrillQuestion[] = [];
    const selectedIds = new Set<string>();
    for (const cand of ready) {
      if (selected.length >= MAX_QUESTIONS_PER_ROUND) break;
      const dependsOnSelected = cand.dependsOn.some((d) => selectedIds.has(d));
      const dependedBySelected = selected.some((s) => s.dependsOn.includes(cand.id));
      if (!dependsOnSelected && !dependedBySelected) {
        selected.push(cand);
        selectedIds.add(cand.id);
      }
    }

    const currentRound = selected[0]?.round ?? 1;
    return { activeIds: selected.map((q) => q.id), currentRound };
  }

  private synthesizeBrief(topic: string, questions: GrillQuestion[]): GrillBrief {
    const getAnswerText = (id: string): string => {
      const q = questions.find((item) => item.id === id);
      if (!q) return '';
      if (q.status === 'skipped') return '(skipped)';
      if (q.answer) return q.answer;
      const opt = q.options.find((o) => o.id === q.selectedOptionId);
      return opt?.label ?? '';
    };

    const scopeAns = getAnswerText('q_scope') || `Clarify and verify "${topic}"`;
    const sourceAns = getAnswerText('q_sources') || 'Authorized local and allowlisted sources';
    const freshnessAns = getAnswerText('q_freshness') || 'Flag conflicting dates and gaps explicitly';
    const depthAns = getAnswerText('q_depth') || 'Verify all direct claims against full-text excerpts';
    const nonGoalAns =
      getAnswerText('q_non_goals') || 'No automatic workspace file edits or unconfirmed memory writes';

    const openQuestions = questions
      .filter((q) => q.status === 'skipped' || q.status === 'needs_reconfirm' || q.status === 'pending')
      .map((q) => `${q.prompt} (${q.status})`);

    // Extract any domain hints typed by user in answers (e.g. docs.example.com)
    const domainMatches = new Set<string>();
    for (const q of questions) {
      const raw = `${q.answer ?? ''}`;
      const re = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?)\b/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        if (m[1]) domainMatches.add(m[1].toLowerCase());
      }
    }

    return {
      goals: [`Topic: ${topic}`, `Scope: ${scopeAns}`],
      nonGoals: [
        nonGoalAns,
        'No automatic execution authorization from interview completion',
      ],
      constraints: [
        `Source boundary: ${sourceAns}`,
        `Conflict & freshness handling: ${freshnessAns}`,
        'Max 3 rounds / 12 pages / 2 concurrent fetches under budget cap',
      ],
      acceptanceCriteria: [
        depthAns,
        'Every direct citation matches persisted versioned excerpt hash',
        'Unreachable or blocked links listed strictly in Gaps',
      ],
      openQuestions,
      recommendedDomains: [...domainMatches],
      recommendedQueries: [topic, `${topic} official documentation`],
    };
  }

  private syncPlanProposal(state: GrillSessionState): PlanProposal {
    const planId = state.planId || `plan_grill_${state.grillId}`;
    const steps: PlanStep[] = state.questions.map((q, idx) => {
      const optLabel = q.options.find((o) => o.id === q.selectedOptionId)?.label;
      const descParts = [
        `Recommendation: ${q.options.find((o) => o.id === q.recommendation)?.label ?? q.recommendation}`,
        `Tradeoff: ${q.tradeoff}`,
      ];
      if (q.status === 'answered') {
        descParts.push(`Decision: ${q.answer || optLabel || q.selectedOptionId}`);
      } else if (q.status === 'skipped') {
        descParts.push('Decision: Skipped by user');
      } else if (q.status === 'needs_reconfirm') {
        descParts.push(`Needs reconfirmation (upstream '${q.invalidatedBy}' changed)`);
      }

      const stepStatus: PlanStep['status'] =
        q.status === 'answered'
          ? 'completed'
          : q.status === 'skipped'
            ? 'skipped'
            : q.status === 'needs_reconfirm'
              ? 'revised'
              : 'pending';

      return {
        id: q.id,
        index: idx + 1,
        title: `[R${q.round}] ${q.prompt}`,
        description: descParts.join(' · '),
        status: stepStatus,
        ...(q.status === 'needs_reconfirm'
          ? { annotation: `Reconfirm required after changing ${q.invalidatedBy}` }
          : {}),
      };
    });

    const summary = state.brief
      ? [
          `Goals: ${state.brief.goals.join('; ')}`,
          `Non-Goals: ${state.brief.nonGoals.join('; ')}`,
          `Constraints: ${state.brief.constraints.join('; ')}`,
          `Acceptance: ${state.brief.acceptanceCriteria.join('; ')}`,
          ...(state.brief.openQuestions.length > 0
            ? [`Open: ${state.brief.openQuestions.join('; ')}`]
            : []),
        ].join('\n')
      : `Decision interview (${state.formTransport}) — Round ${state.currentRound}. Complete decisions to synthesize brief; execution is never auto-authorized.`;

    // IMPORTANT: Never set status='approved' automatically! Completed interview stays 'awaiting_approval' until explicit user approval.
    const planStatus: PlanProposal['status'] =
      state.status === 'rejected' || state.status === 'cancelled'
        ? 'rejected'
        : state.status === 'completed'
          ? 'awaiting_approval'
          : 'draft';

    const plan: PlanProposal = {
      id: planId,
      sessionId: state.sessionId,
      title: `Decision Interview: ${state.topic}`,
      summary,
      steps,
      status: planStatus,
      plannerModelId: 'builtin:grill-me',
      createdAt: state.createdAt,
      updatedAt: Date.now(),
    };

    const kvKey = `plans:${state.sessionId}`;
    const existing = this.db.getSetting<PlanProposal[]>(kvKey, []);
    const idx = existing.findIndex((p) => p.id === plan.id);
    if (idx >= 0) {
      existing[idx] = plan;
    } else {
      existing.push(plan);
    }
    this.db.setSetting(kvKey, existing);
    this.emitEvent?.(state.sessionId, 'plan.proposed', { plan });
    return plan;
  }

  private parseState(rec: { state_json: string }): GrillSessionState {
    return JSON.parse(rec.state_json) as GrillSessionState;
  }

  startInterview(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    topic: string;
    workspaceDir?: string;
    customQuestions?: GrillQuestion[];
  }): GrillSessionState {
    const topic = input.topic.trim();
    if (!topic) {
      throw new Error('Interview topic is required');
    }

    const facts = this.gatherAuthorizedFacts(input.spaceId, input.workspaceDir);
    const questions =
      input.customQuestions && input.customQuestions.length > 0
        ? input.customQuestions.map((q) => ({ ...q, allowFreeText: true as const }))
        : this.buildDefaultQuestions(topic, facts);
    this.assertNoSensitiveFields(questions);

    const grillId = `grill_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const runId = `run_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const now = Date.now();
    const mcpElicitationSupported = this.mcpClient?.hasConnectedElicitationSupport() ?? false;
    const { activeIds, currentRound } = this.computeActiveQuestions(questions);

    // Create durable waiting run in W1 `runs` + `run_steps` tables so restart preserves waiting_input state
    this.db.createDurableRun({
      runId,
      kind: 'grill',
      recipeId: 'builtin:grill-me',
      recipeVersion: '1',
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      role: 'planner',
      permissionSummary: 'readonly:grill_interview',
      status: 'waiting_input',
      paramsJson: JSON.stringify({ grillId, topic }),
    });
    this.db.upsertRunStepWithEvent(
      {
        runId,
        stepId: `grill_round_${currentRound}`,
        attempt: 1,
        title: `Decision Interview Round ${currentRound}`,
        kind: 'wait',
        sideEffectClass: 'read_only',
        status: 'waiting_input',
        inputSummaryJson: JSON.stringify({ activeQuestionIds: activeIds }),
        startedAt: now,
      },
      {
        type: 'grill.waiting_input',
        payload: { grillId, round: currentRound, activeQuestionIds: activeIds },
      },
    );

    const state: GrillSessionState = {
      grillId,
      runId,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      planId: `plan_grill_${grillId}`,
      topic,
      status: 'waiting_input',
      currentRound,
      formTransport: mcpElicitationSupported ? 'mcp_elicitation' : 'local_form',
      mcpElicitationSupported,
      autoExecutionAuthorized: false,
      facts,
      questions,
      activeQuestionIds: activeIds,
      brief: null,
      createdAt: now,
      updatedAt: now,
    };

    this.db.createGrillSession({
      grillId,
      runId,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      topic,
      status: state.status,
      currentRound: state.currentRound,
      planId: state.planId,
      factsJson: JSON.stringify(facts),
      stateJson: JSON.stringify(state),
    });

    this.syncPlanProposal(state);
    this.emitEvent?.(input.sessionId, 'grill.updated', { grill: state });
    return state;
  }

  getInterview(grillId: string): GrillSessionState | undefined {
    const rec = this.db.getGrillSession(grillId);
    if (!rec) return undefined;
    return this.parseState(rec);
  }

  listInterviews(sessionId?: string, spaceId?: string): GrillSessionState[] {
    return this.db.listGrillSessions(sessionId, spaceId).map((r) => this.parseState(r));
  }

  submitAnswers(
    grillId: string,
    input: { answers: GrillAnswerInput[]; actorId?: string },
  ): GrillSessionState {
    const rec = this.db.getGrillSession(grillId);
    if (!rec) {
      throw new Error(`Grill interview not found: ${grillId}`);
    }
    const state = this.parseState(rec);
    if (state.status === 'cancelled' || state.status === 'rejected') {
      throw new Error(`Grill interview '${grillId}' is ${state.status} and cannot accept answers`);
    }

    const now = Date.now();
    const byId = new Map(state.questions.map((q) => [q.id, q]));

    for (const ans of input.answers) {
      const q = byId.get(ans.questionId);
      if (!q) {
        throw new Error(`Unknown grill question ID: ${ans.questionId}`);
      }
      if (ans.answer && SENSITIVE_FIELD_RE.test(ans.answer) && /(?:sk-|ghp_|Bearer\s+[A-Za-z0-9]+)/.test(ans.answer)) {
        throw new Error('Refusing to store sensitive secret/token inside decision interview answer');
      }

      const prevAnswer = q.answer;
      const prevSelected = q.selectedOptionId;
      const prevStatus = q.status;

      if (ans.skip) {
        q.status = 'skipped';
        q.answer = undefined;
        q.selectedOptionId = undefined;
        q.answeredAt = now;
        q.invalidatedBy = undefined;
      } else {
        const chosenOpt = ans.selectedOptionId
          ? q.options.find((o) => o.id === ans.selectedOptionId)
          : undefined;
        const resolvedText =
          typeof ans.answer === 'string' && ans.answer.trim()
            ? ans.answer.trim()
            : chosenOpt?.label || ans.selectedOptionId || '';
        if (!resolvedText) {
          throw new Error(`Answer or selectedOptionId is required for question '${q.id}'`);
        }
        q.selectedOptionId = chosenOpt?.id ?? ans.selectedOptionId;
        q.answer = resolvedText;
        q.status = 'answered';
        q.answeredAt = now;
        q.invalidatedBy = undefined;
      }

      // If an already-answered upstream decision was changed, cascade needs_reconfirm to ALL transitive dependents!
      const wasChanged =
        (prevStatus === 'answered' || prevStatus === 'skipped') &&
        (prevAnswer !== q.answer || prevSelected !== q.selectedOptionId || prevStatus !== q.status);
      if (wasChanged) {
        const queue = [q.id];
        const visited = new Set<string>();
        while (queue.length > 0) {
          const parentId = queue.shift()!;
          for (const candidate of state.questions) {
            if (candidate.dependsOn.includes(parentId) && !visited.has(candidate.id)) {
              visited.add(candidate.id);
              if (candidate.status === 'answered' || candidate.status === 'skipped') {
                candidate.status = 'needs_reconfirm';
                candidate.invalidatedBy = q.id;
              }
              queue.push(candidate.id);
            }
          }
        }
      }
    }

    const { activeIds, currentRound } = this.computeActiveQuestions(state.questions);
    state.activeQuestionIds = activeIds;
    state.currentRound = currentRound;
    state.updatedAt = now;

    const unresolved = state.questions.filter(
      (q) => q.status === 'pending' || q.status === 'needs_reconfirm',
    );

    if (unresolved.length === 0) {
      state.status = 'completed';
      state.brief = this.synthesizeBrief(state.topic, state.questions);
      this.db.upsertRunStepWithEvent({
        runId: state.runId,
        stepId: `grill_round_${currentRound}`,
        attempt: 1,
        title: `Decision Interview Round ${currentRound}`,
        kind: 'wait',
        sideEffectClass: 'read_only',
        status: 'succeeded',
        outputDataJson: JSON.stringify(state.brief),
        finishedAt: now,
      });
      this.db.updateDurableRunWithEvent(
        state.runId,
        {
          status: 'succeeded',
          resultJson: JSON.stringify(state.brief),
          finishedAt: now,
        },
        {
          type: 'grill.completed',
          payload: { grillId, brief: state.brief },
        },
      );
    } else {
      state.status = 'waiting_input';
      state.brief = null;
      this.db.upsertRunStepWithEvent({
        runId: state.runId,
        stepId: `grill_round_${currentRound}`,
        attempt: 1,
        title: `Decision Interview Round ${currentRound}`,
        kind: 'wait',
        sideEffectClass: 'read_only',
        status: 'waiting_input',
        inputSummaryJson: JSON.stringify({ activeQuestionIds: activeIds }),
        startedAt: now,
      });
      this.db.updateDurableRunWithEvent(
        state.runId,
        { status: 'waiting_input' },
        {
          type: 'grill.waiting_input',
          payload: { grillId, round: currentRound, activeQuestionIds: activeIds },
        },
      );
    }

    this.db.updateGrillSession(grillId, {
      status: state.status,
      currentRound: state.currentRound,
      stateJson: JSON.stringify(state),
    });

    this.syncPlanProposal(state);
    this.emitEvent?.(state.sessionId, 'grill.updated', { grill: state });
    return state;
  }

  rejectInterview(grillId: string, reason = 'Rejected by user'): GrillSessionState {
    const rec = this.db.getGrillSession(grillId);
    if (!rec) {
      throw new Error(`Grill interview not found: ${grillId}`);
    }
    const state = this.parseState(rec);
    const now = Date.now();
    state.status = 'rejected';
    state.rejectionReason = reason;
    state.activeQuestionIds = [];
    state.updatedAt = now;

    this.db.updateDurableRunWithEvent(
      state.runId,
      {
        status: 'cancelled',
        errorMessage: reason,
        finishedAt: now,
      },
      {
        type: 'grill.rejected',
        payload: { grillId, reason },
      },
    );
    this.db.updateGrillSession(grillId, {
      status: 'rejected',
      stateJson: JSON.stringify(state),
    });

    this.syncPlanProposal(state);
    this.emitEvent?.(state.sessionId, 'grill.updated', { grill: state });
    return state;
  }

  cancelInterview(grillId: string): GrillSessionState {
    const rec = this.db.getGrillSession(grillId);
    if (!rec) {
      throw new Error(`Grill interview not found: ${grillId}`);
    }
    const state = this.parseState(rec);
    const now = Date.now();
    state.status = 'cancelled';
    state.activeQuestionIds = [];
    state.updatedAt = now;

    this.db.updateDurableRunWithEvent(
      state.runId,
      {
        status: 'cancelled',
        cancelRequested: true,
        finishedAt: now,
      },
      {
        type: 'grill.cancelled',
        payload: { grillId },
      },
    );
    this.db.updateGrillSession(grillId, {
      status: 'cancelled',
      stateJson: JSON.stringify(state),
    });

    this.syncPlanProposal(state);
    this.emitEvent?.(state.sessionId, 'grill.updated', { grill: state });
    return state;
  }
}
