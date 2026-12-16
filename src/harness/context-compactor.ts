import { type ChatMessagePayload, extractMessageText } from '../providers/provider-types.js';

export interface CompactionOptions {
  maxContextTokens?: number;
  thresholdRatio?: number;
  keepRecent?: number;
  toolOutputFoldChars?: number;
}

export interface CompactionResult {
  messages: ChatMessagePayload[];
  compacted: boolean;
  foldedToolCount: number;
  droppedTurnsCount: number;
  beforeTokens: number;
  afterTokens: number;
}

function estimateSingleMessageTokens(msg: ChatMessagePayload): number {
  let chars = extractMessageText(msg.content).length + 12;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      chars += (tc.function?.name?.length ?? 0) + (tc.function?.arguments?.length ?? 0) + 20;
    }
  }
  return Math.max(1, Math.ceil(chars / 3.5));
}

export function estimateMessagesTokens(messages: ChatMessagePayload[]): number {
  return messages.reduce((sum, msg) => sum + estimateSingleMessageTokens(msg), 0);
}

function foldLongToolText(raw: string): string {
  const head = raw.slice(0, 600);
  const tail = raw.slice(-300);
  const skipped = Math.max(0, raw.length - head.length - tail.length);
  return `${head}\n...[compacted ${skipped} chars]...\n${tail}`;
}

export function compactChatMessages(
  messages: ChatMessagePayload[],
  options: CompactionOptions = {},
): CompactionResult {
  const maxContextTokens = options.maxContextTokens ?? 96_000;
  const thresholdRatio = options.thresholdRatio ?? 0.8;
  const keepRecent = Math.max(2, options.keepRecent ?? 6);
  const toolOutputFoldChars = options.toolOutputFoldChars ?? 2000;
  const budgetTokens = Math.floor(maxContextTokens * thresholdRatio);

  const beforeTokens = estimateMessagesTokens(messages);
  let working = messages.map((m) => ({ ...m }));
  let foldedToolCount = 0;

  // Stage 1: Fold verbose historical tool outputs outside recent window
  const recentThresholdIdx = Math.max(1, working.length - keepRecent);
  for (let i = 0; i < recentThresholdIdx; i += 1) {
    const msg = working[i];
    if (msg.role !== 'tool') continue;
    const text = typeof msg.content === 'string' ? msg.content : extractMessageText(msg.content);
    if (text.length > toolOutputFoldChars) {
      const shorter = foldLongToolText(text);
      if (shorter.length >= text.length) continue;
      working[i] = {
        ...msg,
        content: shorter,
      };
      foldedToolCount += 1;
    }
  }

  const afterStage1 = estimateMessagesTokens(working);
  if (afterStage1 <= budgetTokens || working.length <= keepRecent + 2) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: afterStage1,
    };
  }

  // Stage 2: Compact middle turns on safe user boundaries without orphaning tool_calls -> tool pairs
  const systemMsgs = working.filter((m) => m.role === 'system');
  const convMsgs = working.filter((m) => m.role !== 'system');
  if (convMsgs.length <= keepRecent + 1) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: afterStage1,
    };
  }

  // Safe cut points are indices of `user` messages (never splitting assistant(tool_calls) from its tools)
  const safeUserIndices: number[] = [];
  for (let i = 1; i < convMsgs.length; i += 1) {
    if (convMsgs[i].role === 'user') {
      safeUserIndices.push(i);
    }
  }

  // Prefer keeping the first user turn intact if possible, compacting from turn 1..cutIdx
  const startPreserveIdx = convMsgs[0]?.role === 'user' ? 1 : 0;
  let chosenCut = -1;

  for (let idx = safeUserIndices.length - 1; idx >= 0; idx -= 1) {
    const candidateCut = safeUserIndices[idx];
    if (candidateCut <= startPreserveIdx) continue;
    const tailCount = convMsgs.length - candidateCut;
    if (tailCount < Math.min(keepRecent, convMsgs.length - startPreserveIdx)) continue;

    // Test token size if we drop [startPreserveIdx .. candidateCut)
    const testCandidate: ChatMessagePayload[] = [
      ...systemMsgs,
      ...convMsgs.slice(0, startPreserveIdx),
      {
        role: 'user',
        content: '[Compacted Context Summary] placeholder',
      },
      ...convMsgs.slice(candidateCut),
    ];
    if (estimateMessagesTokens(testCandidate) <= budgetTokens || chosenCut === -1) {
      chosenCut = candidateCut;
      if (estimateMessagesTokens(testCandidate) <= budgetTokens) {
        // Keep earliest cut that fits under budget to retain maximum context
        continue;
      }
      break;
    }
  }

  if (chosenCut <= startPreserveIdx) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: afterStage1,
    };
  }

  const removed = convMsgs.slice(startPreserveIdx, chosenCut);
  const droppedTurnsCount = removed.length;
  const userTopics = removed
    .filter((m) => m.role === 'user')
    .map((m) => extractMessageText(m.content).split(/\r?\n/)[0]?.trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 6);
  const toolNamesUsed = Array.from(
    new Set(
      removed
        .flatMap((m) => (Array.isArray(m.tool_calls) ? m.tool_calls.map((tc) => tc.function.name) : [])),
    ),
  ).slice(0, 8);
  const lastAssistantNote = [...removed]
    .reverse()
    .find((m) => m.role === 'assistant' && extractMessageText(m.content).trim().length > 0);

  const summaryLines = [
    `[Compacted Context Summary: ${droppedTurnsCount} earlier message(s) folded to stay within context window]`,
    ...(userTopics.length > 0 ? [`- Earlier requests: ${userTopics.join(' | ')}`] : []),
    ...(toolNamesUsed.length > 0 ? [`- Tools executed: ${toolNamesUsed.join(', ')}`] : []),
    ...(lastAssistantNote
      ? [
          `- Last summarized outcome: ${extractMessageText(lastAssistantNote.content)
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 220)}`,
        ]
      : []),
  ];

  const finalMessages: ChatMessagePayload[] = [
    ...systemMsgs,
    ...convMsgs.slice(0, startPreserveIdx),
    {
      role: 'user',
      content: summaryLines.join('\n'),
    },
    ...convMsgs.slice(chosenCut),
  ];

  const afterTokens = estimateMessagesTokens(finalMessages);
  if (afterTokens >= afterStage1) {
    return {
      messages: working, compacted: foldedToolCount > 0, foldedToolCount,
      droppedTurnsCount: 0, beforeTokens, afterTokens: afterStage1,
    };
  }
  return {
    messages: finalMessages,
    compacted: foldedToolCount > 0 || droppedTurnsCount > 0,
    foldedToolCount,
    droppedTurnsCount,
    beforeTokens,
    afterTokens,
  };
}
