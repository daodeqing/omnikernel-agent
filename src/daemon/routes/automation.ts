import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { HookDefinition } from '../../types.js';
import {
  type DaemonRouteContext,
  HttpRequestError,
  isValidPermissionMode,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleAutomationRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // GET /api/worktrees
  if (method === 'GET' && pathname === '/api/worktrees') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    sendJson(res, 200, {
      worktrees: ctx.worktreeManager.listWorktrees(sessionId),
      diskStats: ctx.worktreeManager.getDiskStats(),
    });
    return true;
  }

  // POST /api/worktrees
  if (method === 'POST' && pathname === '/api/worktrees') {
    if (!ctx.geneCatalog.isEnabled('worktree_isolation')) {
      throw new HttpRequestError(403, 'Capability disabled: worktree_isolation');
    }
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);
    const worktree = await ctx.worktreeManager.createWorktree({
      sessionId,
      workspaceDir,
      ...(typeof body.baseBranch === 'string' && body.baseBranch.trim()
        ? { baseBranch: body.baseBranch.trim() }
        : {}),
      ...(typeof body.branchName === 'string' && body.branchName.trim()
        ? { branchName: body.branchName.trim() }
        : {}),
      ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
      ...(typeof body.copyEnv === 'boolean' ? { copyEnv: body.copyEnv } : {}),
      ...(typeof body.linkNodeModules === 'boolean'
        ? { linkNodeModules: body.linkNodeModules }
        : {}),
    });
    if (body.bindSession === true && ctx.db.getSession(sessionId)) {
      ctx.db.updateSession(sessionId, {
        worktree_id: worktree.id,
        worktree_path: worktree.worktreePath,
      });
    }
    sendJson(res, 201, worktree);
    return true;
  }

  // POST /api/worktrees/gc
  if (method === 'POST' && pathname === '/api/worktrees/gc') {
    const body = await readJsonBody(req);
    const ttlMs =
      typeof body.ttlMs === 'number'
        ? body.ttlMs
        : typeof body.maxAgeMs === 'number'
          ? body.maxAgeMs
          : undefined;
    const maxTotalBytes =
      typeof body.maxTotalBytes === 'number'
        ? body.maxTotalBytes
        : typeof body.maxDiskBytes === 'number'
          ? body.maxDiskBytes
          : undefined;
    const maxWorktrees =
      typeof body.maxWorktrees === 'number' ? body.maxWorktrees : undefined;
    const forceAllIdle =
      typeof body.forceAllIdle === 'boolean' ? body.forceAllIdle : undefined;
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);

    const gcResult = await ctx.worktreeManager.gcWorktrees({
      ttlMs,
      maxTotalBytes,
      maxWorktrees,
      forceAllIdle,
      workspaceDir,
    });

    sendJson(res, 200, {
      prunedIds: gcResult.pruned.map((p) => p.id),
      pruned: gcResult.pruned,
      reclaimedBytes: gcResult.freedBytes,
      freedBytes: gcResult.freedBytes,
      remaining: gcResult.remaining,
    });
    return true;
  }

  // POST /api/worktrees/:id/merge
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'worktrees' &&
    segments[3] === 'merge'
  ) {
    if (!ctx.geneCatalog.isEnabled('worktree_isolation')) {
      throw new HttpRequestError(403, 'Capability disabled: worktree_isolation');
    }
    const worktreeId = segments[2];
    const body = await readJsonBody(req);
    const wt = ctx.worktreeManager.listWorktrees().find((w) => w.id === worktreeId);
    if (!wt) {
      throw new HttpRequestError(404, `Worktree not found: ${worktreeId}`);
    }
    const sess = ctx.db.getSession(wt.sessionId);
    const space = sess ? ctx.db.getSpace(sess.space_id) : undefined;
    const repoHint =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : space?.workspace_path;
    const commitMessage =
      typeof body.commitMessage === 'string' && body.commitMessage.trim()
        ? body.commitMessage.trim()
        : undefined;
    const merged = await ctx.worktreeManager.mergeWorktreeToBase(
      worktreeId,
      repoHint,
      commitMessage,
    );
    for (const s of ctx.db.listSessions()) {
      if (s.worktree_id === worktreeId) {
        ctx.db.updateSession(s.id, { worktree_id: null, worktree_path: null });
      }
    }
    sendJson(res, 200, merged);
    return true;
  }

  // DELETE /api/worktrees/:id
  if (method === 'DELETE' && segments.length === 3 && segments[1] === 'worktrees') {
    const worktreeId = segments[2];
    const wt = ctx.worktreeManager.listWorktrees().find((w) => w.id === worktreeId);
    const sess = wt ? ctx.db.getSession(wt.sessionId) : undefined;
    const space = sess ? ctx.db.getSpace(sess.space_id) : undefined;
    const workspaceDir =
      url.searchParams.get('workspaceDir') || space?.workspace_path || ctx.resolveWorkspaceDir();
    const removed = await ctx.worktreeManager.removeWorktree(worktreeId, { workspaceDir });
    // Clear any sessions referencing removed worktree
    for (const s of ctx.db.listSessions()) {
      if (s.worktree_id === worktreeId) {
        ctx.db.updateSession(s.id, { worktree_id: null, worktree_path: null });
      }
    }
    sendJson(res, 200, { removed });
    return true;
  }

  // GET /api/extensions
  if (method === 'GET' && pathname === '/api/extensions') {
    sendJson(res, 200, { extensions: ctx.extensionManager.listExtensions() });
    return true;
  }

  // POST /api/extensions/reload
  if (method === 'POST' && pathname === '/api/extensions/reload') {
    if (!ctx.geneCatalog.isEnabled('ts_extensions')) {
      throw new HttpRequestError(403, 'Capability disabled: ts_extensions');
    }
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : sessionId
          ? ctx.resolveWorkspaceDir(sessionId)
          : undefined;
    const extensions = await ctx.extensionManager.reload({
      ...(sessionId ? { sessionId } : {}),
      ...(workspaceDir ? { workspaceDir } : {}),
    });
    const toolsCount = extensions.reduce((sum, ext) => sum + ext.toolsRegistered.length, 0);
    sendJson(res, 200, {
      extensions,
      reloadedAt: Date.now(),
      toolsCount,
    });
    return true;
  }

  // GET /api/extensions/guide
  if (method === 'GET' && pathname === '/api/extensions/guide') {
    sendJson(res, 200, { markdown: ctx.extensionManager.getExtensionGuide() });
    return true;
  }

  // GET /api/hooks
  if (method === 'GET' && pathname === '/api/hooks') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const workspaceDir = url.searchParams.get('workspaceDir') || ctx.resolveWorkspaceDir(sessionId);
    sendJson(res, 200, { hooks: ctx.hookManager.listHooks(workspaceDir) });
    return true;
  }

  // PUT /api/hooks
  if (method === 'PUT' && pathname === '/api/hooks') {
    if (!ctx.geneCatalog.isEnabled('deterministic_hooks')) {
      throw new HttpRequestError(403, 'Capability disabled: deterministic_hooks');
    }
    const body = await readJsonBody(req);
    const list = Array.isArray(body._value)
      ? body._value
      : Array.isArray(body.hooks)
        ? body.hooks
        : null;
    if (!list) {
      throw new HttpRequestError(400, 'hooks array is required');
    }
    const saved = ctx.hookManager.saveHooks(list as HookDefinition[]);
    sendJson(res, 200, { hooks: saved });
    return true;
  }

  // GET /api/recipes
  if (method === 'GET' && pathname === '/api/recipes') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const workspaceDir = url.searchParams.get('workspaceDir') || ctx.resolveWorkspaceDir(sessionId);
    sendJson(res, 200, { recipes: ctx.recipeEngine.listRecipes(workspaceDir) });
    return true;
  }

  // POST /api/recipes/run
  if (method === 'POST' && pathname === '/api/recipes/run') {
    if (!ctx.geneCatalog.isEnabled('yaml_recipes')) {
      throw new HttpRequestError(403, 'Capability disabled: yaml_recipes');
    }
    const body = await readJsonBody(req);
    const recipeId = typeof body.recipeId === 'string' ? body.recipeId.trim() : '';
    if (!recipeId) {
      throw new HttpRequestError(400, 'recipeId is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);
    const session = sessionId ? ctx.db.getSession(sessionId) : undefined;
    const permissionMode = isValidPermissionMode(body.permissionMode)
      ? body.permissionMode
      : session?.permission_mode ?? ctx.getAppSettings().defaultPermissionMode;
    const params =
      body.params && typeof body.params === 'object' && !Array.isArray(body.params)
        ? Object.fromEntries(
            Object.entries(body.params as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          )
        : undefined;

    const result = await ctx.recipeEngine.runRecipe({
      recipeId,
      params,
      sessionId,
      permissionMode,
      workspaceDir,
    });
    sendJson(res, 200, result);
    return true;
  }

  // POST /api/script-mode/run
  if (method === 'POST' && pathname === '/api/script-mode/run') {
    if (!ctx.geneCatalog.isEnabled('script_mode')) {
      throw new HttpRequestError(403, 'Capability disabled: script_mode');
    }
    const body = await readJsonBody(req);
    const code = typeof body.code === 'string' ? body.code : '';
    if (!code.trim()) {
      throw new HttpRequestError(400, 'code is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);
    const session = ctx.db.getSession(sessionId);
    const permissionMode = session?.permission_mode ?? ctx.getAppSettings().defaultPermissionMode;

    const makeBridgeTool =
      (name: string) => async (toolArgs: Record<string, unknown>) => {
        const toolRes = await ctx.coreExecutor.execute(
          {
            id: `script_${name}_${Date.now()}`,
            name,
            arguments: toolArgs && typeof toolArgs === 'object' ? toolArgs : {},
          },
          {
            sessionId,
            workspaceDir,
            permissionMode,
          },
        );
        if (!toolRes.ok) {
          throw new Error(toolRes.error || `${name} failed`);
        }
        return toolRes.output;
      };

    const toolsBridge = {
      read_file: makeBridgeTool('read_file'),
      write_file: makeBridgeTool('write_file'),
      edit_file: makeBridgeTool('edit_file'),
      run_shell: makeBridgeTool('run_shell'),
    };

    const allowedTools = Array.isArray(body.allowedTools)
      ? body.allowedTools.filter((t): t is string => typeof t === 'string')
      : undefined;
    const timeoutMs =
      typeof body.timeoutMs === 'number' && body.timeoutMs > 0 ? body.timeoutMs : undefined;
    const maxToolCalls =
      typeof body.maxToolCalls === 'number' && body.maxToolCalls > 0
        ? body.maxToolCalls
        : undefined;

    const result = await ctx.scriptSandbox.runScript({
      code,
      toolsBridge,
      allowedTools,
      timeoutMs,
      maxToolCalls,
    });
    sendJson(res, 200, result);
    return true;
  }

  return false;
}
