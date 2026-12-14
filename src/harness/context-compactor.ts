import {
  type ChatContentPart,
  type ChatMessagePayload,
  extractMessageText,
} from '../providers/provider-types.js';
import type { MessageRecord, ToolCall } from '../types.js';

export interface CompactionOptions {
  maxContextTokens?: number;
  thresholdRatio?: number;
  keepRecentTokens?: number;
  keepRecentMessages?: number;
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

export interface FileOpSummary {
  readFiles: string[];
  modifiedFiles: string[];
}

export interface RecordCutPlan {
  dropped: MessageRecord[];
  kept: MessageRecord[];
  firstKeptMessageId: string | null;
  fileOps: FileOpSummary;
}

export function estimateSingleMessageTokens(msg: ChatMessagePayload): number {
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

export function estimateRecordTokens(record: MessageRecord): number {
  let chars = (record.content?.length ?? 0) + 12;
  if (record.tool_calls_json) {
    chars += record.tool_calls_json.length + 16;
  }
  return Math.max(1, Math.ceil(chars / 3.5));
}

function foldLongToolText(raw: string, headChars = 600, tailChars = 300): string {
  if (raw.length <= headChars + tailChars + 64) {
    return raw;
  }
  const head = raw.slice(0, headChars);
  const tail = raw.slice(-tailChars);
  const skipped = Math.max(0, raw.length - head.length - tail.length);
  return `${head}\n...[compacted ${skipped} chars]...\n${tail}`;
}

function mergeContent(
  first: string | ChatContentPart[] | null | undefined,
  second: string | ChatContentPart[] | null | undefined,
): string | ChatContentPart[] {
  if (!first) return second ?? '';
  if (!second) return first;
  if (typeof first === 'string' && typeof second === 'string') {
    return `${first}\n\n${second}`;
  }
  const toParts = (c: string | ChatContentPart[]): ChatContentPart[] =>
    typeof c === 'string' ? (c ? [{ type: 'text', text: c }] : []) : [...c];
  return [...toParts(first), { type: 'text', text: '\n\n' }, ...toParts(second)];
}

/**
 * Enforce strict provider role alternation (user / assistant / tool pairs):
 * - Drops orphaned `tool` messages whose `tool_call_id` has no matching preceding `assistant.tool_calls`.
 * - Merges consecutive `user` messages into a single `user` message (eliminating HTTP 400 on
 *   DeepSeek Reasoner, Mistral, vLLM, and Anthropic).
 * - Merges consecutive plain `assistant` messages (no tool_calls).
 */
export function normalizeRoleAlternation(messages: ChatMessagePayload[]): ChatMessagePayload[] {
  const systemMsgs: ChatMessagePayload[] = [];
  const convOut: ChatMessagePayload[] = [];
  const knownToolCallIds = new Set<string>();

  for (const raw of messages) {
    if (raw.role === 'system') {
      systemMsgs.push({ ...raw });
      continue;
    }

    if (raw.role === 'tool') {
      const id = raw.tool_call_id || '';
      if (!id || !knownToolCallIds.has(id)) {
        // Never send orphaned tool results that precede their assistant(tool_calls)
        continue;
      }
      convOut.push({ ...raw });
      continue;
    }

    if (raw.role === 'assistant') {
      if (Array.isArray(raw.tool_calls) && raw.tool_calls.length > 0) {
        for (const tc of raw.tool_calls) {
          if (tc.id) knownToolCallIds.add(tc.id);
        }
        convOut.push({ ...raw });
        continue;
      }
      const prev = convOut[convOut.length - 1];
      if (prev && prev.role === 'assistant' && (!prev.tool_calls || prev.tool_calls.length === 0)) {
        prev.content = mergeContent(prev.content, raw.content);
        continue;
      }
      convOut.push({ ...raw });
      continue;
    }

    if (raw.role === 'user') {
      const prev = convOut[convOut.length - 1];
      if (prev && prev.role === 'user') {
        prev.content = mergeContent(prev.content, raw.content);
        continue;
      }
      convOut.push({ ...raw });
    }
  }

  return [...systemMsgs, ...convOut];
}

/**
 * Extract read/modified file sets from MessageRecord tool_calls (modeled on earendil-works/pi).
 */
export function extractFileOpsFromRecords(records: MessageRecord[]): FileOpSummary {
  const readSet = new Set<string>();
  const modifiedSet = new Set<string>();

  for (const rec of records) {
    if (rec.role === 'compaction' && rec.meta_json) {
      try {
        const meta = JSON.parse(rec.meta_json) as {
          readFiles?: unknown[];
          modifiedFiles?: unknown[];
        };
        if (Array.isArray(meta.readFiles)) {
          for (const f of meta.readFiles) if (typeof f === 'string') readSet.add(f);
        }
        if (Array.isArray(meta.modifiedFiles)) {
          for (const f of meta.modifiedFiles) if (typeof f === 'string') modifiedSet.add(f);
        }
      } catch {
        // ignore malformed meta_json
      }
    }

    if (rec.role !== 'assistant' || !rec.tool_calls_json) continue;
    try {
      const calls = JSON.parse(rec.tool_calls_json) as ToolCall[];
      if (!Array.isArray(calls)) continue;
      for (const tc of calls) {
        const target =
          tc.arguments && typeof tc.arguments.path === 'string' ? tc.arguments.path.trim() : '';
        if (!target) continue;
        if (tc.name === 'read_file') readSet.add(target);
        if (tc.name === 'write_file' || tc.name === 'edit_file') modifiedSet.add(target);
      }
    } catch {
      // ignore malformed tool_calls_json
    }
  }

  for (const f of modifiedSet) {
    readSet.delete(f);
  }
  return {
    readFiles: [...readSet].slice(0, 30),
    modifiedFiles: [...modifiedSet].slice(0, 30),
  };
}

/**
 * Plan a persistent tree compaction cut on MessageRecord[] (modeled on earendil-works/pi findCutPoint).
 * Can cut at `user` OR `assistant` boundaries (NEVER at `tool`), so single-turn 15-tool loops
 * compact cleanly without leaving orphaned tool results.
 */
export function planRecordCompactionCut(
  chain: MessageRecord[],
  options: { keepRecentTokens?: number; minKeepMessages?: number } = {},
): RecordCutPlan {
  const keepRecentTokens = options.keepRecentTokens ?? 4_000;
  const minKeepMessages = Math.max(1, options.minKeepMessages ?? 2);

  // Filter out decorative system_note nodes when searching cut boundaries
  const contextRecords = chain.filter(
    (m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'plan' || m.role === 'compaction',
  );

  if (contextRecords.length <= minKeepMessages) {
    return {
      dropped: [],
      kept: contextRecords,
      firstKeptMessageId: contextRecords[0]?.id ?? null,
      fileOps: extractFileOpsFromRecords(contextRecords),
    };
  }

  // Valid cut points: user, assistant, or plan (never `tool`, never `compaction`)
  const validCutIndices: number[] = [];
  for (let i = 1; i < contextRecords.length; i += 1) {
    const role = contextRecords[i].role;
    if (role === 'user' || role === 'assistant' || role === 'plan') {
      validCutIndices.push(i);
    }
  }

  if (validCutIndices.length === 0) {
    return {
      dropped: [],
      kept: contextRecords,
      firstKeptMessageId: contextRecords[0]?.id ?? null,
      fileOps: extractFileOpsFromRecords(contextRecords),
    };
  }

  // Walk backwards accumulating tokens until we exceed keepRecentTokens
  let accumulated = 0;
  let cutIdx = validCutIndices[validCutIndices.length - 1];

  for (let i = contextRecords.length - 1; i >= 0; i -= 1) {
    accumulated += estimateRecordTokens(contextRecords[i]);
    const keptCount = contextRecords.length - i;
    if (accumulated >= keepRecentTokens && keptCount >= minKeepMessages) {
      // Pick closest valid cut point at or after i (preferring user boundary if close)
      const exactOrAfter = validCutIndices.find((c) => c >= i);
      if (exactOrAfter !== undefined) {
        cutIdx = exactOrAfter;
      }
      break;
    }
  }

  // If cutIdx ended up at 0 (unlikely since validCutIndices starts at >= 1), drop at least prefix
  const dropped = contextRecords.slice(0, cutIdx);
  const kept = contextRecords.slice(cutIdx);

  return {
    dropped,
    kept,
    firstKeptMessageId: kept[0]?.id ?? null,
    fileOps: extractFileOpsFromRecords(dropped),
  };
}

export const COMPACTION_SYSTEM_PROMPT = `You are a technical context-compaction assistant.
Summarize the conversation excerpt into a concise, high-signal checkpoint that another coding agent can seamlessly continue from.
Do NOT invent facts. Preserve exact file paths, function/symbol names, error messages, and user constraints.`;

export function buildCompactionSummaryPrompt(
  dropped: MessageRecord[],
  fileOps: FileOpSummary,
  previousSummary?: string,
): string {
  const transcript = dropped
    .map((m) => {
      const header = m.role.toUpperCase();
      let body = m.content || '';
      if (m.role === 'tool' && body.length > 1200) {
        body = foldLongToolText(body, 600, 300);
      } else if (body.length > 2400) {
        body = `${body.slice(0, 2000)}\n...[truncated]...`;
      }
      if (m.tool_calls_json) {
        try {
          const calls = JSON.parse(m.tool_calls_json) as ToolCall[];
          if (Array.isArray(calls) && calls.length > 0) {
            const callSummary = calls
              .map((c) => `${c.name}(${JSON.stringify(c.arguments ?? {}).slice(0, 160)})`)
              .join(', ');
            body = body ? `${body}\n[Tool calls: ${callSummary}]` : `[Tool calls: ${callSummary}]`;
          }
        } catch {
          // ignore
        }
      }
      return `[${header}]\n${body}`;
    })
    .join('\n\n');

  const filesSection = [
    ...(fileOps.readFiles.length > 0 ? [`Read files: ${fileOps.readFiles.join(', ')}`] : []),
    ...(fileOps.modifiedFiles.length > 0 ? [`Modified files: ${fileOps.modifiedFiles.join(', ')}`] : []),
  ].join('\n');

  return [
    previousSummary ? `<previous_summary>\n${previousSummary}\n</previous_summary>\n` : '',
    `<conversation_excerpt>\n${transcript}\n</conversation_excerpt>\n`,
    filesSection ? `<tracked_files>\n${filesSection}\n</tracked_files>\n` : '',
    `Produce a structured checkpoint using EXACTLY these sections:
## Goal
## Constraints & Preferences
## Progress (Done / In Progress)
## Key Decisions & Exact Symbols/Errors
## Next Steps`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildFallbackCompactionSummary(
  dropped: MessageRecord[],
  fileOps: FileOpSummary,
): string {
  const userTopics = dropped
    .filter((m) => m.role === 'user')
    .map((m) => m.content.split(/\r?\n/)[0]?.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 8);

  const toolNames = Array.from(
    new Set(
      dropped.flatMap((m) => {
        if (!m.tool_calls_json) return [];
        try {
          const parsed = JSON.parse(m.tool_calls_json) as ToolCall[];
          return Array.isArray(parsed) ? parsed.map((c) => c.name) : [];
        } catch {
          return [];
        }
      }),
    ),
  ).slice(0, 10);

  const lastAssistant = [...dropped]
    .reverse()
    .find((m) => m.role === 'assistant' && m.content.trim().length > 0);

  return [
    `## Compaction Checkpoint (${dropped.length} earlier message(s) folded)`,
    ...(userTopics.length > 0 ? [`- User requests: ${userTopics.join(' | ')}`] : []),
    ...(toolNames.length > 0 ? [`- Tools executed: ${toolNames.join(', ')}`] : []),
    ...(fileOps.readFiles.length > 0 ? [`- Read files: ${fileOps.readFiles.join(', ')}`] : []),
    ...(fileOps.modifiedFiles.length > 0 ? [`- Modified files: ${fileOps.modifiedFiles.join(', ')}`] : []),
    ...(lastAssistant
      ? [`- Latest assistant state: ${lastAssistant.content.trim().replace(/\s+/g, ' ').slice(0, 320)}`]
      : []),
  ].join('\n');
}

/**
 * Automatic in-flight context window guard before dispatching a provider request.
 * Handles BOTH multi-turn histories AND single-turn 15+ tool-call loops,
 * and ALWAYS outputs strictly alternating roles via `normalizeRoleAlternation`.
 */
export function compactChatMessages(
  rawMessages: ChatMessagePayload[],
  options: CompactionOptions = {},
): CompactionResult {
  const maxContextTokens = options.maxContextTokens ?? 96_000;
  const thresholdRatio = options.thresholdRatio ?? 0.8;
  const keepRecentMessages = Math.max(2, options.keepRecentMessages ?? 6);
  const keepRecentTokens = options.keepRecentTokens ?? Math.floor(maxContextTokens * 0.25);
  const toolOutputFoldChars = options.toolOutputFoldChars ?? 2000;
  const budgetTokens = Math.floor(maxContextTokens * thresholdRatio);

  const normalizedInput = normalizeRoleAlternation(rawMessages);
  const beforeTokens = estimateMessagesTokens(normalizedInput);
  const working = normalizedInput.map((m) => ({ ...m }));
  let foldedToolCount = 0;

  // Stage 1: Fold verbose historical tool outputs outside recent window
  const recentThresholdIdx = Math.max(1, working.length - keepRecentMessages);
  for (let i = 0; i < recentThresholdIdx; i += 1) {
    const msg = working[i];
    if (msg.role !== 'tool') continue;
    const text = typeof msg.content === 'string' ? msg.content : extractMessageText(msg.content);
    if (text.length > toolOutputFoldChars) {
      working[i] = { ...msg, content: foldLongToolText(text) };
      foldedToolCount += 1;
    }
  }

  let currentTokens = estimateMessagesTokens(working);
  if (currentTokens <= budgetTokens) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: currentTokens,
    };
  }

  // Stage 1b: Even inside recent window, fold extreme single-tool blobs (e.g. 80KB file reads in a 1-turn loop)
  for (let i = recentThresholdIdx; i < working.length && currentTokens > budgetTokens; i += 1) {
    const msg = working[i];
    if (msg.role !== 'tool') continue;
    const text = typeof msg.content === 'string' ? msg.content : extractMessageText(msg.content);
    if (text.length > toolOutputFoldChars * 2) {
      working[i] = { ...msg, content: foldLongToolText(text, 1200, 600) };
      foldedToolCount += 1;
      currentTokens = estimateMessagesTokens(working);
    }
  }

  if (currentTokens <= budgetTokens) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: currentTokens,
    };
  }

  // Stage 2: Cut at safe user OR assistant boundary (never mid-tool-result!), supporting single-turn multi-tool loops
  const systemMsgs = working.filter((m) => m.role === 'system');
  const convMsgs = working.filter((m) => m.role !== 'system');
  if (convMsgs.length <= 2) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: currentTokens,
    };
  }

  const validCutPoints: number[] = [];
  for (let i = 1; i < convMsgs.length; i += 1) {
    if (convMsgs[i].role === 'user' || convMsgs[i].role === 'assistant') {
      validCutPoints.push(i);
    }
  }

  if (validCutPoints.length === 0) {
    return {
      messages: working,
      compacted: foldedToolCount > 0,
      foldedToolCount,
      droppedTurnsCount: 0,
      beforeTokens,
      afterTokens: currentTokens,
    };
  }

  // Pick a cut point keeping ~keepRecentTokens at the tail while fitting within budgetTokens
  let chosenCut = validCutPoints[validCutPoints.length - 1];
  let tailAccum = 0;
  for (let i = convMsgs.length - 1; i >= 1; i -= 1) {
    tailAccum += estimateSingleMessageTokens(convMsgs[i]);
    if (tailAccum >= keepRecentTokens) {
      const candidate = validCutPoints.find((c) => c >= i);
      if (candidate !== undefined) {
        chosenCut = candidate;
      }
      break;
    }
  }

  // If still over budget, advance chosenCut forward to the earliest valid cut point that fits
  for (const candidate of validCutPoints) {
    if (candidate < chosenCut) continue;
    const tailSlice = convMsgs.slice(candidate);
    const est = estimateMessagesTokens([...systemMsgs, { role: 'user', content: '[summary]' }, ...tailSlice]);
    chosenCut = candidate;
    if (est <= budgetTokens) {
      break;
    }
  }

  const removed = convMsgs.slice(0, chosenCut);
  const tail = convMsgs.slice(chosenCut);
  const droppedTurnsCount = removed.length;

  const userTopics = removed
    .filter((m) => m.role === 'user')
    .map((m) => extractMessageText(m.content).split(/\r?\n/)[0]?.trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 6);
  const toolNamesUsed = Array.from(
    new Set(
      removed.flatMap((m) =>
        Array.isArray(m.tool_calls) ? m.tool_calls.map((tc) => tc.function.name) : [],
      ),
    ),
  ).slice(0, 8);
  const lastAssistantNote = [...removed]
    .reverse()
    .find((m) => m.role === 'assistant' && extractMessageText(m.content).trim().length > 0);

  const summaryBlock = [
    `<context_compaction_summary dropped="${droppedTurnsCount}">`,
    ...(userTopics.length > 0 ? [`- Earlier user goal(s): ${userTopics.join(' | ')}`] : []),
    ...(toolNamesUsed.length > 0 ? [`- Tools already run: ${toolNamesUsed.join(', ')}`] : []),
    ...(lastAssistantNote
      ? [
          `- Last summarized state: ${extractMessageText(lastAssistantNote.content)
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 260)}`,
        ]
      : []),
    `</context_compaction_summary>`,
  ].join('\n');

  // Strict alternation: normalizeRoleAlternation merges summaryBlock into tail[0] if tail[0] is user,
  // or keeps it as the leading user anchor if tail[0] is assistant(tool_calls) (split-turn safe!)
  const assembled = normalizeRoleAlternation([
    ...systemMsgs,
    { role: 'user', content: summaryBlock },
    ...tail,
  ]);

  const afterTokens = estimateMessagesTokens(assembled);
  return {
    messages: assembled,
    compacted: foldedToolCount > 0 || droppedTurnsCount > 0,
    foldedToolCount,
    droppedTurnsCount,
    beforeTokens,
    afterTokens,
  };
}
