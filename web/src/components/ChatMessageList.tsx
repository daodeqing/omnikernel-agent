import React, { useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FlaskConical,
  GitFork,
  KeyRound,
  Loader2,
  Paperclip,
  Radar,
  RotateCcw,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CitationRecord,
  ColdStartBreakdown,
  MessageRecord,
  PlanProposal,
  PlanStep,
  SendMode,
  ToolCall,
} from '../../../src/types';
import type { LiveStreamState } from '../hooks/useSessionStream';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { CommandBlock } from './CommandBlock';
import { HomeSuggestions } from './HomeSuggestions';
import { useReadAloud } from './ReadAloud';
import { ChatDisplay, ChatViewport } from './ChatViewport';
import { MemoMarkdown } from './MemoMarkdown';
import { PlanReviewCard } from './PlanReviewCard';

function parseToolCalls(json: string | null): ToolCall[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? (arr as ToolCall[]) : [];
  } catch {
    return [];
  }
}

function summarizeToolTarget(tc: { name: string; arguments: Record<string, unknown> }): string {
  const pathArg = typeof tc.arguments?.path === 'string' ? tc.arguments.path : '';
  const queryArg = typeof tc.arguments?.query === 'string' ? tc.arguments.query : '';
  const titleArg = typeof tc.arguments?.title === 'string' ? tc.arguments.title : '';
  const docArg = typeof tc.arguments?.documentId === 'string' ? tc.arguments.documentId : '';
  const outArg = typeof tc.arguments?.outputId === 'string' ? tc.arguments.outputId : '';
  return pathArg || titleArg || queryArg || docArg || outArg || '';
}

function stoppedRetry(output?: string): string | undefined {
  if (!output?.includes('"RETRY_STOPPED"')) return;
  try {
    const result = JSON.parse(output);
    if (result?.code === 'RETRY_STOPPED' && result.blocked === true && result.ok === false) return result.error;
  } catch {
    // Unstructured tool output.
  }
}

function shortenDisplayPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/\\/g, '/');
  const homeShort = normalized.replace(/^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  if (homeShort.length <= 42) return homeShort;
  const parts = homeShort.split('/').filter(Boolean);
  if (parts.length <= 2) return homeShort;
  return `${parts[0] === '~' ? '~/' : '…/'}${parts.slice(-2).join('/')}`;
}

interface ParsedUserAttachment {
  label: string;
  docId?: string;
}

function parseUserMessageContent(raw: string): { text: string; attachments: ParsedUserAttachment[] } {
  const match = /\n\n\[(?:附件|Attachment):\s*([^\n]+)\]\s*$/.exec(raw);
  if (!match) {
    return { text: raw.replace(/,\s*id=doc_[a-zA-Z0-9_-]+/g, ''), attachments: [] };
  }
  const body = raw.slice(0, match.index);
  const rawList = match[1];
  const items: ParsedUserAttachment[] = [];
  const itemRe = /([^,]+?\(\d+\s*[KMG]?B(?:,\s*id=(doc_[a-zA-Z0-9_-]+))?\))/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(rawList)) !== null) {
    const docId = m[2];
    const label = m[1].replace(/,\s*id=doc_[a-zA-Z0-9_-]+/, '').trim();
    if (label) items.push({ label, docId });
  }
  if (items.length === 0) {
    return { text: raw.replace(/,\s*id=doc_[a-zA-Z0-9_-]+/g, ''), attachments: [] };
  }
  return { text: body, attachments: items };
}

function isRejectedToolOutput(rawOutput?: string): boolean {
  if (!rawOutput) return false;
  return (
    /^Blocked by SafetyGuard\b/i.test(rawOutput) ||
    /\b(?:APPROVAL_REJECTED|HIGH_RISK_APPROVAL_REJECTED|SAFETY_GUARD_DENIED|rejected_zero_execution|patch_rejected)\b/i.test(
      rawOutput,
    ) ||
    /"status"\s*:\s*"(?:rejected|denied)"/i.test(rawOutput) ||
    /\b(?:user rejected|rejected by user|denied by user)\b/i.test(rawOutput)
  );
}

function isOkToolOutput(rawOutput?: string): boolean {
  if (!rawOutput) return true;
  if (isRejectedToolOutput(rawOutput)) return false;
  if (
    /^Error:/i.test(rawOutput) ||
    /^Tool execution failed\b/i.test(rawOutput) ||
    /^Hook blocked\b/i.test(rawOutput) ||
    /^Approval '[^']+' invalid/i.test(rawOutput) ||
    /"ok"\s*:\s*false/.test(rawOutput) ||
    /"blocked"\s*:\s*true/.test(rawOutput)
  ) {
    return false;
  }
  return true;
}

function extractCitationIds(content: string): string[] {
  if (!content) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:\[(?:cite|citation):|#cite:)(cite_[a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      found.push(id);
    }
  }
  return found;
}

function extractSpilledOutputId(output?: string): string | null {
  if (!output) return null;
  const m = /outputId=(out_[a-zA-Z0-9_-]+)/.exec(output);
  return m ? m[1] : null;
}

const CollapsibleToolRow: React.FC<{
  callId: string;
  title: string;
  target: string;
  running?: boolean;
  ok?: boolean;
  rejected?: boolean;
  skipped?: boolean;
  argsJson?: string;
  output?: string;
  activeSpaceId?: string;
  activeSessionId?: string;
}> = ({ callId, title, target, running = false, ok = true, rejected = false, skipped, argsJson, output, activeSpaceId, activeSessionId }) => {
  const { locale, t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [extraOutput, setExtraOutput] = useState<string | null>(null);
  const [extraLoading, setExtraLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const spilledOutputId = extractSpilledOutputId(output);

  const handleFetchTail = async () => {
    if (!spilledOutputId || extraLoading) return;
    setExtraLoading(true);
    try {
      const res = await api.readToolOutput(spilledOutputId, {
        spaceId: activeSpaceId,
        sessionId: activeSessionId,
        tailLines: 40,
      });
      setExtraOutput(
        `[lines ${res.startLine ?? 1}-${res.endLine ?? res.lineCount} / ${res.lineCount}]\n${res.text}`,
      );
    } catch (err) {
      setExtraOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setExtraLoading(false);
    }
  };

  const handleSearchOutput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spilledOutputId || !searchQuery.trim() || extraLoading) return;
    setExtraLoading(true);
    try {
      const res = await api.readToolOutput(spilledOutputId, {
        spaceId: activeSpaceId,
        sessionId: activeSessionId,
        query: searchQuery.trim(),
      });
      setExtraOutput(res.text || '(no matches)');
    } catch (err) {
      setExtraOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setExtraLoading(false);
    }
  };

  return (
    <div data-tool-call-id={callId} className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          )}
          <Wrench className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <span className="font-medium text-[var(--fg-primary)] truncate">{title}</span>
          {target && (
            <span title={target} className="omni-mono text-[11px] text-[var(--fg-muted)] truncate">
              {shortenDisplayPath(target)}
            </span>
          )}
        </span>

        <span className="inline-flex items-center gap-1 text-[11px] shrink-0">
          {running ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" strokeWidth={1.5} />
              <span className="text-[var(--fg-muted)]">{t.chat.toolRunning}</span>
            </>
          ) : skipped ? (
            <span data-testid="retry-skipped" className="text-[var(--status-warn)]">
              {locale === 'en' ? 'Not executed' : '未执行'}
            </span>
          ) : rejected ? (
            <>
              <AlertCircle className="w-3 h-3 text-[var(--status-danger)]" strokeWidth={1.5} />
              <span className="text-[var(--status-danger)]">
                {locale === 'en' ? 'Rejected' : '已拒绝'}
              </span>
            </>
          ) : ok ? (
            <>
              <Check className="w-3 h-3 text-[var(--status-ok)]" strokeWidth={1.5} />
              <span className="text-[var(--status-ok)]">{t.chat.toolDone}</span>
            </>
          ) : (
            <>
              <AlertCircle className="w-3 h-3 text-[var(--status-danger)]" strokeWidth={1.5} />
              <span className="text-[var(--status-danger)]">{t.chat.toolBlocked}</span>
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 text-[11px] omni-mono">
          {argsJson && (
            <pre className="whitespace-pre-wrap break-all text-[var(--fg-muted)] m-0 max-h-40 overflow-y-auto">
              {argsJson}
            </pre>
          )}
          {output && (
            <pre className="whitespace-pre-wrap break-all text-[var(--fg-primary)] m-0 max-h-56 overflow-y-auto border-t border-[var(--border-subtle)] pt-1.5">
              {output}
            </pre>
          )}
          {spilledOutputId && (
            <div className="pt-1.5 border-t border-[var(--border-subtle)] space-y-1.5 font-sans">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={extraLoading}
                  onClick={() => void handleFetchTail()}
                  className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)] text-[11px] cursor-pointer"
                >
                  {t.chat.outputFetchTail}
                </button>
                <form onSubmit={(e) => void handleSearchOutput(e)} className="flex items-center gap-1 flex-1 min-w-[160px]">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                        e.preventDefault();
                      }
                    }}
                    placeholder={t.chat.outputSearchPlaceholder}
                    className="flex-1 min-w-0 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    disabled={extraLoading || !searchQuery.trim()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Search className="w-3 h-3" strokeWidth={1.5} />
                    <span>{t.chat.outputSearchBtn}</span>
                  </button>
                </form>
              </div>
              {extraOutput && (
                <pre className="whitespace-pre-wrap break-all omni-mono text-[11px] text-[var(--fg-primary)] bg-[var(--bg-surface)] rounded-[var(--radius-sm)] p-2 m-0 max-h-56 overflow-y-auto">
                  {extraOutput}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface ChatMessageListProps {
  ancestryChain: MessageRecord[];
  plans: PlanProposal[];
  sessionCitations?: CitationRecord[];
  activeSpaceId?: string;
  activeSessionId?: string;
  sessionLive: LiveStreamState;
  isRunning: boolean;
  waitingForRetry: boolean;
  bootstrapReady: boolean;
  availableModels: string[];
  localPlaygroundEnabled: boolean;
  onboardingBusy: boolean;
  onboardingDismissed: boolean;
  coldStart: ColdStartBreakdown;
  errorBanner: string | null;
  hasRetryAction: boolean;
  inspectorShowingPlan?: boolean;
  onJumpToInspectorPlan?: () => void;
  onOpenCitation?: (citationId: string) => void;
  onDismissError: () => void;
  onRetryLast: () => Promise<void>;
  onDismissOnboarding: () => void;
  onDiscoverGateways: () => Promise<unknown>;
  onOpenSettings: () => void;
  onTogglePlayground: (enabled: boolean) => Promise<void>;
  onForkFromNode: (nodeId: string) => void;
  onAnnotatePlanStep: (planId: string, stepId: string, note: string) => Promise<void>;
  onTogglePlanStepStatus: (
    planId: string,
    stepId: string,
    status: NonNullable<PlanStep['status']>,
  ) => Promise<void>;
  onApprovePlan: (planId: string, mode: 'execute' | 'revise') => Promise<void>;
  onSend: (mode: SendMode, explicitText?: string) => Promise<void>;
  onSuggestion?: (text: string) => void;
  searching: boolean;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  ancestryChain,
  plans,
  sessionCitations = [],
  activeSpaceId,
  activeSessionId,
  sessionLive,
  isRunning,
  waitingForRetry,
  bootstrapReady,
  availableModels,
  localPlaygroundEnabled,
  onboardingBusy,
  onboardingDismissed,
  errorBanner,
  hasRetryAction,
  inspectorShowingPlan = false,
  onJumpToInspectorPlan,
  onOpenCitation,
  onDismissError,
  onRetryLast,
  onDismissOnboarding,
  onDiscoverGateways,
  onOpenSettings,
  onTogglePlayground,
  onForkFromNode,
  onAnnotatePlanStep,
  onTogglePlanStepStatus,
  onApprovePlan,
  onSend,
  onSuggestion,
  searching,
}) => {
  const { locale, t } = useI18n();
  const display = React.useContext(ChatDisplay);
  const { wideChat, plainText } = display;
  const readAloud = useReadAloud(display, activeSessionId);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const citationById = React.useMemo(() => {
    const map = new Map<string, CitationRecord>();
    for (const c of sessionCitations) {
      map.set(c.citation_id, c);
    }
    return map;
  }, [sessionCitations]);

  const liveHelpMarkdown =
    locale === 'en'
      ? [
          '### Available Commands',
          '- `/desktop` — Appearance, broadcast & alerts',
          '- `/settings` · `/model` · `/permissions` — Settings, models & permissions',
          '- `/effort [level]` — Set reasoning effort',
          '- `/btw <question>` — Side question (billed, not saved)',
          '- `/skill:name [request]` — Run trusted skill for this turn',
          '- `/honest [on|off|status]` — Strict honesty mode (`/strict`)',
          `- \`/plan <goal>\` — ${t.composer.slashPlanDesc}`,
          `- \`/fork [name]\` — ${t.composer.slashForkDesc}`,
          `- \`/review\` — ${t.composer.slashReviewDesc}`,
          `- \`/compact\` — ${t.composer.slashCompactDesc}`,
          `- \`/clear\` — ${t.composer.slashClearDesc}`,
          `- \`/reload\` — ${t.composer.slashReloadDesc}`,
        ].join('\n')
      : [
          '### 可用快捷命令',
          '- `/desktop` — 外观、主播模式与提醒',
          '- `/settings`、`/model`、`/permissions` — 设置、模型与权限',
          '- `/effort [档位]` — 设置推理强度',
          '- `/btw <问题>` — 临时侧问（正常计费，不写入对话）',
          '- `/skill:名称 [请求]` — 本轮启用已信任技能',
          '- `/honest [on|off|status]` — 求真反馈（`/strict`）',
          `- \`/plan <目标>\` — ${t.composer.slashPlanDesc}`,
          `- \`/fork [分支名]\` — ${t.composer.slashForkDesc}`,
          `- \`/review\` — ${t.composer.slashReviewDesc}`,
          `- \`/compact\` — ${t.composer.slashCompactDesc}`,
          `- \`/clear\` — ${t.composer.slashClearDesc}`,
          `- \`/reload\` — ${t.composer.slashReloadDesc}`,
        ].join('\n');

  const getToolHumanLabel = (toolName: string): string => {
    switch (toolName) {
      case 'read_file':
        return t.chat.toolActionRead;
      case 'write_file':
        return t.chat.toolActionWrite;
      case 'edit_file':
        return t.chat.toolActionEdit;
      case 'create_artifact':
        return t.chat.toolActionArtifact;
      case 'capture_screenshot':
        return t.chat.toolActionScreenshot;
      case 'tool_search':
        return t.chat.toolActionSearch;
      case 'run_shell':
        return t.chat.toolActionShell;
      case 'document_find':
        return t.chat.toolActionDocFind;
      case 'document_read':
        return t.chat.toolActionDocRead;
      case 'result_read':
        return t.chat.toolActionResultRead;
      default:
        if (toolName.startsWith('mcp__')) {
          const parts = toolName.split('__');
          return `${t.chat.toolActionMcp} (${parts.slice(2).join('__') || toolName})`;
        }
        return `${t.chat.toolActionGeneric} (${toolName})`;
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  // Assistant messages can contain a whole batch before the first tool starts.
  // Pair only stored results with each message and keep newer events in the live feed.
  const { visibleMessages, resultsByMessage, recordedThisTurn } = React.useMemo(() => {
    const visibleMessages: MessageRecord[] = [];
    const resultsByMessage = new Map<string, Map<string, MessageRecord>>();
    const recordedThisTurn = new Set<string>();
    for (const msg of ancestryChain) {
      if (msg.role === 'user') recordedThisTurn.clear();
      if (msg.role !== 'tool') {
        visibleMessages.push(msg);
        continue;
      }
      const origin = visibleMessages.at(-1);
      if (origin?.role !== 'assistant' || !msg.tool_call_id) continue;
      const results = resultsByMessage.get(origin.id) ?? new Map<string, MessageRecord>();
      results.set(msg.tool_call_id, msg);
      resultsByMessage.set(origin.id, results);
      recordedThisTurn.add(msg.tool_call_id);
    }
    return { visibleMessages, resultsByMessage, recordedThisTurn };
  }, [ancestryChain]);
  const liveTools = sessionLive.tools.filter((tl) => !recordedThisTurn.has(tl.toolCallId));

  const renderMessageItem = (msg: MessageRecord) => {
    if (msg.role === 'plan') {
      let parsedPlan: PlanProposal | null = null;
      try {
        const raw = JSON.parse(msg.content) as PlanProposal;
        parsedPlan = plans.find((p) => p.id === raw.id) ?? raw;
      } catch {
        parsedPlan = null;
      }
      if (parsedPlan) {
        if (inspectorShowingPlan) {
          const doneCount = parsedPlan.steps.filter((s) => s.status === 'completed').length;
          return (
            <div
              key={msg.id}
              data-testid="plan-compact-reference"
              className="px-4 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium text-[var(--fg-primary)] truncate">
                  {parsedPlan.title}
                </div>
                <div className="text-[11px] text-[var(--fg-muted)]">
                  {t.chat.planSyncedBanner} ({doneCount}/{parsedPlan.steps.length})
                </div>
              </div>
              {onJumpToInspectorPlan && (
                <button
                  type="button"
                  onClick={onJumpToInspectorPlan}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent)]/60 text-[11px] text-[var(--accent)] shrink-0 cursor-pointer"
                >
                  {t.chat.planJumpBtn}
                </button>
              )}
            </div>
          );
        }
        return (
          <PlanReviewCard
            key={msg.id}
            plan={parsedPlan}
            onAnnotateStep={onAnnotatePlanStep}
            onToggleStepStatus={onTogglePlanStepStatus}
            onApprovePlan={onApprovePlan}
          />
        );
      }
      return null;
    }

    if (msg.role === 'system_note') {
      const displayContent = msg.branch_label === 'help' ? liveHelpMarkdown : msg.content;
      return (
        <div
          key={msg.id}
          className="px-4 py-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-xs text-[var(--fg-primary)] space-y-2"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <MemoMarkdown content={displayContent} />
            </div>
            <button
              type="button"
              onClick={() => onForkFromNode(msg.id)}
              title={t.sidebar.branchButton}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline shrink-0 cursor-pointer pt-0.5"
            >
              <GitFork className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.chat.forkFromTurn}</span>
            </button>
          </div>
        </div>
      );
    }

    if (msg.role === 'user') {
      const parsed = parseUserMessageContent(msg.content);
      return (
        <div key={msg.id} className="group flex flex-col items-end">
          <div data-branch-message={msg.id} className="user-message max-w-[85%] [overflow-wrap:anywhere] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-sm)]">
            {parsed.text && (plainText ? <div className="plain-message">{parsed.text}</div> : <MemoMarkdown content={parsed.text} />)}
            {parsed.attachments.length > 0 && (
              <div className={`${parsed.text ? 'mt-2' : ''} flex flex-wrap gap-1.5`}>
                {parsed.attachments.map((att, idx) => (
                  <span
                    key={`${att.docId ?? att.label}-${idx}`}
                    title={att.docId}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)]"
                  >
                    <Paperclip className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                    <span className="truncate max-w-[220px]">{att.label}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="mt-1 px-1 flex max-w-full items-center gap-2 text-[11px] text-[var(--fg-muted)]">
            {msg.branch_label && (
              <span title={msg.branch_label} className="truncate px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--status-info)]">
                {msg.branch_label.startsWith('skill:') ? msg.branch_label.split(' · ')[0].split(':').slice(1, 3).join(' · ') : msg.branch_label}
              </span>
            )}
            <button
              type="button"
              onClick={() => onForkFromNode(msg.id)}
              title={t.sidebar.branchButton}
              aria-label={t.sidebar.branchButton}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] hover:bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--accent)] transition-opacity cursor-pointer"
            >
              <GitFork className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.chat.forkFromTurn}</span>
            </button>
          </div>
        </div>
      );
    }

    // Assistant message + paired collapsible tool calls
    const toolCalls = parseToolCalls(msg.tool_calls_json);
    const pairedToolResults = resultsByMessage.get(msg.id);

    return (
      <div key={msg.id} data-branch-message={msg.id} className="group w-full py-1">
        {(msg.model_used ||
          msg.branch_label ||
          msg.prompt_tokens > 0 ||
          msg.completion_tokens > 0 ||
          msg.content) && (
          <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px] text-[var(--fg-muted)]">
            <div className="flex items-center gap-2 min-w-0">
              {msg.model_used && (
                <span className="omni-mono truncate text-[var(--fg-muted)]">{msg.model_used}</span>
              )}
              {msg.branch_label && (
                <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--status-info)]">
                  {msg.branch_label}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
              {(msg.prompt_tokens > 0 || msg.completion_tokens > 0) && (
                <span>{msg.prompt_tokens + msg.completion_tokens} tok</span>
              )}
              {readAloud(msg.id, msg.content)}
              {msg.content && (
                <button
                  type="button"
                  onClick={() => void handleCopy(msg.id, msg.content)}
                  title={t.chat.copyMessage}
                  aria-label={t.chat.copyMessage}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] transition-opacity cursor-pointer"
                >
                  {copiedId === msg.id ? (
                    <Check className="w-3 h-3 text-[var(--status-ok)]" strokeWidth={1.5} />
                  ) : (
                    <Copy className="w-3 h-3" strokeWidth={1.5} />
                  )}
                  <span>{copiedId === msg.id ? t.chat.copiedMessage : t.chat.copyMessage}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onForkFromNode(msg.id)}
                title={t.sidebar.branchButton}
                aria-label={t.sidebar.branchButton}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--accent)] transition-opacity cursor-pointer"
              >
                <GitFork className="w-3 h-3" strokeWidth={1.5} />
                <span>{t.chat.forkFromTurn}</span>
              </button>
            </div>
          </div>
        )}

        {msg.content && <MemoMarkdown content={msg.content} />}

        {(() => {
          const citedIds = extractCitationIds(msg.content);
          if (citedIds.length === 0 || !onOpenCitation) return null;
          return (
            <div className="mt-2 flex flex-wrap gap-1.5" data-testid="message-citations-bar">
              {citedIds.map((cid) => {
                const rec = citationById.get(cid);
                return (
                  <button
                    key={cid}
                    type="button"
                    data-testid={`citation-chip-${cid}`}
                    data-citation-id={cid}
                    title={cid}
                    onClick={() => onOpenCitation(cid)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 cursor-pointer transition-opacity"
                  >
                    <BookOpen className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                    <span className="truncate max-w-[200px]">
                      {rec ? rec.locator_label : t.chat.citationOpenLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })()}

        {toolCalls.map((tc) => {
          const resultMsg = pairedToolResults?.get(tc.id);
          if (!resultMsg && (isRunning || waitingForRetry)) return null;
          const stopped = stoppedRetry(resultMsg?.content);
          const rejected = isRejectedToolOutput(resultMsg?.content);
          if (tc.name === 'run_shell' && !stopped && !rejected) {
            const cmd = String(tc.arguments?.command ?? '');
            const exitMatch = resultMsg?.content.match(/exitCode[:=]\s*(-?\d+)/i);
            const exitCode = exitMatch ? Number(exitMatch[1]) : resultMsg ? 0 : undefined;
            return (
              <CommandBlock
                key={tc.id}
                command={cmd}
                exitCode={exitCode}
                output={resultMsg?.content ?? ''}
                onAskFix={(command, code, output) => {
                  const prompt =
                    locale === 'en'
                      ? `Command \`${command}\` failed (exit ${code}). Inspect and fix:\n\`\`\`\n${output.slice(0, 1500)}\n\`\`\``
                      : `命令 \`${command}\` 执行失败 (退出码 ${code})，请分析并修复：\n\`\`\`\n${output.slice(0, 1500)}\n\`\`\``;
                  void onSend(isRunning ? 'inject' : 'normal', prompt);
                }}
              />
            );
          }

          return (
            <CollapsibleToolRow
              key={tc.id}
              callId={tc.id}
              title={getToolHumanLabel(tc.name)}
              target={tc.name === 'run_shell' ? String(tc.arguments?.command ?? '') : summarizeToolTarget(tc)}
              skipped={Boolean(stopped)}
              rejected={rejected}
              ok={Boolean(resultMsg) && isOkToolOutput(resultMsg?.content)}
              argsJson={tc.rawArguments || JSON.stringify(tc.arguments, null, 2)}
              output={stopped || resultMsg?.content}
              activeSpaceId={activeSpaceId}
              activeSessionId={activeSessionId}
            />
          );
        })}
      </div>
    );
  };

  return (
    <ChatViewport key={activeSessionId} searching={searching} waitingForRetry={waitingForRetry}
      count={ancestryChain.length} live={sessionLive.text}>
      <div data-testid="chat-column" className={`mx-auto w-full px-5 pt-6 pb-12 space-y-6 ${wideChat ? '' : 'max-w-[780px]'}`}>
        {errorBanner && (
          <div className="rounded-xl border border-[var(--status-danger)]/45 bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--bg-surface))] px-4 py-3 text-xs flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle
                className="w-4 h-4 text-[var(--status-danger)] shrink-0 mt-0.5"
                strokeWidth={1.5}
              />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-[var(--status-danger)]">
                  {t.chat.requestErrorTitle}
                </div>
                <div className="text-[var(--fg-primary)] break-words leading-relaxed">
                  {errorBanner}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {hasRetryAction && (
                <button
                  type="button"
                  onClick={() => void onRetryLast()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>{t.common.retry}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDismissError}
                aria-label={t.common.close}
                className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        )}

        {visibleMessages.length === 0 && !sessionLive.text && sessionLive.tools.length === 0 ? (
          bootstrapReady &&
          availableModels.length === 0 &&
          !localPlaygroundEnabled &&
          !onboardingDismissed ? (
            <div className="welcome-offline py-10 flex flex-col items-center justify-center">
              <div className="w-full max-w-[540px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-md)] space-y-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                    <h2 className="text-sm font-semibold text-[var(--fg-primary)] tracking-tight">
                      {locale === 'en' ? 'No model configured' : '未配置模型'}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={onDismissOnboarding}
                    className="p-1 rounded-lg text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    title={t.common.close}
                    aria-label={t.common.close}
                  >
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={onboardingBusy}
                    onClick={() => void onDiscoverGateways()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer transition-opacity"
                  >
                    <Radar className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{onboardingBusy ? t.chat.discovering : t.chat.discoverLocalBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)]/60 cursor-pointer transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                    <span>{t.chat.fillApiKeyBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={onboardingBusy}
                    onClick={() => void onTogglePlayground(true)}
                    className="inline-flex items-center gap-1 px-2 py-2 text-xs text-[var(--fg-muted)] hover:text-[var(--accent)] underline cursor-pointer shrink-0 ml-auto"
                  >
                    <FlaskConical className="w-3 h-3" strokeWidth={1.5} />
                    <span>{t.chat.offlineDemoLink}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
              <div className="chat-welcome flex flex-col items-center text-center text-xs text-[var(--fg-muted)] space-y-3">
                <p className="text-[var(--fg-primary)] tracking-tight">
                {t.chat.readyTitle}
              </p>
              {localPlaygroundEnabled && (
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                  <FlaskConical className="w-3 h-3" strokeWidth={1.5} />
                  <span>{t.chat.offlineDemoBanner}</span>
                  <button
                    type="button"
                    onClick={() => void onTogglePlayground(false)}
                    className="underline hover:opacity-80 cursor-pointer ml-1"
                  >
                    {t.chat.exitDemoLink}
                  </button>
                </div>
              )}
                {onSuggestion && activeSessionId && <HomeSuggestions key={activeSessionId} sessionId={activeSessionId} fill={onSuggestion} />}
            </div>
          )
        ) : (
          visibleMessages.map((msg) => renderMessageItem(msg))
        )}

        {((isRunning && !waitingForRetry) ||
          sessionLive.text ||
          sessionLive.thinking ||
          liveTools.length > 0) && (
          <div data-branch-message="live" className="w-full py-1 space-y-2.5">
            {isRunning && !waitingForRetry && (
              <div className="flex items-center gap-2 text-[11px] text-[var(--accent)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                <span className="font-medium">{t.chat.generating}</span>
              </div>
            )}
            {sessionLive.thinking && (
              <details className="text-xs text-[var(--fg-muted)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-3">
                <summary className="cursor-pointer font-medium">{t.chat.thinkingProcess}</summary>
                <div className="mt-2 whitespace-pre-wrap omni-mono text-[11px] leading-relaxed">
                  {sessionLive.thinking}
                </div>
              </details>
            )}
            {liveTools.map((tl) => {
              const liveOut = tl.error || tl.output;
              const liveRejected = isRejectedToolOutput(liveOut);
              return tl.name === 'run_shell' && !liveRejected ? (
                <CommandBlock
                  key={tl.toolCallId}
                  command={String(tl.arguments?.command ?? '')}
                  running={tl.running}
                  exitCode={tl.exitCode}
                  durationMs={tl.durationMs}
                  output={liveOut}
                />
              ) : (
                <CollapsibleToolRow
                  key={tl.toolCallId}
                  callId={tl.toolCallId}
                  title={getToolHumanLabel(tl.name)}
                  target={tl.name === 'run_shell' ? String(tl.arguments?.command ?? '') : summarizeToolTarget(tl)}
                  running={tl.running}
                  rejected={liveRejected}
                  ok={(tl.ok ?? true) && !liveRejected}
                  argsJson={JSON.stringify(tl.arguments, null, 2)}
                  output={liveOut}
                />
              );
            })}
            {sessionLive.text && <MemoMarkdown content={sessionLive.text} streaming={isRunning && !waitingForRetry} />}
          </div>
        )}

      </div>
    </ChatViewport>
  );
};
