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

export function desktopNotice(event: StreamEvent, prefs: DesktopPreferences, locale: AppLocale) {
  const en = locale === 'en';
  if (prefs.broadcast) return;
  if (prefs.notifyApproval && event.type === 'approval.requested') {
    return en ? 'Approval needed' : '有操作等待你确认';
  }
  if (!prefs.notifyCompletion) return;
  if (event.type === 'run.error') return en ? 'Task failed' : '任务出错';
  if (event.type === 'run.finished' && event.payload.status === 'completed' && !event.payload.aborted) {
    return en ? 'Reply complete' : '本轮回答已完成';
  }
}
