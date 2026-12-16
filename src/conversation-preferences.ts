import type { ConversationPreferences } from './types.js';

export const defaultConversation: Readonly<ConversationPreferences> = {
  style: 'default', instructions: '', instructionsEnabled: true, reasoningEffort: 'default',
  maxOutputTokens: 4096, compactAtTokens: 76_800, busySendMode: 'inject',
  reviewAgentChanges: false, memoryTools: true, sideQuestionContext: true,
  swarmConcurrency: 2, swarmTurns: 6,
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
      case 'reasoningEffort': valid = ['default', 'low', 'medium', 'high'].includes(value); break;
      case 'busySendMode': valid = value === 'inject' || value === 'queue'; break;
      case 'instructions': valid = typeof value === 'string' && value.length <= preferenceLimits.instructions; break;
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
  return [style, personal].filter(Boolean).join('\n');
}

export function supportsReasoningEffort(model: string): boolean {
  return /^(?:o(?:1|3|4)(?:-mini)?|gpt-5(?:\.\d+)?(?:-mini|-nano)?|gpt-6(?:\.\d+)?-(?:astra|sol|terra|luna))(?:-\d{4}-\d{2}-\d{2})?$/i.test(model);
}
