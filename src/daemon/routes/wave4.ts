import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { SwarmSubtaskSpec } from '../../genes/swarm-coordinator.js';
import type { BrowserActionKind, ModelRole } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleWave4Routes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // =========================================================================
  // 1. Read-Only Parallel /swarm Coordination (/api/swarm/*)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/swarm') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    const rawLimit = Number(url.searchParams.get('limit') ?? '20');
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 20;
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('swarm_readonly'),
      swarms: ctx.swarmCoordinator.listSwarms({ sessionId, spaceId, limit }),
      activeWorkers: ctx.swarmCoordinator.getActiveWorkerCount(),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/swarm') {
    const principal = assertMasterPrincipal(req, 'POST /api/swarm');
    if (!ctx.geneCatalog.isEnabled('swarm_readonly')) {
      throw new HttpRequestError(403, 'Capability disabled: swarm_readonly');
    }
    const body = await readJsonBody(req);
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) {
      throw new HttpRequestError(400, 'Swarm goal is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const session = ctx.db.getSession(sessionId);
    if (!session) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);

    const tasks = Array.isArray(body.tasks) ? (body.tasks as SwarmSubtaskSpec[]) : undefined;
    try {
      const view = await ctx.swarmCoordinator.startSwarm(
        {
          sessionId,
          spaceId: session.space_id,
          actorId: principal.actorId,
          goal,
          tasks,
          depth: typeof body.depth === 'number' ? body.depth : 1,
          maxConcurrency: typeof body.maxConcurrency === 'number' ? body.maxConcurrency : 2,
          maxTurnsPerAgent: typeof body.maxTurnsPerAgent === 'number' ? body.maxTurnsPerAgent : 6,
          budgetMicroUsd:
            typeof body.budgetMicroUsd === 'number' ? body.budgetMicroUsd : undefined,
          deadlineMs: typeof body.deadlineMs === 'number' ? body.deadlineMs : undefined,
          inputRefs: Array.isArray(body.inputRefs) ? body.inputRefs.map(String) : undefined,
          workspaceDir,
          leaseMs: typeof body.leaseMs === 'number' ? body.leaseMs : undefined,
          manualClaimOnly: body.manualClaimOnly === true,
        },
        { waitForCompletion: body.waitForCompletion !== false },
      );
      sendJson(res, 201, view);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpRequestError(/SWARM_DEPTH_EXCEEDED/i.test(msg) ? 403 : 400, msg);
    }
    return true;
  }

  // POST /api/swarm/tasks/:taskId/(claim|renew|complete)
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'swarm' &&
    segments[2] === 'tasks'
  ) {
    assertMasterPrincipal(req, `POST /api/swarm/tasks/:id/${segments[4]}`);
    if (!ctx.geneCatalog.isEnabled('swarm_readonly')) {
      throw new HttpRequestError(403, 'Capability disabled: swarm_readonly');
    }
    const taskId = segments[3];
    const op = segments[4];
    const body = await readJsonBody(req);
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    if (!workerId) {
      throw new HttpRequestError(400, 'workerId is required');
    }

    if (op === 'claim') {
      const result = ctx.swarmCoordinator.claimTask({
        taskId,
        workerId,
        leaseMs: typeof body.leaseMs === 'number' ? body.leaseMs : undefined,
        nowMs: typeof body.nowMs === 'number' ? body.nowMs : undefined,
      });
      sendJson(res, result.claimed ? 200 : 409, result);
      return true;
    }

    if (op === 'renew') {
      const expectedVersion = Number(body.expectedVersion);
      if (!Number.isInteger(expectedVersion)) {
        throw new HttpRequestError(400, 'expectedVersion integer is required');
      }
      const result = ctx.swarmCoordinator.renewTaskLease({
        taskId,
        workerId,
        expectedVersion,
        leaseMs: typeof body.leaseMs === 'number' ? body.leaseMs : undefined,
        nextStatus:
          body.nextStatus === 'claimed' || body.nextStatus === 'running'
            ? body.nextStatus
            : undefined,
        nowMs: typeof body.nowMs === 'number' ? body.nowMs : undefined,
      });
      sendJson(res, result.ok ? 200 : 409, result);
      return true;
    }

    if (op === 'complete') {
      const expectedVersion = Number(body.expectedVersion);
      if (!Number.isInteger(expectedVersion)) {
        throw new HttpRequestError(400, 'expectedVersion integer is required');
      }
      const status =
        body.status === 'failed' || body.status === 'cancelled' || body.status === 'timed_out'
          ? body.status
          : 'completed';
      const result = ctx.swarmCoordinator.completeTask({
        taskId,
        workerId,
        expectedVersion,
        status,
        turnsUsed: typeof body.turnsUsed === 'number' ? body.turnsUsed : undefined,
        spentMicroUsd: typeof body.spentMicroUsd === 'number' ? body.spentMicroUsd : undefined,
        result:
          body.result && typeof body.result === 'object'
            ? (body.result as {
                conclusion: string;
                sources: string[];
                costMicroUsd: number;
                openQuestions: string[];
                candidatePatchIds: string[];
              })
            : undefined,
        errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage : null,
        nowMs: typeof body.nowMs === 'number' ? body.nowMs : undefined,
      });
      sendJson(res, result.ok ? 200 : 409, result);
      return true;
    }
  }

  // POST /api/swarm/patches/:patchId/(apply|reject)
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'swarm' &&
    segments[2] === 'patches'
  ) {
    const principal = assertMasterPrincipal(req, `POST /api/swarm/patches/:id/${segments[4]}`);
    if (!ctx.geneCatalog.isEnabled('swarm_readonly')) {
      throw new HttpRequestError(403, 'Capability disabled: swarm_readonly');
    }
    const patchId = segments[3];
    const op = segments[4];
    if (op === 'apply') {
      const patch = ctx.db.getSwarmCandidatePatch(patchId);
      if (!patch) {
        throw new HttpRequestError(404, `Candidate patch not found: ${patchId}`);
      }
      const workspaceDir = ctx.resolveWorkspaceDir(patch.session_id);
      try {
        const result = await ctx.swarmCoordinator.applyCandidatePatch({
          patchId,
          actorId: principal.actorId,
          workspaceDir,
        });
        sendJson(res, result.ok ? 200 : 403, result);
      } catch (err) {
        throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
      }
      return true;
    }
    if (op === 'reject') {
      try {
        const patch = ctx.swarmCoordinator.rejectCandidatePatch(patchId);
        sendJson(res, 200, { patch });
      } catch (err) {
        throw new HttpRequestError(404, err instanceof Error ? err.message : String(err));
      }
      return true;
    }
  }

  // GET /api/swarm/:id & POST /api/swarm/:id/cancel
  if (segments.length >= 3 && segments[1] === 'swarm') {
    const swarmId = segments[2];
    if (method === 'GET' && segments.length === 3) {
      const view = ctx.swarmCoordinator.getSwarmView(swarmId);
      if (!view) {
        throw new HttpRequestError(404, `Swarm not found: ${swarmId}`);
      }
      sendJson(res, 200, view);
      return true;
    }
    if (method === 'POST' && segments.length === 4 && segments[3] === 'cancel') {
      assertMasterPrincipal(req, 'POST /api/swarm/:id/cancel');
      const body = await readJsonBody(req);
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Cancelled by user';
      const view = await ctx.swarmCoordinator.cancelSwarm(swarmId, reason);
      if (!view) {
        throw new HttpRequestError(404, `Swarm not found: ${swarmId}`);
      }
      sendJson(res, 200, view);
      return true;
    }
  }

  // =========================================================================
  // 2. Controlled Isolated Browser & Freefall Streaming DSL (/api/browser/*)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/browser/capabilities') {
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('controlled_browser'),
      ...ctx.browserManager.getAdapterCapabilities(),
    });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/browser/mcp-config') {
    assertMasterPrincipal(req, 'PUT /api/browser/mcp-config');
    if (!ctx.geneCatalog.isEnabled('controlled_browser')) {
      throw new HttpRequestError(403, 'Capability disabled: controlled_browser');
    }
    const body = await readJsonBody(req);
    try {
      const cfg = ctx.browserManager.configureMcpAdapter({
        enabled: body.enabled !== false,
        serverId: typeof body.serverId === 'string' ? body.serverId.trim() : '',
        pinnedVersion: typeof body.pinnedVersion === 'string' ? body.pinnedVersion.trim() : '',
        pinnedSha256: typeof body.pinnedSha256 === 'string' ? body.pinnedSha256.trim() : undefined,
        isolated: body.isolated === true,
      });
      sendJson(res, 200, { config: cfg });
    } catch (err) {
      throw new HttpRequestError(400, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/browser/sessions') {
    const sessionId = url.searchParams.get('sessionId') || undefined;
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('controlled_browser'),
      sessions: ctx.browserManager.listSessions(sessionId),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/browser/sessions') {
    const principal = assertMasterPrincipal(req, 'POST /api/browser/sessions');
    if (!ctx.geneCatalog.isEnabled('controlled_browser')) {
      throw new HttpRequestError(403, 'Capability disabled: controlled_browser');
    }
    const body = await readJsonBody(req);
    const targetUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!targetUrl) {
      throw new HttpRequestError(400, 'url is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const session = ctx.db.getSession(sessionId);
    const spaceId = session?.space_id || 'default-space';
    const workspaceDir = ctx.resolveWorkspaceDir(sessionId);

    const startRes = await ctx.browserManager.startSession({
      sessionId,
      spaceId,
      actorId: principal.actorId,
      workspaceDir,
      url: targetUrl,
      allowedOrigins: Array.isArray(body.allowedOrigins) ? body.allowedOrigins.map(String) : undefined,
      authorizedActions: Array.isArray(body.authorizedActions)
        ? (body.authorizedActions.map(String) as BrowserActionKind[])
        : undefined,
      viewport:
        body.viewport && typeof body.viewport === 'object'
          ? {
              width: Number((body.viewport as Record<string, unknown>).width ?? 1280),
              height: Number((body.viewport as Record<string, unknown>).height ?? 800),
            }
          : undefined,
    });

    if (!startRes.ok) {
      const status = startRes.code === 'ORIGIN_BLOCKED' ? 403 : 503;
      sendJson(res, status, startRes);
      return true;
    }

    sendJson(res, 201, startRes);
    return true;
  }

  // /api/browser/sessions/:id/...
  if (segments.length >= 4 && segments[1] === 'browser' && segments[2] === 'sessions') {
    const browserSessionId = segments[3];
    const subAction = segments[4];

    if (method === 'GET' && segments.length === 4) {
      const view = ctx.browserManager.getSessionView(browserSessionId);
      if (!view) {
        throw new HttpRequestError(404, `Browser session not found: ${browserSessionId}`);
      }
      sendJson(res, 200, {
        session: view,
        blockedRequests: ctx.browserManager.getBlockedRequests(browserSessionId),
      });
      return true;
    }

    if (method === 'DELETE' && segments.length === 4) {
      assertMasterPrincipal(req, 'DELETE /api/browser/sessions/:id');
      const closed = await ctx.browserManager.closeSession(browserSessionId);
      if (!closed) {
        throw new HttpRequestError(404, `Browser session not found: ${browserSessionId}`);
      }
      sendJson(res, 200, { closed: true });
      return true;
    }

    if (method === 'GET' && subAction === 'evidence') {
      const evidence = ctx.db.listBrowserEvidence(browserSessionId, 50);
      sendJson(res, 200, { evidence });
      return true;
    }

    if (method === 'POST' && subAction) {
      const principal = assertMasterPrincipal(req, `POST /api/browser/sessions/:id/${subAction}`);
      if (!ctx.geneCatalog.isEnabled('controlled_browser')) {
        throw new HttpRequestError(403, 'Capability disabled: controlled_browser');
      }
      const body = await readJsonBody(req);

      if (subAction === 'inspect') {
        const snapshot = await ctx.browserManager.inspectPage(browserSessionId);
        sendJson(res, 200, {
          snapshot,
          session: ctx.browserManager.getSessionView(browserSessionId),
        });
        return true;
      }

      if (subAction === 'pick') {
        const result = await ctx.browserManager.pickElement(browserSessionId, {
          refId: typeof body.refId === 'string' ? body.refId : undefined,
          role: typeof body.role === 'string' ? body.role : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
          x: typeof body.x === 'number' ? body.x : undefined,
          y: typeof body.y === 'number' ? body.y : undefined,
        });
        sendJson(res, result.ok ? 200 : result.code === 'AMBIGUOUS_ELEMENT_REF' ? 409 : 400, result);
        return true;
      }

      if (subAction === 'action') {
        const result = await ctx.browserManager.executeAction(browserSessionId, {
          action: typeof body.action === 'string' ? body.action : '',
          url: typeof body.url === 'string' ? body.url : undefined,
          refId: typeof body.refId === 'string' ? body.refId : undefined,
          role: typeof body.role === 'string' ? body.role : undefined,
          name: typeof body.name === 'string' ? body.name : undefined,
          text: typeof body.text === 'string' ? body.text : undefined,
          key: typeof body.key === 'string' ? body.key : undefined,
          direction:
            body.direction === 'up' ||
            body.direction === 'down' ||
            body.direction === 'left' ||
            body.direction === 'right'
              ? body.direction
              : undefined,
          pixels: typeof body.pixels === 'number' ? body.pixels : undefined,
          tabId: typeof body.tabId === 'string' ? body.tabId : undefined,
          frameId: typeof body.frameId === 'string' ? body.frameId : undefined,
          docVersion: typeof body.docVersion === 'number' ? body.docVersion : undefined,
          useFastDecisionModel: body.useFastDecisionModel === true,
        });
        const status = result.ok
          ? 200
          : result.code === 'ACTION_FORBIDDEN' ||
              result.code === 'ACTION_NOT_AUTHORIZED' ||
              result.code === 'ORIGIN_BLOCKED'
            ? 403
            : result.code === 'AWAITING_SUBMIT_APPROVAL' ||
                result.code === 'CREDENTIAL_TAKEOVER_REQUIRED'
              ? 202
              : 409;
        sendJson(res, status, {
          ...result,
          session: ctx.browserManager.getSessionView(browserSessionId),
        });
        return true;
      }

      if (subAction === 'resume-submit') {
        const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
        if (!approvalId) {
          throw new HttpRequestError(400, 'approvalId is required');
        }
        const result = await ctx.browserManager.resumeApprovedSubmit(browserSessionId, approvalId);
        sendJson(res, result.ok ? 200 : 403, {
          ...result,
          session: ctx.browserManager.getSessionView(browserSessionId),
        });
        return true;
      }

      if (subAction === 'stream-dsl') {
        const result = await ctx.browserManager.executeStreamingDsl(browserSessionId, {
          prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
          modelRole:
            body.modelRole === 'chat' ||
            body.modelRole === 'executor' ||
            body.modelRole === 'fastDecision'
              ? (body.modelRole as Extract<ModelRole, 'chat' | 'executor' | 'fastDecision'>)
              : undefined,
          dslLines: Array.isArray(body.dslLines) ? body.dslLines.map(String) : undefined,
          chunkDelayMs: typeof body.chunkDelayMs === 'number' ? body.chunkDelayMs : undefined,
          useFastDecisionModel: body.useFastDecisionModel === true,
          refreshRefsBetweenLines: body.refreshRefsBetweenLines === true,
        });
        sendJson(res, 200, {
          ...result,
          session: ctx.browserManager.getSessionView(browserSessionId),
        });
        return true;
      }

      if (subAction === 'takeover') {
        const reason =
          body.reason === 'human_input_detected' || body.reason === 'credential_input'
            ? body.reason
            : 'manual';
        const session = ctx.browserManager.triggerHumanTakeover(browserSessionId, reason);
        sendJson(res, 200, { session });
        return true;
      }

      if (subAction === 'human-input') {
        const kind =
          body.kind === 'keydown' || body.kind === 'type' ? body.kind : 'click';
        const session = ctx.browserManager.notifyHumanInput(browserSessionId, {
          kind,
          isCredentialField: body.isCredentialField === true,
        });
        sendJson(res, 200, { session });
        return true;
      }

      if (subAction === 'handback') {
        const out = await ctx.browserManager.handbackControl(browserSessionId);
        sendJson(res, 200, out);
        return true;
      }

      if (subAction === 'emergency-stop') {
        const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'double_esc';
        const session = ctx.browserManager.emergencyStop(browserSessionId, reason);
        sendJson(res, 200, { session });
        return true;
      }

      if (subAction === 'apply-edit') {
        const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
        const content = typeof body.content === 'string' ? body.content : '';
        const confirmed = body.confirmed === true;
        const result = await ctx.browserManager.applyConfirmedWorkspaceEdit({
          browserSessionId,
          filePath,
          content,
          confirmed,
          actorId: principal.actorId,
        });
        sendJson(res, result.ok ? 200 : 403, result);
        return true;
      }
    }
  }

  return false;
}
