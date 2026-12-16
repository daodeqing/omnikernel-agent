import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { AppLocale, DesktopPreferences, StreamEvent } from '../../../src/types';
import { desktopNotice, dismissNotice, playNoticeTone, showSystemNotice } from '../lib/desktop-notices';

export function useDesktopAlerts(prefs: DesktopPreferences, locale: AppLocale, paused: boolean) {
  const readyAt = useRef(Date.now());
  const recent = useRef(new Set<string>());
  const [notice, setNotice] = useState<{ label: string } | null>(null);
  const enabled = !paused && (prefs.notifyCompletion || prefs.notifyApproval || prefs.notifyQuestion);
  const eventReceived = useCallback((event: StreamEvent) => {
    if (!enabled || event.timestamp < readyAt.current || Date.now() - event.timestamp > 10_000) return;
    const label = desktopNotice(event, prefs, locale);
    if (!label) return;
    const key = event.sessionId + '/' + event.seq + '/' + event.timestamp;
    if (recent.current.has(key)) return;
    recent.current.add(key);
    if (recent.current.size > 128) recent.current.delete(recent.current.values().next().value!);
    setNotice({ label });
    void playNoticeTone(prefs);
    if (prefs.systemNotices && (document.hidden || !document.hasFocus())) showSystemNotice(label);
  }, [enabled, locale, prefs]);

  useEffect(() => {
    if (!enabled || !notice) { dismissNotice(); setNotice(null); return; }
    const title = document.title;
    const restore = () => { document.title = title; dismissNotice(); };
    const start = () => window.setTimeout(() => setNotice(null), 5500);
    let timer: number | undefined;
    const onFocus = () => {
      restore();
      clearTimeout(timer);
      timer = start();
    };
    if (document.hidden || !document.hasFocus()) document.title = notice.label + ' · ' + title;
    else timer = start();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearTimeout(timer);
      restore();
    };
  }, [enabled, notice]);

  const banner = enabled && notice && (
    <div role="status" data-testid="task-alert" className="fixed top-14 right-3 z-40 flex max-w-[90vw] items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 shadow-[var(--shadow-lg)] text-xs">
      <Bell size={14} className="text-[var(--accent)]" />{notice.label}
      <button type="button" className="ml-2 cursor-pointer text-[var(--fg-muted)] hover:text-[var(--fg-primary)]" onClick={() => setNotice(null)}
        aria-label={locale === 'en' ? 'Dismiss alert' : '关闭提醒'}><X size={14} /></button>
    </div>
  );
  return { eventReceived, banner };
}
