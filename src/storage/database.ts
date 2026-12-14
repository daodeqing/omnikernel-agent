import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ApprovalRecord,
  ApprovalStatus,
  ArtifactCategory,
  ArtifactRecord,
  CheckpointRecord,
  PermissionMode,
  SessionInboxItem,
  SessionRecord,
  SessionStatus,
  SpaceRecord,
  UiMode,
  UsageLedgerRecord,
} from '../types.js';

type SqlRow = Record<string, unknown>;

const SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 1. Spaces
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  memory_bank_md TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 2. Sessions
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  active_leaf_id TEXT,
  ui_mode TEXT NOT NULL DEFAULT 'control',
  permission_mode TEXT NOT NULL DEFAULT 'workspace',
  model_id TEXT,
  worktree_id TEXT,
  worktree_path TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 3. Messages (True Tree Structure)
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  parent_id TEXT,
  branch_label TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  meta_json TEXT,
  model_used TEXT,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cached_tokens INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session_parent ON messages(session_id, parent_id);

-- 4. Checkpoints
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT,
  file_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL,
  previous_content TEXT,
  new_content TEXT,
  created_at INTEGER NOT NULL
);

-- 5. Approvals
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  risk_reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

-- 6. Artifacts
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  entry_file TEXT NOT NULL,
  step_index INTEGER NOT NULL DEFAULT 1,
  step_caption TEXT,
  snapshot_path TEXT,
  created_at INTEGER NOT NULL
);

-- 7. Usage Ledger
CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  role_tag TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 8. KV Settings
CREATE TABLE IF NOT EXISTS kv_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === 'string' ? value : String(value);
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value);
}

function mapSpaceRow(row: SqlRow): SpaceRecord {
  return {
    id: asString(row.id),
    name: asString(row.name),
    workspace_path: asString(row.workspace_path),
    memory_bank_md: asString(row.memory_bank_md, ''),
    created_at: asNumber(row.created_at),
    updated_at: asNumber(row.updated_at),
  };
}

function mapSessionRow(row: SqlRow): SessionRecord {
  return {
    id: asString(row.id),
    space_id: asString(row.space_id),
    title: asString(row.title),
    status: asString(row.status, 'idle') as SessionStatus,
    active_leaf_id: asNullableString(row.active_leaf_id),
    ui_mode: asString(row.ui_mode, 'control') as UiMode,
    permission_mode: asString(row.permission_mode, 'workspace') as PermissionMode,
    model_id: asNullableString(row.model_id),
    worktree_id: asNullableString(row.worktree_id),
    worktree_path: asNullableString(row.worktree_path),
    created_at: asNumber(row.created_at),
    updated_at: asNumber(row.updated_at),
  };
}

const PREVIEW_DELIM = '::OMNI_PREVIEW::';

function formatSessionMessagePreview(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const delimIdx = raw.indexOf(PREVIEW_DELIM);
  const role = delimIdx >= 0 ? raw.slice(0, delimIdx) : '';
  const body = (delimIdx >= 0 ? raw.slice(delimIdx + PREVIEW_DELIM.length) : raw).trim();
  if (!body) return undefined;

  if (role === 'plan') {
    try {
      const parsed = JSON.parse(body) as { title?: unknown };
      if (typeof parsed?.title === 'string' && parsed.title.trim()) {
        return `方案：${parsed.title.trim().slice(0, 100)}`;
      }
    } catch {
      const titleMatch = /"title"\s*:\s*"([^"]+)"/.exec(body);
      if (titleMatch?.[1]?.trim()) {
        return `方案：${titleMatch[1].trim().slice(0, 100)}`;
      }
    }
    return '方案：执行方案';
  }

  if (body.startsWith('{') && (body.includes('"id"') || body.includes('"artifactId"') || body.includes('"activated"'))) {
    return undefined;
  }

  const singleLine = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return singleLine ? singleLine.slice(0, 110) : undefined;
}

function mapSessionInboxRow(row: SqlRow): SessionInboxItem {
  const base = mapSessionRow(row);
  const preview = formatSessionMessagePreview(asNullableString(row.last_message_preview));
  return {
    ...base,
    pending_approvals: asNumber(row.pending_approvals, 0),
    message_count: asNumber(row.message_count, 0),
    ...(preview !== undefined ? { last_message_preview: preview } : {}),
  };
}

function mapCheckpointRow(row: SqlRow): CheckpointRecord {
  return {
    id: asString(row.id),
    session_id: asString(row.session_id),
    message_id: asNullableString(row.message_id),
    file_path: asString(row.file_path),
    existed_before: asNumber(row.existed_before, 0),
    previous_content: asNullableString(row.previous_content),
    new_content: asNullableString(row.new_content),
    created_at: asNumber(row.created_at),
  };
}

function mapApprovalRow(row: SqlRow): ApprovalRecord {
  return {
    id: asString(row.id),
    session_id: asString(row.session_id),
    tool_name: asString(row.tool_name),
    args_json: asString(row.args_json),
    risk_reason: asString(row.risk_reason),
    status: asString(row.status, 'pending') as ApprovalStatus,
    decision_note: asNullableString(row.decision_note),
    created_at: asNumber(row.created_at),
    resolved_at: asNullableNumber(row.resolved_at),
  };
}

function mapArtifactRow(row: SqlRow): ArtifactRecord {
  return {
    id: asString(row.id),
    session_id: asString(row.session_id),
    title: asString(row.title),
    category: asString(row.category, 'web') as ArtifactCategory,
    entry_file: asString(row.entry_file),
    step_index: asNumber(row.step_index, 1),
    step_caption: asNullableString(row.step_caption),
    snapshot_path: asNullableString(row.snapshot_path),
    created_at: asNumber(row.created_at),
  };
}

function mapUsageRow(row: SqlRow): UsageLedgerRecord {
  return {
    id: asNumber(row.id),
    session_id: asNullableString(row.session_id),
    provider_id: asString(row.provider_id),
    model_id: asString(row.model_id),
    role_tag: asString(row.role_tag),
    prompt_tokens: asNumber(row.prompt_tokens, 0),
    completion_tokens: asNumber(row.completion_tokens, 0),
    cached_tokens: asNumber(row.cached_tokens, 0),
    estimated_usd: asNumber(row.estimated_usd, 0),
    created_at: asNumber(row.created_at),
  };
}

function getTodayStartMs(): number {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now.getTime();
}

export class OmniDatabase {
  readonly db: DatabaseSync;
  readonly dataDir: string;

  constructor(dataDir: string, defaultWorkspaceDir?: string) {
    const isMemory = dataDir === ':memory:';
    this.dataDir = isMemory ? ':memory:' : path.resolve(dataDir);

    if (!isMemory) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    const dbPath = isMemory ? ':memory:' : path.join(this.dataDir, 'omnikernel.db');
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    this.db.exec(SCHEMA_DDL);
    this.ensureSchemaMigrations();

    this.seedDefaultsIfEmpty(defaultWorkspaceDir);
  }

  private ensureSchemaMigrations(): void {
    const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name?: string }>;
    const colNames = new Set(cols.map((c) => String(c.name || '')));
    if (!colNames.has('worktree_id')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN worktree_id TEXT');
    }
    if (!colNames.has('worktree_path')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN worktree_path TEXT');
    }

    const msgCols = this.db.prepare('PRAGMA table_info(messages)').all() as Array<{ name?: string }>;
    const msgColNames = new Set(msgCols.map((c) => String(c.name || '')));
    if (!msgColNames.has('meta_json')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN meta_json TEXT');
    }
  }

  private seedDefaultsIfEmpty(defaultWorkspaceDir?: string): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM spaces').get() as SqlRow | undefined;
    const count = countRow ? asNumber(countRow.cnt, 0) : 0;
    if (count > 0) {
      return;
    }

    const now = Date.now();
    const workspacePath = path.resolve(defaultWorkspaceDir || process.cwd());

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO spaces (id, name, workspace_path, memory_bank_md, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run('default-space', 'Default Workspace', workspacePath, '', now, now);

      this.db
        .prepare(
          `INSERT INTO sessions (
             id, space_id, title, status, active_leaf_id, ui_mode, permission_mode, model_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'default-session',
          'default-space',
          'Main Session',
          'idle',
          null,
          'control',
          'workspace',
          null,
          now,
          now,
        );

      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }
  }

  // --- Spaces ---

  listSpaces(): SpaceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM spaces ORDER BY created_at ASC, rowid ASC')
      .all() as SqlRow[];
    return rows.map(mapSpaceRow);
  }

  getSpace(id: string): SpaceRecord | undefined {
    const row = this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? mapSpaceRow(row) : undefined;
  }

  createSpace(input: {
    id?: string;
    name: string;
    workspacePath: string;
    memoryBankMd?: string;
  }): SpaceRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const now = Date.now();
    const workspacePath = path.resolve(input.workspacePath);
    const memoryBankMd = input.memoryBankMd ?? '';

    this.db
      .prepare(
        `INSERT INTO spaces (id, name, workspace_path, memory_bank_md, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, workspacePath, memoryBankMd, now, now);

    return this.getSpace(id)!;
  }

  updateSpace(
    id: string,
    patch: { name?: string; workspacePath?: string; memoryBankMd?: string },
  ): SpaceRecord | undefined {
    const existing = this.getSpace(id);
    if (!existing) {
      return undefined;
    }

    const name = patch.name ?? existing.name;
    const workspacePath =
      patch.workspacePath !== undefined ? path.resolve(patch.workspacePath) : existing.workspace_path;
    const memoryBankMd = patch.memoryBankMd ?? existing.memory_bank_md;
    const updatedAt = Date.now();

    this.db
      .prepare(
        `UPDATE spaces
         SET name = ?, workspace_path = ?, memory_bank_md = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, workspacePath, memoryBankMd, updatedAt, id);

    return this.getSpace(id);
  }

  deleteSpace(id: string): { deleted: boolean; reason?: string } {
    const spaces = this.listSpaces();
    if (spaces.length <= 1) {
      return { deleted: false, reason: '至少需要保留一个工作空间 (Space)' };
    }
    const existing = this.getSpace(id);
    if (!existing) {
      return { deleted: false, reason: `Space not found: ${id}` };
    }
    this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
    return { deleted: true };
  }

  // --- Sessions ---

  listSessions(spaceId?: string): SessionInboxItem[] {
    const baseQuery = `
      SELECT
        s.*,
        (SELECT COUNT(*) FROM approvals a WHERE a.session_id = s.id AND a.status = 'pending') AS pending_approvals,
        (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
        (SELECT m.role || '${PREVIEW_DELIM}' || substr(m.content, 1, 320)
         FROM messages m
         WHERE m.session_id = s.id
           AND m.role IN ('user', 'assistant', 'plan')
           AND trim(m.content) != ''
         ORDER BY m.created_at DESC, m.rowid DESC
         LIMIT 1) AS last_message_preview
      FROM sessions s
    `;

    const rows = (
      spaceId
        ? this.db
            .prepare(`${baseQuery} WHERE s.space_id = ? ORDER BY s.updated_at DESC, s.created_at DESC`)
            .all(spaceId)
        : this.db.prepare(`${baseQuery} ORDER BY s.updated_at DESC, s.created_at DESC`).all()
    ) as SqlRow[];

    return rows.map(mapSessionInboxRow);
  }

  getSession(id: string): SessionRecord | undefined {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? mapSessionRow(row) : undefined;
  }

  createSession(input: {
    id?: string;
    spaceId: string;
    title: string;
    uiMode?: UiMode;
    permissionMode?: PermissionMode;
    modelId?: string | null;
    worktreeId?: string | null;
    worktreePath?: string | null;
  }): SessionRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const now = Date.now();
    const uiMode: UiMode = input.uiMode ?? 'control';
    const permissionMode: PermissionMode = input.permissionMode ?? 'workspace';
    const modelId = input.modelId ?? null;
    const worktreeId = input.worktreeId ?? null;
    const worktreePath = input.worktreePath ?? null;

    this.db
      .prepare(
        `INSERT INTO sessions (
           id, space_id, title, status, active_leaf_id, ui_mode, permission_mode, model_id, worktree_id, worktree_path, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.spaceId,
        input.title,
        'idle',
        null,
        uiMode,
        permissionMode,
        modelId,
        worktreeId,
        worktreePath,
        now,
        now,
      );

    return this.getSession(id)!;
  }

  updateSession(
    id: string,
    patch: Partial<
      Pick<
        SessionRecord,
        | 'title'
        | 'status'
        | 'active_leaf_id'
        | 'ui_mode'
        | 'permission_mode'
        | 'model_id'
        | 'worktree_id'
        | 'worktree_path'
      >
    >,
  ): SessionRecord | undefined {
    const existing = this.getSession(id);
    if (!existing) {
      return undefined;
    }

    const title = patch.title !== undefined ? patch.title : existing.title;
    const status = patch.status !== undefined ? patch.status : existing.status;
    const activeLeafId =
      patch.active_leaf_id !== undefined ? patch.active_leaf_id : existing.active_leaf_id;
    const uiMode = patch.ui_mode !== undefined ? patch.ui_mode : existing.ui_mode;
    const permissionMode =
      patch.permission_mode !== undefined ? patch.permission_mode : existing.permission_mode;
    const modelId = patch.model_id !== undefined ? patch.model_id : existing.model_id;
    const worktreeId =
      patch.worktree_id !== undefined ? patch.worktree_id : (existing.worktree_id ?? null);
    const worktreePath =
      patch.worktree_path !== undefined ? patch.worktree_path : (existing.worktree_path ?? null);
    const updatedAt = Date.now();

    this.db
      .prepare(
        `UPDATE sessions
         SET title = ?, status = ?, active_leaf_id = ?, ui_mode = ?, permission_mode = ?, model_id = ?, worktree_id = ?, worktree_path = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        title,
        status,
        activeLeafId,
        uiMode,
        permissionMode,
        modelId,
        worktreeId,
        worktreePath,
        updatedAt,
        id,
      );

    return this.getSession(id);
  }

  deleteSession(id: string): { deleted: boolean; replacementSession?: SessionRecord } {
    const existing = this.getSession(id);
    if (!existing) {
      return { deleted: false };
    }
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    const remaining = this.listSessions();
    if (remaining.length === 0) {
      const replacement = this.createSession({
        spaceId: existing.space_id,
        title: 'Main Session',
        uiMode: existing.ui_mode,
        permissionMode: existing.permission_mode,
      });
      return { deleted: true, replacementSession: replacement };
    }
    return { deleted: true };
  }

  // --- Checkpoints ---

  createCheckpoint(
    input: Omit<CheckpointRecord, 'id' | 'created_at'> & { id?: string },
  ): CheckpointRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const createdAt = Date.now();
    const existedBefore = input.existed_before ? 1 : 0;

    this.db
      .prepare(
        `INSERT INTO checkpoints (
           id, session_id, message_id, file_path, existed_before, previous_content, new_content, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.session_id,
        input.message_id ?? null,
        input.file_path,
        existedBefore,
        input.previous_content ?? null,
        input.new_content ?? null,
        createdAt,
      );

    return this.getCheckpoint(id)!;
  }

  getCheckpoint(id: string): CheckpointRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM checkpoints WHERE id = ?')
      .get(id) as SqlRow | undefined;
    return row ? mapCheckpointRow(row) : undefined;
  }

  listCheckpoints(sessionId: string): CheckpointRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(sessionId) as SqlRow[];
    return rows.map(mapCheckpointRow);
  }

  // --- Approvals ---

  createApproval(input: {
    id?: string;
    sessionId: string;
    toolName: string;
    argsJson: string;
    riskReason: string;
  }): ApprovalRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const createdAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO approvals (
           id, session_id, tool_name, args_json, risk_reason, status, decision_note, created_at, resolved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.toolName,
        input.argsJson,
        input.riskReason,
        'pending',
        null,
        createdAt,
        null,
      );

    return this.getApproval(id)!;
  }

  getApproval(id: string): ApprovalRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(id) as SqlRow | undefined;
    return row ? mapApprovalRow(row) : undefined;
  }

  listApprovals(sessionId?: string, status?: ApprovalStatus): ApprovalRecord[] {
    const conditions: string[] = [];
    const params: string[] = [];

    if (sessionId !== undefined) {
      conditions.push('session_id = ?');
      params.push(sessionId);
    }
    if (status !== undefined) {
      conditions.push('status = ?');
      params.push(status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${whereClause} ORDER BY created_at DESC, rowid DESC`)
      .all(...params) as SqlRow[];
    return rows.map(mapApprovalRow);
  }

  resolveApprovalRecord(
    id: string,
    status: 'approved' | 'rejected',
    decisionNote?: string,
  ): ApprovalRecord | undefined {
    const existing = this.getApproval(id);
    if (!existing) {
      return undefined;
    }

    const resolvedAt = Date.now();
    const note = decisionNote !== undefined ? decisionNote : existing.decision_note;

    this.db
      .prepare(
        `UPDATE approvals
         SET status = ?, decision_note = ?, resolved_at = ?
         WHERE id = ?`,
      )
      .run(status, note, resolvedAt, id);

    return this.getApproval(id);
  }

  // --- Artifacts ---

  createArtifact(
    input: Omit<ArtifactRecord, 'id' | 'created_at'> & { id?: string },
  ): ArtifactRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const createdAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO artifacts (
           id, session_id, title, category, entry_file, step_index, step_caption, snapshot_path, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.session_id,
        input.title,
        input.category,
        input.entry_file,
        input.step_index ?? 1,
        input.step_caption ?? null,
        input.snapshot_path ?? null,
        createdAt,
      );

    return this.getArtifact(id)!;
  }

  getArtifact(id: string): ArtifactRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as SqlRow | undefined;
    return row ? mapArtifactRow(row) : undefined;
  }

  listArtifacts(sessionId?: string): ArtifactRecord[] {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              'SELECT * FROM artifacts WHERE session_id = ? ORDER BY step_index ASC, created_at ASC, rowid ASC',
            )
            .all(sessionId)
        : this.db
            .prepare('SELECT * FROM artifacts ORDER BY created_at DESC, step_index ASC, rowid DESC')
            .all()
    ) as SqlRow[];
    return rows.map(mapArtifactRow);
  }

  updateArtifactSnapshot(id: string, snapshotPath: string): ArtifactRecord | undefined {
    const existing = this.getArtifact(id);
    if (!existing) {
      return undefined;
    }

    this.db
      .prepare('UPDATE artifacts SET snapshot_path = ? WHERE id = ?')
      .run(snapshotPath, id);

    return this.getArtifact(id);
  }

  // --- Usage Ledger ---

  recordUsage(input: {
    sessionId?: string | null;
    providerId: string;
    modelId: string;
    roleTag: string;
    promptTokens: number;
    completionTokens: number;
    cachedTokens?: number;
    estimatedUsd?: number;
  }): UsageLedgerRecord {
    const createdAt = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO usage_ledger (
           session_id, provider_id, model_id, role_tag,
           prompt_tokens, completion_tokens, cached_tokens, estimated_usd, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId ?? null,
        input.providerId,
        input.modelId,
        input.roleTag,
        input.promptTokens,
        input.completionTokens,
        input.cachedTokens ?? 0,
        input.estimatedUsd ?? 0,
        createdAt,
      );

    const row = this.db
      .prepare('SELECT * FROM usage_ledger WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as SqlRow;
    return mapUsageRow(row);
  }

  getTodaySpendUsd(): number {
    const startMs = getTodayStartMs();
    const row = this.db
      .prepare('SELECT COALESCE(SUM(estimated_usd), 0) AS total FROM usage_ledger WHERE created_at >= ?')
      .get(startMs) as SqlRow | undefined;
    return row ? asNumber(row.total, 0) : 0;
  }

  getTodayUsageStats(): {
    spendUsd: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
  } {
    const startMs = getTodayStartMs();
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(estimated_usd), 0) AS spendUsd,
           COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
           COALESCE(SUM(completion_tokens), 0) AS completionTokens,
           COALESCE(SUM(cached_tokens), 0) AS cachedTokens
         FROM usage_ledger
         WHERE created_at >= ?`,
      )
      .get(startMs) as SqlRow | undefined;

    return {
      spendUsd: row ? asNumber(row.spendUsd, 0) : 0,
      promptTokens: row ? asNumber(row.promptTokens, 0) : 0,
      completionTokens: row ? asNumber(row.completionTokens, 0) : 0,
      cachedTokens: row ? asNumber(row.cachedTokens, 0) : 0,
    };
  }

  getSessionUsageSummary(sessionId: string): {
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    estimatedUsd: number;
  } {
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
           COALESCE(SUM(completion_tokens), 0) AS completionTokens,
           COALESCE(SUM(cached_tokens), 0) AS cachedTokens,
           COALESCE(SUM(estimated_usd), 0) AS estimatedUsd
         FROM usage_ledger
         WHERE session_id = ?`,
      )
      .get(sessionId) as SqlRow | undefined;

    return {
      promptTokens: row ? asNumber(row.promptTokens, 0) : 0,
      completionTokens: row ? asNumber(row.completionTokens, 0) : 0,
      cachedTokens: row ? asNumber(row.cachedTokens, 0) : 0,
      estimatedUsd: row ? asNumber(row.estimatedUsd, 0) : 0,
    };
  }

  // --- KV Settings ---

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value_json FROM kv_settings WHERE key = ?')
      .get(key) as SqlRow | undefined;

    if (!row || typeof row.value_json !== 'string') {
      return fallback;
    }

    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  setSetting(key: string, value: unknown): void {
    const serialized = JSON.stringify(value === undefined ? null : value);
    const updatedAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO kv_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, serialized, updatedAt);
  }

  close(): void {
    if (this.db.isOpen) {
      this.db.close();
    }
  }
}
