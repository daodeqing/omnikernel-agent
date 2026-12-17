import type { AppLocale, SendKey } from '../../../src/types';

// 0.3.4 stored this switch at the WebView origin. Read it only until a choice
// has been saved to the desktop profile, which survives a new daemon port.
export function legacySendKey(): SendKey {
  try { return localStorage.getItem('omnikernel.sendKey') === 'modified-enter' ? 'modified-enter' : 'enter'; }
  catch { return 'enter'; }
}

export function needsModifier(key: SendKey, draft: string) {
  return key === 'modified-enter' || (key === 'multiline' && /[\r\n]/.test(draft));
}

export interface ImeKeyLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

export function isImeComposing(event: ImeKeyLike, composing?: boolean): boolean {
  return Boolean(
    composing ||
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229,
  );
}

export function systemLanguage(): AppLocale {
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const language of languages) {
    if (/^zh(?:-|$)/i.test(language)) return 'zh-CN';
    if (/^en(?:-|$)/i.test(language)) return 'en';
  }
  return 'en';
}

export function watchLanguage(change: () => void) {
  window.addEventListener('languagechange', change);
  return () => window.removeEventListener('languagechange', change);
}
