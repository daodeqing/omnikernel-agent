import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ApprovalRecord,
  ApprovalStatus,
  ArtifactCategory,
  ArtifactRecord,
  BlobRecord,
  BrowserEvidenceRecord,
  CheckpointRecord,
  CitationRecord,
  CostHoldRecord,
  CostHoldStatus,
  DocumentChunkRecord,
  DocumentLocatorType,
  DocumentParserMode,
  DocumentRecord,
  DocumentStatus,
  DocumentVersionRecord,
  DurableRunEventRecord,
  DurableRunRecord,
  DurableRunStatus,
  DurableRunStepRecord,
  DurableStepStatus,
  GrillSessionRecord,
  GrillSessionStatus,
  LivePilotAuditRecord,
  MemoryRecord,
  MemoryScope,
  MemorySourceType,
  MemoryStatus,
  MessageAttachmentRecord,
  ModelRole,
  PermissionMode,
  PtyBackendKind,
  PtyChunkDirection,
  PtyChunkRecord,
  PtySessionRecord,
  PtySessionStatus,
  ResearchRunRecord,
  ResearchRunStatus,
  ScheduleExecutionRecord,
  ScheduleExecutionStatus,
  ScheduleKind,
  ScheduleMisfirePolicy,
  ScheduleRecord,
  SessionInboxItem,
  SessionRecord,
  SessionStatus,
  SideEffectClass,
  SkillScope,
  SkillTrustRecord,
  SpaceRecord,
  SwarmCandidatePatchRecord,
  SwarmPatchStatus,
  SwarmRunRecord,
  SwarmStatus,
  SwarmTaskRecord,
  SwarmTaskStatus,
  ToolOutputObjectRecord,
  UiMode,
  UploadSessionRecord,
  UploadStatus,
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
    project_instructions: asString(row.project_instructions, ''),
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
    reasoning_effort: asNullableString(row.reasoning_effort) as SessionRecord['reasoning_effort'],
    pinned_at: row.pinned_at == null ? null : asNumber(row.pinned_at),
    archived_at: row.archived_at == null ? null : asNumber(row.archived_at),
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

    // Migration 3 (Wave 2): Streaming uploads, blobs, versioned documents, chunks, attachments, citations & large tool outputs
    runMigration(3, 'wave2_uploads_documents_citations_tool_outputs', () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS upload_sessions (
          upload_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          filename TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          expected_size INTEGER NOT NULL,
          received_bytes INTEGER NOT NULL DEFAULT 0,
          chunk_size INTEGER NOT NULL DEFAULT 4194304,
          expected_sha256 TEXT,
          status TEXT NOT NULL DEFAULT 'uploading',
          blob_id TEXT,
          document_id TEXT,
          version_id TEXT,
          error_message TEXT,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_upload_sessions_space_status ON upload_sessions(space_id, status);

        CREATE TABLE IF NOT EXISTS blobs (
          blob_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          sha256 TEXT NOT NULL,
          byte_size INTEGER NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          detected_format TEXT NOT NULL DEFAULT 'unknown',
          storage_rel_path TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'attachment',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_blobs_space_sha ON blobs(space_id, sha256);

        CREATE TABLE IF NOT EXISTS documents (
          document_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT,
          display_name TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          detected_format TEXT NOT NULL DEFAULT 'unknown',
          active_version_id TEXT,
          status TEXT NOT NULL DEFAULT 'uploading',
          status_detail TEXT,
          byte_size INTEGER NOT NULL DEFAULT 0,
          deleted_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_documents_space_status ON documents(space_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS document_versions (
          version_id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          blob_id TEXT NOT NULL,
          version_number INTEGER NOT NULL DEFAULT 1,
          parser_name TEXT NOT NULL DEFAULT 'none',
          parser_version TEXT NOT NULL DEFAULT '0',
          parser_mode TEXT NOT NULL DEFAULT 'none',
          status TEXT NOT NULL DEFAULT 'parsing',
          status_detail TEXT,
          page_count INTEGER,
          char_count INTEGER NOT NULL DEFAULT 0,
          chunk_count INTEGER NOT NULL DEFAULT 0,
          warnings_json TEXT,
          created_at INTEGER NOT NULL,
          UNIQUE(document_id, version_number)
        );
        CREATE INDEX IF NOT EXISTS idx_doc_versions_doc ON document_versions(document_id, version_number DESC);

        CREATE TABLE IF NOT EXISTS document_chunks (
          chunk_id TEXT PRIMARY KEY,
          version_id TEXT NOT NULL REFERENCES document_versions(version_id) ON DELETE CASCADE,
          document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          locator_type TEXT NOT NULL,
          locator_label TEXT NOT NULL,
          page_number INTEGER,
          heading TEXT,
          slide_number INTEGER,
          sheet_name TEXT,
          cell_range TEXT,
          start_line INTEGER,
          end_line INTEGER,
          start_offset INTEGER NOT NULL DEFAULT 0,
          end_offset INTEGER NOT NULL DEFAULT 0,
          excerpt_hash TEXT NOT NULL,
          content TEXT NOT NULL,
          ocr_used INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_doc_chunks_version_idx ON document_chunks(version_id, chunk_index ASC);
        CREATE INDEX IF NOT EXISTS idx_doc_chunks_space_doc ON document_chunks(space_id, document_id, version_id);

        CREATE TABLE IF NOT EXISTS message_attachments (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          document_id TEXT NOT NULL,
          version_id TEXT,
          display_name TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          byte_size INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_msg_attach_session ON message_attachments(session_id, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_msg_attach_msg ON message_attachments(message_id);

        CREATE TABLE IF NOT EXISTS citations (
          citation_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT,
          message_id TEXT,
          document_id TEXT NOT NULL,
          version_id TEXT NOT NULL,
          chunk_id TEXT,
          locator_type TEXT NOT NULL,
          locator_label TEXT NOT NULL,
          excerpt TEXT NOT NULL,
          excerpt_hash TEXT NOT NULL,
          parser_version TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_citations_session ON citations(session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_citations_doc ON citations(document_id, version_id);

        CREATE TABLE IF NOT EXISTS tool_output_objects (
          output_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          tool_call_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          blob_id TEXT NOT NULL,
          byte_size INTEGER NOT NULL,
          line_count INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL,
          preview_head TEXT NOT NULL,
          preview_tail TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tool_outputs_session ON tool_output_objects(session_id, created_at DESC);
      `);
    });

    // Migration 4 (Wave 3): Declarative skills trust, /grill-me sessions, /research runs, and long-term memories
    runMigration(4, 'wave3_skills_grill_research_memories', () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS skill_trust (
          skill_key TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          scope TEXT NOT NULL,
          root_dir TEXT NOT NULL,
          skill_dir TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          trusted_hash TEXT,
          trusted_at INTEGER,
          trusted_by TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_skill_trust_name ON skill_trust(name);

        CREATE TABLE IF NOT EXISTS grill_sessions (
          grill_id TEXT PRIMARY KEY,
          run_id TEXT,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          topic TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'waiting_input',
          current_round INTEGER NOT NULL DEFAULT 1,
          plan_id TEXT,
          facts_json TEXT NOT NULL DEFAULT '[]',
          state_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_grill_sessions_session ON grill_sessions(session_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS research_runs (
          research_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          grill_id TEXT,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          topic TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'planned',
          config_json TEXT NOT NULL,
          report_json TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_research_runs_session ON research_runs(session_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS memories (
          memory_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT,
          scope TEXT NOT NULL DEFAULT 'space',
          branch_ref TEXT,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_id TEXT,
          source_version_id TEXT,
          source_citation_id TEXT,
          status TEXT NOT NULL DEFAULT 'candidate',
          confirmed_at INTEGER,
          confirmed_by TEXT,
          expires_at INTEGER,
          supersedes_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memories_space_status ON memories(space_id, status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source_type, source_id);

        CREATE TABLE IF NOT EXISTS deleted_memory_sources (
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          source_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          deleted_at INTEGER NOT NULL,
          PRIMARY KEY (space_id, source_type, source_id)
        );
      `);
    });

    // Migration 5 (Wave 4): Local Scheduler, Read-Only /swarm Coordination, and Isolated Browser Evidence
    runMigration(5, 'wave4_scheduler_swarm_browser', () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          schedule_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          session_id TEXT,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          name TEXT NOT NULL,
          recipe_id TEXT NOT NULL,
          params_json TEXT NOT NULL DEFAULT '{}',
          template_hash TEXT NOT NULL,
          approved_template_hash TEXT,
          approved_by TEXT,
          approved_at INTEGER,
          schedule_kind TEXT NOT NULL DEFAULT 'daily',
          timezone TEXT NOT NULL DEFAULT 'UTC',
          once_local_iso TEXT,
          daily_time TEXT,
          misfire_policy TEXT NOT NULL DEFAULT 'skip',
          paused INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER,
          next_run_utc INTEGER,
          next_local_slot_key TEXT,
          last_run_utc INTEGER,
          missed_count INTEGER NOT NULL DEFAULT 0,
          version INTEGER NOT NULL DEFAULT 1,
          lease_owner TEXT,
          lease_expires_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(paused, next_run_utc);
        CREATE INDEX IF NOT EXISTS idx_schedules_space ON schedules(space_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS schedule_executions (
          execution_id TEXT PRIMARY KEY,
          schedule_id TEXT NOT NULL REFERENCES schedules(schedule_id) ON DELETE CASCADE,
          scheduled_for_utc INTEGER NOT NULL,
          local_slot_key TEXT NOT NULL,
          run_id TEXT,
          status TEXT NOT NULL DEFAULT 'claimed',
          approval_id TEXT,
          summary TEXT,
          result_json TEXT,
          missed_slots INTEGER NOT NULL DEFAULT 0,
          inbox_acknowledged INTEGER NOT NULL DEFAULT 0,
          scheduler_instance_id TEXT NOT NULL,
          lease_owner TEXT,
          lease_expires_at INTEGER,
          version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(schedule_id, scheduled_for_utc),
          UNIQUE(schedule_id, local_slot_key)
        );
        CREATE INDEX IF NOT EXISTS idx_sched_exec_sched ON schedule_executions(schedule_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sched_exec_inbox ON schedule_executions(inbox_acknowledged, created_at DESC);

        CREATE TABLE IF NOT EXISTS swarm_runs (
          swarm_id TEXT PRIMARY KEY,
          parent_run_id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          goal TEXT NOT NULL,
          depth INTEGER NOT NULL DEFAULT 1,
          max_concurrency INTEGER NOT NULL DEFAULT 2,
          max_turns_per_agent INTEGER NOT NULL DEFAULT 6,
          budget_micro_usd INTEGER NOT NULL,
          spent_micro_usd INTEGER NOT NULL DEFAULT 0,
          held_micro_usd INTEGER NOT NULL DEFAULT 0,
          deadline_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          cancel_requested INTEGER NOT NULL DEFAULT 0,
          summary_json TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_swarm_runs_session ON swarm_runs(session_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS swarm_tasks (
          task_id TEXT PRIMARY KEY,
          swarm_id TEXT NOT NULL REFERENCES swarm_runs(swarm_id) ON DELETE CASCADE,
          child_session_id TEXT,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          depends_on_json TEXT NOT NULL DEFAULT '[]',
          model_role TEXT NOT NULL DEFAULT 'executor',
          model_id TEXT,
          gateway_id TEXT,
          allowed_tools_json TEXT NOT NULL DEFAULT '[]',
          input_refs_json TEXT NOT NULL DEFAULT '[]',
          max_turns INTEGER NOT NULL DEFAULT 6,
          deadline_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          lease_owner TEXT,
          lease_expires_at INTEGER,
          version INTEGER NOT NULL DEFAULT 1,
          turns_used INTEGER NOT NULL DEFAULT 0,
          spent_micro_usd INTEGER NOT NULL DEFAULT 0,
          result_json TEXT,
          error_message TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_swarm_tasks_swarm ON swarm_tasks(swarm_id, status);

        CREATE TABLE IF NOT EXISTS swarm_candidate_patches (
          patch_id TEXT PRIMARY KEY,
          swarm_id TEXT NOT NULL REFERENCES swarm_runs(swarm_id) ON DELETE CASCADE,
          task_id TEXT NOT NULL REFERENCES swarm_tasks(task_id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          space_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          unified_diff TEXT NOT NULL,
          proposed_content TEXT,
          rationale TEXT,
          status TEXT NOT NULL DEFAULT 'pending_review',
          checkpoint_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_swarm_patches_swarm ON swarm_candidate_patches(swarm_id, status);

        CREATE TABLE IF NOT EXISTS browser_evidence (
          evidence_id TEXT PRIMARY KEY,
          browser_session_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          space_id TEXT NOT NULL,
          action_kind TEXT NOT NULL,
          phase TEXT NOT NULL,
          url TEXT NOT NULL,
          tab_id TEXT NOT NULL,
          frame_id TEXT NOT NULL,
          doc_version INTEGER NOT NULL,
          viewport_width INTEGER NOT NULL,
          viewport_height INTEGER NOT NULL,
          dom_summary_json TEXT NOT NULL DEFAULT '{}',
          screenshot_path TEXT,
          screenshot_suppressed INTEGER NOT NULL DEFAULT 0,
          suppression_reason TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_browser_evidence_sess ON browser_evidence(browser_session_id, created_at DESC);
      `);
    });

    // Migration 6 (Wave 5): Reconnectable PTY sessions/chunks & LivePilot redacted audit log
    runMigration(6, 'wave5_pty_livepilot_voice', () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS pty_sessions (
          pty_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          space_id TEXT NOT NULL,
          actor_id TEXT NOT NULL DEFAULT 'local-master',
          cwd TEXT NOT NULL,
          shell TEXT NOT NULL,
          cols INTEGER NOT NULL DEFAULT 80,
          rows INTEGER NOT NULL DEFAULT 24,
          backend TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'alive',
          exit_code INTEGER,
          daemon_instance_id TEXT NOT NULL,
          human_takeover INTEGER NOT NULL DEFAULT 0,
          takeover_reason TEXT,
          password_prompt_active INTEGER NOT NULL DEFAULT 0,
          last_seq INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          closed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_pty_sessions_sess ON pty_sessions(session_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS pty_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pty_id TEXT NOT NULL REFERENCES pty_sessions(pty_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          direction TEXT NOT NULL DEFAULT 'output',
          text TEXT NOT NULL,
          redacted INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE(pty_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_pty_chunks_pty_seq ON pty_chunks(pty_id, seq ASC);

        CREATE TABLE IF NOT EXISTS live_pilot_audit (
          audit_id TEXT PRIMARY KEY,
          pilot_session_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          space_id TEXT NOT NULL,
          action_raw TEXT NOT NULL,
          safety_class TEXT NOT NULL,
          status TEXT NOT NULL,
          approval_id TEXT,
          desktop_mode TEXT NOT NULL,
          window_id TEXT,
          before_summary_redacted TEXT NOT NULL,
          after_summary_redacted TEXT NOT NULL,
          pii_redacted_count INTEGER NOT NULL DEFAULT 0,
          model_role TEXT,
          model_id TEXT,
          cost_micro_usd INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_live_pilot_audit_sess ON live_pilot_audit(pilot_session_id, created_at DESC);
      `);
    });

    // Migration 7 (Wave 7): IM external task entry & A2A v1.0 remote bridge
    runMigration(7, 'wave7_im_a2a_mcp_apps', () => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS im_channels (
          channel_id TEXT PRIMARY KEY,
          platform TEXT NOT NULL,
          name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          config_json TEXT NOT NULL DEFAULT '{}',
          pairing_code TEXT,
          pairing_expires_at INTEGER,
          allowed_senders_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'disabled',
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS im_cursors (
          channel_id TEXT NOT NULL REFERENCES im_channels(channel_id) ON DELETE CASCADE,
          event_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          draft_id TEXT,
          status TEXT NOT NULL DEFAULT 'processed',
          processed_at INTEGER NOT NULL,
          PRIMARY KEY (channel_id, event_id)
        );
        CREATE INDEX IF NOT EXISTS idx_im_cursors_channel ON im_cursors(channel_id, processed_at DESC);

        CREATE TABLE IF NOT EXISTS im_inbox_drafts (
          draft_id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL REFERENCES im_channels(channel_id) ON DELETE CASCADE,
          event_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          sender_name TEXT,
          platform TEXT NOT NULL,
          session_id TEXT,
          space_id TEXT NOT NULL DEFAULT 'default-space',
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending_review',
          outbound_reply_preview TEXT,
          outbound_confirmed INTEGER NOT NULL DEFAULT 0,
          outbound_sent_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(channel_id, event_id)
        );
        CREATE INDEX IF NOT EXISTS idx_im_drafts_status ON im_inbox_drafts(status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_im_drafts_sender ON im_inbox_drafts(channel_id, sender_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS a2a_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          base_url TEXT NOT NULL,
          agent_card_url TEXT,
          auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
          auth_token TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS a2a_tasks (
          task_id TEXT PRIMARY KEY,
          endpoint_id TEXT NOT NULL REFERENCES a2a_endpoints(endpoint_id) ON DELETE CASCADE,
          remote_task_id TEXT,
          context_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          space_id TEXT NOT NULL DEFAULT 'default-space',
          status TEXT NOT NULL DEFAULT 'submitted',
          prompt TEXT NOT NULL,
          input_prompt TEXT,
          last_message TEXT,
          error_message TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_a2a_tasks_ctx ON a2a_tasks(context_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_a2a_tasks_sess ON a2a_tasks(session_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS a2a_artifacts (
          artifact_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES a2a_tasks(task_id) ON DELETE CASCADE,
          context_id TEXT NOT NULL,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'text/plain',
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_a2a_artifacts_task ON a2a_artifacts(task_id, created_at ASC);
      `);
    });

    runMigration(8, 'desktop_chat_preferences', () => {
      this.addColumnIfMissing('spaces', 'project_instructions', "TEXT NOT NULL DEFAULT ''");
      this.addColumnIfMissing('sessions', 'reasoning_effort', 'TEXT');
      this.addColumnIfMissing('sessions', 'pinned_at', 'INTEGER');
      this.addColumnIfMissing('sessions', 'archived_at', 'INTEGER');
    this.addColumnIfMissing('sessions', 'auto_title', 'INTEGER NOT NULL DEFAULT 0');
    });
  }

  getRawDb(): DatabaseSync {
    return this.db;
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
    patch: { name?: string; workspacePath?: string; memoryBankMd?: string; projectInstructions?: string },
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
         SET name = ?, workspace_path = ?, memory_bank_md = ?, project_instructions = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, workspacePath, memoryBankMd, patch.projectInstructions ?? existing.project_instructions ?? '', updatedAt, id);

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
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
      if (!this.db.prepare('SELECT 1 FROM sessions WHERE archived_at IS NULL LIMIT 1').get()) {
        const spaceId = this.getSpace('default-space')?.id ?? this.listSpaces()[0].id;
        this.createSession({ spaceId, title: 'Main Session', autoTitle: true, permissionMode: 'readonly' });
      }
      this.db.exec('COMMIT');
      return { deleted: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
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
    autoTitle?: boolean;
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
           id, space_id, title, status, active_leaf_id, ui_mode, permission_mode, model_id, worktree_id, worktree_path, created_at, updated_at, auto_title
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        input.autoTitle ? 1 : 0,
      );

    return this.getSession(id)!;
  }

  /** Apply the first ordinary prompt once, without any model call. Explicit titles always win. */
  titleNewChat(id: string, candidate: string | null) {
    this.db.prepare('UPDATE sessions SET title = COALESCE(?, title), auto_title = 0 WHERE id = ? AND auto_title = 1')
      .run(candidate, id);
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
        | 'reasoning_effort'
        | 'pinned_at'
        | 'archived_at'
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
         SET title = ?, auto_title = CASE WHEN ? THEN 0 ELSE auto_title END, status = ?, active_leaf_id = ?, ui_mode = ?, permission_mode = ?, model_id = ?,
             reasoning_effort = ?, pinned_at = ?, archived_at = ?, worktree_id = ?, worktree_path = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        title,
        patch.title !== undefined ? 1 : 0,
        status,
        activeLeafId,
        uiMode,
        permissionMode,
        modelId,
        (patch.reasoning_effort !== undefined ? patch.reasoning_effort : existing.reasoning_effort) ?? null,
        (patch.pinned_at !== undefined ? patch.pinned_at : existing.pinned_at) ?? null,
        (patch.archived_at !== undefined ? patch.archived_at : existing.archived_at) ?? null,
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
    if (!remaining.some((s) => !s.archived_at)) {
      const replacement = this.createSession({
        spaceId: existing.space_id, autoTitle: true,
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
    kind?: DurableRunRecord['kind'];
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
      kind: DurableRunStepRecord['kind'];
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

  // --- Wave 2: Uploads, Blobs, Documents, Versions, Chunks, Attachments, Citations & Tool Outputs ---

  createUploadSession(input: {
    uploadId: string;
    spaceId: string;
    sessionId?: string | null;
    actorId: string;
    filename: string;
    mimeType: string;
    expectedSize: number;
    chunkSize: number;
    expectedSha256?: string | null;
    expiresAt: number;
  }): UploadSessionRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO upload_sessions (
           upload_id, space_id, session_id, actor_id, filename, mime_type,
           expected_size, received_bytes, chunk_size, expected_sha256, status,
           expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'uploading', ?, ?, ?)`,
      )
      .run(
        input.uploadId,
        input.spaceId,
        input.sessionId ?? null,
        input.actorId,
        input.filename,
        input.mimeType,
        input.expectedSize,
        input.chunkSize,
        input.expectedSha256 ?? null,
        input.expiresAt,
        now,
        now,
      );
    return this.getUploadSession(input.uploadId)!;
  }

  getUploadSession(uploadId: string): UploadSessionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM upload_sessions WHERE upload_id = ?')
      .get(uploadId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      upload_id: asString(row.upload_id),
      space_id: asString(row.space_id),
      session_id: asNullableString(row.session_id),
      actor_id: asString(row.actor_id, 'local-master'),
      filename: asString(row.filename),
      mime_type: asString(row.mime_type, 'application/octet-stream'),
      expected_size: asNumber(row.expected_size, 0),
      received_bytes: asNumber(row.received_bytes, 0),
      chunk_size: asNumber(row.chunk_size, 4 * 1024 * 1024),
      expected_sha256: asNullableString(row.expected_sha256),
      status: asString(row.status, 'uploading') as UploadStatus,
      blob_id: asNullableString(row.blob_id),
      document_id: asNullableString(row.document_id),
      version_id: asNullableString(row.version_id),
      error_message: asNullableString(row.error_message),
      expires_at: asNumber(row.expires_at, 0),
      created_at: asNumber(row.created_at, 0),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  updateUploadSession(
    uploadId: string,
    patch: Partial<{
      receivedBytes: number;
      status: UploadStatus;
      blobId: string | null;
      documentId: string | null;
      versionId: string | null;
      errorMessage: string | null;
    }>,
  ): UploadSessionRecord | undefined {
    const existing = this.getUploadSession(uploadId);
    if (!existing) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE upload_sessions SET
           received_bytes = ?, status = ?, blob_id = ?, document_id = ?,
           version_id = ?, error_message = ?, updated_at = ?
         WHERE upload_id = ?`,
      )
      .run(
        patch.receivedBytes ?? existing.received_bytes,
        patch.status ?? existing.status,
        patch.blobId !== undefined ? patch.blobId : existing.blob_id,
        patch.documentId !== undefined ? patch.documentId : existing.document_id,
        patch.versionId !== undefined ? patch.versionId : existing.version_id,
        patch.errorMessage !== undefined ? patch.errorMessage : existing.error_message,
        now,
        uploadId,
      );
    return this.getUploadSession(uploadId);
  }

  listExpiredUploads(now = Date.now()): UploadSessionRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM upload_sessions WHERE status = 'uploading' AND expires_at <= ?`)
      .all(now) as SqlRow[];
    return rows.map((r) => this.getUploadSession(asString(r.upload_id))!).filter(Boolean);
  }

  countActiveUploadsForSpace(spaceId: string, now = Date.now()): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM upload_sessions
         WHERE space_id = ? AND status = 'uploading' AND expires_at > ?`,
      )
      .get(spaceId, now) as SqlRow | undefined;
    return row ? asNumber(row.cnt, 0) : 0;
  }

  getSpaceStorageUsageBytes(spaceId: string, now = Date.now()): number {
    const blobRow = this.db
      .prepare('SELECT COALESCE(SUM(byte_size), 0) AS total FROM blobs WHERE space_id = ?')
      .get(spaceId) as SqlRow | undefined;
    const uploadRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(expected_size), 0) AS total FROM upload_sessions
         WHERE space_id = ? AND status = 'uploading' AND expires_at > ?`,
      )
      .get(spaceId, now) as SqlRow | undefined;
    return asNumber(blobRow?.total, 0) + asNumber(uploadRow?.total, 0);
  }

  createBlob(input: {
    blobId: string;
    spaceId: string;
    sha256: string;
    byteSize: number;
    mimeType: string;
    detectedFormat: string;
    storageRelPath: string;
    kind: 'attachment' | 'tool_output';
  }): BlobRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO blobs (blob_id, space_id, sha256, byte_size, mime_type, detected_format, storage_rel_path, kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.blobId,
        input.spaceId,
        input.sha256,
        input.byteSize,
        input.mimeType,
        input.detectedFormat,
        input.storageRelPath,
        input.kind,
        now,
      );
    return this.getBlob(input.blobId)!;
  }

  getBlob(blobId: string): BlobRecord | undefined {
    const row = this.db.prepare('SELECT * FROM blobs WHERE blob_id = ?').get(blobId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      blob_id: asString(row.blob_id),
      space_id: asString(row.space_id),
      sha256: asString(row.sha256),
      byte_size: asNumber(row.byte_size, 0),
      mime_type: asString(row.mime_type, 'application/octet-stream'),
      detected_format: asString(row.detected_format, 'unknown'),
      storage_rel_path: asString(row.storage_rel_path),
      kind: asString(row.kind, 'attachment') as 'attachment' | 'tool_output',
      created_at: asNumber(row.created_at, 0),
    };
  }

  deleteBlobRecord(blobId: string): void {
    this.db.prepare('DELETE FROM blobs WHERE blob_id = ?').run(blobId);
  }

  createDocument(input: {
    documentId: string;
    spaceId: string;
    sessionId?: string | null;
    displayName: string;
    mimeType: string;
    detectedFormat: string;
    status: DocumentStatus;
    statusDetail?: string | null;
    byteSize: number;
  }): DocumentRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO documents (
           document_id, space_id, session_id, display_name, mime_type, detected_format,
           active_version_id, status, status_detail, byte_size, deleted_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        input.documentId,
        input.spaceId,
        input.sessionId ?? null,
        input.displayName,
        input.mimeType,
        input.detectedFormat,
        input.status,
        input.statusDetail ?? null,
        input.byteSize,
        now,
        now,
      );
    return this.getDocument(input.documentId)!;
  }

  getDocument(documentId: string): DocumentRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM documents WHERE document_id = ?')
      .get(documentId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      document_id: asString(row.document_id),
      space_id: asString(row.space_id),
      session_id: asNullableString(row.session_id),
      display_name: asString(row.display_name),
      mime_type: asString(row.mime_type, 'application/octet-stream'),
      detected_format: asString(row.detected_format, 'unknown'),
      active_version_id: asNullableString(row.active_version_id),
      status: asString(row.status, 'uploading') as DocumentStatus,
      status_detail: asNullableString(row.status_detail),
      byte_size: asNumber(row.byte_size, 0),
      deleted_at: asNullableNumber(row.deleted_at),
      created_at: asNumber(row.created_at, 0),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  listDocuments(spaceId: string, includeDeleted = false): DocumentRecord[] {
    const rows = (
      includeDeleted
        ? this.db
            .prepare('SELECT * FROM documents WHERE space_id = ? ORDER BY updated_at DESC')
            .all(spaceId)
        : this.db
            .prepare(
              `SELECT * FROM documents WHERE space_id = ? AND status != 'deleted' AND deleted_at IS NULL ORDER BY updated_at DESC`,
            )
            .all(spaceId)
    ) as SqlRow[];
    return rows.map((r) => this.getDocument(asString(r.document_id))!).filter(Boolean);
  }

  updateDocument(
    documentId: string,
    patch: Partial<{
      activeVersionId: string | null;
      status: DocumentStatus;
      statusDetail: string | null;
      detectedFormat: string;
      deletedAt: number | null;
    }>,
  ): DocumentRecord | undefined {
    const existing = this.getDocument(documentId);
    if (!existing) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE documents SET
           active_version_id = ?, status = ?, status_detail = ?,
           detected_format = ?, deleted_at = ?, updated_at = ?
         WHERE document_id = ?`,
      )
      .run(
        patch.activeVersionId !== undefined ? patch.activeVersionId : existing.active_version_id,
        patch.status ?? existing.status,
        patch.statusDetail !== undefined ? patch.statusDetail : existing.status_detail,
        patch.detectedFormat ?? existing.detected_format,
        patch.deletedAt !== undefined ? patch.deletedAt : existing.deleted_at,
        now,
        documentId,
      );
    return this.getDocument(documentId);
  }

  createDocumentVersion(input: {
    versionId: string;
    documentId: string;
    spaceId: string;
    blobId: string;
    parserName: string;
    parserVersion: string;
    parserMode: DocumentParserMode;
    status: DocumentStatus;
    statusDetail?: string | null;
    pageCount?: number | null;
    charCount?: number;
    chunkCount?: number;
    warnings?: string[];
  }): DocumentVersionRecord {
    const now = Date.now();
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(version_number), 0) AS max_v FROM document_versions WHERE document_id = ?')
      .get(input.documentId) as SqlRow | undefined;
    const nextVersionNumber = asNumber(maxRow?.max_v, 0) + 1;
    this.db
      .prepare(
        `INSERT INTO document_versions (
           version_id, document_id, space_id, blob_id, version_number,
           parser_name, parser_version, parser_mode, status, status_detail,
           page_count, char_count, chunk_count, warnings_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.versionId,
        input.documentId,
        input.spaceId,
        input.blobId,
        nextVersionNumber,
        input.parserName,
        input.parserVersion,
        input.parserMode,
        input.status,
        input.statusDetail ?? null,
        input.pageCount ?? null,
        input.charCount ?? 0,
        input.chunkCount ?? 0,
        input.warnings && input.warnings.length > 0 ? JSON.stringify(input.warnings) : null,
        now,
      );
    return this.getDocumentVersion(input.versionId)!;
  }

  getDocumentVersion(versionId: string): DocumentVersionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM document_versions WHERE version_id = ?')
      .get(versionId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      version_id: asString(row.version_id),
      document_id: asString(row.document_id),
      space_id: asString(row.space_id),
      blob_id: asString(row.blob_id),
      version_number: asNumber(row.version_number, 1),
      parser_name: asString(row.parser_name, 'none'),
      parser_version: asString(row.parser_version, '0'),
      parser_mode: asString(row.parser_mode, 'none') as DocumentParserMode,
      status: asString(row.status, 'parsing') as DocumentStatus,
      status_detail: asNullableString(row.status_detail),
      page_count: asNullableNumber(row.page_count),
      char_count: asNumber(row.char_count, 0),
      chunk_count: asNumber(row.chunk_count, 0),
      warnings_json: asNullableString(row.warnings_json),
      created_at: asNumber(row.created_at, 0),
    };
  }

  listDocumentVersions(documentId: string): DocumentVersionRecord[] {
    const rows = this.db
      .prepare('SELECT version_id FROM document_versions WHERE document_id = ? ORDER BY version_number DESC')
      .all(documentId) as SqlRow[];
    return rows.map((r) => this.getDocumentVersion(asString(r.version_id))!).filter(Boolean);
  }

  finalizeDocumentVersionAtomically(input: {
    documentId: string;
    versionId: string;
    status: DocumentStatus;
    statusDetail?: string | null;
    pageCount?: number | null;
    charCount: number;
    chunkCount: number;
    warnings?: string[];
  }): { document: DocumentRecord; version: DocumentVersionRecord } {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE document_versions SET
             status = ?, status_detail = ?, page_count = ?, char_count = ?,
             chunk_count = ?, warnings_json = ?
           WHERE version_id = ?`,
        )
        .run(
          input.status,
          input.statusDetail ?? null,
          input.pageCount ?? null,
          input.charCount,
          input.chunkCount,
          input.warnings && input.warnings.length > 0 ? JSON.stringify(input.warnings) : null,
          input.versionId,
        );
      this.db
        .prepare(
          `UPDATE documents SET
             active_version_id = ?, status = ?, status_detail = ?, updated_at = ?
           WHERE document_id = ?`,
        )
        .run(
          input.versionId,
          input.status,
          input.statusDetail ?? null,
          now,
          input.documentId,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    return {
      document: this.getDocument(input.documentId)!,
      version: this.getDocumentVersion(input.versionId)!,
    };
  }

  insertDocumentChunksBatch(chunks: Array<{
    chunkId: string;
    versionId: string;
    documentId: string;
    spaceId: string;
    chunkIndex: number;
    locatorType: DocumentLocatorType;
    locatorLabel: string;
    pageNumber?: number | null;
    heading?: string | null;
    slideNumber?: number | null;
    sheetName?: string | null;
    cellRange?: string | null;
    startLine?: number | null;
    endLine?: number | null;
    startOffset: number;
    endOffset: number;
    excerptHash: string;
    content: string;
    ocrUsed?: boolean;
  }>): void {
    if (chunks.length === 0) return;
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO document_chunks (
         chunk_id, version_id, document_id, space_id, chunk_index,
         locator_type, locator_label, page_number, heading, slide_number,
         sheet_name, cell_range, start_line, end_line, start_offset, end_offset,
         excerpt_hash, content, ocr_used, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const c of chunks) {
        stmt.run(
          c.chunkId,
          c.versionId,
          c.documentId,
          c.spaceId,
          c.chunkIndex,
          c.locatorType,
          c.locatorLabel,
          c.pageNumber ?? null,
          c.heading ?? null,
          c.slideNumber ?? null,
          c.sheetName ?? null,
          c.cellRange ?? null,
          c.startLine ?? null,
          c.endLine ?? null,
          c.startOffset,
          c.endOffset,
          c.excerptHash,
          c.content,
          c.ocrUsed ? 1 : 0,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private mapChunkRow(row: SqlRow): DocumentChunkRecord {
    return {
      chunk_id: asString(row.chunk_id),
      version_id: asString(row.version_id),
      document_id: asString(row.document_id),
      space_id: asString(row.space_id),
      chunk_index: asNumber(row.chunk_index, 0),
      locator_type: asString(row.locator_type, 'excerpt') as DocumentLocatorType,
      locator_label: asString(row.locator_label),
      page_number: asNullableNumber(row.page_number),
      heading: asNullableString(row.heading),
      slide_number: asNullableNumber(row.slide_number),
      sheet_name: asNullableString(row.sheet_name),
      cell_range: asNullableString(row.cell_range),
      start_line: asNullableNumber(row.start_line),
      end_line: asNullableNumber(row.end_line),
      start_offset: asNumber(row.start_offset, 0),
      end_offset: asNumber(row.end_offset, 0),
      excerpt_hash: asString(row.excerpt_hash),
      content: asString(row.content),
      ocr_used: asNumber(row.ocr_used, 0),
      created_at: asNumber(row.created_at, 0),
    };
  }

  getDocumentChunk(chunkId: string): DocumentChunkRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM document_chunks WHERE chunk_id = ?')
      .get(chunkId) as SqlRow | undefined;
    return row ? this.mapChunkRow(row) : undefined;
  }

  listDocumentChunks(versionId: string, limit = 5000): DocumentChunkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM document_chunks WHERE version_id = ? ORDER BY chunk_index ASC LIMIT ?')
      .all(versionId, limit) as SqlRow[];
    return rows.map((r) => this.mapChunkRow(r));
  }

  deleteChunksForDocument(documentId: string): void {
    this.db.prepare('DELETE FROM document_chunks WHERE document_id = ?').run(documentId);
  }

  createMessageAttachment(input: {
    messageId: string;
    sessionId: string;
    spaceId: string;
    documentId: string;
    versionId?: string | null;
    displayName: string;
    mimeType: string;
    byteSize: number;
  }): MessageAttachmentRecord {
    const id = `ma_${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO message_attachments (
           id, message_id, session_id, space_id, document_id, version_id,
           display_name, mime_type, byte_size, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.messageId,
        input.sessionId,
        input.spaceId,
        input.documentId,
        input.versionId ?? null,
        input.displayName,
        input.mimeType,
        input.byteSize,
        now,
      );
    return {
      id,
      message_id: input.messageId,
      session_id: input.sessionId,
      space_id: input.spaceId,
      document_id: input.documentId,
      version_id: input.versionId ?? null,
      display_name: input.displayName,
      mime_type: input.mimeType,
      byte_size: input.byteSize,
      created_at: now,
    };
  }

  listSessionAttachments(sessionId: string): MessageAttachmentRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM message_attachments WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row.id),
      message_id: asString(row.message_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      document_id: asString(row.document_id),
      version_id: asNullableString(row.version_id),
      display_name: asString(row.display_name),
      mime_type: asString(row.mime_type, 'application/octet-stream'),
      byte_size: asNumber(row.byte_size, 0),
      created_at: asNumber(row.created_at, 0),
    }));
  }

  createCitation(input: {
    citationId?: string;
    spaceId: string;
    sessionId?: string | null;
    messageId?: string | null;
    documentId: string;
    versionId: string;
    chunkId?: string | null;
    locatorType: DocumentLocatorType;
    locatorLabel: string;
    excerpt: string;
    excerptHash: string;
    parserVersion: string;
  }): CitationRecord {
    const citationId = input.citationId?.trim() || `cite_${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO citations (
           citation_id, space_id, session_id, message_id, document_id, version_id,
           chunk_id, locator_type, locator_label, excerpt, excerpt_hash, parser_version, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        citationId,
        input.spaceId,
        input.sessionId ?? null,
        input.messageId ?? null,
        input.documentId,
        input.versionId,
        input.chunkId ?? null,
        input.locatorType,
        input.locatorLabel,
        input.excerpt.slice(0, 2000),
        input.excerptHash,
        input.parserVersion,
        now,
      );
    return this.getCitation(citationId)!;
  }

  getCitation(citationId: string): CitationRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM citations WHERE citation_id = ?')
      .get(citationId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      citation_id: asString(row.citation_id),
      space_id: asString(row.space_id),
      session_id: asNullableString(row.session_id),
      message_id: asNullableString(row.message_id),
      document_id: asString(row.document_id),
      version_id: asString(row.version_id),
      chunk_id: asNullableString(row.chunk_id),
      locator_type: asString(row.locator_type, 'excerpt') as DocumentLocatorType,
      locator_label: asString(row.locator_label),
      excerpt: asString(row.excerpt),
      excerpt_hash: asString(row.excerpt_hash),
      parser_version: asString(row.parser_version),
      created_at: asNumber(row.created_at, 0),
    };
  }

  listSessionCitations(sessionId: string, limit = 100): CitationRecord[] {
    const rows = this.db
      .prepare('SELECT citation_id FROM citations WHERE session_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(sessionId, limit) as SqlRow[];
    return rows.map((r) => this.getCitation(asString(r.citation_id))!).filter(Boolean);
  }

  createToolOutputObject(input: {
    outputId: string;
    spaceId: string;
    sessionId: string;
    toolCallId: string;
    toolName: string;
    blobId: string;
    byteSize: number;
    lineCount: number;
    sha256: string;
    previewHead: string;
    previewTail: string;
  }): ToolOutputObjectRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO tool_output_objects (
           output_id, space_id, session_id, tool_call_id, tool_name,
           blob_id, byte_size, line_count, sha256, preview_head, preview_tail, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.outputId,
        input.spaceId,
        input.sessionId,
        input.toolCallId,
        input.toolName,
        input.blobId,
        input.byteSize,
        input.lineCount,
        input.sha256,
        input.previewHead,
        input.previewTail,
        now,
      );
    return this.getToolOutputObject(input.outputId)!;
  }

  getToolOutputObject(outputId: string): ToolOutputObjectRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM tool_output_objects WHERE output_id = ?')
      .get(outputId) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      output_id: asString(row.output_id),
      space_id: asString(row.space_id),
      session_id: asString(row.session_id),
      tool_call_id: asString(row.tool_call_id),
      tool_name: asString(row.tool_name),
      blob_id: asString(row.blob_id),
      byte_size: asNumber(row.byte_size, 0),
      line_count: asNumber(row.line_count, 0),
      sha256: asString(row.sha256),
      preview_head: asString(row.preview_head),
      preview_tail: asString(row.preview_tail),
      created_at: asNumber(row.created_at, 0),
    };
  }

  // --- Wave 3: Skill Trust, Grill Sessions, Research Runs, Long-Term Memories ---

  getSkillTrust(skillKey: string): SkillTrustRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM skill_trust WHERE skill_key = ?')
      .get(skillKey) as SqlRow | undefined;
    if (!row) return undefined;
    return {
      skill_key: asString(row.skill_key),
      name: asString(row.name),
      scope: asString(row.scope, 'project') as SkillScope,
      root_dir: asString(row.root_dir),
      skill_dir: asString(row.skill_dir),
      content_hash: asString(row.content_hash),
      trusted_hash: asNullableString(row.trusted_hash),
      trusted_at: asNullableNumber(row.trusted_at),
      trusted_by: asNullableString(row.trusted_by),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  upsertSkillTrust(input: {
    skillKey: string;
    name: string;
    scope: SkillScope;
    rootDir: string;
    skillDir: string;
    contentHash: string;
    trustedHash?: string | null;
    trustedAt?: number | null;
    trustedBy?: string | null;
  }): SkillTrustRecord {
    const now = Date.now();
    const existing = this.getSkillTrust(input.skillKey);
    const trustedHash =
      input.trustedHash !== undefined ? input.trustedHash : (existing?.trusted_hash ?? null);
    const trustedAt =
      input.trustedAt !== undefined ? input.trustedAt : (existing?.trusted_at ?? null);
    const trustedBy =
      input.trustedBy !== undefined ? input.trustedBy : (existing?.trusted_by ?? null);

    this.db
      .prepare(
        `INSERT INTO skill_trust (
           skill_key, name, scope, root_dir, skill_dir, content_hash,
           trusted_hash, trusted_at, trusted_by, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(skill_key) DO UPDATE SET
           name = excluded.name,
           scope = excluded.scope,
           root_dir = excluded.root_dir,
           skill_dir = excluded.skill_dir,
           content_hash = excluded.content_hash,
           trusted_hash = excluded.trusted_hash,
           trusted_at = excluded.trusted_at,
           trusted_by = excluded.trusted_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.skillKey,
        input.name,
        input.scope,
        input.rootDir,
        input.skillDir,
        input.contentHash,
        trustedHash,
        trustedAt,
        trustedBy,
        now,
      );
    return this.getSkillTrust(input.skillKey)!;
  }

  createGrillSession(input: {
    grillId: string;
    runId: string | null;
    sessionId: string;
    spaceId: string;
    actorId: string;
    topic: string;
    status: GrillSessionStatus;
    currentRound: number;
    planId?: string | null;
    factsJson: string;
    stateJson: string;
  }): GrillSessionRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO grill_sessions (
           grill_id, run_id, session_id, space_id, actor_id, topic,
           status, current_round, plan_id, facts_json, state_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.grillId,
        input.runId,
        input.sessionId,
        input.spaceId,
        input.actorId,
        input.topic,
        input.status,
        input.currentRound,
        input.planId ?? null,
        input.factsJson,
        input.stateJson,
        now,
        now,
      );
    return this.getGrillSession(input.grillId)!;
  }

  private mapGrillRow(row: SqlRow): GrillSessionRecord {
    return {
      grill_id: asString(row.grill_id),
      run_id: asNullableString(row.run_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      actor_id: asString(row.actor_id, 'local-master'),
      topic: asString(row.topic),
      status: asString(row.status, 'waiting_input') as GrillSessionStatus,
      current_round: asNumber(row.current_round, 1),
      plan_id: asNullableString(row.plan_id),
      facts_json: asString(row.facts_json, '[]'),
      state_json: asString(row.state_json, '{}'),
      created_at: asNumber(row.created_at, 0),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  getGrillSession(grillId: string): GrillSessionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM grill_sessions WHERE grill_id = ?')
      .get(grillId) as SqlRow | undefined;
    return row ? this.mapGrillRow(row) : undefined;
  }

  listGrillSessions(sessionId?: string, spaceId?: string, limit = 50): GrillSessionRecord[] {
    let rows: SqlRow[];
    if (sessionId) {
      rows = this.db
        .prepare('SELECT * FROM grill_sessions WHERE session_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(sessionId, limit) as SqlRow[];
    } else if (spaceId) {
      rows = this.db
        .prepare('SELECT * FROM grill_sessions WHERE space_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(spaceId, limit) as SqlRow[];
    } else {
      rows = this.db
        .prepare('SELECT * FROM grill_sessions ORDER BY updated_at DESC LIMIT ?')
        .all(limit) as SqlRow[];
    }
    return rows.map((r) => this.mapGrillRow(r));
  }

  updateGrillSession(
    grillId: string,
    patch: {
      status?: GrillSessionStatus;
      currentRound?: number;
      planId?: string | null;
      factsJson?: string;
      stateJson?: string;
    },
  ): GrillSessionRecord | undefined {
    const cur = this.getGrillSession(grillId);
    if (!cur) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE grill_sessions
         SET status = ?, current_round = ?, plan_id = ?, facts_json = ?, state_json = ?, updated_at = ?
         WHERE grill_id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.currentRound ?? cur.current_round,
        patch.planId !== undefined ? patch.planId : cur.plan_id,
        patch.factsJson ?? cur.facts_json,
        patch.stateJson ?? cur.state_json,
        now,
        grillId,
      );
    return this.getGrillSession(grillId);
  }

  createResearchRun(input: {
    researchId: string;
    runId: string;
    sessionId: string;
    spaceId: string;
    grillId?: string | null;
    actorId: string;
    topic: string;
    status: ResearchRunStatus;
    configJson: string;
    reportJson?: string | null;
  }): ResearchRunRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO research_runs (
           research_id, run_id, session_id, space_id, grill_id, actor_id,
           topic, status, config_json, report_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.researchId,
        input.runId,
        input.sessionId,
        input.spaceId,
        input.grillId ?? null,
        input.actorId,
        input.topic,
        input.status,
        input.configJson,
        input.reportJson ?? null,
        now,
        now,
      );
    return this.getResearchRun(input.researchId)!;
  }

  private mapResearchRow(row: SqlRow): ResearchRunRecord {
    return {
      research_id: asString(row.research_id),
      run_id: asString(row.run_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      grill_id: asNullableString(row.grill_id),
      actor_id: asString(row.actor_id, 'local-master'),
      topic: asString(row.topic),
      status: asString(row.status, 'planned') as ResearchRunStatus,
      config_json: asString(row.config_json, '{}'),
      report_json: asNullableString(row.report_json),
      created_at: asNumber(row.created_at, 0),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  getResearchRun(researchId: string): ResearchRunRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM research_runs WHERE research_id = ?')
      .get(researchId) as SqlRow | undefined;
    return row ? this.mapResearchRow(row) : undefined;
  }

  listResearchRuns(sessionId?: string, spaceId?: string, limit = 50): ResearchRunRecord[] {
    let rows: SqlRow[];
    if (sessionId) {
      rows = this.db
        .prepare('SELECT * FROM research_runs WHERE session_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(sessionId, limit) as SqlRow[];
    } else if (spaceId) {
      rows = this.db
        .prepare('SELECT * FROM research_runs WHERE space_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(spaceId, limit) as SqlRow[];
    } else {
      rows = this.db
        .prepare('SELECT * FROM research_runs ORDER BY updated_at DESC LIMIT ?')
        .all(limit) as SqlRow[];
    }
    return rows.map((r) => this.mapResearchRow(r));
  }

  updateResearchRun(
    researchId: string,
    patch: {
      status?: ResearchRunStatus;
      configJson?: string;
      reportJson?: string | null;
    },
  ): ResearchRunRecord | undefined {
    const cur = this.getResearchRun(researchId);
    if (!cur) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE research_runs
         SET status = ?, config_json = ?, report_json = ?, updated_at = ?
         WHERE research_id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.configJson ?? cur.config_json,
        patch.reportJson !== undefined ? patch.reportJson : cur.report_json,
        now,
        researchId,
      );
    return this.getResearchRun(researchId);
  }

  private mapMemoryRow(row: SqlRow): MemoryRecord {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(asString(row.tags_json, '[]'));
      if (Array.isArray(parsed)) {
        tags = parsed.map(String);
      }
    } catch {
      tags = [];
    }
    return {
      memory_id: asString(row.memory_id),
      space_id: asString(row.space_id),
      session_id: asNullableString(row.session_id),
      scope: asString(row.scope, 'space') as MemoryScope,
      branch_ref: asNullableString(row.branch_ref),
      title: asString(row.title),
      content: asString(row.content),
      tags,
      source_type: asString(row.source_type, 'manual') as MemorySourceType,
      source_id: asNullableString(row.source_id),
      source_version_id: asNullableString(row.source_version_id),
      source_citation_id: asNullableString(row.source_citation_id),
      status: asString(row.status, 'candidate') as MemoryStatus,
      confirmed_at: asNullableNumber(row.confirmed_at),
      confirmed_by: asNullableString(row.confirmed_by),
      expires_at: asNullableNumber(row.expires_at),
      supersedes_id: asNullableString(row.supersedes_id),
      created_at: asNumber(row.created_at, 0),
      updated_at: asNumber(row.updated_at, 0),
    };
  }

  createMemory(input: {
    memoryId: string;
    spaceId: string;
    sessionId?: string | null;
    scope: MemoryScope;
    branchRef?: string | null;
    title: string;
    content: string;
    tags?: string[];
    sourceType: MemorySourceType;
    sourceId?: string | null;
    sourceVersionId?: string | null;
    sourceCitationId?: string | null;
    status?: MemoryStatus;
    confirmedAt?: number | null;
    confirmedBy?: string | null;
    expiresAt?: number | null;
    supersedesId?: string | null;
  }): MemoryRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO memories (
           memory_id, space_id, session_id, scope, branch_ref, title, content, tags_json,
           source_type, source_id, source_version_id, source_citation_id, status,
           confirmed_at, confirmed_by, expires_at, supersedes_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.memoryId,
        input.spaceId,
        input.sessionId ?? null,
        input.scope,
        input.branchRef ?? null,
        input.title,
        input.content,
        JSON.stringify(input.tags ?? []),
        input.sourceType,
        input.sourceId ?? null,
        input.sourceVersionId ?? null,
        input.sourceCitationId ?? null,
        input.status ?? 'candidate',
        input.confirmedAt ?? null,
        input.confirmedBy ?? null,
        input.expiresAt ?? null,
        input.supersedesId ?? null,
        now,
        now,
      );
    return this.getMemory(input.memoryId)!;
  }

  getMemory(memoryId: string): MemoryRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE memory_id = ?')
      .get(memoryId) as SqlRow | undefined;
    return row ? this.mapMemoryRow(row) : undefined;
  }

  listMemories(opts: {
    spaceId: string;
    status?: MemoryStatus;
    includeForgotten?: boolean;
    scope?: MemoryScope;
    branchRef?: string | null;
    limit?: number;
  }): MemoryRecord[] {
    const clauses = ['space_id = ?'];
    const args: Array<string | number> = [opts.spaceId];
    if (opts.status) {
      clauses.push('status = ?');
      args.push(opts.status);
    } else if (!opts.includeForgotten) {
      clauses.push("status != 'forgotten'");
    }
    if (opts.scope) {
      clauses.push('scope = ?');
      args.push(opts.scope);
    }
    if (opts.branchRef !== undefined && opts.branchRef !== null) {
      clauses.push('(scope = \'space\' OR branch_ref = ?)');
      args.push(opts.branchRef);
    }
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    args.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM memories WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`)
      .all(...args) as SqlRow[];
    return rows.map((r) => this.mapMemoryRow(r));
  }

  updateMemory(
    memoryId: string,
    patch: {
      title?: string;
      content?: string;
      tags?: string[];
      scope?: MemoryScope;
      branchRef?: string | null;
      status?: MemoryStatus;
      confirmedAt?: number | null;
      confirmedBy?: string | null;
      expiresAt?: number | null;
      supersedesId?: string | null;
    },
  ): MemoryRecord | undefined {
    const cur = this.getMemory(memoryId);
    if (!cur) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE memories
         SET title = ?, content = ?, tags_json = ?, scope = ?, branch_ref = ?,
             status = ?, confirmed_at = ?, confirmed_by = ?, expires_at = ?, supersedes_id = ?, updated_at = ?
         WHERE memory_id = ?`,
      )
      .run(
        patch.title ?? cur.title,
        patch.content ?? cur.content,
        JSON.stringify(patch.tags ?? cur.tags),
        patch.scope ?? cur.scope,
        patch.branchRef !== undefined ? patch.branchRef : cur.branch_ref,
        patch.status ?? cur.status,
        patch.confirmedAt !== undefined ? patch.confirmedAt : cur.confirmed_at,
        patch.confirmedBy !== undefined ? patch.confirmedBy : cur.confirmed_by,
        patch.expiresAt !== undefined ? patch.expiresAt : cur.expires_at,
        patch.supersedesId !== undefined ? patch.supersedesId : cur.supersedes_id,
        now,
        memoryId,
      );
    return this.getMemory(memoryId);
  }

  markMemorySourceDeleted(spaceId: string, sourceType: MemorySourceType, sourceId: string): void {
    this.db
      .prepare(
        `INSERT INTO deleted_memory_sources (space_id, source_type, source_id, deleted_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(space_id, source_type, source_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
      )
      .run(spaceId, sourceType, sourceId, Date.now());
  }

  isMemorySourceDeleted(spaceId: string, sourceType: MemorySourceType, sourceId: string): boolean {
    const row = this.db
      .prepare(
        'SELECT 1 AS found FROM deleted_memory_sources WHERE space_id = ? AND source_type = ? AND source_id = ?',
      )
      .get(spaceId, sourceType, sourceId) as SqlRow | undefined;
    return Boolean(row);
  }

  invalidateMemoriesBySource(spaceId: string, sourceType: MemorySourceType, sourceId: string): number {
    this.markMemorySourceDeleted(spaceId, sourceType, sourceId);
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE memories
         SET status = 'forgotten', updated_at = ?
         WHERE space_id = ? AND source_type = ? AND source_id = ? AND status != 'forgotten'`,
      )
      .run(now, spaceId, sourceType, sourceId);
    return Number(res.changes ?? 0);
  }

  // --- Wave 4: Local Schedules & Atomic Slot Claiming ---

  private mapScheduleRow(row: SqlRow): ScheduleRecord {
    return {
      schedule_id: asString(row.schedule_id),
      space_id: asString(row.space_id),
      session_id: asNullableString(row.session_id),
      actor_id: asString(row.actor_id, 'local-master'),
      name: asString(row.name),
      recipe_id: asString(row.recipe_id),
      params_json: asString(row.params_json, '{}'),
      template_hash: asString(row.template_hash),
      approved_template_hash: asNullableString(row.approved_template_hash),
      approved_by: asNullableString(row.approved_by),
      approved_at: asNullableNumber(row.approved_at),
      schedule_kind: asString(row.schedule_kind, 'daily') as ScheduleKind,
      timezone: asString(row.timezone, 'UTC'),
      once_local_iso: asNullableString(row.once_local_iso),
      daily_time: asNullableString(row.daily_time),
      misfire_policy: asString(row.misfire_policy, 'skip') as ScheduleMisfirePolicy,
      paused: asNumber(row.paused, 0),
      expires_at: asNullableNumber(row.expires_at),
      next_run_utc: asNullableNumber(row.next_run_utc),
      next_local_slot_key: asNullableString(row.next_local_slot_key),
      last_run_utc: asNullableNumber(row.last_run_utc),
      missed_count: asNumber(row.missed_count, 0),
      version: asNumber(row.version, 1),
      lease_owner: asNullableString(row.lease_owner),
      lease_expires_at: asNullableNumber(row.lease_expires_at),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private mapScheduleExecutionRow(row: SqlRow): ScheduleExecutionRecord {
    return {
      execution_id: asString(row.execution_id),
      schedule_id: asString(row.schedule_id),
      scheduled_for_utc: asNumber(row.scheduled_for_utc),
      local_slot_key: asString(row.local_slot_key),
      run_id: asNullableString(row.run_id),
      status: asString(row.status, 'claimed') as ScheduleExecutionStatus,
      approval_id: asNullableString(row.approval_id),
      summary: asNullableString(row.summary),
      result_json: asNullableString(row.result_json),
      missed_slots: asNumber(row.missed_slots, 0),
      inbox_acknowledged: asNumber(row.inbox_acknowledged, 0),
      scheduler_instance_id: asString(row.scheduler_instance_id),
      lease_owner: asNullableString(row.lease_owner),
      lease_expires_at: asNullableNumber(row.lease_expires_at),
      version: asNumber(row.version, 1),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  createSchedule(input: {
    scheduleId?: string;
    spaceId: string;
    sessionId?: string | null;
    actorId?: string;
    name: string;
    recipeId: string;
    paramsJson?: string;
    templateHash: string;
    approvedTemplateHash?: string | null;
    approvedBy?: string | null;
    approvedAt?: number | null;
    scheduleKind: ScheduleKind;
    timezone: string;
    onceLocalIso?: string | null;
    dailyTime?: string | null;
    misfirePolicy?: ScheduleMisfirePolicy;
    paused?: boolean;
    expiresAt?: number | null;
    nextRunUtc: number | null;
    nextLocalSlotKey: string | null;
    nowMs?: number;
  }): ScheduleRecord {
    const id = input.scheduleId?.trim() || `sched_${crypto.randomUUID().slice(0, 12)}`;
    const now = input.nowMs ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO schedules (
           schedule_id, space_id, session_id, actor_id, name, recipe_id, params_json,
           template_hash, approved_template_hash, approved_by, approved_at,
           schedule_kind, timezone, once_local_iso, daily_time, misfire_policy,
           paused, expires_at, next_run_utc, next_local_slot_key, last_run_utc,
           missed_count, version, lease_owner, lease_expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 1, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.spaceId,
        input.sessionId ?? null,
        input.actorId ?? 'local-master',
        input.name,
        input.recipeId,
        input.paramsJson ?? '{}',
        input.templateHash,
        input.approvedTemplateHash ?? null,
        input.approvedBy ?? null,
        input.approvedAt ?? null,
        input.scheduleKind,
        input.timezone,
        input.onceLocalIso ?? null,
        input.dailyTime ?? null,
        input.misfirePolicy ?? 'skip',
        input.paused ? 1 : 0,
        input.expiresAt ?? null,
        input.nextRunUtc,
        input.nextLocalSlotKey,
        now,
        now,
      );
    return this.getSchedule(id)!;
  }

  getSchedule(scheduleId: string): ScheduleRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM schedules WHERE schedule_id = ?')
      .get(scheduleId) as SqlRow | undefined;
    return row ? this.mapScheduleRow(row) : undefined;
  }

  listSchedules(spaceId?: string): ScheduleRecord[] {
    const rows = (
      spaceId
        ? this.db
            .prepare('SELECT * FROM schedules WHERE space_id = ? ORDER BY created_at DESC')
            .all(spaceId)
        : this.db.prepare('SELECT * FROM schedules ORDER BY created_at DESC').all()
    ) as SqlRow[];
    return rows.map((r) => this.mapScheduleRow(r));
  }

  updateSchedule(
    scheduleId: string,
    patch: {
      name?: string;
      paused?: boolean;
      misfirePolicy?: ScheduleMisfirePolicy;
      expiresAt?: number | null;
      templateHash?: string;
      approvedTemplateHash?: string | null;
      approvedBy?: string | null;
      approvedAt?: number | null;
      nextRunUtc?: number | null;
      nextLocalSlotKey?: string | null;
      missedCount?: number;
      nowMs?: number;
    },
  ): ScheduleRecord | undefined {
    const cur = this.getSchedule(scheduleId);
    if (!cur) return undefined;
    const now = patch.nowMs ?? Date.now();
    this.db
      .prepare(
        `UPDATE schedules
         SET name = ?, paused = ?, misfire_policy = ?, expires_at = ?,
             template_hash = ?, approved_template_hash = ?, approved_by = ?, approved_at = ?,
             next_run_utc = ?, next_local_slot_key = ?, missed_count = ?,
             version = version + 1, updated_at = ?
         WHERE schedule_id = ?`,
      )
      .run(
        patch.name ?? cur.name,
        patch.paused !== undefined ? (patch.paused ? 1 : 0) : cur.paused,
        patch.misfirePolicy ?? cur.misfire_policy,
        patch.expiresAt !== undefined ? patch.expiresAt : cur.expires_at,
        patch.templateHash ?? cur.template_hash,
        patch.approvedTemplateHash !== undefined
          ? patch.approvedTemplateHash
          : cur.approved_template_hash,
        patch.approvedBy !== undefined ? patch.approvedBy : cur.approved_by,
        patch.approvedAt !== undefined ? patch.approvedAt : cur.approved_at,
        patch.nextRunUtc !== undefined ? patch.nextRunUtc : cur.next_run_utc,
        patch.nextLocalSlotKey !== undefined ? patch.nextLocalSlotKey : cur.next_local_slot_key,
        patch.missedCount !== undefined ? patch.missedCount : cur.missed_count,
        now,
        scheduleId,
      );
    return this.getSchedule(scheduleId);
  }

  deleteSchedule(scheduleId: string): boolean {
    const res = this.db.prepare('DELETE FROM schedules WHERE schedule_id = ?').run(scheduleId);
    return Number(res.changes ?? 0) > 0;
  }

  hasScheduleExecutionForSlot(
    scheduleId: string,
    scheduledForUtc: number,
    localSlotKey: string,
  ): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM schedule_executions
         WHERE schedule_id = ? AND (scheduled_for_utc = ? OR local_slot_key = ?)
         LIMIT 1`,
      )
      .get(scheduleId, scheduledForUtc, localSlotKey) as SqlRow | undefined;
    return Boolean(row);
  }

  /**
   * Atomically claims a schedule slot inside a SQLite BEGIN IMMEDIATE transaction.
   * Prevents duplicate triggers across concurrent scheduler instances via optimistic
   * version + lease + UNIQUE(schedule_id, scheduled_for_utc) + UNIQUE(schedule_id, local_slot_key).
   */
  claimScheduleSlotAtomic(input: {
    scheduleId: string;
    expectedVersion: number;
    schedulerInstanceId: string;
    scheduledForUtc: number;
    localSlotKey: string;
    nextRunUtc: number | null;
    nextLocalSlotKey: string | null;
    addedMissedCount: number;
    missedSlotsInBatch: number;
    leaseMs: number;
    nowMs: number;
    skipOnly?: boolean;
  }): { claimed: boolean; execution?: ScheduleExecutionRecord; schedule?: ScheduleRecord } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT * FROM schedules WHERE schedule_id = ?')
        .get(input.scheduleId) as SqlRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }
      const sched = this.mapScheduleRow(row);
      if (sched.paused === 1) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }
      if (sched.version !== input.expectedVersion) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }
      if (
        sched.lease_owner &&
        sched.lease_owner !== input.schedulerInstanceId &&
        sched.lease_expires_at !== null &&
        sched.lease_expires_at > input.nowMs
      ) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }

      const upd = this.db
        .prepare(
          `UPDATE schedules
           SET next_run_utc = ?,
               next_local_slot_key = ?,
               last_run_utc = ?,
               missed_count = missed_count + ?,
               version = version + 1,
               lease_owner = ?,
               lease_expires_at = ?,
               updated_at = ?
           WHERE schedule_id = ? AND version = ?`,
        )
        .run(
          input.nextRunUtc,
          input.nextLocalSlotKey,
          input.skipOnly ? sched.last_run_utc : input.scheduledForUtc,
          Math.max(0, Math.floor(input.addedMissedCount)),
          input.schedulerInstanceId,
          input.nowMs + Math.max(1000, input.leaseMs),
          input.nowMs,
          input.scheduleId,
          input.expectedVersion,
        );

      if (Number(upd.changes ?? 0) !== 1) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }

      if (input.skipOnly) {
        this.db.exec('COMMIT');
        return { claimed: true, schedule: this.getSchedule(input.scheduleId) };
      }

      const execId = `sexec_${crypto.randomUUID().slice(0, 12)}`;
      const ins = this.db
        .prepare(
          `INSERT OR IGNORE INTO schedule_executions (
             execution_id, schedule_id, scheduled_for_utc, local_slot_key, run_id, status,
             approval_id, summary, result_json, missed_slots, inbox_acknowledged,
             scheduler_instance_id, lease_owner, lease_expires_at, version, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, 'claimed', NULL, NULL, NULL, ?, 0, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          execId,
          input.scheduleId,
          input.scheduledForUtc,
          input.localSlotKey,
          Math.max(0, Math.floor(input.missedSlotsInBatch)),
          input.schedulerInstanceId,
          input.schedulerInstanceId,
          input.nowMs + Math.max(1000, input.leaseMs),
          input.nowMs,
          input.nowMs,
        );

      if (Number(ins.changes ?? 0) !== 1) {
        this.db.exec('ROLLBACK');
        return { claimed: false };
      }

      this.db.exec('COMMIT');
      return {
        claimed: true,
        execution: this.getScheduleExecution(execId),
        schedule: this.getSchedule(input.scheduleId),
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  getScheduleExecution(executionId: string): ScheduleExecutionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM schedule_executions WHERE execution_id = ?')
      .get(executionId) as SqlRow | undefined;
    return row ? this.mapScheduleExecutionRow(row) : undefined;
  }

  listScheduleExecutions(opts?: {
    scheduleId?: string;
    unacknowledgedOnly?: boolean;
    limit?: number;
  }): ScheduleExecutionRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.scheduleId) {
      clauses.push('schedule_id = ?');
      params.push(opts.scheduleId);
    }
    if (opts?.unacknowledgedOnly) {
      clauses.push('inbox_acknowledged = 0');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Math.floor(opts?.limit ?? 50), 1), 500);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM schedule_executions ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as SqlRow[];
    return rows.map((r) => this.mapScheduleExecutionRow(r));
  }

  updateScheduleExecution(
    executionId: string,
    patch: {
      status?: ScheduleExecutionStatus;
      runId?: string | null;
      approvalId?: string | null;
      summary?: string | null;
      resultJson?: string | null;
      inboxAcknowledged?: boolean;
      releaseScheduleLease?: boolean;
      nowMs?: number;
    },
  ): ScheduleExecutionRecord | undefined {
    const cur = this.getScheduleExecution(executionId);
    if (!cur) return undefined;
    const now = patch.nowMs ?? Date.now();
    this.db
      .prepare(
        `UPDATE schedule_executions
         SET status = ?, run_id = ?, approval_id = ?, summary = ?, result_json = ?,
             inbox_acknowledged = ?, lease_owner = NULL, lease_expires_at = NULL,
             version = version + 1, updated_at = ?
         WHERE execution_id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.runId !== undefined ? patch.runId : cur.run_id,
        patch.approvalId !== undefined ? patch.approvalId : cur.approval_id,
        patch.summary !== undefined ? patch.summary : cur.summary,
        patch.resultJson !== undefined ? patch.resultJson : cur.result_json,
        patch.inboxAcknowledged !== undefined
          ? patch.inboxAcknowledged
            ? 1
            : 0
          : cur.inbox_acknowledged,
        now,
        executionId,
      );
    if (patch.releaseScheduleLease) {
      this.db
        .prepare(
          `UPDATE schedules SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE schedule_id = ?`,
        )
        .run(now, cur.schedule_id);
    }
    return this.getScheduleExecution(executionId);
  }

  // --- Wave 4: Read-Only /swarm Coordination, Atomic Leases & Shared Micro-USD Budget ---

  private mapSwarmRunRow(row: SqlRow): SwarmRunRecord {
    return {
      swarm_id: asString(row.swarm_id),
      parent_run_id: asString(row.parent_run_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      actor_id: asString(row.actor_id, 'local-master'),
      goal: asString(row.goal),
      depth: asNumber(row.depth, 1),
      max_concurrency: asNumber(row.max_concurrency, 2),
      max_turns_per_agent: asNumber(row.max_turns_per_agent, 6),
      budget_micro_usd: asNumber(row.budget_micro_usd, 0),
      spent_micro_usd: asNumber(row.spent_micro_usd, 0),
      held_micro_usd: asNumber(row.held_micro_usd, 0),
      deadline_at: asNumber(row.deadline_at),
      status: asString(row.status, 'running') as SwarmStatus,
      cancel_requested: asNumber(row.cancel_requested, 0),
      summary_json: asNullableString(row.summary_json),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private mapSwarmTaskRow(row: SqlRow): SwarmTaskRecord {
    return {
      task_id: asString(row.task_id),
      swarm_id: asString(row.swarm_id),
      child_session_id: asNullableString(row.child_session_id),
      title: asString(row.title),
      prompt: asString(row.prompt),
      depends_on_json: asString(row.depends_on_json, '[]'),
      model_role: asString(row.model_role, 'executor') as ModelRole,
      model_id: asNullableString(row.model_id),
      gateway_id: asNullableString(row.gateway_id),
      allowed_tools_json: asString(row.allowed_tools_json, '[]'),
      input_refs_json: asString(row.input_refs_json, '[]'),
      max_turns: asNumber(row.max_turns, 6),
      deadline_at: asNumber(row.deadline_at),
      status: asString(row.status, 'pending') as SwarmTaskStatus,
      lease_owner: asNullableString(row.lease_owner),
      lease_expires_at: asNullableNumber(row.lease_expires_at),
      version: asNumber(row.version, 1),
      turns_used: asNumber(row.turns_used, 0),
      spent_micro_usd: asNumber(row.spent_micro_usd, 0),
      result_json: asNullableString(row.result_json),
      error_message: asNullableString(row.error_message),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private mapSwarmPatchRow(row: SqlRow): SwarmCandidatePatchRecord {
    return {
      patch_id: asString(row.patch_id),
      swarm_id: asString(row.swarm_id),
      task_id: asString(row.task_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      file_path: asString(row.file_path),
      unified_diff: asString(row.unified_diff),
      proposed_content: asNullableString(row.proposed_content),
      rationale: asNullableString(row.rationale),
      status: asString(row.status, 'pending_review') as SwarmPatchStatus,
      checkpoint_id: asNullableString(row.checkpoint_id),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  createSwarmRun(input: {
    swarmId?: string;
    parentRunId: string;
    sessionId: string;
    spaceId: string;
    actorId: string;
    goal: string;
    depth: number;
    maxConcurrency: number;
    maxTurnsPerAgent: number;
    budgetMicroUsd: number;
    deadlineAt: number;
    status?: SwarmStatus;
  }): SwarmRunRecord {
    const id = input.swarmId?.trim() || `swarm_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO swarm_runs (
           swarm_id, parent_run_id, session_id, space_id, actor_id, goal,
           depth, max_concurrency, max_turns_per_agent, budget_micro_usd,
           spent_micro_usd, held_micro_usd, deadline_at, status, cancel_requested,
           summary_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(
        id,
        input.parentRunId,
        input.sessionId,
        input.spaceId,
        input.actorId,
        input.goal,
        input.depth,
        input.maxConcurrency,
        input.maxTurnsPerAgent,
        Math.max(0, Math.floor(input.budgetMicroUsd)),
        input.deadlineAt,
        input.status ?? 'running',
        now,
        now,
      );
    return this.getSwarmRun(id)!;
  }

  getSwarmRun(swarmId: string): SwarmRunRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM swarm_runs WHERE swarm_id = ?')
      .get(swarmId) as SqlRow | undefined;
    return row ? this.mapSwarmRunRow(row) : undefined;
  }

  listSwarmRuns(opts?: { sessionId?: string; spaceId?: string; limit?: number }): SwarmRunRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.sessionId) {
      clauses.push('session_id = ?');
      params.push(opts.sessionId);
    }
    if (opts?.spaceId) {
      clauses.push('space_id = ?');
      params.push(opts.spaceId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Math.floor(opts?.limit ?? 30), 1), 200);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM swarm_runs ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as SqlRow[];
    return rows.map((r) => this.mapSwarmRunRow(r));
  }

  updateSwarmRun(
    swarmId: string,
    patch: { status?: SwarmStatus; cancelRequested?: boolean; summaryJson?: string | null },
  ): SwarmRunRecord | undefined {
    const cur = this.getSwarmRun(swarmId);
    if (!cur) return undefined;
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE swarm_runs
         SET status = ?, cancel_requested = ?, summary_json = ?, updated_at = ?
         WHERE swarm_id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.cancelRequested !== undefined
          ? patch.cancelRequested
            ? 1
            : 0
          : cur.cancel_requested,
        patch.summaryJson !== undefined ? patch.summaryJson : cur.summary_json,
        now,
        swarmId,
      );
    return this.getSwarmRun(swarmId);
  }

  reserveSwarmBudgetAtomic(
    swarmId: string,
    amountMicroUsd: number,
  ): { ok: boolean; remainingMicroUsd: number; spentMicroUsd: number; heldMicroUsd: number } {
    const reserve = Math.max(0, Math.floor(amountMicroUsd));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT budget_micro_usd, spent_micro_usd, held_micro_usd, cancel_requested FROM swarm_runs WHERE swarm_id = ?')
        .get(swarmId) as SqlRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return { ok: false, remainingMicroUsd: 0, spentMicroUsd: 0, heldMicroUsd: 0 };
      }
      const budget = asNumber(row.budget_micro_usd, 0);
      const spent = asNumber(row.spent_micro_usd, 0);
      const held = asNumber(row.held_micro_usd, 0);
      const cancelled = asNumber(row.cancel_requested, 0) === 1;
      if (cancelled || spent + held + reserve > budget) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          remainingMicroUsd: Math.max(0, budget - spent - held),
          spentMicroUsd: spent,
          heldMicroUsd: held,
        };
      }
      this.db
        .prepare('UPDATE swarm_runs SET held_micro_usd = held_micro_usd + ?, updated_at = ? WHERE swarm_id = ?')
        .run(reserve, Date.now(), swarmId);
      this.db.exec('COMMIT');
      return {
        ok: true,
        remainingMicroUsd: Math.max(0, budget - spent - held - reserve),
        spentMicroUsd: spent,
        heldMicroUsd: held + reserve,
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  settleSwarmBudgetAtomic(swarmId: string, reservedMicroUsd: number, actualMicroUsd: number): void {
    const reserved = Math.max(0, Math.floor(reservedMicroUsd));
    const actual = Math.max(0, Math.floor(actualMicroUsd));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE swarm_runs
           SET held_micro_usd = MAX(0, held_micro_usd - ?),
               spent_micro_usd = spent_micro_usd + ?,
               updated_at = ?
           WHERE swarm_id = ?`,
        )
        .run(reserved, actual, Date.now(), swarmId);
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  releaseSwarmBudgetAtomic(swarmId: string, reservedMicroUsd: number): void {
    const reserved = Math.max(0, Math.floor(reservedMicroUsd));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE swarm_runs
           SET held_micro_usd = MAX(0, held_micro_usd - ?),
               updated_at = ?
           WHERE swarm_id = ?`,
        )
        .run(reserved, Date.now(), swarmId);
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  createSwarmTask(input: {
    taskId?: string;
    swarmId: string;
    childSessionId?: string | null;
    title: string;
    prompt: string;
    dependsOn?: string[];
    modelRole?: ModelRole;
    modelId?: string | null;
    gatewayId?: string | null;
    allowedTools: string[];
    inputRefs?: string[];
    maxTurns: number;
    deadlineAt: number;
  }): SwarmTaskRecord {
    const id = input.taskId?.trim() || `stask_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO swarm_tasks (
           task_id, swarm_id, child_session_id, title, prompt, depends_on_json,
           model_role, model_id, gateway_id, allowed_tools_json, input_refs_json,
           max_turns, deadline_at, status, lease_owner, lease_expires_at, version,
           turns_used, spent_micro_usd, result_json, error_message, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, 1, 0, 0, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.swarmId,
        input.childSessionId ?? null,
        input.title,
        input.prompt,
        JSON.stringify(input.dependsOn ?? []),
        input.modelRole ?? 'executor',
        input.modelId ?? null,
        input.gatewayId ?? null,
        JSON.stringify(input.allowedTools),
        JSON.stringify(input.inputRefs ?? []),
        Math.min(Math.max(1, Math.floor(input.maxTurns)), 6),
        input.deadlineAt,
        now,
        now,
      );
    return this.getSwarmTask(id)!;
  }

  getSwarmTask(taskId: string): SwarmTaskRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM swarm_tasks WHERE task_id = ?')
      .get(taskId) as SqlRow | undefined;
    return row ? this.mapSwarmTaskRow(row) : undefined;
  }

  listSwarmTasks(swarmId: string): SwarmTaskRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM swarm_tasks WHERE swarm_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(swarmId) as SqlRow[];
    return rows.map((r) => this.mapSwarmTaskRow(r));
  }

  claimSwarmTaskAtomic(input: {
    taskId: string;
    workerId: string;
    leaseMs: number;
    nowMs?: number;
  }): { claimed: boolean; task?: SwarmTaskRecord; reason?: string } {
    const now = input.nowMs ?? Date.now();
    const leaseUntil = now + Math.max(500, Math.floor(input.leaseMs));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT * FROM swarm_tasks WHERE task_id = ?')
        .get(input.taskId) as SqlRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return { claimed: false, reason: 'TASK_NOT_FOUND' };
      }
      const task = this.mapSwarmTaskRow(row);
      const swarm = this.getSwarmRun(task.swarm_id);
      if (!swarm || swarm.cancel_requested === 1 || swarm.status === 'cancelled') {
        this.db.exec('ROLLBACK');
        return { claimed: false, reason: 'PARENT_CANCELLED' };
      }
      const canClaim =
        task.status === 'pending' ||
        ((task.status === 'claimed' || task.status === 'running') &&
          task.lease_expires_at !== null &&
          task.lease_expires_at <= now);
      if (!canClaim) {
        this.db.exec('ROLLBACK');
        return { claimed: false, reason: 'ALREADY_CLAIMED_OR_DONE' };
      }

      const upd = this.db
        .prepare(
          `UPDATE swarm_tasks
           SET status = 'claimed',
               lease_owner = ?,
               lease_expires_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE task_id = ?
             AND version = ?
             AND (status = 'pending' OR (status IN ('claimed', 'running') AND lease_expires_at <= ?))`,
        )
        .run(input.workerId, leaseUntil, now, input.taskId, task.version, now);

      if (Number(upd.changes ?? 0) !== 1) {
        this.db.exec('ROLLBACK');
        return { claimed: false, reason: 'RACE_LOST' };
      }

      this.db.exec('COMMIT');
      return { claimed: true, task: this.getSwarmTask(input.taskId) };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  renewSwarmTaskLeaseAtomic(input: {
    taskId: string;
    workerId: string;
    expectedVersion: number;
    leaseMs: number;
    nextStatus?: 'claimed' | 'running';
    nowMs?: number;
  }): { ok: boolean; task?: SwarmTaskRecord; reason?: string } {
    const now = input.nowMs ?? Date.now();
    const leaseUntil = now + Math.max(500, Math.floor(input.leaseMs));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const upd = this.db
        .prepare(
          `UPDATE swarm_tasks
           SET status = COALESCE(?, status),
               lease_expires_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE task_id = ?
             AND lease_owner = ?
             AND version = ?
             AND status IN ('claimed', 'running')
             AND (lease_expires_at IS NULL OR lease_expires_at > ?)`,
        )
        .run(
          input.nextStatus ?? null,
          leaseUntil,
          now,
          input.taskId,
          input.workerId,
          input.expectedVersion,
          now,
        );
      if (Number(upd.changes ?? 0) !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'STALE_LEASE_OR_VERSION' };
      }
      this.db.exec('COMMIT');
      return { ok: true, task: this.getSwarmTask(input.taskId) };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  completeSwarmTaskAtomic(input: {
    taskId: string;
    workerId: string;
    expectedVersion: number;
    status: 'completed' | 'failed' | 'cancelled' | 'timed_out';
    turnsUsed?: number;
    spentMicroUsd?: number;
    resultJson?: string | null;
    errorMessage?: string | null;
    nowMs?: number;
  }): { ok: boolean; task?: SwarmTaskRecord; reason?: string } {
    const now = input.nowMs ?? Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const upd = this.db
        .prepare(
          `UPDATE swarm_tasks
           SET status = ?,
               turns_used = COALESCE(?, turns_used),
               spent_micro_usd = COALESCE(?, spent_micro_usd),
               result_json = ?,
               error_message = ?,
               lease_owner = NULL,
               lease_expires_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE task_id = ?
             AND lease_owner = ?
             AND version = ?
             AND status IN ('claimed', 'running')
             AND lease_expires_at > ?`,
        )
        .run(
          input.status,
          input.turnsUsed ?? null,
          input.spentMicroUsd ?? null,
          input.resultJson ?? null,
          input.errorMessage ?? null,
          now,
          input.taskId,
          input.workerId,
          input.expectedVersion,
          now,
        );
      if (Number(upd.changes ?? 0) !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'STALE_OWNER_OR_EXPIRED_LEASE' };
      }
      this.db.exec('COMMIT');
      return { ok: true, task: this.getSwarmTask(input.taskId) };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  forceCancelSwarmTasks(swarmId: string, reason: string): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE swarm_tasks
         SET status = 'cancelled', error_message = COALESCE(error_message, ?),
             lease_owner = NULL, lease_expires_at = NULL,
             version = version + 1, updated_at = ?
         WHERE swarm_id = ? AND status IN ('pending', 'claimed', 'running')`,
      )
      .run(reason, now, swarmId);
    return Number(res.changes ?? 0);
  }

  createSwarmCandidatePatch(input: {
    patchId?: string;
    swarmId: string;
    taskId: string;
    sessionId: string;
    spaceId: string;
    filePath: string;
    unifiedDiff: string;
    proposedContent?: string | null;
    rationale?: string | null;
    status?: SwarmPatchStatus;
  }): SwarmCandidatePatchRecord {
    const id = input.patchId?.trim() || `spatch_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO swarm_candidate_patches (
           patch_id, swarm_id, task_id, session_id, space_id, file_path,
           unified_diff, proposed_content, rationale, status, checkpoint_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.swarmId,
        input.taskId,
        input.sessionId,
        input.spaceId,
        input.filePath,
        input.unifiedDiff,
        input.proposedContent ?? null,
        input.rationale ?? null,
        input.status ?? 'pending_review',
        now,
        now,
      );
    return this.getSwarmCandidatePatch(id)!;
  }

  getSwarmCandidatePatch(patchId: string): SwarmCandidatePatchRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM swarm_candidate_patches WHERE patch_id = ?')
      .get(patchId) as SqlRow | undefined;
    return row ? this.mapSwarmPatchRow(row) : undefined;
  }

  listSwarmCandidatePatches(opts?: {
    swarmId?: string;
    spaceId?: string;
    status?: SwarmPatchStatus;
  }): SwarmCandidatePatchRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (opts?.swarmId) {
      clauses.push('swarm_id = ?');
      params.push(opts.swarmId);
    }
    if (opts?.spaceId) {
      clauses.push('space_id = ?');
      params.push(opts.spaceId);
    }
    if (opts?.status) {
      clauses.push('status = ?');
      params.push(opts.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM swarm_candidate_patches ${where} ORDER BY created_at DESC`)
      .all(...params) as SqlRow[];
    return rows.map((r) => this.mapSwarmPatchRow(r));
  }

  updateSwarmCandidatePatch(
    patchId: string,
    patch: { status: SwarmPatchStatus; checkpointId?: string | null },
  ): SwarmCandidatePatchRecord | undefined {
    const cur = this.getSwarmCandidatePatch(patchId);
    if (!cur) return undefined;
    this.db
      .prepare(
        `UPDATE swarm_candidate_patches
         SET status = ?, checkpoint_id = COALESCE(?, checkpoint_id), updated_at = ?
         WHERE patch_id = ?`,
      )
      .run(patch.status, patch.checkpointId ?? null, Date.now(), patchId);
    return this.getSwarmCandidatePatch(patchId);
  }

  // --- Wave 4: Desensitized Browser Evidence ---

  createBrowserEvidence(input: {
    evidenceId?: string;
    browserSessionId: string;
    sessionId: string;
    spaceId: string;
    actionKind: string;
    phase: 'before' | 'after' | 'inspect' | 'blocked';
    url: string;
    tabId: string;
    frameId: string;
    docVersion: number;
    viewportWidth: number;
    viewportHeight: number;
    domSummaryJson: string;
    screenshotPath?: string | null;
    screenshotSuppressed?: boolean;
    suppressionReason?: string | null;
  }): BrowserEvidenceRecord {
    const id = input.evidenceId?.trim() || `bevid_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO browser_evidence (
           evidence_id, browser_session_id, session_id, space_id, action_kind, phase,
           url, tab_id, frame_id, doc_version, viewport_width, viewport_height,
           dom_summary_json, screenshot_path, screenshot_suppressed, suppression_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.browserSessionId,
        input.sessionId,
        input.spaceId,
        input.actionKind,
        input.phase,
        input.url,
        input.tabId,
        input.frameId,
        input.docVersion,
        input.viewportWidth,
        input.viewportHeight,
        input.domSummaryJson,
        input.screenshotPath ?? null,
        input.screenshotSuppressed ? 1 : 0,
        input.suppressionReason ?? null,
        now,
      );
    const row = this.db
      .prepare('SELECT * FROM browser_evidence WHERE evidence_id = ?')
      .get(id) as SqlRow;
    return {
      evidence_id: asString(row.evidence_id),
      browser_session_id: asString(row.browser_session_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      action_kind: asString(row.action_kind),
      phase: asString(row.phase, 'inspect') as BrowserEvidenceRecord['phase'],
      url: asString(row.url),
      tab_id: asString(row.tab_id),
      frame_id: asString(row.frame_id),
      doc_version: asNumber(row.doc_version, 1),
      viewport_width: asNumber(row.viewport_width, 1280),
      viewport_height: asNumber(row.viewport_height, 800),
      dom_summary_json: asString(row.dom_summary_json, '{}'),
      screenshot_path: asNullableString(row.screenshot_path),
      screenshot_suppressed: asNumber(row.screenshot_suppressed, 0),
      suppression_reason: asNullableString(row.suppression_reason),
      created_at: asNumber(row.created_at),
    };
  }

  listBrowserEvidence(browserSessionId: string, limit = 50): BrowserEvidenceRecord[] {
    const capped = Math.min(Math.max(Math.floor(limit), 1), 200);
    const rows = this.db
      .prepare(
        `SELECT * FROM browser_evidence WHERE browser_session_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(browserSessionId, capped) as SqlRow[];
    return rows.map((row) => ({
      evidence_id: asString(row.evidence_id),
      browser_session_id: asString(row.browser_session_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      action_kind: asString(row.action_kind),
      phase: asString(row.phase, 'inspect') as BrowserEvidenceRecord['phase'],
      url: asString(row.url),
      tab_id: asString(row.tab_id),
      frame_id: asString(row.frame_id),
      doc_version: asNumber(row.doc_version, 1),
      viewport_width: asNumber(row.viewport_width, 1280),
      viewport_height: asNumber(row.viewport_height, 800),
      dom_summary_json: asString(row.dom_summary_json, '{}'),
      screenshot_path: asNullableString(row.screenshot_path),
      screenshot_suppressed: asNumber(row.screenshot_suppressed, 0),
      suppression_reason: asNullableString(row.suppression_reason),
      created_at: asNumber(row.created_at),
    }));
  }

  // --- Wave 5: PTY Sessions, Chunks & LivePilot Audit ---

  private mapPtySessionRow(row: SqlRow): PtySessionRecord {
    return {
      pty_id: asString(row.pty_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      actor_id: asString(row.actor_id, 'local-master'),
      cwd: asString(row.cwd),
      shell: asString(row.shell),
      cols: asNumber(row.cols, 80),
      rows: asNumber(row.rows, 24),
      backend: asString(row.backend, 'python_pty_helper') as PtyBackendKind,
      status: asString(row.status, 'alive') as PtySessionStatus,
      exit_code: row.exit_code === null || row.exit_code === undefined ? null : asNumber(row.exit_code),
      daemon_instance_id: asString(row.daemon_instance_id),
      human_takeover: asNumber(row.human_takeover, 0),
      takeover_reason: asNullableString(row.takeover_reason),
      password_prompt_active: asNumber(row.password_prompt_active, 0),
      last_seq: asNumber(row.last_seq, 0),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
      closed_at: row.closed_at === null || row.closed_at === undefined ? null : asNumber(row.closed_at),
    };
  }

  insertPtySession(rec: PtySessionRecord): PtySessionRecord {
    this.db
      .prepare(
        `INSERT INTO pty_sessions (
           pty_id, session_id, space_id, actor_id, cwd, shell, cols, rows, backend,
           status, exit_code, daemon_instance_id, human_takeover, takeover_reason,
           password_prompt_active, last_seq, created_at, updated_at, closed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.pty_id,
        rec.session_id,
        rec.space_id,
        rec.actor_id,
        rec.cwd,
        rec.shell,
        rec.cols,
        rec.rows,
        rec.backend,
        rec.status,
        rec.exit_code,
        rec.daemon_instance_id,
        rec.human_takeover,
        rec.takeover_reason,
        rec.password_prompt_active,
        rec.last_seq,
        rec.created_at,
        rec.updated_at,
        rec.closed_at,
      );
    return rec;
  }

  getPtySession(ptyId: string): PtySessionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM pty_sessions WHERE pty_id = ?')
      .get(ptyId) as SqlRow | undefined;
    return row ? this.mapPtySessionRow(row) : undefined;
  }

  listPtySessions(filter: { sessionId?: string; spaceId?: string; limit?: number } = {}): PtySessionRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.sessionId) {
      clauses.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.spaceId) {
      clauses.push('space_id = ?');
      params.push(filter.spaceId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Math.floor(filter.limit ?? 50), 1), 200);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM pty_sessions ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params) as SqlRow[];
    return rows.map((r) => this.mapPtySessionRow(r));
  }

  updatePtySession(
    ptyId: string,
    patch: Partial<
      Pick<
        PtySessionRecord,
        | 'cols'
        | 'rows'
        | 'status'
        | 'exit_code'
        | 'human_takeover'
        | 'takeover_reason'
        | 'password_prompt_active'
        | 'last_seq'
        | 'closed_at'
      >
    >,
  ): PtySessionRecord | undefined {
    const existing = this.getPtySession(ptyId);
    if (!existing) return undefined;
    const next: PtySessionRecord = {
      ...existing,
      ...patch,
      updated_at: Date.now(),
    };
    this.db
      .prepare(
        `UPDATE pty_sessions
           SET cols = ?, rows = ?, status = ?, exit_code = ?, human_takeover = ?,
               takeover_reason = ?, password_prompt_active = ?, last_seq = ?,
               updated_at = ?, closed_at = ?
         WHERE pty_id = ?`,
      )
      .run(
        next.cols,
        next.rows,
        next.status,
        next.exit_code,
        next.human_takeover,
        next.takeover_reason,
        next.password_prompt_active,
        next.last_seq,
        next.updated_at,
        next.closed_at,
        ptyId,
      );
    return next;
  }

  markStalePtySessionsHistoryOnly(currentDaemonInstanceId: string): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE pty_sessions
           SET status = 'history_only', updated_at = ?, closed_at = COALESCE(closed_at, ?)
         WHERE status = 'alive' AND daemon_instance_id != ?`,
      )
      .run(now, now, currentDaemonInstanceId);
    return Number(res.changes ?? 0);
  }

  appendPtyChunk(input: {
    ptyId: string;
    direction: PtyChunkDirection;
    text: string;
    redacted?: boolean;
  }): PtyChunkRecord {
    const now = Date.now();
    const rec = this.getPtySession(input.ptyId);
    const nextSeq = (rec?.last_seq ?? 0) + 1;
    const redacted = input.redacted ? 1 : 0;
    const info = this.db
      .prepare(
        `INSERT INTO pty_chunks (pty_id, seq, direction, text, redacted, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.ptyId, nextSeq, input.direction, input.text, redacted, now);
    this.db
      .prepare('UPDATE pty_sessions SET last_seq = ?, updated_at = ? WHERE pty_id = ?')
      .run(nextSeq, now, input.ptyId);
    return {
      id: Number(info.lastInsertRowid ?? 0),
      pty_id: input.ptyId,
      seq: nextSeq,
      direction: input.direction,
      text: input.text,
      redacted,
      created_at: now,
    };
  }

  listPtyChunks(ptyId: string, afterSeq = 0, limit = 500): PtyChunkRecord[] {
    const capped = Math.min(Math.max(Math.floor(limit), 1), 2000);
    const rows = this.db
      .prepare(
        `SELECT * FROM pty_chunks WHERE pty_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(ptyId, Math.max(0, Math.floor(afterSeq)), capped) as SqlRow[];
    return rows.map((row) => ({
      id: asNumber(row.id),
      pty_id: asString(row.pty_id),
      seq: asNumber(row.seq),
      direction: asString(row.direction, 'output') as PtyChunkDirection,
      text: asString(row.text),
      redacted: asNumber(row.redacted, 0),
      created_at: asNumber(row.created_at),
    }));
  }

  insertLivePilotAudit(input: Omit<LivePilotAuditRecord, 'audit_id' | 'created_at'>): LivePilotAuditRecord {
    const rec: LivePilotAuditRecord = {
      audit_id: `lpa_${crypto.randomBytes(6).toString('hex')}`,
      ...input,
      created_at: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO live_pilot_audit (
           audit_id, pilot_session_id, session_id, space_id, action_raw, safety_class,
           status, approval_id, desktop_mode, window_id, before_summary_redacted,
           after_summary_redacted, pii_redacted_count, model_role, model_id,
           cost_micro_usd, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.audit_id,
        rec.pilot_session_id,
        rec.session_id,
        rec.space_id,
        rec.action_raw,
        rec.safety_class,
        rec.status,
        rec.approval_id,
        rec.desktop_mode,
        rec.window_id,
        rec.before_summary_redacted,
        rec.after_summary_redacted,
        rec.pii_redacted_count,
        rec.model_role,
        rec.model_id,
        rec.cost_micro_usd,
        rec.created_at,
      );
    return rec;
  }

  listLivePilotAudit(pilotSessionId: string, limit = 100): LivePilotAuditRecord[] {
    const capped = Math.min(Math.max(Math.floor(limit), 1), 500);
    const rows = this.db
      .prepare(
        `SELECT * FROM live_pilot_audit WHERE pilot_session_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(pilotSessionId, capped) as SqlRow[];
    return rows.map((row) => ({
      audit_id: asString(row.audit_id),
      pilot_session_id: asString(row.pilot_session_id),
      session_id: asString(row.session_id),
      space_id: asString(row.space_id),
      action_raw: asString(row.action_raw),
      safety_class: asString(row.safety_class),
      status: asString(row.status),
      approval_id: asNullableString(row.approval_id),
      desktop_mode: asString(row.desktop_mode),
      window_id: asNullableString(row.window_id),
      before_summary_redacted: asString(row.before_summary_redacted),
      after_summary_redacted: asString(row.after_summary_redacted),
      pii_redacted_count: asNumber(row.pii_redacted_count, 0),
      model_role: asNullableString(row.model_role),
      model_id: asNullableString(row.model_id),
      cost_micro_usd: asNumber(row.cost_micro_usd, 0),
      created_at: asNumber(row.created_at),
    }));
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
