import type { AppLocale, DesktopPreferences, StreamEvent } from '../../../src/types';

export function noticePermission(): NotificationPermission | 'unavailable' {
  try {
    if (typeof Notification === 'function' && typeof Notification.requestPermission === 'function') {
      return Notification.permission;
    }
  } catch { /* System notifications may be disabled by the host. */ }
  return 'unavailable';
}

let latest: Notification | undefined;
export function dismissNotice() {
  try { latest?.close(); } catch { /* host closed */ }
  latest = undefined;
}

export function showSystemNotice(label: string): boolean {
  if (noticePermission() !== 'granted') return false;
  try {
    dismissNotice();
    latest = new Notification('OmniKernel', { body: label, tag: 'omni-task', silent: true });
    latest.onclick = () => { window.focus(); dismissNotice(); };
    return true;
  } catch { return false; }
}

// Generated locally. No remote audio or tracking, even for previews.
export async function playNoticeTone(prefs: DesktopPreferences) {
  const sound = prefs.alertSound;
  const volume = (prefs.alertVolume ?? 45) / 100;
  if (!sound || sound === 'off' || prefs.broadcast || !volume) return false;
  let audio: AudioContext | undefined;
  try {
    const ctx = audio = new AudioContext();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    oscillator.frequency.setValueAtTime(sound === 'chime' ? 625 : 880, now);
    if (sound === 'chime') oscillator.frequency.setValueAtTime(830, now + 0.085);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume * 0.12, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.45);
    window.setTimeout(() => void ctx.close().catch(() => {}), 700);
    return ctx.state === 'running';
  } catch {
    void audio?.close().catch(() => {});
    return false;
  }
}

export function desktopNotice(event: StreamEvent, prefs: DesktopPreferences, locale: AppLocale) {
  const en = locale === 'en';
  if (prefs.broadcast) return;
  if (prefs.notifyApproval && event.type === 'approval.requested') {
    return en ? 'Approval needed' : '有操作等待你确认';
  }
  if (prefs.notifyQuestion && event.type === 'grill.updated') {
    const grill = event.payload.grill as { activeQuestionIds?: unknown[]; status?: string } | undefined;
    if (grill?.status === 'waiting_input' && grill.activeQuestionIds?.length) return en ? 'Your input is needed' : '有问题等待你回答';
  }
  if (!prefs.notifyCompletion || (prefs.completionWhen === 'unfocused' && !document.hidden && document.hasFocus())) return;
  if (event.type === 'run.error') return en ? 'Task failed' : '任务出错';
  if (event.type === 'run.finished' && event.payload.status === 'completed' && !event.payload.aborted) {
    return en ? 'Reply complete' : '本轮回答已完成';
  }
}
