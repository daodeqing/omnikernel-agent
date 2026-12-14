import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AppConfig } from '../config.js';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { Orchestrator } from '../genes/orchestrator.js';
import {
  type ChatContentPart,
  type ChatMessagePayload,
  estimateUsageUsd,
  type GatewayPool,
} from '../providers/gateway-pool.js';
import type { PiiRedactor } from '../runtime/pii-redactor.js';
import type { OmniDatabase } from '../storage/database.js';
import type { SessionTree } from '../storage/session-tree.js';
import type {
  AppLocale,
  AppSettings,
  AttachmentInput,
  BudgetStatus,
  CompactionMeta,
  HookContext,
  HookDecision,
  HookLayer,
  MessageRecord,
  ModelRole,
  QueuedMessage,
  SendMode,
  StreamEventType,
  ToolCall,
  ToolResult,
} from '../types.js';
import {
  buildCompactionSummaryPrompt,
  buildFallbackCompactionSummary,
  COMPACTION_SYSTEM_PROMPT,
  compactChatMessages,
  estimateMessagesTokens,
  normalizeRoleAlternation,
  planRecordCompactionCut,
} from './context-compactor.js';
import type { ToolRegistry } from './tool-registry.js';

export interface AgentHookManager {
  runHooks(layer: HookLayer, ctx: HookContext): Promise<HookDecision>;
}

export interface AgentExtensionRunner {
  runEvent(
    event: string,
    payload: Record<string, unknown>,
  ): Promise<{
    blocked?: boolean;
    reason?: string;
    modifiedArgs?: Record<string, unknown>;
    injectedNote?: string;
  } | void>;
}

interface ActiveRunState {
  runId: string;
  sessionId: string;
  abortController: AbortController;
  steeringBuffer: QueuedMessage[];
}

interface SendMessageInput {
  sessionId: string;
  content: string;
  mode?: SendMode;
  roleOverride?: ModelRole;
  modelOverride?: string;
  piiRedaction?: boolean;
  attachments?: AttachmentInput[];
  metaJson?: string | null;
}

interface SendMessageResponse {
  accepted: boolean;
  mode: SendMode;
  runId?: string;
  message?: MessageRecord;
  queued?: QueuedMessage;
  error?: string;
}

const MAX_AGENT_STEPS = 16;

export class AgentLoop {
  private readonly config: AppConfig;
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly toolRegistry: ToolRegistry;
  private readonly gatewayPool: GatewayPool;
  private readonly piiRedactor: PiiRedactor;
  private readonly orchestrator: Orchestrator;
  private readonly geneCatalog?: GeneCatalog;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  private hookManager?: AgentHookManager;
  private extensionRunner?: AgentExtensionRunner;

  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly queuedMessages = new Map<string, QueuedMessage[]>();
  private readonly idleSteering = new Map<string, QueuedMessage[]>();

  constructor(deps: {
    config: AppConfig;
    db: OmniDatabase;
    sessionTree: SessionTree;
    toolRegistry: ToolRegistry;
    gatewayPool: GatewayPool;
    piiRedactor: PiiRedactor;
    orchestrator: Orchestrator;
    geneCatalog?: GeneCatalog;
    emitEvent: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.config = deps.config;
    this.db = deps.db;
    this.sessionTree = deps.sessionTree;
    this.toolRegistry = deps.toolRegistry;
    this.gatewayPool = deps.gatewayPool;
    this.piiRedactor = deps.piiRedactor;
    this.orchestrator = deps.orchestrator;
    this.geneCatalog = deps.geneCatalog;
    this.emitEvent = deps.emitEvent;
  }

  setHookManager(hm: AgentHookManager): void {
    this.hookManager = hm;
  }

  setExtensionHooks(runner: AgentExtensionRunner): void {
    this.extensionRunner = runner;
  }

  getBudgetStatus(): BudgetStatus {
    const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
    const dailyBudgetUsd =
      typeof savedSettings.dailyBudgetUsd === 'number' &&
      Number.isFinite(savedSettings.dailyBudgetUsd)
        ? savedSettings.dailyBudgetUsd
        : this.config.dailyBudgetUsd;

    const stats = this.db.getTodayUsageStats();
    const remainingUsd = Math.max(0, Number((dailyBudgetUsd - stats.spendUsd).toFixed(6)));
    const exceeded = stats.spendUsd >= dailyBudgetUsd;
    const cacheHitRate =
      stats.promptTokens > 0
        ? Number((stats.cachedTokens / stats.promptTokens).toFixed(4))
        : 0;

    return {
      dailyBudgetUsd,
      todaySpendUsd: Number(stats.spendUsd.toFixed(6)),
      remainingUsd,
      exceeded,
      todayPromptTokens: stats.promptTokens,
      todayCompletionTokens: stats.completionTokens,
      todayCachedTokens: stats.cachedTokens,
      cacheHitRate,
    };
  }

  isRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId);
  }

  getQueueState(sessionId: string): { steeringCount: number; queued: QueuedMessage[] } {
    const active = this.activeRuns.get(sessionId);
    const steeringCount = active
      ? active.steeringBuffer.length
      : (this.idleSteering.get(sessionId)?.length ?? 0);
    const queued = [...(this.queuedMessages.get(sessionId) ?? [])];
    return { steeringCount, queued };
  }

  private emitQueueState(sessionId: string, extra?: Record<string, unknown>): void {
    const state = this.getQueueState(sessionId);
    this.emitEvent(sessionId, 'queue.updated', {
      sessionId,
      steeringCount: state.steeringCount,
      queued: state.queued,
      ...extra,
    });
  }

  injectMidTurn(sessionId: string, content: string): QueuedMessage {
    const item: QueuedMessage = {
      id: `steer_${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      content,
      mode: 'inject',
      createdAt: Date.now(),
      status: 'injected',
    };

    const active = this.activeRuns.get(sessionId);
    if (active) {
      active.steeringBuffer.push(item);
    } else {
      const list = this.idleSteering.get(sessionId) ?? [];
      list.push(item);
      this.idleSteering.set(sessionId, list);
    }

    this.emitQueueState(sessionId, { lastInjected: item });
    return item;
  }

  enqueueNextTurn(
    sessionId: string,
    content: string,
    modelOverride?: string,
    roleOverride?: ModelRole,
  ): QueuedMessage {
    const item: QueuedMessage = {
      id: `queue_${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      content,
      mode: 'queue',
      ...(modelOverride ? { modelOverride } : {}),
      ...(roleOverride ? { roleOverride } : {}),
      createdAt: Date.now(),
      status: 'queued',
    };

    const list = this.queuedMessages.get(sessionId) ?? [];
    list.push(item);
    this.queuedMessages.set(sessionId, list);

    this.emitQueueState(sessionId, { lastQueued: item });
    return item;
  }

  cancelQueued(sessionId: string, itemId: string): boolean {
    const list = this.queuedMessages.get(sessionId);
    if (!list || list.length === 0) {
      return false;
    }
    const idx = list.findIndex((q) => q.id === itemId);
    if (idx === -1) {
      return false;
    }
    list.splice(idx, 1);
    if (list.length === 0) {
      this.queuedMessages.delete(sessionId);
    }
    this.emitQueueState(sessionId, { cancelledId: itemId });
    return true;
  }

  abortRun(sessionId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) {
      return false;
    }
    active.abortController.abort();
    return true;
  }

  async sendMessage(input: SendMessageInput): Promise<SendMessageResponse> {
    const session = this.db.getSession(input.sessionId);
    if (!session) {
      return {
        accepted: false,
        mode: input.mode ?? 'normal',
        error: `Session not found: ${input.sessionId}`,
      };
    }

    const budget = this.getBudgetStatus();
    if (budget.exceeded) {
      const message = `Daily budget exceeded ($${budget.todaySpendUsd.toFixed(4)} >= $${budget.dailyBudgetUsd.toFixed(4)})`;
      this.emitEvent(input.sessionId, 'run.error', {
        code: 'DAILY_BUDGET_EXCEEDED',
        message,
        budget,
      });
      return {
        accepted: false,
        mode: input.mode ?? 'normal',
        error: 'DAILY_BUDGET_EXCEEDED',
      };
    }

    const requestedMode: SendMode = input.mode ?? 'normal';
    const running = this.isRunning(input.sessionId);
    const steeringEnabled = !this.geneCatalog || this.geneCatalog.isEnabled('codex_steering');

    if ((requestedMode === 'inject' || requestedMode === 'queue') && !steeringEnabled) {
      return {
        accepted: false,
        mode: requestedMode,
        error: 'Mid-turn steering and queuing are disabled in Capabilities (codex_steering).',
      };
    }

    if (requestedMode === 'inject' && running) {
      const queued = this.injectMidTurn(input.sessionId, input.content);
      return {
        accepted: true,
        mode: 'inject',
        queued,
      };
    }

    if (requestedMode === 'queue' && running) {
      const queued = this.enqueueNextTurn(
        input.sessionId,
        input.content,
        input.modelOverride,
        input.roleOverride,
      );
      return {
        accepted: true,
        mode: 'queue',
        queued,
      };
    }

    if (running) {
      if (!steeringEnabled) {
        return {
          accepted: false,
          mode: 'queue',
          error: 'Mid-turn queuing is disabled in Capabilities (codex_steering).',
        };
      }
      // Avoid concurrent runs on the same session leaf; safely queue follow-up
      const queued = this.enqueueNextTurn(
        input.sessionId,
        input.content,
        input.modelOverride,
        input.roleOverride,
      );
      return {
        accepted: true,
        mode: 'queue',
        queued,
      };
    }

    const attachments = Array.isArray(input.attachments) ? input.attachments : [];
    const attachmentLabels = attachments.map(
      (a) => `${a.name} (${Math.max(1, Math.round(a.size / 1024))} KB)`,
    );
    const storedContent =
      attachmentLabels.length > 0
        ? `${input.content}\n\n[附件: ${attachmentLabels.join(', ')}]`
        : input.content;

    const userMessage = this.sessionTree.appendMessage({
      sessionId: input.sessionId,
      role: 'user',
      content: storedContent,
      metaJson: input.metaJson ?? null,
    });

    const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
    const preSteering = this.idleSteering.get(input.sessionId) ?? [];
    if (preSteering.length > 0) {
      this.idleSteering.delete(input.sessionId);
    }

    const runState: ActiveRunState = {
      runId,
      sessionId: input.sessionId,
      abortController: new AbortController(),
      steeringBuffer: preSteering,
    };

    this.activeRuns.set(input.sessionId, runState);
    this.db.updateSession(input.sessionId, { status: 'running' });
    this.emitEvent(input.sessionId, 'run.started', {
      runId,
      sessionId: input.sessionId,
      messageId: userMessage.id,
      role: input.roleOverride ?? 'chat',
      modelOverride: input.modelOverride ?? null,
    });

    void this.executeTurn(input, runState);

    return {
      accepted: true,
      mode: 'normal',
      runId,
      message: userMessage,
    };
  }

  private resolvePiiRedaction(explicitFlag?: boolean): boolean {
    if (this.geneCatalog && !this.geneCatalog.isEnabled('pii_redactor')) {
      return false;
    }
    if (typeof explicitFlag === 'boolean') {
      return explicitFlag;
    }
    const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
    if (typeof savedSettings.piiRedaction === 'boolean') {
      return savedSettings.piiRedaction;
    }
    return this.config.piiRedaction;
  }

  private buildChatHistory(
    sessionId: string,
    systemPrompt: string,
    shouldRedact: boolean,
  ): ChatMessagePayload[] {
    const chain = this.sessionTree.getActiveContextChain(sessionId);
    const messages: ChatMessagePayload[] = [
      {
        role: 'system',
        content: shouldRedact ? this.piiRedactor.redact(systemPrompt).redacted : systemPrompt,
      },
    ];

    for (const msg of chain) {
      const safeText = shouldRedact ? this.piiRedactor.redact(msg.content).redacted : msg.content;

      if (msg.role === 'user') {
        messages.push({ role: 'user', content: safeText });
      } else if (msg.role === 'compaction') {
        messages.push({
          role: 'user',
          content: `<context_compaction_summary>\n${safeText}\n</context_compaction_summary>`,
        });
      } else if (msg.role === 'assistant') {
        let parsedCalls: Array<{
          id: string;
          type: 'function';
          function: { name: string; arguments: string };
        }> | undefined;

        if (msg.tool_calls_json) {
          try {
            const raw = JSON.parse(msg.tool_calls_json) as ToolCall[];
            if (Array.isArray(raw) && raw.length > 0) {
              parsedCalls = raw.map((tc) => {
                const argStr = tc.rawArguments ?? JSON.stringify(tc.arguments ?? {});
                return {
                  id: tc.id,
                  type: 'function',
                  function: {
                    name: tc.name,
                    arguments: shouldRedact ? this.piiRedactor.redact(argStr).redacted : argStr,
                  },
                };
              });
            }
          } catch {
            // ignore malformed tool_calls_json
          }
        }

        messages.push({
          role: 'assistant',
          content: safeText || null,
          ...(parsedCalls ? { tool_calls: parsedCalls } : {}),
        });
      } else if (msg.role === 'tool') {
        messages.push({
          role: 'tool',
          content: safeText,
          tool_call_id: msg.tool_call_id || 'tool_call',
        });
      } else if (msg.role === 'plan') {
        messages.push({
          role: 'user',
          content: `[Plan]\n${safeText}`,
        });
      } else if (
        msg.role === 'system_note' &&
        msg.branch_label !== 'help' &&
        msg.branch_label !== 'compact' &&
        !msg.content.startsWith('Branched:')
      ) {
        messages.push({
          role: 'user',
          content: `[Context Note]\n${safeText}`,
        });
      }
    }

    return normalizeRoleAlternation(messages);
  }

  private restoreArgsValue(val: unknown): unknown {
    if (typeof val === 'string') {
      return this.piiRedactor.restore(val);
    }
    if (Array.isArray(val)) {
      return val.map((item) => this.restoreArgsValue(item));
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = this.restoreArgsValue(v);
      }
      return out;
    }
    return val;
  }

  private async executeTurn(input: SendMessageInput, runState: ActiveRunState): Promise<void> {
    const { sessionId, runId, abortController } = runState;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCachedTokens = 0;
    let finishedWithError = false;
    let wasAborted = false;

    try {
      const shouldRedact = this.resolvePiiRedaction(input.piiRedaction);
      const routing = this.orchestrator.getModelRouting();
      const attachments = Array.isArray(input.attachments) ? input.attachments : [];
      const imageParts: ChatContentPart[] = attachments
        .filter((a) => Boolean(a.dataUrl && a.mimeType.startsWith('image/')))
        .map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl! } }));
      const hasImages = imageParts.length > 0;

      // Optional multimodal/reasoning helper pre-route on initial prompt when explicitly configured
      let helperContextNote = '';
      if (
        input.roleOverride === 'visionHelper' ||
        input.roleOverride === 'reasoningHelper' ||
        (hasImages && Boolean(routing.visionHelper?.modelId))
      ) {
        const pre = await this.orchestrator.runPreRoute(sessionId, input.content, {
          hasImages: input.roleOverride === 'visionHelper' || hasImages,
          useReasoningHelper: input.roleOverride === 'reasoningHelper',
          imageParts,
        });
        if (pre.helperNotes) {
          helperContextNote = `[Helper (${pre.roleUsed}: ${pre.modelUsed})]\n${pre.helperNotes}`;
        }
      }

      for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
        if (abortController.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const budget = this.getBudgetStatus();
        if (budget.exceeded) {
          finishedWithError = true;
          this.db.updateSession(sessionId, { status: 'error' });
          this.emitEvent(sessionId, 'run.error', {
            runId,
            sessionId,
            code: 'DAILY_BUDGET_EXCEEDED',
            message: 'Daily budget exceeded mid-turn',
            budget,
          });
          break;
        }

        // Drain any Enter mid-turn steering messages before the model step
        if (runState.steeringBuffer.length > 0) {
          const drained = runState.steeringBuffer.splice(0, runState.steeringBuffer.length);
          for (const steer of drained) {
            steer.status = 'dispatched';
            this.sessionTree.appendMessage({
              sessionId,
              role: 'user',
              branchLabel: 'steering',
              content: steer.content,
            });
          }
          this.emitQueueState(sessionId);
        }

        const session = this.db.getSession(sessionId);
        if (!session) {
          throw new Error(`Session disappeared: ${sessionId}`);
        }
        const space = this.db.getSpace(session.space_id);
        const boundWorktreeDir =
          session.worktree_path && fs.existsSync(session.worktree_path)
            ? session.worktree_path
            : null;
        const workspaceDir = boundWorktreeDir || space?.workspace_path || this.config.workspaceDir;

        const baseSystemPrompt = this.toolRegistry.buildSystemPrompt(
          sessionId,
          space?.memory_bank_md,
        );
        const systemPrompt =
          session.ui_mode === 'visual'
            ? `${baseSystemPrompt}\nCurrent UI Mode: Creator Visual Canvas (focus on live visual previews/artifacts; do not reference the Code Diff inspector tab).`
            : baseSystemPrompt;
        const messages = this.buildChatHistory(sessionId, systemPrompt, shouldRedact);
        if (step === 0 && attachments.length > 0) {
          const textAttachBlocks = attachments
            .filter((a) => typeof a.textContent === 'string' && a.textContent.length > 0)
            .map((a) => {
              const body = shouldRedact
                ? this.piiRedactor.redact(a.textContent!).redacted
                : a.textContent!;
              return `\n\n--- Attached File: ${a.name} ---\n${body.slice(0, 12000)}`;
            })
            .join('');
          const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
          if (lastUserIdx !== -1) {
            const targetIdx = messages.length - 1 - lastUserIdx;
            const prevText =
              typeof messages[targetIdx].content === 'string' ? messages[targetIdx].content : '';
            const combinedText = `${prevText}${textAttachBlocks}`;
            if (imageParts.length > 0) {
              messages[targetIdx] = {
                role: 'user',
                content: [{ type: 'text', text: combinedText }, ...imageParts],
              };
            } else if (textAttachBlocks) {
              messages[targetIdx] = { role: 'user', content: combinedText };
            }
          }
        }
        if (step === 0 && helperContextNote) {
          messages.push({
            role: 'user',
            content: shouldRedact
              ? this.piiRedactor.redact(helperContextNote).redacted
              : helperContextNote,
          });
        }

        const activeTools = this.toolRegistry.getActiveToolSchemas(sessionId);

        // Stay on the active turn's chosen model across tool steps instead of jumping mid-turn
        const role: ModelRole = input.roleOverride ?? 'chat';
        const routeTarget = routing[role] ?? routing.chat;
        const explicitModel =
          input.modelOverride?.trim() ||
          (input.roleOverride ? routeTarget.modelId?.trim() : '') ||
          session.model_id?.trim() ||
          routeTarget.modelId?.trim() ||
          routing.chat.modelId?.trim() ||
          undefined;

        const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
        const activeLocale: AppLocale = savedSettings.locale === 'en' ? 'en' : 'zh-CN';
        const compacted = compactChatMessages(messages);

        const textRestorer = shouldRedact ? this.piiRedactor.createStreamRestorer() : null;
        const reasoningRestorer = shouldRedact ? this.piiRedactor.createStreamRestorer() : null;

        const resp = await this.gatewayPool.completeChat({
          gatewayId: routeTarget.gatewayId,
          model: explicitModel,
          messages: compacted.messages,
          tools: activeTools,
          stream: true,
          locale: activeLocale,
          signal: abortController.signal,
          onDelta: (d) => {
            if (d.text) {
              const restored = textRestorer ? textRestorer.push(d.text) : d.text;
              if (restored) {
                this.emitEvent(sessionId, 'text.delta', { runId, delta: restored });
              }
            }
            if (d.reasoning) {
              const restored = reasoningRestorer
                ? reasoningRestorer.push(d.reasoning)
                : d.reasoning;
              if (restored) {
                this.emitEvent(sessionId, 'thinking.delta', { runId, delta: restored });
              }
            }
          },
        });

        if (textRestorer) {
          const tail = textRestorer.flush();
          if (tail) {
            this.emitEvent(sessionId, 'text.delta', { runId, delta: tail });
          }
        }
        if (reasoningRestorer) {
          const tail = reasoningRestorer.flush();
          if (tail) {
            this.emitEvent(sessionId, 'thinking.delta', { runId, delta: tail });
          }
        }

        const finalContent = shouldRedact
          ? this.piiRedactor.restore(resp.content)
          : resp.content;

        totalPromptTokens += resp.promptTokens;
        totalCompletionTokens += resp.completionTokens;
        totalCachedTokens += resp.cachedTokens;

        const stepUsd = estimateUsageUsd(
          resp.modelUsed,
          resp.promptTokens,
          resp.completionTokens,
          resp.cachedTokens,
        );

        this.db.recordUsage({
          sessionId,
          providerId: resp.gatewayId,
          modelId: resp.modelUsed,
          roleTag: role,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens,
          estimatedUsd: stepUsd,
        });

        this.emitEvent(sessionId, 'metrics.tokens', {
          runId,
          sessionId,
          modelUsed: resp.modelUsed,
          gatewayId: resp.gatewayId,
          roleTag: role,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens,
          estimatedUsd: stepUsd,
          budget: this.getBudgetStatus(),
        });

        if (resp.toolCalls.length > 0) {
          const restoredCalls: ToolCall[] = shouldRedact
            ? resp.toolCalls.map((tc) => ({
                ...tc,
                arguments: this.restoreArgsValue(tc.arguments) as Record<string, unknown>,
                ...(tc.rawArguments
                  ? { rawArguments: this.piiRedactor.restore(tc.rawArguments) }
                  : {}),
              }))
            : resp.toolCalls;

          const assistantMsg = this.sessionTree.appendMessage({
            sessionId,
            role: 'assistant',
            content: finalContent,
            toolCallsJson: JSON.stringify(restoredCalls),
            modelUsed: resp.modelUsed,
            promptTokens: resp.promptTokens,
            completionTokens: resp.completionTokens,
            cachedTokens: resp.cachedTokens,
          });

          for (const tc of restoredCalls) {
            if (abortController.signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }

            let effectiveCall = tc;
            let hookBlockedReason: string | undefined;
            let hookBlockedId: string | undefined;
            let hookBlockedLayer: 'PreToolUse' | 'PostToolUse' | 'TurnEnd' | undefined;

            const hooksEnabled =
              !this.geneCatalog || this.geneCatalog.isEnabled('deterministic_hooks');

            if (this.hookManager && hooksEnabled) {
              const decision = await this.hookManager.runHooks('PreToolUse', {
                layer: 'PreToolUse',
                sessionId,
                spaceId: space?.id,
                workspaceDir,
                toolName: effectiveCall.name,
                toolArgs: effectiveCall.arguments,
              });
              if (!decision.allow) {
                hookBlockedReason = decision.reason || 'Blocked by PreToolUse hook';
                hookBlockedId = decision.hookId;
                hookBlockedLayer = 'PreToolUse';
              } else if (decision.modifiedArgs) {
                effectiveCall = { ...effectiveCall, arguments: decision.modifiedArgs };
              }
            }

            if (!hookBlockedReason && this.extensionRunner) {
              const extDecision = await this.extensionRunner.runEvent('tool_call', {
                sessionId,
                workspaceDir,
                toolName: effectiveCall.name,
                toolArgs: effectiveCall.arguments,
              });
              if (extDecision?.blocked) {
                hookBlockedReason = extDecision.reason || 'Blocked by extension hook';
                hookBlockedLayer = 'PreToolUse';
              } else if (extDecision?.modifiedArgs) {
                effectiveCall = { ...effectiveCall, arguments: extDecision.modifiedArgs };
              }
            }

            let toolResult: ToolResult;
            if (hookBlockedReason) {
              this.emitEvent(sessionId, 'hook.blocked', {
                runId,
                layer: hookBlockedLayer ?? 'PreToolUse',
                ...(hookBlockedId ? { hookId: hookBlockedId } : {}),
                toolCallId: effectiveCall.id,
                toolName: effectiveCall.name,
                reason: hookBlockedReason,
              });
              toolResult = {
                toolCallId: effectiveCall.id,
                name: effectiveCall.name,
                ok: false,
                blocked: true,
                output: '',
                error: hookBlockedReason,
              };
            } else {
              this.emitEvent(sessionId, 'tool.started', {
                runId,
                toolCallId: effectiveCall.id,
                name: effectiveCall.name,
                arguments: effectiveCall.arguments,
              });

              toolResult = await this.toolRegistry.executeTool(sessionId, effectiveCall, {
                sessionId,
                workspaceDir,
                permissionMode: session.permission_mode,
                messageId: assistantMsg.id,
                emitOutput: (chunk: string) => {
                  this.emitEvent(sessionId, 'tool.output', {
                    runId,
                    toolCallId: effectiveCall.id,
                    name: effectiveCall.name,
                    chunk,
                  });
                },
              });

              if (this.hookManager && hooksEnabled) {
                const postDecision = await this.hookManager.runHooks('PostToolUse', {
                  layer: 'PostToolUse',
                  sessionId,
                  spaceId: space?.id,
                  workspaceDir,
                  toolName: effectiveCall.name,
                  toolArgs: effectiveCall.arguments,
                  toolResult,
                });
                if (!postDecision.allow) {
                  this.emitEvent(sessionId, 'hook.blocked', {
                    runId,
                    layer: 'PostToolUse',
                    ...(postDecision.hookId ? { hookId: postDecision.hookId } : {}),
                    toolCallId: effectiveCall.id,
                    toolName: effectiveCall.name,
                    reason: postDecision.reason || 'Blocked by PostToolUse hook',
                  });
                }
                if (postDecision.injectedNote) {
                  runState.steeringBuffer.push({
                    id: `hook_${crypto.randomUUID().slice(0, 8)}`,
                    sessionId,
                    content: postDecision.injectedNote,
                    mode: 'inject',
                    createdAt: Date.now(),
                    status: 'injected',
                  });
                }
              }

              if (this.extensionRunner) {
                const extPost = await this.extensionRunner.runEvent('tool_result', {
                  sessionId,
                  workspaceDir,
                  toolName: effectiveCall.name,
                  toolResult,
                });
                if (extPost?.injectedNote) {
                  runState.steeringBuffer.push({
                    id: `ext_${crypto.randomUUID().slice(0, 8)}`,
                    sessionId,
                    content: extPost.injectedNote,
                    mode: 'inject',
                    createdAt: Date.now(),
                    status: 'injected',
                  });
                }
              }

              this.emitEvent(sessionId, 'tool.finished', {
                runId,
                toolCallId: effectiveCall.id,
                name: effectiveCall.name,
                ok: toolResult.ok,
                output: toolResult.output,
                error: toolResult.error,
                exitCode: toolResult.exitCode,
                durationMs: toolResult.durationMs,
                checkpointId: toolResult.checkpointId,
                approvalId: toolResult.approvalId,
                blocked: toolResult.blocked,
                artifactId: toolResult.artifactId,
              });
            }

            this.sessionTree.appendMessage({
              sessionId,
              role: 'tool',
              toolCallId: effectiveCall.id,
              content: toolResult.ok
                ? toolResult.output
                : toolResult.error || toolResult.output || 'Tool execution failed',
            });
          }

          continue;
        }

        // Pure text response (no tool calls)
        this.sessionTree.appendMessage({
          sessionId,
          role: 'assistant',
          content: finalContent,
          modelUsed: resp.modelUsed,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens,
        });

        // If gentle Codex Enter steering arrived mid-stream, continue immediately without aborting!
        if (runState.steeringBuffer.length > 0) {
          continue;
        }

        if (this.hookManager && (!this.geneCatalog || this.geneCatalog.isEnabled('deterministic_hooks'))) {
          const turnDecision = await this.hookManager.runHooks('TurnEnd', {
            layer: 'TurnEnd',
            sessionId,
            spaceId: space?.id,
            workspaceDir,
            turnOutput: finalContent,
          });
          if (!turnDecision.allow) {
            this.emitEvent(sessionId, 'hook.blocked', {
              runId,
              layer: 'TurnEnd',
              ...(turnDecision.hookId ? { hookId: turnDecision.hookId } : {}),
              reason: turnDecision.reason || 'Blocked by TurnEnd hook',
            });
          }
          if (turnDecision.injectedNote) {
            runState.steeringBuffer.push({
              id: `hook_${crypto.randomUUID().slice(0, 8)}`,
              sessionId,
              content: turnDecision.injectedNote,
              mode: 'inject',
              createdAt: Date.now(),
              status: 'injected',
            });
            continue;
          }
        }
        if (this.extensionRunner) {
          const extTurn = await this.extensionRunner.runEvent('turn_end', {
            sessionId,
            workspaceDir,
            turnOutput: finalContent,
          });
          if (extTurn?.blocked) {
            this.emitEvent(sessionId, 'hook.blocked', {
              runId,
              layer: 'TurnEnd',
              reason: extTurn.reason || 'Blocked by extension TurnEnd hook',
            });
          }
          if (extTurn?.injectedNote) {
            runState.steeringBuffer.push({
              id: `ext_${crypto.randomUUID().slice(0, 8)}`,
              sessionId,
              content: extTurn.injectedNote,
              mode: 'inject',
              createdAt: Date.now(),
              status: 'injected',
            });
            continue;
          }
        }

        break;
      }
    } catch (error) {
      if (abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        wasAborted = true;
        this.db.updateSession(sessionId, { status: 'idle' });
        this.emitEvent(sessionId, 'run.finished', {
          runId,
          sessionId,
          status: 'idle',
          aborted: true,
        });
      } else {
        finishedWithError = true;
        const msg = error instanceof Error ? error.message : String(error);
        this.db.updateSession(sessionId, { status: 'error' });
        this.emitEvent(sessionId, 'run.error', {
          runId,
          sessionId,
          message: msg,
        });
      }
    } finally {
      this.activeRuns.delete(sessionId);

      if (!finishedWithError && !wasAborted) {
        this.db.updateSession(sessionId, { status: 'completed' });
        this.emitEvent(sessionId, 'run.finished', {
          runId,
          sessionId,
          status: 'completed',
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          cachedTokens: totalCachedTokens,
        });

        // Automatically dispatch next queued Codex Tab turn sequentially
        const queue = this.queuedMessages.get(sessionId);
        if (queue && queue.length > 0) {
          const nextItem = queue.shift()!;
          if (queue.length === 0) {
            this.queuedMessages.delete(sessionId);
          }
          nextItem.status = 'dispatched';
          this.emitQueueState(sessionId, { dispatchedId: nextItem.id });
          void this.sendMessage({
            sessionId,
            content: nextItem.content,
            mode: 'normal',
            modelOverride: nextItem.modelOverride,
            roleOverride: nextItem.roleOverride,
            piiRedaction: input.piiRedaction,
          });
        }
      }
    }
  }

  async compactSessionContext(
    sessionId: string,
    options?: { keepRecentTokens?: number; minKeepMessages?: number },
  ): Promise<{
    compacted: boolean;
    mode: 'llm' | 'fallback';
    beforeTokens: number;
    afterTokens: number;
    droppedCount: number;
    foldedToolCount: number;
    firstKeptMessageId: string | null;
    message?: MessageRecord;
  }> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const space = this.db.getSpace(session.space_id);
    const systemPrompt = this.toolRegistry.buildSystemPrompt(sessionId, space?.memory_bank_md);
    const shouldRedact = this.resolvePiiRedaction();
    const beforeHistory = this.buildChatHistory(sessionId, systemPrompt, shouldRedact);
    const beforeTokens = estimateMessagesTokens(beforeHistory);

    const activeChain = this.sessionTree.getActiveContextChain(sessionId);
    const cutPlan = planRecordCompactionCut(activeChain, {
      keepRecentTokens:
        options?.keepRecentTokens ?? Math.max(400, Math.floor(beforeTokens * 0.25)),
      minKeepMessages: options?.minKeepMessages ?? 2,
    });

    if (cutPlan.dropped.length === 0) {
      return {
        compacted: false,
        mode: 'fallback',
        beforeTokens,
        afterTokens: beforeTokens,
        droppedCount: 0,
        foldedToolCount: 0,
        firstKeptMessageId: cutPlan.firstKeptMessageId,
      };
    }

    const previousCompaction = activeChain.find((m) => m.role === 'compaction');
    const summaryPrompt = buildCompactionSummaryPrompt(
      cutPlan.dropped,
      cutPlan.fileOps,
      previousCompaction?.content,
    );

    const routing = this.orchestrator.getModelRouting();
    const routeTarget = routing.chat;
    const modelId = session.model_id?.trim() || routeTarget.modelId?.trim() || undefined;

    let summaryText = '';
    let mode: 'llm' | 'fallback' = 'fallback';
    let modelUsed: string | null = null;
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const resp = await this.gatewayPool.completeChat({
          gatewayId: routeTarget.gatewayId,
          model: modelId,
          stream: false,
          temperature: 0.2,
          messages: [
            { role: 'system', content: COMPACTION_SYSTEM_PROMPT },
            {
              role: 'user',
              content: shouldRedact
                ? this.piiRedactor.redact(summaryPrompt).redacted
                : summaryPrompt,
            },
          ],
          signal: controller.signal,
        });
        const rawText = (resp.content || '').trim();
        if (rawText.length >= 20) {
          summaryText = shouldRedact ? this.piiRedactor.restore(rawText) : rawText;
          mode = 'llm';
          modelUsed = resp.modelUsed;
          promptTokens = resp.promptTokens;
          completionTokens = resp.completionTokens;
          cachedTokens = resp.cachedTokens;
          const estimatedUsd = estimateUsageUsd(
            resp.modelUsed,
            promptTokens,
            completionTokens,
            cachedTokens,
          );
          this.db.recordUsage({
            sessionId,
            providerId: resp.gatewayId,
            modelId: resp.modelUsed,
            roleTag: 'chat',
            promptTokens,
            completionTokens,
            cachedTokens,
            estimatedUsd,
          });
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Deterministic fallback when no live model is configured or API call fails/times out
    }

    if (!summaryText) {
      summaryText = buildFallbackCompactionSummary(cutPlan.dropped, cutPlan.fileOps);
      mode = 'fallback';
    }

    const foldedToolCount = cutPlan.dropped.filter((m) => m.role === 'tool').length;

    const draftMeta: CompactionMeta = {
      firstKeptMessageId: cutPlan.firstKeptMessageId,
      tokensBefore: beforeTokens,
      tokensAfter: beforeTokens,
      droppedCount: cutPlan.dropped.length,
      foldedToolCount,
      readFiles: cutPlan.fileOps.readFiles,
      modifiedFiles: cutPlan.fileOps.modifiedFiles,
      mode,
    };

    const compactionMsg = this.sessionTree.appendMessage({
      sessionId,
      role: 'compaction',
      branchLabel: 'compact',
      content: summaryText,
      metaJson: JSON.stringify(draftMeta),
      modelUsed,
      promptTokens,
      completionTokens,
      cachedTokens,
      updateActiveLeaf: true,
    });

    const afterHistory = this.buildChatHistory(sessionId, systemPrompt, shouldRedact);
    const afterTokens = estimateMessagesTokens(afterHistory);

    const finalMeta: CompactionMeta = {
      ...draftMeta,
      tokensAfter: afterTokens,
    };
    this.db.db
      .prepare('UPDATE messages SET meta_json = ? WHERE id = ?')
      .run(JSON.stringify(finalMeta), compactionMsg.id);
    compactionMsg.meta_json = JSON.stringify(finalMeta);

    return {
      compacted: true,
      mode,
      beforeTokens,
      afterTokens,
      droppedCount: cutPlan.dropped.length,
      foldedToolCount,
      firstKeptMessageId: cutPlan.firstKeptMessageId,
      message: compactionMsg,
    };
  }
}
