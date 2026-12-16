import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { chatEfforts, isEffort } from '../../conversation-preferences.js';
import type { SessionRecord } from '../../types.js';
import { assertMasterPrincipal, type DaemonRouteContext, HttpRequestError, isValidUiMode, readJsonBody, sendJson } from './context.js';

export function existingFolder(folder: string): string {
  if (path.isAbsolute(folder) && !folder.includes('\0')) {
    try {
      const resolved = fs.realpathSync(folder);
      if (fs.statSync(resolved).isDirectory()) return resolved;
    } catch { /* do not return file system errors with private paths */ }
  }
  throw new HttpRequestError(400, '请选择本机已有文件夹的绝对路径。 / Choose an existing local directory (absolute path).');
}

function transaction<T>(ctx: DaemonRouteContext, operation: () => T): T {
  const db = ctx.db.getRawDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function startChat(ctx: DaemonRouteContext, spaceId: string, mode?: unknown) {
  const settings = ctx.getAppSettings();
  const session = ctx.db.createSession({
    spaceId, autoTitle: true, title: settings.locale === 'en' ? 'New Chat' : '新聊天',
    uiMode: isValidUiMode(mode) ? mode : settings.uiMode, permissionMode: settings.defaultPermissionMode,
  });
  if (settings.defaultStrictHonesty) {
    const flags = ctx.db.getSetting<Record<string, boolean>>('session_honest_modes', {});
    ctx.db.setSetting('session_honest_modes', { ...flags, [session.id]: true });
  }
  return session;
}

function canArchive(ctx: DaemonRouteContext, item: SessionRecord) {
  if (item.status === 'running' || item.status === 'awaiting_approval' || ctx.agentLoop.isRunning(item.id)) return false;
  const queue = ctx.agentLoop.getQueueState(item.id);
  if (queue.steeringCount || queue.queued.length) return false;
  return !ctx.db.getRawDb().prepare(`
    SELECT 1 FROM approvals WHERE session_id = ? AND status = 'pending'
    UNION ALL SELECT 1 FROM schedules WHERE session_id = ? AND paused = 0
    UNION ALL SELECT 1 FROM runs WHERE session_id = ? AND status IN ('queued','running','waiting_input','waiting_approval')
    LIMIT 1`).get(item.id, item.id, item.id);
}

// Preview and commit use the same eligibility checks. Keep the caller's chat active,
// never include a chat that appeared or changed after the confirmation list was shown.
function archiveBatch(ctx: DaemonRouteContext, body: Record<string, unknown>) {
  const { activeId, action, items } = body;
  if (typeof activeId !== 'string' || !activeId) throw new HttpRequestError(400, 'Expected an active chat.');
  const conflict = () => new HttpRequestError(409, '聊天状态已改变，请重新预览。 / Chats changed. Preview again.');
  const eligible = (s: SessionRecord) => s.id !== activeId && !s.archived_at && !s.pinned_at && canArchive(ctx, s);
  const active = ctx.db.getSession(activeId);
  if (!active || active.archived_at) throw conflict();
  if (action === 'preview') {
    const spaces = new Map(ctx.db.listSpaces().map(s => [s.id, s.name]));
    const visible = ctx.db.listSessions().filter(c => !c.archived_at);
    const candidates = visible.filter(eligible).map(c => ({
      id: c.id, updatedAt: c.updated_at, title: c.title, spaceId: c.space_id, project: spaces.get(c.space_id) ?? '',
    }));
    return { candidates, skipped: visible.length - candidates.length };
  }
  if ((action !== 'archive' && action !== 'undo') || body.confirmed !== true ||
      !Array.isArray(items) || !items.length || items.length > 500 ||
      items.some(i => !i || typeof i.id !== 'string' || !i.id || !Number.isSafeInteger(i.updatedAt)) ||
      new Set(items.map(i => i.id)).size !== items.length ||
      (action === 'undo' && (!Number.isSafeInteger(body.archivedAt) || !body.archivedAt))) {
    throw new HttpRequestError(400, 'Expected a confirmed list of 1–500 different chats.');
  }
  return transaction(ctx, () => {
    const archivedAt = Date.now();
    const changed: { id: string; updatedAt: number }[] = [];
    for (const item of items) {
      const chat = ctx.db.getSession(item.id);
      if (!chat || chat.updated_at !== item.updatedAt) throw conflict();
      if (action === 'archive' ? !eligible(chat) : chat.archived_at !== body.archivedAt) throw conflict();
      const updated = ctx.db.updateSession(chat.id, { archived_at: action === 'archive' ? archivedAt : null });
      if (!updated) throw conflict();
      changed.push({ id: chat.id, updatedAt: updated.updated_at });
    }
    return { changed, archivedAt };
  });
}

export function chatPatch(ctx: DaemonRouteContext, sessionId: string, body: Record<string, unknown>) {
  const current = ctx.db.getSession(sessionId);
  if (!current) throw new HttpRequestError(404, 'Chat not found');
  const changes: Pick<SessionRecord, 'pinned_at' | 'archived_at' | 'reasoning_effort'> = {};
  const requested = body.model_id !== undefined ? body.model_id : body.modelId;
  const model = requested === undefined ? current.model_id : typeof requested === 'string' ? requested : null;
  if (model !== current.model_id) changes.reasoning_effort = null;
  const effort = body.reasoning_effort;
  if (effort !== undefined) {
    if (effort !== null && (!isEffort(effort) || (effort !== 'default' && !chatEfforts(ctx.getAppSettings(), model).includes(effort)))) {
      throw new HttpRequestError(400, 'Unsupported reasoning effort for this model.');
    }
    changes.reasoning_effort = effort;
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== 'boolean') throw new HttpRequestError(400, 'Expected pinned flag');
    changes.pinned_at = body.pinned ? Date.now() : null;
  }
  if (body.archived !== undefined) {
    if (typeof body.archived !== 'boolean') throw new HttpRequestError(400, 'Expected archived flag');
    if (body.archived && !canArchive(ctx, current)) throw new HttpRequestError(409, '请先结束任务、处理审批和定时任务。 / Finish active tasks or approvals first.');
    changes.archived_at = body.archived ? Date.now() : null;
    if (body.archived) {
      changes.pinned_at = null;
      if (!ctx.db.listSessions().some((s) => s.id !== sessionId && !s.archived_at)) startChat(ctx, current.space_id);
    }
  }
  return changes;
}

function createProject(ctx: DaemonRouteContext, body: Record<string, unknown>) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const directory = typeof body.workspacePath === 'string' ? body.workspacePath.trim() : '';
  const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
  if (!name || name.length > 100 || /[\x00-\x1f]/.test(name) || instructions.length > 1500) {
    throw new HttpRequestError(400, 'Invalid project name or instructions.');
  }
  const id = crypto.randomUUID();
  let workspacePath: string;
  if (directory) workspacePath = existingFolder(directory);
  else {
    // The name is just a label. Never interpolate it into an OS path.
    const root = fs.realpathSync(ctx.config.dataDir);
    const parent = path.join(root, 'projects');
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(parent).isSymbolicLink() || path.relative(root, fs.realpathSync(parent)) !== 'projects') {
      throw new HttpRequestError(409, 'Project directory must be inside the local data directory.');
    }
    workspacePath = path.join(parent, id);
    fs.mkdirSync(workspacePath, { mode: 0o700 });
  }
  try {
    return transaction(ctx, () => {
      const created = ctx.db.createSpace({ id, name, workspacePath });
      const space = instructions ? ctx.db.updateSpace(id, { projectInstructions: instructions })! : created;
      const session = startChat(ctx, space.id, body.uiMode);
      return { space, session };
    });
  } catch (err) {
    if (!directory) { try { fs.rmdirSync(workspacePath); } catch { /* never remove a nonempty folder */ } }
    throw err;
  }
}

export async function handleDesktopRoutes(ctx: DaemonRouteContext, method: string, pathname: string,
  req: IncomingMessage, res: ServerResponse) {
  if (!pathname.startsWith('/api/desktop/')) return false;
  assertMasterPrincipal(req, pathname);
  const db = ctx.db.getRawDb();
  const settings = ctx.getAppSettings();
  if (method === 'GET' && pathname === '/api/desktop/tools') {
    const { version: sqlite } = db.prepare('SELECT sqlite_version() AS version').get()!;
    sendJson(res, 200, { node: process.versions.node, sqlite, arch: process.arch, platform: process.platform,
      terminal: ctx.ptyManager.getCapabilities() });
    return true;
  }
  if (method === 'GET' && pathname === '/api/desktop/storage') {
    const stats = db.prepare(`SELECT (SELECT COUNT(*) FROM messages) AS messages,
      (SELECT COUNT(*) FROM sessions) AS chats, (SELECT COUNT(*) FROM documents) AS documents,
      (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS databaseBytes`).get();
    sendJson(res, 200, { ...stats, platform: process.platform, defaultFolder: ctx.db.getSpace('default-space')?.workspace_path ?? ctx.config.workspaceDir });
    return true;
  }
  if (method !== 'POST') return false;
  const body = await readJsonBody(req);
  if (pathname === '/api/desktop/folders') {
    const folder = existingFolder(typeof body.path === 'string' && body.path.trim() ? body.path.trim() : ctx.config.workspaceDir);
    const parent = path.dirname(folder);
    try {
      const children = (await fs.promises.readdir(folder, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(({ name }) => ({ name, path: path.join(folder, name) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      sendJson(res, 200, { folder, parent: parent !== folder ? parent : '', children });
    } catch { throw new HttpRequestError(403, '无法读取该文件夹。 / Cannot list this folder.'); }
    return true;
  }
  if (pathname === '/api/desktop/projects') {
    sendJson(res, 201, createProject(ctx, body));
    return true;
  }
  if (pathname === '/api/desktop/chat') {
    const directory = settings.desktop?.independentFolder || ctx.db.getSpace('default-space')?.workspace_path || ctx.config.workspaceDir;
    const workspacePath = existingFolder(directory);
    // A shared path does not imply shared instructions or shared project memories.
    const result = transaction(ctx, () => {
      const id = 'loose-' + crypto.createHash('sha256').update(workspacePath).digest('hex').slice(0, 24);
      const space = ctx.db.getSpace(id) ?? ctx.db.createSpace({ id, name: path.basename(workspacePath) || 'Chats', workspacePath });
      if (space.workspace_path !== workspacePath) throw new HttpRequestError(409, 'Chat folder changed.');
      return startChat(ctx, space.id, body.uiMode);
    });
    sendJson(res, 201, result);
    return true;
  }
  if (pathname === '/api/desktop/search') {
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 200) throw new HttpRequestError(400, 'Use 1–200 characters.');
    // No search terms in access logs, no message bodies or tool results in the response.
    const ids = db.prepare(`SELECT DISTINCT session_id FROM messages
      WHERE role IN ('user','assistant') AND instr(lower(content), lower(?)) > 0`).all(query);
    sendJson(res, 200, { ids: ids.map((row) => row.session_id) });
    return true;
  }
  if (pathname === '/api/desktop/archive-batch') {
    sendJson(res, 200, archiveBatch(ctx, body));
    return true;
  }
  if (pathname === '/api/desktop/auto-archive') {
    const days = settings.desktop?.autoArchiveDays;
    const chats = ctx.db.listSessions().filter((s) => !s.archived_at);
    const activeId = chats.find((s) => s.id === body.activeId)?.id ?? chats[0]?.id;
    let archived = 0;
    if (days) transaction(ctx, () => {
      const cutoff = Date.now() - days * 86_400_000;
      for (const chat of chats) {
        if (chat.id === activeId || chat.pinned_at || chat.updated_at >= cutoff || !canArchive(ctx, chat)) continue;
        ctx.db.updateSession(chat.id, { archived_at: Date.now() });
        archived++;
      }
    });
    sendJson(res, 200, { archived });
    return true;
  }
  if (pathname === '/api/desktop/import') {
    const spaceId = typeof body.spaceId === 'string' ? body.spaceId : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const messages = body.messages;
    if (body.confirmed !== true || !ctx.db.getSpace(spaceId) || !title || title.length > 160 ||
      !Array.isArray(messages) || !messages.length || messages.length > 1000 ||
      messages.some((m) => !m || !['user','assistant'].includes(m.role) || typeof m.content !== 'string' ||
        m.content.length > 100_000 || !m.content.trim()) || JSON.stringify(messages).length > 2_000_000) {
      throw new HttpRequestError(400, 'Expected a confirmed plain text conversation.');
    }
    const session = ctx.sessionTree.importTextChat(spaceId, title, messages);
    sendJson(res, 201, session);
    return true;
  }
  return false;
}
