import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import type { GrillAnswerInput } from '../../skills/grill-manager.js';
import type {
  GrillQuestion,
  MemoryScope,
  MemorySourceType,
  MemoryStatus,
  SkillRootConfig,
  WebSearchConfig,
} from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  isValidPermissionMode,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleWave3Routes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // =========================================================================
  // 1. Declarative SKILL.md Registry & Trust
  // =========================================================================

  if (method === 'GET' && pathname === '/api/skills/directories') {
    assertMasterPrincipal(req, 'Skill directories');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    const sid = url.searchParams.get('sessionId') || 'default-session';
    const session = ctx.db.getSession(sid);
    if (!session) throw new HttpRequestError(404, 'Session not found');
    sendJson(res, 200, ctx.skillRegistry.directoryChoices(ctx.resolveWorkspaceDir(sid), session.space_id));
    return true;
  }

  if (method === 'GET' && pathname === '/api/skills/roots') {
    sendJson(res, 200, { roots: ctx.skillRegistry.listRoots() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/skills/roots') {
    assertMasterPrincipal(req, 'POST /api/skills/roots');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const body = await readJsonBody(req);
    const rootPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!rootPath) {
      throw new HttpRequestError(400, 'Skill root path is required');
    }
    const scope = body.scope === 'user' ? 'user' : 'project';
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim() ? body.spaceId.trim() : undefined;
    if (body.checkDirectory === true) {
      if (!path.isAbsolute(rootPath) || !fs.statSync(rootPath, { throwIfNoEntry: false })?.isDirectory()) {
        throw new HttpRequestError(400, '请输入现有技能父目录的完整路径。Use the absolute path of an existing skill root.');
      }
      if (scope === 'project' && !spaceId) throw new HttpRequestError(400, 'Select a project first');
    }
    const root = ctx.skillRegistry.addRoot({ scope, path: rootPath, spaceId });
    sendJson(res, 201, { root, roots: ctx.skillRegistry.listRoots() });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/skills/roots') {
    assertMasterPrincipal(req, 'PUT /api/skills/roots');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const body = await readJsonBody(req);
    if (!Array.isArray(body.roots)) {
      throw new HttpRequestError(400, 'roots array is required');
    }
    const roots = ctx.skillRegistry.saveRoots(body.roots as SkillRootConfig[]);
    sendJson(res, 200, { roots });
    return true;
  }

  if (
    method === 'DELETE' &&
    segments.length === 4 &&
    segments[1] === 'skills' &&
    segments[2] === 'roots'
  ) {
    assertMasterPrincipal(req, 'DELETE /api/skills/roots/:id');
    const removed = ctx.skillRegistry.removeRoot(segments[3]);
    sendJson(res, 200, { removed, roots: ctx.skillRegistry.listRoots() });
    return true;
  }

  if (method === 'GET' && pathname === '/api/skills') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId =
      url.searchParams.get('spaceId') ||
      (sessionId ? ctx.db.getSession(sessionId)?.space_id : undefined) ||
      undefined;
    const workspaceDir = ctx.resolveWorkspaceDir(sessionId);
    const query = url.searchParams.get('query')?.trim() || '';
    const scanRes = ctx.skillRegistry.scan({ spaceId, workspaceDir });
    const skills = query
      ? ctx.skillRegistry.searchLocalIndex(query, { spaceId, workspaceDir })
      : scanRes.skills;
    sendJson(res, 200, {
      skills,
      rejections: scanRes.rejections,
      roots: scanRes.roots,
    });
    return true;
  }

  // POST /api/skills/:key/trust
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'skills' &&
    segments[3] === 'trust'
  ) {
    const principal = assertMasterPrincipal(req, 'POST /api/skills/:key/trust');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const body = await readJsonBody(req);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
    const spaceId = typeof body.spaceId === 'string' ? body.spaceId : undefined;
    try {
      const skill = ctx.skillRegistry.trustSkill(segments[2], principal.actorId, {
        ...(typeof body.expectedHash === 'string' ? { expectedHash: body.expectedHash } : {}),
        spaceId: spaceId || (sessionId ? ctx.db.getSession(sessionId)?.space_id : undefined),
        workspaceDir: ctx.resolveWorkspaceDir(sessionId),
      });
      if (sessionId) {
        ctx.emitEvent(sessionId, 'skill.updated', { skill });
      }
      sendJson(res, 200, { skill });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  // POST /api/skills/:key/revoke
  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'skills' &&
    segments[3] === 'revoke'
  ) {
    assertMasterPrincipal(req, 'POST /api/skills/:key/revoke');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const body = await readJsonBody(req);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
    const spaceId = typeof body.spaceId === 'string' ? body.spaceId : undefined;
    try {
      const skill = ctx.skillRegistry.revokeSkillTrust(segments[2], {
        spaceId,
        workspaceDir: ctx.resolveWorkspaceDir(sessionId),
      });
      sendJson(res, 200, { skill });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  // Owner-only, plain-text review. This route is never available to model tools.
  if (method === 'GET' && segments.length === 4 && segments[1] === 'skills' && segments[3] === 'preview') {
    assertMasterPrincipal(req, 'Review skill');
    if (!ctx.geneCatalog.isEnabled('skills_registry')) throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    const sid = url.searchParams.get('sessionId') || 'default-session';
    const session = ctx.db.getSession(sid);
    if (!session) throw new HttpRequestError(404, 'Session not found');
    try {
      const result = ctx.skillRegistry.previewForOwner(segments[2], {
        workspaceDir: ctx.resolveWorkspaceDir(sid), spaceId: session.space_id,
      });
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { body: result.body, contentHash: result.skill.contentHash });
    } catch (error) {
      throw new HttpRequestError(400, error instanceof Error ? error.message : 'Preview failed');
    }
    return true;
  }

  // GET /api/skills/:key/body
  if (
    method === 'GET' &&
    segments.length === 4 &&
    segments[1] === 'skills' &&
    segments[3] === 'body'
  ) {
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    try {
      const data = ctx.skillRegistry.readSkillBody(segments[2], {
        spaceId,
        workspaceDir: ctx.resolveWorkspaceDir(sessionId),
      });
      sendJson(res, 200, data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(/untrusted|changed on disk|trust/i.test(msg) ? 403 : 404, msg);
    }
    return true;
  }

  // GET /api/skills/:key/resource?path=references/...
  if (
    method === 'GET' &&
    segments.length === 4 &&
    segments[1] === 'skills' &&
    segments[3] === 'resource'
  ) {
    if (!ctx.geneCatalog.isEnabled('skills_registry')) {
      throw new HttpRequestError(403, 'Capability disabled: skills_registry');
    }
    const relPath = url.searchParams.get('path') || '';
    if (!relPath.trim()) {
      throw new HttpRequestError(400, 'path query parameter is required');
    }
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    try {
      const data = ctx.skillRegistry.readSkillResource(segments[2], relPath, {
        spaceId,
        workspaceDir: ctx.resolveWorkspaceDir(sessionId),
      });
      sendJson(res, 200, data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(
        /escapes|scripts\/|not trusted/i.test(msg) ? 403 : 404,
        msg,
      );
    }
    return true;
  }

  // =========================================================================
  // 2. /grill-me Decision Interview Waiting Node
  // =========================================================================

  if (method === 'GET' && pathname === '/api/grill') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    sendJson(res, 200, { interviews: ctx.grillManager.listInterviews(sessionId, spaceId) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/grill/start') {
    const principal = assertMasterPrincipal(req, 'POST /api/grill/start');
    if (!ctx.geneCatalog.isEnabled('grill_me')) {
      throw new HttpRequestError(403, 'Capability disabled: grill_me');
    }
    const body = await readJsonBody(req);
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : ctx.db.listSessions()[0]?.id || '';
    if (!topic) {
      throw new HttpRequestError(400, 'topic is required');
    }
    const sess = ctx.db.getSession(sessionId);
    if (!sess) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    try {
      const interview = ctx.grillManager.startInterview({
        sessionId: sess.id,
        spaceId: sess.space_id,
        actorId: principal.actorId,
        topic,
        workspaceDir: ctx.resolveWorkspaceDir(sess.id),
        ...(Array.isArray(body.customQuestions)
          ? { customQuestions: body.customQuestions as GrillQuestion[] }
          : {}),
      });
      sendJson(res, 201, { interview });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (method === 'GET' && segments.length === 3 && segments[1] === 'grill') {
    const interview = ctx.grillManager.getInterview(segments[2]);
    if (!interview) {
      throw new HttpRequestError(404, `Grill interview not found: ${segments[2]}`);
    }
    sendJson(res, 200, { interview });
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'grill' &&
    segments[3] === 'answer'
  ) {
    const principal = assertMasterPrincipal(req, 'POST /api/grill/:id/answer');
    if (!ctx.geneCatalog.isEnabled('grill_me')) {
      throw new HttpRequestError(403, 'Capability disabled: grill_me');
    }
    const body = await readJsonBody(req);
    const answers: GrillAnswerInput[] = Array.isArray(body.answers)
      ? (body.answers as GrillAnswerInput[])
      : typeof body.questionId === 'string'
        ? [
            {
              questionId: body.questionId,
              selectedOptionId:
                typeof body.selectedOptionId === 'string' ? body.selectedOptionId : undefined,
              answer: typeof body.answer === 'string' ? body.answer : undefined,
              skip: body.skip === true,
            },
          ]
        : [];
    if (answers.length === 0) {
      throw new HttpRequestError(400, 'answers array or questionId is required');
    }
    try {
      const interview = ctx.grillManager.submitAnswers(segments[2], {
        answers,
        actorId: principal.actorId,
      });
      sendJson(res, 200, { interview });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'grill' &&
    segments[3] === 'reject'
  ) {
    assertMasterPrincipal(req, 'POST /api/grill/:id/reject');
    if (!ctx.geneCatalog.isEnabled('grill_me')) {
      throw new HttpRequestError(403, 'Capability disabled: grill_me');
    }
    const body = await readJsonBody(req);
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim()
        : 'Rejected by user';
    try {
      const interview = ctx.grillManager.rejectInterview(segments[2], reason);
      sendJson(res, 200, { interview });
    } catch (err) {
      throw new HttpRequestError(404, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'grill' &&
    segments[3] === 'cancel'
  ) {
    assertMasterPrincipal(req, 'POST /api/grill/:id/cancel');
    if (!ctx.geneCatalog.isEnabled('grill_me')) {
      throw new HttpRequestError(403, 'Capability disabled: grill_me');
    }
    try {
      const interview = ctx.grillManager.cancelInterview(segments[2]);
      sendJson(res, 200, { interview });
    } catch (err) {
      throw new HttpRequestError(404, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  // =========================================================================
  // 3. Controlled Web Search, Content Fetch & /research Runs
  // =========================================================================

  if (method === 'GET' && pathname === '/api/research/search-config') {
    sendJson(res, 200, { config: ctx.webResearchClient.getConfig() });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/research/search-config') {
    assertMasterPrincipal(req, 'PUT /api/research/search-config');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    const saved = ctx.webResearchClient.saveConfig(body as Partial<WebSearchConfig>);
    ctx.safetyGuard.bumpPolicyVersion();
    sendJson(res, 200, { config: saved });
    return true;
  }

  if (method === 'POST' && pathname === '/api/research/search') {
    assertMasterPrincipal(req, 'POST /api/research/search');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      throw new HttpRequestError(400, 'query is required');
    }
    const allowedDomains = Array.isArray(body.allowedDomains)
      ? body.allowedDomains.map(String)
      : undefined;
    const limit = typeof body.limit === 'number' ? body.limit : undefined;
    const result = await ctx.webResearchClient.search({
      query,
      allowedDomains,
      limit,
      timeRange: typeof body.timeRange === 'string' ? body.timeRange : undefined,
      engines: Array.isArray(body.engines) ? body.engines.map(String) : undefined,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (method === 'POST' && pathname === '/api/research/fetch') {
    assertMasterPrincipal(req, 'POST /api/research/fetch');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    const targetUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!targetUrl) {
      throw new HttpRequestError(400, 'url is required');
    }
    const outcome = await ctx.webResearchClient.fetchPage({
      url: targetUrl,
      allowedDomains: Array.isArray(body.allowedDomains)
        ? body.allowedDomains.map(String)
        : undefined,
      maxBytes: typeof body.maxBytes === 'number' ? body.maxBytes : undefined,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
    });
    sendJson(res, 200, { outcome });
    return true;
  }

  if (method === 'GET' && pathname === '/api/research') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    sendJson(res, 200, { runs: ctx.researchEngine.listResearch(sessionId, spaceId) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/research/plan') {
    const principal = assertMasterPrincipal(req, 'POST /api/research/plan');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : ctx.db.listSessions()[0]?.id || '';
    if (!topic) {
      throw new HttpRequestError(400, 'topic is required');
    }
    const sess = ctx.db.getSession(sessionId);
    if (!sess) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    const research = ctx.researchEngine.createPlan({
      sessionId: sess.id,
      spaceId: sess.space_id,
      actorId: principal.actorId,
      topic,
      grillId: typeof body.grillId === 'string' ? body.grillId : null,
      queries: Array.isArray(body.queries) ? body.queries.map(String) : undefined,
      allowedDomains: Array.isArray(body.allowedDomains)
        ? body.allowedDomains.map(String)
        : undefined,
      documentIds: Array.isArray(body.documentIds) ? body.documentIds.map(String) : undefined,
      maxRounds: typeof body.maxRounds === 'number' ? body.maxRounds : undefined,
      maxPages: typeof body.maxPages === 'number' ? body.maxPages : undefined,
      concurrency: typeof body.concurrency === 'number' ? body.concurrency : undefined,
      budgetUsd: typeof body.budgetUsd === 'number' ? body.budgetUsd : undefined,
    });
    sendJson(res, 201, { research });
    return true;
  }

  if (method === 'GET' && segments.length === 3 && segments[1] === 'research') {
    const research = ctx.researchEngine.getResearch(segments[2]);
    if (!research) {
      throw new HttpRequestError(404, `Research run not found: ${segments[2]}`);
    }
    sendJson(res, 200, { research });
    return true;
  }

  if (
    method === 'PATCH' &&
    segments.length === 4 &&
    segments[1] === 'research' &&
    segments[3] === 'plan'
  ) {
    assertMasterPrincipal(req, 'PATCH /api/research/:id/plan');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    try {
      const research = ctx.researchEngine.updatePlan(segments[2], {
        queries: Array.isArray(body.queries) ? body.queries.map(String) : undefined,
        allowedDomains: Array.isArray(body.allowedDomains)
          ? body.allowedDomains.map(String)
          : undefined,
        documentIds: Array.isArray(body.documentIds) ? body.documentIds.map(String) : undefined,
        maxRounds: typeof body.maxRounds === 'number' ? body.maxRounds : undefined,
        maxPages: typeof body.maxPages === 'number' ? body.maxPages : undefined,
        concurrency: typeof body.concurrency === 'number' ? body.concurrency : undefined,
        budgetUsd: typeof body.budgetUsd === 'number' ? body.budgetUsd : undefined,
      });
      sendJson(res, 200, { research });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'research' &&
    (segments[3] === 'run' || segments[3] === 'resume')
  ) {
    assertMasterPrincipal(req, `POST /api/research/:id/${segments[3]}`);
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    try {
      const research = await ctx.researchEngine.executeResearch(segments[2], {
        pauseAfterRound:
          typeof body.pauseAfterRound === 'number' ? body.pauseAfterRound : undefined,
      });
      sendJson(res, 200, { research });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'research' &&
    segments[3] === 'pause'
  ) {
    assertMasterPrincipal(req, 'POST /api/research/:id/pause');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const research = ctx.researchEngine.pauseResearch(segments[2]);
    sendJson(res, 200, { research });
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'research' &&
    segments[3] === 'cancel'
  ) {
    assertMasterPrincipal(req, 'POST /api/research/:id/cancel');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const research = ctx.researchEngine.cancelResearch(segments[2]);
    sendJson(res, 200, { research });
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'research' &&
    segments[3] === 'export'
  ) {
    const principal = assertMasterPrincipal(req, 'POST /api/research/:id/export');
    if (!ctx.geneCatalog.isEnabled('web_research')) {
      throw new HttpRequestError(403, 'Capability disabled: web_research');
    }
    const body = await readJsonBody(req);
    const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    if (!filePath) {
      throw new HttpRequestError(400, 'filePath is required');
    }
    const view = ctx.researchEngine.getResearch(segments[2]);
    if (!view) {
      throw new HttpRequestError(404, `Research run not found: ${segments[2]}`);
    }
    const sess = ctx.db.getSession(view.sessionId);
    const permissionMode = isValidPermissionMode(body.permissionMode)
      ? body.permissionMode
      : (sess?.permission_mode ?? ctx.getAppSettings().defaultPermissionMode);
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(view.sessionId);

    const exportRes = await ctx.researchEngine.exportReport({
      researchId: segments[2],
      filePath,
      workspaceDir,
      permissionMode,
      actorId: principal.actorId,
      approvalId: typeof body.approvalId === 'string' ? body.approvalId : undefined,
    });
    sendJson(res, exportRes.ok ? 200 : exportRes.blocked ? 403 : 400, exportRes);
    return true;
  }

  // =========================================================================
  // 4. Long-Term Memory Management (`memories`)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/memories') {
    const spaceId = url.searchParams.get('spaceId') || 'default-space';
    const statusParam = url.searchParams.get('status') || undefined;
    const scopeParam = url.searchParams.get('scope') || undefined;
    const branchRef = url.searchParams.get('branchRef') || undefined;
    const includeForgotten = url.searchParams.get('includeForgotten') === 'true';
    const memories = ctx.memoryService.listMemories({
      spaceId,
      status: statusParam as MemoryStatus | undefined,
      scope: scopeParam as MemoryScope | undefined,
      branchRef,
      includeForgotten,
    });
    sendJson(res, 200, { memories });
    return true;
  }

  if (method === 'POST' && pathname === '/api/memories') {
    assertMasterPrincipal(req, 'POST /api/memories');
    if (!ctx.geneCatalog.isEnabled('long_term_memory')) {
      throw new HttpRequestError(403, 'Capability disabled: long_term_memory');
    }
    const body = await readJsonBody(req);
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : 'default-space';
    try {
      const memory = ctx.memoryService.proposeCandidate({
        spaceId,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        scope:
          body.scope === 'branch' || body.scope === 'worktree' ? body.scope : 'space',
        branchRef: typeof body.branchRef === 'string' ? body.branchRef : null,
        title: typeof body.title === 'string' ? body.title : '',
        content: typeof body.content === 'string' ? body.content : '',
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        sourceType: (typeof body.sourceType === 'string'
          ? body.sourceType
          : 'manual') as MemorySourceType,
        sourceId: typeof body.sourceId === 'string' ? body.sourceId : null,
        sourceVersionId: typeof body.sourceVersionId === 'string' ? body.sourceVersionId : null,
        sourceCitationId: typeof body.sourceCitationId === 'string' ? body.sourceCitationId : null,
        expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : null,
      });
      sendJson(res, 201, { memory });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/memories/search') {
    if (!ctx.geneCatalog.isEnabled('long_term_memory')) {
      throw new HttpRequestError(403, 'Capability disabled: long_term_memory');
    }
    const body = await readJsonBody(req);
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : 'default-space';
    const query = typeof body.query === 'string' ? body.query : '';
    const result = ctx.memoryService.searchMemories({
      spaceId,
      query,
      branchRef: typeof body.branchRef === 'string' ? body.branchRef : null,
      limit: typeof body.limit === 'number' ? body.limit : undefined,
      disabledForTurn: body.disabledForTurn === true,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (
    method === 'POST' &&
    segments.length === 4 &&
    segments[1] === 'memories' &&
    segments[3] === 'confirm'
  ) {
    const principal = assertMasterPrincipal(req, 'POST /api/memories/:id/confirm');
    if (!ctx.geneCatalog.isEnabled('long_term_memory')) {
      throw new HttpRequestError(403, 'Capability disabled: long_term_memory');
    }
    const body = await readJsonBody(req);
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : 'default-space';
    try {
      const memory = ctx.memoryService.confirmMemory(segments[2], spaceId, principal.actorId);
      sendJson(res, 200, { memory });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(/forbidden/i.test(msg) ? 403 : 400, msg);
    }
    return true;
  }

  if (method === 'PATCH' && segments.length === 3 && segments[1] === 'memories') {
    const principal = assertMasterPrincipal(req, 'PATCH /api/memories/:id');
    if (!ctx.geneCatalog.isEnabled('long_term_memory')) {
      throw new HttpRequestError(403, 'Capability disabled: long_term_memory');
    }
    const body = await readJsonBody(req);
    const spaceId =
      typeof body.spaceId === 'string' && body.spaceId.trim()
        ? body.spaceId.trim()
        : 'default-space';
    try {
      const memory = ctx.memoryService.updateOrSupersedeMemory(
        segments[2],
        spaceId,
        principal.actorId,
        {
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.content === 'string' ? { content: body.content } : {}),
          ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
          ...(body.expiresAt !== undefined
            ? { expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : null }
            : {}),
          ...(body.status === 'confirmed' || body.status === 'disabled'
            ? { status: body.status }
            : {}),
          ...(body.supersede === true ? { supersede: true } : {}),
        },
      );
      sendJson(res, 200, { memory });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(/forbidden/i.test(msg) ? 403 : 400, msg);
    }
    return true;
  }

  if (
    (method === 'DELETE' && segments.length === 3 && segments[1] === 'memories') ||
    (method === 'POST' && segments.length === 4 && segments[1] === 'memories' && segments[3] === 'forget')
  ) {
    assertMasterPrincipal(req, `${method} /api/memories/:id`);
    if (!ctx.geneCatalog.isEnabled('long_term_memory')) {
      throw new HttpRequestError(403, 'Capability disabled: long_term_memory');
    }
    const body = method === 'POST' ? await readJsonBody(req) : {};
    const spaceId =
      (typeof body.spaceId === 'string' && body.spaceId.trim()) ||
      url.searchParams.get('spaceId') ||
      'default-space';
    try {
      const memory = ctx.memoryService.forgetMemory(segments[2], spaceId, {
        blockSourceRecreation: body.blockSourceRecreation === true,
      });
      sendJson(res, 200, { memory, forgotten: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(/forbidden/i.test(msg) ? 403 : 404, msg);
    }
    return true;
  }

  return false;
}
