import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CheckpointRecord,
  MessageRecord,
  MessageRole,
  SessionRecord,
} from '../types.js';
import type { OmniDatabase } from './database.js';

type SqlRow = Record<string, unknown>;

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

function mapMessageRow(row: SqlRow): MessageRecord {
  return {
    id: asString(row.id),
    session_id: asString(row.session_id),
    parent_id: asNullableString(row.parent_id),
    branch_label: asNullableString(row.branch_label),
    role: asString(row.role, 'user') as MessageRole,
    content: asString(row.content, ''),
    tool_calls_json: asNullableString(row.tool_calls_json),
    tool_call_id: asNullableString(row.tool_call_id),
    meta_json: asNullableString(row.meta_json),
    model_used: asNullableString(row.model_used),
    prompt_tokens: asNumber(row.prompt_tokens, 0),
    completion_tokens: asNumber(row.completion_tokens, 0),
    cached_tokens: asNumber(row.cached_tokens, 0),
    created_at: asNumber(row.created_at),
  };
}

export class SessionTree {
  private readonly omniDb: OmniDatabase;
  private readonly dataDir: string;
  private readonly sessionsDir: string | null;

  constructor(db: OmniDatabase, dataDir: string) {
    this.omniDb = db;
    const isMemory = dataDir === ':memory:';
    this.dataDir = isMemory ? ':memory:' : path.resolve(dataDir);
    this.sessionsDir = isMemory ? null : path.join(this.dataDir, 'sessions');

    if (this.sessionsDir) {
      fs.mkdirSync(this.sessionsDir, { recursive: true });
    }
  }

  private getSessionJsonlPath(sessionId: string): string | null {
    if (!this.sessionsDir) {
      return null;
    }
    const safeSessionId = sessionId.replace(/[^A-Za-z0-9_.-]/g, '_');
    return path.join(this.sessionsDir, `${safeSessionId}.jsonl`);
  }

  private appendJsonlRecord(sessionId: string, record: MessageRecord): void {
    const jsonlPath = this.getSessionJsonlPath(sessionId);
    if (!jsonlPath || !this.sessionsDir) {
      return;
    }
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, 'utf8');
  }

  private rewriteJsonlMirror(sessionId: string, nodes: MessageRecord[]): void {
    const jsonlPath = this.getSessionJsonlPath(sessionId);
    if (!jsonlPath || !this.sessionsDir) {
      return;
    }
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    const content = nodes.map((node) => JSON.stringify(node)).join('\n');
    fs.writeFileSync(jsonlPath, content ? `${content}\n` : '', 'utf8');
  }

  appendMessage(input: {
    id?: string;
    sessionId: string;
    parentId?: string | null;
    branchLabel?: string | null;
    role: MessageRole;
    content: string;
    toolCallsJson?: string | null;
    toolCallId?: string | null;
    metaJson?: string | null;
    modelUsed?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    cachedTokens?: number;
    updateActiveLeaf?: boolean;
  }): MessageRecord {
    const session = this.omniDb.getSession(input.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${input.sessionId}`);
    }

    const resolvedParentId =
      input.parentId !== undefined ? input.parentId : (session.active_leaf_id ?? null);

    if (resolvedParentId !== null) {
      const parentMsg = this.getMessage(resolvedParentId);
      if (!parentMsg || parentMsg.session_id !== input.sessionId) {
        throw new Error(
          `Parent message ${resolvedParentId} not found in session ${input.sessionId}`,
        );
      }
    }

    const id = input.id?.trim() || crypto.randomUUID();
    const createdAt = Date.now();
    const promptTokens = input.promptTokens ?? 0;
    const completionTokens = input.completionTokens ?? 0;
    const cachedTokens = input.cachedTokens ?? 0;

    this.omniDb.db.exec('BEGIN IMMEDIATE');
    try {
      this.omniDb.db
        .prepare(
          `INSERT INTO messages (
             id, session_id, parent_id, branch_label, role, content,
             tool_calls_json, tool_call_id, meta_json, model_used,
             prompt_tokens, completion_tokens, cached_tokens, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.sessionId,
          resolvedParentId,
          input.branchLabel ?? null,
          input.role,
          input.content,
          input.toolCallsJson ?? null,
          input.toolCallId ?? null,
          input.metaJson ?? null,
          input.modelUsed ?? null,
          promptTokens,
          completionTokens,
          cachedTokens,
          createdAt,
        );

      if (input.updateActiveLeaf !== false) {
        this.omniDb.db
          .prepare('UPDATE sessions SET active_leaf_id = ?, updated_at = ? WHERE id = ?')
          .run(id, createdAt, input.sessionId);
      } else {
        this.omniDb.db
          .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
          .run(createdAt, input.sessionId);
      }

      this.omniDb.db.exec('COMMIT');
    } catch (error) {
      try {
        this.omniDb.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }

    const record = this.getMessage(id)!;
    this.appendJsonlRecord(input.sessionId, record);
    return record;
  }

  getMessage(id: string): MessageRecord | undefined {
    const row = this.omniDb.db
      .prepare('SELECT * FROM messages WHERE id = ?')
      .get(id) as SqlRow | undefined;
    return row ? mapMessageRow(row) : undefined;
  }

  getSessionTree(sessionId: string): {
    sessionId: string;
    activeLeafId: string | null;
    nodes: MessageRecord[];
  } {
    const session = this.omniDb.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const rows = this.omniDb.db
      .prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC',
      )
      .all(sessionId) as SqlRow[];

    return {
      sessionId,
      activeLeafId: session.active_leaf_id,
      nodes: rows.map(mapMessageRow),
    };
  }

  getAncestryChain(sessionId: string, leafId?: string | null): MessageRecord[] {
    const session = this.omniDb.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const targetLeafId = leafId ?? session.active_leaf_id;
    if (!targetLeafId) {
      return [];
    }

    const rows = this.omniDb.db
      .prepare('SELECT * FROM messages WHERE session_id = ?')
      .all(sessionId) as SqlRow[];
    const nodeMap = new Map<string, MessageRecord>();
    for (const row of rows) {
      const msg = mapMessageRow(row);
      nodeMap.set(msg.id, msg);
    }

    const chain: MessageRecord[] = [];
    const visited = new Set<string>();
    let currentId: string | null = targetLeafId;

    while (currentId) {
      if (visited.has(currentId)) {
        break;
      }
      visited.add(currentId);

      const node = nodeMap.get(currentId);
      if (!node) {
        break;
      }
      chain.push(node);
      currentId = node.parent_id;
    }

    chain.reverse();
    return chain;
  }

  /**
   * Build the active LLM context chain respecting the latest persisted `compaction` node
   * (modeled on earendil-works/pi buildSessionProjection).
   * - Never re-sends pre-compaction history.
   * - Safely falls back to `[latestCompaction, ...postCompactionNodes]` if `firstKeptMessageId`
   *   was pruned or is missing from the current branch (zero dangling-pointer crash).
   */
  getActiveContextChain(sessionId: string, leafId?: string | null): MessageRecord[] {
    const fullChain = this.getAncestryChain(sessionId, leafId);
    let latestCompIdx = -1;
    for (let i = fullChain.length - 1; i >= 0; i -= 1) {
      if (fullChain[i].role === 'compaction') {
        latestCompIdx = i;
        break;
      }
    }
    if (latestCompIdx === -1) {
      return fullChain;
    }

    const compNode = fullChain[latestCompIdx];
    let firstKeptId: string | null = null;
    if (compNode.meta_json) {
      try {
        const parsed = JSON.parse(compNode.meta_json) as { firstKeptMessageId?: unknown };
        if (typeof parsed.firstKeptMessageId === 'string' && parsed.firstKeptMessageId.trim()) {
          firstKeptId = parsed.firstKeptMessageId.trim();
        }
      } catch {
        // Malformed meta_json: treat as dangling and keep only compaction + post-compaction tail
      }
    }

    const postCompaction = fullChain.slice(latestCompIdx + 1);
    if (!firstKeptId) {
      return [compNode, ...postCompaction];
    }

    const keptIdx = fullChain.findIndex((m) => m.id === firstKeptId);
    if (keptIdx === -1 || keptIdx >= latestCompIdx) {
      // Dangling pointer (e.g. target node was pruned on another branch): safe fallback
      return [compNode, ...postCompaction];
    }

    // Include latest compaction checkpoint first, followed by kept pre-compaction tail (excluding older compaction nodes) and post-compaction messages
    const retainedBeforeComp = fullChain
      .slice(keptIdx, latestCompIdx)
      .filter((m) => m.role !== 'compaction');
    return [compNode, ...retainedBeforeComp, ...postCompaction];
  }

  forkSession(
    sessionId: string,
    fromMessageId: string,
    branchLabel?: string,
  ): { branchNode: MessageRecord; activeLeafId: string; parentId: string } {
    const session = this.omniDb.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const anchor = this.getMessage(fromMessageId);
    if (!anchor || anchor.session_id !== sessionId) {
      throw new Error(
        `Cannot fork: message ${fromMessageId} not found in session ${sessionId}`,
      );
    }

    const label = branchLabel?.trim() || `branch-${crypto.randomUUID().slice(0, 8)}`;
    const branchNode = this.appendMessage({
      sessionId,
      parentId: fromMessageId,
      branchLabel: label,
      role: 'system_note',
      content: `Branched: ${label}`,
      updateActiveLeaf: true,
    });

    return {
      branchNode,
      activeLeafId: branchNode.id,
      parentId: fromMessageId,
    };
  }

  selectLeaf(sessionId: string, leafId: string): SessionRecord {
    const session = this.omniDb.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const target = this.getMessage(leafId);
    if (!target || target.session_id !== sessionId) {
      throw new Error(`Leaf message ${leafId} not found in session ${sessionId}`);
    }

    const updated = this.omniDb.updateSession(sessionId, { active_leaf_id: leafId });
    if (!updated) {
      throw new Error(`Failed to update active leaf for session ${sessionId}`);
    }
    return updated;
  }

  pruneSubtree(
    sessionId: string,
    nodeId: string,
  ): { deletedIds: string[]; newActiveLeafId: string | null } {
    const session = this.omniDb.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const tree = this.getSessionTree(sessionId);
    const nodeMap = new Map<string, MessageRecord>();
    const childrenMap = new Map<string, string[]>();

    for (const node of tree.nodes) {
      nodeMap.set(node.id, node);
      if (node.parent_id) {
        const siblings = childrenMap.get(node.parent_id) ?? [];
        siblings.push(node.id);
        childrenMap.set(node.parent_id, siblings);
      }
    }

    const target = nodeMap.get(nodeId);
    if (!target) {
      throw new Error(`Message ${nodeId} not found in session ${sessionId}`);
    }

    const deletedIds: string[] = [];
    const deletedSet = new Set<string>();
    const stack: string[] = [nodeId];

    while (stack.length > 0) {
      const current = stack.pop()!;
      if (deletedSet.has(current)) {
        continue;
      }
      deletedSet.add(current);
      deletedIds.push(current);

      const children = childrenMap.get(current);
      if (children) {
        for (const childId of children) {
          if (!deletedSet.has(childId)) {
            stack.push(childId);
          }
        }
      }
    }

    const newActiveLeafId =
      session.active_leaf_id && deletedSet.has(session.active_leaf_id)
        ? (target.parent_id ?? null)
        : session.active_leaf_id;

    const now = Date.now();
    this.omniDb.db.exec('BEGIN IMMEDIATE');
    try {
      const deleteStmt = this.omniDb.db.prepare(
        'DELETE FROM messages WHERE session_id = ? AND id = ?',
      );
      for (const id of deletedIds) {
        deleteStmt.run(sessionId, id);
      }

      this.omniDb.db
        .prepare('UPDATE sessions SET active_leaf_id = ?, updated_at = ? WHERE id = ?')
        .run(newActiveLeafId, now, sessionId);

      this.omniDb.db.exec('COMMIT');
    } catch (error) {
      try {
        this.omniDb.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }

    const remaining = tree.nodes.filter((node) => !deletedSet.has(node.id));
    this.rewriteJsonlMirror(sessionId, remaining);

    return {
      deletedIds,
      newActiveLeafId,
    };
  }

  saveCheckpoint(input: {
    sessionId: string;
    messageId?: string | null;
    filePath: string;
    existedBefore: boolean;
    previousContent: string | null;
    newContent: string | null;
  }): CheckpointRecord {
    return this.omniDb.createCheckpoint({
      session_id: input.sessionId,
      message_id: input.messageId ?? null,
      file_path: path.resolve(input.filePath),
      existed_before: input.existedBefore ? 1 : 0,
      previous_content: input.previousContent,
      new_content: input.newContent,
    });
  }

  undoCheckpoint(checkpointId: string): {
    checkpoint: CheckpointRecord;
    restoredPath: string;
    action: 'restored' | 'deleted';
  } {
    const checkpoint = this.omniDb.getCheckpoint(checkpointId);
    if (!checkpoint) {
      throw new Error(`Checkpoint not found: ${checkpointId}`);
    }

    const restoredPath = path.resolve(checkpoint.file_path);

    if (checkpoint.existed_before === 0) {
      if (fs.existsSync(restoredPath)) {
        fs.unlinkSync(restoredPath);
      }
      return {
        checkpoint,
        restoredPath,
        action: 'deleted',
      };
    }

    fs.mkdirSync(path.dirname(restoredPath), { recursive: true });
    fs.writeFileSync(restoredPath, checkpoint.previous_content ?? '', 'utf8');
    return {
      checkpoint,
      restoredPath,
      action: 'restored',
    };
  }
}
