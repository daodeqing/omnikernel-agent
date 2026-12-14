import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpTransport } from '../../types.js';
import {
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
  _url: URL,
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
      server = await ctx.mcpClient.connectServer(server.id);
    }
    sendJson(res, 201, server);
    return true;
  }

  // GET /api/mcp/export
  if (method === 'GET' && pathname === '/api/mcp/export') {
    sendJson(res, 200, ctx.mcpClient.exportMcpJson());
    return true;
  }

  // PUT /api/mcp/servers/:id
  if (
    method === 'PUT' &&
    segments.length === 4 &&
    segments[1] === 'mcp' &&
    segments[2] === 'servers'
  ) {
    const serverId = segments[3];
    const existing = ctx.mcpClient.getServer(serverId);
    if (!existing) {
      throw new HttpRequestError(404, `MCP server not found: ${serverId}`);
    }
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name;
    const transport: McpTransport =
      body.transport === 'http' || body.transport === 'stdio' ? body.transport : existing.transport;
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

    let updated = await ctx.mcpClient.upsertServer({
      id: serverId,
      name,
      transport,
      ...(typeof body.command === 'string' ? { command: body.command } : {}),
      ...(Array.isArray(body.args) ? { args: body.args.map(String) } : {}),
      ...(envObj ? { env: envObj } : {}),
      ...(typeof body.url === 'string' ? { url: body.url } : {}),
      ...(headersObj ? { headers: headersObj } : {}),
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : { enabled: existing.enabled }),
    });
    if (body.connect === true) {
      updated = await ctx.mcpClient.connectServer(updated.id);
    }
    sendJson(res, 200, updated);
    return true;
  }

  // POST /api/mcp/servers/:id/call
  if (
    method === 'POST' &&
    segments.length === 5 &&
    segments[1] === 'mcp' &&
    segments[2] === 'servers' &&
    segments[4] === 'call'
  ) {
    const serverId = segments[3];
    const body = await readJsonBody(req);
    const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
    if (!toolName) {
      throw new HttpRequestError(400, 'toolName is required');
    }
    const rawArgs =
      body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {};
    const callRes = await ctx.mcpClient.testCallTool(serverId, toolName, rawArgs);
    sendJson(res, callRes.ok ? 200 : 400, callRes);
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
    const serverId = segments[3];
    const connected = await ctx.mcpClient.connectServer(serverId);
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

  return false;
}
