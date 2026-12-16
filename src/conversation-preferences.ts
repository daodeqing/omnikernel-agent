import { parseSpeed } from './inference-speed.js';
import type { AppSettings, ConversationPreferences, GatewayEndpoint, ReasoningEffort } from './types.js';

export const defaultConversation: Readonly<ConversationPreferences> = {
  style: 'default', instructions: '', instructionsEnabled: true, reasoningEffort: 'default',
  maxOutputTokens: 4096, compactAtTokens: 76_800, busySendMode: 'inject',
  reviewAgentChanges: false, memoryTools: true, sideQuestionContext: true,
  swarmConcurrency: 2, swarmTurns: 6,
  plannerEffort: 'inherit', executorEffort: 'inherit', warmth: 'default', enthusiasm: 'default',
  speed: { mode: 'auto' }, persistent: false, reasoningSummary: 'off', emoji: 'default', headings: 'default', visualAnswers: 'default', verbosity: 'default',
};

export const preferenceLimits = {
  instructions: 1500,
  swarmConcurrency: [1, 2],
  swarmTurns: [1, 6],
  maxOutputTokens: [64, 32_768],
  compactAtTokens: [2048, 1_000_000],
} as const;

export function parseConversation(raw: unknown, previous = defaultConversation): ConversationPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid conversation settings');
  const next = { ...previous };
  for (const [field, value] of Object.entries(raw)) {
    let valid = false;
    switch (field) {
      case 'style': valid = ['default', 'concise', 'stepByStep', 'technical'].includes(value); break;
      case 'plannerEffort':
      case 'executorEffort': valid = value === 'inherit' || isEffort(value); break;
      case 'speed': next.speed = parseSpeed(value); continue;
      case 'reasoningSummary': valid = value === 'off' || value === 'auto'; break;
      case 'reasoningEffort': valid = isEffort(value); break;
      case 'warmth':
      case 'enthusiasm':
      case 'emoji':
      case 'headings':
      case 'visualAnswers':
      case 'verbosity': valid = ['less', 'default', 'more'].includes(value); break;
      case 'busySendMode': valid = value === 'inject' || value === 'queue'; break;
      case 'instructions': valid = typeof value === 'string' && value.length <= preferenceLimits.instructions; break;
      case 'persistent':
      case 'instructionsEnabled':
      case 'sideQuestionContext':
      case 'reviewAgentChanges':
      case 'memoryTools': valid = typeof value === 'boolean'; break;
      case 'swarmConcurrency':
      case 'swarmTurns':
      case 'maxOutputTokens':
      case 'compactAtTokens': {
        const [min, max] = preferenceLimits[field];
        valid = Number.isInteger(value) && value >= min && value <= max;
        break;
      }
    }
    if (!valid) throw new Error('Invalid conversation preference: ' + field);
    Object.assign(next, { [field]: value });
  }
  return next;
}

export function conversationPreferences(saved?: Partial<ConversationPreferences>): ConversationPreferences {
  return { ...defaultConversation, ...saved };
}

export function conversationGuidance(prefs: ConversationPreferences, broadcasting = false): string {
  const style = {
    default: '',
    concise: 'Lead with the answer. Keep supporting details brief.',
    stepByStep: 'Explain the answer in clear, ordered steps with a concrete example when useful.',
    technical: 'Use precise technical terminology. State assumptions and how to verify the result.',
  }[prefs.style];
  const personal = !broadcasting && prefs.instructionsEnabled ? prefs.instructions.trim() : '';
  const adjust = (key: 'warmth' | 'enthusiasm' | 'emoji' | 'headings' | 'visualAnswers' | 'verbosity',
    less: string, more: string) => prefs[key] === 'more' ? more : prefs[key] === 'less' ? less : '';
  return [style,
    adjust('warmth', 'Use a neutral tone.', 'Use a warm, friendly tone.'),
    adjust('enthusiasm', 'Use a restrained tone.', 'Show enthusiasm when appropriate.'),
    adjust('emoji', 'Avoid emoji.', 'Include emoji where appropriate.'),
    adjust('headings', 'Prefer short paragraphs over lists.', 'Use headings and lists to organize longer replies.'),
    adjust('visualAnswers', 'Prefer plain text explanations.', 'Use tables or diagrams when they improve clarity.'),
    adjust('verbosity', 'Give the essentials only.', 'Give a detailed answer with examples and verification steps.'),
    personal].filter(Boolean).join('\n');
}

const standard = ['low', 'medium', 'high'] as const;
const extended = [...standard, 'xhigh'] as const;
const full = [...extended, 'max'] as const;
export const effortLevels: readonly ReasoningEffort[] = ['none', 'minimal', ...full];
export function isEffort(value: unknown): value is ReasoningEffort {
  return value === 'default' || effortLevels.some((level) => level === value);
}

const baseModel = (id: string) => id.trim().toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '');

/** Use published capabilities, including the distinction between none, minimal and omission. */
export function availableEfforts(model: string): readonly ReasoningEffort[] {
  const id = baseModel(model);
  if (/^gpt-6\.(?:3-astra|2-(?:astra|sol))$/.test(id)) return full;
  if (/^gpt-(?:6\.1-terra|6-luna|5\.6(?:-sol)?)$/.test(id)) return ['none', ...full];
  if (/^gpt-5\.(?:5|4(?:-mini|-nano)?|2)$/.test(id)) return ['none', ...extended];
  if (/^gpt-5\.(?:[23]-codex|1-codex-max)$/.test(id)) return extended;
  if (id === 'gpt-5.1') return ['none', ...standard];
  if (/^gpt-5(?:-mini|-nano)?$/.test(id)) return ['minimal', ...standard];
  if (/^(?:o1|o3(?:-mini)?|o4-mini|gpt-5(?:\.1)?-codex(?:-mini)?)$/.test(id)) return standard;
  return [];
}

/** The official endpoint selects Responses for GPT-6. Proxies must opt in explicitly. */
export function supportsPersistent(gateway: GatewayEndpoint | undefined, model: string) {
  return !!gateway?.enabled && baseModel(model) === 'gpt-6.3-astra' &&
    (gateway.protocol === 'responses' || (gateway.baseUrl === 'https://api.openai.com/v1' &&
      (!gateway.protocol || gateway.protocol === 'openai')));
}

export function supportsReasoningEffort(model: string, level?: ReasoningEffort): boolean {
  const levels = availableEfforts(model);
  return level ? levels.includes(level) : levels.length > 0;
}

export function chatEfforts(settings: Pick<AppSettings, 'modelRouting' | 'gateways'>, override?: string | null) {
  const route = settings.modelRouting.chat;
  const model = override || route.modelId;
  const prefix = settings.gateways.find((entry) => model.startsWith(entry.id + '/'));
  const provider = prefix ?? settings.gateways.find((item) => item.id === route.gatewayId);
  if (provider?.protocol === 'anthropic' || provider?.enabled === false ||
    (!provider?.protocol && provider?.baseUrl.includes('anthropic.com'))) return [];
  return availableEfforts(prefix ? model.slice(prefix.id.length + 1) : model);
}
