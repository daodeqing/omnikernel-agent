import crypto from 'node:crypto';
import { requestedTier } from '../inference-speed.js';
import { conversationPreferences } from '../conversation-preferences.js';
import type { AppConfig } from '../config.js';
import { getBillingDayString, type OmniDatabase } from '../storage/database.js';
import type {
  AppLocale,
  AppSettings,
  BudgetStatus,
  ModelRole,
  ModelRoutingConfig,
  UsageRoleTag,
} from '../types.js';
import { chatCandidate } from '../model-selection.js';
import {
  isLoopbackGatewayUrl,
  computeUsageMicroUsd,
  type CustomPricingMap,
  type GatewayPool,
  type ModelPricing,
  PLAYGROUND_BASE_URL,
  PRICING_VERSION,
  resolveModelPricing,
  StreamInterruptedError,
} from './gateway-pool.js';
import type { ChatMessagePayload, CompleteChatResponse } from './provider-types.js';

const ROUTING_KV_KEY = 'model_routing';
const MODEL_PRICING_KV_KEY = 'model_pricing';

export class RoleRequestError extends Error {
  readonly code:
    | 'DAILY_BUDGET_EXCEEDED'
    | 'PRICING_UNKNOWN'
    | 'MODEL_UNCONFIGURED'
    | 'PLAYGROUND_DISALLOWED'
    | 'STREAM_INTERRUPTED'
    | 'GATEWAY_FAILED';
  readonly requestId?: string;
  readonly retryable: boolean;

  constructor(
    code: RoleRequestError['code'],
    message: string,
    opts?: { requestId?: string; retryable?: boolean },
  ) {
    super(message);
    this.name = 'RoleRequestError';
    this.code = code;
    this.requestId = opts?.requestId;
    this.retryable = Boolean(opts?.retryable);
  }
}

export interface RoleRequestInput {
  reasoningEffort?: import('../types.js').ReasoningEffort | null;
  requestId?: string;
  role: UsageRoleTag;
  sessionId?: string | null;
  runId?: string | null;
  stepId?: string | null;
  gatewayId?: string;
  modelId?: string;
  sessionModelId?: string | null;
  messages: ChatMessagePayload[];
  tools?: unknown[];
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  responseContext?: Map<string, unknown[]>;
  persistent?: import('./persistent-turn.js').PersistentTurn;
  locale?: AppLocale;
  strictBudget?: boolean;
  singleAttempt?: boolean;
  allowPlayground?: boolean;
  onDelta?: (d: { text?: string; reasoning?: string }) => void;
  signal?: AbortSignal;
}

export interface RoleRequestResult {
  requestId: string;
  role: UsageRoleTag;
  resolvedRole?: ModelRole;
  fallbackUsed?: boolean;
  gatewayId: string;
  modelUsed: string;
  pricingVersion: string;
  reservedMicroUsd: number;
  actualMicroUsd: number;
  estimatedUsd: number;
  response: CompleteChatResponse;
}

function estimatePromptTokensUpperBound(messages: ChatMessagePayload[], tools?: unknown[]): number {
  const bytes = Buffer.byteLength(JSON.stringify(messages ?? [])) +
    (tools?.length ? Buffer.byteLength(JSON.stringify(tools)) : 0);
  // A byte per token plus per-message framing is intentionally conservative for
  // non-ASCII text. Vendor image costs and custom rates remain estimates.
  return Math.max(16, bytes + 64 + messages.length * 8);
}

/** Use the same upper bound for a parent swarm and its individual requests. */
export function reserveEstimate(pricing: ModelPricing, messages: ChatMessagePayload[], tools: unknown[] | undefined, output: number) {
  const promptUpper = estimatePromptTokensUpperBound(messages, tools);
  const inputMicroPerMillion = Math.max(pricing.inputMicroPerMillion, pricing.cachedInputMicroPerMillion);
  const amount = computeUsageMicroUsd({ ...pricing, inputMicroPerMillion }, promptUpper, output, 0);
  return Math.max(inputMicroPerMillion > 0 || pricing.outputMicroPerMillion > 0 ? 1 : 0, amount);
}

export class RoleRequestService {
  private readonly db: OmniDatabase;
  private readonly config: AppConfig;
  private readonly gatewayPool: GatewayPool;

  constructor(deps: {
    db: OmniDatabase;
    config: AppConfig;
    gatewayPool: GatewayPool;
  }) {
    this.db = deps.db;
    this.config = deps.config;
    this.gatewayPool = deps.gatewayPool;
  }

  getCustomPricing(): CustomPricingMap {
    return this.db.getSetting<CustomPricingMap>(MODEL_PRICING_KV_KEY, {});
  }

  setCustomPricing(pricing: CustomPricingMap): void {
    this.db.setSetting(MODEL_PRICING_KV_KEY, pricing);
  }

  getDailyBudgetMicroUsd(): number {
    const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
    const usd =
      typeof savedSettings.dailyBudgetUsd === 'number' &&
      Number.isFinite(savedSettings.dailyBudgetUsd) &&
      savedSettings.dailyBudgetUsd >= 0
        ? savedSettings.dailyBudgetUsd
        : this.config.dailyBudgetUsd;
    return Math.max(0, Math.round(usd * 1_000_000));
  }

  isStrictBudgetEnabled(): boolean {
    const savedSettings = this.db.getSetting<Partial<AppSettings>>('settings', {});
    return savedSettings.strictBudget === true;
  }

  getBudgetStatus(): BudgetStatus {
    const dailyBudgetMicroUsd = this.getDailyBudgetMicroUsd();
    const dailyBudgetUsd = Number((dailyBudgetMicroUsd / 1_000_000).toFixed(6));
    const stats = this.db.getTodayUsageStats();
    const micro = this.db.getTodayMicroUsdSummary();

    const committedMicro = micro.totalCommittedMicroUsd;
    const remainingMicro = Math.max(0, dailyBudgetMicroUsd - committedMicro);
    const exceeded = dailyBudgetMicroUsd > 0 && committedMicro >= dailyBudgetMicroUsd;
    const cacheHitRate =
      stats.promptTokens > 0
        ? Number((stats.cachedTokens / stats.promptTokens).toFixed(4))
        : 0;

    return {
      dailyBudgetUsd,
      todaySpendUsd: Number((micro.settledMicroUsd / 1_000_000).toFixed(6)),
      remainingUsd: Number((remainingMicro / 1_000_000).toFixed(6)),
      exceeded,
      todayPromptTokens: stats.promptTokens,
      todayCompletionTokens: stats.completionTokens,
      todayCachedTokens: stats.cachedTokens,
      cacheHitRate,
      heldMicroUsd: micro.heldMicroUsd,
      needsReconcileMicroUsd: micro.needsReconcileMicroUsd,
      todaySettledMicroUsd: micro.settledMicroUsd,
      dailyBudgetMicroUsd,
      billingDay: micro.billingDay,
      pricingVersion: PRICING_VERSION,
    };
  }

  resolveLockedTarget(input: {
    role: UsageRoleTag;
    gatewayId?: string;
    modelId?: string;
    sessionModelId?: string | null;
    allowPlayground?: boolean;
  }): {
    gatewayId?: string;
    modelId: string;
    pinGateway: boolean;
    tier?: 'fast' | 'default';
    pricing: ModelPricing;
    isPlayground: boolean;
    resolvedRole: ModelRole;
    fallbackUsed: boolean;
  } {
    const routing = this.db.getSetting<Partial<ModelRoutingConfig>>(ROUTING_KV_KEY, {});
    const roleKey: ModelRole = input.role === 'arena' ? 'chat' : (input.role as ModelRole);
    const roleRoute = routing[roleKey];
    const chatRoute = routing.chat;

    // Optional fastDecision role: explicitly fall back to default chat route when unconfigured; NEVER silently upgrade.
    const explicitRoleConfigured = Boolean(input.modelId?.trim() || roleRoute?.modelId?.trim());
    const fallbackUsed = roleKey !== 'chat' && !explicitRoleConfigured;
    const resolvedRole: ModelRole = fallbackUsed ? 'chat' : roleKey;

    let gatewayId =
      input.gatewayId?.trim() ||
      (fallbackUsed ? chatRoute?.gatewayId?.trim() : roleRoute?.gatewayId?.trim()) ||
      chatRoute?.gatewayId?.trim();
    let modelId =
      input.modelId?.trim() ||
      roleRoute?.modelId?.trim() ||
      input.sessionModelId?.trim() ||
      chatRoute?.modelId?.trim() ||
      '';

    const gateways = this.gatewayPool.getGateways();
    const enabledGateways = gateways.filter((g) => g.enabled && g.baseUrl.length > 0);

    // Support explicit "<gatewayId>/<modelId>" syntax
    if (modelId.includes('/')) {
      const slashIdx = modelId.indexOf('/');
      const maybeGw = modelId.slice(0, slashIdx);
      if (gateways.some((g) => g.id === maybeGw)) {
        gatewayId = maybeGw;
        modelId = modelId.slice(slashIdx + 1);
      }
    }

    const demo = modelId.startsWith('omnikernel-playground');
    if (demo) gatewayId = enabledGateways.find((g) => g.baseUrl === PLAYGROUND_BASE_URL)?.id;
    const matching = enabledGateways.filter((g) => g.models?.includes(modelId));
    // A pre-existing session or arena can explicitly select a different
    // model without the gateway prefix now offered by the desktop picker.
    const selected = enabledGateways.find((g) => g.id === gatewayId);
    if (selected && !demo && modelId !== chatRoute?.modelId &&
        (input.sessionModelId === modelId || input.role === 'arena') &&
        !selected.models?.includes(modelId) && matching.length) {
      if (matching.length !== 1 || isLoopbackGatewayUrl(selected.baseUrl) !== isLoopbackGatewayUrl(matching[0].baseUrl)) {
        throw new RoleRequestError('MODEL_UNCONFIGURED', 'Choose an explicit gateway/model in the session picker.');
      }
      gatewayId = matching[0].id;
    }
    if (!gatewayId && matching.length > 1 && modelId) {
      throw new RoleRequestError('MODEL_UNCONFIGURED', 'Multiple gateways offer this model. Select a gateway in Settings.');
    }
    const matchedGateway = gatewayId
      ? enabledGateways.find((g) => g.id === gatewayId) : matching[0] ?? enabledGateways[0];
    if (!matchedGateway || (demo && matchedGateway.baseUrl !== PLAYGROUND_BASE_URL)) {
      throw new RoleRequestError('MODEL_UNCONFIGURED', 'Selected gateway is disabled or no longer available. Check Settings.');
    }
    if (!modelId && isLoopbackGatewayUrl(matchedGateway.baseUrl)) {
      modelId = matchedGateway.models?.find(chatCandidate) ?? '';
    }
    if (!modelId || !chatCandidate(modelId)) {
      throw new RoleRequestError('MODEL_UNCONFIGURED', 'Choose a chat model in Settings before sending.');
    }

    const isPlayground =
      matchedGateway?.baseUrl === PLAYGROUND_BASE_URL ||
      modelId.startsWith('omnikernel-playground');

    if (isPlayground && input.allowPlayground === false) {
      throw new RoleRequestError(
        'PLAYGROUND_DISALLOWED',
        `Playground demo gateway is disallowed for role '${input.role}' (configure a real gateway/model).`,
      );
    }

    const speed = this.db.getSetting<Partial<AppSettings>>('settings', {}).conversation?.speed;
    const tier = requestedTier(speed, matchedGateway, modelId);
    const fast = tier === 'fast' && speed?.mode === 'fast';
    const pricing = resolveModelPricing(modelId, fast ? { [modelId]: speed.price } : this.getCustomPricing());
    if (fast) pricing.pricingVersion += '-fast';

    return {
      gatewayId: matchedGateway.id,
      pinGateway: Boolean(gatewayId) || !!tier, tier,
      modelId,
      pricing,
      isPlayground,
      resolvedRole,
      fallbackUsed,
    };
  }

  async executeRoleRequest(input: RoleRequestInput): Promise<RoleRequestResult> {
    const requestId = input.requestId?.trim() || `req_${crypto.randomUUID()}`;
    const locked = this.resolveLockedTarget({
      role: input.role,
      gatewayId: input.gatewayId,
      modelId: input.modelId,
      sessionModelId: input.sessionModelId,
      allowPlayground: input.allowPlayground,
    });

    const strictBudget = this.isStrictBudgetEnabled() || input.strictBudget === true;
    const saved = this.db.getSetting<Partial<AppSettings>>('settings', {});
    const prefs = conversationPreferences(saved.conversation);
    const dailyBudgetMicroUsd = this.getDailyBudgetMicroUsd();

    if (strictBudget && !locked.pricing.known) {
      throw new RoleRequestError(
        'PRICING_UNKNOWN',
        input.locale === 'zh-CN'
          ? `严格日预算已拦截未定价的模型“${locked.modelId || '默认'}”。请在设置的“常规”中填写模型价格。`
          : `Strict budget mode rejects unpriced model '${locked.modelId || '(default)'}'. Set its price in Settings under General.`,
        { requestId, retryable: false },
      );
    }

    const maxOutputTokens = Math.min(prefs.maxOutputTokens,
      typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0
        ? Math.max(1, Math.floor(input.maxTokens))
        : prefs.maxOutputTokens);

    const rates = this.getCustomPricing();
    const replay = input.persistent?.prepare(input.messages);
    // Reserve for the entire stateless replay including encrypted provider output and the hosted clock.
    const reservedMicroUsd = reserveEstimate(locked.pricing, replay?.messages ?? input.messages,
      replay ? [...(input.tools ?? []), { type: 'clock' }, ...replay.history] : input.tools, maxOutputTokens);

    const billingDay = getBillingDayString();
    const holdRes = this.db.reserveCostHold({
      requestId,
      sessionId: input.sessionId ?? null,
      runId: input.runId ?? null,
      stepId: input.stepId ?? null,
      billingDay,
      providerId: locked.gatewayId || 'default',
      modelId: locked.modelId || 'unspecified',
      roleTag: input.role,
      pricingVersion: locked.pricing.pricingVersion,
      reservedMicroUsd,
      dailyBudgetMicroUsd,
    });

    if (!holdRes.ok) {
      const committedUsd = (
        (holdRes.settledMicroUsd + holdRes.activeHeldMicroUsd) /
        1_000_000
      ).toFixed(6);
      const limitUsd = (holdRes.dailyBudgetMicroUsd / 1_000_000).toFixed(6);
      const reserveUsd = (reservedMicroUsd / 1_000_000).toFixed(6);
      throw new RoleRequestError(
        'DAILY_BUDGET_EXCEEDED',
        `Daily budget exceeded: committed $${committedUsd} + reservation $${reserveUsd} > limit $${limitUsd}`,
        { requestId, retryable: false },
      );
    }

    let deliveredPartial = false;
    const wrappedOnDelta = input.onDelta
      ? (d: { text?: string; reasoning?: string }) => {
          if (d.text || d.reasoning) {
            deliveredPartial = true;
          }
          input.onDelta!(d);
        }
      : undefined;

    try {
      const agentEffort = input.role === 'planner' ? prefs.plannerEffort : input.role === 'executor' ? prefs.executorEffort : undefined;
      const resp = await this.gatewayPool.completeChat({
        gatewayId: locked.gatewayId,
        pinGateway: !!input.persistent || input.singleAttempt || locked.pinGateway,
        singleAttempt: !!input.persistent || input.singleAttempt,
        persistent: input.persistent,
        model: locked.modelId || undefined,
        messages: input.messages,
        tools: input.tools,
        stream: input.stream !== false,
        temperature: input.temperature,
        maxTokens: maxOutputTokens,
        reasoningEffort: input.reasoningEffort ?? (agentEffort && agentEffort !== 'inherit' ? agentEffort : prefs.reasoningEffort),
        serviceTier: locked.tier,
        reasoningSummary: input.role === 'chat' && input.sessionId && !saved.desktop?.broadcast && saved.desktop?.showThinking !== false
          ? prefs.reasoningSummary : 'off',
        responseContext: input.responseContext,
        locale: input.locale,
        onDelta: wrappedOnDelta,
        signal: input.signal,
      });

      const actualRates = resolveModelPricing(resp.modelUsed || locked.modelId, rates);
      const finalPricing = locked.tier === 'fast' || Object.hasOwn(rates, locked.modelId) || !actualRates.known ? locked.pricing : actualRates;
      const actualMicroUsd = computeUsageMicroUsd(
        finalPricing,
        resp.promptTokens,
        resp.completionTokens,
        resp.cachedTokens,
      );

      if (reservedMicroUsd > 0 && resp.promptTokens === 0 && resp.completionTokens === 0) {
        this.db.markCostHoldNeedsReconcile(requestId, 'Provider did not report usage');
      } else {
        this.db.settleCostHold({
          requestId, providerId: resp.gatewayId, modelId: resp.modelUsed,
          promptTokens: resp.promptTokens, completionTokens: resp.completionTokens,
          cachedTokens: resp.cachedTokens, actualMicroUsd,
        });
      }

      return {
        requestId,
        role: input.role,
        resolvedRole: locked.resolvedRole,
        fallbackUsed: locked.fallbackUsed,
        gatewayId: resp.gatewayId,
        modelUsed: resp.modelUsed,
        pricingVersion: locked.pricing.pricingVersion,
        reservedMicroUsd,
        actualMicroUsd,
        estimatedUsd: Number((actualMicroUsd / 1_000_000).toFixed(6)),
        response: resp,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof StreamInterruptedError || deliveredPartial) {
        // Consumption is unknown after stream interruption — keep reservation held for reconciliation!
        this.db.markCostHoldNeedsReconcile(requestId, msg);
        throw new RoleRequestError('STREAM_INTERRUPTED', msg, {
          requestId,
          retryable: false,
        });
      }
      // Definite pre-send or HTTP rejection before stream output -> safe to release reservation
      this.db.releaseCostHold(requestId, msg);
      if (error instanceof RoleRequestError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      throw new RoleRequestError('GATEWAY_FAILED', msg, {
        requestId,
        retryable: false,
      });
    }
  }
}
