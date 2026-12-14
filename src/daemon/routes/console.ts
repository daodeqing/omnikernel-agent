import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PermissionMode } from '../../types.js';
import {
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

export function isLoopbackClient(req: IncomingMessage): boolean {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    const firstIp = forwarded.split(',')[0]?.trim() || '';
    if (firstIp !== '127.0.0.1' && firstIp !== '::1' && firstIp !== '::ffff:127.0.0.1') {
      return false;
    }
  }
  const remote = req.socket?.remoteAddress || '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

export function assertWorkspaceConsoleAllowed(
  req: IncomingMessage,
  permissionMode: PermissionMode | undefined,
): void {
  if (!isLoopbackClient(req)) {
    throw new HttpRequestError(
      403,
      'Workspace Console is disabled for remote/LAN clients (loopback 127.0.0.1 only).',
    );
  }
  if (permissionMode === 'readonly') {
    throw new HttpRequestError(
      403,
      'Workspace Console is disabled while permission mode is set to readonly.',
    );
  }
}

export async function handleConsoleRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // GET /api/console/sessions?sessionId=...
  if (method === 'GET' && pathname === '/api/console/sessions') {
    const sessionId = url.searchParams.get('sessionId')?.trim() || undefined;
    sendJson(res, 200, {
      sessions: ctx.workspaceConsole.list(sessionId),
      loopbackOnly: true,
      mode: 'streaming-shell',
    });
    return true;
  }

  // POST /api/console/sessions
  if (method === 'POST' && pathname === '/api/console/sessions') {
    const body = await readJsonBody(req);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      throw new HttpRequestError(400, 'sessionId is required');
    }
    const sess = ctx.db.getSession(sessionId);
    if (!sess) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    assertWorkspaceConsoleAllowed(req, sess.permission_mode);

    const cwd = ctx.resolveWorkspaceDir(sessionId);
    const initialCommand = typeof body.initialCommand === 'string' ? body.initialCommand : undefined;
    const created = ctx.workspaceConsole.spawnSession({
      sessionId,
      cwd,
      initialCommand,
    });
    sendJson(res, 201, created);
    return true;
  }

  // POST /api/console/sessions/:id/write
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'console' &&
    segments[2] === 'sessions' &&
    segments[4] === 'write'
  ) {
    const consoleId = segments[3];
    const ownerSessionId = ctx.workspaceConsole.getOwnerSessionId(consoleId);
    if (!ownerSessionId) {
      throw new HttpRequestError(404, `Workspace console not found: ${consoleId}`);
    }
    const ownerSess = ctx.db.getSession(ownerSessionId);
    assertWorkspaceConsoleAllowed(req, ownerSess?.permission_mode);

    const body = await readJsonBody(req);
    const data = typeof body.data === 'string' ? body.data : '';
    if (!data) {
      throw new HttpRequestError(400, 'data is required');
    }
    const ok = ctx.workspaceConsole.write(consoleId, data);
    if (!ok) {
      throw new HttpRequestError(409, 'Workspace console process is no longer running');
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // GET /api/console/sessions/:id/errors
  if (
    method === 'GET' &&
    segments.length === 5 &&
    segments[1] === 'console' &&
    segments[2] === 'sessions' &&
    segments[4] === 'errors'
  ) {
    const consoleId = segments[3];
    const info = ctx.workspaceConsole.getInfo(consoleId);
    if (!info) {
      throw new HttpRequestError(404, `Workspace console not found: ${consoleId}`);
    }
    sendJson(res, 200, {
      consoleId,
      errorSnippet: ctx.workspaceConsole.getLastErrorSnippet(consoleId),
      detectedUrls: info.detectedUrls,
    });
    return true;
  }

  // DELETE /api/console/sessions/:id
  if (
    method === 'DELETE' &&
    segments.length === 4 &&
    segments[1] === 'console' &&
    segments[2] === 'sessions'
  ) {
    const consoleId = segments[3];
    if (!isLoopbackClient(req)) {
      throw new HttpRequestError(
        403,
        'Workspace Console is disabled for remote/LAN clients (loopback 127.0.0.1 only).',
      );
    }
    const removed = ctx.workspaceConsole.kill(consoleId, true);
    sendJson(res, 200, { removed });
    return true;
  }

  return false;
}
