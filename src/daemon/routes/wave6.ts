import type { IncomingMessage, ServerResponse } from 'node:http';
import { LocalModelLifecycleError } from '../../providers/local-model-lifecycle.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleWave6Routes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // =========================================================================
  // 1. Repo Symbol Map (/api/repo-map, Pack 12)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/repo-map') {
    assertMasterPrincipal(req, 'GET /api/repo-map');
    if (!ctx.geneCatalog.isEnabled('repo_map')) {
      throw new HttpRequestError(403, 'Capability disabled: repo_map');
    }
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const query = url.searchParams.get('query') || undefined;
    const rawBudget = Number(url.searchParams.get('tokenBudget') ?? '1200');
    const rawMax = Number(url.searchParams.get('maxSymbols') ?? '60');
    const forceFallback = url.searchParams.get('forceFallback') === 'true';
    const workspaceDir = ctx.resolveWorkspaceDir(sessionId);

    const map = await ctx.repoMapService.buildRepoMap({
      workspaceDir,
      query,
      tokenBudget: Number.isFinite(rawBudget) ? rawBudget : 1200,
      maxSymbols: Number.isFinite(rawMax) ? rawMax : 60,
      forceFallback,
    });
    sendJson(res, 200, map);
    return true;
  }

  if (method === 'POST' && pathname === '/api/repo-map/query') {
    assertMasterPrincipal(req, 'POST /api/repo-map/query');
    if (!ctx.geneCatalog.isEnabled('repo_map')) {
      throw new HttpRequestError(403, 'Capability disabled: repo_map');
    }
    const body = await readJsonBody(req);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? body.workspaceDir.trim()
        : ctx.resolveWorkspaceDir(sessionId);

    const unsavedOverlays =
      body.unsavedOverlays && typeof body.unsavedOverlays === 'object' && !Array.isArray(body.unsavedOverlays)
        ? (body.unsavedOverlays as Record<string, string>)
        : undefined;

    const map = await ctx.repoMapService.buildRepoMap({
      workspaceDir,
      query: typeof body.query === 'string' ? body.query : undefined,
      focusFiles: Array.isArray(body.focusFiles) ? body.focusFiles.map(String) : undefined,
      tokenBudget: typeof body.tokenBudget === 'number' ? body.tokenBudget : undefined,
      maxSymbols: typeof body.maxSymbols === 'number' ? body.maxSymbols : undefined,
      unsavedOverlays,
      forceFallback: body.forceFallback === true,
    });
    sendJson(res, 200, map);
    return true;
  }

  // =========================================================================
  // 2. Local Model Residency & Idle TTL (/api/gateways/local-models/*, Pack 22)
  // =========================================================================

  if (segments.length >= 4 && segments[1] === 'gateways' && segments[2] === 'local-models') {
    const op = segments[3];
    try {
      if (method === 'GET' && op === 'status') {
        assertMasterPrincipal(req, 'GET /api/gateways/local-models/status');
        const status = await ctx.localModelLifecycle.getStatus();
        sendJson(res, 200, status);
        return true;
      }

      if (method === 'POST' && op === 'load') {
        assertMasterPrincipal(req, 'POST /api/gateways/local-models/load');
        const body = await readJsonBody(req);
        const gatewayId = typeof body.gatewayId === 'string' ? body.gatewayId.trim() : '';
        const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
        if (!gatewayId || !modelId) {
          throw new HttpRequestError(400, 'gatewayId and modelId are required');
        }
        const result = await ctx.localModelLifecycle.ensureModelLoaded({
          gatewayId,
          modelId,
          ttlSeconds: typeof body.ttlSeconds === 'number' ? body.ttlSeconds : undefined,
          nowMs: typeof body.nowMs === 'number' ? body.nowMs : undefined,
        });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && op === 'ttl') {
        assertMasterPrincipal(req, 'POST /api/gateways/local-models/ttl');
        const body = await readJsonBody(req);
        const gatewayId = typeof body.gatewayId === 'string' ? body.gatewayId.trim() : '';
        const ttlSeconds = Number(body.ttlSeconds);
        if (!gatewayId || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
          throw new HttpRequestError(400, 'gatewayId and positive ttlSeconds are required');
        }
        const result = ctx.localModelLifecycle.updateTtl({
          gatewayId,
          modelId: typeof body.modelId === 'string' && body.modelId.trim() ? body.modelId.trim() : undefined,
          ttlSeconds,
          nowMs: typeof body.nowMs === 'number' ? body.nowMs : undefined,
        });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && op === 'evict') {
        assertMasterPrincipal(req, 'POST /api/gateways/local-models/evict');
        const body = await readJsonBody(req);
        const gatewayId = typeof body.gatewayId === 'string' ? body.gatewayId.trim() : '';
        const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
        if (!gatewayId || !modelId) {
          throw new HttpRequestError(400, 'gatewayId and modelId are required');
        }
        const result = await ctx.localModelLifecycle.evictOwnedModel({ gatewayId, modelId });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && op === 'sweep') {
        assertMasterPrincipal(req, 'POST /api/gateways/local-models/sweep');
        const body = await readJsonBody(req);
        const nowMs = typeof body.nowMs === 'number' ? body.nowMs : Date.now();
        const result = await ctx.localModelLifecycle.sweepExpiredOwnedModels(nowMs);
        sendJson(res, 200, result);
        return true;
      }
    } catch (err) {
      if (err instanceof LocalModelLifecycleError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  return false;
}
