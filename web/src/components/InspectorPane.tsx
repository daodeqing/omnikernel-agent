import React, { Suspense, lazy, useState } from 'react';
import {
  ClipboardList,
  Eye,
  FileDiff,
  FolderTree,
  GitBranch,
  Terminal,
  Unlink,
  X,
} from 'lucide-react';
import type {
  ArtifactRecord,
  CheckpointRecord,
  CrossReviewFinding,
  CrossReviewResult,
  GitDiffResult,
  PermissionMode,
  PlanProposal,
  PlanStep,
  SendMode,
  SessionInboxItem,
} from '../../../src/types';
import type { InspectorTab } from '../hooks/useSessionStream';
import { useI18n } from '../lib/i18n';
import { DiffReviewPane } from './DiffReviewPane';
import { FileExplorerPane } from './FileExplorerPane';
import { PlanReviewCard } from './PlanReviewCard';
import { VisualSandboxPane } from './VisualSandboxPane';

const LazyWorkspaceConsolePane = lazy(() =>
  import('./WorkspaceConsolePane').then((m) => ({ default: m.WorkspaceConsolePane })),
);

export interface InspectorPaneProps {
  variant: 'desktop' | 'drawer';
  activeSessionId: string;
  activeSession?: SessionInboxItem;
  permissionMode: PermissionMode;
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
  devServerUrl: string;
  onChangeDevServerUrl: (url: string) => void;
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
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  variant,
  activeSessionId,
  activeSession,
  permissionMode,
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
  devServerUrl,
  onChangeDevServerUrl,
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
}) => {
  const { locale, t } = useI18n();
  const [newPlanGoal, setNewPlanGoal] = useState('');
  const diffBadgeCount = gitDiff?.files.length ?? 0;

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
      id: 'console',
      label: locale === 'en' ? 'Console' : '控制台',
      icon: <Terminal className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />,
    },
  ];

  const innerContent = (
    <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
      <div className="h-10 px-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-1.5 text-xs shrink-0">
        <div role="tablist" className="flex-1 grid grid-cols-5 gap-1 min-w-0">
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
                }}
                className={`inline-flex items-center justify-center gap-1 py-1 px-1 rounded-[var(--radius-sm)] text-[11px] truncate cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {item.icon}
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
          <span className="inline-flex items-center gap-1.5 text-[var(--status-info)] min-w-0 truncate">
            <GitBranch className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              {t.inspector.boundWorktreePrefix}
              {activeSession.worktree_id}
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

      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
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
            artifacts={artifacts}
            activeArtifactId={activeArtifactId}
            onSelectArtifact={onSelectArtifact}
            onCaptureSnapshot={onCaptureSnapshot}
            onQuickCreatePreview={onQuickCreatePreview}
            onFixRuntimeError={onFixSandboxError}
            devServerUrl={devServerUrl}
            onChangeDevServerUrl={onChangeDevServerUrl}
          />
        )}

        {rightTab === 'console' && (
          <Suspense
            fallback={
              <div className="h-full flex items-center justify-center text-xs text-[var(--fg-muted)]">
                {locale === 'en' ? 'Loading Workspace Console...' : '正在加载工作区命令控制台...'}
              </div>
            }
          >
            <LazyWorkspaceConsolePane
              sessionId={activeSessionId}
              permissionMode={permissionMode}
              onOpenDevServerUrl={(url) => {
                onChangeDevServerUrl(url);
                onSelectTab('canvas');
              }}
              onFixConsoleError={onFixSandboxError}
            />
          </Suspense>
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
            <form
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
      </div>
    </div>
  );

  if (variant === 'drawer') {
    return (
      <div className="omni-tiling-drawer fixed top-[var(--topbar-height)] bottom-0 right-0 z-40 w-[min(400px,92vw)] bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden min-[960px]:hidden">
        {innerContent}
      </div>
    );
  }

  return (
    <div className="omni-tiling-hide omni-mobile-hide relative h-full min-h-0 flex border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      {onResizeStart && (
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
