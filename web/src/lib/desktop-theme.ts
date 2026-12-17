import type { CSSProperties } from 'react';
import type { DesktopPreferences, DesktopColors } from '../../../src/types';

export const interfaceFonts = {
  system: 'system-ui, "Microsoft YaHei UI", sans-serif',
  sans: 'Inter, "Noto Sans CJK SC", "Microsoft YaHei", Arial, sans-serif',
  serif: 'Georgia, "Noto Serif CJK SC", "Songti SC", SimSun, serif',
  mono: 'ui-monospace, Consolas, monospace',
};
export const codeFonts = {
  system: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  consolas: 'Consolas, monospace',
  jetbrains: '"JetBrains Mono", Consolas, monospace',
  cascadia: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
};

// Shared fonts provide defaults for older settings and for any unset fields.
export function withModeFonts(prefs: DesktopPreferences, dark: boolean) {
  return prefs.splitPalette ? { ...prefs, ...(dark ? prefs.darkFonts : prefs.lightFonts) } : prefs;
}

export function paletteTokens(prefs: DesktopPreferences, dark: boolean) {
  const colors = dark ? prefs.darkColors : prefs.lightColors;
  const result: Record<string, string> = {};
  if (colors) for (const field of ['accent','foreground','background'] as const) {
    if (colors[field]) result['--custom-' + field] = colors[field];
  }
  if (colors?.accent) result['--custom-ink'] = readableInk(colors.accent);
  return result;
}

function normalizeHex(value: string): string | null {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return '#' + trimmed.slice(1).split('').map(c => c + c).join('');
  }
  return null;
}

export function schemeColors(dark: boolean, preset = 'base'): Required<DesktopColors> {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => {
    const value = style.getPropertyValue('--' + preset + '-' + (dark ? 'dark-' : 'light-') + name).trim();
    // Production CSS minifiers shorten six equal digits to three.
    return normalizeHex(value) ?? value;
  };
  return { background: read('background'), foreground: read('foreground'), accent: read('accent') };
}

export function workspaceStyles(prefs: DesktopPreferences): CSSProperties {
  const contrast = Math.max(0, Math.min(100, prefs.contrast ?? 45));
  const tokens: Record<string, string> = {
    '--chat-font-size': prefs.chatFontSize + 'px',
    '--interface-size': (prefs.interfaceSize ?? 14) + 'px',
    '--code-size': (prefs.codeSize ?? 12) + 'px',
    '--interface-weight': ({ normal: '400', medium: '500', bold: '600' })[prefs.interfaceWeight ?? 'normal'],
    '--interface-font': interfaceFonts[prefs.interfaceFont ?? 'system'],
    '--content-font': interfaceFonts[prefs.contentFont ?? 'system'],
    '--code-font': codeFonts[prefs.codeFont ?? 'system'],
    '--contrast-text': Math.round(60 + contrast * 0.18 + Math.max(0, contrast - 45) * 0.255) + '%',
    '--contrast-line': Math.round(4 + contrast * 0.15) + '%',
  };
  for (const dark of [false, true]) {
    for (const [key, value] of Object.entries(paletteTokens(prefs, dark))) {
      tokens[key + (dark ? '-dark' : '-light')] = value;
    }
  }
  return tokens as CSSProperties;
}

export function readableInk(background: string) {
  const hex = normalizeHex(background);
  if (!hex) return 'var(--base-dark-foreground)';
  const [r, g, b] = [1, 3, 5]
    .map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(n => (n < 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? 'var(--base-light-foreground)' : 'var(--base-dark-foreground)';
}
