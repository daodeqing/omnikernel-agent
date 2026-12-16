import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

// Keep revocation visible even if the tools panel is closed. No control values,
// target titles or ongoing observation in this status strip.
export function WindowAccessNotice({ sessionId, open }: { sessionId: string; open?: () => void }) {
  const en = useI18n().locale === 'en';
  const [active, setActive] = useState<{ id: string; pending: boolean; other: boolean }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let mounted = true;
    let version = 0;
    const refresh = async () => {
      const current = ++version;
      try {
        const result = await api.listLivePilotSessions();
        const pilot = result.sessions.find(s => s.effectiveMode === 'selected_window' && !['emergency_stopped', 'stopped'].includes(s.state));
        const id = pilot?.pilotSessionId;
        const pending = !!pilot?.reviewPending && pilot.sessionId === sessionId;
        if (mounted && version === current) {
          setActive(id ? { id, pending, other: sessionId !== pilot?.sessionId } : undefined);
          setError(false);
        }
      } catch { if (mounted && current === version) setError(true); }
    };
    void refresh();
    window.addEventListener('omni:desktop-changed', refresh);
    return () => { mounted = false; window.removeEventListener('omni:desktop-changed', refresh); };
  }, [sessionId]);

  const stop = async (id: string) => {
    try {
      await api.emergencyStopLivePilot(id, 'Local emergency stop');
      setActive(undefined);
      window.dispatchEvent(new Event('omni:desktop-changed'));
    } catch { setError(true); }
  };
  useEffect(() => {
    if (!active) return;
    let last = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing) return;
      const now = Date.now();
      if (now - last <= 600) void stop(active.id);
      last = now;
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active?.id]);

  if (!active) return null;
  return <div data-testid="desktop-access" className="omni-window-access relative z-[60] shrink-0 flex items-center justify-center gap-3 px-2 text-xs bg-[var(--bg-elevated)] text-[var(--fg-primary)]">
    <button type="button" className="enabled:hover:underline" disabled={!open} onClick={open}>
      {error ? (en ? 'Check window access' : '请核对窗口连接状态') : active.other ? (en ? 'Window connected to another chat' : '另一个会话已连接窗口')
        : active.pending ? (en ? 'Review desktop proposal' : '电脑操作等待确认') : (en ? 'Window connected' : '电脑控制已连接')}
    </button>
    <button type="button" data-testid="window-emergency-stop" className="h-full px-2 font-semibold text-[var(--status-danger)]" onClick={() => void stop(active.id)}>
      {en ? 'Stop · Esc twice' : '急停 · 双击 Esc'}
    </button>
  </div>;
}
