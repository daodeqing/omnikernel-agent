import { parseBindings } from './desktop-shortcuts.js';
import type { DesktopPreferences } from './types.js';

export const desktopDefaults: Readonly<DesktopPreferences> = Object.freeze({
  broadcast: false, blockKeyPaste: true, chatFontSize: 14, showThinking: true,
  highContrast: false, wideChat: false, followReplies: true, collapseCode: false,
  notifyApproval: false, notifyCompletion: false, systemNotices: false,
});

export function parseDesktop(value: unknown, base: DesktopPreferences = desktopDefaults): DesktopPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected desktop preferences.');
  const next = { ...base };
  for (const [key, item] of Object.entries(value)) {
    switch (key) {
      case 'shortcuts':
        next.shortcuts = parseBindings(item);
        break;
      case 'chatFontSize':
        if (item !== 13 && item !== 14 && item !== 16 && item !== 18) throw new Error('Invalid chat font size.');
        next.chatFontSize = item;
        break;
      case 'broadcast':
      case 'blockKeyPaste':
      case 'highContrast':
      case 'wideChat':
      case 'followReplies':
      case 'collapseCode':
      case 'showThinking':
      case 'notifyApproval':
      case 'notifyCompletion':
      case 'systemNotices':
        if (typeof item !== 'boolean') throw new Error('Expected a boolean desktop preference.');
        next[key] = item;
        break;
      default: throw new Error('Unknown desktop preference.');
    }
  }
  return next;
}

// Preserve a saved screen shield even if a different local preference is malformed.
export function desktopPreferences(stored?: DesktopPreferences): DesktopPreferences {
  try { return parseDesktop(stored ?? {}); }
  catch { return { ...desktopDefaults, broadcast: stored?.broadcast === true }; }
}
