import { useEffect, useState } from 'react';
import type { DesktopSnapshot, DesktopWindow } from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

const button = 'rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1.5 bg-[var(--bg-surface)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer';
const field = 'rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1.5 min-w-0 w-full bg-[var(--bg-canvas)] text-[var(--fg-primary)]';

export function WindowControl({ sessionId, pilotId, refresh }: {
  sessionId: string;
  pilotId?: string;
  refresh: () => Promise<void>;
}) {
  const en = useI18n().locale === 'en';
  const [windows, setWindows] = useState<DesktopWindow[]>([]);
  const [target, setTarget] = useState('');
  const [share, setShare] = useState(false);
  const [snap, setSnap] = useState<DesktopSnapshot>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [selected, setSelected] = useState('');
  const update = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await fn(); }
    catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (pilotId) setSnap(undefined);
    } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!pilotId) return;
    let active = true;
    const load = () => {
      api.desktopSnapshot(pilotId, 'snapshot').then(data => { if (active) setSnap(data); })
        .catch(() => { if (active) void refresh(); });
    };
    load();
    window.addEventListener('omni:desktop-changed', load);
    return () => { active = false; window.removeEventListener('omni:desktop-changed', load); };
  }, [pilotId, refresh]);
  const list = () => update(async () => {
    const result = await api.desktopWindows();
    setWindows(result.windows);
    setTarget('');
    if (!result.windows.length) setNotice(en ? 'No supported windows. Restore a Calculator or Notepad window first.' : '未找到支持的窗口，请先打开并还原计算器或记事本。');
  });
  const attach = () => update(async () => {
    const { pilot } = await api.startLivePilotSession({ sessionId, lockedWindowId: target, ownerSelected: true, shareWithAgent: share });
    await refresh();
    window.dispatchEvent(new Event('omni:desktop-changed'));
    try {
      await api.desktopSnapshot(pilot.pilotSessionId, 'inspect');
    } finally {
      window.dispatchEvent(new Event('omni:desktop-changed'));
    }
  });
  const review = snap?.proposal;
  const current = snap?.controls.find(c => c.id === selected);
  const label = (kind: string) => ({
    append: en ? 'Append text' : '追加文字',
    toggle: en ? 'Toggle' : '切换勾选',
    invoke: en ? 'Press' : '按下按钮',
    read: en ? 'Read only' : '只读',
  }[kind] || kind);
  const decide = (accept: boolean) => update(async () => {
    if (!pilotId || !review) return;
    const result = await api.decideWindowAction(pilotId, review.id, accept);
    setSnap(result.snapshot);
    setNotice(result.status === 'verified' ? (en ? 'Change verified by reading the control.' : '已读回控件，确认发生变化。')
      : result.status === 'rejected' ? (en ? 'Rejected. No input sent.' : '已拒绝，未执行。')
        : (en ? 'Input sent. Result unconfirmed. Check the window before repeating.' : '已发出操作，未能确认结果，请先核对原窗口。'));
    setText('');
    await refresh();
  });
  return (
    <fieldset data-testid="window-control" disabled={busy} aria-busy={busy}
      className="min-w-0 space-y-2 [overflow-wrap:anywhere] leading-relaxed">
      {!pilotId ? <>
        <p className="text-[var(--fg-muted)]">{en
          ? 'Use a visible Calculator or short text editor window for up to 10 minutes. Only supported controls appear. Each change needs your confirmation.'
          : '请选择可见的计算器或简短文本编辑窗口。仅列出支持的控件，每次改动都要确认，10 分钟后断开。'}</p>
        <button type="button" className={button} data-testid="window-list" onClick={() => void list()}>
          {en ? 'List supported windows' : '查找可用窗口'}
        </button>
        {windows.length > 0 && <>
          <select className={field} data-testid="window-select" aria-label={en ? 'Window' : '选择窗口'}
            value={target} onChange={e => { setTarget(e.target.value); setShare(false); }}>
            <option value="">{en ? 'Select window…' : '请选择窗口…'}</option>
            {windows.map(w => <option key={w.id} value={w.id}>{w.app} · {w.title}</option>)}
          </select>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={share} data-testid="window-share" className="mt-1 accent-[var(--accent)]" onChange={e => setShare(e.target.checked)} />
            <span>{en ? 'Allow this chat to read control labels and values and suggest actions. These may be sent to your model provider.'
              : '允许当前会话读取控件文字、数值并提议操作。这些内容可能发送给当前模型服务商。'}</span>
          </label>
          <button type="button" disabled={!target} className={button} data-testid="window-attach" onClick={() => void attach()}>
            {share ? (en ? 'Share and read controls' : '授权当前会话并读取') : (en ? 'Read locally only' : '仅在本机读取')}
          </button>
        </>}
      </> : <>
        <div className="flex flex-wrap items-center gap-2">
          <button className={button} type="button" data-testid="window-inspect" onClick={() => void update(async () => {
            setSnap(await api.desktopSnapshot(pilotId, 'inspect'));
          })}>{en ? 'Read controls' : '重新读取控件'}</button>
          {snap && <span>{snap.shareWithAgent ? (en ? 'Shared with this chat' : '已授权当前会话') : (en ? 'Local only' : '仅本机')}
            {' · '}{en ? 'Until ' : '截至 '}{new Date(snap.expiresAt).toLocaleTimeString()}</span>}
        </div>
        {snap && !snap.controls.length && <p>{en ? 'No supported controls in this view. Try reading again.' : '当前没有可用控件，可尝试重新读取。'}</p>}
        {review ? (
          <div className="p-3 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] border border-[var(--status-warn)] space-y-2" data-testid="window-review">
            <strong>{review.fromAgent ? (en ? 'Agent proposal' : '模型提议') : (en ? 'Confirm action' : '确认操作')}</strong>
            <p>{label(review.control.kind)} · {review.control.label} · {review.control.value}</p>
            {review.text && <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{review.text}</pre>}
            <p>{en ? 'Expires in one minute. No automatic execution.' : '一分钟后失效，不会自动执行。'}</p>
            <div className="flex gap-2">
              <button type="button" className={button} data-testid="window-deny" onClick={() => void decide(false)}>{en ? 'Reject' : '拒绝'}</button>
              <button type="button" className={button + ' text-[var(--accent)]'} data-testid="window-accept" onClick={() => void decide(true)}>{en ? 'Allow once' : '仅执行一次'}</button>
            </div>
          </div>
        ) : snap && snap.controls.length > 0 && <>
          <select className={field} value={selected} onChange={e => { setSelected(e.target.value); setText(''); }}
            data-testid="window-element" aria-label={en ? 'Control' : '选择控件'}>
            <option value="">{en ? 'Choose a control' : '选择控件'}</option>
            {snap.controls.map(c => <option key={c.id} value={c.id}>{label(c.kind)} · {c.label} {c.value.slice(0, 50)}</option>)}
          </select>
          {current && <div className="max-h-32 overflow-y-auto whitespace-pre-wrap">{current.value}</div>}
          {current?.kind === 'append' && <input data-testid="window-text" className={field} maxLength={512} value={text}
            onChange={e => setText(e.target.value)} autoComplete="off" placeholder={en ? 'Append one line of ordinary text' : '追加一行普通文字'} />}
          {current && current.kind !== 'read' && <button type="button" className={button} data-testid="window-propose"
            disabled={current.kind === 'append' && !text} onClick={() => void update(async () => {
              setSnap(await api.desktopSnapshot(pilotId, 'propose', { controlId: current.id, text: current.kind === 'append' ? text : undefined }));
            })}>{en ? 'Review change' : '预览操作'}</button>}
        </>}
      </>}
      {busy && <p role="status">{en ? 'Waiting for the window…' : '正在等待窗口响应…'}</p>}
      {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
      {notice && <p role="status" data-testid="window-notice">{notice}</p>}
    </fieldset>
  );
}
