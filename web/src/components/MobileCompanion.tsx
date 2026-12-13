import React, { useState } from 'react';
import { Activity, AlertTriangle, Eye, Send, ShieldAlert, Square, X } from 'lucide-react';
import type {
  ApprovalRecord,
  ArtifactRecord,
  MessageRecord,
  SessionInboxItem,
} from '../../../src/types';
import type { WsConnectionState } from '../lib/ws-client';
import { MemoMarkdown } from './MemoMarkdown';
import { VisualSandboxPane } from './VisualSandboxPane';

export interface MobileCompanionProps {
  wsState: WsConnectionState;
  sessions: SessionInboxItem[];
  activeSessionId: string;
  onSelectSession: (sessionId: string) => void;
  approvals: ApprovalRecord[];
  onDecideApproval: (
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ) => Promise<void>;
  messages: MessageRecord[];
  streamingText: string;
  isRunning: boolean;
  onSendMessage: (content: string) => Promise<void>;
  onAbortRun: () => Promise<void>;
  artifacts: ArtifactRecord[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onCaptureSnapshot: (artifactId: string) => Promise<void>;
}

type MobileTab = 'approvals' | 'progress' | 'preview';

export const MobileCompanion: React.FC<MobileCompanionProps> = ({
  wsState,
  sessions,
  activeSessionId,
  onSelectSession,
  approvals,
  onDecideApproval,
  messages,
  streamingText,
  isRunning,
  onSendMessage,
  onAbortRun,
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  onCaptureSnapshot,
}) => {
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const [tab, setTab] = useState<MobileTab>(
    pendingApprovals.length > 0 ? 'approvals' : 'progress',
  );
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || sending) return;
    setSending(true);
    try {
      const text = prompt.trim();
      setPrompt('');
      await onSendMessage(text);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="h-dvh w-full max-w-[100vw] flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Top Status Header */}
      <header className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-label={wsState === 'connected' ? '守护进程在线' : '重连中'}
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              wsState === 'connected'
                ? 'bg-[var(--status-ok)] animate-pulse'
                : 'bg-[var(--status-warn)]'
            }`}
          />
          <span className="text-xs font-semibold truncate">OmniKernel 遥控端</span>
        </div>

        <select
          value={activeSessionId}
          onChange={(e) => onSelectSession(e.target.value)}
          aria-label="选择会话"
          className="max-w-[170px] min-h-[40px] px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-xs truncate"
        >
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>

        {pendingApprovals.length > 0 && (
          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[var(--status-danger)] text-[var(--bg-canvas)] tabular-nums shrink-0">
            {pendingApprovals.length} 待批
          </span>
        )}
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto min-h-0">
        {tab === 'approvals' && (
          <div className="p-3.5 space-y-3">
            {pendingApprovals.length === 0 ? (
              <div className="py-16 text-center text-xs text-[var(--fg-muted)] space-y-2">
                <ShieldAlert className="w-8 h-8 mx-auto opacity-50" strokeWidth={1.5} />
                <p>当前没有被安全护栏挂起的高危审批。</p>
              </div>
            ) : (
              pendingApprovals.map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-[var(--radius-md)] border border-[var(--status-warn)] bg-[var(--bg-surface)] space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-xs font-semibold omni-mono bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]">
                      {item.tool_name}
                    </span>
                    <span className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                      {new Date(item.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--status-warn)] leading-relaxed">
                    {item.risk_reason}
                  </p>
                  <pre className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono overflow-x-auto max-h-36 m-0">
                    {item.args_json}
                  </pre>
                  <input
                    type="text"
                    value={notes[item.id] ?? ''}
                    onChange={(e) => setNotes((p) => ({ ...p, [item.id]: e.target.value }))}
                    placeholder="可选说明 / 拒绝理由..."
                    className="w-full min-h-[44px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs focus:outline-none focus:border-[var(--accent)]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onDecideApproval(item.id, 'rejected', notes[item.id])}
                      className="min-h-[44px] px-3 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-4 h-4" strokeWidth={1.5} />
                      <span>拒绝</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDecideApproval(item.id, 'approved', notes[item.id])}
                      className="min-h-[44px] px-3 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[var(--bg-elevated)] text-[var(--status-warn)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
                      <span>仅本次放行</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'progress' && (
          <div className="flex flex-col h-full">
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-3 rounded-[var(--radius-md)] border text-xs ${
                    m.role === 'user'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <div className="text-[10px] uppercase omni-mono text-[var(--fg-muted)] mb-1">
                    {m.role} {m.model_used ? `· ${m.model_used}` : ''}
                  </div>
                  <MemoMarkdown content={m.content} />
                </div>
              ))}

              {streamingText && (
                <div className="p-3 rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--bg-surface)] text-xs">
                  <div className="text-[10px] uppercase omni-mono text-[var(--accent)] mb-1">
                    streaming...
                  </div>
                  <MemoMarkdown content={streamingText} streaming />
                </div>
              )}
            </div>

            <form
              onSubmit={handleSend}
              className="p-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={isRunning ? '运行中：发送注入指令...' : '发消息给本地桌面 Agent...'}
                className="flex-1 min-h-[44px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs focus:outline-none focus:border-[var(--accent)]"
              />
              {isRunning && (
                <button
                  type="button"
                  onClick={onAbortRun}
                  aria-label="中止运行"
                  className="min-h-[44px] min-w-[44px] rounded-[var(--radius-sm)] border border-[var(--status-danger)] text-[var(--status-danger)] flex items-center justify-center cursor-pointer"
                >
                  <Square className="w-4 h-4 fill-current" strokeWidth={1.5} />
                </button>
              )}
              <button
                type="submit"
                disabled={!prompt.trim() || sending}
                aria-label="发送消息"
                className="min-h-[44px] min-w-[44px] px-3 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] flex items-center justify-center disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </form>
          </div>
        )}

        {tab === 'preview' && (
          <div className="h-full">
            <VisualSandboxPane
              artifacts={artifacts}
              activeArtifactId={activeArtifactId}
              onSelectArtifact={onSelectArtifact}
              onCaptureSnapshot={onCaptureSnapshot}
            />
          </div>
        )}
      </main>

      {/* Bottom 3-Tab Thumb Navigation (>= 44px touch targets) */}
      <nav
        aria-label="手机端底部导航"
        className="h-[var(--mobile-nav-height)] min-h-[56px] border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] grid grid-cols-3 shrink-0"
      >
        <button
          type="button"
          onClick={() => setTab('approvals')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] relative cursor-pointer ${
            tab === 'approvals' ? 'text-[var(--accent)] font-semibold' : 'text-[var(--fg-muted)]'
          }`}
        >
          <ShieldAlert className="w-4 h-4" strokeWidth={1.5} />
          <span>审批收件箱</span>
          {pendingApprovals.length > 0 && (
            <span className="absolute top-1.5 right-6 min-w-4 h-4 px-1 rounded-full text-[10px] leading-4 bg-[var(--status-danger)] text-[var(--bg-canvas)] tabular-nums">
              {pendingApprovals.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('progress')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] cursor-pointer ${
            tab === 'progress' ? 'text-[var(--accent)] font-semibold' : 'text-[var(--fg-muted)]'
          }`}
        >
          <Activity className="w-4 h-4" strokeWidth={1.5} />
          <span>实时进度</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('preview')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] cursor-pointer ${
            tab === 'preview' ? 'text-[var(--accent)] font-semibold' : 'text-[var(--fg-muted)]'
          }`}
        >
          <Eye className="w-4 h-4" strokeWidth={1.5} />
          <span>视觉预览</span>
        </button>
      </nav>
    </div>
  );
};
