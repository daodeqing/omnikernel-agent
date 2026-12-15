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
  CostHoldRecord,
  CostHoldStatus,
  DurableRunEventRecord,
  DurableRunRecord,
  DurableRunStatus,
  DurableRunStepRecord,
  DurableStepStatus,
  PermissionMode,
  SessionInboxItem,
  SessionRecord,
  SessionStatus,
  SideEffectClass,
  SpaceRecord,
  UiMode,
  UsageLedgerRecord,
} from '../types.js';

type SqlRow = Record<string, unknown>;

export function getBillingDayString(ts = Date.now()): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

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
    actor_id: asNullableString(row.actor_id),
    space_id: asNullableString(row.space_id),
    run_id: asNullableString(row.run_id),
    action: asNullableString(row.action),
    target: asNullableString(row.target),
    args_hash: asNullableString(row.args_hash),
    policy_version: asNullableNumber(row.policy_version),
    expires_at: asNullableNumber(row.expires_at),
    consumed_at: asNullableNumber(row.consumed_at),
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
    request_id: asNullableString(row.request_id),
    run_id: asNullableString(row.run_id),
    pricing_version: asNullableString(row.pricing_version),
    micro_usd: asNullableNumber(row.micro_usd),
    billing_day: asNullableString(row.billing_day),
  };
}

function mapDurableRunRow(row: SqlRow): DurableRunRecord {
  return {
    run_id: asString(row.run_id),
    parent_run_id: asNullableString(row.parent_run_id),
    kind: asString(row.kind, 'recipe') as DurableRunRecord['kind'],
    recipe_id: asNullableString(row.recipe_id),
    recipe_version: asNullableString(row.recipe_version),
    session_id: asNullableString(row.session_id),
    space_id: asNullableString(row.space_id),
    actor_id: asString(row.actor_id, 'local-master'),
    role: asNullableString(row.role),
    permission_summary: asNullableString(row.permission_summary),
    status: asString(row.status, 'queued') as DurableRunStatus,
    params_json: asNullableString(row.params_json),
    result_json: asNullableString(row.result_json),
    error_message: asNullableString(row.error_message),
    lease_owner: asNullableString(row.lease_owner),
    lease_expires_at: asNullableNumber(row.lease_expires_at),
    version: asNumber(row.version, 1),
    cancel_requested: asNumber(row.cancel_requested, 0),
    last_seq: asNumber(row.last_seq, 0),
    started_at: asNullableNumber(row.started_at),
    finished_at: asNullableNumber(row.finished_at),
    created_at: asNumber(row.created_at),
    updated_at: asNumber(row.updated_at),
  };
}

function mapDurableRunStepRow(row: SqlRow): DurableRunStepRecord {
  return {
    id: asNumber(row.id),
    run_id: asString(row.run_id),
    step_id: asString(row.step_id),
    attempt: asNumber(row.attempt, 1),
    title: asString(row.title),
    kind: asString(row.kind, 'model') as DurableRunStepRecord['kind'],
    side_effect_class: asString(row.side_effect_class, 'read_only') as SideEffectClass,
    status: asString(row.status, 'queued') as DurableStepStatus,
    model_role: asNullableString(row.model_role),
    gateway_id: asNullableString(row.gateway_id),
    model_id: asNullableString(row.model_id),
    request_id: asNullableString(row.request_id),
    approval_id: asNullableString(row.approval_id),
    input_summary_json: asNullableString(row.input_summary_json),
    output_text: asNullableString(row.output_text),
    output_data_json: asNullableString(row.output_data_json),
    evidence_json: asNullableString(row.evidence_json),
    prompt_tokens: asNumber(row.prompt_tokens, 0),
    completion_tokens: asNumber(row.completion_tokens, 0),
    cached_tokens: asNumber(row.cached_tokens, 0),
    micro_usd: asNumber(row.micro_usd, 0),
    error_code: asNullableString(row.error_code),
    error_message: asNullableString(row.error_message),
    started_at: asNullableNumber(row.started_at),
    finished_at: asNullableNumber(row.finished_at),
    created_at: asNumber(row.created_at),
    updated_at: asNumber(row.updated_at),
  };
}

function mapDurableRunEventRow(row: SqlRow): DurableRunEventRecord {
  return {
    id: asNumber(row.id),
    run_id: asString(row.run_id),
    seq: asNumber(row.seq),
    session_id: asNullableString(row.session_id),
    type: asString(row.type),
    payload_json: asString(row.payload_json, '{}'),
    created_at: asNumber(row.created_at),
  };
}

function mapCostHoldRow(row: SqlRow): CostHoldRecord {
  return {
    request_id: asString(row.request_id),
    session_id: asNullableString(row.session_id),
    run_id: asNullableString(row.run_id),
    step_id: asNullableString(row.step_id),
    billing_day: asString(row.billing_day),
    provider_id: asString(row.provider_id),
    model_id: asString(row.model_id),
    role_tag: asString(row.role_tag),
    pricing_version: asString(row.pricing_version),
    reserved_micro_usd: asNumber(row.reserved_micro_usd, 0),
    actual_micro_usd: asNullableNumber(row.actual_micro_usd),
    status: asString(row.status, 'held') as CostHoldStatus,
    failure_reason: asNullableString(row.failure_reason),
    created_at: asNumber(row.created_at),
    settled_at: asNullableNumber(row.settled_at),
    updated_at: asNumber(row.updated_at),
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

  private addColumnIfMissing(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    const colNames = new Set(cols.map((c) => String(c.name || '')));
    if (!colNames.has(column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private ensureSchemaMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version?: number }>;
    const applied = new Set(appliedRows.map((r) => asNumber(r.version, 0)));

    const runMigration = (version: number, name: string, fn: () => void) => {
      if (applied.has(version)) return;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        fn();
        this.db
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(version, name, Date.now());
        this.db.exec(`PRAGMA user_version = ${version}`);
        this.db.exec('COMMIT');
        applied.add(version);
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    };

    // Migration 1: session worktree columns
    runMigration(1, 'session_worktree_columns', () => {
      this.addColumnIfMissing('sessions', 'worktree_id', 'TEXT');
      this.addColumnIfMissing('sessions', 'worktree_path', 'TEXT');
    });

    // Migration 2: W1 bound approvals, usage_ledger request_id/micro_usd, and durable runs/run_steps/run_events/cost_holds
    runMigration(2, 'w1_durable_runs_and_cost_holds', () => {
      this.addColumnIfMissing('approvals', 'actor_id', 'TEXT');
      this.addColumnIfMissing('approvals', 'space_id', 'TEXT');
      this.addColumnIfMissing('approvals', 'run_id', 'TEXT');
      this.addColumnIfMissing('approvals', 'action', 'TEXT');
      this.addColumnIfMissing('approvals', 'target', 'TEXT');
      this.addColumnIfMissing('approvals', 'args_hash', 'TEXT');
      this.addColumnIfMissing('approvals', 'policy_version', 'INTEGER');
      this.addColumnIfMissing('approvals', 'expires_at', 'INTEGER');
      this.addColumnIfMissing('approvals', 'consumed_at', 'INTEGER');

      this.addColumnIfMissing('usage_ledger', 'request_id', 'TEXT');
      this.addColumnIfMissing('usage_ledger', 'run_id', 'TEXT');
      this.addColumnIfMissing('usage_ledger', 'pricing_version', 'TEXT');
      this.addColumnIfMissing('usage_ledger', 'micro_usd', 'INTEGER');
      this.addColumnIfMissing('usage_ledger', 'billing_day', 'TEXT');
      this.db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_ledger_request_id ON usage_ledger(request_id) WHERE request_id IS NOT NULL',
      );
      this.db.exec(
        'CREATE INDEX IF NOT EXISTS idx_usage_ledger_billing_day ON usage_ledger(billing_day)',
      );

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          run_id TEXT PRIMARY KEY,
          parent_run_id TEXT,
          kind TEXT NOT NULL DEFAULT 'recipe',
          recipe_id TEXT,
          recipe_version TEXT,
          session_id TEXT,
          space_id TEXT,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          role TEXT,
          permission_summary TEXT,
          status TEXT NOT NULL DEFAULT 'queued',
          params_json TEXT,
          result_json TEXT,
          error_message TEXT,
          lease_owner TEXT,
          lease_expires_at INTEGER,
          version INTEGER NOT NULL DEFAULT 1,
          cancel_requested INTEGER NOT NULL DEFAULT 0,
          last_seq INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER,
          finished_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS run_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
          step_id TEXT NOT NULL,
          attempt INTEGER NOT NULL DEFAULT 1,
          title TEXT NOT NULL,
          kind TEXT NOT NULL,
          side_effect_class TEXT NOT NULL DEFAULT 'read_only',
          status TEXT NOT NULL DEFAULT 'queued',
          model_role TEXT,
          gateway_id TEXT,
          model_id TEXT,
          request_id TEXT,
          approval_id TEXT,
          input_summary_json TEXT,
          output_text TEXT,
          output_data_json TEXT,
          evidence_json TEXT,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          micro_usd INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          error_message TEXT,
          started_at INTEGER,
          finished_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(run_id, step_id, attempt)
        );
        CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id, id ASC);

        CREATE TABLE IF NOT EXISTS run_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          session_id TEXT,
          type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(run_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq);
        CREATE INDEX IF NOT EXISTS idx_run_events_session_seq ON run_events(session_id, id);

        CREATE TABLE IF NOT EXISTS cost_holds (
          request_id TEXT PRIMARY KEY,
          session_id TEXT,
          run_id TEXT,
          step_id TEXT,
          billing_day TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          role_tag TEXT NOT NULL,
          pricing_version TEXT NOT NULL,
          reserved_micro_usd INTEGER NOT NULL,
          actual_micro_usd INTEGER,
          status TEXT NOT NULL DEFAULT 'held',
          failure_reason TEXT,
          created_at INTEGER NOT NULL,
          settled_at INTEGER,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cost_holds_day_status ON cost_holds(billing_day, status);
      `);
    });
  }

  getSchemaVersion(): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations')
      .get() as SqlRow | undefined;
    return row ? asNumber(row.v, 0) : 0;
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
    actorId?: string | null;
    spaceId?: string | null;
    runId?: string | null;
    action?: string | null;
    target?: string | null;
    argsHash?: string | null;
    policyVersion?: number | null;
    expiresAt?: number | null;
  }): ApprovalRecord {
    const id = input.id?.trim() || crypto.randomUUID();
    const createdAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO approvals (
           id, session_id, tool_name, args_json, risk_reason, status, decision_note, created_at, resolved_at,
           actor_id, space_id, run_id, action, target, args_hash, policy_version, expires_at, consumed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        input.actorId ?? null,
        input.spaceId ?? null,
        input.runId ?? null,
        input.action ?? input.toolName,
        input.target ?? null,
        input.argsHash ?? null,
        input.policyVersion ?? null,
        input.expiresAt ?? null,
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

  consumeApprovalAtomically(id: string, now = Date.now()): boolean {
    const res = this.db
      .prepare(
        `UPDATE approvals
         SET consumed_at = ?
         WHERE id = ?
           AND status = 'approved'
           AND consumed_at IS NULL
           AND (expires_at IS NULL OR expires_at >= ?)`,
      )
      .run(now, id, now);
    return Number(res.changes) === 1;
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

  // --- Usage Ledger & Micro-USD Cost Holds ---

  recordUsage(input: {
    sessionId?: string | null;
    providerId: string;
    modelId: string;
    roleTag: string;
    promptTokens: number;
    completionTokens: number;
    cachedTokens?: number;
    estimatedUsd?: number;
    requestId?: string | null;
    runId?: string | null;
    pricingVersion?: string | null;
    microUsd?: number | null;
    billingDay?: string | null;
  }): UsageLedgerRecord {
    const createdAt = Date.now();
    const requestId = input.requestId?.trim() || null;
    if (requestId) {
      const existing = this.db
        .prepare('SELECT * FROM usage_ledger WHERE request_id = ?')
        .get(requestId) as SqlRow | undefined;
      if (existing) {
        return mapUsageRow(existing);
      }
    }

    const microUsd =
      typeof input.microUsd === 'number' && Number.isFinite(input.microUsd)
        ? Math.max(0, Math.round(input.microUsd))
        : Math.max(0, Math.round((input.estimatedUsd ?? 0) * 1_000_000));
    const estimatedUsd =
      typeof input.estimatedUsd === 'number' && Number.isFinite(input.estimatedUsd)
        ? input.estimatedUsd
        : Number((microUsd / 1_000_000).toFixed(6));
    const billingDay = input.billingDay?.trim() || getBillingDayString(createdAt);

    const res = this.db
      .prepare(
        `INSERT INTO usage_ledger (
           session_id, provider_id, model_id, role_tag,
           prompt_tokens, completion_tokens, cached_tokens, estimated_usd, created_at,
           request_id, run_id, pricing_version, micro_usd, billing_day
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId ?? null,
        input.providerId,
        input.modelId,
        input.roleTag,
        input.promptTokens,
        input.completionTokens,
        input.cachedTokens ?? 0,
        estimatedUsd,
        createdAt,
        requestId,
        input.runId ?? null,
        input.pricingVersion ?? null,
        microUsd,
        billingDay,
      );

    const row = this.db
      .prepare('SELECT * FROM usage_ledger WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as SqlRow;
    return mapUsageRow(row);
  }

  getTodaySpendUsd(): number {
    return Number((this.getTodayMicroUsdSummary().settledMicroUsd / 1_000_000).toFixed(6));
  }

  getTodayMicroUsdSummary(billingDay = getBillingDayString()): {
    billingDay: string;
    settledMicroUsd: number;
    heldMicroUsd: number;
    needsReconcileMicroUsd: number;
    totalCommittedMicroUsd: number;
  } {
    const startMs = getTodayStartMs();
    const settledRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN micro_usd IS NOT NULL THEN micro_usd ELSE CAST(ROUND(estimated_usd * 1000000) AS INTEGER) END), 0) AS total
         FROM usage_ledger
         WHERE billing_day = ? OR (billing_day IS NULL AND created_at >= ?)`,
      )
      .get(billingDay, startMs) as SqlRow | undefined;
    const heldRow = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'held' THEN reserved_micro_usd ELSE 0 END), 0) AS heldMicro,
           COALESCE(SUM(CASE WHEN status = 'needs_reconcile' THEN reserved_micro_usd ELSE 0 END), 0) AS reconcileMicro
         FROM cost_holds
         WHERE billing_day = ?`,
      )
      .get(billingDay) as SqlRow | undefined;

    const settledMicroUsd = settledRow ? asNumber(settledRow.total, 0) : 0;
    const heldMicroUsd = heldRow ? asNumber(heldRow.heldMicro, 0) : 0;
    const needsReconcileMicroUsd = heldRow ? asNumber(heldRow.reconcileMicro, 0) : 0;
    return {
      billingDay,
      settledMicroUsd,
      heldMicroUsd,
      needsReconcileMicroUsd,
      totalCommittedMicroUsd: settledMicroUsd + heldMicroUsd + needsReconcileMicroUsd,
    };
  }

  reserveCostHold(input: {
    requestId: string;
    sessionId?: string | null;
    runId?: string | null;
    stepId?: string | null;
    billingDay?: string;
    providerId: string;
    modelId: string;
    roleTag: string;
    pricingVersion: string;
    reservedMicroUsd: number;
    dailyBudgetMicroUsd: number;
  }): {
    ok: boolean;
    hold?: CostHoldRecord;
    settledMicroUsd: number;
    activeHeldMicroUsd: number;
    dailyBudgetMicroUsd: number;
  } {
    const now = Date.now();
    const billingDay = input.billingDay || getBillingDayString(now);
    const reserved = Math.max(0, Math.ceil(input.reservedMicroUsd));
    const budgetLimit = Math.max(0, Math.round(input.dailyBudgetMicroUsd));
    const startMs = getTodayStartMs();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db
        .prepare('SELECT * FROM cost_holds WHERE request_id = ?')
        .get(input.requestId) as SqlRow | undefined;
      if (existing) {
        this.db.exec('COMMIT');
        const summary = this.getTodayMicroUsdSummary(billingDay);
        return {
          ok: true,
          hold: mapCostHoldRow(existing),
          settledMicroUsd: summary.settledMicroUsd,
          activeHeldMicroUsd: summary.heldMicroUsd + summary.needsReconcileMicroUsd,
          dailyBudgetMicroUsd: budgetLimit,
        };
      }

      const settledRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN micro_usd IS NOT NULL THEN micro_usd ELSE CAST(ROUND(estimated_usd * 1000000) AS INTEGER) END), 0) AS total
           FROM usage_ledger
           WHERE billing_day = ? OR (billing_day IS NULL AND created_at >= ?)`,
        )
        .get(billingDay, startMs) as SqlRow | undefined;
      const heldRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(reserved_micro_usd), 0) AS total
           FROM cost_holds
           WHERE billing_day = ? AND status IN ('held', 'needs_reconcile')`,
        )
        .get(billingDay) as SqlRow | undefined;

      const settledMicroUsd = settledRow ? asNumber(settledRow.total, 0) : 0;
      const activeHeldMicroUsd = heldRow ? asNumber(heldRow.total, 0) : 0;

      if (budgetLimit > 0 && settledMicroUsd + activeHeldMicroUsd + reserved > budgetLimit) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          settledMicroUsd,
          activeHeldMicroUsd,
          dailyBudgetMicroUsd: budgetLimit,
        };
      }

      this.db
        .prepare(
          `INSERT INTO cost_holds (
             request_id, session_id, run_id, step_id, billing_day,
             provider_id, model_id, role_tag, pricing_version,
             reserved_micro_usd, actual_micro_usd, status, failure_reason,
             created_at, settled_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'held', NULL, ?, NULL, ?)`,
        )
        .run(
          input.requestId,
          input.sessionId ?? null,
          input.runId ?? null,
          input.stepId ?? null,
          billingDay,
          input.providerId,
          input.modelId,
          input.roleTag,
          input.pricingVersion,
          reserved,
          now,
          now,
        );

      const inserted = this.db
        .prepare('SELECT * FROM cost_holds WHERE request_id = ?')
        .get(input.requestId) as SqlRow;
      this.db.exec('COMMIT');

      return {
        ok: true,
        hold: mapCostHoldRow(inserted),
        settledMicroUsd,
        activeHeldMicroUsd: activeHeldMicroUsd + reserved,
        dailyBudgetMicroUsd: budgetLimit,
      };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  settleCostHold(input: {
    requestId: string;
    providerId: string;
    modelId: string;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    actualMicroUsd: number;
  }): { hold?: CostHoldRecord; usage?: UsageLedgerRecord; alreadySettled: boolean } {
    const now = Date.now();
    const actualMicro = Math.max(0, Math.round(input.actualMicroUsd));
    const estimatedUsd = Number((actualMicro / 1_000_000).toFixed(6));

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const holdRow = this.db
        .prepare('SELECT * FROM cost_holds WHERE request_id = ?')
        .get(input.requestId) as SqlRow | undefined;
      if (!holdRow) {
        this.db.exec('ROLLBACK');
        return { alreadySettled: false };
      }
      const hold = mapCostHoldRow(holdRow);
      if (hold.status === 'settled') {
        const existingUsage = this.db
          .prepare('SELECT * FROM usage_ledger WHERE request_id = ?')
          .get(input.requestId) as SqlRow | undefined;
        this.db.exec('COMMIT');
        return {
          hold,
          usage: existingUsage ? mapUsageRow(existingUsage) : undefined,
          alreadySettled: true,
        };
      }

      this.db
        .prepare(
          `UPDATE cost_holds
           SET status = 'settled', provider_id = ?, model_id = ?, actual_micro_usd = ?, settled_at = ?, updated_at = ?
           WHERE request_id = ?`,
        )
        .run(input.providerId, input.modelId, actualMicro, now, now, input.requestId);

      const existingUsage = this.db
        .prepare('SELECT * FROM usage_ledger WHERE request_id = ?')
        .get(input.requestId) as SqlRow | undefined;

      let usageRow: SqlRow;
      if (existingUsage) {
        usageRow = existingUsage;
      } else {
        const res = this.db
          .prepare(
            `INSERT INTO usage_ledger (
               session_id, provider_id, model_id, role_tag,
               prompt_tokens, completion_tokens, cached_tokens, estimated_usd, created_at,
               request_id, run_id, pricing_version, micro_usd, billing_day
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            hold.session_id,
            input.providerId,
            input.modelId,
            hold.role_tag,
            input.promptTokens,
            input.completionTokens,
            input.cachedTokens,
            estimatedUsd,
            now,
            hold.request_id,
            hold.run_id,
            hold.pricing_version,
            actualMicro,
            hold.billing_day,
          );
        usageRow = this.db
          .prepare('SELECT * FROM usage_ledger WHERE id = ?')
          .get(Number(res.lastInsertRowid)) as SqlRow;
      }

      const updatedHold = this.db
        .prepare('SELECT * FROM cost_holds WHERE request_id = ?')
        .get(input.requestId) as SqlRow;
      this.db.exec('COMMIT');

      return {
        hold: mapCostHoldRow(updatedHold),
        usage: mapUsageRow(usageRow),
        alreadySettled: false,
      };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  releaseCostHold(requestId: string, failureReason?: string): CostHoldRecord | undefined {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE cost_holds
         SET status = 'released', actual_micro_usd = 0, failure_reason = ?, updated_at = ?
         WHERE request_id = ? AND status = 'held'`,
      )
      .run(failureReason ?? null, now, requestId);
    return this.getCostHold(requestId);
  }

  markCostHoldNeedsReconcile(requestId: string, failureReason: string): CostHoldRecord | undefined {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE cost_holds
         SET status = 'needs_reconcile', failure_reason = ?, updated_at = ?
         WHERE request_id = ? AND status IN ('held', 'needs_reconcile')`,
      )
      .run(failureReason, now, requestId);
    return this.getCostHold(requestId);
  }

  getCostHold(requestId: string): CostHoldRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM cost_holds WHERE request_id = ?')
      .get(requestId) as SqlRow | undefined;
    return row ? mapCostHoldRow(row) : undefined;
  }

  listCostHolds(filter?: { runId?: string; billingDay?: string; status?: CostHoldStatus }): CostHoldRecord[] {
    const conds: string[] = [];
    const params: string[] = [];
    if (filter?.runId) {
      conds.push('run_id = ?');
      params.push(filter.runId);
    }
    if (filter?.billingDay) {
      conds.push('billing_day = ?');
      params.push(filter.billingDay);
    }
    if (filter?.status) {
      conds.push('status = ?');
      params.push(filter.status);
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM cost_holds ${where} ORDER BY created_at DESC`)
      .all(...params) as SqlRow[];
    return rows.map(mapCostHoldRow);
  }

  getTodayUsageStats(): {
    spendUsd: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
  } {
    const startMs = getTodayStartMs();
    const billingDay = getBillingDayString();
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(estimated_usd), 0) AS spendUsd,
           COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
           COALESCE(SUM(completion_tokens), 0) AS completionTokens,
           COALESCE(SUM(cached_tokens), 0) AS cachedTokens
         FROM usage_ledger
         WHERE billing_day = ? OR (billing_day IS NULL AND created_at >= ?)`,
      )
      .get(billingDay, startMs) as SqlRow | undefined;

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

  // --- Durable Runs, Steps & Persistent Events ---

  createDurableRun(input: {
    runId?: string;
    parentRunId?: string | null;
    kind?: 'recipe' | 'chat' | 'replay';
    recipeId?: string | null;
    recipeVersion?: string | null;
    sessionId?: string | null;
    spaceId?: string | null;
    actorId?: string;
    role?: string | null;
    permissionSummary?: string | null;
    status?: DurableRunStatus;
    paramsJson?: string | null;
    leaseOwner?: string | null;
    leaseExpiresAt?: number | null;
  }): DurableRunRecord {
    const runId = input.runId?.trim() || `run_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const status: DurableRunStatus = input.status ?? 'queued';
    const startedAt = status === 'running' ? now : null;

    this.db
      .prepare(
        `INSERT INTO runs (
           run_id, parent_run_id, kind, recipe_id, recipe_version, session_id, space_id,
           actor_id, role, permission_summary, status, params_json, result_json, error_message,
           lease_owner, lease_expires_at, version, cancel_requested, last_seq,
           started_at, finished_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1, 0, 0, ?, NULL, ?, ?)`,
      )
      .run(
        runId,
        input.parentRunId ?? null,
        input.kind ?? 'recipe',
        input.recipeId ?? null,
        input.recipeVersion ?? null,
        input.sessionId ?? null,
        input.spaceId ?? null,
        input.actorId ?? 'local-master',
        input.role ?? null,
        input.permissionSummary ?? null,
        status,
        input.paramsJson ?? null,
        input.leaseOwner ?? null,
        input.leaseExpiresAt ?? null,
        startedAt,
        now,
        now,
      );

    return this.getDurableRun(runId)!;
  }

  getDurableRun(runId: string): DurableRunRecord | undefined {
    const row = this.db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) as SqlRow | undefined;
    return row ? mapDurableRunRow(row) : undefined;
  }

  listDurableRuns(filter?: {
    sessionId?: string;
    status?: DurableRunStatus;
    limit?: number;
  }): DurableRunRecord[] {
    const conds: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.sessionId) {
      conds.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter?.status) {
      conds.push('status = ?');
      params.push(filter.status);
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const limit =
      typeof filter?.limit === 'number' && filter.limit > 0
        ? Math.min(Math.floor(filter.limit), 200)
        : 50;
    const rows = this.db
      .prepare(`SELECT * FROM runs ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as SqlRow[];
    return rows.map(mapDurableRunRow);
  }

  updateDurableRunWithEvent(
    runId: string,
    patch: {
      status?: DurableRunStatus;
      resultJson?: string | null;
      errorMessage?: string | null;
      leaseOwner?: string | null;
      leaseExpiresAt?: number | null;
      cancelRequested?: boolean;
      startedAt?: number | null;
      finishedAt?: number | null;
    },
    event?: { type: string; payload: Record<string, unknown> },
  ): { run: DurableRunRecord; eventRecord?: DurableRunEventRecord } {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existingRow = this.db
        .prepare('SELECT * FROM runs WHERE run_id = ?')
        .get(runId) as SqlRow | undefined;
      if (!existingRow) {
        this.db.exec('ROLLBACK');
        throw new Error(`Run not found: ${runId}`);
      }
      const existing = mapDurableRunRow(existingRow);

      const nextStatus = patch.status ?? existing.status;
      const nextResult = patch.resultJson !== undefined ? patch.resultJson : existing.result_json;
      const nextErr = patch.errorMessage !== undefined ? patch.errorMessage : existing.error_message;
      const nextLeaseOwner = patch.leaseOwner !== undefined ? patch.leaseOwner : existing.lease_owner;
      const nextLeaseExpires =
        patch.leaseExpiresAt !== undefined ? patch.leaseExpiresAt : existing.lease_expires_at;
      const nextCancel =
        patch.cancelRequested !== undefined ? (patch.cancelRequested ? 1 : 0) : existing.cancel_requested;
      const nextStarted =
        patch.startedAt !== undefined
          ? patch.startedAt
          : nextStatus === 'running' && existing.started_at === null
            ? now
            : existing.started_at;
      const isTerminal =
        nextStatus === 'succeeded' ||
        nextStatus === 'failed' ||
        nextStatus === 'cancelled' ||
        nextStatus === 'needs_reconcile';
      const nextFinished =
        patch.finishedAt !== undefined
          ? patch.finishedAt
          : isTerminal && existing.finished_at === null
            ? now
            : existing.finished_at;

      const nextSeq = event ? existing.last_seq + 1 : existing.last_seq;

      this.db
        .prepare(
          `UPDATE runs
           SET status = ?, result_json = ?, error_message = ?,
               lease_owner = ?, lease_expires_at = ?,
               version = version + 1, cancel_requested = ?, last_seq = ?,
               started_at = ?, finished_at = ?, updated_at = ?
           WHERE run_id = ?`,
        )
        .run(
          nextStatus,
          nextResult,
          nextErr,
          nextLeaseOwner,
          nextLeaseExpires,
          nextCancel,
          nextSeq,
          nextStarted,
          nextFinished,
          now,
          runId,
        );

      let eventRecord: DurableRunEventRecord | undefined;
      if (event) {
        const res = this.db
          .prepare(
            `INSERT INTO run_events (run_id, seq, session_id, type, payload_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(runId, nextSeq, existing.session_id, event.type, JSON.stringify(event.payload), now);
        const evRow = this.db
          .prepare('SELECT * FROM run_events WHERE id = ?')
          .get(Number(res.lastInsertRowid)) as SqlRow;
        eventRecord = mapDurableRunEventRow(evRow);
      }

      const updatedRow = this.db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) as SqlRow;
      this.db.exec('COMMIT');
      return { run: mapDurableRunRow(updatedRow), ...(eventRecord ? { eventRecord } : {}) };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  upsertRunStepWithEvent(
    input: {
      runId: string;
      stepId: string;
      attempt?: number;
      title: string;
      kind: 'model' | 'shell' | 'program' | 'approval';
      sideEffectClass: SideEffectClass;
      status: DurableStepStatus;
      modelRole?: string | null;
      gatewayId?: string | null;
      modelId?: string | null;
      requestId?: string | null;
      approvalId?: string | null;
      inputSummaryJson?: string | null;
      outputText?: string | null;
      outputDataJson?: string | null;
      evidenceJson?: string | null;
      promptTokens?: number;
      completionTokens?: number;
      cachedTokens?: number;
      microUsd?: number;
      errorCode?: string | null;
      errorMessage?: string | null;
      startedAt?: number | null;
      finishedAt?: number | null;
    },
    event?: { type: string; payload: Record<string, unknown> },
  ): { step: DurableRunStepRecord; eventRecord?: DurableRunEventRecord } {
    const now = Date.now();
    const attempt = Math.max(1, Math.floor(input.attempt ?? 1));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const runRow = this.db
        .prepare('SELECT * FROM runs WHERE run_id = ?')
        .get(input.runId) as SqlRow | undefined;
      if (!runRow) {
        this.db.exec('ROLLBACK');
        throw new Error(`Run not found: ${input.runId}`);
      }
      const run = mapDurableRunRow(runRow);

      const existingStepRow = this.db
        .prepare('SELECT * FROM run_steps WHERE run_id = ? AND step_id = ? AND attempt = ?')
        .get(input.runId, input.stepId, attempt) as SqlRow | undefined;

      if (!existingStepRow) {
        this.db
          .prepare(
            `INSERT INTO run_steps (
               run_id, step_id, attempt, title, kind, side_effect_class, status,
               model_role, gateway_id, model_id, request_id, approval_id,
               input_summary_json, output_text, output_data_json, evidence_json,
               prompt_tokens, completion_tokens, cached_tokens, micro_usd,
               error_code, error_message, started_at, finished_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.runId,
            input.stepId,
            attempt,
            input.title,
            input.kind,
            input.sideEffectClass,
            input.status,
            input.modelRole ?? null,
            input.gatewayId ?? null,
            input.modelId ?? null,
            input.requestId ?? null,
            input.approvalId ?? null,
            input.inputSummaryJson ?? null,
            input.outputText ?? null,
            input.outputDataJson ?? null,
            input.evidenceJson ?? null,
            input.promptTokens ?? 0,
            input.completionTokens ?? 0,
            input.cachedTokens ?? 0,
            input.microUsd ?? 0,
            input.errorCode ?? null,
            input.errorMessage ?? null,
            input.startedAt ?? (input.status === 'running' ? now : null),
            input.finishedAt ?? null,
            now,
            now,
          );
      } else {
        const cur = mapDurableRunStepRow(existingStepRow);
        this.db
          .prepare(
            `UPDATE run_steps
             SET title = ?, kind = ?, side_effect_class = ?, status = ?,
                 model_role = ?, gateway_id = ?, model_id = ?, request_id = ?, approval_id = ?,
                 input_summary_json = ?, output_text = ?, output_data_json = ?, evidence_json = ?,
                 prompt_tokens = ?, completion_tokens = ?, cached_tokens = ?, micro_usd = ?,
                 error_code = ?, error_message = ?, started_at = ?, finished_at = ?, updated_at = ?
             WHERE run_id = ? AND step_id = ? AND attempt = ?`,
          )
          .run(
            input.title,
            input.kind,
            input.sideEffectClass,
            input.status,
            input.modelRole !== undefined ? input.modelRole : cur.model_role,
            input.gatewayId !== undefined ? input.gatewayId : cur.gateway_id,
            input.modelId !== undefined ? input.modelId : cur.model_id,
            input.requestId !== undefined ? input.requestId : cur.request_id,
            input.approvalId !== undefined ? input.approvalId : cur.approval_id,
            input.inputSummaryJson !== undefined ? input.inputSummaryJson : cur.input_summary_json,
            input.outputText !== undefined ? input.outputText : cur.output_text,
            input.outputDataJson !== undefined ? input.outputDataJson : cur.output_data_json,
            input.evidenceJson !== undefined ? input.evidenceJson : cur.evidence_json,
            input.promptTokens !== undefined ? input.promptTokens : cur.prompt_tokens,
            input.completionTokens !== undefined ? input.completionTokens : cur.completion_tokens,
            input.cachedTokens !== undefined ? input.cachedTokens : cur.cached_tokens,
            input.microUsd !== undefined ? input.microUsd : cur.micro_usd,
            input.errorCode !== undefined ? input.errorCode : cur.error_code,
            input.errorMessage !== undefined ? input.errorMessage : cur.error_message,
            input.startedAt !== undefined ? input.startedAt : cur.started_at,
            input.finishedAt !== undefined ? input.finishedAt : cur.finished_at,
            now,
            input.runId,
            input.stepId,
            attempt,
          );
      }

      let eventRecord: DurableRunEventRecord | undefined;
      if (event) {
        const nextSeq = run.last_seq + 1;
        this.db
          .prepare('UPDATE runs SET last_seq = ?, updated_at = ? WHERE run_id = ?')
          .run(nextSeq, now, input.runId);
        const res = this.db
          .prepare(
            `INSERT INTO run_events (run_id, seq, session_id, type, payload_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(input.runId, nextSeq, run.session_id, event.type, JSON.stringify(event.payload), now);
        const evRow = this.db
          .prepare('SELECT * FROM run_events WHERE id = ?')
          .get(Number(res.lastInsertRowid)) as SqlRow;
        eventRecord = mapDurableRunEventRow(evRow);
      }

      const stepRow = this.db
        .prepare('SELECT * FROM run_steps WHERE run_id = ? AND step_id = ? AND attempt = ?')
        .get(input.runId, input.stepId, attempt) as SqlRow;
      this.db.exec('COMMIT');

      return { step: mapDurableRunStepRow(stepRow), ...(eventRecord ? { eventRecord } : {}) };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  appendRunEvent(
    runId: string,
    type: string,
    payload: Record<string, unknown>,
  ): DurableRunEventRecord {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const runRow = this.db
        .prepare('SELECT session_id, last_seq FROM runs WHERE run_id = ?')
        .get(runId) as SqlRow | undefined;
      if (!runRow) {
        this.db.exec('ROLLBACK');
        throw new Error(`Run not found: ${runId}`);
      }
      const nextSeq = asNumber(runRow.last_seq, 0) + 1;
      const sessionId = asNullableString(runRow.session_id);
      this.db
        .prepare('UPDATE runs SET last_seq = ?, updated_at = ? WHERE run_id = ?')
        .run(nextSeq, now, runId);
      const res = this.db
        .prepare(
          `INSERT INTO run_events (run_id, seq, session_id, type, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(runId, nextSeq, sessionId, type, JSON.stringify(payload), now);
      const evRow = this.db
        .prepare('SELECT * FROM run_events WHERE id = ?')
        .get(Number(res.lastInsertRowid)) as SqlRow;
      this.db.exec('COMMIT');
      return mapDurableRunEventRow(evRow);
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  listRunSteps(runId: string): DurableRunStepRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY id ASC')
      .all(runId) as SqlRow[];
    return rows.map(mapDurableRunStepRow);
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 5000): DurableRunEventRecord[] {
    const clampedLimit = Math.min(Math.max(Math.floor(limit || 5000), 1), 10000);
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(runId, afterSeq, clampedLimit) as SqlRow[];
    return rows.map(mapDurableRunEventRow);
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
