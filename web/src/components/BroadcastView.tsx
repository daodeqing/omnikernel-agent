import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowUp, Eye, EyeOff, ShieldCheck, Square, X } from 'lucide-react';
import { needsModifier } from '../lib/input-preferences';
import type { MessageRecord, SendKey } from '../../../src/types';
import { api } from '../lib/api';
import { broadcastText } from '../lib/broadcast';
import { useI18n } from '../lib/i18n';

interface Props {
  sessionId: string;
  model?: string;
  messages: MessageRecord[];
  running: boolean;
  approval: boolean;
  failure: boolean;
  sendKey: SendKey;
  fontSize: number;
  onExit: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

// Render a different tree. CSS blurring alone leaves tooltips, clipboard text,
// focusable approvals, accessibility labels, sandbox frames and previews exposed.
export function BroadcastView({ sessionId, model, messages, running, approval, failure,
  sendKey, fontSize, onExit, onRefresh }: Props) {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => locale === 'en' ? en : zh;
  const [since] = useState(Date.now);
  const [earlier, setEarlier] = useState(false);
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const visible = useMemo(() => messages
    .filter(m => m.session_id === sessionId && (earlier || m.created_at >= since) &&
      (m.role === 'user' || m.role === 'assistant') && m.content.trim() &&
      (!m.tool_calls_json || m.tool_calls_json === '[]'))
    .map(m => ({ id: m.id, user: m.role === 'user', text: broadcastText(m.content) })),
    [earlier, messages, sessionId, since]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [visible.length, running, approval]);
  useEffect(() => {
    if (!confirm) return;
    const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirm(false); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [confirm]);
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue(false);
    try { await action(); }
    catch { setIssue(true); }
    finally { lock.current = false; setBusy(false); }
  };
  const command = draft.trimStart().startsWith('/');
  const canSend = sessionId && draft.trim() && !command && !confirm && !running && !approval && !busy;
  const send = () => {
    if (!canSend) return;
    void perform(async () => {
      const result = await api.sendMessage(sessionId, {
        content: broadcastText(draft.trim()), mode: 'normal', modelOverride: model || undefined,
        locale, piiRedaction: true, memoryDisabled: true,
      });
      if (!result.accepted) throw new Error();
      setDraft('');
      await onRefresh();
    });
  };
  const modifiedEnter = needsModifier(sendKey, draft);
  const key = modifiedEnter ? (/Mac/.test(navigator.platform) ? '⌘+Enter' : 'Ctrl+Enter') : 'Enter';
  const button = 'inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer';
  const error = issue || failure;
  return (
    <main data-testid="broadcast-view" className="h-dvh w-full min-w-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--fg-primary)]">
      <header className="flex flex-wrap items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center gap-2 flex-1 text-sm font-semibold">
          <ShieldCheck size={18} className="text-[var(--status-ok)]" />
          {l('主播模式', 'Broadcast mode')}
        </div>
        <button type="button" data-testid="broadcast-history" aria-pressed={earlier}
          className={button} onClick={() => setEarlier(v => !v)} disabled={confirm}>
          {earlier ? <EyeOff size={14} /> : <Eye size={14} />}
          {earlier ? l('隐藏旧消息', 'Hide earlier turns') : l('显示遮挡后的旧消息', 'Show masked history')}
        </button>
        <button className={button} type="button" data-testid="broadcast-exit" onClick={() => setConfirm(true)} disabled={confirm || busy}>
          <X size={14} />{l('退出', 'Exit')}
        </button>
      </header>
      {confirm && <div role="alertdialog" aria-modal="true" aria-label={l('确认退出主播模式', 'Confirm exit')}
        className="fixed z-50 inset-0 flex items-center justify-center p-4 bg-[color-mix(in_srgb,var(--bg-canvas)_80%,transparent)]">
        <div className="w-full max-w-sm rounded-[var(--radius-lg)] p-5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-4 shadow-[var(--shadow-lg)]">
          <h2 className="text-sm font-semibold">{l('已停止共享屏幕吗？', 'Have you stopped sharing your screen?')}</h2>
          <p className="text-xs leading-relaxed text-[var(--fg-muted)]">{l(
            '退出后，原会话、草稿、文件和费用将恢复显示。当前演示草稿不会保存。',
            'Your original chat, draft, files and costs will reappear. The broadcast draft will be discarded.')}</p>
          {issue && <p role="alert" className="text-xs text-[var(--status-warn)]">{l('保存失败，仍在遮挡。', 'Save failed. Protection is still on.')}</p>}
          <div className="flex flex-wrap gap-2 justify-end">
            <button type="button" className={button} autoFocus disabled={busy} data-testid="broadcast-cancel"
              onClick={() => setConfirm(false)}>{l('保持遮挡', 'Stay protected')}</button>
            <button type="button" disabled={busy} className={button} data-testid="broadcast-confirm"
              onClick={() => void perform(onExit)}>{l('退出并恢复显示', 'Exit and reveal')}</button>
          </div>
        </div>
      </div>}
      <div className="flex-1 min-h-0 overflow-y-auto px-5" inert={confirm}>
        <div className="max-w-3xl mx-auto py-6 space-y-5">
          {visible.length === 0 && !running && !approval && (
            <div className="max-w-md mx-auto py-10 text-center space-y-3">
              <ShieldCheck size={32} strokeWidth={1.6} className="text-[var(--accent)] mx-auto" />
              <h1 className="font-semibold">{l('正在隐藏窗口里的敏感信息', 'Sensitive details are hidden')}</h1>
              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">{l(
                '这里只显示当前会话的新消息。侧栏、草稿、费用和工具结果已隐藏。回答会在完整接收并遮挡后显示。',
                'Only new messages from this chat appear. Sidebars, drafts, costs and tool output are hidden. Replies appear after masking.')}</p>
            </div>
          )}
          {visible.map(m => <article key={m.id} className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--fg-muted)]">{m.user ? l('你', 'You') : 'OmniKernel'}</div>
            <p style={{ fontSize }} className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p>
          </article>)}
          {(running || approval || error) && <div role="status" className="text-xs text-[var(--fg-muted)]" data-testid="broadcast-status">
            {approval ? l('需要审批。停止共享并退出主播模式后查看细节，或在这里停止任务。', 'Approval needed. Stop sharing and exit to inspect it, or stop the task here.')
              : running ? l('正在生成回答，完成后显示…', 'Preparing a masked reply…')
              : l('操作失败，详细信息已隐藏。', 'Action failed. Details are hidden.')}
          </div>}
          <div ref={bottom} />
        </div>
      </div>
      <div inert={confirm} className="w-full max-w-3xl mx-auto px-5 pb-4 space-y-2">
        <div className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 focus-within:border-[var(--accent)]">
          <textarea data-testid="broadcast-input" aria-label={l('演示草稿', 'Broadcast draft')} rows={3} spellCheck={false}
            autoComplete="off" disabled={busy} value={draft} style={{ fontSize }}
            className="w-full resize-none outline-none bg-transparent placeholder:text-[var(--fg-muted)]"
            placeholder={l('输入问题，发送前请检查遮挡结果', 'Ask a question. Review the masked draft before sending.')}
            onChange={e => setDraft(broadcastText(e.currentTarget.value))}
            onDrop={e => e.preventDefault()} onDragOver={e => e.preventDefault()}
            onPaste={e => {
              e.preventDefault();
              const input = e.currentTarget;
              const masked = broadcastText(e.clipboardData.getData('text/plain'));
              if (!masked) return;
              const suffix = draft.slice(input.selectionEnd);
              const next = broadcastText(draft.slice(0, input.selectionStart) + masked + suffix);
              // Finish this paste before the next keyboard event. A queued animation
              // frame could otherwise undo Ctrl+A or move a new selection.
              flushSync(() => setDraft(next));
              const caret = Math.max(0, next.length - suffix.length);
              input.setSelectionRange(caret, caret);
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter' || e.shiftKey ||
                  (modifiedEnter && !e.ctrlKey && !e.metaKey)) return;
              e.preventDefault();
              if (!e.repeat) send();
            }} />
          <div className="flex items-center gap-2 justify-between">
            <p className="text-[11px] leading-relaxed text-[var(--fg-muted)]">
              {command ? l('演示中仅支持文本对话，不运行斜杠指令。', 'Slash commands are disabled during broadcasts.')
                : l('只发送上方显示的文本，沿用会话上下文与权限，本轮停用记忆工具和自定义指令。', 'Sends the displayed text with existing context and permissions. Memory tools and personal instructions off.')}
            </p>
            {running || approval ? <button type="button" disabled={busy} className={button + ' shrink-0'} data-testid="broadcast-stop"
              onClick={() => void perform(async () => { await api.abortRun(sessionId); await onRefresh(); })}>
              <Square size={12} />{l('停止', 'Stop')}
            </button> : <button type="button" data-testid="broadcast-send" disabled={!canSend} onClick={send}
              className="inline-flex gap-1 items-center px-3 py-2 rounded-[var(--radius-md)] text-xs bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-50 cursor-pointer shrink-0">
              <ArrowUp size={14} />{l('发送', 'Send')} · {key}
            </button>}
          </div>
        </div>
        <p className="text-[11px] text-center text-[var(--fg-muted)]">
          {l('仅保护本窗口，自动遮挡可能有遗漏。请勿输入真实密钥。', 'Only this window is protected. Masking can miss details. Avoid entering real secrets.')}
        </p>
      </div>
    </main>
  );
}
