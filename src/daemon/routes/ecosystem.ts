import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { AcpWorkerInfo, McpTransport } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleEcosystemRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // --- External MCP Servers (0 initial cold-start tokens) ---

  // GET /api/mcp/servers
  if (method === 'GET' && pathname === '/api/mcp/servers') {
    sendJson(res, 200, { servers: ctx.mcpClient.listServers() });
    return true;
  }

  // POST /api/mcp/servers
  if (method === 'POST' && pathname === '/api/mcp/servers') {
    const principal = assertMasterPrincipal(req, 'mcp.upsert');
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const transport: McpTransport = body.transport === 'http' ? 'http' : 'stdio';
    if (!name) {
      throw new HttpRequestError(400, 'MCP server name is required');
    }
    const envObj =
      body.env && typeof body.env === 'object' && !Array.isArray(body.env)
        ? Object.fromEntries(
            Object.entries(body.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          )
        : undefined;
    const headersObj =
      body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
        ? Object.fromEntries(
            Object.entries(body.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          )
        : undefined;

    let server = await ctx.mcpClient.upsertServer({
      ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
      name,
      transport,
      ...(typeof body.command === 'string' ? { command: body.command } : {}),
      ...(Array.isArray(body.args) ? { args: body.args.map(String) } : {}),
      ...(envObj ? { env: envObj } : {}),
      ...(typeof body.url === 'string' ? { url: body.url } : {}),
      ...(headersObj ? { headers: headersObj } : {}),
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    });

    if (body.connect === true) {
      server = await ctx.mcpClient.connectServer(server.id, {
        actorId: principal.actorId,
        explicitMasterConnect: true,
      });
    }
    sendJson(res, 201, server);
    return true;
  }

  // POST /api/mcp/servers/:id/connect
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'mcp' &&
    segments[2] === 'servers' &&
    segments[4] === 'connect'
  ) {
    const principal = assertMasterPrincipal(req, 'mcp.connect');
    const serverId = segments[3];
    const connected = await ctx.mcpClient.connectServer(serverId, {
      actorId: principal.actorId,
      explicitMasterConnect: true,
    });
    sendJson(res, 200, connected);
    return true;
  }

  // POST /api/mcp/servers/:id/disconnect
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'mcp' &&
    segments[2] === 'servers' &&
    segments[4] === 'disconnect'
  ) {
    const serverId = segments[3];
    const updated = await ctx.mcpClient.disconnectServer(serverId);
    if (!updated) {
      throw new HttpRequestError(404, `MCP server not found: ${serverId}`);
    }
    sendJson(res, 200, updated);
    return true;
  }

  // DELETE /api/mcp/servers/:id
  if (
    method === 'DELETE' &&
    segments.length === 4 &&
    segments[1] === 'mcp' &&
    segments[2] === 'servers'
  ) {
    const serverId = segments[3];
    const removed = await ctx.mcpClient.removeServer(serverId);
    sendJson(res, 200, { removed });
    return true;
  }

  // --- ACP External CLI Workers ---

  // GET /api/acp/workers
  if (method === 'GET' && pathname === '/api/acp/workers') {
    sendJson(res, 200, { workers: ctx.acpManager.listWorkers() });
    return true;
  }

  // POST /api/acp/workers
  if (method === 'POST' && pathname === '/api/acp/workers') {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const command = typeof body.command === 'string' ? body.command.trim() : '';
    if (!name || !command) {
      throw new HttpRequestError(400, 'Both name and command are required');
    }
    const worker = ctx.acpManager.registerWorker({
      ...(typeof body.id === 'string' && body.id.trim() ? { id: body.id.trim() } : {}),
      name,
      ...(typeof body.provider === 'string' && body.provider.trim()
        ? { provider: body.provider.trim() as AcpWorkerInfo['provider'] }
        : {}),
      command,
      ...(Array.isArray(body.args) ? { args: body.args.map((a) => String(a)) } : {}),
    });
    sendJson(res, 201, worker);
    return true;
  }

  // POST /api/acp/workers/detect
  if (method === 'POST' && pathname === '/api/acp/workers/detect') {
    const workers = await ctx.acpManager.detectWorkers();
    sendJson(res, 200, { workers });
    return true;
  }

  // DELETE /api/acp/workers/:id
  if (
    method === 'DELETE' &&
    segments.length === 4 &&
    segments[1] === 'acp' &&
    segments[2] === 'workers'
  ) {
    const workerId = segments[3];
    sendJson(res, 200, { removed: ctx.acpManager.removeWorker(workerId) });
    return true;
  }

  // POST /api/acp/workers/:id/prompt
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'acp' &&
    segments[2] === 'workers' &&
    segments[4] === 'prompt'
  ) {
    if (!ctx.geneCatalog.isEnabled('acp_workers')) {
      throw new HttpRequestError(403, 'Capability disabled: acp_workers');
    }
    const workerId = segments[3];
    const body = await readJsonBody(req);
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!prompt.trim()) {
      throw new HttpRequestError(400, 'prompt is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : typeof body.cwd === 'string' && body.cwd.trim()
          ? path.resolve(body.cwd.trim())
          : ctx.resolveWorkspaceDir(sessionId);
    const timeoutMs =
      typeof body.timeoutMs === 'number' && body.timeoutMs > 0 ? body.timeoutMs : undefined;

    const startedAt = Date.now();
    const result = await ctx.acpManager.promptWorker(workerId, prompt, {
      sessionId,
      workspaceDir,
      timeoutMs,
    });
    sendJson(res, 200, {
      ok: true,
      workerId: result.workerId,
      sessionId: result.sessionId,
      output: result.output,
      notifications: result.notifications,
      latencyMs: Math.max(1, Date.now() - startedAt),
    });
    return true;
  }

  // --- On-Demand LSP Diagnostics ---

  // GET /api/lsp/status
  if (method === 'GET' && pathname === '/api/lsp/status') {
    sendJson(res, 200, ctx.lspManager.getStatus());
    return true;
  }

  // POST /api/lsp/diagnose
  if (method === 'POST' && pathname === '/api/lsp/diagnose') {
    if (!ctx.geneCatalog.isEnabled('lsp_ondemand')) {
      throw new HttpRequestError(403, 'Capability disabled: lsp_ondemand');
    }
    const body = await readJsonBody(req);
    const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    if (!filePath) {
      throw new HttpRequestError(400, 'filePath is required');
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const workspaceDir =
      typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
        ? path.resolve(body.workspaceDir.trim())
        : ctx.resolveWorkspaceDir(sessionId);

    const diagResult = await ctx.lspManager.diagnose(filePath, workspaceDir);
    sendJson(res, 200, diagResult);
    return true;
  }

  // POST /api/lsp/sleep
  if (method === 'POST' && pathname === '/api/lsp/sleep') {
    const status = await ctx.lspManager.sleep();
    sendJson(res, 200, status);
    return true;
  }

  // --- Local Chunked RAG ---

  // GET /api/rag/status
  if (method === 'GET' && pathname === '/api/rag/status') {
    sendJson(res, 200, ctx.ragEngine.getStatus());
    return true;
  }

  // POST /api/rag/index
  if (method === 'POST' && pathname === '/api/rag/index') {
    if (!ctx.geneCatalog.isEnabled('local_rag')) {
      throw new HttpRequestError(403, 'Capability disabled: local_rag');
    }
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;
    const dirPath =
      typeof body.dirPath === 'string' && body.dirPath.trim()
        ? path.resolve(body.dirPath.trim())
        : typeof body.workspaceDir === 'string' && body.workspaceDir.trim()
          ? path.resolve(body.workspaceDir.trim())
          : ctx.resolveWorkspaceDir(sessionId);
    const maxFiles =
      typeof body.maxFiles === 'number' && body.maxFiles > 0 ? body.maxFiles : undefined;
    const extensions = Array.isArray(body.extensions)
      ? body.extensions.filter((e): e is string => typeof e === 'string')
      : undefined;
    const embeddingBaseUrl =
      typeof body.embeddingBaseUrl === 'string' ? body.embeddingBaseUrl : undefined;
    const embeddingApiKey =
      typeof body.embeddingApiKey === 'string' ? body.embeddingApiKey : undefined;
    const embeddingModel =
      typeof body.embeddingModel === 'string' ? body.embeddingModel : undefined;

    const status = await ctx.ragEngine.indexDirectory(dirPath, {
      maxFiles,
      extensions,
      embeddingBaseUrl,
      embeddingApiKey,
      embeddingModel,
    });
    sendJson(res, 200, status);
    return true;
  }

  // POST /api/rag/query
  if (method === 'POST' && pathname === '/api/rag/query') {
    if (!ctx.geneCatalog.isEnabled('local_rag')) {
      throw new HttpRequestError(403, 'Capability disabled: local_rag');
    }
    const body = await readJsonBody(req);
    const query = typeof body.query === 'string' ? body.query : '';
    if (!query.trim()) {
      throw new HttpRequestError(400, 'query is required');
    }
    const topK = typeof body.topK === 'number' && body.topK > 0 ? body.topK : 5;
    sendJson(res, 200, await ctx.ragEngine.queryAsync(query, topK));
    return true;
  }

  // GET /api/rag/chunks
  if (method === 'GET' && pathname === '/api/rag/chunks') {
    const rawLimit = Number(url.searchParams.get('limit') ?? '50');
    const rawOffset = Number(url.searchParams.get('offset') ?? '0');
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    sendJson(res, 200, {
      chunks: ctx.ragEngine.listChunks(limit, offset),
      total: ctx.ragEngine.getStatus().chunksCount,
    });
    return true;
  }

  // POST /api/rag/sleep
  if (method === 'POST' && pathname === '/api/rag/sleep') {
    sendJson(res, 200, ctx.ragEngine.sleep());
    return true;
  }

  return false;
}
