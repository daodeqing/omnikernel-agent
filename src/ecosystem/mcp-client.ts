import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { CoreExecutionContext } from '../harness/core-tools.js';
import type { ToolRegistry } from '../harness/tool-registry.js';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  McpServerRecord,
  McpToolSummary,
  McpTransport,
  McpUiResource,
  ToolJsonSchema,
} from '../types.js';

const MCP_SERVERS_KV_KEY = 'mcp:servers';
const DEFAULT_RPC_TIMEOUT_MS = 20_000;

export function computeMcpConfigHash(server: Pick<McpServerRecord, 'transport' | 'command' | 'args' | 'env' | 'url' | 'headers'>): string {
  const payload = {
    transport: server.transport,
    command: server.command ?? '',
    args: Array.isArray(server.args) ? server.args : [],
    envKeys: server.env ? Object.keys(server.env).sort() : [],
    url: server.url ?? '',
    headerKeys: server.headers ? Object.keys(server.headers).sort() : [],
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

interface StdioTransportState {
  kind: 'stdio';
  child: ChildProcessWithoutNullStreams;
  buffer: Buffer;
  pending: Map<number, PendingRpc>;
  nextId: number;
  stderrTail: string;
}

interface HttpTransportState {
  kind: 'http';
  url: string;
  headers: Record<string, string>;
  sessionId?: string;
  nextId: number;
}

type ActiveConnection = StdioTransportState | HttpTransportState;

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'tool';
}

function normalizeInputSchema(raw: unknown): ToolJsonSchema {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const properties =
      obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
        ? (obj.properties as Record<string, Record<string, unknown>>)
        : {};
    const required = Array.isArray(obj.required)
      ? obj.required.filter((r): r is string => typeof r === 'string')
      : undefined;
    return {
      type: 'object',
      properties,
      ...(required && required.length > 0 ? { required } : {}),
    };
  }
  return { type: 'object', properties: {} };
}

function formatToolCallOutput(result: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
        const res = block.resource as Record<string, unknown>;
        if (typeof res.text === 'string') parts.push(res.text);
        else parts.push(JSON.stringify(res));
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  }
  if (parts.length > 0) {
    return parts.join('\n');
  }
  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent);
  }
  return JSON.stringify(result);
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class McpClientManager {
  private readonly db: OmniDatabase;
  private readonly toolRegistry: ToolRegistry;
  private readonly safetyGuard?: SafetyGuard;
  private readonly geneCatalog?: GeneCatalog;
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly runtimeMeta = new Map<
    string,
    {
      status: McpServerRecord['status'];
      tools: McpToolSummary[];
      lastError?: string;
      lastConnectedAt?: number;
      supportsElicitation?: boolean;
      supportsUiResources?: boolean;
      uiResources?: McpUiResource[];
    }
  >();

  constructor(deps: {
    db: OmniDatabase;
    toolRegistry: ToolRegistry;
    safetyGuard?: SafetyGuard;
    geneCatalog?: GeneCatalog;
  }) {
    this.db = deps.db;
    this.toolRegistry = deps.toolRegistry;
    this.safetyGuard = deps.safetyGuard;
    this.geneCatalog = deps.geneCatalog;
  }

  isMcpAppsEnabled(): boolean {
    return Boolean(this.geneCatalog?.isEnabled('mcp_apps'));
  }

  private loadPersistedConfigs(): McpServerRecord[] {
    const stored = this.db.getSetting<McpServerRecord[]>(MCP_SERVERS_KV_KEY, []);
    if (!Array.isArray(stored)) return [];
    return stored.map((item) => {
      const normalized: McpServerRecord = {
        ...item,
        transport: item.transport === 'http' ? 'http' : 'stdio',
        enabled: item.enabled !== false,
        status: 'disconnected',
        toolsCount: 0,
      };
      normalized.configHash = computeMcpConfigHash(normalized);
      return normalized;
    });
  }

  private savePersistedConfigs(records: McpServerRecord[]): void {
    const sanitized = records.map((r) => ({
      id: r.id,
      name: r.name,
      transport: r.transport,
      ...(r.command ? { command: r.command } : {}),
      ...(Array.isArray(r.args) ? { args: r.args } : {}),
      ...(r.env ? { env: r.env } : {}),
      ...(r.url ? { url: r.url } : {}),
      ...(r.headers ? { headers: r.headers } : {}),
      ...(r.trustedConfigHash ? { trustedConfigHash: r.trustedConfigHash } : {}),
      configHash: computeMcpConfigHash(r),
      enabled: r.enabled,
      status: 'disconnected' as const,
      toolsCount: 0,
    }));
    this.db.setSetting(MCP_SERVERS_KV_KEY, sanitized);
  }

  listServers(): McpServerRecord[] {
    const base = this.loadPersistedConfigs();
    return base.map((srv) => {
      const meta = this.runtimeMeta.get(srv.id);
      if (!meta) return srv;
      return {
        ...srv,
        status: meta.status,
        tools: meta.tools,
        toolsCount: meta.tools.length,
        ...(meta.lastError ? { lastError: meta.lastError } : {}),
        ...(meta.lastConnectedAt ? { lastConnectedAt: meta.lastConnectedAt } : {}),
        supportsElicitation: Boolean(meta.supportsElicitation),
        supportsUiResources: Boolean(meta.supportsUiResources),
        ...(meta.uiResources ? { uiResources: meta.uiResources } : {}),
      };
    });
  }

  hasConnectedElicitationSupport(): boolean {
    for (const meta of this.runtimeMeta.values()) {
      if (meta.status === 'connected' && meta.supportsElicitation) {
        return true;
      }
    }
    return false;
  }

  getServer(id: string): McpServerRecord | undefined {
    return this.listServers().find((s) => s.id === id);
  }

  async upsertServer(input: {
    id?: string;
    name: string;
    transport: McpTransport;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
    enabled?: boolean;
  }): Promise<McpServerRecord> {
    const name = input.name.trim();
    if (!name) {
      throw new Error('MCP server name is required');
    }
    const transport: McpTransport = input.transport === 'http' ? 'http' : 'stdio';
    if (transport === 'stdio' && !input.command?.trim()) {
      throw new Error('Stdio MCP server requires command');
    }
    if (transport === 'http' && !input.url?.trim()) {
      throw new Error('HTTP MCP server requires url');
    }

    const list = this.loadPersistedConfigs();
    const id = input.id?.trim() || `mcp_${crypto.randomUUID().slice(0, 8)}`;

    if (this.connections.has(id)) {
      await this.disconnectServer(id);
    }

    const existing = list.find((s) => s.id === id);
    const next: McpServerRecord = {
      id,
      name,
      transport,
      ...(transport === 'stdio'
        ? {
            command: input.command!.trim(),
            args: Array.isArray(input.args) ? input.args.map(String) : [],
            ...(input.env ? { env: input.env } : {}),
          }
        : {
            url: input.url!.trim(),
            ...(input.headers ? { headers: input.headers } : {}),
          }),
      enabled: input.enabled !== false,
      status: 'disconnected',
      toolsCount: 0,
      ...(existing?.trustedConfigHash ? { trustedConfigHash: existing.trustedConfigHash } : {}),
    };
    next.configHash = computeMcpConfigHash(next);

    const idx = list.findIndex((s) => s.id === id);
    if (idx >= 0) {
      list[idx] = next;
    } else {
      list.push(next);
    }
    this.savePersistedConfigs(list);
    this.runtimeMeta.delete(id);
    return this.getServer(id) ?? next;
  }

  async removeServer(id: string): Promise<boolean> {
    await this.disconnectServer(id);
    this.runtimeMeta.delete(id);
    const list = this.loadPersistedConfigs();
    const filtered = list.filter((s) => s.id !== id);
    if (filtered.length === list.length) {
      return false;
    }
    this.savePersistedConfigs(filtered);
    return true;
  }

  async disconnectServer(id: string): Promise<McpServerRecord | undefined> {
    this.unregisterServerTools(id);
    const conn = this.connections.get(id);
    this.connections.delete(id);

    if (conn?.kind === 'stdio') {
      for (const [, p] of conn.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('MCP server disconnected'));
      }
      conn.pending.clear();
      try {
        conn.child.kill('SIGTERM');
        setTimeout(() => {
          if (!conn.child.killed) {
            try {
              conn.child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 400).unref();
      } catch {
        // ignore
      }
    }

    const existing = this.loadPersistedConfigs().find((s) => s.id === id);
    if (!existing) return undefined;
    this.runtimeMeta.set(id, {
      status: 'disconnected',
      tools: [],
    });
    return this.getServer(id);
  }

  async shutdownAll(): Promise<void> {
    const ids = [...this.connections.keys()];
    await Promise.all(ids.map((id) => this.disconnectServer(id).catch(() => undefined)));
  }

  private unregisterServerTools(serverId: string): void {
    const marker = `mcp_server:${serverId}`;
    this.toolRegistry.unregisterToolsByPredicate(
      (def) => Array.isArray(def.keywords) && def.keywords.includes(marker),
    );
  }

  private openStdioConnection(server: McpServerRecord): StdioTransportState {
    if (!server.command) {
      throw new Error('Missing stdio command');
    }
    const child = spawn(server.command, server.args ?? [], {
      env: {
        ...process.env,
        ...(server.env ?? {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const state: StdioTransportState = {
      kind: 'stdio',
      child,
      buffer: Buffer.alloc(0),
      pending: new Map(),
      nextId: 1,
      stderrTail: '',
    };

    const rejectAll = (err: Error) => {
      for (const [, p] of state.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      state.pending.clear();
    };

    const handleMessage = (rawJson: string) => {
      const trimmed = rawJson.trim();
      if (!trimmed) return;
      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(trimmed) as JsonRpcResponse;
      } catch {
        return;
      }
      if (msg.id === undefined || msg.id === null) return;
      const numericId = Number(msg.id);
      const pending = state.pending.get(numericId);
      if (!pending) return;
      state.pending.delete(numericId);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || `MCP RPC error ${msg.error.code ?? -1}`));
      } else {
        pending.resolve(msg.result ?? {});
      }
    };

    const drainStdioBuffer = () => {
      while (state.buffer.length > 0) {
        // Skip leading whitespace before checking Content-Length header vs NDJSON
        const textHead = state.buffer.toString('utf8', 0, Math.min(state.buffer.length, 64));
        if (/^Content-Length:\s*\d+/i.test(textHead)) {
          const headerEnd = state.buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) break;
          const headerText = state.buffer.subarray(0, headerEnd).toString('utf8');
          const match = /Content-Length:\s*(\d+)/i.exec(headerText);
          if (!match) {
            state.buffer = state.buffer.subarray(headerEnd + 4);
            continue;
          }
          const len = Number(match[1]);
          const bodyStart = headerEnd + 4;
          if (state.buffer.length < bodyStart + len) break;
          const payload = state.buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
          state.buffer = state.buffer.subarray(bodyStart + len);
          handleMessage(payload);
          continue;
        }

        const nlIdx = state.buffer.indexOf('\n');
        if (nlIdx === -1) break;
        const line = state.buffer.subarray(0, nlIdx).toString('utf8').trim();
        state.buffer = state.buffer.subarray(nlIdx + 1);
        if (line) {
          handleMessage(line);
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      state.buffer = Buffer.concat([state.buffer, chunk]);
      drainStdioBuffer();
    });

    child.stderr.on('data', (chunk: Buffer) => {
      state.stderrTail = (state.stderrTail + chunk.toString('utf8')).slice(-1500);
    });

    child.on('error', (err) => {
      rejectAll(err instanceof Error ? err : new Error(String(err)));
      this.connections.delete(server.id);
      this.runtimeMeta.set(server.id, {
        status: 'error',
        tools: [],
        lastError: err instanceof Error ? err.message : String(err),
      });
    });

    child.on('exit', (code, signal) => {
      const reason = `MCP process exited (code=${code}, signal=${signal})${state.stderrTail ? `: ${state.stderrTail.trim()}` : ''}`;
      rejectAll(new Error(reason));
      if (this.connections.get(server.id) === state) {
        this.connections.delete(server.id);
        this.unregisterServerTools(server.id);
        this.runtimeMeta.set(server.id, {
          status: code === 0 ? 'disconnected' : 'error',
          tools: [],
          ...(code !== 0 ? { lastError: reason } : {}),
        });
      }
    });

    return state;
  }

  private async sendRpc(
    serverId: string,
    conn: ActiveConnection,
    method: string,
    params: Record<string, unknown>,
    isNotification = false,
  ): Promise<Record<string, unknown>> {
    if (conn.kind === 'stdio') {
      if (isNotification) {
        const msg = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
        conn.child.stdin.write(msg);
        return {};
      }
      const id = conn.nextId++;
      const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          conn.pending.delete(id);
          reject(new Error(`MCP stdio timeout calling ${method} on ${serverId}`));
        }, DEFAULT_RPC_TIMEOUT_MS);
        conn.pending.set(id, { resolve, reject, timer });
        try {
          conn.child.stdin.write(JSON.stringify(req) + '\n');
        } catch (err) {
          clearTimeout(timer);
          conn.pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    }

    // Streamable HTTP transport
    const id = isNotification ? undefined : conn.nextId++;
    const payload = isNotification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...conn.headers,
    };
    if (conn.sessionId) {
      headers['Mcp-Session-Id'] = conn.sessionId;
    }

    const res = await fetch(conn.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DEFAULT_RPC_TIMEOUT_MS),
    });

    const sid = res.headers.get('mcp-session-id');
    if (sid) {
      conn.sessionId = sid;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`MCP HTTP ${res.status} on ${method}: ${errText.slice(0, 240)}`);
    }

    if (isNotification || res.status === 202 || res.status === 204) {
      return {};
    }

    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    if (!rawText.trim()) return {};

    if (contentType.includes('text/event-stream')) {
      const lines = rawText.split(/\r?\n/);
      let lastRpc: JsonRpcResponse | null = null;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const jsonPart = line.slice(5).trim();
        if (!jsonPart || jsonPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonPart) as JsonRpcResponse;
          if (parsed.id === id || parsed.result !== undefined || parsed.error !== undefined) {
            lastRpc = parsed;
          }
        } catch {
          // ignore non-json SSE line
        }
      }
      if (!lastRpc) return {};
      if (lastRpc.error) {
        throw new Error(lastRpc.error.message || `MCP HTTP error ${lastRpc.error.code ?? -1}`);
      }
      return lastRpc.result ?? {};
    }

    const parsed = JSON.parse(rawText) as JsonRpcResponse;
    if (parsed.error) {
      throw new Error(parsed.error.message || `MCP HTTP error ${parsed.error.code ?? -1}`);
    }
    return parsed.result ?? {};
  }

  private markServerTrusted(serverId: string, configHash: string): void {
    const list = this.loadPersistedConfigs();
    const idx = list.findIndex((s) => s.id === serverId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], trustedConfigHash: configHash };
      this.savePersistedConfigs(list);
    }
  }

  async connectServer(
    id: string,
    options?: { actorId?: string; explicitMasterConnect?: boolean; unattended?: boolean },
  ): Promise<McpServerRecord> {
    const server = this.loadPersistedConfigs().find((s) => s.id === id);
    if (!server) {
      throw new Error(`MCP server not found: ${id}`);
    }

    if (this.safetyGuard) {
      const startupCheck = this.safetyGuard.evaluateMcpStartup(server, {
        actorId: options?.actorId ?? 'local-master',
        unattended: options?.unattended,
        explicitMasterConnect: options?.explicitMasterConnect ?? false,
      });
      if (!startupCheck.allowed) {
        throw new Error(startupCheck.riskReason || `MCP startup blocked for server '${server.name}'`);
      }
      if (options?.explicitMasterConnect && server.configHash) {
        this.markServerTrusted(server.id, server.configHash);
        server.trustedConfigHash = server.configHash;
      }
    }

    await this.disconnectServer(id);
    this.runtimeMeta.set(id, { status: 'connecting', tools: [] });

    let conn: ActiveConnection;
    if (server.transport === 'stdio') {
      conn = this.openStdioConnection(server);
    } else {
      conn = {
        kind: 'http',
        url: server.url!,
        headers: server.headers ?? {},
        nextId: 1,
      };
    }

    this.connections.set(id, conn);

    try {
      const mcpAppsActive = this.isMcpAppsEnabled();
      const initRes = await this.sendRpc(id, conn, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: mcpAppsActive
          ? { extensions: { ui: { mimeTypes: ['text/html;profile=mcp-app', 'text/html'] } } }
          : {},
        clientInfo: {
          name: 'omnikernel-agent',
          version: '1.0.0',
        },
      });
      const initCaps =
        initRes && typeof initRes.capabilities === 'object' && initRes.capabilities !== null
          ? (initRes.capabilities as Record<string, unknown>)
          : {};
      const supportsElicitation = Boolean(initCaps.elicitation);
      const extCaps =
        initCaps.extensions && typeof initCaps.extensions === 'object'
          ? (initCaps.extensions as Record<string, unknown>)
          : null;
      const supportsUiResources = Boolean(
        initCaps.resources || (extCaps && extCaps.ui) || initCaps.uiResources,
      );
      await this.sendRpc(id, conn, 'notifications/initialized', {}, true).catch(() => ({}));

      const rawTools: Array<{
        name: string;
        description?: string;
        inputSchema?: unknown;
      }> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const listed = await this.sendRpc(
          id,
          conn,
          'tools/list',
          cursor ? { cursor } : {},
        );
        const batch = Array.isArray(listed.tools) ? listed.tools : [];
        for (const entry of batch) {
          if (!entry || typeof entry !== 'object') continue;
          const t = entry as Record<string, unknown>;
          if (typeof t.name === 'string' && t.name.trim()) {
            rawTools.push({
              name: t.name.trim(),
              description: typeof t.description === 'string' ? t.description : undefined,
              inputSchema: t.inputSchema,
            });
          }
        }
        if (typeof listed.nextCursor === 'string' && listed.nextCursor) {
          cursor = listed.nextCursor;
        } else {
          break;
        }
      }

      const prefix = sanitizeSlug(server.id);
      const summaries: McpToolSummary[] = [];

      for (const tool of rawTools) {
        const registeredName = `mcp__${prefix}__${sanitizeSlug(tool.name)}`;
        const inputSchema = normalizeInputSchema(tool.inputSchema);
        summaries.push({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          registeredName,
          inputSchema,
        });

        this.toolRegistry.registerLazyTool(
          {
            name: registeredName,
            description: `[MCP:${server.name}] ${tool.description || tool.name}`,
            parameters: inputSchema,
            category: 'mcp',
            keywords: [
              'mcp',
              server.name,
              server.id,
              tool.name,
              registeredName,
              `mcp_server:${server.id}`,
            ],
            schemaTokens: 0,
          },
          async (args, ctx) => {
            try {
              const res = await this.callTool(server.id, tool.name, args, ctx);
              const output = formatToolCallOutput(res);
              const isError = res.isError === true;
              return {
                toolCallId: '',
                name: registeredName,
                ok: !isError,
                output,
                ...(isError ? { error: output } : {}),
                metadata: { serverId: server.id, mcpTool: tool.name },
              };
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              return {
                toolCallId: '',
                name: registeredName,
                ok: false,
                blocked: /blocked|denied|approval|drifted/i.test(message) ? true : undefined,
                output: '',
                error: message,
              };
            }
          },
        );
      }

      let uiResources: McpUiResource[] = [];
      if (mcpAppsActive && supportsUiResources) {
        uiResources = await this.fetchUiResourcesFromConn(id, conn).catch(() => []);
      }

      this.runtimeMeta.set(id, {
        status: 'connected',
        tools: summaries,
        lastConnectedAt: Date.now(),
        supportsElicitation,
        supportsUiResources: supportsUiResources || uiResources.length > 0,
        uiResources,
      });
      return this.getServer(id)!;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.disconnectServer(id).catch(() => undefined);
      this.runtimeMeta.set(id, {
        status: 'error',
        tools: [],
        lastError: message,
      });
      throw new Error(message);
    }
  }

  private async fetchUiResourcesFromConn(
    serverId: string,
    conn: ActiveConnection,
  ): Promise<McpUiResource[]> {
    const listed = await this.sendRpc(serverId, conn, 'resources/list', {});
    const rawList = Array.isArray(listed.resources) ? listed.resources : [];
    const out: McpUiResource[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const uri = typeof obj.uri === 'string' ? obj.uri.trim() : '';
      // Strictly allow ui:// resources only (never file://, http://, javascript:, etc.)
      if (!uri.startsWith('ui://')) continue;
      out.push({
        serverId,
        uri,
        name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : uri,
        ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
        mimeType:
          typeof obj.mimeType === 'string' && obj.mimeType.trim()
            ? obj.mimeType.trim()
            : 'text/html;profile=mcp-app',
        readOnly: true,
        ...(typeof obj.textFallback === 'string' ? { textFallback: obj.textFallback } : {}),
      });
    }
    return out;
  }

  listAllUiResources(): McpUiResource[] {
    if (!this.isMcpAppsEnabled()) return [];
    const out: McpUiResource[] = [];
    for (const meta of this.runtimeMeta.values()) {
      if (meta.status === 'connected' && Array.isArray(meta.uiResources)) {
        out.push(...meta.uiResources);
      }
    }
    return out;
  }

  async discoverUiResources(serverId: string): Promise<McpUiResource[]> {
    if (!this.isMcpAppsEnabled()) {
      throw new Error('Capability disabled: mcp_apps');
    }
    const conn = this.connections.get(serverId);
    if (!conn) {
      throw new Error(`MCP server "${serverId}" is not connected`);
    }
    const latest = this.loadPersistedConfigs().find((s) => s.id === serverId);
    if (!latest) {
      throw new Error(`MCP server "${serverId}" configuration not found`);
    }
    if (latest.trustedConfigHash && latest.configHash && latest.trustedConfigHash !== latest.configHash) {
      throw new Error(`MCP server "${serverId}" config drifted from trusted hash`);
    }
    const resources = await this.fetchUiResourcesFromConn(serverId, conn);
    const meta = this.runtimeMeta.get(serverId);
    if (meta) {
      meta.uiResources = resources;
      meta.supportsUiResources = resources.length > 0 || meta.supportsUiResources;
    }
    return resources;
  }

  async readUiResource(
    serverId: string,
    uri: string,
  ): Promise<{ uri: string; mimeType: string; html: string; textFallback: string }> {
    if (!this.isMcpAppsEnabled()) {
      throw new Error('Capability disabled: mcp_apps');
    }
    const cleanUri = (uri || '').trim();
    if (!cleanUri.startsWith('ui://')) {
      throw new Error('Forbidden resource scheme: only ui:// MCP App resources are allowed');
    }
    const conn = this.connections.get(serverId);
    if (!conn) {
      throw new Error(`MCP server "${serverId}" is not connected`);
    }
    const latest = this.loadPersistedConfigs().find((s) => s.id === serverId);
    if (!latest) {
      throw new Error(`MCP server "${serverId}" configuration not found`);
    }
    if (latest.trustedConfigHash && latest.configHash && latest.trustedConfigHash !== latest.configHash) {
      throw new Error(`MCP server "${serverId}" config drifted from trusted hash`);
    }

    const res = await this.sendRpc(serverId, conn, 'resources/read', { uri: cleanUri });
    const contents = Array.isArray(res.contents) ? res.contents : [];
    const first = (contents[0] && typeof contents[0] === 'object'
      ? contents[0]
      : res) as Record<string, unknown>;
    const html = typeof first.text === 'string' ? first.text : '';
    const mimeType =
      typeof first.mimeType === 'string' && first.mimeType.trim()
        ? first.mimeType.trim()
        : 'text/html;profile=mcp-app';
    const metaObj =
      first._meta && typeof first._meta === 'object'
        ? (first._meta as Record<string, unknown>)
        : null;
    const explicitFallback =
      typeof metaObj?.textFallback === 'string'
        ? metaObj.textFallback
        : typeof first.textFallback === 'string'
          ? first.textFallback
          : '';
    const textFallback = explicitFallback.trim() || stripHtmlToPlainText(html) || cleanUri;
    return { uri: cleanUri, mimeType, html, textFallback };
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    ctx?: CoreExecutionContext,
  ): Promise<Record<string, unknown>> {
    const conn = this.connections.get(serverId);
    if (!conn) {
      throw new Error(`MCP server "${serverId}" is not connected`);
    }

    if (this.safetyGuard) {
      const latestServer = this.loadPersistedConfigs().find((s) => s.id === serverId);
      if (!latestServer) {
        throw new Error(`MCP server "${serverId}" configuration not found`);
      }
      latestServer.configHash = computeMcpConfigHash(latestServer);
      const actionEval = this.safetyGuard.evaluateMcpAction(
        latestServer,
        toolName,
        args ?? {},
        ctx?.permissionMode ?? 'workspace',
        ctx?.workspaceDir ?? process.cwd(),
        { unattended: ctx?.unattended },
      );
      if (!actionEval.allowed) {
        const actionName = actionEval.action || `mcp:${serverId}:${toolName}`;
        const target = actionEval.normalizedTarget ?? `${serverId}/${toolName}`;
        if (ctx?.approvalId) {
          const verified = this.safetyGuard.verifyAndConsumeApproval(ctx.approvalId, {
            actorId: ctx.actorId ?? 'local-master',
            spaceId: ctx.spaceId ?? 'default-space',
            sessionId: ctx.sessionId,
            runId: ctx.runId ?? null,
            action: actionName,
            target,
            args: args ?? {},
            policyVersion: ctx.policyVersion,
          });
          if (!verified.valid) {
            throw new Error(verified.reason || `MCP action approval invalid for ${toolName}`);
          }
        } else if (ctx && !ctx.unattended && actionEval.requiresApproval) {
          const reason = actionEval.riskReason || `MCP tool '${toolName}' requires explicit approval`;
          const { approval, decisionPromise } = this.safetyGuard.requestApproval(
            ctx.sessionId,
            actionName,
            args ?? {},
            reason,
            {
              actorId: ctx.actorId ?? 'local-master',
              spaceId: ctx.spaceId ?? 'default-space',
              runId: ctx.runId ?? null,
              action: actionName,
              target,
            },
          );
          const decision = await decisionPromise;
          if (!decision.approved) {
            throw new Error(`MCP action '${toolName}' rejected (${approval.id}): ${reason}`);
          }
          const consumed = this.safetyGuard.verifyAndConsumeApproval(approval.id, {
            actorId: ctx.actorId ?? 'local-master',
            spaceId: ctx.spaceId ?? 'default-space',
            sessionId: ctx.sessionId,
            runId: ctx.runId ?? null,
            action: actionName,
            target,
            args: args ?? {},
            policyVersion: approval.policy_version ?? undefined,
          });
          if (!consumed.valid) {
            throw new Error(consumed.reason || `MCP approval '${approval.id}' invalidated`);
          }
        } else {
          throw new Error(actionEval.riskReason || `MCP action '${toolName}' blocked by SafetyGuard`);
        }
      }
    }

    return this.sendRpc(serverId, conn, 'tools/call', {
      name: toolName,
      arguments: args,
    });
  }
}
