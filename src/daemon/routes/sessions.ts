import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  GitDiffError,
  getWorkspaceGitDiff,
  revertWorkspaceGitFile,
} from '../../runtime/git-diff.js';
import { chatPatch } from './desktop.js';
import { answerSideQuestion } from './side-question.js';
import { captureScreenshot } from '../../runtime/screenshot.js';
import type {
  AppLocale,
  ApprovalStatus,
  ArenaRunRequest,
  ArtifactCategory,
  AttachmentInput,
  ModelRole,
  PlanStep,
  SendMode,
  WorkspaceFileEntry,
} from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  getRequestPrincipal,
  HttpRequestError,
  isValidLocale,
  isValidPermissionMode,
  isValidUiMode,
  readJsonBody,
  sendJson,
  VALID_ARTIFACT_CATEGORIES,
} from './context.js';

const SKIPPED_EXPLORER_DIRS = new Set(['node_modules', '.git', '.turbo', '.cache']);
const MAX_EXPLORER_ENTRIES = 300;
const MAX_FILE_VIEW_BYTES = 256 * 1024;

function resolveSafeWorkspaceChild(rootDir: string, relPath: string): { resolved: string; relNormalized: string } {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const base = path.resolve(rootDir);
  const resolved = cleanRel ? path.resolve(base, cleanRel) : base;
  const rel = path.relative(base, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new HttpRequestError(403, 'Path outside workspace is forbidden');
  }
  return {
    resolved,
    relNormalized: rel.replace(/\\/g, '/'),
  };
}

export async function handleSessionRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // GET /api/bootstrap
  if (method === 'GET' && pathname === '/api/bootstrap') {
    sendJson(res, 200, {
      spaces: ctx.db.listSpaces().map(s => getRequestPrincipal(req).role === 'master' ? s
        : { ...s, memory_bank_md: '', project_instructions: '' }),
      sessions: ctx.db.listSessions(),
      genes: ctx.geneCatalog.listGenes(),
      settings: ctx.getAppSettings(getRequestPrincipal(req).role === 'master'),
      omarchyPalette: ctx.omarchyWatcher.getCurrentPalette(),
      terminalFamily: process.platform === 'win32' ? 'windows' : 'posix',
      budget: ctx.agentLoop.getBudgetStatus(),
      coldStart: ctx.toolRegistry.getColdStartBreakdown(),
      approvals: ctx.safetyGuard.listPending(),
    });
    return true;
  }

  // POST /api/spaces
  if (method === 'POST' && pathname === '/api/spaces') {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const workspacePath =
      typeof body.workspacePath === 'string' ? body.workspacePath.trim() : '';
    if (!name || !workspacePath) {
      throw new HttpRequestError(400, 'Both name and workspacePath are required');
    }
    const space = ctx.db.createSpace({
      name,
      workspacePath,
      memoryBankMd: typeof body.memoryBankMd === 'string' ? body.memoryBankMd : undefined,
    });
    sendJson(res, 201, space);
    return true;
  }

  // PATCH /api/spaces/:id
  if (method === 'PATCH' && segments.length === 3 && segments[1] === 'spaces') {
    const spaceId = segments[2];
    const body = await readJsonBody(req);
    assertMasterPrincipal(req, 'PATCH /api/spaces/:id');
    if (body.projectInstructions !== undefined &&
        (typeof body.projectInstructions !== 'string' || body.projectInstructions.length > 1500)) {
      throw new HttpRequestError(400, 'Invalid project instructions.');
    }
    const updated = ctx.db.updateSpace(spaceId, {
      ...(typeof body.projectInstructions === 'string' ? { projectInstructions: body.projectInstructions.trim() } : {}),
      ...(typeof body.name === 'string' ? { name: body.name.trim() } : {}),
      ...(typeof body.workspacePath === 'string'
        ? { workspacePath: body.workspacePath.trim() }
        : {}),
      ...(typeof body.memoryBankMd === 'string' ? { memoryBankMd: body.memoryBankMd } : {}),
    });
    if (!updated) {
      throw new HttpRequestError(404, `Space not found: ${spaceId}`);
    }
    sendJson(res, 200, updated);
    return true;
  }

  // DELETE /api/spaces/:id
  if (method === 'DELETE' && segments.length === 3 && segments[1] === 'spaces') {
    const spaceId = segments[2];
    assertMasterPrincipal(req, 'DELETE /api/spaces/:id');
    const result = ctx.db.deleteSpace(spaceId);
    if (!result.deleted) {
      throw new HttpRequestError(400, result.reason || `Unable to delete space: ${spaceId}`);
    }
    sendJson(res, 200, result);
    return true;
  }

  // GET /api/spaces/:id/git-diff
  if (
    method === 'GET' &&
    segments.length === 4 &&
    segments[1] === 'spaces' &&
    segments[3] === 'git-diff'
  ) {
    const spaceId = segments[2];
    const space = ctx.db.getSpace(spaceId);
    if (!space) {
      throw new HttpRequestError(404, `Space not found: ${spaceId}`);
    }
    const diff = await getWorkspaceGitDiff(space.workspace_path);
    sendJson(res, 200, diff);
    return true;
  }

  // POST /api/spaces/:id/git-revert
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'spaces' &&
    segments[3] === 'git-revert'
  ) {
    const spaceId = segments[2];
    const space = ctx.db.getSpace(spaceId);
    if (!space) {
      throw new HttpRequestError(404, `Space not found: ${spaceId}`);
    }
    const body = await readJsonBody(req);
    const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    if (!filePath) {
      throw new HttpRequestError(400, 'filePath is required');
    }
    try {
      const result = await revertWorkspaceGitFile(space.workspace_path, filePath);
      sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof GitDiffError) {
        throw new HttpRequestError(err.status, err.message);
      }
      throw err;
    }
    return true;
  }

  // GET /api/sessions
  if (method === 'GET' && pathname === '/api/sessions') {
    const spaceId = url.searchParams.get('spaceId') || undefined;
    sendJson(res, 200, { sessions: ctx.db.listSessions(spaceId) });
    return true;
  }

  // POST /api/sessions
  if (method === 'POST' && pathname === '/api/sessions') {
    assertMasterPrincipal(req, 'POST /api/sessions');
    const body = await readJsonBody(req);
    const requestedSpaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : ctx.db.listSpaces()[0]?.id || 'default-space';
    const space = ctx.db.getSpace(requestedSpaceId);
    if (!space) {
      throw new HttpRequestError(404, `Space not found: ${requestedSpaceId}`);
    }
    const settings = ctx.getAppSettings();
    const defaultTitle = settings.locale === 'en' ? 'New Chat' : '新对话';
    const title =
      typeof body.title === 'string' && body.title.trim() ? body.title.trim() : defaultTitle;
    const session = ctx.db.createSession({
      spaceId: requestedSpaceId,
      title, autoTitle: body.autoTitle === true,
      uiMode: isValidUiMode(body.uiMode) ? body.uiMode : settings.uiMode,
      permissionMode: isValidPermissionMode(body.permissionMode)
        ? body.permissionMode
        : settings.defaultPermissionMode,
      modelId:
        body.modelId === null
          ? null
          : typeof body.modelId === 'string' && body.modelId.trim()
            ? body.modelId.trim()
            : null,
    });
    if (settings.defaultStrictHonesty === true || body.strictHonesty === true) {
      const honestMap = ctx.db.getSetting<Record<string, boolean>>('session_honest_modes', {});
      honestMap[session.id] = true;
      ctx.db.setSetting('session_honest_modes', honestMap);
    }
    sendJson(res, 201, session);
    return true;
  }

  // /api/sessions/:id/...
  if (segments.length >= 3 && segments[1] === 'sessions') {
    const sessionId = segments[2];

    // DELETE /api/sessions/:id
    if (method === 'DELETE' && segments.length === 3) {
      assertMasterPrincipal(req, 'DELETE /api/sessions/:id');
      if (ctx.agentLoop.isRunning(sessionId)) {
        ctx.agentLoop.abortRun(sessionId);
      }
      const result = ctx.db.deleteSession(sessionId);
      if (!result.deleted) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, result);
      return true;
    }

    // PATCH /api/sessions/:id
    if (method === 'PATCH' && segments.length === 3) {
      assertMasterPrincipal(req, 'PATCH /api/sessions/:id');
      const body = await readJsonBody(req);
      const updated = ctx.db.updateSession(sessionId, {
        ...chatPatch(ctx, sessionId, body),
        ...(typeof body.title === 'string' ? { title: body.title } : {}),
        ...(typeof body.status === 'string'
          ? { status: body.status as 'idle' | 'running' | 'awaiting_approval' | 'completed' | 'error' }
          : {}),
        ...(body.active_leaf_id !== undefined
          ? {
              active_leaf_id:
                typeof body.active_leaf_id === 'string' ? body.active_leaf_id : null,
            }
          : {}),
        ...(isValidUiMode(body.ui_mode) ? { ui_mode: body.ui_mode } : {}),
        ...(isValidUiMode(body.uiMode) ? { ui_mode: body.uiMode } : {}),
        ...(isValidPermissionMode(body.permission_mode)
          ? { permission_mode: body.permission_mode }
          : {}),
        ...(isValidPermissionMode(body.permissionMode)
          ? { permission_mode: body.permissionMode }
          : {}),
        ...(body.model_id !== undefined
          ? { model_id: typeof body.model_id === 'string' ? body.model_id : null }
          : body.modelId !== undefined
            ? { model_id: typeof body.modelId === 'string' ? body.modelId : null }
            : {}),
        ...(body.worktree_id !== undefined
          ? { worktree_id: typeof body.worktree_id === 'string' ? body.worktree_id : null }
          : {}),
        ...(body.worktree_path !== undefined
          ? { worktree_path: typeof body.worktree_path === 'string' ? body.worktree_path : null }
          : {}),
      });
      if (!updated) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, updated);
      return true;
    }

    // POST /api/sessions/:id/worktree (bind existing / create & bind / unbind)
    if (method === 'POST' && segments.length === 4 && segments[3] === 'worktree') {
      const sess = ctx.db.getSession(sessionId);
      if (!sess) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      if (body.unbind === true || body.worktreeId === null) {
        const updated = ctx.db.updateSession(sessionId, {
          worktree_id: null,
          worktree_path: null,
        });
        sendJson(res, 200, { session: updated, worktree: null });
        return true;
      }

      if (typeof body.worktreeId === 'string' && body.worktreeId.trim()) {
        const wt = ctx.worktreeManager
          .listWorktrees()
          .find((w) => w.id === body.worktreeId);
        if (!wt) {
          throw new HttpRequestError(404, `Worktree not found: ${body.worktreeId}`);
        }
        const updated = ctx.db.updateSession(sessionId, {
          worktree_id: wt.id,
          worktree_path: wt.worktreePath,
        });
        sendJson(res, 200, { session: updated, worktree: wt });
        return true;
      }

      const space = ctx.db.getSpace(sess.space_id);
      const baseRepoDir = space?.workspace_path || ctx.config.workspaceDir;
      const wt = await ctx.worktreeManager.createWorktree({
        sessionId,
        workspaceDir: baseRepoDir,
        ...(typeof body.baseBranch === 'string' && body.baseBranch.trim()
          ? { baseBranch: body.baseBranch.trim() }
          : {}),
        ...(typeof body.branchName === 'string' && body.branchName.trim()
          ? { branchName: body.branchName.trim() }
          : {}),
      });
      const updated = ctx.db.updateSession(sessionId, {
        worktree_id: wt.id,
        worktree_path: wt.worktreePath,
      });
      sendJson(res, 201, { session: updated, worktree: wt });
      return true;
    }

    // GET /api/sessions/:id/git-diff (uses bound worktree if active, else space root)
    if (method === 'GET' && segments.length === 4 && segments[3] === 'git-diff') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const dir = ctx.resolveWorkspaceDir(sessionId);
      const diff = await getWorkspaceGitDiff(dir);
      sendJson(res, 200, diff);
      return true;
    }

    // POST /api/sessions/:id/git-revert
    if (method === 'POST' && segments.length === 4 && segments[3] === 'git-revert') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      if (!filePath) {
        throw new HttpRequestError(400, 'filePath is required');
      }
      try {
        const result = await revertWorkspaceGitFile(ctx.resolveWorkspaceDir(sessionId), filePath);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof GitDiffError) {
          throw new HttpRequestError(err.status, err.message);
        }
        throw err;
      }
      return true;
    }

    // GET /api/sessions/:id/files (read-only workspace/worktree explorer)
    if (method === 'GET' && segments.length === 4 && segments[3] === 'files') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const rootDir = ctx.resolveWorkspaceDir(sessionId);
      const relDir = url.searchParams.get('dir') || '';
      const { resolved, relNormalized } = resolveSafeWorkspaceChild(rootDir, relDir);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw new HttpRequestError(404, `Directory not found: ${relNormalized || '.'}`);
      }
      const dirents = fs.readdirSync(resolved, { withFileTypes: true });
      const entries: WorkspaceFileEntry[] = [];
      for (const d of dirents) {
        if (SKIPPED_EXPLORER_DIRS.has(d.name)) continue;
        const entryType = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : null;
        if (!entryType) continue;
        const relEntryPath = relNormalized ? `${relNormalized}/${d.name}` : d.name;
        let size: number | undefined;
        if (entryType === 'file') {
          try {
            size = fs.statSync(path.join(resolved, d.name)).size;
          } catch {
            size = undefined;
          }
        }
        entries.push({
          name: d.name,
          path: relEntryPath,
          type: entryType,
          ...(size !== undefined ? { size } : {}),
        });
      }
      entries.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      sendJson(res, 200, {
        workspacePath: rootDir,
        dir: relNormalized,
        entries: entries.slice(0, MAX_EXPLORER_ENTRIES),
      });
      return true;
    }

    // GET /api/sessions/:id/file-content
    if (method === 'GET' && segments.length === 4 && segments[3] === 'file-content') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const relFile = url.searchParams.get('path') || '';
      if (!relFile.trim()) {
        throw new HttpRequestError(400, 'path query param is required');
      }
      const rootDir = ctx.resolveWorkspaceDir(sessionId);
      const { resolved, relNormalized } = resolveSafeWorkspaceChild(rootDir, relFile);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new HttpRequestError(404, `File not found: ${relNormalized}`);
      }
      const stat = fs.statSync(resolved);
      const readBytes = Math.min(stat.size, MAX_FILE_VIEW_BYTES);
      const fd = fs.openSync(resolved, 'r');
      const buf = Buffer.alloc(readBytes);
      try {
        fs.readSync(fd, buf, 0, readBytes, 0);
      } finally {
        fs.closeSync(fd);
      }
      const isBinary = buf.includes(0);
      sendJson(res, 200, {
        path: relNormalized,
        content: isBinary ? '' : buf.toString('utf8'),
        size: stat.size,
        truncated: stat.size > MAX_FILE_VIEW_BYTES,
        ...(isBinary ? { binary: true } : {}),
      });
      return true;
    }

    // GET /api/sessions/:id/files/search?q=<query>&limit=20
    if (
      method === 'GET' &&
      segments.length === 5 &&
      segments[3] === 'files' &&
      segments[4] === 'search'
    ) {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const rootDir = ctx.resolveWorkspaceDir(sessionId);
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const rawLimit = Number(url.searchParams.get('limit') || '20');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 20;

      const ignoredWalk = new Set([
        ...SKIPPED_EXPLORER_DIRS,
        'dist',
        'build',
        '.omnikernel-data',
        'worktrees',
      ]);
      const collected: Array<{ path: string; name: string; score: number }> = [];
      const stack: string[] = [rootDir];
      let scannedFiles = 0;

      while (stack.length > 0 && scannedFiles < 2000) {
        const dir = stack.pop()!;
        let dirents: fs.Dirent[];
        try {
          dirents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const d of dirents) {
          if (d.isSymbolicLink() || ignoredWalk.has(d.name)) continue;
          const abs = path.join(dir, d.name);
          if (d.isDirectory()) {
            stack.push(abs);
          } else if (d.isFile()) {
            scannedFiles += 1;
            const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
            const lowerRel = rel.toLowerCase();
            const lowerName = d.name.toLowerCase();
            let score = 0;
            if (!q) {
              score = Math.max(1, 100 - rel.split('/').length * 5);
            } else if (lowerName === q) {
              score = 1000;
            } else if (lowerName.startsWith(q)) {
              score = 800;
            } else if (lowerName.includes(q)) {
              score = 600;
            } else if (lowerRel.includes(q)) {
              score = 400;
            } else {
              // Fuzzy ordered subsequence check
              let qi = 0;
              for (let ri = 0; ri < lowerRel.length && qi < q.length; ri += 1) {
                if (lowerRel[ri] === q[qi]) qi += 1;
              }
              if (qi === q.length) {
                score = Math.max(50, 250 - rel.length);
              }
            }
            if (score > 0) {
              collected.push({ path: rel, name: d.name, score });
            }
            if (scannedFiles >= 2000) break;
          }
        }
      }

      collected.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.path.localeCompare(b.path);
      });

      sendJson(res, 200, { files: collected.slice(0, limit) });
      return true;
    }

    // POST /api/sessions/:id/files/write
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'files' &&
      segments[4] === 'write'
    ) {
      const sess = ctx.db.getSession(sessionId);
      if (!sess) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
      const content = typeof body.content === 'string' ? body.content : undefined;
      if (!rawPath || content === undefined) {
        throw new HttpRequestError(400, 'path and content are required');
      }
      const rootDir = ctx.resolveWorkspaceDir(sessionId);
      const { resolved, relNormalized } = resolveSafeWorkspaceChild(rootDir, rawPath);
      const safetyEval = ctx.safetyGuard.evaluate(
        'write_file',
        { path: relNormalized },
        sess.permission_mode,
        rootDir,
      );
      if (!safetyEval.allowed) {
        throw new HttpRequestError(
          403,
          safetyEval.riskReason || 'File write blocked by safety guard',
        );
      }

      const existedBefore = fs.existsSync(resolved);
      const previousContent = existedBefore ? fs.readFileSync(resolved, 'utf8') : null;
      const checkpoint = ctx.sessionTree.saveCheckpoint({
        sessionId,
        messageId: sess.active_leaf_id ?? null,
        filePath: resolved,
        existedBefore,
        previousContent,
        newContent: content,
      });

      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, content, 'utf8');
      const stat = fs.statSync(resolved);
      sendJson(res, 200, {
        ok: true,
        path: relNormalized,
        size: stat.size,
        checkpointId: checkpoint.id,
      });
      return true;
    }

    // GET /api/sessions/:id/tree
    if (method === 'GET' && segments.length === 4 && segments[3] === 'tree') {
      const tree = ctx.sessionTree.getSessionTree(sessionId);
      const checkpoints = ctx.db.listCheckpoints(sessionId);
      const attachments = ctx.db.listSessionAttachments(sessionId);
      const citations = ctx.db.listSessionCitations(sessionId);
      sendJson(res, 200, {
        sessionId: tree.sessionId,
        activeLeafId: tree.activeLeafId,
        nodes: tree.nodes,
        checkpoints,
        attachments,
        citations,
      });
      return true;
    }

    // POST /api/sessions/:id/fork
    if (method === 'POST' && segments.length === 4 && segments[3] === 'fork') {
      if (!ctx.geneCatalog.isEnabled('session_fork')) {
        throw new HttpRequestError(403, 'Capability disabled: session_fork');
      }
      const body = await readJsonBody(req);
      const fromMessageId =
        typeof body.fromMessageId === 'string' ? body.fromMessageId.trim() : '';
      if (!fromMessageId) {
        throw new HttpRequestError(400, 'fromMessageId is required');
      }
      const branchLabel =
        typeof body.branchLabel === 'string' ? body.branchLabel : undefined;
      const result = ctx.sessionTree.forkSession(sessionId, fromMessageId, branchLabel);
      sendJson(res, 200, result);
      return true;
    }

    // POST /api/sessions/:id/select-leaf
    if (method === 'POST' && segments.length === 4 && segments[3] === 'select-leaf') {
      const body = await readJsonBody(req);
      const leafId = typeof body.leafId === 'string' ? body.leafId.trim() : '';
      if (!leafId) {
        throw new HttpRequestError(400, 'leafId is required');
      }
      const updated = ctx.sessionTree.selectLeaf(sessionId, leafId);
      sendJson(res, 200, updated);
      return true;
    }

    // DELETE /api/sessions/:id/nodes/:nodeId
    if (method === 'DELETE' && segments.length === 5 && segments[3] === 'nodes') {
      const nodeId = segments[4];
      const result = ctx.sessionTree.pruneSubtree(sessionId, nodeId);
      sendJson(res, 200, result);
      return true;
    }

    // POST /api/sessions/:id/send
    if (method === 'POST' && segments.length === 4 && segments[3] === 'send') {
      if (ctx.db.getSession(sessionId)?.archived_at) throw new HttpRequestError(409, 'Restore this chat before sending.');
      const body = await readJsonBody(req);
      const content = typeof body.content === 'string' ? body.content : '';
      const attachments = Array.isArray(body.attachments)
        ? (body.attachments as AttachmentInput[]).filter(
            (a) => a && typeof a.name === 'string' && typeof a.mimeType === 'string',
          )
        : undefined;
      const rawAttachmentIds = Array.isArray(body.attachmentIds)
        ? body.attachmentIds
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim())
        : [];
      const attachmentIds = Array.from(
        new Set([
          ...rawAttachmentIds,
          ...(attachments ?? [])
            .map((a) => (typeof a.documentId === 'string' ? a.documentId.trim() : ''))
            .filter(Boolean),
        ]),
      );
      if (
        !content.trim() &&
        (!attachments || attachments.length === 0) &&
        attachmentIds.length === 0
      ) {
        throw new HttpRequestError(400, 'content or attachments is required');
      }

      const settings = ctx.getAppSettings();
      const activeLocale: AppLocale = isValidLocale(body.locale)
        ? body.locale
        : (settings.locale ?? 'zh-CN');

      const sideQuestion = /^\/btw(?:\s+([\s\S]*))?$/i.exec(content.trim());
      if (sideQuestion) {
        assertMasterPrincipal(req, '/btw');
        if (attachments?.length || attachmentIds.length) {
          throw new HttpRequestError(400, activeLocale === 'en' ? '/btw accepts text only.' : '临时侧问只接受文字。');
        }
        await answerSideQuestion(ctx, res, sessionId, sideQuestion[1]?.trim() ?? '', activeLocale);
        return true;
      }

      const attachedLabels =
        attachments && attachments.length > 0
          ? attachments.map((a) => a.name)
          : attachmentIds.map((docId) => ctx.db.getDocument(docId)?.display_name || docId);

      let effectiveContent = content.trim()
        ? content
        : activeLocale === 'en'
          ? `Please analyze the attached file(s): ${attachedLabels.join(', ')}`
          : `请结合附件进行分析：${attachedLabels.join('、')}`;
      const trimmedContent = effectiveContent.trim();

      if (trimmedContent === '/reload' || trimmedContent.startsWith('/reload ')) {
        if (!ctx.geneCatalog.isEnabled('ts_extensions')) throw new HttpRequestError(403, 'Capability disabled: ts_extensions');
        const sess = ctx.db.getSession(sessionId);
        if (!sess) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        const workspaceDir = ctx.resolveWorkspaceDir(sessionId);
        const extensions = await ctx.extensionManager.reload({ sessionId, workspaceDir });
        const summary =
          extensions.length > 0
            ? extensions
                .map((e) => `${e.name}${e.error ? ` (error: ${e.error})` : ''}`)
                .join(', ')
            : activeLocale === 'en'
              ? 'none'
              : '无';
        const summaryText =
          activeLocale === 'en'
            ? `Reloaded ${extensions.length} extension(s): ${summary}`
            : `已重新加载 ${extensions.length} 个扩展：${summary}`;
        const noteMsg = ctx.sessionTree.appendMessage({
          sessionId,
          role: 'system_note',
          branchLabel: 'reload',
          content: summaryText,
        });
        ctx.emitEvent(sessionId, 'run.finished', {
          sessionId,
          status: sess.status === 'running' ? 'running' : 'idle',
          reloaded: true,
        });
        sendJson(res, 200, {
          accepted: true,
          mode: 'normal',
          reloaded: true,
          extensions,
          message: noteMsg,
        });
        return true;
      }

      let singleTurnStrictHonesty: boolean | undefined;

      const skillCommand = /^\/skill:([^\s]*)/i.exec(trimmedContent);
      let explicitSkill: { key: string; hash: string; body: string } | undefined;
      if (skillCommand) {
        assertMasterPrincipal(req, '/skill');
        if (!ctx.geneCatalog.isEnabled('skills_registry')) {
          throw new HttpRequestError(403, activeLocale === 'en' ? 'Capability disabled: skills_registry' : '声明式技能已关闭，请先在能力面板启用。');
        }
        const session = ctx.db.getSession(sessionId);
        if (!session) throw new HttpRequestError(404, 'Session not found');
        if (!skillCommand[1] || skillCommand[1].length > 128) {
          throw new HttpRequestError(400, activeLocale === 'en' ? 'Use /skill:name [request]' : '用法为 /skill:名称 [请求]');
        }
        if (ctx.agentLoop.isRunning(sessionId)) {
          throw new HttpRequestError(409, activeLocale === 'en' ? 'Wait for the current turn before invoking a skill.' : '请在本轮结束后调用技能。');
        }
        try {
          const { skill, body: instructions } = ctx.skillRegistry.readSkillBody(skillCommand[1], {
            spaceId: session.space_id, workspaceDir: ctx.resolveWorkspaceDir(sessionId), locale: activeLocale,
          });
          explicitSkill = { key: skill.skillKey, hash: skill.contentHash, body: instructions };
        } catch (error) {
          throw new HttpRequestError(403, error instanceof Error ? error.message : 'Skill unavailable');
        }
      } else if (trimmedContent.startsWith('/')) {
        const spaceIdx = trimmedContent.indexOf(' ');
        const cmdName = (spaceIdx === -1 ? trimmedContent : trimmedContent.slice(0, spaceIdx))
          .slice(1)
          .toLowerCase();
        const argsText = spaceIdx === -1 ? '' : trimmedContent.slice(spaceIdx + 1).trim();
        const sess = ctx.db.getSession(sessionId);
        if (!sess) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }

        if (cmdName === 'honest' || cmdName === 'strict') {
          const honestMap = ctx.db.getSetting<Record<string, boolean>>('session_honest_modes', {});
          const lowerArg = argsText.toLowerCase();
          if (!lowerArg || lowerArg === 'status') {
            const current = Boolean(honestMap[sessionId]);
            const msgText =
              activeLocale === 'en'
                ? `Strict honesty mode (/honest): ${current ? 'ON' : 'OFF'} for this session.`
                : `当前会话严格求真模式（/honest）：${current ? '已开启' : '已关闭'}。`;
            const noteMsg = ctx.sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: 'honest',
              content: msgText,
            });
            ctx.emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', strictHonesty: current });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: 'honest',
              strictHonesty: current,
              message: noteMsg,
            });
            return true;
          }
          if (lowerArg === 'on' || lowerArg === 'off') {
            const nextVal = lowerArg === 'on';
            honestMap[sessionId] = nextVal;
            ctx.db.setSetting('session_honest_modes', honestMap);
            const msgText =
              activeLocale === 'en'
                ? nextVal
                  ? 'Strict honesty mode (/honest) enabled for this session. Blockers and empty lookups will be surfaced at the top without fabrication.'
                  : 'Strict honesty mode (/honest) disabled for this session.'
                : nextVal
                  ? '已为当前会话开启严格求真模式（/honest）：遇做不到、检索为空或工具报错将在顶部明确告知阻塞点与缺失信息，不编造事实。'
                  : '已为当前会话关闭严格求真模式（/honest）。';
            const noteMsg = ctx.sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: 'honest',
              content: msgText,
            });
            ctx.emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', strictHonesty: nextVal });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: 'honest',
              strictHonesty: nextVal,
              message: noteMsg,
            });
            return true;
          }
          // Single-turn `/honest <question>`: enable strictHonesty for THIS turn only without mutating session default
          singleTurnStrictHonesty = true;
          effectiveContent = argsText;
        }

        if (cmdName === 'help') {
          const helpMarkdown =
            activeLocale === 'en'
              ? [
                  '### Available Commands',
                  '- Desktop settings · `/settings`, `/desktop`, `/model`, `/permissions`, `/effort [none|minimal|low|medium|high|xhigh|max|default]`',
                  '- `/btw <question>` — Billed side question, no tools or history write. Recent branch text is shared by default.',
                  '- `/skill:name [request]` — Use a trusted skill for this turn only',
                  '- `/honest [on|off|status|<question>]` — Strict honesty mode (alias `/strict`): surface blockers/missing facts upfront without fabrication',
                  '- `/plan <goal>` — Generate a reviewable step-by-step plan',
                  '- `/fork [name]` — Create an isolated branch from the current turn',
                  '- `/review` — Audit recent code changes and report findings',
                  '- `/compact` — Fold verbose tool outputs and summarize older turns',
                  '- `/clear` — Reset the active context from root (earlier branches preserved)',
                  '- `/reload` — Hot-reload workspace local extensions',
                ].join('\n')
              : [
                  '### 可用快捷命令',
                  '- 桌面设置可用 `/settings`、`/desktop`、`/model`、`/permissions`、`/effort [none|minimal|low|medium|high|xhigh|max|default]`',
                  '- `/btw <问题>` — 临时侧问，默认引用当前分支近期文字，可在设置中关闭。正常计费，不用工具，不写入对话',
                  '- `/skill:名称 [请求]` — 仅本轮使用已信任的技能',
                  '- `/honest [on|off|status|<问题>]` — 严格求真模式（别名 `/strict`）：遇做不到或查不到立即在顶部反馈阻塞与缺失项',
                  '- `/plan <目标>` — 生成可批注的分步实施计划',
                  '- `/fork [分支名]` — 从当前对话节点新建独立分支',
                  '- `/review` — 审查当前工作区代码变更并给出检查结论',
                  '- `/compact` — 折叠冗长历史工具输出并压缩早期对话上下文',
                  '- `/clear` — 开启全新洁净上下文（原分支历史仍保留）',
                  '- `/reload` — 热重载工作区扩展脚本',
                ].join('\n');
          const helpMsg = ctx.sessionTree.appendMessage({
            sessionId,
            role: 'system_note',
            branchLabel: 'help',
            content: helpMarkdown,
          });
          sendJson(res, 200, { accepted: true, mode: 'normal', command: 'help', message: helpMsg });
          return true;
        }

        if (cmdName === 'compact') {
          if (ctx.agentLoop.isRunning(sessionId)) {
            throw new HttpRequestError(409, activeLocale === 'en' ? 'Wait for the current turn before compacting.' : '请在本轮结束后压缩上下文。');
          }
          const summaryRes = ctx.agentLoop.compactSessionContext(sessionId);
          const noteText = !summaryRes.compacted
            ? (activeLocale === 'en' ? 'No earlier messages to compact. History unchanged.' : '当前没有可压缩的早期消息，已保留原记录。')
            : activeLocale === 'en'
              ? `Context compacted: ${summaryRes.beforeTokens} -> ${summaryRes.afterTokens} tokens (folded ${summaryRes.foldedToolCount} tool outputs, summarized ${summaryRes.droppedTurnsCount} earlier messages).`
              : `已完成上下文压缩：${summaryRes.beforeTokens} -> ${summaryRes.afterTokens} tokens（折叠 ${summaryRes.foldedToolCount} 条工具输出，合并摘要 ${summaryRes.droppedTurnsCount} 条早期消息）。`;
          const compactMsg = ctx.sessionTree.appendMessage({
            sessionId,
            role: 'system_note',
            branchLabel: 'compact',
            content: noteText,
          });
          ctx.emitEvent(sessionId, 'run.finished', {
            sessionId,
            status: 'idle',
            compacted: summaryRes.compacted,
          });
          sendJson(res, 200, {
            accepted: true,
            mode: 'normal',
            command: 'compact',
            compacted: summaryRes.compacted,
            beforeTokens: summaryRes.beforeTokens,
            afterTokens: summaryRes.afterTokens,
            foldedToolCount: summaryRes.foldedToolCount,
            droppedTurnsCount: summaryRes.droppedTurnsCount,
            message: compactMsg,
          });
          return true;
        }

        if (cmdName === 'clear') {
          const updated = ctx.db.updateSession(sessionId, { active_leaf_id: null, status: 'idle' });
          ctx.emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', cleared: true });
          sendJson(res, 200, {
            accepted: true,
            mode: 'normal',
            command: 'clear',
            session: updated,
          });
          return true;
        }

        if (cmdName === 'fork') {
          const leafId = sess.active_leaf_id;
          if (!leafId) {
            throw new HttpRequestError(
              400,
              activeLocale === 'en'
                ? 'No message nodes available to branch from yet.'
                : '当前对话暂无消息节点可创建分支',
            );
          }
          const forked = ctx.sessionTree.forkSession(
            sessionId,
            leafId,
            argsText || `branch-${Date.now().toString(36).slice(-4)}`,
          );
          ctx.emitEvent(sessionId, 'run.finished', { sessionId, status: 'idle', forked: true });
          sendJson(res, 200, {
            accepted: true,
            mode: 'normal',
            command: 'fork',
            fork: forked,
            message: forked.branchNode,
          });
          return true;
        }

        if (cmdName === 'plan') {
          const goal =
            argsText ||
            sess.title ||
            (activeLocale === 'en' ? 'Draft task execution plan' : '制定当前任务执行方案');
          const plan = await ctx.orchestrator.proposePlan(sessionId, goal, undefined, activeLocale);
          sendJson(res, 200, { accepted: true, mode: 'normal', command: 'plan', plan });
          return true;
        }

        if (cmdName === 'review') {
          const review = await ctx.orchestrator.runCrossReview(sessionId, undefined, activeLocale);
          const reviewMsg = ctx.sessionTree.appendMessage({
            sessionId,
            role: 'system_note',
            branchLabel: 'review',
            content:
              activeLocale === 'en'
                ? `Code Review (${review.reviewerModelId}) [${review.verdict}]: ${review.summary}`
                : `代码审查 (${review.reviewerModelId}) [${review.verdict}]：${review.summary}`,
          });
          sendJson(res, 200, {
            accepted: true,
            mode: 'normal',
            command: 'review',
            review,
            message: reviewMsg,
          });
          return true;
        }

        if (cmdName !== 'honest' && cmdName !== 'strict') {
          const workspaceDir = ctx.resolveWorkspaceDir(sessionId);
          const cmdRes = await ctx.extensionManager.runCommand(cmdName, argsText, {
            sessionId,
            workspaceDir,
          });
          if (cmdRes.found) {
            const outText = cmdRes.error
              ? `/${cmdName} error: ${cmdRes.error}`
              : cmdRes.output || `Command /${cmdName} completed`;
            const noteMsg = ctx.sessionTree.appendMessage({
              sessionId,
              role: 'system_note',
              branchLabel: cmdName,
              content: outText,
            });
            ctx.emitEvent(sessionId, 'run.finished', {
              sessionId,
              status: sess.status === 'running' ? 'running' : 'idle',
            });
            sendJson(res, 200, {
              accepted: true,
              mode: 'normal',
              command: cmdName,
              output: outText,
              message: noteMsg,
            });
            return true;
          }
        }
      }

      const mode: SendMode =
        body.mode === 'inject' || body.mode === 'queue' || body.mode === 'normal'
          ? body.mode
          : 'normal';
      const roleOverride =
        typeof body.roleOverride === 'string' ? (body.roleOverride as ModelRole) : undefined;
      const modelOverride =
        typeof body.modelOverride === 'string' ? body.modelOverride : undefined;
      const piiRedaction =
        typeof body.piiRedaction === 'boolean' ? body.piiRedaction : undefined;
      const strictHonestyOverride =
        singleTurnStrictHonesty !== undefined
          ? singleTurnStrictHonesty
          : typeof body.strictHonesty === 'boolean'
            ? body.strictHonesty
            : undefined;

      const principal = getRequestPrincipal(req);
      const result = await ctx.agentLoop.sendMessage({
        sessionId,
        content: effectiveContent,
        explicitSkill,
        memoryDisabled: body.memoryDisabled === true,
        mode,
        roleOverride,
        modelOverride,
        piiRedaction: principal.role === 'master' ? piiRedaction : undefined,
        ...(strictHonestyOverride !== undefined ? { strictHonesty: strictHonestyOverride } : {}),
        actorId: principal.actorId,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      });

      if (!result.accepted) {
        const status =
          result.error === 'DAILY_BUDGET_EXCEEDED'
            ? 402
            : result.error?.startsWith('Forbidden:')
              ? 403
              : result.error?.includes('not found')
                ? 404
                : 400;
        sendJson(res, status, result);
        return true;
      }

      sendJson(res, 200, result);
      return true;
    }

    // GET /api/sessions/:id/honest
    if (method === 'GET' && segments.length === 4 && segments[3] === 'honest') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const honestMap = ctx.db.getSetting<Record<string, boolean>>('session_honest_modes', {});
      sendJson(res, 200, { sessionId, strictHonesty: Boolean(honestMap[sessionId]) });
      return true;
    }

    // PUT /api/sessions/:id/honest
    if (method === 'PUT' && segments.length === 4 && segments[3] === 'honest') {
      assertMasterPrincipal(req, 'PUT /api/sessions/:id/honest');
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      const enabled = body.enabled === true || body.strictHonesty === true;
      const honestMap = ctx.db.getSetting<Record<string, boolean>>('session_honest_modes', {});
      honestMap[sessionId] = enabled;
      ctx.db.setSetting('session_honest_modes', honestMap);
      sendJson(res, 200, { sessionId, strictHonesty: enabled });
      return true;
    }

    // GET /api/sessions/:id/queue
    if (method === 'GET' && segments.length === 4 && segments[3] === 'queue') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, ctx.agentLoop.getQueueState(sessionId));
      return true;
    }

    // DELETE /api/sessions/:id/queue/:itemId
    if (method === 'DELETE' && segments.length === 5 && segments[3] === 'queue') {
      const itemId = segments[4];
      sendJson(res, 200, { ok: ctx.agentLoop.cancelQueued(sessionId, itemId) });
      return true;
    }

    // POST /api/sessions/:id/abort
    if (method === 'POST' && segments.length === 4 && segments[3] === 'abort') {
      sendJson(res, 200, { aborted: ctx.agentLoop.abortRun(sessionId) });
      return true;
    }

    // GET /api/sessions/:id/plans
    if (method === 'GET' && segments.length === 4 && segments[3] === 'plans') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, { plans: ctx.orchestrator.getSessionPlans(sessionId) });
      return true;
    }

    // POST /api/sessions/:id/plan
    if (method === 'POST' && segments.length === 4 && segments[3] === 'plan') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
      if (!goal) {
        throw new HttpRequestError(400, 'goal is required');
      }
      const modelOverride =
        typeof body.modelOverride === 'string' ? body.modelOverride : undefined;
      const locale: AppLocale = isValidLocale(body.locale)
        ? body.locale
        : (ctx.getAppSettings().locale ?? 'zh-CN');
      const plan = await ctx.orchestrator.proposePlan(sessionId, goal, modelOverride, locale);
      sendJson(res, 200, plan);
      return true;
    }

    // POST /api/sessions/:id/plan/annotate
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'plan' &&
      segments[4] === 'annotate'
    ) {
      const body = await readJsonBody(req);
      const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
      const stepId = typeof body.stepId === 'string' ? body.stepId.trim() : String(body.stepId ?? '');
      const note = typeof body.note === 'string' ? body.note : '';
      if (!planId || !stepId) {
        throw new HttpRequestError(400, 'planId and stepId are required');
      }
      const plan = ctx.orchestrator.annotatePlanStep(sessionId, planId, stepId, note);
      sendJson(res, 200, plan);
      return true;
    }

    // POST /api/sessions/:id/plan/step
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'plan' &&
      segments[4] === 'step'
    ) {
      const body = await readJsonBody(req);
      const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
      const stepId = typeof body.stepId === 'string' ? body.stepId.trim() : String(body.stepId ?? '');
      const rawStatus = body.status;
      const validStatuses = new Set(['pending', 'approved', 'revised', 'completed', 'skipped']);
      if (!planId || !stepId || typeof rawStatus !== 'string' || !validStatuses.has(rawStatus)) {
        throw new HttpRequestError(400, 'Valid planId, stepId, and status are required');
      }
      const plan = ctx.orchestrator.updatePlanStepStatus(
        sessionId,
        planId,
        stepId,
        rawStatus as NonNullable<PlanStep['status']>,
      );
      sendJson(res, 200, plan);
      return true;
    }

    // POST /api/sessions/:id/plan/approve
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'plan' &&
      segments[4] === 'approve'
    ) {
      const body = await readJsonBody(req);
      const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
      if (!planId) {
        throw new HttpRequestError(400, 'planId is required');
      }
      const mode: 'execute' | 'revise' = body.mode === 'revise' ? 'revise' : 'execute';
      const plan = await ctx.orchestrator.approvePlan(sessionId, planId, mode);
      sendJson(res, 200, plan);
      return true;
    }

    // POST /api/sessions/:id/handoff/draft
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'handoff' &&
      segments[4] === 'draft'
    ) {
      if (!ctx.geneCatalog.isEnabled('editable_handoff')) {
        throw new HttpRequestError(403, 'Capability disabled: editable_handoff');
      }
      const body = await readJsonBody(req);
      const target =
        typeof body.suggestedTargetModelId === 'string'
          ? body.suggestedTargetModelId
          : undefined;
      const draft = await ctx.handoff.draftHandoff(sessionId, target);
      sendJson(res, 200, draft);
      return true;
    }

    // POST /api/sessions/:id/handoff/commit
    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[3] === 'handoff' &&
      segments[4] === 'commit'
    ) {
      if (!ctx.geneCatalog.isEnabled('editable_handoff')) {
        throw new HttpRequestError(403, 'Capability disabled: editable_handoff');
      }
      const body = await readJsonBody(req);
      const markdown = typeof body.markdown === 'string' ? body.markdown : '';
      if (!markdown.trim()) {
        throw new HttpRequestError(400, 'markdown is required');
      }
      const committed = ctx.handoff.commitHandoff({
        sourceSessionId: sessionId,
        markdown,
        targetModelId: typeof body.targetModelId === 'string' ? body.targetModelId : undefined,
        targetSpaceId: typeof body.targetSpaceId === 'string' ? body.targetSpaceId : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
      });
      sendJson(res, 201, committed);
      return true;
    }

    // POST /api/sessions/:id/review
    if (method === 'POST' && segments.length === 4 && segments[3] === 'review') {
      if (!ctx.geneCatalog.isEnabled('cross_review')) {
        throw new HttpRequestError(403, 'Capability disabled: cross_review');
      }
      const body = await readJsonBody(req);
      const reviewerModelId =
        typeof body.reviewerModelId === 'string' ? body.reviewerModelId : undefined;
      const review = await ctx.orchestrator.runCrossReview(sessionId, reviewerModelId);
      sendJson(res, 200, review);
      return true;
    }

    // GET /api/sessions/:id/checkpoints
    if (method === 'GET' && segments.length === 4 && segments[3] === 'checkpoints') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, { checkpoints: ctx.db.listCheckpoints(sessionId) });
      return true;
    }

    // GET /api/sessions/:id/artifacts
    if (method === 'GET' && segments.length === 4 && segments[3] === 'artifacts') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, { artifacts: ctx.db.listArtifacts(sessionId) });
      return true;
    }

    // POST /api/sessions/:id/artifacts
    if (method === 'POST' && segments.length === 4 && segments[3] === 'artifacts') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      const body = await readJsonBody(req);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const html = typeof body.html === 'string' ? body.html : '';
      if (!title || !html) {
        throw new HttpRequestError(400, 'Both title and html are required');
      }
      const rawCat = typeof body.category === 'string' ? body.category.trim() : 'web';
      const category: ArtifactCategory = VALID_ARTIFACT_CATEGORIES.has(rawCat as ArtifactCategory)
        ? (rawCat as ArtifactCategory)
        : 'web';

      const existing = ctx.db.listArtifacts(sessionId);
      const stepIndex = existing.length + 1;
      const artifactId = `art_${crypto.randomUUID().slice(0, 10)}`;
      const artifactsDir = path.join(ctx.config.dataDir, 'artifacts', sessionId);
      await fs.promises.mkdir(artifactsDir, { recursive: true });
      const entryFile = path.join(artifactsDir, `${artifactId}.html`);
      await fs.promises.writeFile(entryFile, html, 'utf8');

      const artifact = ctx.db.createArtifact({
        id: artifactId,
        session_id: sessionId,
        title,
        category,
        entry_file: entryFile,
        step_index: stepIndex,
        step_caption:
          typeof body.stepCaption === 'string' && body.stepCaption.trim()
            ? body.stepCaption.trim()
            : `Step ${stepIndex}: ${title}`,
        snapshot_path: null,
      });

      ctx.emitEvent(sessionId, 'artifact.updated', { artifact });
      sendJson(res, 201, artifact);
      return true;
    }
  }

  // POST /api/arena/run
  if (method === 'POST' && pathname === '/api/arena/run') {
    if (!ctx.geneCatalog.isEnabled('split_arena')) {
      throw new HttpRequestError(403, 'Capability disabled: split_arena');
    }
    const body = await readJsonBody(req);
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    const modelIds = Array.isArray(body.modelIds)
      ? body.modelIds.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : [];
    if (!prompt.trim() || modelIds.length === 0) {
      throw new HttpRequestError(400, 'prompt and non-empty modelIds are required');
    }
    const arenaReq: ArenaRunRequest = {
      prompt,
      modelIds,
      blind: Boolean(body.blind),
      ...(typeof body.judgeModelId === 'string' && body.judgeModelId.trim()
        ? { judgeModelId: body.judgeModelId.trim() }
        : {}),
      ...(typeof body.sessionId === 'string' && body.sessionId.trim()
        ? { sessionId: body.sessionId.trim() }
        : {}),
      ...(typeof body.systemPrompt === 'string' && body.systemPrompt.trim()
        ? { systemPrompt: body.systemPrompt }
        : {}),
    };
    const result = await ctx.orchestrator.runArena(arenaReq);
    sendJson(res, 200, result);
    return true;
  }

  // GET /api/approvals
  if (method === 'GET' && pathname === '/api/approvals') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const statusParam = url.searchParams.get('status') || undefined;
    const status: ApprovalStatus | undefined =
      statusParam === 'pending' || statusParam === 'approved' || statusParam === 'rejected'
        ? statusParam
        : undefined;
    sendJson(res, 200, { approvals: ctx.db.listApprovals(sessionId, status) });
    return true;
  }

  // POST /api/approvals/:id/decide
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'approvals' &&
    segments[3] === 'decide'
  ) {
    const approvalId = segments[2];
    const body = await readJsonBody(req);
    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new HttpRequestError(400, "decision must be 'approved' or 'rejected'");
    }
    const note = typeof body.note === 'string' ? body.note : undefined;
    const updated = ctx.safetyGuard.decideApproval(approvalId, decision, note);
    sendJson(res, 200, updated);
    return true;
  }

  // POST /api/checkpoints/:id/undo
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'checkpoints' &&
    segments[3] === 'undo'
  ) {
    const checkpointId = segments[2];
    const result = ctx.sessionTree.undoCheckpoint(checkpointId);
    sendJson(res, 200, result);
    return true;
  }

  // POST /api/artifacts/:id/snapshot
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'artifacts' &&
    segments[3] === 'snapshot'
  ) {
    const artifactId = segments[2];
    const artifact = ctx.db.getArtifact(artifactId);
    if (!artifact) {
      throw new HttpRequestError(404, `Artifact not found: ${artifactId}`);
    }

    const boundHost = ctx.getBoundHost();
    const boundPort = ctx.getBoundPort();
    const connectHost = boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
    const targetUrl =
      boundPort > 0
        ? `http://${connectHost}:${boundPort}/sandbox/${encodeURIComponent(artifact.id)}?token=${encodeURIComponent(ctx.token)}`
        : pathToFileURL(path.resolve(artifact.entry_file)).href;

    const shot = await captureScreenshot({
      url: targetUrl,
      outputDir: path.join(ctx.config.dataDir, 'snapshots'),
      title: artifact.title,
      timeoutMs: 8000,
    });

    const updated = ctx.db.updateArtifactSnapshot(artifact.id, shot.filePath) ?? artifact;
    ctx.emitEvent(updated.session_id, 'artifact.updated', { artifact: updated });
    sendJson(res, 200, { artifact: updated, snapshot: shot });
    return true;
  }

  return false;
}
