import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { intersectPermissionModes } from '../../runtime/safety-guard.js';
import type { DurableRunStatus, HookDefinition } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  getRequestPrincipal,
  HttpRequestError,
  isValidPermissionMode,
  readJsonBody,
  sendJson,
} from './context.js';

const VALID_RUN_STATUSES = new Set<DurableRunStatus>([
  'queued',
  'running',
  'waiting_input',
  'waiting_approval',
  'needs_reconcile',
  'succeeded',
  'failed',
  'cancelled',
]);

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
    assertMasterPrincipal(req, 'POST /api/worktrees');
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
    assertMasterPrincipal(req, 'POST /api/worktrees/gc');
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
    assertMasterPrincipal(req, 'POST /api/worktrees/:id/merge');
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
    assertMasterPrincipal(req, 'DELETE /api/worktrees/:id');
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
    assertMasterPrincipal(req, 'POST /api/extensions/reload');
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
    assertMasterPrincipal(req, 'PUT /api/hooks');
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
    ctx.safetyGuard.bumpPolicyVersion();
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
    const principal = assertMasterPrincipal(req, 'POST /api/recipes/run');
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
    const settings = ctx.getAppSettings();
    const maxPermissionMode = session?.permission_mode ?? settings.defaultPermissionMode;
    const requestedPermission = isValidPermissionMode(body.permissionMode)
      ? body.permissionMode
      : maxPermissionMode;
    const permissionMode = intersectPermissionModes(requestedPermission, maxPermissionMode);
    const params =
      body.params && typeof body.params === 'object' && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : undefined;

    const result = await ctx.recipeEngine.runRecipe({
      recipeId,
      params,
      sessionId,
      spaceId: session?.space_id,
      actorId: principal.actorId,
      permissionMode,
      maxPermissionMode,
      workspaceDir,
      unattended: body.unattended === true,
      strictBudget:
        typeof body.strictBudget === 'boolean' ? body.strictBudget : settings.strictBudget,
      deadlineMs:
        typeof body.deadlineMs === 'number' && Number.isFinite(body.deadlineMs) && body.deadlineMs > 0
          ? body.deadlineMs
          : undefined,
      pauseOnApproval: body.pauseOnApproval === true,
    });
    sendJson(res, 200, result);
    return true;
  }

  // GET /api/runs
  if (method === 'GET' && pathname === '/api/runs') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const statusParam = url.searchParams.get('status') || undefined;
    const status =
      statusParam && VALID_RUN_STATUSES.has(statusParam as DurableRunStatus)
        ? (statusParam as DurableRunStatus)
        : undefined;
    const rawLimit = Number(url.searchParams.get('limit') ?? '50');
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;
    sendJson(res, 200, {
      runs: ctx.recipeEngine.listRuns({ sessionId, status, limit }),
    });
    return true;
  }

  // POST /api/runs
  if (method === 'POST' && pathname === '/api/runs') {
    const principal = assertMasterPrincipal(req, 'POST /api/runs');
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
    const settings = ctx.getAppSettings();
    const maxPermissionMode = session?.permission_mode ?? settings.defaultPermissionMode;
    const requestedPermission = isValidPermissionMode(body.permissionMode)
      ? body.permissionMode
      : maxPermissionMode;
    const permissionMode = intersectPermissionModes(requestedPermission, maxPermissionMode);
    const params =
      body.params && typeof body.params === 'object' && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : undefined;

    const result = await ctx.recipeEngine.runRecipe({
      recipeId,
      params,
      sessionId,
      spaceId: session?.space_id,
      actorId: principal.actorId,
      permissionMode,
      maxPermissionMode,
      workspaceDir,
      unattended: body.unattended === true,
      strictBudget:
        typeof body.strictBudget === 'boolean' ? body.strictBudget : settings.strictBudget,
      deadlineMs:
        typeof body.deadlineMs === 'number' && Number.isFinite(body.deadlineMs) && body.deadlineMs > 0
          ? body.deadlineMs
          : undefined,
      pauseOnApproval: body.pauseOnApproval === true,
    });
    const detail = result.runId ? ctx.recipeEngine.getRunDetail(result.runId) : undefined;
    sendJson(res, 201, {
      ...result,
      ...(detail ? { run: detail.run, stepRecords: detail.steps, costHolds: detail.costHolds } : {}),
    });
    return true;
  }

  // /api/runs/:id/...
  if (segments.length >= 3 && segments[1] === 'runs') {
    const runId = segments[2];

    // GET /api/runs/:id
    if (method === 'GET' && segments.length === 3) {
      const detail = ctx.recipeEngine.getRunDetail(runId);
      if (!detail) {
        throw new HttpRequestError(404, `Run not found: ${runId}`);
      }
      sendJson(res, 200, detail);
      return true;
    }

    // GET /api/runs/:id/events?afterSeq=0&limit=500
    if (method === 'GET' && segments.length === 4 && segments[3] === 'events') {
      const detail = ctx.recipeEngine.getRunDetail(runId);
      if (!detail) {
        throw new HttpRequestError(404, `Run not found: ${runId}`);
      }
      const rawAfter = Number(url.searchParams.get('afterSeq') ?? url.searchParams.get('lastSeq') ?? '0');
      const afterSeq = Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;
      const rawLimit = Number(url.searchParams.get('limit') ?? '1000');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 5000) : 1000;
      const events = ctx.recipeEngine.listRunEvents(runId, afterSeq, limit);
      const nextSeq = events.length > 0 ? events[events.length - 1].seq : afterSeq;
      sendJson(res, 200, { runId, events, nextSeq });
      return true;
    }

    // POST /api/runs/:id/cancel
    if (method === 'POST' && segments.length === 4 && segments[3] === 'cancel') {
      assertMasterPrincipal(req, 'POST /api/runs/:id/cancel');
      const run = ctx.recipeEngine.cancelRun(runId);
      sendJson(res, 200, { run });
      return true;
    }

    // POST /api/runs/:id/resume
    if (method === 'POST' && segments.length === 4 && segments[3] === 'resume') {
      const principal = assertMasterPrincipal(req, 'POST /api/runs/:id/resume');
      const body = await readJsonBody(req);
      const detail = ctx.recipeEngine.getRunDetail(runId);
      if (!detail) {
        throw new HttpRequestError(404, `Run not found: ${runId}`);
      }
      if (detail.run.status === 'needs_reconcile') {
        throw new HttpRequestError(
          409,
          `Run '${runId}' is in needs_reconcile state due to uncertain external side effects and cannot be auto-resumed.`,
        );
      }
      const workspaceDir =
        typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : ctx.resolveWorkspaceDir(detail.run.session_id ?? undefined);
      const result = await ctx.recipeEngine.resumeRun(runId, {
        actorId: principal.actorId,
        workspaceDir,
        pauseOnApproval: body.pauseOnApproval !== false,
      });
      const updatedDetail = ctx.recipeEngine.getRunDetail(runId);
      sendJson(res, 200, {
        ...result,
        ...(updatedDetail
          ? { run: updatedDetail.run, stepRecords: updatedDetail.steps, costHolds: updatedDetail.costHolds }
          : {}),
      });
      return true;
    }

    // POST /api/runs/:id/replay
    if (method === 'POST' && segments.length === 4 && segments[3] === 'replay') {
      assertMasterPrincipal(req, 'POST /api/runs/:id/replay');
      const replay = ctx.recipeEngine.replayRunOffline(runId);
      sendJson(res, 200, replay);
      return true;
    }
  }

  // POST /api/script-mode/run
  if (method === 'POST' && pathname === '/api/script-mode/run') {
    const principal = assertMasterPrincipal(req, 'POST /api/script-mode/run');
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
            spaceId: session?.space_id,
            actorId: principal.actorId,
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
    // Ensure principal helper is referenced cleanly
    void getRequestPrincipal(req);
    sendJson(res, 200, result);
    return true;
  }

  // =========================================================================
  // Wave 4: Local Scheduler (/api/schedules/*)
  // =========================================================================

  // GET /api/schedules/inbox
  if (method === 'GET' && pathname === '/api/schedules/inbox') {
    const spaceId = url.searchParams.get('spaceId') || undefined;
    const baseItems = ctx.localScheduler.listInboxReviews(spaceId);
    const imDraftItems = ctx.imBridge
      .listDrafts({ status: 'pending_review', limit: 30 })
      .filter((d) => !spaceId || d.space_id === spaceId)
      .map((d) => ({
        id: `im_draft_${d.draft_id}`,
        kind: 'im_draft' as const,
        title: `[IM:${d.platform}] ${d.title}`,
        status: d.status,
        summary: `${d.sender_name || d.sender_id}: ${d.content.slice(0, 120)}`,
        sessionId: d.session_id,
        spaceId: d.space_id,
        imDraftId: d.draft_id,
        imPlatform: d.platform,
        createdAt: d.created_at,
      }));
    const merged = [...baseItems, ...imDraftItems].sort((a, b) => b.createdAt - a.createdAt);
    sendJson(res, 200, {
      items: merged,
    });
    return true;
  }

  // GET /api/schedules
  if (method === 'GET' && pathname === '/api/schedules') {
    const spaceId = url.searchParams.get('spaceId') || undefined;
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('local_scheduler'),
      schedules: ctx.localScheduler.listSchedules(spaceId),
    });
    return true;
  }

  // POST /api/schedules/preview
  if (method === 'POST' && pathname === '/api/schedules/preview') {
    if (!ctx.geneCatalog.isEnabled('local_scheduler')) {
      throw new HttpRequestError(403, 'Capability disabled: local_scheduler');
    }
    const body = await readJsonBody(req);
    const scheduleKind = body.scheduleKind === 'once' ? 'once' : 'daily';
    const timezone = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim() : 'UTC';
    try {
      const nextOccurrences = ctx.localScheduler.previewOccurrences({
        scheduleKind,
        timezone,
        onceLocalIso: typeof body.onceLocalIso === 'string' ? body.onceLocalIso : null,
        dailyTime: typeof body.dailyTime === 'string' ? body.dailyTime : null,
        expiresAt: typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? body.expiresAt : null,
        fromUtcMs: typeof body.fromUtcMs === 'number' && Number.isFinite(body.fromUtcMs) ? body.fromUtcMs : undefined,
        count: typeof body.count === 'number' ? body.count : 3,
      });
      sendJson(res, 200, { scheduleKind, timezone, nextOccurrences });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  // POST /api/schedules
  if (method === 'POST' && pathname === '/api/schedules') {
    const principal = assertMasterPrincipal(req, 'POST /api/schedules');
    if (!ctx.geneCatalog.isEnabled('local_scheduler')) {
      throw new HttpRequestError(403, 'Capability disabled: local_scheduler');
    }
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null;
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : (sessionId ? ctx.db.getSession(sessionId)?.space_id : undefined) || 'default-space';
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId ?? undefined);
    try {
      const schedule = ctx.localScheduler.createSchedule({
        spaceId,
        sessionId,
        actorId: principal.actorId,
        name: typeof body.name === 'string' ? body.name : '',
        recipeId: typeof body.recipeId === 'string' ? body.recipeId : '',
        params:
          body.params && typeof body.params === 'object' && !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : undefined,
        scheduleKind: body.scheduleKind === 'once' ? 'once' : 'daily',
        timezone: typeof body.timezone === 'string' ? body.timezone : 'UTC',
        onceLocalIso: typeof body.onceLocalIso === 'string' ? body.onceLocalIso : null,
        dailyTime: typeof body.dailyTime === 'string' ? body.dailyTime : null,
        misfirePolicy: body.misfirePolicy === 'coalesce_once' ? 'coalesce_once' : 'skip',
        expiresAt:
          typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt)
            ? body.expiresAt
            : null,
        approveReadOnly: body.approveReadOnly === true,
        workspaceDir,
      });
      sendJson(res, 201, { schedule });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  // POST /api/schedules/tick
  if (method === 'POST' && pathname === '/api/schedules/tick') {
    assertMasterPrincipal(req, 'POST /api/schedules/tick');
    if (!ctx.geneCatalog.isEnabled('local_scheduler')) {
      throw new HttpRequestError(403, 'Capability disabled: local_scheduler');
    }
    const body = await readJsonBody(req);
    const nowMs =
      typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? body.nowMs : undefined;
    const report = await ctx.localScheduler.tick(nowMs);
    sendJson(res, 200, report);
    return true;
  }

  // POST /api/schedules/executions/:execId/ack
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'schedules' &&
    segments[2] === 'executions' &&
    segments[4] === 'ack'
  ) {
    assertMasterPrincipal(req, 'POST /api/schedules/executions/:execId/ack');
    const updated = ctx.localScheduler.acknowledgeExecution(segments[3]);
    if (!updated) {
      throw new HttpRequestError(404, `Schedule execution not found: ${segments[3]}`);
    }
    sendJson(res, 200, { execution: updated });
    return true;
  }

  // /api/schedules/:id/...
  if (segments.length >= 3 && segments[1] === 'schedules') {
    const scheduleId = segments[2];

    if (method === 'GET' && segments.length === 3) {
      const schedule = ctx.localScheduler.getSchedule(scheduleId);
      if (!schedule) {
        throw new HttpRequestError(404, `Schedule not found: ${scheduleId}`);
      }
      sendJson(res, 200, { schedule });
      return true;
    }

    if (method === 'POST' && segments.length === 4 && segments[3] === 'approve') {
      const principal = assertMasterPrincipal(req, 'POST /api/schedules/:id/approve');
      if (!ctx.geneCatalog.isEnabled('local_scheduler')) {
        throw new HttpRequestError(403, 'Capability disabled: local_scheduler');
      }
      try {
        const schedule = ctx.localScheduler.approveScheduleTemplate(scheduleId, principal.actorId);
        sendJson(res, 200, { schedule });
      } catch (err) {
        throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
      }
      return true;
    }

    if (method === 'PATCH' && segments.length === 3) {
      assertMasterPrincipal(req, 'PATCH /api/schedules/:id');
      if (!ctx.geneCatalog.isEnabled('local_scheduler')) {
        throw new HttpRequestError(403, 'Capability disabled: local_scheduler');
      }
      const body = await readJsonBody(req);
      const existing = ctx.db.getSchedule(scheduleId);
      if (!existing) {
        throw new HttpRequestError(404, `Schedule not found: ${scheduleId}`);
      }
      if (typeof body.paused === 'boolean') {
        const schedule = ctx.localScheduler.setSchedulePaused(scheduleId, body.paused);
        sendJson(res, 200, { schedule });
        return true;
      }
      ctx.db.updateSchedule(scheduleId, {
        ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim() } : {}),
        ...(body.misfirePolicy === 'skip' || body.misfirePolicy === 'coalesce_once'
          ? { misfirePolicy: body.misfirePolicy }
          : {}),
        ...(body.expiresAt === null || typeof body.expiresAt === 'number'
          ? { expiresAt: body.expiresAt }
          : {}),
      });
      const updated = ctx.localScheduler.getSchedule(scheduleId);
      sendJson(res, 200, { schedule: updated });
      return true;
    }

    if (method === 'DELETE' && segments.length === 3) {
      assertMasterPrincipal(req, 'DELETE /api/schedules/:id');
      const deleted = ctx.localScheduler.deleteSchedule(scheduleId);
      if (!deleted) {
        throw new HttpRequestError(404, `Schedule not found: ${scheduleId}`);
      }
      sendJson(res, 200, { deleted: true });
      return true;
    }
  }

  return false;
}
