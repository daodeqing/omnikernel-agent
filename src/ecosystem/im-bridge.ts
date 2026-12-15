import crypto from 'node:crypto';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  CallerPrincipal,
  ImAllowedSender,
  ImChannelConfig,
  ImChannelRecord,
  ImInboxDraftRecord,
  ImInboxDraftStatus,
  ImPlatform,
  StreamEventType,
} from '../types.js';

type SqlRow = Record<string, unknown>;

export class ImBridgeError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ImBridgeError';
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

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const IM_APPROVAL_ATTEMPT_RE =
  /^\s*(?:\/approve\b|approve\s+(?:apr_|approval)|同意审批|批准操作|批准高危)/i;

export class ImBridgeManager {
  private readonly db: OmniDatabase;
  private readonly geneCatalog: GeneCatalog;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly imTokens = new Map<string, { channelId: string; senderId: string; issuedAt: number }>();
  private pollTimer: NodeJS.Timeout | null = null;
  private pollingInFlight = false;

  constructor(deps: {
    db: OmniDatabase;
    geneCatalog: GeneCatalog;
    emitEvent: (sessionId: string, type: StreamEventType, payload: Record<string, unknown>) => void;
  }) {
    this.db = deps.db;
    this.geneCatalog = deps.geneCatalog;
    this.emitEvent = deps.emitEvent;
  }

  isEnabled(): boolean {
    return this.geneCatalog.isEnabled('im_bridge');
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new ImBridgeError(403, 'CAPABILITY_DISABLED', 'Capability disabled: im_bridge');
    }
  }

  private rowToChannel(row: SqlRow): ImChannelRecord {
    const cfg = parseJsonSafe<ImChannelConfig>(row.config_json, {});
    const senders = parseJsonSafe<ImAllowedSender[]>(row.allowed_senders_json, []);
    const platformRaw = asString(row.platform, 'webhook');
    const platform: ImPlatform =
      platformRaw === 'telegram' || platformRaw === 'discord' ? platformRaw : 'webhook';
    const statusRaw = asString(row.status, 'disabled');
    const status: ImChannelRecord['status'] =
      statusRaw === 'idle' || statusRaw === 'polling' || statusRaw === 'error'
        ? statusRaw
        : 'disabled';
    return {
      channel_id: asString(row.channel_id),
      platform,
      name: asString(row.name),
      enabled: asNumber(row.enabled, 0) === 1,
      config: cfg,
      pairing_code: asNullableString(row.pairing_code),
      pairing_expires_at:
        row.pairing_expires_at !== null && row.pairing_expires_at !== undefined
          ? asNumber(row.pairing_expires_at)
          : null,
      allowed_senders: Array.isArray(senders) ? senders : [],
      status,
      last_error: asNullableString(row.last_error),
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  private sanitizeChannelForView(ch: ImChannelRecord): ImChannelRecord {
    return {
      ...ch,
      config: {
        ...ch.config,
        ...(ch.config.botToken ? { botToken: '***configured***' } : {}),
        ...(ch.config.webhookSecret ? { webhookSecret: '***configured***' } : {}),
      },
    };
  }

  private rowToDraft(row: SqlRow): ImInboxDraftRecord {
    const platformRaw = asString(row.platform, 'webhook');
    const platform: ImPlatform =
      platformRaw === 'telegram' || platformRaw === 'discord' ? platformRaw : 'webhook';
    const stRaw = asString(row.status, 'pending_review');
    const status: ImInboxDraftStatus =
      stRaw === 'accepted' || stRaw === 'rejected' || stRaw === 'replied'
        ? stRaw
        : 'pending_review';
    return {
      draft_id: asString(row.draft_id),
      channel_id: asString(row.channel_id),
      event_id: asString(row.event_id),
      sender_id: asString(row.sender_id),
      sender_name: asNullableString(row.sender_name),
      platform,
      session_id: asNullableString(row.session_id),
      space_id: asString(row.space_id, 'default-space'),
      title: asString(row.title),
      content: asString(row.content),
      status,
      outbound_reply_preview: asNullableString(row.outbound_reply_preview),
      outbound_confirmed: asNumber(row.outbound_confirmed, 0) === 1,
      outbound_sent_at:
        row.outbound_sent_at !== null && row.outbound_sent_at !== undefined
          ? asNumber(row.outbound_sent_at)
          : null,
      created_at: asNumber(row.created_at),
      updated_at: asNumber(row.updated_at),
    };
  }

  getStatus(): {
    enabled: boolean;
    channelsCount: number;
    pendingDraftsCount: number;
    pollingActive: boolean;
  } {
    const raw = this.db.getRawDb();
    const chCount = asNumber(
      (raw.prepare('SELECT COUNT(*) AS cnt FROM im_channels').get() as SqlRow | undefined)?.cnt,
      0,
    );
    const pendingCount = asNumber(
      (
        raw
          .prepare(`SELECT COUNT(*) AS cnt FROM im_inbox_drafts WHERE status = 'pending_review'`)
          .get() as SqlRow | undefined
      )?.cnt,
      0,
    );
    return {
      enabled: this.isEnabled(),
      channelsCount: chCount,
      pendingDraftsCount: pendingCount,
      pollingActive: Boolean(this.pollTimer) && this.isEnabled(),
    };
  }

  listChannels(includeSecrets = false): ImChannelRecord[] {
    const rows = this.db
      .getRawDb()
      .prepare('SELECT * FROM im_channels ORDER BY created_at DESC')
      .all() as SqlRow[];
    return rows.map((r) => {
      const ch = this.rowToChannel(r);
      return includeSecrets ? ch : this.sanitizeChannelForView(ch);
    });
  }

  getChannel(channelId: string, includeSecrets = false): ImChannelRecord | undefined {
    const row = this.db
      .getRawDb()
      .prepare('SELECT * FROM im_channels WHERE channel_id = ?')
      .get(channelId) as SqlRow | undefined;
    if (!row) return undefined;
    const ch = this.rowToChannel(row);
    return includeSecrets ? ch : this.sanitizeChannelForView(ch);
  }

  createChannel(input: {
    name: string;
    platform: ImPlatform;
    enabled?: boolean;
    config?: ImChannelConfig;
    allowedSenders?: ImAllowedSender[];
  }): ImChannelRecord {
    this.assertEnabled();
    const name = input.name.trim();
    if (!name) {
      throw new ImBridgeError(400, 'INVALID_NAME', 'Channel name is required');
    }
    const platform: ImPlatform =
      input.platform === 'telegram' || input.platform === 'discord' ? input.platform : 'webhook';
    const now = Date.now();
    const channelId = `im_${crypto.randomBytes(6).toString('hex')}`;
    const pairingCode = `pair_${crypto.randomBytes(6).toString('hex')}`;
    const pairingExpiresAt = now + 15 * 60_000;
    const enabled = input.enabled !== false;
    const allowed = Array.isArray(input.allowedSenders) ? input.allowedSenders : [];
    const cfg: ImChannelConfig = {
      ...(input.config?.apiBaseUrl ? { apiBaseUrl: input.config.apiBaseUrl.trim() } : {}),
      ...(input.config?.botToken ? { botToken: input.config.botToken.trim() } : {}),
      ...(input.config?.webhookUrl ? { webhookUrl: input.config.webhookUrl.trim() } : {}),
      ...(input.config?.webhookSecret ? { webhookSecret: input.config.webhookSecret.trim() } : {}),
      ...(typeof input.config?.pollIntervalMs === 'number'
        ? { pollIntervalMs: Math.max(1000, Math.floor(input.config.pollIntervalMs)) }
        : {}),
      ...(typeof input.config?.lastUpdateId === 'number'
        ? { lastUpdateId: Math.max(0, Math.floor(input.config.lastUpdateId)) }
        : { lastUpdateId: 0 }),
    };

    this.db
      .getRawDb()
      .prepare(
        `INSERT INTO im_channels (
           channel_id, platform, name, enabled, config_json,
           pairing_code, pairing_expires_at, allowed_senders_json,
           status, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        channelId,
        platform,
        name,
        enabled ? 1 : 0,
        JSON.stringify(cfg),
        pairingCode,
        pairingExpiresAt,
        JSON.stringify(allowed),
        enabled ? 'idle' : 'disabled',
        now,
        now,
      );

    this.emitEvent('global', 'im.updated', { channelId, action: 'created' });
    return this.getChannel(channelId)!;
  }

  updateChannel(
    channelId: string,
    patch: {
      name?: string;
      enabled?: boolean;
      config?: Partial<ImChannelConfig>;
    },
  ): ImChannelRecord {
    this.assertEnabled();
    const existing = this.getChannel(channelId, true);
    if (!existing) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : existing.enabled;
    const nextName = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : existing.name;
    const nextCfg: ImChannelConfig = {
      ...existing.config,
      ...(patch.config ?? {}),
    };
    const now = Date.now();
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_channels
         SET name = ?, enabled = ?, config_json = ?, status = ?, updated_at = ?
         WHERE channel_id = ?`,
      )
      .run(
        nextName,
        nextEnabled ? 1 : 0,
        JSON.stringify(nextCfg),
        nextEnabled ? 'idle' : 'disabled',
        now,
        channelId,
      );
    this.emitEvent('global', 'im.updated', { channelId, action: 'updated' });
    return this.getChannel(channelId)!;
  }

  deleteChannel(channelId: string): { deleted: boolean } {
    this.assertEnabled();
    for (const [tok, meta] of this.imTokens.entries()) {
      if (meta.channelId === channelId) this.imTokens.delete(tok);
    }
    const info = this.db
      .getRawDb()
      .prepare('DELETE FROM im_channels WHERE channel_id = ?')
      .run(channelId);
    this.emitEvent('global', 'im.updated', { channelId, action: 'deleted' });
    return { deleted: Number(info.changes ?? 0) > 0 };
  }

  regeneratePairingCode(channelId: string, ttlMs = 15 * 60_000): {
    channelId: string;
    pairingCode: string;
    expiresAt: number;
  } {
    this.assertEnabled();
    const ch = this.getChannel(channelId, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    const pairingCode = `pair_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const expiresAt = now + Math.max(30_000, ttlMs);
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_channels SET pairing_code = ?, pairing_expires_at = ?, updated_at = ? WHERE channel_id = ?`,
      )
      .run(pairingCode, expiresAt, now, channelId);
    return { channelId, pairingCode, expiresAt };
  }

  pairSender(
    channelId: string,
    input: { pairingCode: string; senderId: string; displayName?: string },
  ): {
    channel: ImChannelRecord;
    sender: ImAllowedSender;
    imToken: string;
  } {
    this.assertEnabled();
    const ch = this.getChannel(channelId, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    const code = (input.pairingCode || '').trim();
    const senderId = (input.senderId || '').trim();
    if (!code || !senderId) {
      throw new ImBridgeError(400, 'INVALID_PAIRING', 'pairingCode and senderId are required');
    }
    if (!ch.pairing_code || ch.pairing_code !== code) {
      throw new ImBridgeError(403, 'INVALID_PAIRING_CODE', 'Invalid or already consumed pairing code');
    }
    if (ch.pairing_expires_at !== null && Date.now() > ch.pairing_expires_at) {
      throw new ImBridgeError(403, 'PAIRING_CODE_EXPIRED', 'Pairing code has expired');
    }

    const now = Date.now();
    const existingSenders = ch.allowed_senders.filter((s) => s.senderId !== senderId);
    const sender: ImAllowedSender = {
      senderId,
      ...(input.displayName?.trim() ? { displayName: input.displayName.trim() } : {}),
      pairedAt: now,
    };
    const nextSenders = [...existingSenders, sender];

    // Single-use pairing code consumed upon successful pairing
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_channels
         SET allowed_senders_json = ?, pairing_code = NULL, pairing_expires_at = NULL, updated_at = ?
         WHERE channel_id = ?`,
      )
      .run(JSON.stringify(nextSenders), now, channelId);

    const imToken = `imtok_${crypto.randomBytes(24).toString('hex')}`;
    this.imTokens.set(imToken, { channelId, senderId, issuedAt: now });

    this.emitEvent('global', 'im.updated', { channelId, action: 'paired', senderId });
    return {
      channel: this.getChannel(channelId)!,
      sender,
      imToken,
    };
  }

  revokeSender(channelId: string, senderId: string): { channel: ImChannelRecord; revoked: boolean } {
    this.assertEnabled();
    const ch = this.getChannel(channelId, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    const cleanSender = senderId.trim();
    const nextSenders = ch.allowed_senders.filter((s) => s.senderId !== cleanSender);
    const revoked = nextSenders.length !== ch.allowed_senders.length;

    for (const [tok, meta] of this.imTokens.entries()) {
      if (meta.channelId === channelId && meta.senderId === cleanSender) {
        this.imTokens.delete(tok);
      }
    }

    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_channels SET allowed_senders_json = ?, updated_at = ? WHERE channel_id = ?`,
      )
      .run(JSON.stringify(nextSenders), Date.now(), channelId);

    this.emitEvent('global', 'im.updated', { channelId, action: 'revoked', senderId: cleanSender });
    return { channel: this.getChannel(channelId)!, revoked };
  }

  authenticateImToken(candidate: string): CallerPrincipal | null {
    if (!candidate || !this.isEnabled()) return null;
    const meta = this.imTokens.get(candidate);
    if (!meta) return null;
    const ch = this.getChannel(meta.channelId, true);
    if (!ch || !ch.enabled) return null;
    const allowed = ch.allowed_senders.some((s) => s.senderId === meta.senderId);
    if (!allowed) {
      this.imTokens.delete(candidate);
      return null;
    }
    return {
      actorId: `im:${meta.channelId}:${meta.senderId}`,
      role: 'im_channel',
      scopes: ['read:im_status', 'write:im_draft'],
      tokenId: `im_${meta.channelId}_${meta.senderId}`,
    };
  }

  /**
   * Processes an inbound IM message with strict allowlist, approval prohibition,
   * crash-safe cursor (no drop on registration failure), and idempotent deduplication.
   */
  ingestEvent(
    channelId: string,
    input: {
      eventId: string;
      senderId: string;
      senderName?: string;
      text: string;
      spaceId?: string;
      intent?: 'draft' | 'status' | 'approve_action';
      simulateRegisterFailure?: boolean;
    },
  ): {
    kind: 'draft' | 'status';
    deduplicated: boolean;
    cursorConsumed: boolean;
    draft?: ImInboxDraftRecord;
    ownDrafts?: Array<{
      draft_id: string;
      title: string;
      status: ImInboxDraftStatus;
      updated_at: number;
    }>;
  } {
    this.assertEnabled();
    const ch = this.getChannel(channelId, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    if (!ch.enabled) {
      throw new ImBridgeError(403, 'CHANNEL_DISABLED', `IM channel is disabled: ${channelId}`);
    }

    const eventId = (input.eventId || '').trim();
    const senderId = (input.senderId || '').trim();
    const text = (input.text || '').trim();
    if (!eventId || !senderId) {
      throw new ImBridgeError(400, 'INVALID_EVENT', 'eventId and senderId are required');
    }

    // 1. Strict sender allowlist check
    const allowedSender = ch.allowed_senders.find((s) => s.senderId === senderId);
    if (!allowedSender) {
      throw new ImBridgeError(
        403,
        'SENDER_NOT_ALLOWED',
        `Sender "${senderId}" is not in the allowlist for channel ${channelId}`,
      );
    }

    // 2. Hard Redline: IM identities can NEVER approve SafetyGuard actions
    if (input.intent === 'approve_action' || IM_APPROVAL_ATTEMPT_RE.test(text)) {
      throw new ImBridgeError(
        403,
        'IM_APPROVAL_FORBIDDEN',
        'Forbidden: external IM identities cannot approve high-risk SafetyGuard operations. Approve locally in OmniKernel.',
      );
    }

    const rawDb = this.db.getRawDb();

    // 3. Read-only own-task status query
    if (input.intent === 'status' || /^\/status\b/i.test(text)) {
      const rows = rawDb
        .prepare(
          `SELECT draft_id, title, status, updated_at
           FROM im_inbox_drafts
           WHERE channel_id = ? AND sender_id = ?
           ORDER BY updated_at DESC
           LIMIT 20`,
        )
        .all(channelId, senderId) as SqlRow[];
      return {
        kind: 'status',
        deduplicated: false,
        cursorConsumed: true,
        ownDrafts: rows.map((r) => ({
          draft_id: asString(r.draft_id),
          title: asString(r.title),
          status: asString(r.status, 'pending_review') as ImInboxDraftStatus,
          updated_at: asNumber(r.updated_at),
        })),
      };
    }

    if (!text) {
      throw new ImBridgeError(400, 'EMPTY_MESSAGE', 'Inbound IM message text is required');
    }

    // 4. Persistent idempotency check (lost-ack redelivery returns the EXACT single draft)
    const existingCursor = rawDb
      .prepare('SELECT * FROM im_cursors WHERE channel_id = ? AND event_id = ?')
      .get(channelId, eventId) as SqlRow | undefined;
    if (existingCursor && asString(existingCursor.status) === 'processed') {
      const existingDraftRow = rawDb
        .prepare('SELECT * FROM im_inbox_drafts WHERE channel_id = ? AND event_id = ?')
        .get(channelId, eventId) as SqlRow | undefined;
      return {
        kind: 'draft',
        deduplicated: true,
        cursorConsumed: true,
        ...(existingDraftRow ? { draft: this.rowToDraft(existingDraftRow) } : {}),
      };
    }

    // 5. Crash-safe guard: if registration fails BEFORE commit, DO NOT consume cursor!
    if (input.simulateRegisterFailure) {
      throw new ImBridgeError(
        503,
        'DRAFT_REGISTRATION_FAILED',
        'Simulated draft registration failure; cursor NOT consumed so event can be retried safely',
      );
    }

    const now = Date.now();
    const draftId = `imd_${crypto.randomBytes(6).toString('hex')}`;
    const firstLine = text.split(/\r?\n/)[0]?.trim() || 'IM Task Draft';
    const title = firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
    const spaceId = (input.spaceId || 'default-space').trim() || 'default-space';
    const senderName = input.senderName?.trim() || allowedSender.displayName || senderId;

    // Atomic transaction: draft + cursor committed together or rolled back together
    rawDb.exec('BEGIN IMMEDIATE');
    try {
      rawDb
        .prepare(
          `INSERT INTO im_inbox_drafts (
             draft_id, channel_id, event_id, sender_id, sender_name, platform,
             session_id, space_id, title, content, status,
             outbound_reply_preview, outbound_confirmed, outbound_sent_at,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'pending_review', NULL, 0, NULL, ?, ?)`,
        )
        .run(draftId, channelId, eventId, senderId, senderName, ch.platform, spaceId, title, text, now, now);

      rawDb
        .prepare(
          `INSERT INTO im_cursors (channel_id, event_id, sender_id, draft_id, status, processed_at)
           VALUES (?, ?, ?, ?, 'processed', ?)`,
        )
        .run(channelId, eventId, senderId, draftId, now);

      rawDb.exec('COMMIT');
    } catch (err) {
      try {
        rawDb.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      // Race on UNIQUE(channel_id, event_id): return existing draft idempotently
      const raced = rawDb
        .prepare('SELECT * FROM im_inbox_drafts WHERE channel_id = ? AND event_id = ?')
        .get(channelId, eventId) as SqlRow | undefined;
      if (raced) {
        return {
          kind: 'draft',
          deduplicated: true,
          cursorConsumed: true,
          draft: this.rowToDraft(raced),
        };
      }
      throw err;
    }

    const draft = this.getDraft(draftId)!;
    this.emitEvent('global', 'im.draft_created', { draft });
    return {
      kind: 'draft',
      deduplicated: false,
      cursorConsumed: true,
      draft,
    };
  }

  /**
   * Telegram Bot long-polling adapter (requires no public IP or inbound webhook).
   * Only advances lastUpdateId for events whose registration succeeded.
   */
  async pollTelegramOnce(
    channelId: string,
    opts?: { simulateRegisterFailureEventId?: string },
  ): Promise<{
    polled: number;
    createdDrafts: ImInboxDraftRecord[];
    deduplicated: number;
    rejected: number;
    failedRegistration: number;
    lastUpdateId: number;
  }> {
    this.assertEnabled();
    const ch = this.getChannel(channelId, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${channelId}`);
    }
    if (ch.platform !== 'telegram' || !ch.enabled) {
      throw new ImBridgeError(400, 'INVALID_CHANNEL', 'Channel must be an enabled Telegram channel');
    }
    const botToken = ch.config.botToken?.trim();
    if (!botToken) {
      throw new ImBridgeError(400, 'MISSING_BOT_TOKEN', 'Telegram botToken is required');
    }
    const apiBase = (ch.config.apiBaseUrl?.trim() || 'https://api.telegram.org').replace(/\/+$/, '');
    let lastUpdateId = typeof ch.config.lastUpdateId === 'number' ? ch.config.lastUpdateId : 0;

    const url = `${apiBase}/bot${encodeURIComponent(botToken)}/getUpdates?offset=${lastUpdateId + 1}&timeout=0`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) {
      throw new ImBridgeError(502, 'TELEGRAM_POLL_FAILED', `Telegram getUpdates HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      ok?: boolean;
      result?: Array<{
        update_id: number;
        message?: {
          message_id?: number;
          text?: string;
          from?: { id: number | string; username?: string; first_name?: string };
          chat?: { id: number | string };
        };
      }>;
    };
    const updates = Array.isArray(data.result) ? [...data.result].sort((a, b) => a.update_id - b.update_id) : [];

    const createdDrafts: ImInboxDraftRecord[] = [];
    let deduplicated = 0;
    let rejected = 0;
    let failedRegistration = 0;

    for (const upd of updates) {
      const msg = upd.message;
      const eventId = `tg_${upd.update_id}`;
      if (!msg || !msg.text || !msg.from) {
        lastUpdateId = Math.max(lastUpdateId, upd.update_id);
        continue;
      }
      const senderId = String(msg.from.id);
      const senderName = msg.from.username || msg.from.first_name || senderId;
      try {
        const res = this.ingestEvent(channelId, {
          eventId,
          senderId,
          senderName,
          text: msg.text,
          simulateRegisterFailure: opts?.simulateRegisterFailureEventId === eventId,
        });
        if (res.kind === 'draft' && res.draft) {
          if (res.deduplicated) deduplicated += 1;
          else createdDrafts.push(res.draft);
        }
        lastUpdateId = Math.max(lastUpdateId, upd.update_id);
      } catch (err) {
        if (err instanceof ImBridgeError && err.code === 'DRAFT_REGISTRATION_FAILED') {
          // Stop advancing offset so this message is NOT dropped on next poll!
          failedRegistration += 1;
          break;
        }
        // Unauthorized sender or forbidden approval attempt: reject cleanly and advance past malicious update
        rejected += 1;
        lastUpdateId = Math.max(lastUpdateId, upd.update_id);
      }
    }

    const nextCfg: ImChannelConfig = { ...ch.config, lastUpdateId };
    this.db
      .getRawDb()
      .prepare('UPDATE im_channels SET config_json = ?, status = ?, last_error = NULL, updated_at = ? WHERE channel_id = ?')
      .run(JSON.stringify(nextCfg), 'idle', Date.now(), channelId);

    return {
      polled: updates.length,
      createdDrafts,
      deduplicated,
      rejected,
      failedRegistration,
      lastUpdateId,
    };
  }

  listDrafts(filter?: { status?: ImInboxDraftStatus; channelId?: string; limit?: number }): ImInboxDraftRecord[] {
    const raw = this.db.getRawDb();
    const limit = Math.max(1, Math.min(200, Math.floor(filter?.limit ?? 50)));
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.status) {
      clauses.push('status = ?');
      args.push(filter.status);
    }
    if (filter?.channelId) {
      clauses.push('channel_id = ?');
      args.push(filter.channelId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = raw
      .prepare(`SELECT * FROM im_inbox_drafts ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...args, limit) as SqlRow[];
    return rows.map((r) => this.rowToDraft(r));
  }

  getDraft(draftId: string): ImInboxDraftRecord | undefined {
    const row = this.db
      .getRawDb()
      .prepare('SELECT * FROM im_inbox_drafts WHERE draft_id = ?')
      .get(draftId) as SqlRow | undefined;
    return row ? this.rowToDraft(row) : undefined;
  }

  updateDraftStatus(
    draftId: string,
    status: 'accepted' | 'rejected',
    sessionId?: string,
  ): ImInboxDraftRecord {
    this.assertEnabled();
    const draft = this.getDraft(draftId);
    if (!draft) {
      throw new ImBridgeError(404, 'DRAFT_NOT_FOUND', `IM draft not found: ${draftId}`);
    }
    const now = Date.now();
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_inbox_drafts SET status = ?, session_id = COALESCE(?, session_id), updated_at = ? WHERE draft_id = ?`,
      )
      .run(status, sessionId ?? null, now, draftId);
    const updated = this.getDraft(draftId)!;
    this.emitEvent('global', 'im.updated', { draftId, status });
    return updated;
  }

  previewReply(draftId: string, replyText: string): ImInboxDraftRecord {
    this.assertEnabled();
    const draft = this.getDraft(draftId);
    if (!draft) {
      throw new ImBridgeError(404, 'DRAFT_NOT_FOUND', `IM draft not found: ${draftId}`);
    }
    const clean = replyText.trim();
    if (!clean) {
      throw new ImBridgeError(400, 'EMPTY_REPLY', 'Reply preview text is required');
    }
    const now = Date.now();
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_inbox_drafts
         SET outbound_reply_preview = ?, outbound_confirmed = 0, updated_at = ?
         WHERE draft_id = ?`,
      )
      .run(clean, now, draftId);
    return this.getDraft(draftId)!;
  }

  async sendReply(
    draftId: string,
    input: { confirmed: boolean },
  ): Promise<{ draft: ImInboxDraftRecord; delivered: boolean; destination: string }> {
    this.assertEnabled();
    const draft = this.getDraft(draftId);
    if (!draft) {
      throw new ImBridgeError(404, 'DRAFT_NOT_FOUND', `IM draft not found: ${draftId}`);
    }
    if (!draft.outbound_reply_preview || !draft.outbound_reply_preview.trim()) {
      throw new ImBridgeError(
        409,
        'REPLY_PREVIEW_REQUIRED',
        'Local reply preview is required before sending any message back to an external IM channel',
      );
    }
    if (input.confirmed !== true) {
      throw new ImBridgeError(
        409,
        'REPLY_CONFIRMATION_REQUIRED',
        'Explicit local confirmation (confirmed=true) is required before dispatching IM reply',
      );
    }
    const ch = this.getChannel(draft.channel_id, true);
    if (!ch) {
      throw new ImBridgeError(404, 'CHANNEL_NOT_FOUND', `IM channel not found: ${draft.channel_id}`);
    }

    let destination = 'local-preview-only';
    let delivered = false;

    if (ch.platform === 'telegram' && ch.config.botToken) {
      const apiBase = (ch.config.apiBaseUrl?.trim() || 'https://api.telegram.org').replace(/\/+$/, '');
      destination = `${apiBase}/bot***/sendMessage`;
      const resp = await fetch(
        `${apiBase}/bot${encodeURIComponent(ch.config.botToken)}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: draft.sender_id,
            text: draft.outbound_reply_preview,
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!resp.ok) {
        throw new ImBridgeError(502, 'IM_DELIVERY_FAILED', `Telegram sendMessage HTTP ${resp.status}`);
      }
      delivered = true;
    } else if ((ch.platform === 'webhook' || ch.platform === 'discord') && ch.config.webhookUrl) {
      destination = ch.config.webhookUrl;
      const payload =
        ch.platform === 'discord'
          ? { content: draft.outbound_reply_preview }
          : {
              draftId: draft.draft_id,
              channelId: draft.channel_id,
              senderId: draft.sender_id,
              reply: draft.outbound_reply_preview,
            };
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (ch.config.webhookSecret) {
        headers['X-OmniKernel-Signature'] = crypto
          .createHmac('sha256', ch.config.webhookSecret)
          .update(JSON.stringify(payload))
          .digest('hex');
      }
      const resp = await fetch(ch.config.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) {
        throw new ImBridgeError(502, 'IM_DELIVERY_FAILED', `Webhook reply HTTP ${resp.status}`);
      }
      delivered = true;
    }

    const now = Date.now();
    this.db
      .getRawDb()
      .prepare(
        `UPDATE im_inbox_drafts
         SET status = 'replied', outbound_confirmed = 1, outbound_sent_at = ?, updated_at = ?
         WHERE draft_id = ?`,
      )
      .run(now, now, draftId);

    const updated = this.getDraft(draftId)!;
    this.emitEvent('global', 'im.updated', { draftId, status: 'replied' });
    return { draft: updated, delivered, destination };
  }

  /**
   * Starts background Telegram long-polling ONLY when im_bridge gene is enabled
   * AND at least one enabled Telegram channel exists (0 outbound calls when idle/disabled).
   */
  startPolling(intervalMs = 15_000): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      if (!this.isEnabled() || this.pollingInFlight) return;
      const tgChannels = this.listChannels(true).filter(
        (c) => c.enabled && c.platform === 'telegram' && Boolean(c.config.botToken),
      );
      if (tgChannels.length === 0) return;
      this.pollingInFlight = true;
      void (async () => {
        try {
          for (const ch of tgChannels) {
            await this.pollTelegramOnce(ch.channel_id).catch(() => {});
          }
        } finally {
          this.pollingInFlight = false;
        }
      })();
    }, Math.max(2000, intervalMs));
    this.pollTimer.unref?.();
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.imTokens.clear();
  }
}
