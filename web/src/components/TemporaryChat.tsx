import { useEffect, useRef, useState } from 'react';
import { needsModifier } from '../lib/input-preferences';
import type { AppSettings, SendKey } from '../../../src/types';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

type Entry = { role: 'user' | 'assistant'; content: string; summary?: string };
type Reply = Awaited<ReturnType<typeof api.temporaryChat>>;

export function TemporaryChat({ settings, sendKey, setBudget, close, accessNotice }: {
  accessNotice?: React.ReactNode;
  settings: AppSettings;
  sendKey: SendKey;
  setBudget: (value: Reply['budget']) => void;
  close: () => void;
}) {
  const en = useI18n().locale === 'en';
  const dialog = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [messages, setMessages] = useState<Entry[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [route] = useState(() => {
    const chat = settings.modelRouting.chat;
    const gateway = settings.gateways.find(g => g.id === chat.gatewayId && g.enabled);
    return gateway && chat.modelId ? { gatewayId: gateway.id, modelId: chat.modelId, baseUrl: gateway.baseUrl, name: gateway.name } : null;
  });
  const guard = useKeyPasteGuard(settings.desktop?.blockKeyPaste !== false);
  const l = (zh: string, english: string) => en ? english : zh;
  const finish = () => {
    controller.current?.abort();
    controller.current = null;
    setMessages([]);
    setQuestion('');
    close();
  };
  const dismiss = () => {
    if (messages.length || question || busy) setConfirm(true);
    else finish();
  };
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    composer.current?.focus();
    return () => { controller.current?.abort(); el?.close(); };
  }, []);
  useEffect(() => {
    const el = transcript.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const pending = question.trim();
  const recent = messages.slice(-12);
  let size = recent.reduce((n, item) => n + item.content.length, pending.length);
  while (size > 24000 && recent.length >= 2) {
    const [a, b] = recent.splice(0, 2);
    size -= a.content.length + b.content.length;
  }
  const send = async () => {
    if (!pending || !route || controller.current || confirm) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    const item: Entry = { role: 'user', content: pending };
    try {
      const result = await api.temporaryChat({
        gatewayId: route.gatewayId, modelId: route.modelId, baseUrl: route.baseUrl,
        messages: [...recent, item].map(({ role, content }) => ({ role, content })),
      }, abort.signal);
      if (abort.signal.aborted) return;
      setMessages(prev => [...prev, item, {
        role: 'assistant', content: result.text, summary: result.model + ' · ' + l('预估 ', 'Est. ') + '$' + result.estimatedUsd.toFixed(6)
          + (result.truncated ? l(' · 回答已截断', ' · Truncated') : ''),
      }]);
      setQuestion('');
      setBudget(result.budget);
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
        requestAnimationFrame(() => composer.current?.focus());
      }
    }
  };

  const button = 'border border-[var(--border-subtle)] rounded-[var(--radius-sm)] px-3 py-1.5 hover:border-[var(--accent)] disabled:opacity-50';
  return <dialog ref={dialog} data-testid="temporary-chat" aria-labelledby="temporary-heading" onCancel={e => {
    e.preventDefault();
    if (confirm) setConfirm(false); else dismiss();
  }} className="m-auto w-[min(92vw,720px)] max-w-full bg-[var(--bg-surface)] text-[var(--fg-primary)] border border-[var(--border-subtle)] rounded-[var(--radius-md)] backdrop:bg-[color-mix(in_srgb,var(--bg-canvas)_75%,transparent)]">
    <div className="h-[min(86dvh,760px)] flex flex-col p-4 gap-3 min-w-0 text-xs [overflow-wrap:anywhere]">
      {accessNotice}
      <div className="flex items-center justify-between gap-3">
        <h2 id="temporary-heading" className="font-semibold text-sm">{l('临时聊天', 'Temporary chat')}</h2>
        <button type="button" className={button} data-testid="temporary-close" onClick={dismiss}>{l('退出', 'Close')}</button>
      </div>
      <p className="text-[var(--fg-muted)] leading-relaxed">
        {l('只发送本窗口的文字，不带主聊天、记忆、指令或工具。退出或刷新后不保留正文，仍记录用量。服务商可能保留请求。', 'Only text in this window is sent. No history, memory, instructions or tools. Closing or reloading discards the text. Usage is recorded. Providers may retain requests.')}
      </p>
      {route ? <div className="text-[var(--accent)]">{route.name} · {route.modelId}</div>
        : <p role="alert">{l('请先在设置中保存服务商和聊天模型。', 'First save a gateway and a chat model in Settings.')}</p>}
      <div ref={transcript} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)]" aria-live="polite">
        {messages.map((message, i) => <div key={i} data-testid="temporary-message">
          <div className="text-[var(--fg-muted)] mb-1">{message.summary ?? l('你', 'You')}</div>
          <p className="whitespace-pre-wrap leading-relaxed text-sm">{message.content}</p>
        </div>)}
        {!messages.length && !busy && <p className="text-[var(--fg-muted)]">{l('可以连续追问，最多引用最近 6 轮。', 'Follow up using up to six recent turns.')}</p>}
        {busy && <p>{l('等待回复…', 'Waiting for reply…')}</p>}
      </div>
      {(guard.notice || error) && <p role="alert" className="text-[var(--status-warn)]">{guard.notice || error}</p>}
      {confirm ? <div className="flex items-center flex-wrap gap-2">
        <strong>{l('清除这次临时聊天并退出？', 'Discard this chat and close?')}</strong>
        <button className={button} onClick={() => setConfirm(false)}>{l('继续聊天', 'Continue')}</button>
        <button data-testid="temporary-discard" className={button} onClick={finish}>{l('清除并退出', 'Discard and close')}</button>
      </div> : <>
        <textarea data-testid="temporary-input" ref={composer} autoComplete="off" spellCheck={false} maxLength={4000} readOnly={busy}
          aria-label={l('临时消息', 'Temporary message')} rows={3} value={question}
          onPaste={e => guard.prevent(e)} onChange={e => { setQuestion(e.target.value); guard.clear(); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter' || e.shiftKey || e.altKey) return;
            if (needsModifier(sendKey, question) && !(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            if (!e.repeat) void send();
          }} className="resize-none w-full min-w-0 p-2 text-sm border border-[var(--border-subtle)] rounded-[var(--radius-sm)] bg-[var(--bg-canvas)]" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--fg-muted)]">{l('引用最近 ', 'Including ')}{recent.length / 2}{l(' 轮 · 正常计费', ' turns · Standard charges')}</span>
          {busy ? <button className={button} onClick={() => controller.current?.abort()}>{l('停止', 'Stop')}</button>
            : <button type="button" data-testid="temporary-send" disabled={!pending || !route} className={button + ' text-[var(--accent)]'} onClick={() => void send()}>{l('发送', 'Send')}</button>}
        </div>
      </>}
    </div>
  </dialog>;
}
