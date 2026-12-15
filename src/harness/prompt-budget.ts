import crypto from 'node:crypto';
import { buildAnthropicPayload } from '../providers/anthropic-adapter.js';
import { buildOpenAiPayload, formatOpenAiTool } from '../providers/openai-adapter.js';
import type { ChatMessagePayload } from '../providers/provider-types.js';
import type { ColdStartBreakdown, ProviderFixedAudit, ToolDefinition } from '../types.js';

export const COLD_START_BUDGET_LIMIT = 1400;
export const COLD_START_TEMPLATE_VERSION = 'omnikernel-coldstart-v2';

export interface LocalTokenizer {
  name: string;
  version: string;
  modelPatterns: RegExp[];
  verified: boolean;
  countTokens: (text: string) => number;
}

export interface TokenBudgetEvaluation {
  totalTokens: number;
  budgetLimit: number;
  withinBudget: boolean;
  strictVerified: boolean;
  countingMethod: 'measured' | 'estimated';
  status: 'verified_pass' | 'estimated_pass' | 'unverified_estimate' | 'over_budget';
}

export interface TurnContextAudit {
  fixedTokens: number;
  activatedToolsTokens: number;
  userInputTokens: number;
  historyTokens: number;
  materialsTokens: number;
  totalEstimatedTokens: number;
  measuredPromptTokens?: number;
  countingMethod: 'measured' | 'estimated';
  tokenizerName: string;
  activatedToolNames: string[];
}

const DEFAULT_ESTIMATOR: LocalTokenizer = {
  name: 'heuristic-chars-div-3.5',
  version: '1',
  modelPatterns: [],
  verified: false,
  countTokens: (text: string) => (text.length === 0 ? 0 : Math.ceil(text.length / 3.5)),
};

const registeredTokenizers: LocalTokenizer[] = [];

export function registerLocalTokenizer(tokenizer: LocalTokenizer): void {
  const idx = registeredTokenizers.findIndex((t) => t.name === tokenizer.name);
  if (idx >= 0) {
    registeredTokenizers[idx] = tokenizer;
  } else {
    registeredTokenizers.push(tokenizer);
  }
}

export function clearLocalTokenizers(): void {
  registeredTokenizers.length = 0;
}

export function resolveTokenizer(modelId?: string): LocalTokenizer {
  const target = (modelId || '').trim();
  if (target) {
    for (const tok of registeredTokenizers) {
      if (tok.modelPatterns.some((re) => re.test(target))) {
        return tok;
      }
    }
  }
  return DEFAULT_ESTIMATOR;
}

export function evaluateTokenBudget(
  totalTokens: number,
  options?: {
    budgetLimit?: number;
    verified?: boolean;
    strict?: boolean;
  },
): TokenBudgetEvaluation {
  const budgetLimit = options?.budgetLimit ?? COLD_START_BUDGET_LIMIT;
  const verified = Boolean(options?.verified);
  const strict = Boolean(options?.strict);
  const countingMethod: 'measured' | 'estimated' = verified ? 'measured' : 'estimated';

  // Strict inequality: 1399 passes, 1400 fails.
  const withinBudget = Number.isFinite(totalTokens) && totalTokens >= 0 && totalTokens < budgetLimit;
  const strictVerified = verified && withinBudget;

  let status: TokenBudgetEvaluation['status'];
  if (!withinBudget) {
    status = 'over_budget';
  } else if (verified) {
    status = 'verified_pass';
  } else if (strict) {
    status = 'unverified_estimate';
  } else {
    status = 'estimated_pass';
  }

  return {
    totalTokens,
    budgetLimit,
    withinBudget,
    strictVerified,
    countingMethod,
    status,
  };
}

export function extractFixedOpenAiInput(payload: Record<string, unknown>): {
  systemSerialized: string;
  toolsSerialized: string;
  toolNames: string[];
} {
  const rawMessages = Array.isArray(payload.messages)
    ? (payload.messages as Array<Record<string, unknown>>)
    : [];
  const systemMessages = rawMessages.filter((m) => m && m.role === 'system');
  const rawTools = Array.isArray(payload.tools) ? payload.tools : [];
  const toolNames = rawTools
    .map((t) => {
      if (!t || typeof t !== 'object') return '';
      const obj = t as Record<string, unknown>;
      if (obj.function && typeof obj.function === 'object') {
        return String((obj.function as Record<string, unknown>).name ?? '');
      }
      return String(obj.name ?? '');
    })
    .filter(Boolean);

  return {
    systemSerialized: JSON.stringify(systemMessages),
    toolsSerialized: JSON.stringify(rawTools),
    toolNames,
  };
}

export function extractFixedAnthropicInput(payload: Record<string, unknown>): {
  systemSerialized: string;
  toolsSerialized: string;
  toolNames: string[];
} {
  const systemBlocks = payload.system ?? [];
  const rawTools = Array.isArray(payload.tools) ? payload.tools : [];
  const toolNames = rawTools
    .map((t) => {
      if (!t || typeof t !== 'object') return '';
      return String((t as Record<string, unknown>).name ?? '');
    })
    .filter(Boolean);

  return {
    systemSerialized: JSON.stringify(systemBlocks),
    toolsSerialized: JSON.stringify(rawTools),
    toolNames,
  };
}

export function auditProviderFixedInput(
  format: 'openai' | 'anthropic',
  payload: Record<string, unknown>,
  options?: {
    modelId?: string;
    strict?: boolean;
    budgetLimit?: number;
    tokenizer?: LocalTokenizer;
  },
): ProviderFixedAudit {
  const extracted =
    format === 'anthropic'
      ? extractFixedAnthropicInput(payload)
      : extractFixedOpenAiInput(payload);

  const tokenizer = options?.tokenizer ?? resolveTokenizer(options?.modelId);
  const systemBytes = Buffer.byteLength(extracted.systemSerialized, 'utf8');
  const toolsBytes = Buffer.byteLength(extracted.toolsSerialized, 'utf8');
  const systemTokens = tokenizer.countTokens(extracted.systemSerialized);
  const toolsTokens = tokenizer.countTokens(extracted.toolsSerialized);
  const totalTokens = systemTokens + toolsTokens;

  const evalResult = evaluateTokenBudget(totalTokens, {
    budgetLimit: options?.budgetLimit ?? COLD_START_BUDGET_LIMIT,
    verified: tokenizer.verified,
    strict: options?.strict,
  });

  const payloadHash = crypto
    .createHash('sha256')
    .update(`${format}|${COLD_START_TEMPLATE_VERSION}|`)
    .update(extracted.systemSerialized)
    .update('|')
    .update(extracted.toolsSerialized)
    .digest('hex');

  return {
    format,
    templateVersion: COLD_START_TEMPLATE_VERSION,
    payloadHash,
    systemBytes,
    toolsBytes,
    systemTokens,
    toolsTokens,
    totalTokens,
    toolCount: extracted.toolNames.length,
    toolNames: extracted.toolNames,
    countingMethod: evalResult.countingMethod,
    tokenizerName: tokenizer.name,
    verified: tokenizer.verified,
    withinBudget: evalResult.withinBudget,
    strictVerified: evalResult.strictVerified,
    status: evalResult.status,
  };
}

export function buildColdStartAudit(
  baseSystemPrompt: string,
  coldTools: ToolDefinition[],
  options?: {
    modelId?: string;
    strict?: boolean;
    budgetLimit?: number;
    tokenizer?: LocalTokenizer;
  },
): ColdStartBreakdown {
  const budgetLimit = options?.budgetLimit ?? COLD_START_BUDGET_LIMIT;
  const dummyMessages: ChatMessagePayload[] = [
    { role: 'system', content: baseSystemPrompt },
    { role: 'user', content: '' },
  ];

  const openAiFormattedTools = coldTools.map((t) => formatOpenAiTool(t));
  const openAiPayload = buildOpenAiPayload(
    { messages: dummyMessages, tools: coldTools, stream: true },
    options?.modelId || 'cold-start-audit',
    true,
    openAiFormattedTools,
  );
  const anthropicPayload = buildAnthropicPayload(
    { messages: dummyMessages, tools: coldTools, stream: true },
    options?.modelId || 'cold-start-audit',
    true,
  );

  const openaiAudit = auditProviderFixedInput('openai', openAiPayload, {
    ...options,
    budgetLimit,
  });
  const anthropicAudit = auditProviderFixedInput('anthropic', anthropicPayload, {
    ...options,
    budgetLimit,
  });

  // Report conservative upper-bound across both wire formats so neither provider can silently exceed budget
  const worst =
    anthropicAudit.totalTokens >= openaiAudit.totalTokens ? anthropicAudit : openaiAudit;

  return {
    systemPromptTokens: worst.systemTokens,
    coreToolsTokens: worst.toolsTokens,
    totalTokens: worst.totalTokens,
    lazyToolsTokens: 0,
    budgetLimit,
    withinBudget: openaiAudit.withinBudget && anthropicAudit.withinBudget,
    countingMethod: worst.countingMethod,
    tokenizerName: worst.tokenizerName,
    templateVersion: COLD_START_TEMPLATE_VERSION,
    strictVerified: openaiAudit.strictVerified && anthropicAudit.strictVerified,
    providers: {
      openai: openaiAudit,
      anthropic: anthropicAudit,
    },
  };
}

export function auditTurnContextBreakdown(input: {
  coldStart: ColdStartBreakdown;
  activeTools: ToolDefinition[];
  coldToolNames: ReadonlySet<string>;
  messages: ChatMessagePayload[];
  modelId?: string;
  measuredPromptTokens?: number;
}): TurnContextAudit {
  const tokenizer = resolveTokenizer(input.modelId);
  const activatedTools = input.activeTools.filter((t) => !input.coldToolNames.has(t.name));
  const activatedToolsTokens =
    activatedTools.length > 0 ? tokenizer.countTokens(JSON.stringify(activatedTools)) : 0;

  let userInputTokens = 0;
  let historyTokens = 0;
  let materialsTokens = 0;

  const nonSystem = input.messages.filter((m) => m.role !== 'system');
  const lastUserIdx = [...nonSystem].reverse().findIndex((m) => m.role === 'user');
  const actualLastUserIdx = lastUserIdx === -1 ? -1 : nonSystem.length - 1 - lastUserIdx;

  nonSystem.forEach((msg, idx) => {
    const serialized =
      typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '');
    const tok = tokenizer.countTokens(serialized);
    if (msg.role === 'tool') {
      materialsTokens += tok;
    } else if (idx === actualLastUserIdx) {
      userInputTokens += tok;
    } else {
      historyTokens += tok;
    }
  });

  const fixedTokens = input.coldStart.totalTokens;
  const totalEstimatedTokens =
    fixedTokens + activatedToolsTokens + userInputTokens + historyTokens + materialsTokens;
  const hasMeasured =
    typeof input.measuredPromptTokens === 'number' && input.measuredPromptTokens > 0;

  return {
    fixedTokens,
    activatedToolsTokens,
    userInputTokens,
    historyTokens,
    materialsTokens,
    totalEstimatedTokens,
    ...(hasMeasured ? { measuredPromptTokens: input.measuredPromptTokens } : {}),
    countingMethod: hasMeasured ? 'measured' : 'estimated',
    tokenizerName: hasMeasured ? 'provider-usage' : tokenizer.name,
    activatedToolNames: activatedTools.map((t) => t.name),
  };
}
