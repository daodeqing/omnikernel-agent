import fs from 'node:fs';
import nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentExtensionRunner } from '../harness/agent-loop.js';
import type { ToolRegistry } from '../harness/tool-registry.js';
import type {
  ExtensionSummary,
  StreamEventType,
  ToolDefinition,
  ToolResult,
} from '../types.js';

export interface ExtensionMeta {
  name?: string;
  version?: string;
  description?: string;
}

export interface ExtensionEventDecision {
  blocked?: boolean;
  allow?: boolean;
  reason?: string;
  modifiedArgs?: Record<string, unknown>;
  injectedNote?: string;
}

export interface ExtensionApi {
  readonly id: string;
  setMeta(meta: ExtensionMeta): void;
  registerTool(
    def: Omit<ToolDefinition, 'core' | 'schemaTokens'> & {
      parameters?: ToolDefinition['parameters'];
    },
    handler: (
      args: Record<string, unknown>,
      ctx: { sessionId: string; workspaceDir: string; permissionMode: string },
    ) => Promise<unknown> | unknown,
  ): void;
  on(
    event: string,
    handler: (
      payload: Record<string, unknown>,
    ) => Promise<ExtensionEventDecision | void> | ExtensionEventDecision | void,
  ): void;
  registerCommand(
    name: string,
    handler: (
      argsText: string,
      ctx: Record<string, unknown>,
    ) => Promise<string | void> | string | void,
  ): void;
}

type EsbuildTransformFn = (
  input: string,
  options?: Record<string, unknown>,
) => Promise<{ code: string }>;

const EVENT_ALIASES: Record<string, string[]> = {
  tool_call: ['tool_call', 'PreToolUse'],
  PreToolUse: ['PreToolUse', 'tool_call'],
  tool_result: ['tool_result', 'PostToolUse'],
  PostToolUse: ['PostToolUse', 'tool_result'],
  turn_end: ['turn_end', 'TurnEnd'],
  TurnEnd: ['TurnEnd', 'turn_end'],
};

const EMBEDDED_GUIDE_FALLBACK = `# OmniKernel TypeScript Extension API
Place .ts/.js/.mjs extensions in <workspaceDir>/.omnikernel/extensions/ or <dataDir>/extensions/.
Export activate(api) and use api.registerTool(def, handler), api.on('PreToolUse' | 'PostToolUse' | 'TurnEnd', handler), and api.registerCommand(name, handler).
Reload live mid-session with /reload or POST /api/extensions/reload.`;

let cachedEsbuildTransform: EsbuildTransformFn | null | undefined;

function resolveEsbuildTransform(): EsbuildTransformFn | null {
  if (cachedEsbuildTransform !== undefined) {
    return cachedEsbuildTransform;
  }

  const probePaths: string[] = [import.meta.url];
  try {
    probePaths.push(pathToFileURL(path.join(process.cwd(), 'package.json')).href);
  } catch {
    // ignore
  }

  for (const base of probePaths) {
    try {
      const req = nodeModule.createRequire(base);
      const pkgName = 'esbuild';
      const esb = req(pkgName) as { transform?: EsbuildTransformFn };
      if (typeof esb?.transform === 'function') {
        cachedEsbuildTransform = esb.transform;
        return cachedEsbuildTransform;
      }
    } catch {
      // try next base
    }
  }

  cachedEsbuildTransform = null;
  return null;
}

async function transpileTypeScript(source: string, filePath: string): Promise<string> {
  const esbuildTransform = resolveEsbuildTransform();
  if (esbuildTransform) {
    const result = await esbuildTransform(source, {
      loader: 'ts',
      format: 'esm',
      target: 'node24',
      sourcefile: filePath,
    });
    return result.code;
  }

  if (typeof nodeModule.stripTypeScriptTypes === 'function') {
    return nodeModule.stripTypeScriptTypes(source, { mode: 'transform' });
  }

  throw new Error('Neither esbuild nor Node.js stripTypeScriptTypes is available for TS transpilation');
}

export class ExtensionManager implements AgentExtensionRunner {
  private readonly dataDir: string;
  private workspaceDir: string;
  private readonly toolRegistry: ToolRegistry;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  private summaries: ExtensionSummary[] = [];
  private readonly registeredToolNames = new Set<string>();
  private readonly eventHandlers = new Map<
    string,
    Array<{
      extensionId: string;
      handler: (
        payload: Record<string, unknown>,
      ) => Promise<ExtensionEventDecision | void> | ExtensionEventDecision | void;
    }>
  >();
  private readonly commands = new Map<
    string,
    {
      extensionId: string;
      handler: (
        argsText: string,
        ctx: Record<string, unknown>,
      ) => Promise<string | void> | string | void;
    }
  >();
  private reloadCounter = 0;
  private readonly enabled: () => boolean;

  constructor(deps: {
    enabled?: () => boolean;
    dataDir: string;
    workspaceDir: string;
    toolRegistry: ToolRegistry;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.enabled = deps.enabled ?? (() => true);
    this.dataDir = path.resolve(deps.dataDir);
    this.workspaceDir = path.resolve(deps.workspaceDir);
    this.toolRegistry = deps.toolRegistry;
    this.emitEvent = deps.emitEvent;
  }

  setWorkspaceDir(workspaceDir: string): void {
    this.workspaceDir = path.resolve(workspaceDir);
  }

  private discoverExtensionFiles(): string[] {
    const dirs = [
      path.join(this.workspaceDir, '.omnikernel', 'extensions'),
      path.join(this.dataDir, 'extensions'),
    ];
    const seen = new Set<string>();
    const files: string[] = [];

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) {
        continue;
      }
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      const sorted = entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .filter((name) => /\.(?:ts|mts|js|mjs)$/i.test(name) && !name.endsWith('.d.ts'))
        .sort((a, b) => a.localeCompare(b));

      for (const name of sorted) {
        const fullPath = path.resolve(dir, name);
        if (!seen.has(fullPath)) {
          seen.add(fullPath);
          files.push(fullPath);
        }
      }
    }

    return files;
  }

  private clearPreviousRegistrations(): void {
    if (this.registeredToolNames.size > 0) {
      const toRemove = new Set(this.registeredToolNames);
      this.toolRegistry.unregisterToolsByPredicate((def) => toRemove.has(def.name));
      this.registeredToolNames.clear();
    }
    this.eventHandlers.clear();
    this.commands.clear();
    this.summaries = [];
  }

  unload(): void {
    this.reloadCounter++;
    this.clearPreviousRegistrations();
  }

  async reload(options?: { sessionId?: string; workspaceDir?: string }): Promise<ExtensionSummary[]> {
    if (options?.workspaceDir) {
      this.workspaceDir = path.resolve(options.workspaceDir);
    }

    this.unload();
    if (!this.enabled()) return [];
    const epoch = this.reloadCounter;
    const active = () => epoch === this.reloadCounter && this.enabled();

    const files = this.discoverExtensionFiles();
    const cacheDir = path.join(this.dataDir, '.ext-cache');
    if (files.length > 0) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }

    const reloadStamp = `${Date.now()}_${this.reloadCounter}`;
    const loadedSummaries: ExtensionSummary[] = [];

    for (const filePath of files) {
      if (!active()) return [];
      const extName = path.basename(filePath, path.extname(filePath));
      const safeName = extName.replace(/[^A-Za-z0-9._-]/g, '_');
      const toolsRegistered: string[] = [];
      const hooksRegistered: string[] = [];
      const meta: ExtensionMeta = {
        name: extName,
        version: '0.1.0',
      };

      try {
        let importTarget = filePath;
        if (/\.m?ts$/i.test(filePath)) {
          const source = fs.readFileSync(filePath, 'utf8');
          const jsCode = await transpileTypeScript(source, filePath);
          if (!active()) return [];
          const cachedFile = path.join(cacheDir, `${safeName}.ts.mjs`);
          fs.writeFileSync(cachedFile, jsCode, 'utf8');
          importTarget = cachedFile;
        }

        const moduleUrl = `${pathToFileURL(importTarget).href}?t=${reloadStamp}`;
        const loadedMod = (await import(moduleUrl)) as {
          metadata?: ExtensionMeta;
          activate?: (api: ExtensionApi) => Promise<void> | void;
          setup?: (api: ExtensionApi) => Promise<void> | void;
          default?: ((api: ExtensionApi) => Promise<void> | void) | {
            activate?: (api: ExtensionApi) => Promise<void> | void;
          };
        };

        if (!active()) return [];
        if (loadedMod.metadata && typeof loadedMod.metadata === 'object') {
          if (loadedMod.metadata.name) meta.name = loadedMod.metadata.name;
          if (loadedMod.metadata.version) meta.version = loadedMod.metadata.version;
          if (loadedMod.metadata.description) meta.description = loadedMod.metadata.description;
        }

        const api: ExtensionApi = {
          id: extName,
          setMeta: (nextMeta) => {
            if (nextMeta.name) meta.name = nextMeta.name;
            if (nextMeta.version) meta.version = nextMeta.version;
            if (nextMeta.description) meta.description = nextMeta.description;
          },
          registerTool: (def, handler) => {
            if (!active()) return;
            const normalizedDef: ToolDefinition = {
              ...def,
              parameters: def.parameters ?? { type: 'object', properties: {} },
              core: false,
              geneId: def.geneId ?? 'ts_extensions',
              category: def.category ?? 'extension',
              keywords:
                Array.isArray(def.keywords) && def.keywords.length > 0
                  ? def.keywords
                  : [def.name, extName, 'extension'],
              schemaTokens: 0,
            };

            this.registeredToolNames.add(normalizedDef.name);
            toolsRegistered.push(normalizedDef.name);

            this.toolRegistry.registerLazyTool(normalizedDef, async (args, ctx) => {
              if (!active()) throw new Error('Plugin disabled or reloaded');
              const out = await handler(args, {
                sessionId: ctx.sessionId,
                workspaceDir: ctx.workspaceDir,
                permissionMode: ctx.permissionMode,
              });

              if (
                out &&
                typeof out === 'object' &&
                'ok' in out &&
                'output' in out
              ) {
                return out as ToolResult;
              }

              return {
                toolCallId: '',
                name: normalizedDef.name,
                ok: true,
                output: typeof out === 'string' ? out : JSON.stringify(out ?? null),
              };
            });
          },
          on: (event, handler) => {
            if (!active()) return;
            hooksRegistered.push(event);
            const list = this.eventHandlers.get(event) ?? [];
            list.push({ extensionId: extName, handler });
            this.eventHandlers.set(event, list);
          },
          registerCommand: (name, handler) => {
            if (!active()) return;
            const cmdName = name.startsWith('/') ? name.slice(1) : name;
            this.commands.set(cmdName, { extensionId: extName, handler });
          },
        };

        const activator =
          typeof loadedMod.activate === 'function'
            ? loadedMod.activate
            : typeof loadedMod.setup === 'function'
              ? loadedMod.setup
              : typeof loadedMod.default === 'function'
                ? loadedMod.default
                : loadedMod.default && typeof loadedMod.default.activate === 'function'
                  ? loadedMod.default.activate
                  : null;

        if (!activator) {
          throw new Error(
            `Extension ${path.basename(filePath)} must export activate(api), setup(api), or default function(api)`,
          );
        }

        await activator(api);

        loadedSummaries.push({
          id: extName,
          name: meta.name || extName,
          filePath,
          ...(meta.version ? { version: meta.version } : {}),
          ...(meta.description ? { description: meta.description } : {}),
          enabled: true,
          loadedAt: Date.now(),
          toolsRegistered,
          hooksRegistered,
        });
      } catch (error) {
        loadedSummaries.push({
          id: extName,
          name: meta.name || extName,
          filePath,
          ...(meta.version ? { version: meta.version } : {}),
          ...(meta.description ? { description: meta.description } : {}),
          enabled: false,
          loadedAt: Date.now(),
          toolsRegistered,
          hooksRegistered,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (!active()) return [];
    this.summaries = loadedSummaries;
    const emitSessionId = options?.sessionId || 'default-session';
    this.emitEvent?.(emitSessionId, 'extension.reloaded', {
      extensions: loadedSummaries,
      count: loadedSummaries.length,
      toolsCount: this.registeredToolNames.size,
      reloadedAt: Date.now(),
    });

    return this.listExtensions();
  }

  listExtensions(): ExtensionSummary[] {
    return this.summaries.map((s) => ({
      ...s,
      toolsRegistered: [...s.toolsRegistered],
      hooksRegistered: [...s.hooksRegistered],
    }));
  }

  async runEvent(
    event: string,
    payload: Record<string, unknown>,
  ): Promise<{
    blocked?: boolean;
    reason?: string;
    modifiedArgs?: Record<string, unknown>;
    injectedNote?: string;
  } | void> {
    const epoch = this.reloadCounter;
    const keys = EVENT_ALIASES[event] ?? [event];
    const matching: Array<{
      extensionId: string;
      handler: (
        payload: Record<string, unknown>,
      ) => Promise<ExtensionEventDecision | void> | ExtensionEventDecision | void;
    }> = [];

    for (const k of keys) {
      const entries = this.eventHandlers.get(k);
      if (entries) {
        matching.push(...entries);
      }
    }

    if (matching.length === 0) {
      return undefined;
    }

    let currentPayload = { ...payload };
    let modifiedArgs: Record<string, unknown> | undefined;
    const notes: string[] = [];

    for (const entry of matching) {
      try {
        if (epoch !== this.reloadCounter || !this.enabled()) return;
        const res = await entry.handler(currentPayload);
        if (epoch !== this.reloadCounter || !this.enabled()) return;
        if (!res || typeof res !== 'object') {
          continue;
        }
        if (res.modifiedArgs && typeof res.modifiedArgs === 'object') {
          modifiedArgs = res.modifiedArgs;
          currentPayload = { ...currentPayload, toolArgs: res.modifiedArgs };
        }
        if (typeof res.injectedNote === 'string' && res.injectedNote.trim()) {
          notes.push(res.injectedNote.trim());
        }
        if (res.blocked === true || res.allow === false) {
          return {
            blocked: true,
            reason:
              res.reason ||
              `Blocked by extension '${entry.extensionId}' on event '${event}'`,
            ...(modifiedArgs ? { modifiedArgs } : {}),
            ...(notes.length > 0 ? { injectedNote: notes.join('\n') } : {}),
          };
        }
      } catch {
        // Extensions fail-open on unexpected runtime exception unless explicitly blocking
      }
    }

    if (modifiedArgs || notes.length > 0) {
      return {
        blocked: false,
        ...(modifiedArgs ? { modifiedArgs } : {}),
        ...(notes.length > 0 ? { injectedNote: notes.join('\n') } : {}),
      };
    }

    return undefined;
  }

  async runCommand(
    name: string,
    argsText = '',
    ctx: Record<string, unknown> = {},
  ): Promise<{ found: boolean; output?: string; error?: string }> {
    const cmdName = name.startsWith('/') ? name.slice(1) : name;
    const entry = this.enabled() && this.commands.get(cmdName);
    if (!entry) {
      return { found: false };
    }
    try {
      const result = await entry.handler(argsText, ctx);
      return {
        found: true,
        output: typeof result === 'string' ? result : `Command /${cmdName} executed`,
      };
    } catch (error) {
      return {
        found: true,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  getExtensionGuide(): string {
    const candidates = [
      path.join(this.workspaceDir, 'docs', 'EXTENSION_API.md'),
      path.join(process.cwd(), 'docs', 'EXTENSION_API.md'),
    ];
    try {
      const moduleDir = path.dirname(fileURLToPath(import.meta.url));
      candidates.push(path.resolve(moduleDir, '..', '..', 'docs', 'EXTENSION_API.md'));
      candidates.push(path.resolve(moduleDir, '..', 'docs', 'EXTENSION_API.md'));
    } catch {
      // ignore
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return fs.readFileSync(candidate, 'utf8');
        }
      } catch {
        // try next
      }
    }

    return EMBEDDED_GUIDE_FALLBACK;
  }
}
