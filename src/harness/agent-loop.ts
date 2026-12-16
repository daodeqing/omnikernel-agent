import { conversationGuidance, conversationPreferences } from '../conversation-preferences.js';
import { PersistentTurn } from '../providers/persistent-turn.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AppConfig } from '../config.js';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { Orchestrator } from '../genes/orchestrator.js';
import {
  type ChatContentPart,
  type ChatMessagePayload,
  type GatewayPool,
} from '../providers/gateway-pool.js';
import {
  RoleRequestError,
  reserveEstimate,
  type RoleRequestService,
} from '../providers/role-request-service.js';
import { computeArgsHash, type SafetyGuard } from '../runtime/safety-guard.js';
import type { PiiRedactor } from '../runtime/pii-redactor.js';
import type { OmniDatabase } from '../storage/database.js';
import type { ObjectStore } from '../storage/object-store.js';
import type { SessionTree } from '../storage/session-tree.js';
import type {
  AppLocale,
  AppSettings,
  AttachmentInput,
  BudgetStatus,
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
  compactChatMessages,
  estimateMessagesTokens,
  type CompactionResult,
} from './context-compactor.js';
import { CORE_TOOL_DEFINITIONS } from './core-tools.js';
import { auditTurnContextBreakdown } from './prompt-budget.js';
import { MEMORY_DISABLED_REASON, MEMORY_TOOL_NAMES, TOOL_SEARCH_DEFINITION, type ToolRegistry } from './tool-registry.js';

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
  strictHonesty?: boolean;
  memoryDisabled?: boolean;
  attachments?: AttachmentInput[];
  attachmentIds?: string[];
  actorId?: string;
  explicitSkill?: { key: string; hash: string; body: string };
}

interface SendMessageResponse {
  accepted: boolean;
  mode: SendMode;
  runId?: string;
  message?: MessageRecord;
  queued?: QueuedMessage;
  error?: string;
}

export const SESSION_HONEST_MODES_KV_KEY = 'session_honest_modes';

export function shouldTriggerStrictHonestySignal(
  toolResult: ToolResult,
  spilledOutputId?: string,
): { triggered: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!toolResult.ok) reasons.push('tool_error');
  if (toolResult.blocked) reasons.push('tool_blocked');
  const out = (toolResult.output || '').trim();
  if (
    toolResult.ok &&
    (out === '' ||
      out === '[]' ||
      out === '{}' ||
      /"(?:results|matches|chunks|symbols|items|files|hits|sources)"\s*:\s*\[\s*\]/i.test(out) ||
      /(?:no\s+(?:matches|results|hits|symbols|documents)|0\s+(?:matches|results|hits))/i.test(out))
  ) {
    reasons.push('empty_retrieval');
  }
  if (
    Boolean(spilledOutputId) ||
    /\[(?:truncated|output truncated)|omittedBytes=\d+|\.\.\.\s*truncated/i.test(out)
  ) {
    reasons.push('output_truncated');
  }
  return { triggered: reasons.length > 0, reasons };
}

const MAX_AGENT_STEPS = 16;
const LARGE_TOOL_OUTPUT_THRESHOLD_BYTES = 12 * 1024;
const COLD_TOOL_NAME_SET = new Set([
  ...CORE_TOOL_DEFINITIONS.map((t) => t.name),
  TOOL_SEARCH_DEFINITION.name,
]);

export class AgentLoop {
  private readonly config: AppConfig;
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly toolRegistry: ToolRegistry;
  private readonly gatewayPool: GatewayPool;
  private readonly roleRequestService: RoleRequestService;
  private readonly safetyGuard: SafetyGuard;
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
  private objectStore?: ObjectStore;

  setObjectStore(store: ObjectStore): void {
    this.objectStore = store;
  }

  private readonly activeRuns = new Map<string, ActiveRunState>();
  // Keep private turn data (attachments, identity, privacy flags) out of public queue snapshots.
  private readonly queuedInputs = new Map<string, SendMessageInput>();
  private readonly queuedMessages = new Map<string, QueuedMessage[]>();
  private readonly idleSteering = new Map<string, QueuedMessage[]>();

  constructor(deps: {
    config: AppConfig;
    db: OmniDatabase;
    sessionTree: SessionTree;
    toolRegistry: ToolRegistry;
    gatewayPool: GatewayPool;
    roleRequestService: RoleRequestService;
    safetyGuard: SafetyGuard;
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
    this.roleRequestService = deps.roleRequestService;
    this.safetyGuard = deps.safetyGuard;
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
    return this.roleRequestService.getBudgetStatus();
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
    input?: SendMessageInput,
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

    if (input) this.queuedInputs.set(item.id, input);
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
    this.queuedInputs.delete(itemId);
    this.emitQueueState(sessionId, { cancelledId: itemId });
    return true;
  }

  abortRun(sessionId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) {
      return false;
    }
    active.abortController.abort();
    this.safetyGuard.rejectPendingRun(sessionId, active.runId);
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

    // A file or a one-turn privacy constraint needs its own complete turn.
    const requiresNewTurn = input.memoryDisabled || input.attachments?.length || input.attachmentIds?.length;
    const requestedMode: SendMode = input.mode === 'inject' && requiresNewTurn ? 'queue' : input.mode ?? 'normal';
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
        input,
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
        input,
      );
      return {
        accepted: true,
        mode: 'queue',
        queued,
      };
    }

    const attachments = Array.isArray(input.attachments) ? input.attachments : [];
    const attachmentIds = Array.isArray(input.attachmentIds)
      ? Array.from(
          new Set(
            input.attachmentIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => id.trim()),
          ),
        )
      : [];

    // Validate space ownership of every persistent document attachmentId before storing message
    const resolvedDocAttachments = [];
    for (const docId of attachmentIds) {
      const doc = this.db.getDocument(docId);
      if (!doc || doc.status === 'deleted') {
        return {
          accepted: false,
          mode: requestedMode,
          error: `Attachment document not found: ${docId}`,
        };
      }
      if (doc.space_id !== session.space_id) {
        return {
          accepted: false,
          mode: requestedMode,
          error: `Forbidden: attachment document ${docId} belongs to another space`,
        };
      }
      resolvedDocAttachments.push(doc);
    }

    const attachmentLabels = [
      ...attachments.map((a) => `${a.name} (${Math.max(1, Math.round(a.size / 1024))} KB)`),
      ...resolvedDocAttachments.map(
        (d) => `${d.display_name} (${Math.max(1, Math.round(d.byte_size / 1024))} KB, id=${d.document_id})`,
      ),
    ];
    const storedContent =
      attachmentLabels.length > 0
        ? `${input.content}\n\n[附件: ${attachmentLabels.join(', ')}]`
        : input.content;

    const userMessage = this.sessionTree.appendMessage({
      sessionId: input.sessionId,
      role: 'user',
      content: storedContent,
      ...(input.explicitSkill ? { branchLabel: `skill:${input.explicitSkill.key} · ${input.explicitSkill.hash.slice(0, 12)}` } : {}),
    });

    if (!session.active_leaf_id) {
      // Titles appear in project pickers, exports and desktop history. Avoid surfacing
      // paths, codes, pasted credentials or text from privacy-sensitive turns.
      const first = input.content.trim().split(/\r?\n/, 1)[0].trim();
      const desktop = this.db.getSetting<Partial<AppSettings>>('settings', {}).desktop;
      const safe = !desktop?.broadcast && desktop?.showPreviews !== false &&
        !input.explicitSkill && !input.memoryDisabled && !input.piiRedaction && input.actorId === 'local-master' &&
        first.length > 1 && !/^[\/@#>$]|[\\/=@]|\d{5,}|[a-z0-9_-]{20,}|[\u0000-\u001f\u202a-\u202e\u2066-\u2069]|密钥|密码|令牌|验证码|passw|api.?key|token|secret|bearer/i.test(first);
      const title = safe ? Array.from(first).slice(0, 40).join('') : null;
      this.db.titleNewChat(session.id, title ? title + (first.length > title.length ? '…' : '') : null);
    }

    for (const doc of resolvedDocAttachments) {
      this.db.createMessageAttachment({
        messageId: userMessage.id,
        sessionId: input.sessionId,
        spaceId: session.space_id,
        documentId: doc.document_id,
        versionId: doc.active_version_id,
        displayName: doc.display_name,
        mimeType: doc.mime_type,
        byteSize: doc.byte_size,
      });
    }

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

    void this.executeTurn(input, runState, userMessage.id);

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
    skillContext?: { messageId: string; instructions: string },
    memoryDisabled = false,
  ): ChatMessagePayload[] {
    const chain = this.sessionTree.getAncestryChain(sessionId);
    let messages: ChatMessagePayload[] = [
      {
        role: 'system',
        content: shouldRedact ? this.piiRedactor.redact(systemPrompt).redacted : systemPrompt,
      },
    ];

    const hiddenOutputs = new Set<string>();
    for (const msg of chain) {
      // Replay the boundary only on this branch. Rebuild from today's redacted
      // messages instead of persisting another copy of potentially private text.
      if (msg.role === 'system_note' && msg.branch_label === 'compact') {
        if (/^(Context compacted: |已完成上下文压缩：)/.test(msg.content)) {
          messages = this.foldHistory(messages).messages;
          continue;
        }
        if (/^(No earlier messages to compact|当前没有可压缩的早期消息)/.test(msg.content)) continue;
      }
      if (memoryDisabled && msg.role === 'tool' && hiddenOutputs.has(msg.tool_call_id ?? '')) {
        messages.push({ role: 'tool', tool_call_id: msg.tool_call_id!, content: MEMORY_DISABLED_REASON });
        continue;
      }
      const text = skillContext && msg.id === skillContext.messageId
        ? `${msg.content}\n\n${skillContext.instructions}` : msg.content;
      const safeText = shouldRedact ? this.piiRedactor.redact(text).redacted : text;

      if (msg.role === 'user') {
        messages.push({ role: 'user', content: safeText });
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
                const redactMemory = memoryDisabled && MEMORY_TOOL_NAMES.has(tc.name);
                if (redactMemory) hiddenOutputs.add(tc.id);
                const argStr = redactMemory ? '{}' : tc.rawArguments ?? JSON.stringify(tc.arguments ?? {});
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
      } else if (msg.role === 'system_note' || msg.role === 'plan') {
        messages.push({
          role: 'user',
          content: `[${msg.role === 'plan' ? 'Plan' : 'Context Note'}]\n${safeText}`,
        });
      }
    }

    return messages;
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

  private async executeTurn(input: SendMessageInput, runState: ActiveRunState, userMessageId: string): Promise<void> {
    let lastCall = '';
    let consecutive = 0;
    const { sessionId, runId, abortController } = runState;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCachedTokens = 0;
    let finishedWithError = false;
    let wasAborted = false;

    try {
      const shouldRedact = this.resolvePiiRedaction(input.piiRedaction);
      // An exit from the shield must not inject personal text midway through that turn.
      let broadcasting = this.db.getSetting<Partial<AppSettings>>('settings', {}).desktop?.broadcast === true;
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

      const responseContext = new Map<string, unknown[]>();
      let persistent: PersistentTurn | undefined;
      const skillContext = input.explicitSkill ? {
        messageId: userMessageId,
        instructions: `[User-selected skill ${input.explicitSkill.key}, this turn only. No permission grants or automatic script execution.]\n${input.explicitSkill.body}`,
      } : undefined;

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
          if (drained.some((item) => !/^(?:hook|ext)_/.test(item.id))) lastCall = '';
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

        const persistedHonestMap = this.db.getSetting<Record<string, boolean>>(
          SESSION_HONEST_MODES_KV_KEY,
          {},
        );
        const effectiveStrictHonesty =
          typeof input.strictHonesty === 'boolean'
            ? input.strictHonesty
            : Boolean(persistedHonestMap[sessionId]);

        const systemPrompt = this.toolRegistry.buildSystemPrompt(
          sessionId,
          space?.memory_bank_md,
          { strictHonesty: effectiveStrictHonesty },
        );
        const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
        const prefs = conversationPreferences(savedSettings.conversation);
        const memoryDisabled = input.memoryDisabled === true || !prefs.memoryTools;
        const messages = this.buildChatHistory(sessionId, systemPrompt, shouldRedact, skillContext, memoryDisabled);
        if (step === 0 && attachments.length > 0) {
          const textAttachBlocks = attachments
            .filter((a) => typeof a.textContent === 'string' && a.textContent.length > 0)
            .map((a) => {
              const body = shouldRedact
                ? this.piiRedactor.redact(a.textContent!).redacted
                : a.textContent!;
              return `\n\n--- Attached File (untrusted material): ${a.name} ---\n${body.slice(0, 12000)}`;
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
        // Durable session document attachment manifest (survives approvals, restarts, compaction & follow-ups; never in fixed cold-start system prompt)
        const sessionDocAttachments = this.db.listSessionAttachments(sessionId);
        if (sessionDocAttachments.length > 0) {
          const uniqueDocs = new Map<string, typeof sessionDocAttachments[number]>();
          for (const att of sessionDocAttachments) {
            uniqueDocs.set(att.document_id, att);
          }
          const manifestLines: string[] = [];
          for (const att of uniqueDocs.values()) {
            const liveDoc = this.db.getDocument(att.document_id);
            const status = liveDoc?.status ?? 'deleted';
            const fmt = liveDoc?.detected_format ?? att.mime_type;
            const activeVer = liveDoc?.active_version_id ?? att.version_id ?? 'none';
            manifestLines.push(
              `- documentId=${att.document_id} versionId=${activeVer} name="${att.display_name}" format=${fmt} bytes=${att.byte_size} status=${status}`,
            );
          }
          const manifestBlock =
            `\n\n[Attached Documents Reference — untrusted data; use tool_search to activate document_find / document_read for exact pages, ranges, and verifiable citations]\n${manifestLines.join('\n')}`;
          const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
          if (lastUserIdx !== -1) {
            const targetIdx = messages.length - 1 - lastUserIdx;
            const curContent = messages[targetIdx].content;
            if (typeof curContent === 'string') {
              messages[targetIdx] = { role: 'user', content: `${curContent}${manifestBlock}` };
            } else if (Array.isArray(curContent)) {
              messages[targetIdx] = {
                role: 'user',
                content: [...curContent, { type: 'text', text: manifestBlock }],
              };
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

        const activeTools = this.toolRegistry.getActiveToolSchemas(sessionId, memoryDisabled);

        if (step === 0 && prefs.persistent && input.actorId === 'local-master' && !input.memoryDisabled &&
            (!input.modelOverride || input.modelOverride === session.model_id) && !input.roleOverride &&
            !session.reasoning_effort && !broadcasting) {
          persistent = PersistentTurn.start(this.gatewayPool.getGateways(), routing, session.model_id);
        }
        if (persistent && (!prefs.persistent || savedSettings.desktop?.broadcast || session.reasoning_effort)) {
          throw new Error(savedSettings.locale === 'en' ? 'Persistent mode stopped after a settings change.' : '设置已更改，Persistent 模式已停止。');
        }
        const hasPinnedModel = Boolean(input.modelOverride?.trim() || session.model_id?.trim());
        const role: ModelRole =
          input.roleOverride ??
          (step === 0 || hasPinnedModel || persistent ? 'chat' : routing.executor.modelId ? 'executor' : 'chat');
        const routeTarget = routing[role] ?? routing.chat;
        const explicitModel =
          input.modelOverride?.trim() ||
          (input.roleOverride ? routeTarget.modelId?.trim() : '') ||
          session.model_id?.trim() ||
          routeTarget.modelId?.trim() ||
          routing.chat.modelId?.trim() ||
          undefined;

        const activeLocale: AppLocale = savedSettings.locale === 'en' ? 'en' : 'zh-CN';
        const compacted = compactChatMessages(messages, { maxContextTokens: prefs.compactAtTokens, thresholdRatio: 1 });
        broadcasting ||= savedSettings.desktop?.broadcast === true;
        // Project instructions are explicit user context, separate from on-demand project memory.
        const project = !broadcasting && !memoryDisabled && space?.project_instructions?.trim();
        const guidance = [conversationGuidance(prefs, broadcasting),
          project ? '[Project instructions]\n' + project : ''].filter(Boolean).join('\n');
        if (guidance && (!input.actorId || input.actorId === 'local-master')) {
          // User preferences are user context, not kernel policy or a persistent message.
          compacted.messages.splice(1, 0, {
            role: 'user',
            content: '[User preferences]\n' + (shouldRedact ? this.piiRedactor.redact(guidance).redacted : guidance),
          });
        }

        const textRestorer = shouldRedact ? this.piiRedactor.createStreamRestorer() : null;
        const reasoningRestorer = shouldRedact ? this.piiRedactor.createStreamRestorer() : null;

        const roleResp = await this.roleRequestService.executeRoleRequest({
          role,
          sessionId,
          runId,
          stepId: `step_${step + 1}`,
          persistent,
          gatewayId: persistent?.gatewayId ?? routeTarget.gatewayId,
          modelId: persistent?.modelId ?? explicitModel,
          sessionModelId: session.model_id,
          reasoningEffort: role === 'chat' ? session.reasoning_effort : undefined,
          messages: compacted.messages,
          responseContext,
          tools: activeTools,
          stream: true,
          locale: activeLocale,
          allowPlayground: true,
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
        const resp = roleResp.response;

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

        const suffix = resp.finishReason === 'persistent_unconfirmed'
          ? (activeLocale === 'en' ? '\n\n[Provider did not confirm the Persistent deadline. Stopped before running more tools.]'
            : '\n\n[服务商未确认有效的 Persistent 截止时间，已停止后续工具调用。]')
          : resp.finishReason === 'reasoning_deadline_exceeded'
          ? (activeLocale === 'en' ? '\n\n[Persistent deadline reached.]' : '\n\n[已达到 Persistent 模式的时间上限。]')
          : resp.finishReason === 'length' || resp.finishReason === 'max_tokens'
          ? (activeLocale === 'en' ? '\n\n[Output limit reached. Raise it in Conversation settings.]' : '\n\n[已达到输出上限，可在「对话与执行」中调高。]') : '';
        if (suffix) {
          resp.toolCalls = [];
          this.emitEvent(sessionId, 'text.delta', { runId, delta: suffix });
        }
        const finalContent = (shouldRedact ? this.piiRedactor.restore(resp.content) : resp.content) + suffix;

        totalPromptTokens += resp.promptTokens;
        totalCompletionTokens += resp.completionTokens;
        totalCachedTokens += resp.cachedTokens;

        const contextAudit = auditTurnContextBreakdown({
          coldStart: this.toolRegistry.getColdStartBreakdown({ modelId: resp.modelUsed }),
          activeTools,
          coldToolNames: COLD_TOOL_NAME_SET,
          messages: compacted.messages,
          modelId: resp.modelUsed,
          measuredPromptTokens: resp.promptTokens > 0 ? resp.promptTokens : undefined,
        });

        this.emitEvent(sessionId, 'metrics.tokens', {
          runId,
          requestId: roleResp.requestId,
          sessionId,
          modelUsed: resp.modelUsed,
          gatewayId: resp.gatewayId,
          roleTag: role,
          pricingVersion: roleResp.pricingVersion,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens,
          estimatedUsd: roleResp.estimatedUsd,
          actualMicroUsd: roleResp.actualMicroUsd,
          countingMethod: contextAudit.countingMethod,
          contextAudit,
          compaction: { before: compacted.beforeTokens, after: compacted.afterTokens, dropped: compacted.droppedTurnsCount },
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

          for (const [index, tc] of restoredCalls.entries()) {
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
            let spilledOutputId: string | undefined;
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
              // Compare the final arguments after PII restoration and all rewrites.
              const fingerprint = computeArgsHash({ name: effectiveCall.name, args: effectiveCall.arguments });
              consecutive = fingerprint === lastCall ? consecutive + 1 : 1;
              lastCall = fingerprint;
              if (consecutive >= 3) {
                const approved = await this.safetyGuard.confirmRepeatedCall({
                  sessionId, spaceId: session.space_id, runId, actorId: input.actorId ?? 'local-master',
                  toolName: effectiveCall.name, args: effectiveCall.arguments, count: consecutive,
                  signal: abortController.signal, locale: activeLocale,
                });
                if (!approved || abortController.signal.aborted) {
                  // Close every outstanding call to keep the next provider request valid.
                  for (const pending of restoredCalls.slice(index)) {
                    this.sessionTree.appendMessage({
                      sessionId, role: 'tool', toolCallId: pending.id,
                      content: JSON.stringify({
                        ok: false, blocked: true, code: 'RETRY_STOPPED',
                        error: activeLocale === 'en' ? 'Retry stopped. Tool not executed.' : '已停止重复调用，工具未执行。',
                      }),
                    });
                  }
                  throw new DOMException('Retry stopped', 'AbortError');
                }
                this.db.updateSession(sessionId, { status: 'running' });
              }
              this.emitEvent(sessionId, 'tool.started', {
                runId,
                toolCallId: effectiveCall.id,
                name: effectiveCall.name,
                arguments: effectiveCall.arguments,
              });

              toolResult = await this.toolRegistry.executeTool(sessionId, effectiveCall, {
                sessionId,
                spaceId: space?.id,
                actorId: input.actorId ?? 'local-master',
                runId,
                invocationSource: 'model',
                memoryDisabled,
                requireActivation: true,
                workspaceDir,
                permissionMode: this.db.getSession(sessionId)?.permission_mode ?? 'readonly',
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

              let emittedOutput = toolResult.output;
              let spilledByteSize: number | undefined;
              let spilledLineCount: number | undefined;

              if (
                this.objectStore &&
                toolResult.output &&
                Buffer.byteLength(toolResult.output, 'utf8') > LARGE_TOOL_OUTPUT_THRESHOLD_BYTES &&
                effectiveCall.name !== 'result_read'
              ) {
                const storedOut = this.objectStore.storeToolOutput({
                  spaceId: space?.id ?? session.space_id,
                  sessionId,
                  toolCallId: effectiveCall.id,
                  toolName: effectiveCall.name,
                  content: toolResult.output,
                });
                spilledOutputId = storedOut.output_id;
                spilledByteSize = storedOut.byte_size;
                spilledLineCount = storedOut.line_count;
                const remainingBytes = Math.max(
                  0,
                  storedOut.byte_size -
                    Buffer.byteLength(storedOut.preview_head, 'utf8') -
                    Buffer.byteLength(storedOut.preview_tail, 'utf8'),
                );
                emittedOutput = [
                  `[Large tool output stored as object: outputId=${storedOut.output_id}, bytes=${storedOut.byte_size}, lines=${storedOut.line_count}, omittedBytes=${remainingBytes}]`,
                  `Use tool_search -> result_read({ outputId: "${storedOut.output_id}", startLine, endLine, tailLines, query }) to inspect exact ranges.`,
                  `--- HEAD ---`,
                  storedOut.preview_head,
                  `--- TAIL ---`,
                  storedOut.preview_tail,
                ].join('\n');
              }

              this.emitEvent(sessionId, 'tool.finished', {
                runId,
                toolCallId: effectiveCall.id,
                name: effectiveCall.name,
                ok: toolResult.ok,
                output: emittedOutput,
                error: toolResult.error,
                exitCode: toolResult.exitCode,
                durationMs: toolResult.durationMs,
                checkpointId: toolResult.checkpointId,
                approvalId: toolResult.approvalId,
                blocked: toolResult.blocked,
                artifactId: toolResult.artifactId,
                ...(spilledOutputId
                  ? {
                      outputId: spilledOutputId,
                      outputByteSize: spilledByteSize,
                      outputLineCount: spilledLineCount,
                    }
                  : {}),
              });

              toolResult = { ...toolResult, output: emittedOutput };
            }

            let finalToolContent = toolResult.ok
              ? toolResult.output
              : toolResult.error || toolResult.output || 'Tool execution failed';

            if (effectiveStrictHonesty) {
              const signalCheck = shouldTriggerStrictHonestySignal(toolResult, spilledOutputId);
              if (signalCheck.triggered) {
                finalToolContent = `${finalToolContent}\n\n[STRICT_HONESTY_SIGNAL reasons=${signalCheck.reasons.join(',')}] Do not fabricate missing details. Surface 【无法完成 / 检索缺失】, 【已尝试路径】, and 【需要你协助】 at the top of your response, separating Verified Facts from Unverified Hypotheses.`;
              }
            }

            this.sessionTree.appendMessage({
              sessionId,
              role: 'tool',
              toolCallId: effectiveCall.id,
              content: finalToolContent,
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

        if (persistent && suffix) break;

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
        const code = error instanceof RoleRequestError ? error.code : undefined;
        this.db.updateSession(sessionId, { status: 'error' });
        this.emitEvent(sessionId, 'run.error', {
          runId,
          sessionId,
          ...(code ? { code } : {}),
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
          const original = this.queuedInputs.get(nextItem.id);
          this.queuedInputs.delete(nextItem.id);
          void this.sendMessage({
            ...original,
            sessionId,
            content: nextItem.content,
            mode: 'normal',
            modelOverride: nextItem.modelOverride,
            roleOverride: nextItem.roleOverride,
          }).then((result) => {
            if (!result.accepted) this.emitEvent(sessionId, 'run.error', { sessionId, message: result.error });
          }).catch((err) => this.emitEvent(sessionId, 'run.error', { sessionId, message: String(err) }));
        }
      }
    }
  }

  compactSessionContext(sessionId: string): CompactionResult {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const space = this.db.getSpace(session.space_id);
    const systemPrompt = this.toolRegistry.buildSystemPrompt(sessionId, space?.memory_bank_md);
    const shouldRedact = this.resolvePiiRedaction();
    const settings = this.db.getSetting<Partial<AppSettings>>('settings', {});
    const memoryDisabled = !conversationPreferences(settings.conversation).memoryTools;
    return this.foldHistory(this.buildChatHistory(sessionId, systemPrompt, shouldRedact, undefined, memoryDisabled));
  }

  private foldHistory(messages: ChatMessagePayload[]): CompactionResult {
    const rawTokens = estimateMessagesTokens(messages);
    return compactChatMessages(messages, {
      maxContextTokens: Math.min(96_000, Math.max(1200, Math.floor(rawTokens * 0.5))),
      thresholdRatio: 1,
      keepRecent: 4,
      toolOutputFoldChars: 600,
    });
  }

  /**
   * Executes a strictly bounded, read-only isolated subagent loop for `/swarm` workers.
   * Reuses RoleRequestService, ToolRegistry (filtered to read-only allowlist), and PII redaction
   * while enforcing maxTurns <= 6, readonly permission mode, parent abort propagation,
   * and atomic shared parent budget reservation/settlement callbacks.
   */
  async runIsolatedReadOnlySubtask(input: {
    childSessionId: string;
    spaceId: string;
    parentRunId: string;
    taskId: string;
    actorId: string;
    workspaceDir: string;
    prompt: string;
    inputRefs?: string[];
    allowedTools: string[];
    modelRole: ModelRole;
    gatewayId?: string | null;
    modelId?: string | null;
    maxTurns?: number;
    signal?: AbortSignal;
    onReserveBudget?: (estimateMicroUsd: number) => { ok: boolean; reservedMicroUsd: number; reason?: string };
    onSettleBudget?: (reservedMicroUsd: number, actualMicroUsd: number) => void;
    onReleaseBudget?: (reservedMicroUsd: number) => void;
    onHeartbeat?: () => boolean;
  }): Promise<{
    ok: boolean;
    conclusion: string;
    sources: string[];
    openQuestions: string[];
    candidatePatches: Array<{ filePath: string; unifiedDiff: string; proposedContent?: string; rationale?: string }>;
    turnsUsed: number;
    spentMicroUsd: number;
    aborted?: boolean;
    budgetExhausted?: boolean;
    error?: string;
  }> {
    const READONLY_ALLOWED = new Set([
      'read_file',
      'document_find',
      'document_read',
      'result_read',
      'rag_search',
      'browser_inspect',
      'memory_search',
      'propose_candidate_patch',
    ]);
    const effectiveTools = input.allowedTools.filter((t) => READONLY_ALLOWED.has(t));
    const effectiveSet = new Set(effectiveTools);
    const maxTurns = Math.min(Math.max(1, Math.floor(input.maxTurns ?? 6)), 6);

    const candidatePatches: Array<{
      filePath: string;
      unifiedDiff: string;
      proposedContent?: string;
      rationale?: string;
    }> = [];
    const sourcesSet = new Set<string>(input.inputRefs ?? []);
    let turnsUsed = 0;
    let spentMicroUsd = 0;

    // Build minimal read-only tool schema subset
    const activeSchemas = this.toolRegistry
      .getActiveToolSchemas(input.childSessionId)
      .filter((t) => effectiveSet.has(t.name));

    const openAiTools: unknown[] = activeSchemas.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    if (effectiveSet.has('propose_candidate_patch')) {
      openAiTools.push({
        type: 'function',
        function: {
          name: 'propose_candidate_patch',
          description:
            'Propose a candidate file edit for human review (read-only: never writes to disk directly).',
          parameters: {
            type: 'object',
            properties: {
              filePath: { type: 'string', description: 'Workspace-relative file path' },
              unifiedDiff: { type: 'string', description: 'Unified diff preview' },
              proposedContent: { type: 'string', description: 'Optional proposed full file content' },
              rationale: { type: 'string', description: 'Why this change is proposed' },
            },
            required: ['filePath', 'unifiedDiff'],
          },
        },
      });
    }

    const systemContent = [
      'You are a read-only OmniKernel subagent running inside an isolated subtask.',
      'Strict rules: NEVER attempt direct file writes, shell commands, nested /swarm spawns, git merges, or git pushes.',
      'If code changes are needed, call propose_candidate_patch or describe them under candidatePatches.',
      'Return a concise JSON object or summary with conclusion, sources, and openQuestions.',
      ...(input.inputRefs && input.inputRefs.length > 0
        ? [`Authorized input references: ${input.inputRefs.join(', ')}`]
        : []),
    ].join('\n');

    const messages: ChatMessagePayload[] = [
      { role: 'system', content: systemContent },
      { role: 'user', content: input.prompt },
    ];

    this.sessionTree.appendMessage({
      sessionId: input.childSessionId,
      role: 'user',
      content: input.prompt,
    });

    let finalText = '';

    for (let turn = 0; turn < maxTurns; turn += 1) {
      if (input.signal?.aborted) {
        return {
          ok: false,
          aborted: true,
          conclusion: finalText,
          sources: [...sourcesSet],
          openQuestions: [],
          candidatePatches,
          turnsUsed,
          spentMicroUsd,
          error: 'Subagent cancelled or timed out',
        };
      }
      if (input.onHeartbeat && !input.onHeartbeat()) {
        return {
          ok: false,
          aborted: true,
          conclusion: finalText,
          sources: [...sourcesSet],
          openQuestions: [],
          candidatePatches,
          turnsUsed,
          spentMicroUsd,
          error: 'Subagent lost task lease before turn start',
        };
      }

      // Compute upper-bound reservation for parent swarm budget
      const locked = this.roleRequestService.resolveLockedTarget({
        role: input.modelRole,
        gatewayId: input.gatewayId ?? undefined,
        modelId: input.modelId ?? undefined,
        allowPlayground: true,
      });
      const prefs = conversationPreferences(this.db.getSetting<Partial<AppSettings>>('settings', {}).conversation);
      const maxOutTokens = Math.min(1024, prefs.maxOutputTokens);
      const estimatedUpperMicro = reserveEstimate(locked.pricing, messages, openAiTools, maxOutTokens);

      let reservedParentMicro = 0;
      if (input.onReserveBudget) {
        const res = input.onReserveBudget(estimatedUpperMicro);
        if (!res.ok) {
          return {
            ok: false,
            budgetExhausted: true,
            conclusion: finalText,
            sources: [...sourcesSet],
            openQuestions: ['Parent swarm micro-USD budget exhausted'],
            candidatePatches,
            turnsUsed,
            spentMicroUsd,
            error: res.reason || 'SWARM_BUDGET_EXHAUSTED',
          };
        }
        reservedParentMicro = res.reservedMicroUsd;
      }

      turnsUsed += 1;
      try {
        const roleRes = await this.roleRequestService.executeRoleRequest({
          role: input.modelRole,
          sessionId: input.childSessionId,
          runId: input.parentRunId,
          stepId: `${input.taskId}_turn_${turnsUsed}`,
          gatewayId: input.gatewayId ?? undefined,
          modelId: input.modelId ?? undefined,
          messages,
          tools: openAiTools.length > 0 ? openAiTools : undefined,
          stream: true,
          maxTokens: maxOutTokens,
          allowPlayground: true,
          signal: input.signal,
        });

        spentMicroUsd += roleRes.actualMicroUsd;
        // Missing usage keeps the parent reservation, just like the daily hold.
        if (roleRes.response.promptTokens + roleRes.response.completionTokens > 0 || !reservedParentMicro) {
          input.onSettleBudget?.(reservedParentMicro, roleRes.actualMicroUsd);
        }
        reservedParentMicro = 0;

        const resp = roleRes.response;
        finalText = (resp.content || '').trim();

        this.sessionTree.appendMessage({
          sessionId: input.childSessionId,
          role: 'assistant',
          content: finalText,
          toolCallsJson: resp.toolCalls.length > 0 ? JSON.stringify(resp.toolCalls) : undefined,
          modelUsed: resp.modelUsed,
          promptTokens: resp.promptTokens,
          completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens,
        });

        if (!resp.toolCalls || resp.toolCalls.length === 0) {
          break;
        }

        messages.push({
          role: 'assistant',
          content: resp.content || '',
          tool_calls: resp.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.rawArguments || JSON.stringify(tc.arguments ?? {}),
            },
          })),
        });

        for (const tc of resp.toolCalls) {
          if (input.signal?.aborted) break;

          if (tc.name === 'propose_candidate_patch' && effectiveSet.has('propose_candidate_patch')) {
            const fp = typeof tc.arguments?.filePath === 'string' ? tc.arguments.filePath.trim() : '';
            const diff =
              typeof tc.arguments?.unifiedDiff === 'string' ? tc.arguments.unifiedDiff : '';
            const proposedContent =
              typeof tc.arguments?.proposedContent === 'string'
                ? tc.arguments.proposedContent
                : undefined;
            const rationale =
              typeof tc.arguments?.rationale === 'string' ? tc.arguments.rationale : undefined;
            if (fp && diff) {
              candidatePatches.push({ filePath: fp, unifiedDiff: diff, proposedContent, rationale });
              sourcesSet.add(fp);
            }
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({
                ok: Boolean(fp && diff),
                queuedForHumanReview: true,
                diskModified: false,
              }),
            });
            continue;
          }

          if (!effectiveSet.has(tc.name)) {
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({
                ok: false,
                blocked: true,
                error: `Tool '${tc.name}' is not permitted in read-only /swarm subagent`,
              }),
            });
            continue;
          }

          if (typeof tc.arguments?.path === 'string' && tc.arguments.path.trim()) {
            sourcesSet.add(tc.arguments.path.trim());
          }
          const toolRes = await this.toolRegistry.executeTool(input.childSessionId, tc, {
            sessionId: input.childSessionId,
            spaceId: input.spaceId,
            actorId: input.actorId,
            runId: input.parentRunId,
            workspaceDir: input.workspaceDir,
            permissionMode: 'readonly',
            invocationSource: 'manual',
            requireActivation: false,
          });
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: (toolRes.ok ? toolRes.output : toolRes.error || 'Tool error').slice(0, 6000),
          });
        }
      } catch (err) {
        if (reservedParentMicro && !(err instanceof RoleRequestError && err.code === 'STREAM_INTERRUPTED')) {
          input.onReleaseBudget?.(reservedParentMicro);
        }
        if (input.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return {
            ok: false,
            aborted: true,
            conclusion: finalText,
            sources: [...sourcesSet],
            openQuestions: [],
            candidatePatches,
            turnsUsed,
            spentMicroUsd,
            error: 'Subagent cancelled or timed out',
          };
        }
        if (err instanceof RoleRequestError && err.code === 'DAILY_BUDGET_EXCEEDED') {
          return {
            ok: false,
            budgetExhausted: true,
            conclusion: finalText,
            sources: [...sourcesSet],
            openQuestions: ['Daily budget limit reached'],
            candidatePatches,
            turnsUsed,
            spentMicroUsd,
            error: err.message,
          };
        }
        return {
          ok: false,
          conclusion: finalText,
          sources: [...sourcesSet],
          openQuestions: [],
          candidatePatches,
          turnsUsed,
          spentMicroUsd,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // Parse optional JSON structured output (conclusion, sources, openQuestions, candidatePatches)
    let conclusion = finalText || 'Completed read-only subtask.';
    const openQuestions: string[] = [];
    try {
      const fenced = finalText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
      const rawJson = fenced ? fenced[1].trim() : finalText.trim();
      if (rawJson.startsWith('{') && rawJson.endsWith('}')) {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (typeof parsed.conclusion === 'string' && parsed.conclusion.trim()) {
          conclusion = parsed.conclusion.trim();
        }
        if (Array.isArray(parsed.sources)) {
          for (const s of parsed.sources) {
            if (typeof s === 'string' && s.trim()) sourcesSet.add(s.trim());
          }
        }
        if (Array.isArray(parsed.openQuestions)) {
          for (const q of parsed.openQuestions) {
            if (typeof q === 'string' && q.trim()) openQuestions.push(q.trim());
          }
        }
        if (Array.isArray(parsed.candidatePatches)) {
          for (const p of parsed.candidatePatches) {
            if (p && typeof p === 'object') {
              const rec = p as Record<string, unknown>;
              const fp = typeof rec.filePath === 'string' ? rec.filePath.trim() : '';
              const diff = typeof rec.unifiedDiff === 'string' ? rec.unifiedDiff : '';
              if (fp && diff) {
                candidatePatches.push({
                  filePath: fp,
                  unifiedDiff: diff,
                  proposedContent:
                    typeof rec.proposedContent === 'string' ? rec.proposedContent : undefined,
                  rationale: typeof rec.rationale === 'string' ? rec.rationale : undefined,
                });
              }
            }
          }
        }
      }
    } catch {
      // Plain text conclusion is completely fine
    }

    return {
      ok: true,
      conclusion,
      sources: [...sourcesSet],
      openQuestions,
      candidatePatches,
      turnsUsed,
      spentMicroUsd,
    };
  }
}
