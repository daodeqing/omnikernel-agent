import React from 'react';
import { PanelLeftClose, Sparkles, TerminalSquare } from 'lucide-react';
import type {
  ApprovalRecord,
  ArtifactRecord,
  AttachmentInput,
  MessageRecord,
  PermissionMode,
  QueuedMessage,
  SendMode,
  UiMode,
} from '../../../src/types';
import type { LiveStreamState } from '../hooks/useSessionStream';
import { useI18n } from '../lib/i18n';
import { ApprovalBanner } from './ApprovalBanner';
import { DualComposer, type ComposerPreferences } from './DualComposer';
import { ConversationSearch, SearchButton, type ConversationSearchProps } from './ConversationSearch';
import { MemoMarkdown } from './MemoMarkdown';
import { VisualSandboxPane } from './VisualSandboxPane';

export interface VisualCanvasViewProps {
  sessionId?: string;
  spaceId?: string;
  visualRailOpen: boolean;
  find: ConversationSearchProps;
  composerPreferences: ComposerPreferences;
  onCloseRail: () => void;
  sessionApprovals: ApprovalRecord[];
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ) => Promise<void>;
  ancestryChain: MessageRecord[];
  sessionLive: LiveStreamState;
  isRunning: boolean;
  onSwitchToCode: (mode: UiMode) => void;
  composerText: string;
  onComposerChange: (val: string) => void;
  composerAttachments: AttachmentInput[];
  onChangeAttachments: (next: AttachmentInput[]) => void;
  permissionMode: PermissionMode;
  onChangePermissionMode: (mode: PermissionMode) => Promise<void>;
  modelId: string;
  availableModels: string[];
  onChangeModel: (modelId: string) => Promise<void>;
  piiRedaction: boolean;
  onTogglePii: () => Promise<void>;
  queuedItems: QueuedMessage[];
  onCancelQueued: (itemId: string) => Promise<void>;
  onSend: (mode: SendMode, explicitText?: string) => Promise<void>;
  onAbort: () => Promise<void>;
  onForkLatest: () => void;
  onOpenHandoff: () => void;
  onProposePlan: () => void;
  artifacts: ArtifactRecord[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onCaptureSnapshot: (artifactId: string) => Promise<void>;
  onQuickCreatePreview: () => void;
  onFixSandboxError: (summaryPrompt: string) => Promise<void>;
  browserOpenSignal?: number;
  onWorkspaceEdited?: () => Promise<void>;
}

function isReadableCanvasMessage(msg: MessageRecord): boolean {
  if (msg.role === 'tool' || msg.role === 'plan' || msg.role === 'system_note') {
    return false;
  }
  const trimmed = (msg.content || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return false;
  if (trimmed.includes('omnikernel://playground')) return false;
  if (
    trimmed.includes('本地离线演练回复') ||
    trimmed.includes('Offline Demo Reply') ||
    trimmed.includes('omnikernel-playground')
  ) {
    return false;
  }
  return true;
}

export const VisualCanvasView: React.FC<VisualCanvasViewProps> = ({
  sessionId,
  spaceId,
  visualRailOpen,
  find,
  composerPreferences,
  onCloseRail,
  sessionApprovals,
  onDecideApproval,
  ancestryChain,
  sessionLive,
  isRunning,
  onSwitchToCode,
  composerText,
  onComposerChange,
  composerAttachments,
  onChangeAttachments,
  permissionMode,
  onChangePermissionMode,
  modelId,
  availableModels,
  onChangeModel,
  piiRedaction,
  onTogglePii,
  queuedItems,
  onCancelQueued,
  onSend,
  onAbort,
  onForkLatest,
  onOpenHandoff,
  onProposePlan,
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  onCaptureSnapshot,
  onQuickCreatePreview,
  onFixSandboxError,
  browserOpenSignal = 0,
  onWorkspaceEdited,
}) => {
  const { t } = useI18n();
  const cleanFeed = React.useMemo(() => ancestryChain.filter(isReadableCanvasMessage), [ancestryChain]);
  const feed = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (feed.current && !find.focusSignal) feed.current.scrollTop = feed.current.scrollHeight;
  }, [visualRailOpen, cleanFeed.length, composerPreferences.waitingForRetry]);

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden relative">
      {visualRailOpen && (
        <aside className="w-[320px] max-w-[88vw] shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col overflow-hidden z-20 max-[759px]:fixed max-[759px]:top-[var(--topbar-height)] max-[759px]:bottom-0 max-[759px]:left-0">
          <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between text-xs font-medium">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
              <span>{t.topbar.modeCanvas}</span>
            </span>
            <div className="flex items-center gap-1">
              <SearchButton onOpen={find.onOpen} />
              <button
                type="button"
                onClick={() => onSwitchToCode('control')}
                title={t.chat.canvasBackToCode}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <TerminalSquare className="w-3 h-3" strokeWidth={1.5} />
                <span>{t.topbar.modeCode}</span>
              </button>
              <button
                type="button"
                onClick={onCloseRail}
                title={t.common.close}
                aria-label={t.common.close}
                className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <PanelLeftClose className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {find.focusSignal > 0 && <ConversationSearch {...find} messages={cleanFeed} live={sessionLive.text} />}
          <div ref={feed} className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {cleanFeed.length === 0 && !sessionLive.text ? (
              <div className="py-12 text-center text-[var(--fg-muted)] leading-relaxed">
                {t.chat.canvasModeEmpty}
              </div>
            ) : (
              cleanFeed.map((msg) => (
                <div
                  key={msg.id}
                  data-branch-message={msg.id}
                  className={`p-2.5 rounded-xl border ${
                    msg.role === 'user'
                      ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                  }`}
                >
                  <div className="text-[10px] font-medium text-[var(--fg-muted)] mb-1">
                    {msg.role === 'user' ? t.mobile.roleUser : t.mobile.roleAssistant}
                  </div>
                  <MemoMarkdown content={msg.content} />
                </div>
              ))
            )}

            {sessionLive.text && (
              <div data-branch-message="live" className="p-2.5 rounded-xl border border-[var(--accent)]/50 bg-[var(--bg-canvas)]">
                <MemoMarkdown content={sessionLive.text} streaming={isRunning} />
              </div>
            )}
          </div>

          <ApprovalBanner approvals={sessionApprovals} onDecide={onDecideApproval} />
          <div className="border-t border-[var(--border-subtle)]">
            <DualComposer
              {...composerPreferences}
              sessionId={sessionId}
              spaceId={spaceId}
              compact
              value={composerText}
              onChange={onComposerChange}
              attachments={composerAttachments}
              onChangeAttachments={onChangeAttachments}
              isRunning={isRunning}
              permissionMode={permissionMode}
              onChangePermissionMode={onChangePermissionMode}
              modelId={modelId}
              availableModels={availableModels}
              onChangeModel={onChangeModel}
              piiRedaction={piiRedaction}
              onTogglePii={onTogglePii}
              queuedItems={queuedItems}
              onCancelQueued={onCancelQueued}
              onSend={(mode) => void onSend(mode)}
              onAbort={() => void onAbort()}
              onForkLatest={onForkLatest}
              onOpenHandoff={onOpenHandoff}
              onProposePlan={onProposePlan}
            />
          </div>
        </aside>
      )}

      <main className="flex-1 min-w-0 h-full overflow-hidden">
        <VisualSandboxPane
          sessionId={sessionId}
          spaceId={spaceId}
          artifacts={artifacts}
          activeArtifactId={activeArtifactId}
          onSelectArtifact={onSelectArtifact}
          onCaptureSnapshot={onCaptureSnapshot}
          onQuickCreatePreview={onQuickCreatePreview}
          onFixRuntimeError={onFixSandboxError}
          browserOpenSignal={browserOpenSignal}
          onWorkspaceEdited={onWorkspaceEdited}
        />
      </main>
    </div>
  );
};
