import { parseBindings } from './desktop-shortcuts.js';
import { effortLevels } from './conversation-preferences.js';
import type { DesktopColors, DesktopFonts, DesktopPreferences } from './types.js';

export const desktopDefaults: Readonly<DesktopPreferences> = Object.freeze<DesktopPreferences>({
  broadcast: false, blockKeyPaste: true, chatFontSize: 14, showThinking: true,
  highContrast: false, wideChat: false, followReplies: true, collapseCode: false,
  notifyApproval: false, notifyCompletion: false, systemNotices: false,
  notifyQuestion: false, completionWhen: 'always', alertSound: 'off', alertVolume: 45,
  interfaceSize: 14, codeSize: 12, interfaceFont: 'system', contentFont: 'system', codeFont: 'system',
  interfaceWeight: 'normal', contrast: 45, motion: 'system', pointerCursor: true, spellcheck: false,
  smartPunctuation: false, translucentSidebar: false, diffMarkers: true, contextMeter: true,
  fileLocation: 'app', readAloud: false, readingSpeed: 100, readingVoice: '',
  followLanguage: false, plainText: false, predictions: false, fullView: false, homeSuggestions: false,
  splitPalette: false, lightColors: {}, darkColors: {}, lightFonts: {}, darkFonts: {}, reasoningLevels: [...effortLevels],
  startup: 'last', autoArchiveDays: 0, showPreviews: true, independentFolder: '', terminalShell: 'default', localName: '',
});

const ranges: Record<string, [number, number]> = {
  readingSpeed: [50, 200], chatFontSize: [12, 22], interfaceSize: [12, 18], codeSize: [10, 22], alertVolume: [0, 100], contrast: [0, 100],
};
const enums: Record<string, readonly unknown[]> = {
  interfaceFont: ['system', 'sans', 'serif', 'mono'], contentFont: ['system', 'sans', 'serif', 'mono'],
  codeFont: ['system', 'consolas', 'jetbrains', 'cascadia'], interfaceWeight: ['normal', 'medium', 'bold'],
  motion: ['system', 'reduce', 'full'], completionWhen: ['always', 'unfocused'], alertSound: ['off', 'chime', 'bell'],
  sendKey: ['enter', 'multiline', 'modified-enter'],
  startup: ['last', 'new', 'projects'], autoArchiveDays: [0, 7, 30, 90],
  fileLocation: ['app','manager'], terminalShell: ['default', 'powershell', 'cmd', 'sh', 'bash'],
};

const fontKeys: readonly (keyof DesktopFonts)[] = [
  'interfaceFont', 'interfaceWeight', 'interfaceSize', 'contentFont', 'chatFontSize', 'codeFont', 'codeSize',
];

export function isFontKey(key: string): key is keyof DesktopFonts {
  return fontKeys.some(name => key === name);
}

function parseFonts(value: unknown): Partial<DesktopFonts> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid font settings.');
  for (const [field, item] of Object.entries(value)) {
    if (!isFontKey(field)) throw new Error('Invalid font field.');
    validateChoice(field, item);
  }
  return { ...value };
}

function validateChoice(key: string, item: unknown) {
  if (Object.hasOwn(ranges, key)) {
    const [min, max] = ranges[key];
    if (typeof item !== 'number' || !Number.isInteger(item) || item < min || item > max)
      throw new Error('Invalid value for ' + key);
  } else if (!Object.hasOwn(enums, key) || !enums[key].includes(item)) {
    throw new Error('Invalid value for ' + key);
  }
}

function parseColors(value: unknown): DesktopColors {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid palette.');
  for (const [key, color] of Object.entries(value)) {
    if (!['accent', 'background', 'foreground'].includes(key) ||
      typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid theme color.');
  }
  return { ...value };
}

export function parseDesktop(value: unknown, base: DesktopPreferences = desktopDefaults): DesktopPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected desktop preferences.');
  const next = { ...base };
  for (const [key, item] of Object.entries(value)) {
    if (key === 'shortcuts') {
      next.shortcuts = parseBindings(item);
    } else if (key === 'lightColors' || key === 'darkColors') {
      next[key] = parseColors(item);
    } else if (key === 'lightFonts' || key === 'darkFonts') {
      next[key] = parseFonts(item);
    } else if (key === 'reasoningLevels') {
      if (!Array.isArray(item) || item.some((level) => !effortLevels.includes(level)) ||
        new Set(item).size !== item.length) throw new Error('Invalid reasoning levels.');
      next.reasoningLevels = effortLevels.filter((entry) => item.includes(entry));
    } else if (key === 'localName' || key === 'independentFolder' || key === 'readingVoice') {
      if (typeof item !== 'string' || item.length > (key === 'localName' ? 60 : key === 'readingVoice' ? 320 : 2048) ||
        /[\u0000-\u001f\u007f]/.test(item)) throw new Error('Invalid desktop text.');
      next[key] = item.trim();
    } else if (Object.hasOwn(ranges, key) || Object.hasOwn(enums, key)) {
      validateChoice(key, item);
      Object.assign(next, { [key]: item });
    } else if (Object.hasOwn(desktopDefaults, key) && typeof desktopDefaults[key as keyof DesktopPreferences] === 'boolean') {
      if (typeof item !== 'boolean') throw new Error('Expected a boolean desktop preference.');
      Object.assign(next, { [key]: item });
    } else throw new Error('Unknown desktop preference.');
  }
  return next;
}

// One invalid saved field must not silently disable the screen shield or unrelated preferences.
export function desktopPreferences(stored?: DesktopPreferences): DesktopPreferences {
  try { return parseDesktop(stored ?? {}); }
  catch {
    let safe = { ...desktopDefaults };
    for (const [key, value] of Object.entries(stored ?? {})) {
      try { safe = parseDesktop({ [key]: value }, safe); } catch { /* use this field's default */ }
    }
    return safe;
  }
}
