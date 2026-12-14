import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FlaskConical,
  GitFork,
  KeyRound,
  Loader2,
  Radar,
  RotateCcw,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ApprovalRecord,
  ColdStartBreakdown,
  MessageRecord,
  PlanProposal,
  PlanStep,
  SendMode,
  ToolCall,
  UserMessageMeta,
} from '../../../src/types';
import type { LiveStreamState } from '../hooks/useSessionStream';
import { useI18n } from '../lib/i18n';
import { ApprovalBanner } from './ApprovalBanner';
import { CommandBlock } from './CommandBlock';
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
  return pathArg || titleArg || queryArg || '';
}

function isOkToolOutput(rawOutput?: string): boolean {
  if (!rawOutput) return true;
  if (/^Error:/i.test(rawOutput) || /"ok"\s*:\s*false/.test(rawOutput) || /"blocked"\s*:\s*true/.test(rawOutput)) {
    return false;
  }
  return true;
}

const CollapsibleToolRow: React.FC<{
  title: string;
  target: string;
  running?: boolean;
  ok?: boolean;
  argsJson?: string;
  output?: string;
}> = ({ title, target, running = false, ok = true, argsJson, output }) => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs overflow-hidden">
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
            <span className="omni-mono text-[11px] text-[var(--fg-muted)] truncate">
              {target}
            </span>
          )}
        </span>

        <span className="inline-flex items-center gap-1 text-[11px] shrink-0">
          {running ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" strokeWidth={1.5} />
              <span className="text-[var(--fg-muted)]">{t.chat.toolRunning}</span>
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
        </div>
      )}
    </div>
  );
};

export interface ChatMessageListProps {
  ancestryChain: MessageRecord[];
  plans: PlanProposal[];
  sessionApprovals: ApprovalRecord[];
  sessionLive: LiveStreamState;
  isRunning: boolean;
  bootstrapReady: boolean;
  availableModels: string[];
  onboardingBusy: boolean;
  onboardingDismissed: boolean;
  coldStart: ColdStartBreakdown;
  errorBanner: string | null;
  hasRetryAction: boolean;
  inspectorShowingPlan?: boolean;
  onJumpToInspectorPlan?: () => void;
  onDismissError: () => void;
  onRetryLast: () => Promise<void>;
  onDismissOnboarding: () => void;
  onDiscoverGateways: () => Promise<unknown>;
  onOpenSettings: () => void;
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ) => Promise<void>;
  onForkFromNode: (nodeId: string) => void;
  onAnnotatePlanStep: (planId: string, stepId: string, note: string) => Promise<void>;
  onTogglePlanStepStatus: (
    planId: string,
    stepId: string,
    status: NonNullable<PlanStep['status']>,
  ) => Promise<void>;
  onApprovePlan: (planId: string, mode: 'execute' | 'revise') => Promise<void>;
  onSend: (mode: SendMode, explicitText?: string) => Promise<void>;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  ancestryChain,
  plans,
  sessionApprovals,
  sessionLive,
  isRunning,
  bootstrapReady,
  availableModels,
  onboardingBusy,
  onboardingDismissed,
  errorBanner,
  hasRetryAction,
  inspectorShowingPlan = false,
  onJumpToInspectorPlan,
  onDismissError,
  onRetryLast,
  onDismissOnboarding,
  onDiscoverGateways,
  onOpenSettings,
  onDecideApproval,
  onForkFromNode,
  onAnnotatePlanStep,
  onTogglePlanStepStatus,
  onApprovePlan,
  onSend,
  messagesEndRef,
}) => {
  const { locale, t } = useI18n();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const liveHelpMarkdown =
    locale === 'en'
      ? [
          '### Available Commands',
          `- \`/plan <goal>\` — ${t.composer.slashPlanDesc}`,
          `- \`/fork [name]\` — ${t.composer.slashForkDesc}`,
          `- \`/review\` — ${t.composer.slashReviewDesc}`,
          `- \`/compact\` — ${t.composer.slashCompactDesc}`,
          `- \`/clear\` — ${t.composer.slashClearDesc}`,
          `- \`/reload\` — ${t.composer.slashReloadDesc}`,
        ].join('\n')
      : [
          '### 可用快捷命令',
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

  const visibleMessages = ancestryChain.filter((msg, idx) => {
    if (msg.role === 'tool') {
      const prev = ancestryChain[idx - 1];
      if (prev?.role === 'assistant' && prev.tool_calls_json) {
        const calls = parseToolCalls(prev.tool_calls_json);
        if (calls.some((c) => c.id === msg.tool_call_id)) return false;
      }
      return false;
    }
    return true;
  });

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

    if (msg.role === 'compaction') {
      let meta: {
        tokensBefore?: number;
        tokensAfter?: number;
        droppedCount?: number;
        mode?: string;
      } | null = null;
      if (msg.meta_json) {
        try {
          meta = JSON.parse(msg.meta_json);
        } catch {
          meta = null;
        }
      }
      return (
        <details
          key={msg.id}
          data-testid="compaction-checkpoint"
          className="rounded-xl border border-[var(--accent)]/35 bg-[color-mix(in_srgb,var(--accent)_7%,var(--bg-surface))] px-3.5 py-2.5 text-xs"
        >
          <summary className="cursor-pointer flex flex-wrap items-center justify-between gap-2 select-none font-medium text-[var(--fg-primary)]">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              <span>
                {locale === 'en' ? 'Context Compacted Checkpoint' : '上下文已持久化压缩检查点'}
              </span>
            </span>
            {meta && (
              <span className="text-[11px] omni-mono text-[var(--fg-muted)] tabular-nums">
                {meta.tokensBefore ?? '?'} → {meta.tokensAfter ?? '?'} tok · {meta.droppedCount ?? 0}{' '}
                {locale === 'en' ? 'folded' : '条已折叠'} ({meta.mode === 'llm' ? 'LLM' : 'rule'})
              </span>
            )}
          </summary>
          <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] text-[11px]">
            <MemoMarkdown content={msg.content} />
          </div>
        </details>
      );
    }

    if (msg.role === 'user') {
      let userMeta: UserMessageMeta | null = null;
      if (msg.meta_json) {
        try {
          userMeta = JSON.parse(msg.meta_json) as UserMessageMeta;
        } catch {
          userMeta = null;
        }
      }
      const bubbleContent =
        typeof userMeta?.displayContent === 'string' ? userMeta.displayContent : msg.content;
      const fileMentions = Array.isArray(userMeta?.fileMentions) ? userMeta.fileMentions : [];
      const skippedMentions = Array.isArray(userMeta?.skippedMentions)
        ? userMeta.skippedMentions
        : [];

      return (
        <div key={msg.id} className="group flex flex-col items-end">
          <div className="max-w-[85%] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-sm)] space-y-2">
            {fileMentions.length > 0 && (
              <div className="flex flex-wrap gap-1.5" data-testid="user-message-file-chips">
                {fileMentions.map((fm) => (
                  <span
                    key={fm.path}
                    title={`${fm.path} (${fm.bytes} B${fm.truncated ? ', truncated' : ''})`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[10px] border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--fg-primary)] omni-mono"
                  >
                    <FileCode2 className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                    <span className="truncate max-w-[200px]">@{fm.path}</span>
                    <span className="text-[var(--fg-muted)] tabular-nums">
                      ~{fm.estimatedTokens}t
                    </span>
                  </span>
                ))}
              </div>
            )}
            {skippedMentions.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {skippedMentions.map((sk) => (
                  <span
                    key={`${sk.path}-${sk.reason}`}
                    title={sk.reason}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[10px] border border-[var(--status-warn)]/40 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] omni-mono"
                  >
                    <span>
                      @{sk.path}: {sk.reason}
                    </span>
                  </span>
                ))}
              </div>
            )}
            {bubbleContent && <MemoMarkdown content={bubbleContent} />}
          </div>
          <div className="mt-1 px-1 flex items-center gap-2 text-[11px] text-[var(--fg-muted)]">
            {msg.branch_label && (
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--status-info)]">
                {msg.branch_label}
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
    const pairedToolResults = new Map<string, MessageRecord>();
    if (toolCalls.length > 0) {
      const originIdx = ancestryChain.findIndex((m) => m.id === msg.id);
      if (originIdx !== -1) {
        for (let k = originIdx + 1; k < ancestryChain.length; k++) {
          const cand = ancestryChain[k];
          if (cand.role !== 'tool') break;
          if (cand.tool_call_id) pairedToolResults.set(cand.tool_call_id, cand);
        }
      }
    }

    return (
      <div key={msg.id} className="group w-full py-1">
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

        {toolCalls.map((tc) => {
          const resultMsg = pairedToolResults.get(tc.id);
          if (tc.name === 'run_shell') {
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
              title={getToolHumanLabel(tc.name)}
              target={summarizeToolTarget(tc)}
              running={false}
              ok={isOkToolOutput(resultMsg?.content)}
              argsJson={tc.rawArguments || JSON.stringify(tc.arguments, null, 2)}
              output={resultMsg?.content}
            />
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto min-h-0">
      <div className="max-w-[780px] mx-auto w-full px-5 pt-6 pb-12 space-y-6">
        <ApprovalBanner approvals={sessionApprovals} onDecide={onDecideApproval} />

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
          !onboardingDismissed ? (
            <div className="py-10 flex flex-col items-center justify-center">
              <div className="w-full max-w-[540px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-md)] space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)] shrink-0">
                      <Sparkles className="w-4 h-4" strokeWidth={1.5} />
                    </div>
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold text-[var(--fg-primary)] tracking-tight">
                        {t.chat.emptyWelcomeTitle}
                      </h2>
                      <p className="text-xs text-[var(--fg-muted)] leading-relaxed">
                        {t.chat.emptyWelcomeSubtitle}
                      </p>
                    </div>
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
                </div>

                <div className="pt-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--fg-muted)]">
                  <span>{t.chat.readySubtitle}</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="py-16 flex flex-col items-center justify-center text-center text-xs text-[var(--fg-muted)] space-y-3">
              <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent)]">
                <Sparkles className="w-5 h-5" strokeWidth={1.5} />
              </div>
              <p className="text-sm font-medium text-[var(--fg-primary)] tracking-tight">
                {t.chat.readyTitle}
              </p>
              <p className="max-w-md leading-relaxed">{t.chat.readySubtitle}</p>
            </div>
          )
        ) : (
          visibleMessages.map((msg) => renderMessageItem(msg))
        )}

        {(isRunning ||
          sessionLive.text ||
          sessionLive.thinking ||
          sessionLive.tools.length > 0) && (
          <div className="w-full py-1 space-y-2.5">
            <div className="flex items-center gap-2 text-[11px] text-[var(--accent)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
              <span className="font-medium">{t.chat.generating}</span>
            </div>
            {sessionLive.thinking && (
              <details className="text-xs text-[var(--fg-muted)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-3">
                <summary className="cursor-pointer font-medium">{t.chat.thinkingProcess}</summary>
                <div className="mt-2 whitespace-pre-wrap omni-mono text-[11px] leading-relaxed">
                  {sessionLive.thinking}
                </div>
              </details>
            )}
            {sessionLive.tools.map((tl) =>
              tl.name === 'run_shell' ? (
                <CommandBlock
                  key={tl.toolCallId}
                  command={String(tl.arguments?.command ?? '')}
                  running={tl.running}
                  exitCode={tl.exitCode}
                  durationMs={tl.durationMs}
                  output={tl.error || tl.output}
                />
              ) : (
                <CollapsibleToolRow
                  key={tl.toolCallId}
                  title={getToolHumanLabel(tl.name)}
                  target={summarizeToolTarget(tl)}
                  running={tl.running}
                  ok={tl.ok ?? true}
                  argsJson={JSON.stringify(tl.arguments, null, 2)}
                  output={tl.error || tl.output}
                />
              ),
            )}
            <MemoMarkdown content={sessionLive.text} streaming={isRunning} />
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>
    </div>
  );
};
