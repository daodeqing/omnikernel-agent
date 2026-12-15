import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { LspDiagnostic, LspStatus, RepoSymbolEntry } from '../types.js';

const DEFAULT_IDLE_SLEEP_MS = 180_000; // 3 minutes

/**
 * Isolated child-process TypeScript LSP stdio server using Content-Length JSON-RPC framing.
 * Executed via `node --input-type=module` only when LspManager wakes on demand, so the
 * daemon bundle never statically imports `typescript` (~9 MB) and sleeping consumes 0 MB.
 */
const CHILD_LSP_WORKER_SOURCE = `
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const searchBases = process.argv.slice(1).filter(Boolean);
let tsMod = null;
for (const base of [...searchBases, process.cwd()]) {
  try {
    const req = createRequire(path.join(path.resolve(base), 'package.json'));
    tsMod = req('typescript');
    if (tsMod) break;
  } catch {
    // Try direct node_modules path
  }
  const directPath = path.join(path.resolve(base), 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (fs.existsSync(directPath)) {
    try {
      const req = createRequire(import.meta.url);
      tsMod = req(directPath);
      if (tsMod) break;
    } catch {
      // Continue search
    }
  }
}

function sendFrame(obj) {
  const json = JSON.stringify(obj);
  const byteLen = Buffer.byteLength(json, 'utf8');
  process.stdout.write('Content-Length: ' + byteLen + '\\r\\n\\r\\n' + json);
}

function mapSeverity(category) {
  if (!tsMod) return 'error';
  switch (category) {
    case tsMod.DiagnosticCategory.Error: return 'error';
    case tsMod.DiagnosticCategory.Warning: return 'warning';
    case tsMod.DiagnosticCategory.Suggestion: return 'hint';
    default: return 'info';
  }
}

function findTsConfig(filePath, workspaceDir) {
  let dir = path.dirname(filePath);
  const stopDir = workspaceDir ? path.resolve(workspaceDir) : path.parse(dir).root;
  while (dir) {
    const candidate = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (dir === stopDir || dir === path.dirname(dir)) {
      break;
    }
    dir = path.dirname(dir);
  }
  return null;
}

function findCargoRoot(filePath, workspaceDir) {
  let dir = path.dirname(filePath);
  const stopDir = workspaceDir ? path.resolve(workspaceDir) : path.parse(dir).root;
  while (dir) {
    const candidate = path.join(dir, 'Cargo.toml');
    if (fs.existsSync(candidate)) {
      return dir;
    }
    if (dir === stopDir || dir === path.dirname(dir)) {
      break;
    }
    dir = path.dirname(dir);
  }
  return null;
}

function computeLineColFromOffset(text, offset) {
  const safeOffset = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let col = 1;
  for (let i = 0; i < safeOffset; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
  }
  return { line, column: col };
}

function diagnoseJsonFile(resolvedFile) {
  const raw = fs.readFileSync(resolvedFile, 'utf8');
  try {
    JSON.parse(raw);
    return [];
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    let line = 1;
    let column = 1;
    const lcMatch = /line\\s+(\\d+)\\s+column\\s+(\\d+)/i.exec(message);
    if (lcMatch) {
      line = Math.max(1, Number(lcMatch[1]));
      column = Math.max(1, Number(lcMatch[2]));
    } else {
      const posMatch = /position\\s+(\\d+)/i.exec(message);
      if (posMatch) {
        const pos = computeLineColFromOffset(raw, Number(posMatch[1]));
        line = pos.line;
        column = pos.column;
      } else if (tsMod && typeof tsMod.parseJsonText === 'function') {
        const jsonSf = tsMod.parseJsonText(resolvedFile, raw);
        const firstDiag = Array.isArray(jsonSf.parseDiagnostics) ? jsonSf.parseDiagnostics[0] : null;
        if (firstDiag && typeof firstDiag.start === 'number' && typeof tsMod.getLineAndCharacterOfPosition === 'function') {
          const lc = tsMod.getLineAndCharacterOfPosition(jsonSf, firstDiag.start);
          line = lc.line + 1;
          column = lc.character + 1;
        }
      }
      if (line === 1 && column === 1) {
        // Fallback for Node 22/24 V8 snippet errors like: Unexpected token '}', ...": [1, 2,\\n}\\n" is not valid JSON
        const snippetMatch = /"([^"\\n]{3,60}|[\\s\\S]{4,60})"\\s+is not valid JSON/i.exec(message);
        if (snippetMatch && snippetMatch[1]) {
          const frag = snippetMatch[1];
          const idx = raw.indexOf(frag);
          if (idx >= 0) {
            const pos = computeLineColFromOffset(raw, idx + frag.length);
            line = pos.line;
            column = pos.column;
          }
        }
        if (line === 1 && column === 1) {
          const trailingComma = /,(\\s*[\\]}])/.exec(raw);
          if (trailingComma && trailingComma.index >= 0) {
            const pos = computeLineColFromOffset(raw, trailingComma.index);
            line = pos.line;
            column = pos.column;
          }
        }
      }
    }
    return [{
      filePath: resolvedFile,
      line,
      column,
      severity: 'error',
      message,
      source: 'json',
      code: 'JSON_PARSE',
    }];
  }
}

function diagnosePythonFile(resolvedFile) {
  try {
    execFileSync('python3', ['-m', 'py_compile', resolvedFile], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 6000,
    });
    return [];
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return [];
    }
    const stderr = (err && err.stderr ? String(err.stderr) : '') || (err && err.message ? String(err.message) : '');
    const lineMatch = /line\\s+(\\d+)/i.exec(stderr);
    const line = lineMatch ? Math.max(1, Number(lineMatch[1])) : 1;
    const lines = stderr.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
    const msg = lines[lines.length - 1] || stderr || 'Python syntax error';
    return [{
      filePath: resolvedFile,
      line,
      column: 1,
      severity: 'error',
      message: msg,
      source: 'python',
      code: 'PY_SYNTAX',
    }];
  }
}

function diagnoseGoFile(resolvedFile) {
  try {
    execFileSync('go', ['vet', resolvedFile], {
      cwd: path.dirname(resolvedFile),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 8000,
    });
    return [];
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return [];
    }
    const stderr = err && err.stderr ? String(err.stderr) : '';
    const base = path.basename(resolvedFile);
    const diagnostics = [];
    for (const rawLine of stderr.split(/\\r?\\n/)) {
      const match = /^([^:\\n]+):(\\d+):(?:(\\d+):)?\\s*(.+)$/.exec(rawLine.trim());
      if (match && (match[1].endsWith(base) || path.resolve(path.dirname(resolvedFile), match[1]) === resolvedFile)) {
        diagnostics.push({
          filePath: resolvedFile,
          line: Math.max(1, Number(match[2])),
          column: match[3] ? Math.max(1, Number(match[3])) : 1,
          severity: 'error',
          message: match[4],
          source: 'go',
          code: 'GO_VET',
        });
      }
    }
    return diagnostics;
  }
}

function diagnoseRustFile(resolvedFile, workspaceDir) {
  const cargoRoot = findCargoRoot(resolvedFile, workspaceDir);
  if (!cargoRoot) return [];
  try {
    execFileSync('cargo', ['check', '--message-format=json', '--quiet'], {
      cwd: cargoRoot,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return [];
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return [];
    }
    const out = ((err && err.stdout ? String(err.stdout) : '') + '\\n' + (err && err.stderr ? String(err.stderr) : ''));
    const diagnostics = [];
    for (const line of out.split(/\\r?\\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const msgObj = JSON.parse(trimmed);
        if (msgObj.reason !== 'compiler-message' || !msgObj.message) continue;
        const spans = Array.isArray(msgObj.message.spans) ? msgObj.message.spans : [];
        const primary = spans.find((s) => s.is_primary) || spans[0];
        if (!primary || !primary.file_name) continue;
        const absSpanFile = path.resolve(cargoRoot, primary.file_name);
        if (absSpanFile !== resolvedFile) continue;
        diagnostics.push({
          filePath: resolvedFile,
          line: Math.max(1, Number(primary.line_start || 1)),
          column: Math.max(1, Number(primary.column_start || 1)),
          severity: msgObj.message.level === 'warning' ? 'warning' : 'error',
          message: String(msgObj.message.message || 'Rust compiler diagnostic'),
          source: 'rust',
          code: msgObj.message.code && msgObj.message.code.code ? String(msgObj.message.code.code) : 'RUSTC',
        });
      } catch {
        // ignore non-json line
      }
    }
    return diagnostics;
  }
}

const langServices = new Map();

function getOrCreateTsService(tsconfigPath, workspaceDir, targetFile) {
  const serviceKey = tsconfigPath || (workspaceDir ? path.resolve(workspaceDir) : path.dirname(targetFile));
  const baseDir = tsconfigPath ? path.dirname(tsconfigPath) : (workspaceDir ? path.resolve(workspaceDir) : path.dirname(targetFile));

  let state = langServices.get(serviceKey);
  if (!state) {
    let compilerOptions = {
      target: tsMod.ScriptTarget.ES2022,
      module: tsMod.ModuleKind.NodeNext,
      moduleResolution: tsMod.ModuleResolutionKind.NodeNext,
      strict: true,
      allowJs: true,
      checkJs: false,
      noEmit: true,
      skipLibCheck: true,
      esModuleInterop: true,
    };
    let rootFileList = [];
    if (tsconfigPath) {
      try {
        const cfgFile = tsMod.readConfigFile(tsconfigPath, tsMod.sys.readFile);
        if (cfgFile && !cfgFile.error && cfgFile.config) {
          const parsed = tsMod.parseJsonConfigFileContent(cfgFile.config, tsMod.sys, baseDir);
          if (parsed && parsed.options) {
            compilerOptions = { ...parsed.options, noEmit: true, skipLibCheck: true };
          }
          if (parsed && Array.isArray(parsed.fileNames)) {
            rootFileList = parsed.fileNames.map((f) => path.resolve(f));
          }
        }
      } catch {
        // Use fallback compilerOptions
      }
    }

    const rootFiles = new Set(rootFileList);
    rootFiles.add(targetFile);
    const fileCache = new Map();

    const syncFileEntry = (absPath, forceContentCheck) => {
      const existing = fileCache.get(absPath);
      if (!fs.existsSync(absPath)) {
        if (existing) fileCache.delete(absPath);
        return null;
      }
      try {
        const stat = fs.statSync(absPath);
        if (!forceContentCheck && existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
          return existing;
        }
        const text = fs.readFileSync(absPath, 'utf8');
        if (existing && existing.text === text) {
          existing.mtimeMs = stat.mtimeMs;
          existing.size = stat.size;
          return existing;
        }
        const nextVersion = existing ? existing.version + 1 : 1;
        const entry = { version: nextVersion, text, mtimeMs: stat.mtimeMs, size: stat.size };
        fileCache.set(absPath, entry);
        return entry;
      } catch {
        return existing || null;
      }
    };

    const lsHost = {
      getScriptFileNames: () => Array.from(state.rootFiles),
      getScriptVersion: (fileName) => {
        const norm = path.resolve(fileName);
        if (norm.includes(path.sep + 'typescript' + path.sep + 'lib' + path.sep)) return 'lib-1';
        const entry = fileCache.get(norm) || syncFileEntry(norm, false);
        return entry ? String(entry.version) : '0';
      },
      getScriptSnapshot: (fileName) => {
        const norm = path.resolve(fileName);
        if (norm.includes(path.sep + 'typescript' + path.sep + 'lib' + path.sep)) {
          const libText = tsMod.sys.readFile(norm);
          return libText !== undefined ? tsMod.ScriptSnapshot.fromString(libText) : undefined;
        }
        const entry = fileCache.get(norm) || syncFileEntry(norm, false);
        if (entry) {
          return tsMod.ScriptSnapshot.fromString(entry.text);
        }
        const diskText = tsMod.sys.readFile(norm);
        return diskText !== undefined ? tsMod.ScriptSnapshot.fromString(diskText) : undefined;
      },
      getCurrentDirectory: () => baseDir,
      getCompilationSettings: () => compilerOptions,
      getDefaultLibFileName: (options) => tsMod.getDefaultLibFilePath(options),
      fileExists: tsMod.sys.fileExists,
      readFile: tsMod.sys.readFile,
      readDirectory: tsMod.sys.readDirectory,
      directoryExists: tsMod.sys.directoryExists,
      getDirectories: tsMod.sys.getDirectories,
    };

    state = {
      service: null,
      rootFiles,
      fileCache,
      syncFileEntry,
    };
    state.service = tsMod.createLanguageService(lsHost, tsMod.createDocumentRegistry());
    langServices.set(serviceKey, state);
  }

  state.rootFiles.add(targetFile);
  for (const rf of state.rootFiles) {
    state.syncFileEntry(rf, rf === targetFile);
  }
  return state;
}

function diagnoseFile(filePath, workspaceDir) {
  const resolvedFile = path.resolve(filePath);
  if (!fs.existsSync(resolvedFile)) {
    throw new Error('File not found: ' + resolvedFile);
  }

  const ext = path.extname(resolvedFile).toLowerCase();
  if (ext === '.json') {
    return diagnoseJsonFile(resolvedFile);
  }
  if (ext === '.py') {
    return diagnosePythonFile(resolvedFile);
  }
  if (ext === '.go') {
    return diagnoseGoFile(resolvedFile);
  }
  if (ext === '.rs') {
    return diagnoseRustFile(resolvedFile, workspaceDir);
  }

  const tsExts = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
  if (!tsExts.has(ext)) {
    return [];
  }

  if (!tsMod) {
    throw new Error('TypeScript compiler package not found in workspace or runtime node_modules');
  }

  const tsconfigPath = findTsConfig(resolvedFile, workspaceDir);
  const state = getOrCreateTsService(tsconfigPath, workspaceDir, resolvedFile);
  const allDiags = [
    ...state.service.getSyntacticDiagnostics(resolvedFile),
    ...state.service.getSemanticDiagnostics(resolvedFile),
  ];
  const program = state.service.getProgram();
  const sourceFile = program ? program.getSourceFile(resolvedFile) : null;

  return allDiags.map((d) => {
    const diagFile = d.file || sourceFile;
    const start = diagFile && typeof d.start === 'number'
      ? diagFile.getLineAndCharacterOfPosition(d.start)
      : { line: 0, character: 0 };
    const end = diagFile && typeof d.start === 'number' && typeof d.length === 'number'
      ? diagFile.getLineAndCharacterOfPosition(d.start + d.length)
      : start;
    return {
      filePath: resolvedFile,
      line: start.line + 1,
      column: start.character + 1,
      endLine: end.line + 1,
      endColumn: end.character + 1,
      severity: mapSeverity(d.category),
      message: tsMod.flattenDiagnosticMessageText(d.messageText, '\\n'),
      source: 'typescript',
      code: d.code,
    };
  });
}

let rawBuf = Buffer.alloc(0);

function processFrames() {
  while (true) {
    const headerEnd = rawBuf.indexOf('\\r\\n\\r\\n');
    if (headerEnd === -1) break;
    const headerStr = rawBuf.slice(0, headerEnd).toString('ascii');
    const lenMatch = /Content-Length:\\s*(\\d+)/i.exec(headerStr);
    if (!lenMatch) {
      rawBuf = rawBuf.slice(headerEnd + 4);
      continue;
    }
    const contentLength = Number(lenMatch[1]);
    const bodyStart = headerEnd + 4;
    if (rawBuf.length < bodyStart + contentLength) {
      break;
    }
    const bodyBuf = rawBuf.slice(bodyStart, bodyStart + contentLength);
    rawBuf = rawBuf.slice(bodyStart + contentLength);

    let msg;
    try {
      msg = JSON.parse(bodyBuf.toString('utf8'));
    } catch {
      continue;
    }

    if (msg.method === 'initialize') {
      sendFrame({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          capabilities: { textDocumentSync: 1, diagnosticProvider: true },
          memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
        },
      });
    } else if (msg.method === 'omnikernel/diagnose') {
      try {
        const p = msg.params || {};
        const diagnostics = diagnoseFile(p.filePath, p.workspaceDir);
        sendFrame({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            diagnostics,
            memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
          },
        });
      } catch (err) {
        sendFrame({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err && err.message ? err.message : String(err) },
        });
      }
    } else if (msg.method === 'omnikernel/workspaceSymbols') {
      try {
        const p = msg.params || {};
        const workspaceDir = path.resolve(p.workspaceDir || process.cwd());
        const relFiles = Array.isArray(p.relFiles) ? p.relFiles : [];
        const overlays = (p.unsavedOverlays && typeof p.unsavedOverlays === 'object') ? p.unsavedOverlays : {};
        if (!tsMod) {
          sendFrame({
            jsonrpc: '2.0',
            id: msg.id,
            result: { ok: false, symbols: [], memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)) },
          });
        } else {
          const defs = [];
          const fileIdTokens = new Map();
          for (const rel of relFiles) {
            if (!/\\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(rel)) continue;
            const full = path.join(workspaceDir, rel);
            const isOverlay = Object.prototype.hasOwnProperty.call(overlays, rel);
            let text = '';
            if (isOverlay) {
              text = String(overlays[rel] || '');
            } else {
              try {
                if (!fs.existsSync(full) || fs.statSync(full).size > 512 * 1024) continue;
                text = fs.readFileSync(full, 'utf8');
              } catch {
                continue;
              }
            }
            const sf = tsMod.createSourceFile(rel, text, tsMod.ScriptTarget.Latest, true);
            const lines = text.split(/\\r?\\n/);
            const idsInFile = new Map();
            const isExported = (node) => {
              const mods = tsMod.canHaveModifiers && tsMod.canHaveModifiers(node) ? tsMod.getModifiers(node) : node.modifiers;
              return Boolean(mods && mods.some((m) => m.kind === tsMod.SyntaxKind.ExportKeyword));
            };
            const addSym = (node, name, kind, container) => {
              if (!name) return;
              const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              const lineNum = pos.line + 1;
              const colNum = pos.character + 1;
              const sig = String(lines[pos.line] || '').trim().slice(0, 120);
              defs.push({
                symbolId: rel + ':' + lineNum + ':' + (container ? container + '.' : '') + name,
                name,
                disambiguatedLabel: (container ? container + '.' : '') + name + ' (' + rel + ':' + lineNum + ')',
                kind,
                filePath: rel,
                line: lineNum,
                column: colNum,
                ...(container ? { container } : {}),
                signature: sig,
                exported: isExported(node) || Boolean(container),
                unsavedOverlay: isOverlay,
                referenceCount: 0,
                referencedByFiles: [],
                score: 0,
              });
            };
            const visit = (node, container) => {
              if (tsMod.isIdentifier(node)) {
                const nm = node.text;
                idsInFile.set(nm, (idsInFile.get(nm) || 0) + 1);
              }
              if (tsMod.isFunctionDeclaration(node) && node.name) {
                addSym(node, node.name.text, 'function', container);
              } else if (tsMod.isClassDeclaration(node) && node.name) {
                addSym(node, node.name.text, 'class', container);
                tsMod.forEachChild(node, (child) => {
                  if (tsMod.isMethodDeclaration(child) && child.name && tsMod.isIdentifier(child.name)) {
                    addSym(child, child.name.text, 'method', node.name.text);
                  }
                });
                return;
              } else if (tsMod.isInterfaceDeclaration(node) && node.name) {
                addSym(node, node.name.text, 'interface', container);
              } else if (tsMod.isTypeAliasDeclaration(node) && node.name) {
                addSym(node, node.name.text, 'type', container);
              } else if (tsMod.isEnumDeclaration(node) && node.name) {
                addSym(node, node.name.text, 'enum', container);
              } else if (tsMod.isVariableStatement(node) && isExported(node)) {
                for (const decl of node.declarationList.declarations) {
                  if (tsMod.isIdentifier(decl.name)) {
                    addSym(node, decl.name.text, 'const', container);
                  }
                }
              }
              tsMod.forEachChild(node, (child) => visit(child, container));
            };
            visit(sf, undefined);
            fileIdTokens.set(rel, idsInFile);
          }

          // Cross-file reference counting for graph ranking
          for (const d of defs) {
            let refCount = 0;
            const refFiles = [];
            for (const [fRel, idMap] of fileIdTokens.entries()) {
              const cnt = idMap.get(d.name) || 0;
              if (fRel === d.filePath) {
                if (cnt > 1) refCount += (cnt - 1);
              } else if (cnt > 0) {
                refCount += cnt;
                refFiles.push(fRel);
              }
            }
            d.referenceCount = refCount;
            d.referencedByFiles = refFiles.slice(0, 10);
          }

          sendFrame({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              ok: true,
              symbols: defs,
              memoryMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
            },
          });
        }
      } catch (err) {
        sendFrame({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err && err.message ? err.message : String(err) },
        });
      }
    } else if (msg.method === 'shutdown') {
      sendFrame({ jsonrpc: '2.0', id: msg.id, result: null });
    } else if (msg.method === 'exit') {
      process.exit(0);
    }
  }
}

process.stdin.on('data', (chunk) => {
  rawBuf = Buffer.concat([rawBuf, chunk]);
  processFrames();
});
process.stdin.on('end', () => process.exit(0));
`;

export interface LspManagerOptions {
  workspaceDir?: string;
  idleSleepMs?: number;
}

export interface DiagnoseResult {
  diagnostics: LspDiagnostic[];
  formatted: string;
  status: LspStatus;
}

interface PendingLspRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class LspManager {
  private readonly defaultWorkspaceDir: string;
  private readonly explicitIdleSleepMs?: number;

  private state: LspStatus['state'] = 'sleeping';
  private worker: ChildProcessWithoutNullStreams | null = null;
  private wakePromise: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private inFlightCount = 0;
  private lastUsedAt = 0;
  private memoryMb = 0;
  private nextRequestId = 1;
  private readBuffer = Buffer.alloc(0);
  private readonly pending = new Map<number, PendingLspRequest>();

  constructor(options: LspManagerOptions = {}) {
    this.defaultWorkspaceDir = options.workspaceDir
      ? path.resolve(options.workspaceDir)
      : process.cwd();
    if (
      typeof options.idleSleepMs === 'number' &&
      Number.isFinite(options.idleSleepMs) &&
      options.idleSleepMs > 0
    ) {
      this.explicitIdleSleepMs = Math.floor(options.idleSleepMs);
    }
  }

  private getIdleSleepMs(): number {
    if (this.explicitIdleSleepMs !== undefined) {
      return this.explicitIdleSleepMs;
    }
    const envRaw = process.env.OMNIKERNEL_LSP_IDLE_MS;
    if (envRaw && envRaw.trim()) {
      const parsed = Number(envRaw.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.floor(parsed);
      }
    }
    return DEFAULT_IDLE_SLEEP_MS;
  }

  getStatus(): LspStatus {
    const idleSleepMs = this.getIdleSleepMs();
    if (this.state === 'sleeping' || !this.worker || this.worker.exitCode !== null) {
      return {
        active: false,
        state: this.state === 'error' ? 'error' : 'sleeping',
        servers: [],
        totalMemoryMb: 0,
      };
    }

    return {
      active: this.state === 'ready' || this.state === 'starting',
      state: this.state,
      servers: [
        {
          language: 'typescript',
          command: 'node (typescript-lsp-stdio)',
          ...(this.worker.pid ? { pid: this.worker.pid } : {}),
          memoryMb: this.memoryMb,
          lastUsedAt: this.lastUsedAt,
          idleSleepMs,
        },
      ],
      totalMemoryMb: this.memoryMb,
    };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (this.inFlightCount > 0) {
      return;
    }
    const idleSleepMs = this.getIdleSleepMs();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlightCount === 0) {
        void this.sleep();
      }
    }, idleSleepMs);
    this.idleTimer.unref?.();
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      this.pending.delete(id);
      req.reject(err);
    }
  }

  private processIncomingFrames(): void {
    while (true) {
      const headerEnd = this.readBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        break;
      }
      const headerStr = this.readBuffer.subarray(0, headerEnd).toString('ascii');
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!lenMatch) {
        this.readBuffer = this.readBuffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(lenMatch[1]);
      const bodyStart = headerEnd + 4;
      if (this.readBuffer.length < bodyStart + contentLength) {
        break;
      }

      const bodyBuf = this.readBuffer.subarray(bodyStart, bodyStart + contentLength);
      this.readBuffer = this.readBuffer.subarray(bodyStart + contentLength);

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);

        if (msg.error && typeof msg.error === 'object') {
          const errObj = msg.error as Record<string, unknown>;
          entry.reject(
            new Error(
              typeof errObj.message === 'string'
                ? errObj.message
                : JSON.stringify(msg.error),
            ),
          );
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  private sendRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.worker || !this.worker.stdin.writable) {
        reject(new Error(`LSP worker is not running for ${method}`));
        return;
      }

      const id = this.nextRequestId;
      this.nextRequestId += 1;

      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      const json = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      const byteLen = Buffer.byteLength(json, 'utf8');
      const frame = `Content-Length: ${byteLen}\r\n\r\n${json}`;
      this.worker.stdin.write(frame, 'utf8');
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.worker || !this.worker.stdin.writable) {
      return;
    }
    const json = JSON.stringify({ jsonrpc: '2.0', method, params });
    const byteLen = Buffer.byteLength(json, 'utf8');
    this.worker.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
  }

  private async ensureAwake(workspaceDir: string): Promise<void> {
    if (this.state === 'ready' && this.worker && this.worker.exitCode === null) {
      return;
    }
    if (this.wakePromise) {
      return this.wakePromise;
    }

    this.wakePromise = (async () => {
      this.state = 'starting';
      this.readBuffer = Buffer.alloc(0);

      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', CHILD_LSP_WORKER_SOURCE, workspaceDir, this.defaultWorkspaceDir, process.cwd()],
        {
          cwd: workspaceDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: process.env,
        },
      );

      this.worker = child;

      child.stdout.on('data', (chunk: Buffer) => {
        this.readBuffer = Buffer.concat([this.readBuffer, chunk]);
        this.processIncomingFrames();
      });

      child.on('error', (err) => {
        this.state = 'error';
        this.rejectAllPending(err);
      });

      child.on('exit', () => {
        if (this.worker === child) {
          this.worker = null;
          this.state = 'sleeping';
          this.memoryMb = 0;
          this.rejectAllPending(new Error('LSP worker exited'));
        }
      });

      try {
        const initRes = (await this.sendRpc('initialize', {
          processId: process.pid,
          rootUri: null,
          capabilities: {},
        })) as Record<string, unknown> | undefined;

        this.sendNotification('initialized', {});
        this.lastUsedAt = Date.now();
        this.memoryMb =
          initRes && typeof initRes.memoryMb === 'number' ? initRes.memoryMb : 32;
        this.state = 'ready';
      } catch (err) {
        this.state = 'error';
        await this.sleep();
        throw err;
      }
    })();

    try {
      await this.wakePromise;
    } finally {
      this.wakePromise = null;
    }
  }

  async diagnose(filePath: string, workspaceDir?: string): Promise<DiagnoseResult> {
    const resolvedWorkspace = workspaceDir
      ? path.resolve(workspaceDir)
      : this.defaultWorkspaceDir;
    const resolvedFile = path.resolve(resolvedWorkspace, filePath);

    if (!fs.existsSync(resolvedFile)) {
      throw new Error(`File not found for LSP diagnosis: ${resolvedFile}`);
    }

    this.inFlightCount += 1;
    this.clearIdleTimer();

    try {
      await this.ensureAwake(resolvedWorkspace);
      this.lastUsedAt = Date.now();

      const response = (await this.sendRpc('omnikernel/diagnose', {
        filePath: resolvedFile,
        workspaceDir: resolvedWorkspace,
      })) as { diagnostics?: LspDiagnostic[]; memoryMb?: number };

      this.lastUsedAt = Date.now();
      if (typeof response?.memoryMb === 'number') {
        this.memoryMb = response.memoryMb;
      }

      const diagnostics = Array.isArray(response?.diagnostics) ? response.diagnostics : [];
      const formatted = this.formatDiagnosticsForAgent(diagnostics);

      return {
        diagnostics,
        formatted,
        status: this.getStatus(),
      };
    } finally {
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (this.inFlightCount === 0 && this.state === 'ready') {
        this.resetIdleTimer();
      }
    }
  }

  async extractWorkspaceSymbols(
    workspaceDir: string,
    options: { relFiles: string[]; unsavedOverlays?: Record<string, string> },
  ): Promise<{ ok: boolean; symbols: RepoSymbolEntry[]; status: LspStatus }> {
    const resolvedWorkspace = path.resolve(workspaceDir || this.defaultWorkspaceDir);
    this.inFlightCount += 1;
    this.clearIdleTimer();
    try {
      await this.ensureAwake(resolvedWorkspace);
      this.lastUsedAt = Date.now();
      const response = (await this.sendRpc('omnikernel/workspaceSymbols', {
        workspaceDir: resolvedWorkspace,
        relFiles: options.relFiles,
        unsavedOverlays: options.unsavedOverlays ?? {},
      })) as { ok?: boolean; symbols?: RepoSymbolEntry[]; memoryMb?: number };
      this.lastUsedAt = Date.now();
      if (typeof response?.memoryMb === 'number') {
        this.memoryMb = response.memoryMb;
      }
      return {
        ok: response?.ok === true,
        symbols: Array.isArray(response?.symbols) ? response.symbols : [],
        status: this.getStatus(),
      };
    } finally {
      this.inFlightCount = Math.max(0, this.inFlightCount - 1);
      if (this.inFlightCount === 0 && this.state === 'ready') {
        this.resetIdleTimer();
      }
    }
  }

  formatDiagnosticsForAgent(diagnostics: LspDiagnostic[]): string {
    if (!diagnostics || diagnostics.length === 0) {
      return 'No LSP diagnostics found.';
    }
    return diagnostics
      .map((d) => {
        const codePart =
          d.code !== undefined
            ? d.source === 'typescript'
              ? ` (TS${d.code})`
              : ` (${d.code})`
            : '';
        return `[${d.severity.toUpperCase()}] ${d.filePath}:${d.line}:${d.column}${codePart}: ${d.message}`;
      })
      .join('\n');
  }

  async sleep(): Promise<LspStatus> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const child = this.worker;
    this.worker = null;
    this.state = 'sleeping';
    this.memoryMb = 0;
    this.readBuffer = Buffer.alloc(0);
    this.rejectAllPending(new Error('LSP worker entered sleep mode'));

    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 400);

        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });

        try {
          if (child.stdin.writable) {
            const exitJson = JSON.stringify({ jsonrpc: '2.0', method: 'exit', params: {} });
            child.stdin.write(
              `Content-Length: ${Buffer.byteLength(exitJson, 'utf8')}\r\n\r\n${exitJson}`,
            );
            child.stdin.end();
          }
          child.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    return this.getStatus();
  }
}
