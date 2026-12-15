import fs from 'node:fs';
import path from 'node:path';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { RepoMapResult, RepoSymbolEntry, RepoSymbolKind } from '../types.js';
import type { LspManager } from './lsp-manager.js';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.vite',
  'coverage',
  '.turbo',
]);

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
]);

export interface RepoMapRequest {
  workspaceDir: string;
  query?: string;
  focusFiles?: string[];
  tokenBudget?: number;
  maxSymbols?: number;
  unsavedOverlays?: Record<string, string>;
  forceFallback?: boolean;
}

function walkWorkspaceCodeFiles(rootDir: string, maxFiles = 200): string[] {
  const results: string[] = [];
  const walk = (dir: string) => {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.name.startsWith('.') && ent.name !== '.env.example') {
        if (ent.isDirectory()) continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          results.push(full);
        }
      }
    }
  };
  walk(rootDir);
  return results;
}

function extractRegexSymbolsFromText(
  relPath: string,
  text: string,
  unsavedOverlay: boolean,
): RepoSymbolEntry[] {
  const lines = text.split(/\r?\n/);
  const symbols: RepoSymbolEntry[] = [];
  const ext = path.extname(relPath).toLowerCase();

  const patterns: Array<{ kind: RepoSymbolKind; re: RegExp }> =
    ext === '.py'
      ? [
          { kind: 'class', re: /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/ },
          { kind: 'function', re: /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/ },
        ]
      : ext === '.go'
        ? [
            { kind: 'function', re: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/ },
            { kind: 'type', re: /^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/ },
          ]
        : ext === '.rs'
          ? [
              { kind: 'function', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/ },
              { kind: 'class', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\b/ },
            ]
          : [
              { kind: 'function', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/ },
              { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/ },
              { kind: 'interface', re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/ },
              { kind: 'type', re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/ },
              { kind: 'enum', re: /^\s*(?:export\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/ },
              { kind: 'const', re: /^\s*export\s+(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/ },
            ];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
      continue;
    }
    for (const p of patterns) {
      const m = p.re.exec(rawLine);
      if (m && m[1]) {
        const name = m[1];
        const lineNum = i + 1;
        const exported = /^\s*(?:export\b|pub\b)/.test(rawLine) || (ext === '.go' && /^[A-Z]/.test(name));
        symbols.push({
          symbolId: `${relPath}:${lineNum}:${name}`,
          name,
          disambiguatedLabel: `${name} (${relPath}:${lineNum})`,
          kind: p.kind,
          filePath: relPath,
          line: lineNum,
          column: Math.max(1, rawLine.indexOf(name) + 1),
          signature: trimmed.slice(0, 120),
          exported,
          unsavedOverlay,
          // Honest degradation: regex mode NEVER fabricates a call/reference graph
          referenceCount: 0,
          referencedByFiles: [],
          score: 0,
        });
        break;
      }
    }
  }
  return symbols;
}

function rankAndTrimSymbols(
  symbols: RepoSymbolEntry[],
  opts: {
    query?: string;
    focusFiles?: string[];
    tokenBudget: number;
    maxSymbols: number;
    engine: 'lsp_ast' | 'regex_fallback';
    degradedReason?: string;
  },
): { selected: RepoSymbolEntry[]; formatted: string; estimatedTokens: number } {
  const qLower = (opts.query || '').trim().toLowerCase();
  const qTokens = qLower.split(/[^a-z0-9_]+/i).filter((t) => t.length >= 2);
  const focusSet = new Set(
    (opts.focusFiles || []).map((f) => f.replace(/\\/g, '/').replace(/^\.\//, '')),
  );

  // Detect duplicate symbol names to ensure explicit disambiguation
  const nameCounts = new Map<string, number>();
  for (const s of symbols) {
    nameCounts.set(s.name, (nameCounts.get(s.name) ?? 0) + 1);
  }

  const scored = symbols.map((sym) => {
    let score = sym.exported ? 8 : 2;
    if (opts.engine === 'lsp_ast') {
      score += Math.min(40, sym.referenceCount * 6);
    }
    if (focusSet.has(sym.filePath)) {
      score += 35;
    }
    if (sym.unsavedOverlay) {
      score += 12;
    }
    const nameLower = sym.name.toLowerCase();
    const fileLower = sym.filePath.toLowerCase();
    const sigLower = sym.signature.toLowerCase();

    if (qLower) {
      if (nameLower === qLower) score += 120;
      else if (nameLower.includes(qLower)) score += 60;
      if (fileLower.includes(qLower)) score += 30;
      for (const tok of qTokens) {
        if (nameLower === tok) score += 70;
        else if (nameLower.includes(tok)) score += 35;
        if (fileLower.includes(tok)) score += 20;
        if (sigLower.includes(tok)) score += 10;
      }
    }

    const dup = (nameCounts.get(sym.name) ?? 1) > 1;
    const disambiguatedLabel = sym.container
      ? `${sym.container}.${sym.name} (${sym.filePath}:${sym.line})`
      : dup
        ? `${sym.name} [${sym.filePath}:${sym.line}]`
        : `${sym.name} (${sym.filePath}:${sym.line})`;

    return {
      ...sym,
      disambiguatedLabel,
      score,
    };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.filePath.localeCompare(b.filePath) ||
      a.line - b.line,
  );

  const headerLines = [
    opts.engine === 'lsp_ast'
      ? `[Repo Map — LSP AST Symbols & Cross-File References]`
      : `[Repo Map — Degraded Regex Symbol & Path List (LSP unavailable; call graph omitted)]`,
  ];
  if (opts.degradedReason) {
    headerLines.push(`Note: ${opts.degradedReason}`);
  }

  const lines = [...headerLines];
  let estimatedTokens = Math.ceil(lines.join('\n').length / 3.5);
  const selected: RepoSymbolEntry[] = [];

  for (const sym of scored) {
    if (selected.length >= opts.maxSymbols) break;
    const refPart =
      opts.engine === 'lsp_ast' && sym.referenceCount > 0
        ? ` refs=${sym.referenceCount}`
        : '';
    const unsavedPart = sym.unsavedOverlay ? ' [unsaved]' : '';
    const lineStr = `- ${sym.filePath}:${sym.line} [${sym.kind}] ${sym.signature}${refPart}${unsavedPart}`;
    const lineTokens = Math.ceil((lineStr.length + 1) / 3.5);
    if (selected.length > 0 && estimatedTokens + lineTokens > opts.tokenBudget) {
      break;
    }
    selected.push(sym);
    lines.push(lineStr);
    estimatedTokens += lineTokens;
  }

  return {
    selected,
    formatted: lines.join('\n'),
    estimatedTokens,
  };
}

export class RepoMapService {
  private readonly lspManager: LspManager;
  private readonly geneCatalog: GeneCatalog;

  constructor(deps: { lspManager: LspManager; geneCatalog: GeneCatalog }) {
    this.lspManager = deps.lspManager;
    this.geneCatalog = deps.geneCatalog;
  }

  async buildRepoMap(req: RepoMapRequest): Promise<RepoMapResult> {
    const workspaceDir = path.resolve(req.workspaceDir);
    const tokenBudget = Math.max(200, Math.min(8000, Math.floor(req.tokenBudget ?? 1200)));
    const maxSymbols = Math.max(5, Math.min(200, Math.floor(req.maxSymbols ?? 60)));

    // Normalize unsaved overlay paths relative to workspace
    const overlays = new Map<string, string>();
    if (req.unsavedOverlays) {
      for (const [rawPath, content] of Object.entries(req.unsavedOverlays)) {
        if (typeof content !== 'string') continue;
        const abs = path.isAbsolute(rawPath)
          ? path.resolve(rawPath)
          : path.resolve(workspaceDir, rawPath);
        const rel = path.relative(workspaceDir, abs).replace(/\\/g, '/');
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          overlays.set(rel, content);
        }
      }
    }

    const diskFiles = walkWorkspaceCodeFiles(workspaceDir, 200);
    const relFileSet = new Set(
      diskFiles.map((abs) => path.relative(workspaceDir, abs).replace(/\\/g, '/')),
    );
    for (const rel of overlays.keys()) {
      relFileSet.add(rel);
    }
    const allRelFiles = Array.from(relFileSet).sort();

    const lspEnabled = this.geneCatalog.isEnabled('lsp_ondemand') && !req.forceFallback;
    if (lspEnabled) {
      try {
        const lspOut = await this.lspManager.extractWorkspaceSymbols(workspaceDir, {
          relFiles: allRelFiles,
          unsavedOverlays: Object.fromEntries(overlays.entries()),
        });
        if (lspOut.ok) {
          // Also include regex symbols for non-TS/JS files (Python/Go/Rust) without faking refs
          const nonTsFiles = allRelFiles.filter((f) => !/\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(f));
          const extraSymbols: RepoSymbolEntry[] = [];
          for (const rel of nonTsFiles) {
            const text =
              overlays.get(rel) ??
              (() => {
                try {
                  return fs.readFileSync(path.join(workspaceDir, rel), 'utf8');
                } catch {
                  return '';
                }
              })();
            if (text) {
              extraSymbols.push(...extractRegexSymbolsFromText(rel, text, overlays.has(rel)));
            }
          }

          const combined = [...lspOut.symbols, ...extraSymbols];
          const ranked = rankAndTrimSymbols(combined, {
            query: req.query,
            focusFiles: req.focusFiles,
            tokenBudget,
            maxSymbols,
            engine: 'lsp_ast',
          });
          return {
            workspaceDir,
            engine: 'lsp_ast',
            degraded: false,
            callGraphAvailable: true,
            tokenBudget,
            estimatedTokens: ranked.estimatedTokens,
            totalFilesScanned: allRelFiles.length,
            totalSymbolsFound: combined.length,
            symbols: ranked.selected,
            formatted: ranked.formatted,
            generatedAt: Date.now(),
          };
        }
      } catch {
        // Fall through cleanly to honest degraded regex mode
      }
    }

    // Honest degraded mode: lightweight pure-TS regex extraction, callGraphAvailable: false
    const fallbackSymbols: RepoSymbolEntry[] = [];
    for (const rel of allRelFiles) {
      const text =
        overlays.get(rel) ??
        (() => {
          try {
            const full = path.join(workspaceDir, rel);
            if (!fs.existsSync(full) || fs.statSync(full).size > 512 * 1024) return '';
            return fs.readFileSync(full, 'utf8');
          } catch {
            return '';
          }
        })();
      if (text) {
        fallbackSymbols.push(...extractRegexSymbolsFromText(rel, text, overlays.has(rel)));
      }
    }

    const degradedReason = !this.geneCatalog.isEnabled('lsp_ondemand')
      ? 'LSP capability (lsp_ondemand) is disabled; showing regex symbol & path list without call graph'
      : 'LSP worker unavailable; degraded honestly to regex symbol & path list without call graph';

    const ranked = rankAndTrimSymbols(fallbackSymbols, {
      query: req.query,
      focusFiles: req.focusFiles,
      tokenBudget,
      maxSymbols,
      engine: 'regex_fallback',
      degradedReason,
    });

    return {
      workspaceDir,
      engine: 'regex_fallback',
      degraded: true,
      callGraphAvailable: false,
      degradedReason,
      tokenBudget,
      estimatedTokens: ranked.estimatedTokens,
      totalFilesScanned: allRelFiles.length,
      totalSymbolsFound: fallbackSymbols.length,
      symbols: ranked.selected,
      formatted: ranked.formatted,
      generatedAt: Date.now(),
    };
  }
}
