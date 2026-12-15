import crypto from 'node:crypto';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  A2aArtifactRecord,
  A2aEndpointRecord,
  A2aTaskRecord,
  A2aTaskStatus,
  StreamEventType,
} from '../types.js';

type SqlRow = Record<string, unknown>;

export class A2aBridgeError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'A2aBridgeError';
    this.status = status;
    this.code = code;
  }
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v);
}

function asNullableString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeA2aStatus(raw: unknown): A2aTaskStatus {
  const s = asString(raw, 'working').toLowerCase();
  switch (s) {
    case 'submitted':
      return 'submitted';
    case 'working':
      return 'working';
    case 'input-required':
    case 'input_required':
      return 'input-required';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'rejected':
      return 'rejected';
    case 'canceled':
    case 'cancelled':
      return 'canceled';
    case 'needs_reconcile':
      return 'needs_reconcile';
    default:
      return 'working';
  }
}

function extractMessageText(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  if (typeof m.text === 'string') return m.text;
  if (Array.isArray(m.parts)) {
    const texts: string[] = [];
    for (const part of m.parts) {
      if (part && typeof part === 'object') {
        const p = part as Record<string, unknown>;
        if (typeof p.text === 'string') texts.push(p.text);
      }
    }
    if (texts.length > 0) return texts.join('\n');
  }
  return null;
}

function extractArtifactsFromRemote(result: Record<string, unknown>): Array<{
  name: string;
  mimeType: string;
  content: string;
}> {
  const list = Array.isArray(result.artifacts) ? result.artifacts : [];
  const out: Array<{ name: string; mimeType: string; content: string }> = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = asString(obj.name || obj.artifactId, 'artifact.txt');
    let mimeType = asString(obj.mimeType || obj.mediaType, 'text/plain');
    let content = '';
    if (typeof obj.content === 'string') {
      content = obj.content;
    } else if (Array.isArray(obj.parts)) {
      const pieces: string[] = [];
      for (const p of obj.parts) {
        if (!p || typeof p !== 'object') continue;
        const part = p as Record<string, unknown>;
        if (typeof part.text === 'string') {
          pieces.push(part.text);
        } else if (part.data !== undefined) {
          mimeType = 'application/json';
          pieces.push(JSON.stringify(part.data));
        }
      }
      content = pieces.join('\n');
    }
    out.push({ name, mimeType, content });
  }
  return out;
}

interface InternalEndpointRow {
  endpoint_id: string;
  name: string;
  base_url: string;
  agent_card_url: string | null;
  auth_header_name: string;
  auth_token: string | null;
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export class A2aBridgeManager {
  private readonly db: OmniDatabase;
  private readonly geneCatalog: GeneCatalog;
  private readonly daemonMasterToken: string;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  constructor(deps: {
    db: OmniDatabase;
    geneCatalog: GeneCatalog;
    daemonMasterToken: string;
    emitEvent: (sessionId: string, type: StreamEventType, payload: Record<string, unknown>) => void;
  }) {
    this.db = deps.db;
    this.geneCatalog = deps.geneCatalog;
    this.daemonMasterToken = deps.daemonMasterToken;
    this.emitEvent = deps.emitEvent;
  }

  isEnabled(): boolean {
    return this.geneCatalog.isEnabled('a2a_bridge');
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new A2aBridgeError(403, 'CAPABILITY_DISABLED', 'Capability disabled: a2a_bridge');
    }
  }

  private rowToEndpointInternal(row: SqlRow): InternalEndpointRow {
    return {
      endpoint_id: asString(row.endpoint_id),
      name: asString(row.name),
      base_url: asString(row.base_url),
      agent_card_url: asNullableString(row.agent_card_url),
      auth_header_name: asString(row.auth_header_name, 'Authorization'),
      auth_token: asNullableString(row.auth_token),
      enabled: asNumber(row.enabled, 1) === 1,
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private toPublicEndpoint(ep: InternalEndpointRow): A2aEndpointRecord {
    return {
      endpoint_id: ep.endpoint_id,
      name: ep.name,
      base_url: ep.base_url,
      agent_card_url: ep.agent_card_url,
      auth_header_name: ep.auth_header_name,
      has_auth_token: Boolean(ep.auth_token),
      enabled: ep.enabled,
      created_at: ep.created_at,
      updated_at: ep.updated_at,
    };
  }

  private rowToTask(row: SqlRow): A2aTaskRecord {
    return {
      task_id: asString(row.task_id),
      endpoint_id: asString(row.endpoint_id),
      remote_task_id: asNullableString(row.remote_task_id),
      context_id: asString(row.context_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id, 'default-space'),
      status: normalizeA2aStatus(row.status),
      prompt: asString(row.prompt),
      input_prompt: asNullableString(row.input_prompt),
      last_message: asNullableString(row.last_message),
      error_message: asNullableString(row.error_message),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private rowToArtifact(row: SqlRow): A2aArtifactRecord {
    return {
      artifact_id: asString(row.artifact_id),
      task_id: asString(row.task_id),
      context_id: asString(row.context_id),
      name: asString(row.name),
      mime_type: asString(row.mime_type, 'text/plain'),
      content: asString(row.content),
      created_at: asNumber(row.created_at),
    };
  }

  getStatus(): {
    enabled: boolean;
    endpointsCount: number;
    tasksCount: number;
    needsReconcileCount: number;
  } {
    const raw = this.db.getRawDb();
    const epCount = asNumber(
      (raw.prepare('SELECT COUNT(*) AS cnt FROM a2a_endpoints').get() as SqlRow | undefined)?.cnt,
      0,
    );
    const taskCount = asNumber(
      (raw.prepare('SELECT COUNT(*) AS cnt FROM a2a_tasks').get() as SqlRow | undefined)?.cnt,
      0,
    );
    const reconcileCount = asNumber(
      (
        raw
          .prepare(`SELECT COUNT(*) AS cnt FROM a2a_tasks WHERE status = 'needs_reconcile'`)
          .get() as SqlRow | undefined
      )?.cnt,
      0,
    );
    return {
      enabled: this.isEnabled(),
      endpointsCount: epCount,
      tasksCount: taskCount,
      needsReconcileCount: reconcileCount,
    };
  }

  listEndpoints(): A2aEndpointRecord[] {
    const rows = this.db
      .getRawDb()
      .prepare('SELECT * FROM a2a_endpoints ORDER BY created_at DESC')
      .all() as SqlRow[];
    return rows.map((r) => this.toPublicEndpoint(this.rowToEndpointInternal(r)));
  }

  private getEndpointInternal(endpointId: string): InternalEndpointRow | undefined {
    const row = this.db
      .getRawDb()
      .prepare('SELECT * FROM a2a_endpoints WHERE endpoint_id = ?')
      .get(endpointId) as SqlRow | undefined;
    return row ? this.rowToEndpointInternal(row) : undefined;
  }

  upsertEndpoint(input: {
    endpointId?: string;
    name: string;
    baseUrl: string;
    agentCardUrl?: string;
    authHeaderName?: string;
    authToken?: string;
    enabled?: boolean;
  }): A2aEndpointRecord {
    this.assertEnabled();
    const name = input.name.trim();
    const baseUrl = input.baseUrl.trim();
    if (!name || !baseUrl) {
      throw new A2aBridgeError(400, 'INVALID_ENDPOINT', 'name and baseUrl are required');
    }
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new A2aBridgeError(400, 'INVALID_URL', 'baseUrl must be a valid http(s) URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new A2aBridgeError(400, 'INVALID_URL', 'Only http/https A2A endpoints are allowed');
    }

    const authToken = input.authToken?.trim() || null;
    if (authToken && this.daemonMasterToken && authToken === this.daemonMasterToken) {
      throw new A2aBridgeError(
        400,
        'MASTER_TOKEN_FORBIDDEN',
        'Daemon master Bearer token must NEVER be configured or forwarded to a remote A2A endpoint',
      );
    }

    const now = Date.now();
    const endpointId = input.endpointId?.trim() || `a2aep_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.getEndpointInternal(endpointId);
    const headerName = (input.authHeaderName || existing?.auth_header_name || 'Authorization').trim();
    const finalToken = authToken !== null ? authToken : (existing?.auth_token ?? null);
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : (existing?.enabled ?? true);

    this.db
      .getRawDb()
      .prepare(
        `INSERT INTO a2a_endpoints (
           endpoint_id, name, base_url, agent_card_url, auth_header_name, auth_token, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint_id) DO UPDATE SET
           name = excluded.name,
           base_url = excluded.base_url,
           agent_card_url = excluded.agent_card_url,
           auth_header_name = excluded.auth_header_name,
           auth_token = excluded.auth_token,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        endpointId,
        name,
        baseUrl,
        input.agentCardUrl?.trim() || existing?.agent_card_url || null,
        headerName,
        finalToken,
        enabled ? 1 : 0,
        existing?.created_at ?? now,
        now,
      );

    return this.toPublicEndpoint(this.getEndpointInternal(endpointId)!);
  }

  deleteEndpoint(endpointId: string): { deleted: boolean } {
    this.assertEnabled();
    const info = this.db
      .getRawDb()
      .prepare('DELETE FROM a2a_endpoints WHERE endpoint_id = ?')
      .run(endpointId);
    return { deleted: Number(info.changes ?? 0) > 0 };
  }

  /**
   * Builds isolated per-endpoint headers. NEVER forwards OmniKernel's daemon master token.
   */
  private buildRemoteHeaders(ep: InternalEndpointRow): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (ep.auth_token) {
      if (this.daemonMasterToken && ep.auth_token.includes(this.daemonMasterToken)) {
        throw new A2aBridgeError(
          403,
          'MASTER_TOKEN_FORBIDDEN',
          'Refusing to forward daemon master credential to remote A2A endpoint',
        );
      }
      const headerName = ep.auth_header_name || 'Authorization';
      headers[headerName] =
        headerName.toLowerCase() === 'authorization' && !/^bearer\s+/i.test(ep.auth_token)
          ? `Bearer ${ep.auth_token}`
          : ep.auth_token;
    }
    return headers;
  }

  private async callRemoteJsonRpc(
    ep: InternalEndpointRow,
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 8000,
  ): Promise<Record<string, unknown>> {
    const headers = this.buildRemoteHeaders(ep);
    const rpcBody = {
      jsonrpc: '2.0',
      id: `rpc_${crypto.randomBytes(6).toString('hex')}`,
      method,
      params,
    };
    const resp = await fetch(ep.base_url, {
      method: 'POST',
      headers,
      body: JSON.stringify(rpcBody),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new A2aBridgeError(
        502,
        'A2A_REMOTE_HTTP_ERROR',
        `Remote A2A endpoint returned HTTP ${resp.status}: ${txt.slice(0, 200)}`,
      );
    }
    const json = (await resp.json()) as {
      result?: Record<string, unknown>;
      error?: { code?: number; message?: string };
    };
    if (json.error) {
      throw new A2aBridgeError(
        502,
        'A2A_REMOTE_RPC_ERROR',
        json.error.message || `Remote A2A JSON-RPC error ${json.error.code ?? ''}`,
      );
    }
    return (json.result && typeof json.result === 'object' ? json.result : {}) as Record<
      string,
      unknown
    >;
  }

  private saveRemoteArtifacts(
    taskId: string,
    contextId: string,
    result: Record<string, unknown>,
  ): A2aArtifactRecord[] {
    const extracted = extractArtifactsFromRemote(result);
    if (extracted.length === 0) return [];
    const raw = this.db.getRawDb();
    const now = Date.now();
    const inserted: A2aArtifactRecord[] = [];
    for (const art of extracted) {
      const artifactId = `a2a_art_${crypto.randomBytes(6).toString('hex')}`;
      raw
        .prepare(
          `INSERT INTO a2a_artifacts (artifact_id, task_id, context_id, name, mime_type, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(artifactId, taskId, contextId, art.name, art.mimeType, art.content, now);
      inserted.push({
        artifact_id: artifactId,
        task_id: taskId,
        context_id: contextId,
        name: art.name,
        mime_type: art.mimeType,
        content: art.content,
        created_at: now,
      });
    }
    return inserted;
  }

  async dispatchTask(input: {
    endpointId: string;
    sessionId: string;
    spaceId?: string;
    contextId?: string;
    prompt: string;
  }): Promise<{ task: A2aTaskRecord; artifacts: A2aArtifactRecord[] }> {
    this.assertEnabled();
    const ep = this.getEndpointInternal(input.endpointId);
    if (!ep) {
      throw new A2aBridgeError(404, 'ENDPOINT_NOT_FOUND', `A2A endpoint not found: ${input.endpointId}`);
    }
    if (!ep.enabled) {
      throw new A2aBridgeError(403, 'ENDPOINT_DISABLED', `A2A endpoint is disabled: ${input.endpointId}`);
    }
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new A2aBridgeError(400, 'EMPTY_PROMPT', 'prompt is required');
    }

    const now = Date.now();
    const taskId = `a2a_${crypto.randomBytes(6).toString('hex')}`;
    const contextId = input.contextId?.trim() || `ctx_${crypto.randomBytes(6).toString('hex')}`;
    const spaceId = input.spaceId?.trim() || 'default-space';

    const raw = this.db.getRawDb();
    raw
      .prepare(
        `INSERT INTO a2a_tasks (
           task_id, endpoint_id, remote_task_id, context_id, session_id, space_id,
           status, prompt, input_prompt, last_message, error_message, created_at, updated_at
         ) VALUES (?, ?, NULL, ?, ?, ?, 'submitted', ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(taskId, ep.endpoint_id, contextId, input.sessionId, spaceId, prompt, now, now);

    try {
      const result = await this.callRemoteJsonRpc(ep, 'tasks/send', {
        id: taskId,
        contextId,
        message: {
          role: 'user',
          parts: [{ kind: 'text', text: prompt }],
        },
      });
      const remoteTaskId = asString(result.id, taskId);
      const statusObj = (result.status && typeof result.status === 'object'
        ? result.status
        : {}) as Record<string, unknown>;
      const status = normalizeA2aStatus(statusObj.state ?? result.state);
      const lastMessage = extractMessageText(statusObj.message) ?? asNullableString(result.message);
      const inputPrompt =
        status === 'input-required'
          ? (lastMessage ?? asNullableString(statusObj.prompt) ?? 'Additional input required')
          : null;
      const errorMessage =
        status === 'rejected' || status === 'failed'
          ? (lastMessage ?? asNullableString(statusObj.reason) ?? `Remote task ${status}`)
          : null;

      raw
        .prepare(
          `UPDATE a2a_tasks
           SET remote_task_id = ?, status = ?, input_prompt = ?, last_message = ?, error_message = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(remoteTaskId, status, inputPrompt, lastMessage, errorMessage, Date.now(), taskId);

      const artifacts = this.saveRemoteArtifacts(taskId, contextId, result);
      const task = this.getTask(taskId)!;
      this.emitEvent(input.sessionId, 'a2a.task_updated', { task });
      return { task, artifacts };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      raw
        .prepare(`UPDATE a2a_tasks SET status = 'failed', error_message = ?, updated_at = ? WHERE task_id = ?`)
        .run(errMsg, Date.now(), taskId);
      const task = this.getTask(taskId)!;
      this.emitEvent(input.sessionId, 'a2a.task_updated', { task });
      throw err;
    }
  }

  async sendFollowUpInput(input: {
    taskId: string;
    message: string;
  }): Promise<{ task: A2aTaskRecord; artifacts: A2aArtifactRecord[] }> {
    this.assertEnabled();
    const task = this.getTask(input.taskId);
    if (!task) {
      throw new A2aBridgeError(404, 'TASK_NOT_FOUND', `A2A task not found: ${input.taskId}`);
    }
    const ep = this.getEndpointInternal(task.endpoint_id);
    if (!ep) {
      throw new A2aBridgeError(404, 'ENDPOINT_NOT_FOUND', `A2A endpoint not found: ${task.endpoint_id}`);
    }
    if (task.status !== 'input-required' && task.status !== 'working') {
      throw new A2aBridgeError(
        409,
        'TASK_NOT_ACCEPTING_INPUT',
        `Task ${task.task_id} is in terminal/non-input state: ${task.status}`,
      );
    }

    const result = await this.callRemoteJsonRpc(ep, 'tasks/send', {
      id: task.remote_task_id || task.task_id,
      contextId: task.context_id,
      message: {
        role: 'user',
        parts: [{ kind: 'text', text: input.message.trim() }],
      },
    });
    const statusObj = (result.status && typeof result.status === 'object'
      ? result.status
      : {}) as Record<string, unknown>;
    const status = normalizeA2aStatus(statusObj.state ?? result.state);
    const lastMessage = extractMessageText(statusObj.message) ?? asNullableString(result.message);
    const inputPrompt =
      status === 'input-required' ? (lastMessage ?? 'Additional input required') : null;
    const errorMessage =
      status === 'rejected' || status === 'failed'
        ? (lastMessage ?? `Remote task ${status}`)
        : null;

    this.db
      .getRawDb()
      .prepare(
        `UPDATE a2a_tasks
         SET status = ?, input_prompt = ?, last_message = ?, error_message = ?, updated_at = ?
         WHERE task_id = ?`,
      )
      .run(status, inputPrompt, lastMessage, errorMessage, Date.now(), task.task_id);

    const newArtifacts = this.saveRemoteArtifacts(task.task_id, task.context_id, result);
    const updated = this.getTask(task.task_id)!;
    this.emitEvent(updated.session_id, 'a2a.task_updated', { task: updated });
    return { task: updated, artifacts: newArtifacts };
  }

  async getTaskStatus(
    taskId: string,
    opts?: { refreshRemote?: boolean },
  ): Promise<{ task: A2aTaskRecord; artifacts: A2aArtifactRecord[] }> {
    this.assertEnabled();
    const task = this.getTask(taskId);
    if (!task) {
      throw new A2aBridgeError(404, 'TASK_NOT_FOUND', `A2A task not found: ${taskId}`);
    }
    if (opts?.refreshRemote) {
      const ep = this.getEndpointInternal(task.endpoint_id);
      if (ep) {
        const result = await this.callRemoteJsonRpc(ep, 'tasks/get', {
          id: task.remote_task_id || task.task_id,
          contextId: task.context_id,
        });
        const statusObj = (result.status && typeof result.status === 'object'
          ? result.status
          : {}) as Record<string, unknown>;
        const status = normalizeA2aStatus(statusObj.state ?? result.state ?? task.status);
        const lastMessage =
          extractMessageText(statusObj.message) ?? asNullableString(result.message) ?? task.last_message;
        this.db
          .getRawDb()
          .prepare(`UPDATE a2a_tasks SET status = ?, last_message = ?, updated_at = ? WHERE task_id = ?`)
          .run(status, lastMessage, Date.now(), task.task_id);
        this.saveRemoteArtifacts(task.task_id, task.context_id, result);
      }
    }
    return {
      task: this.getTask(taskId)!,
      artifacts: this.listTaskArtifacts(taskId),
    };
  }

  /**
   * Attempts remote cancellation. On disconnect/network failure/5xx, transitions
   * strictly into `needs_reconcile` — NEVER falsely claims the remote task stopped.
   */
  async cancelTask(taskId: string): Promise<{
    task: A2aTaskRecord;
    remoteConfirmed: boolean;
    needsReconcile: boolean;
  }> {
    this.assertEnabled();
    const task = this.getTask(taskId);
    if (!task) {
      throw new A2aBridgeError(404, 'TASK_NOT_FOUND', `A2A task not found: ${taskId}`);
    }
    const ep = this.getEndpointInternal(task.endpoint_id);
    if (!ep) {
      throw new A2aBridgeError(404, 'ENDPOINT_NOT_FOUND', `A2A endpoint not found: ${task.endpoint_id}`);
    }

    try {
      const result = await this.callRemoteJsonRpc(
        ep,
        'tasks/cancel',
        {
          id: task.remote_task_id || task.task_id,
          contextId: task.context_id,
        },
        4000,
      );
      const statusObj = (result.status && typeof result.status === 'object'
        ? result.status
        : {}) as Record<string, unknown>;
      const nextStatus = normalizeA2aStatus(statusObj.state ?? result.state ?? 'canceled');
      this.db
        .getRawDb()
        .prepare(`UPDATE a2a_tasks SET status = ?, error_message = NULL, updated_at = ? WHERE task_id = ?`)
        .run(nextStatus, Date.now(), task.task_id);
      const updated = this.getTask(task.task_id)!;
      this.emitEvent(updated.session_id, 'a2a.task_updated', { task: updated });
      return {
        task: updated,
        remoteConfirmed: nextStatus === 'canceled',
        needsReconcile: nextStatus === 'needs_reconcile',
      };
    } catch (err) {
      const reason = `Remote cancel unconfirmed (disconnect/error): ${err instanceof Error ? err.message : String(err)}`;
      this.db
        .getRawDb()
        .prepare(
          `UPDATE a2a_tasks SET status = 'needs_reconcile', error_message = ?, updated_at = ? WHERE task_id = ?`,
        )
        .run(reason, Date.now(), task.task_id);
      const updated = this.getTask(task.task_id)!;
      this.emitEvent(updated.session_id, 'a2a.task_updated', { task: updated });
      return {
        task: updated,
        remoteConfirmed: false,
        needsReconcile: true,
      };
    }
  }

  getTask(taskId: string): A2aTaskRecord | undefined {
    const row = this.db
      .getRawDb()
      .prepare('SELECT * FROM a2a_tasks WHERE task_id = ?')
      .get(taskId) as SqlRow | undefined;
    return row ? this.rowToTask(row) : undefined;
  }

  listTasks(filter?: { sessionId?: string; contextId?: string; limit?: number }): A2aTaskRecord[] {
    const raw = this.db.getRawDb();
    const limit = Math.max(1, Math.min(200, Math.floor(filter?.limit ?? 50)));
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.sessionId) {
      clauses.push('session_id = ?');
      args.push(filter.sessionId);
    }
    if (filter?.contextId) {
      clauses.push('context_id = ?');
      args.push(filter.contextId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = raw
      .prepare(`SELECT * FROM a2a_tasks ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...args, limit) as SqlRow[];
    return rows.map((r) => this.rowToTask(r));
  }

  listTaskArtifacts(taskId: string): A2aArtifactRecord[] {
    const rows = this.db
      .getRawDb()
      .prepare('SELECT * FROM a2a_artifacts WHERE task_id = ? ORDER BY created_at ASC')
      .all(taskId) as SqlRow[];
    return rows.map((r) => this.rowToArtifact(r));
  }

  /**
   * Enforces strict task-scoped artifact ownership: cross-task artifact reads
   * (even sharing the same contextId) are unconditionally rejected with 403.
   */
  readArtifact(taskId: string, artifactId: string): A2aArtifactRecord {
    this.assertEnabled();
    const row = this.db
      .getRawDb()
      .prepare('SELECT * FROM a2a_artifacts WHERE artifact_id = ?')
      .get(artifactId) as SqlRow | undefined;
    if (!row) {
      throw new A2aBridgeError(404, 'ARTIFACT_NOT_FOUND', `A2A artifact not found: ${artifactId}`);
    }
    const art = this.rowToArtifact(row);
    if (art.task_id !== taskId) {
      throw new A2aBridgeError(
        403,
        'ARTIFACT_OWNERSHIP_VIOLATION',
        `Forbidden: artifact ${artifactId} belongs to another task and cannot be read from task ${taskId}`,
      );
    }
    return art;
  }
}
