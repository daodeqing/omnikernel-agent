import React, { Suspense, lazy, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ClipboardList,
  Eye,
  FileDiff,
  FileText,
  FolderTree,
  GitBranch,
  Loader2,
  Terminal,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type {
  ArtifactRecord,
  CheckpointRecord,
  CrossReviewFinding,
  CrossReviewResult,
  DocumentRecord,
  GitDiffResult,
  GrillSessionState,
  MemoryRecord,
  PlanProposal,
  PlanStep,
  ResearchRunView,
  ResolvedCitationView,
  SendMode,
  SessionInboxItem,
  SkillIndexEntry,
  SkillScanRejection,
} from '../../../src/types';
import type { InspectorTab, SourcesSubTab } from '../hooks/useSessionStream';
import { useI18n } from '../lib/i18n';
import { DiffReviewPane } from './DiffReviewPane';
import { FileExplorerPane } from './FileExplorerPane';
import { PlanReviewCard } from './PlanReviewCard';
import { VisualSandboxPane } from './VisualSandboxPane';
import {
  GrillInterviewPanel,
  MemoryPanel,
  ResearchPanel,
  SkillsPanel,
} from './Wave3Workstation';

const LazyInteractiveTerminalPane = lazy(() => import('./InteractiveTerminalPane'));

export interface InspectorPaneProps {
  variant: 'desktop' | 'drawer';
  activeSessionId: string;
  activeSpaceId?: string;
  activeSession?: SessionInboxItem;
  rightTab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  onClose: () => void;
  onResizeStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  artifacts: ArtifactRecord[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onCaptureSnapshot: (artifactId: string) => Promise<void>;
  onQuickCreatePreview: () => void;
  onFixSandboxError: (summaryPrompt: string) => Promise<void>;
  browserOpenSignal?: number;
  onWorkspaceEdited?: () => Promise<void>;
  checkpoints: CheckpointRecord[];
  latestReview: CrossReviewResult | null;
  reviewing: boolean;
  gitDiff: GitDiffResult | null;
  gitDiffLoading: boolean;
  onRefreshGitDiff: () => Promise<void>;
  onRevertGitFile: (filePath: string) => Promise<void>;
  onRunReview: () => Promise<void>;
  onUndoCheckpoint: (cpId: string) => Promise<void>;
  onSend: (mode: SendMode, text?: string) => Promise<void>;
  plans: PlanProposal[];
  planningBusy: boolean;
  onProposePlan: (goal: string) => Promise<void>;
  onAnnotatePlanStep: (planId: string, stepId: string, note: string) => Promise<void>;
  onTogglePlanStepStatus: (
    planId: string,
    stepId: string,
    status: NonNullable<PlanStep['status']>,
  ) => Promise<void>;
  onApprovePlan: (planId: string, mode: 'execute' | 'revise') => Promise<void>;
  onUnbindWorktree: () => Promise<void>;
  filesRefreshSignal?: number;
  onCiteFile?: (filePath: string) => void;
  spaceDocuments?: DocumentRecord[];
  activeCitation?: ResolvedCitationView | null;
  citationLoading?: boolean;
  onDeleteDocument?: (documentId: string) => Promise<void>;
  onRefreshDocuments?: () => Promise<void>;
  // Wave 3 props
  sourcesSubTab?: SourcesSubTab;
  onSelectSourcesSubTab?: (sub: SourcesSubTab) => void;
  wave3Busy?: boolean;
  grillInterviews?: GrillSessionState[];
  onStartGrill?: (topic: string) => Promise<void>;
  onAnswerGrill?: (
    grillId: string,
    answers: Array<{ questionId: string; selectedOptionId?: string; answer?: string; skip?: boolean }>,
  ) => Promise<void>;
  onRejectGrill?: (grillId: string, reason?: string) => Promise<void>;
  onCancelGrill?: (grillId: string) => Promise<void>;
  researchRuns?: ResearchRunView[];
  onPlanResearch?: (input: {
    topic: string;
    grillId?: string | null;
    queries?: string[];
    allowedDomains?: string[];
  }) => Promise<void>;
  onUpdateResearchPlan?: (
    researchId: string,
    patch: { queries?: string[]; allowedDomains?: string[]; maxRounds?: number; maxPages?: number },
  ) => Promise<void>;
  onRunResearch?: (researchId: string, pauseAfterRound?: number) => Promise<void>;
  onPauseResearch?: (researchId: string) => Promise<void>;
  onCancelResearch?: (researchId: string) => Promise<void>;
  onExportResearch?: (researchId: string, filePath: string) => Promise<void>;
  onOpenCitation?: (citationId: string) => Promise<void>;
  spaceMemories?: MemoryRecord[];
  memoryDisabledForTurn?: boolean;
  onToggleMemoryDisabledForTurn?: () => void;
  onRefreshWave3?: () => Promise<void>;
  onProposeMemory?: (input: {
    title: string;
    content: string;
    scope?: 'space' | 'branch' | 'worktree';
    branchRef?: string;
    sourceType?: 'manual' | 'research' | 'grill' | 'document' | 'session';
    sourceId?: string;
    sourceCitationId?: string;
  }) => Promise<void>;
  onConfirmMemory?: (memoryId: string) => Promise<void>;
  onToggleMemoryStatus?: (memoryId: string, nextStatus: 'confirmed' | 'disabled') => Promise<void>;
  onForgetMemory?: (memoryId: string) => Promise<void>;
  onSearchMemories?: (query: string) => Promise<MemoryRecord[]>;
  skillsList?: SkillIndexEntry[];
  skillRejections?: SkillScanRejection[];
  onUseSkill?: (key: string) => void;
  onTrustSkill?: (skillKey: string, expectedHash: string) => Promise<void>;
  onRevokeSkill?: (skillKey: string) => Promise<void>;
  onReadSkillBody?: (skillKey: string) => Promise<string>;
}

function formatDocSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function shortId(id: string): string {
  return id.length > 10 ? id.slice(0, 8) : id;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  variant,
  activeSessionId,
  activeSpaceId,
  activeSession,
  rightTab,
  onSelectTab,
  onClose,
  onResizeStart,
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  onCaptureSnapshot,
  onQuickCreatePreview,
  onFixSandboxError,
  browserOpenSignal = 0,
  onWorkspaceEdited,
  checkpoints,
  latestReview,
  reviewing,
  gitDiff,
  gitDiffLoading,
  onRefreshGitDiff,
  onRevertGitFile,
  onRunReview,
  onUndoCheckpoint,
  onSend,
  plans,
  planningBusy,
  onProposePlan,
  onAnnotatePlanStep,
  onTogglePlanStepStatus,
  onApprovePlan,
  onUnbindWorktree,
  filesRefreshSignal = 0,
  onCiteFile,
  spaceDocuments = [],
  activeCitation = null,
  citationLoading = false,
  onDeleteDocument,
  onRefreshDocuments,
  sourcesSubTab = 'citations',
  onSelectSourcesSubTab,
  wave3Busy = false,
  grillInterviews = [],
  onStartGrill,
  onAnswerGrill,
  onRejectGrill,
  onCancelGrill,
  researchRuns = [],
  onPlanResearch,
  onUpdateResearchPlan,
  onRunResearch,
  onPauseResearch,
  onCancelResearch,
  onExportResearch,
  onOpenCitation,
  spaceMemories = [],
  memoryDisabledForTurn = false,
  onToggleMemoryDisabledForTurn,
  onRefreshWave3,
  onProposeMemory,
  onConfirmMemory,
  onToggleMemoryStatus,
  onForgetMemory,
  onSearchMemories,
  skillsList = [],
  skillRejections = [],
  onTrustSkill,
  onUseSkill,
  onRevokeSkill,
  onReadSkillBody,
}) => {
  const { locale, t } = useI18n();
  const [newPlanGoal, setNewPlanGoal] = useState('');
  const diffBadgeCount = (gitDiff?.files.length ?? 0) + checkpoints.length;

  const tabs: Array<{ id: InspectorTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'files',
      label: t.inspector.tabFiles,
      icon: <FolderTree className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
    {
      id: 'canvas',
      label: t.inspector.tabCanvas,
      icon: <Eye className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
    {
      id: 'diff',
      label: `${t.inspector.tabDiff}${diffBadgeCount > 0 ? ` (${diffBadgeCount})` : ''}`,
      icon: <FileDiff className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
    {
      id: 'plan',
      label: `${t.inspector.tabPlan}${plans.length > 0 ? ` (${plans.length})` : ''}`,
      icon: <ClipboardList className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
    {
      id: 'sources',
      label: `${t.inspector.tabSources}${spaceDocuments.length > 0 ? ` (${spaceDocuments.length})` : ''}`,
      icon: <BookOpen className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
    {
      id: 'terminal',
      label: locale === 'en' ? 'PTY' : '终端',
      icon: <Terminal className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
  ];

  const innerContent = (
    <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
      <div className="min-h-10 px-2 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-1.5 text-xs shrink-0">
        <div role="tablist" data-testid="inspector-tabs" className="flex-1 flex flex-wrap items-center gap-0.5 min-w-0">
          {tabs.map((item) => {
            const active = rightTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-inspector-tab={item.id}
                onClick={() => {
                  onSelectTab(item.id);
                  if (item.id === 'diff') void onRefreshGitDiff();
                  if (item.id === 'sources') void onRefreshDocuments?.();
                }}
                className={`inline-flex items-center justify-center gap-1 py-1 px-1 rounded-[var(--radius-sm)] text-[11px] min-w-0 whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {(variant === 'desktop' || active) && item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          title={t.inspector.closeInspector}
          aria-label={t.inspector.closeInspector}
          className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 transition-colors"
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>

      {activeSession?.worktree_id && (
        <div className="px-3 py-1 border-b border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-info)_10%,var(--bg-surface))] flex items-center justify-between gap-2 text-[11px] shrink-0">
          <span
            className="inline-flex items-center gap-1.5 text-[var(--status-info)] min-w-0 truncate"
            title={activeSession.worktree_id}
          >
            <GitBranch className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              {t.inspector.boundWorktreePrefix}
              {shortId(activeSession.worktree_id)}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void onUnbindWorktree()}
            className="inline-flex items-center gap-1 text-[10px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] underline cursor-pointer shrink-0"
          >
            <Unlink className="w-2.5 h-2.5" strokeWidth={1.5} />
            <span>{t.inspector.unbindWorktree}</span>
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {rightTab === 'files' && (
          <FileExplorerPane
            sessionId={activeSessionId}
            boundWorktreeId={activeSession?.worktree_id}
            boundWorktreePath={activeSession?.worktree_path}
            refreshSignal={filesRefreshSignal}
            onCiteFile={onCiteFile}
          />
        )}

        {rightTab === 'canvas' && (
          <VisualSandboxPane
            sessionId={activeSessionId}
            spaceId={activeSpaceId}
            artifacts={artifacts}
            activeArtifactId={activeArtifactId}
            onSelectArtifact={onSelectArtifact}
            onCaptureSnapshot={onCaptureSnapshot}
            onQuickCreatePreview={onQuickCreatePreview}
            onFixRuntimeError={onFixSandboxError}
            browserOpenSignal={browserOpenSignal}
            onWorkspaceEdited={onWorkspaceEdited}
          />
        )}

        {rightTab === 'diff' && (
          <DiffReviewPane
            checkpoints={checkpoints}
            latestReview={latestReview}
            reviewing={reviewing}
            gitDiff={gitDiff}
            gitDiffLoading={gitDiffLoading}
            onRefreshGitDiff={onRefreshGitDiff}
            onRevertGitFile={onRevertGitFile}
            onRunReview={onRunReview}
            onUndoCheckpoint={onUndoCheckpoint}
            onApplyReviewFix={(finding: CrossReviewFinding) => {
              const prefix =
                locale === 'en'
                  ? `Please fix this code review finding (${finding.severity}${finding.filePath ? ` @ ${finding.filePath}${finding.line ? `:${finding.line}` : ''}` : ''}): ${finding.message}${finding.suggestion ? `\nSuggestion: ${finding.suggestion}` : ''}`
                  : `请修复以下审查意见（${finding.severity}${finding.filePath ? ` @ ${finding.filePath}${finding.line ? `:${finding.line}` : ''}` : ''}）：${finding.message}${finding.suggestion ? `\n建议：${finding.suggestion}` : ''}`;
              void onSend('normal', prefix);
            }}
          />
        )}

        {rightTab === 'plan' && (
          <div className="h-full overflow-y-auto p-3.5 space-y-3 bg-[var(--bg-canvas)]">
            {onStartGrill && onAnswerGrill && onRejectGrill && onCancelGrill && (
              <GrillInterviewPanel
                interviews={grillInterviews}
                busy={wave3Busy}
                onStartGrill={onStartGrill}
                onAnswerGrill={onAnswerGrill}
                onRejectGrill={onRejectGrill}
                onCancelGrill={onCancelGrill}
                onStartResearchFromBrief={async (grill) => {
                  if (!onPlanResearch) return;
                  await onPlanResearch({
                    topic: grill.topic,
                    grillId: grill.grillId,
                    queries: grill.brief?.recommendedQueries,
                    allowedDomains: grill.brief?.recommendedDomains,
                  });
                }}
              />
            )}

            <form
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
              }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!newPlanGoal.trim() || planningBusy) return;
                const g = newPlanGoal.trim();
                setNewPlanGoal('');
                void onProposePlan(g);
              }}
              className="flex gap-1.5"
            >
              <input
                type="text"
                value={newPlanGoal}
                onChange={(e) => setNewPlanGoal(e.target.value)}
                placeholder={t.inspector.planInputPlaceholder}
                className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={!newPlanGoal.trim() || planningBusy}
                className="px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 cursor-pointer shrink-0"
              >
                {planningBusy ? t.inspector.generatingPlan : t.inspector.generatePlan}
              </button>
            </form>

            {plans.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                {t.inspector.noPlans}
              </div>
            ) : (
              [...plans].reverse().map((plan) => (
                <PlanReviewCard
                  key={plan.id}
                  plan={plan}
                  onAnnotateStep={onAnnotatePlanStep}
                  onToggleStepStatus={onTogglePlanStepStatus}
                  onApprovePlan={onApprovePlan}
                />
              ))
            )}
          </div>
        )}

        {rightTab === 'sources' && (
          <div className="h-full overflow-y-auto p-3.5 space-y-4 bg-[var(--bg-canvas)] text-xs">
            {onSelectSourcesSubTab && (
              <div
                className="grid grid-cols-4 gap-1 p-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                data-testid="sources-subtab-bar"
              >
                {(
                  [
                    { id: 'citations', label: locale === 'en' ? 'Sources' : '来源引用' },
                    { id: 'research', label: locale === 'en' ? 'Research' : '研究' },
                    { id: 'memories', label: locale === 'en' ? 'Memory' : '记忆' },
                    { id: 'skills', label: locale === 'en' ? 'Skills' : '技能' },
                  ] as Array<{ id: SourcesSubTab; label: string }>
                ).map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    data-sources-subtab={sub.id}
                    onClick={() => {
                      onSelectSourcesSubTab(sub.id);
                      if (sub.id !== 'citations') void onRefreshWave3?.();
                    }}
                    className={`py-1 px-1.5 rounded-[var(--radius-sm)] text-[11px] truncate cursor-pointer transition-colors ${
                      sourcesSubTab === sub.id
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                        : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            )}

            {sourcesSubTab === 'research' &&
              onPlanResearch &&
              onUpdateResearchPlan &&
              onRunResearch &&
              onPauseResearch &&
              onCancelResearch &&
              onExportResearch &&
              onOpenCitation && (
                <ResearchPanel
                  runs={researchRuns}
                  busy={wave3Busy}
                  onPlanResearch={onPlanResearch}
                  onUpdatePlan={onUpdateResearchPlan}
                  onRunResearch={onRunResearch}
                  onPauseResearch={onPauseResearch}
                  onCancelResearch={onCancelResearch}
                  onExportResearch={onExportResearch}
                  onOpenCitation={onOpenCitation}
                  onSaveMemoryCandidate={async (input) => {
                    if (!onProposeMemory) return;
                    await onProposeMemory({
                      title: input.title,
                      content: input.content,
                      sourceType: 'research',
                      sourceId: input.sourceId,
                      sourceCitationId: input.sourceCitationId,
                    });
                    onSelectSourcesSubTab?.('memories');
                  }}
                />
              )}

            {sourcesSubTab === 'memories' &&
              onRefreshWave3 &&
              onProposeMemory &&
              onConfirmMemory &&
              onToggleMemoryStatus &&
              onForgetMemory &&
              onSearchMemories &&
              onToggleMemoryDisabledForTurn && (
                <MemoryPanel
                  memories={spaceMemories}
                  disabledForTurn={memoryDisabledForTurn}
                  onToggleDisableForTurn={onToggleMemoryDisabledForTurn}
                  onRefresh={onRefreshWave3}
                  onPropose={onProposeMemory}
                  onConfirm={onConfirmMemory}
                  onDisable={onToggleMemoryStatus}
                  onForget={onForgetMemory}
                  onSearch={onSearchMemories}
                />
              )}

            {sourcesSubTab === 'skills' &&
              onRefreshWave3 &&
              onTrustSkill &&
              onRevokeSkill &&
              onReadSkillBody && (
                <SkillsPanel
                  key={activeSessionId}
                  sessionId={activeSessionId}
                  spaceId={activeSpaceId}
                  onUseSkill={onUseSkill}
                  skills={skillsList}
                  rejections={skillRejections}
                  onRefresh={onRefreshWave3}
                  onTrustSkill={onTrustSkill}
                  onRevokeSkill={onRevokeSkill}
                  onReadSkillBody={onReadSkillBody}
                />
              )}

            {sourcesSubTab === 'citations' && (
              <>
                <section className="space-y-2" data-testid="citation-source-viewer">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
                  {t.inspector.sourcesTitle}
                </h3>
                {citationLoading && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" strokeWidth={1.5} />
                )}
              </div>

              {!activeCitation ? (
                <div className="py-5 text-center text-[var(--fg-muted)]">
                  {t.inspector.sourcesEmpty}
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[var(--fg-primary)] truncate">
                        {activeCitation.documentName || activeCitation.citation.document_id}
                      </div>
                      <div className="text-[11px] text-[var(--accent)] omni-mono mt-0.5">
                        {activeCitation.locatorLabel}
                      </div>
                    </div>
                    <span
                      data-testid="citation-version-badge"
                      data-version-state={activeCitation.versionState}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 border ${
                        activeCitation.versionState === 'current'
                          ? 'border-[var(--status-ok)]/40 text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)]'
                          : activeCitation.versionState === 'historical_version'
                            ? 'border-[var(--status-warn)]/40 text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)]'
                            : 'border-[var(--status-danger)]/40 text-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)]'
                      }`}
                    >
                      {activeCitation.versionState === 'current'
                        ? t.inspector.citationCurrent
                        : activeCitation.versionState === 'historical_version'
                          ? t.inspector.citationHistorical
                          : t.inspector.citationRemoved}
                    </span>
                  </div>

                  {activeCitation.versionState === 'source_removed' && (
                    <div className="rounded-lg border border-[var(--status-danger)]/35 bg-[color-mix(in_srgb,var(--status-danger)_8%,var(--bg-canvas))] px-2.5 py-2 text-[11px] text-[var(--status-danger)] flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
                      <span>{t.inspector.citationRemovedNotice}</span>
                    </div>
                  )}

                  {activeCitation.warnings && activeCitation.warnings.length > 0 && (
                    <div className="rounded-lg border border-[var(--status-warn)]/35 bg-[color-mix(in_srgb,var(--status-warn)_8%,var(--bg-canvas))] px-2.5 py-1.5 text-[11px] text-[var(--status-warn)] space-y-0.5">
                      {activeCitation.warnings.map((w, i) => (
                        <div key={i}>{w}</div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-[var(--fg-muted)]">
                      {t.inspector.citationExcerptLabel}
                    </div>
                    <blockquote className="m-0 rounded-lg border-l-2 border-[var(--accent)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--fg-primary)] whitespace-pre-wrap break-words leading-relaxed">
                      {activeCitation.citation.excerpt}
                    </blockquote>
                  </div>

                  {activeCitation.content && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wide text-[var(--fg-muted)]">
                        <span>{t.inspector.citationFullRangeLabel}</span>
                        {activeCitation.ocrUsed && (
                          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]">
                            {t.inspector.citationOcrBadge}
                          </span>
                        )}
                      </div>
                      <pre className="m-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 omni-mono text-[11px] text-[var(--fg-primary)] whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                        {activeCitation.content}
                      </pre>
                    </div>
                  )}

                  <details className="pt-2 border-t border-[var(--border-subtle)] text-[10px] text-[var(--fg-muted)]">
                    <summary className="cursor-pointer select-none">
                      {t.inspector.citationParserMeta}
                    </summary>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 omni-mono">
                      <span>{activeCitation.citation.parser_version}</span>
                      <span title={activeCitation.citation.version_id}>
                        {shortId(activeCitation.citation.version_id)}
                      </span>
                    </div>
                  </details>
                </div>
              )}
            </section>

            <section className="space-y-2" data-testid="space-documents-list">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
                {t.inspector.documentsTitle}
                {spaceDocuments.length > 0 ? ` (${spaceDocuments.length})` : ''}
              </h3>
              {spaceDocuments.length === 0 ? (
                <div className="py-5 text-center text-[var(--fg-muted)]">
                  {t.inspector.documentsEmpty}
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                  {spaceDocuments.map((doc) => (
                    <div
                      key={doc.document_id}
                      data-document-row={doc.document_id}
                      className="px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <FileText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--fg-primary)] truncate">
                            {doc.display_name}
                          </div>
                          <div className="text-[10px] text-[var(--fg-muted)] omni-mono flex items-center gap-2">
                            <span>{doc.detected_format}</span>
                            <span>{formatDocSize(doc.byte_size)}</span>
                            <span>{doc.status}</span>
                          </div>
                        </div>
                      </div>
                      {onDeleteDocument && (
                        <button
                          type="button"
                          title={t.inspector.deleteDocumentBtn}
                          aria-label={`${t.inspector.deleteDocumentBtn} ${doc.display_name}`}
                          onClick={() => void onDeleteDocument(doc.document_id)}
                          className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
              </>
            )}
          </div>
        )}

        {rightTab === 'terminal' && (
          <Suspense
            fallback={
              <div className="h-full flex items-center justify-center gap-2 text-xs text-[var(--fg-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                <span>{locale === 'en' ? 'Loading...' : '加载中...'}</span>
              </div>
            }
          >
            <LazyInteractiveTerminalPane sessionId={activeSessionId} />
          </Suspense>
        )}
      </div>
    </div>
  );

  return (
    <div data-inspector-layout={variant} className={variant === 'drawer'
      ? 'omni-tiling-drawer fixed top-[var(--topbar-height)] bottom-0 right-0 z-40 w-[min(400px,92vw)] bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden'
      : 'relative h-full min-h-0 flex border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden'}>
      {variant === 'desktop' && onResizeStart && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t.inspector.resizeHandle}
          onPointerDown={onResizeStart}
          className="w-1 h-full cursor-col-resize hover:bg-[var(--accent)]/60 transition-colors shrink-0"
        />
      )}
      {innerContent}
    </div>
  );
};
