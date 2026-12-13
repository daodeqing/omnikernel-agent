import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OmarchyPalette } from '../types.js';

const DEFAULT_OMARCHY_THEME_PATH = path.join(
  os.homedir(),
  '.config',
  'omarchy',
  'current',
  'theme',
  'colors.toml',
);

const SYSTEM_OMARCHY_THEMES_DIR = '/usr/share/omarchy/themes';

function normalizeHex(raw: string): string | null {
  let cleaned = raw.trim();
  if (!cleaned) {
    return null;
  }

  if (cleaned.startsWith('0x') || cleaned.startsWith('0X')) {
    cleaned = `#${cleaned.slice(2)}`;
  }

  if (!cleaned.startsWith('#')) {
    if (/^[0-9a-fA-F]{6}$/.test(cleaned) || /^[0-9a-fA-F]{3}$/.test(cleaned)) {
      cleaned = `#${cleaned}`;
    } else {
      return null;
    }
  }

  const hexBody = cleaned.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(hexBody)) {
    const [r, g, b] = hexBody.split('');
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(hexBody)) {
    return `#${hexBody.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{8}$/.test(hexBody)) {
    return `#${hexBody.slice(0, 6).toLowerCase()}`;
  }

  return null;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const normalized = normalizeHex(hex);
  if (!normalized) {
    return null;
  }
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return [r, g, b];
}

function toHexByte(n: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(n)));
  return clamped.toString(16).padStart(2, '0');
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const rgbA = parseHexRgb(hexA);
  const rgbB = parseHexRgb(hexB);
  if (!rgbA) {
    return normalizeHex(hexB) ?? '#0d0f14';
  }
  if (!rgbB) {
    return normalizeHex(hexA) ?? '#0d0f14';
  }

  const w = Math.max(0, Math.min(1, weightB));
  const inv = 1 - w;
  const r = rgbA[0] * inv + rgbB[0] * w;
  const g = rgbA[1] * inv + rgbB[1] * w;
  const b = rgbA[2] * inv + rgbB[2] * w;
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) {
    return `rgba(255, 255, 255, ${alpha})`;
  }
  const cleanAlpha = Math.max(0, Math.min(1, Number(alpha.toFixed(2))));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${cleanAlpha})`;
}

function extractTomlValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return '';
  }

  const first = trimmed[0];
  if (first === '"' || first === "'") {
    for (let i = 1; i < trimmed.length; i += 1) {
      if (first === '"' && trimmed[i] === '\\') {
        i += 1;
        continue;
      }
      if (trimmed[i] === first) {
        return trimmed.slice(1, i).trim();
      }
    }
    return trimmed.slice(1).trim();
  }

  // Strip inline comment only when preceded by whitespace (so unquoted #rrggbb works)
  const commentMatch = /\s+#/.exec(trimmed);
  if (commentMatch && commentMatch.index >= 0) {
    return trimmed.slice(0, commentMatch.index).trim();
  }
  return trimmed;
}

const ALACRITTY_COLOR_TO_INDEX: Record<string, number> = {
  black: 0,
  red: 1,
  green: 2,
  yellow: 3,
  blue: 4,
  magenta: 5,
  cyan: 6,
  white: 7,
};

export function getBuiltinPalette(mode: 'dark' | 'light'): OmarchyPalette {
  if (mode === 'light') {
    return {
      source: 'builtin',
      themeName: 'Paper Light',
      tokens: {
        '--bg-canvas': '#f8f9fb',
        '--bg-surface': '#ffffff',
        '--bg-elevated': '#f1f3f7',
        '--border-subtle': 'rgba(15, 23, 42, 0.09)',
        '--fg-primary': '#111827',
        '--fg-muted': '#64748b',
        '--accent': '#2563eb',
        '--accent-soft': 'rgba(37, 99, 235, 0.10)',
        '--status-ok': '#16a34a',
        '--status-warn': '#d97706',
        '--status-danger': '#dc2626',
        '--status-info': '#7c3aed',
      },
      rawColors: {
        background: '#f8f9fb',
        foreground: '#111827',
        accent: '#2563eb',
        color0: '#ffffff',
        color1: '#dc2626',
        color2: '#16a34a',
        color3: '#d97706',
        color4: '#2563eb',
        color5: '#7c3aed',
        color7: '#64748b',
        color8: '#f1f3f7',
      },
      updatedAt: Date.now(),
    };
  }

  return {
    source: 'builtin',
    themeName: 'Obsidian Dark',
    tokens: {
      '--bg-canvas': '#0d0f14',
      '--bg-surface': '#141821',
      '--bg-elevated': '#1b2130',
      '--border-subtle': 'rgba(255, 255, 255, 0.08)',
      '--fg-primary': '#e6edf3',
      '--fg-muted': '#8b949e',
      '--accent': '#58a6ff',
      '--accent-soft': 'rgba(88, 166, 255, 0.14)',
      '--status-ok': '#3fb950',
      '--status-warn': '#d29922',
      '--status-danger': '#f85149',
      '--status-info': '#a371f7',
    },
    rawColors: {
      background: '#0d0f14',
      foreground: '#e6edf3',
      accent: '#58a6ff',
      color0: '#141821',
      color1: '#f85149',
      color2: '#3fb950',
      color3: '#d29922',
      color4: '#58a6ff',
      color5: '#a371f7',
      color7: '#8b949e',
      color8: '#1b2130',
    },
    updatedAt: Date.now(),
  };
}

export function parseOmarchyColorsToml(content: string, themeName?: string): OmarchyPalette {
  const rawColors: Record<string, string> = {};
  let currentSection = '';

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (trimmed.startsWith('[') && trimmed.includes(']')) {
      const endBracket = trimmed.indexOf(']');
      currentSection = trimmed.slice(1, endBracket).trim().toLowerCase();
      continue;
    }

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim().replace(/^["']|["']$/g, '').toLowerCase();
    const val = extractTomlValue(trimmed.slice(eqIndex + 1));
    const normalized = normalizeHex(val);
    if (!normalized) {
      continue;
    }

    // Handle section-scoped Alacritty-style keys as well as flat colors.toml keys
    if (currentSection.endsWith('normal') && key in ALACRITTY_COLOR_TO_INDEX) {
      rawColors[`color${ALACRITTY_COLOR_TO_INDEX[key]}`] = normalized;
    } else if (currentSection.endsWith('bright') && key in ALACRITTY_COLOR_TO_INDEX) {
      rawColors[`color${ALACRITTY_COLOR_TO_INDEX[key] + 8}`] = normalized;
    } else {
      rawColors[key] = normalized;
    }
  }

  const bgCanvas = rawColors.background ?? rawColors.color0 ?? '#0d0f14';
  const fgPrimary = rawColors.foreground ?? rawColors.color15 ?? rawColors.color7 ?? '#e6edf3';

  const bgSurface =
    rawColors.color0 && rawColors.color0 !== bgCanvas
      ? rawColors.color0
      : mixHex(bgCanvas, fgPrimary, 0.06);

  const bgElevated =
    rawColors.color8 && rawColors.color8 !== bgCanvas
      ? mixHex(bgCanvas, rawColors.color8, 0.4)
      : mixHex(bgCanvas, fgPrimary, 0.12);

  const borderSubtle = rawColors.color8
    ? hexToRgba(rawColors.color8, 0.28)
    : hexToRgba(fgPrimary, 0.12);

  const fgMuted =
    rawColors.color7 && rawColors.color7 !== fgPrimary
      ? rawColors.color7
      : hexToRgba(fgPrimary, 0.65);

  const accent = rawColors.accent ?? rawColors.color4 ?? '#58a6ff';
  const accentSoft = hexToRgba(accent, 0.14);

  const statusOk = rawColors.color2 ?? '#3fb950';
  const statusWarn = rawColors.color3 ?? '#d29922';
  const statusDanger = rawColors.color1 ?? '#f85149';
  const statusInfo = rawColors.color5 ?? '#a371f7';

  return {
    source: 'omarchy',
    themeName: themeName?.trim() || 'omarchy',
    tokens: {
      '--bg-canvas': bgCanvas,
      '--bg-surface': bgSurface,
      '--bg-elevated': bgElevated,
      '--border-subtle': borderSubtle,
      '--fg-primary': fgPrimary,
      '--fg-muted': fgMuted,
      '--accent': accent,
      '--accent-soft': accentSoft,
      '--status-ok': statusOk,
      '--status-warn': statusWarn,
      '--status-danger': statusDanger,
      '--status-info': statusInfo,
    },
    rawColors,
    updatedAt: Date.now(),
  };
}

function inferThemeNameFromPath(filePath: string): string {
  const dir = path.dirname(filePath);
  try {
    const realDir = fs.realpathSync(dir);
    const realBase = path.basename(realDir);
    if (realBase && realBase !== 'theme' && realBase !== '.') {
      return realBase;
    }
  } catch {
    // Fall back to lexical directory name
  }
  const base = path.basename(dir);
  return base && base !== '.' ? base : 'omarchy';
}

function findSystemFallbackThemeFile(): string | null {
  try {
    if (!fs.existsSync(SYSTEM_OMARCHY_THEMES_DIR)) {
      return null;
    }
    const entries = fs.readdirSync(SYSTEM_OMARCHY_THEMES_DIR, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        const candidate = path.join(SYSTEM_OMARCHY_THEMES_DIR, entry.name, 'colors.toml');
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  } catch {
    // Ignore permission/read errors
  }
  return null;
}

export interface OmarchyThemeWatcherOptions {
  themeFilePath?: string;
  onChange?: (palette: OmarchyPalette) => void;
}

export class OmarchyThemeWatcher {
  readonly themeFilePath: string;
  private readonly onChange?: (palette: OmarchyPalette) => void;
  private currentPalette: OmarchyPalette;
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: NodeJS.Timeout | null = null;
  private lastFingerprint = '';
  private running = false;

  constructor(
    themeFilePathOrOptions?: string | OmarchyThemeWatcherOptions,
    onChange?: (palette: OmarchyPalette) => void,
  ) {
    if (typeof themeFilePathOrOptions === 'object' && themeFilePathOrOptions !== null) {
      this.themeFilePath = path.resolve(
        themeFilePathOrOptions.themeFilePath || DEFAULT_OMARCHY_THEME_PATH,
      );
      this.onChange = themeFilePathOrOptions.onChange ?? onChange;
    } else {
      this.themeFilePath = path.resolve(
        themeFilePathOrOptions || DEFAULT_OMARCHY_THEME_PATH,
      );
      this.onChange = onChange;
    }

    this.currentPalette = this.loadPaletteSync().palette;
  }

  private loadPaletteSync(): { palette: OmarchyPalette; fingerprint: string } {
    const primaryExists = fs.existsSync(this.themeFilePath);
    if (primaryExists) {
      try {
        const stat = fs.statSync(this.themeFilePath);
        if (stat.isFile()) {
          const content = fs.readFileSync(this.themeFilePath, 'utf8');
          const themeName = inferThemeNameFromPath(this.themeFilePath);
          const palette = parseOmarchyColorsToml(content, themeName);
          const hash = crypto.createHash('sha1').update(content).digest('hex');
          return {
            palette,
            fingerprint: `omarchy:${this.themeFilePath}:${themeName}:${hash}`,
          };
        }
      } catch {
        // Fall through to fallback search
      }
    }

    const fallbackFile = findSystemFallbackThemeFile();
    if (fallbackFile) {
      try {
        const content = fs.readFileSync(fallbackFile, 'utf8');
        const themeName = inferThemeNameFromPath(fallbackFile);
        const parsed = parseOmarchyColorsToml(content, themeName);
        const palette: OmarchyPalette = {
          ...parsed,
          source: 'fallback',
        };
        const hash = crypto.createHash('sha1').update(content).digest('hex');
        return {
          palette,
          fingerprint: `fallback:${fallbackFile}:${themeName}:${hash}`,
        };
      } catch {
        // Fall through to builtin palette
      }
    }

    const builtin = getBuiltinPalette('dark');
    return {
      palette: builtin,
      fingerprint: `builtin:${builtin.themeName}`,
    };
  }

  private attachWatchers(): void {
    this.closeWatchers();

    const targets = new Set<string>();
    const themeDir = path.dirname(this.themeFilePath);
    const symlinkParentDir = path.dirname(themeDir);

    if (fs.existsSync(this.themeFilePath)) {
      targets.add(this.themeFilePath);
    }
    if (fs.existsSync(themeDir)) {
      targets.add(themeDir);
      try {
        const realThemeDir = fs.realpathSync(themeDir);
        if (fs.existsSync(realThemeDir)) {
          targets.add(realThemeDir);
        }
      } catch {
        // Ignore broken symlink
      }
    }
    if (symlinkParentDir !== themeDir && fs.existsSync(symlinkParentDir)) {
      targets.add(symlinkParentDir);
    }

    // Also watch nearest existing ancestor if the theme directory itself does not exist yet
    if (!fs.existsSync(themeDir)) {
      let ancestor = path.dirname(themeDir);
      while (ancestor && ancestor !== path.dirname(ancestor)) {
        if (fs.existsSync(ancestor)) {
          targets.add(ancestor);
          break;
        }
        ancestor = path.dirname(ancestor);
      }
    }

    for (const target of targets) {
      try {
        const watcher = fs.watch(target, { persistent: false }, () => {
          this.scheduleReload();
        });
        watcher.on('error', () => {
          // Non-fatal watch error when directory/symlink swaps transiently
        });
        this.watchers.push(watcher);
      } catch {
        // Ignore watch failure on non-existent or unsupported target
      }
    }
  }

  private scheduleReload(): void {
    if (!this.running) {
      return;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.running) {
        return;
      }
      this.attachWatchers();
      this.reload(true);
    }, 25);
  }

  private closeWatchers(): void {
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore close error
      }
    }
    this.watchers = [];
  }

  start(): void {
    this.running = true;
    const { palette, fingerprint } = this.loadPaletteSync();
    this.currentPalette = palette;
    this.lastFingerprint = fingerprint;
    this.attachWatchers();
  }

  reload(emit = true): OmarchyPalette {
    const { palette, fingerprint } = this.loadPaletteSync();
    const changed = fingerprint !== this.lastFingerprint;
    this.currentPalette = palette;
    this.lastFingerprint = fingerprint;

    if (emit && changed) {
      this.onChange?.(palette);
    }
    return palette;
  }

  getCurrentPalette(): OmarchyPalette {
    return this.currentPalette;
  }

  stop(): void {
    this.running = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.closeWatchers();
  }
}
