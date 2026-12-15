import crypto from 'node:crypto';
import type { OmniDatabase } from './database.js';
import type {
  MemoryRecord,
  MemoryScope,
  MemorySourceType,
  MemoryStatus,
  StreamEventType,
} from '../types.js';

export interface MemorySearchResult {
  query: string;
  spaceId: string;
  branchRef?: string | null;
  memories: Array<MemoryRecord & { score: number }>;
  disabledForTurn?: boolean;
}

export class MemoryService {
  private readonly db: OmniDatabase;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly searchCache = new Map<string, { ts: number; items: Array<MemoryRecord & { score: number }> }>();
  private readonly derivedIndex = new Map<string, Map<string, string[]>>();

  constructor(deps: {
    db: OmniDatabase;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.emitEvent = deps.emitEvent;
  }

  private invalidateSpaceCache(spaceId: string): void {
    for (const key of this.searchCache.keys()) {
      if (key.startsWith(`${spaceId}:`)) {
        this.searchCache.delete(key);
      }
    }
    this.derivedIndex.delete(spaceId);
  }

  private isEffectiveExpired(mem: MemoryRecord, now: number): boolean {
    return typeof mem.expires_at === 'number' && mem.expires_at > 0 && mem.expires_at <= now;
  }

  /**
   * Proposes a memory candidate. Candidates are NEVER auto-confirmed or recalled until explicitly confirmed by the user.
   * Refuses to recreate memories from sources that were previously deleted or forgotten.
   */
  proposeCandidate(input: {
    spaceId: string;
    sessionId?: string | null;
    scope?: MemoryScope;
    branchRef?: string | null;
    title: string;
    content: string;
    tags?: string[];
    sourceType?: MemorySourceType;
    sourceId?: string | null;
    sourceVersionId?: string | null;
    sourceCitationId?: string | null;
    expiresAt?: number | null;
  }): MemoryRecord {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title || !content) {
      throw new Error('Both memory title and content are required');
    }

    const scope: MemoryScope =
      input.scope === 'branch' || input.scope === 'worktree' ? input.scope : 'space';
    const branchRef = scope === 'space' ? null : (input.branchRef?.trim() || null);
    if (scope !== 'space' && !branchRef) {
      throw new Error(`Scope '${scope}' requires an explicit branchRef (commit/branch/worktree ID)`);
    }

    const sourceType: MemorySourceType = input.sourceType ?? 'manual';
    const sourceId = input.sourceId?.trim() || null;
    if (sourceId && this.db.isMemorySourceDeleted(input.spaceId, sourceType, sourceId)) {
      throw new Error(
        `Refusing to create memory from deleted/revoked source ${sourceType}:${sourceId}`,
      );
    }

    const memoryId = `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const created = this.db.createMemory({
      memoryId,
      spaceId: input.spaceId,
      sessionId: input.sessionId ?? null,
      scope,
      branchRef,
      title: title.slice(0, 180),
      content: content.slice(0, 4000),
      tags: Array.isArray(input.tags)
        ? input.tags.map((t) => t.trim()).filter(Boolean).slice(0, 16)
        : [],
      sourceType,
      sourceId,
      sourceVersionId: input.sourceVersionId ?? null,
      sourceCitationId: input.sourceCitationId ?? null,
      status: 'candidate',
      expiresAt:
        typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) && input.expiresAt > 0
          ? Math.floor(input.expiresAt)
          : null,
    });

    this.invalidateSpaceCache(input.spaceId);
    if (input.sessionId) {
      this.emitEvent?.(input.sessionId, 'memory.updated', { memory: created });
    }
    return created;
  }

  confirmMemory(memoryId: string, spaceId: string, actorId: string): MemoryRecord {
    const cur = this.db.getMemory(memoryId);
    if (!cur) {
      throw new Error(`Memory not found: ${memoryId}`);
    }
    if (cur.space_id !== spaceId) {
      throw new Error('Cross-space memory access is forbidden');
    }
    if (cur.status === 'forgotten') {
      throw new Error('Forgotten memory cannot be confirmed');
    }
    if (
      cur.source_id &&
      this.db.isMemorySourceDeleted(cur.space_id, cur.source_type, cur.source_id)
    ) {
      throw new Error('Cannot confirm memory whose source was deleted');
    }
    const updated = this.db.updateMemory(memoryId, {
      status: 'confirmed',
      confirmedAt: Date.now(),
      confirmedBy: actorId,
    })!;
    this.invalidateSpaceCache(cur.space_id);
    if (cur.session_id) {
      this.emitEvent?.(cur.session_id, 'memory.updated', { memory: updated });
    }
    return updated;
  }

  updateOrSupersedeMemory(
    memoryId: string,
    spaceId: string,
    actorId: string,
    patch: {
      title?: string;
      content?: string;
      tags?: string[];
      expiresAt?: number | null;
      status?: 'confirmed' | 'disabled';
      supersede?: boolean;
    },
  ): MemoryRecord {
    const cur = this.db.getMemory(memoryId);
    if (!cur) {
      throw new Error(`Memory not found: ${memoryId}`);
    }
    if (cur.space_id !== spaceId) {
      throw new Error('Cross-space memory access is forbidden');
    }
    if (cur.status === 'forgotten') {
      throw new Error('Forgotten memory cannot be updated');
    }

    if (patch.supersede && (patch.content || patch.title)) {
      const nextId = `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const replacement = this.db.createMemory({
        memoryId: nextId,
        spaceId: cur.space_id,
        sessionId: cur.session_id,
        scope: cur.scope,
        branchRef: cur.branch_ref,
        title: (patch.title ?? cur.title).trim().slice(0, 180),
        content: (patch.content ?? cur.content).trim().slice(0, 4000),
        tags: patch.tags ?? cur.tags,
        sourceType: cur.source_type,
        sourceId: cur.source_id,
        sourceVersionId: cur.source_version_id,
        sourceCitationId: cur.source_citation_id,
        status: cur.status === 'confirmed' ? 'confirmed' : 'candidate',
        confirmedAt: cur.status === 'confirmed' ? Date.now() : null,
        confirmedBy: cur.status === 'confirmed' ? actorId : null,
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : cur.expires_at,
        supersedesId: cur.memory_id,
      });
      this.db.updateMemory(cur.memory_id, { status: 'superseded' });
      this.invalidateSpaceCache(cur.space_id);
      if (cur.session_id) {
        this.emitEvent?.(cur.session_id, 'memory.updated', { memory: replacement });
      }
      return replacement;
    }

    const updated = this.db.updateMemory(memoryId, {
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 180) } : {}),
      ...(patch.content !== undefined ? { content: patch.content.trim().slice(0, 4000) } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
    })!;
    this.invalidateSpaceCache(cur.space_id);
    if (cur.session_id) {
      this.emitEvent?.(cur.session_id, 'memory.updated', { memory: updated });
    }
    return updated;
  }

  forgetMemory(
    memoryId: string,
    spaceId: string,
    options?: { blockSourceRecreation?: boolean },
  ): MemoryRecord {
    const cur = this.db.getMemory(memoryId);
    if (!cur) {
      throw new Error(`Memory not found: ${memoryId}`);
    }
    if (cur.space_id !== spaceId) {
      throw new Error('Cross-space memory access is forbidden');
    }
    const updated = this.db.updateMemory(memoryId, { status: 'forgotten' })!;
    if (options?.blockSourceRecreation && cur.source_id) {
      this.db.markMemorySourceDeleted(cur.space_id, cur.source_type, cur.source_id);
    }
    this.invalidateSpaceCache(cur.space_id);
    if (cur.session_id) {
      this.emitEvent?.(cur.session_id, 'memory.updated', { memory: updated });
    }
    return updated;
  }

  invalidateBySource(spaceId: string, sourceType: MemorySourceType, sourceId: string): number {
    const count = this.db.invalidateMemoriesBySource(spaceId, sourceType, sourceId);
    this.invalidateSpaceCache(spaceId);
    return count;
  }

  listMemories(input: {
    spaceId: string;
    status?: MemoryStatus;
    includeForgotten?: boolean;
    scope?: MemoryScope;
    branchRef?: string | null;
    now?: number;
  }): MemoryRecord[] {
    const now = input.now ?? Date.now();
    const rows = this.db.listMemories({
      spaceId: input.spaceId,
      status: input.status,
      includeForgotten: input.includeForgotten,
      scope: input.scope,
      branchRef: input.branchRef,
    });
    return rows.map((m) => {
      if (m.status === 'confirmed' && this.isEffectiveExpired(m, now)) {
        return { ...m, status: 'expired' as const };
      }
      return m;
    });
  }

  /**
   * On-demand retrieval of CONFIRMED, non-expired, non-disabled, non-forgotten memories within the exact space
   * (and matching branchRef for branch/worktree-scoped facts). NEVER called automatically during cold start.
   */
  searchMemories(input: {
    spaceId: string;
    query: string;
    branchRef?: string | null;
    limit?: number;
    disabledForTurn?: boolean;
    now?: number;
  }): MemorySearchResult {
    if (input.disabledForTurn) {
      return {
        query: input.query,
        spaceId: input.spaceId,
        branchRef: input.branchRef ?? null,
        memories: [],
        disabledForTurn: true,
      };
    }

    const now = input.now ?? Date.now();
    const q = input.query.trim().toLowerCase();
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 8), 1), 25);
    const cacheKey = `${input.spaceId}:${input.branchRef ?? '*'}:${q}:${limit}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached && now - cached.ts < 5_000) {
      // Still filter out anything that just expired
      const valid = cached.items.filter((m) => !this.isEffectiveExpired(m, now));
      return {
        query: input.query,
        spaceId: input.spaceId,
        branchRef: input.branchRef ?? null,
        memories: valid,
      };
    }

    const confirmed = this.db.listMemories({
      spaceId: input.spaceId,
      status: 'confirmed',
      limit: 500,
    });

    const tokens = q.split(/[^a-z0-9_\u4e00-\u9fff]+/).filter(Boolean);
    const indexMap = new Map<string, string[]>();
    const scored: Array<MemoryRecord & { score: number }> = [];

    for (const mem of confirmed) {
      if (this.isEffectiveExpired(mem, now)) {
        continue;
      }
      if (mem.scope !== 'space') {
        // Branch/worktree-scoped facts ONLY recall when the caller explicitly matches branchRef!
        if (!input.branchRef || mem.branch_ref !== input.branchRef) {
          continue;
        }
      }
      if (
        mem.source_id &&
        this.db.isMemorySourceDeleted(mem.space_id, mem.source_type, mem.source_id)
      ) {
        continue;
      }

      const hay = `${mem.title} ${mem.content} ${mem.tags.join(' ')}`.toLowerCase();
      indexMap.set(mem.memory_id, hay.split(/\s+/).filter(Boolean));

      let score = 0;
      if (!q || q === '*') {
        score = 1;
      } else {
        if (mem.title.toLowerCase().includes(q)) score += 60;
        if (mem.content.toLowerCase().includes(q)) score += 40;
        for (const tok of tokens) {
          if (mem.title.toLowerCase().includes(tok)) score += 20;
          if (mem.content.toLowerCase().includes(tok)) score += 12;
          if (mem.tags.some((t) => t.toLowerCase().includes(tok))) score += 15;
        }
      }

      if (score > 0) {
        scored.push({ ...mem, score });
      }
    }

    scored.sort((a, b) => b.score - a.score || b.updated_at - a.updated_at);
    const top = scored.slice(0, limit);
    this.derivedIndex.set(input.spaceId, indexMap);
    this.searchCache.set(cacheKey, { ts: now, items: top });

    return {
      query: input.query,
      spaceId: input.spaceId,
      branchRef: input.branchRef ?? null,
      memories: top,
    };
  }
}
