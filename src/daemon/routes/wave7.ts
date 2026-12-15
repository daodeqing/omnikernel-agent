import type { IncomingMessage, ServerResponse } from 'node:http';
import { A2aBridgeError } from '../../ecosystem/a2a-bridge.js';
import { ImBridgeError } from '../../ecosystem/im-bridge.js';
import type { ImInboxDraftStatus, ImPlatform } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  getRequestPrincipal,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';
import { McpAppSandboxError } from './sandbox.js';

export async function handleWave7Routes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // =========================================================================
  // 1. IM External Task Entry (/api/im/*, Pack 28)
  // =========================================================================
  if (segments.length >= 2 && segments[1] === 'im') {
    try {
      if (method === 'GET' && pathname === '/api/im/status') {
        const principal = getRequestPrincipal(req);
        if (principal.role === 'mobile_pairing') {
          throw new HttpRequestError(403, 'Forbidden: mobile pairing credential cannot access /api/im/status');
        }
        sendJson(res, 200, ctx.imBridge.getStatus());
        return true;
      }

      if (method === 'GET' && pathname === '/api/im/channels') {
        assertMasterPrincipal(req, 'GET /api/im/channels');
        sendJson(res, 200, {
          enabled: ctx.imBridge.isEnabled(),
          channels: ctx.imBridge.listChannels(),
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/im/channels') {
        assertMasterPrincipal(req, 'POST /api/im/channels');
        const body = await readJsonBody(req);
        const channel = ctx.imBridge.createChannel({
          name: typeof body.name === 'string' ? body.name : '',
          platform: (typeof body.platform === 'string' ? body.platform : 'webhook') as ImPlatform,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
          config:
            body.config && typeof body.config === 'object' && !Array.isArray(body.config)
              ? (body.config as Record<string, unknown>)
              : undefined,
        });
        sendJson(res, 201, { channel });
        return true;
      }

      if (segments.length >= 4 && segments[2] === 'channels') {
        const channelId = segments[3];

        if (method === 'PATCH' && segments.length === 4) {
          assertMasterPrincipal(req, 'PATCH /api/im/channels/:id');
          const body = await readJsonBody(req);
          const channel = ctx.imBridge.updateChannel(channelId, {
            name: typeof body.name === 'string' ? body.name : undefined,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            config:
              body.config && typeof body.config === 'object' && !Array.isArray(body.config)
                ? (body.config as Record<string, unknown>)
                : undefined,
          });
          sendJson(res, 200, { channel });
          return true;
        }

        if (method === 'DELETE' && segments.length === 4) {
          assertMasterPrincipal(req, 'DELETE /api/im/channels/:id');
          const out = ctx.imBridge.deleteChannel(channelId);
          sendJson(res, 200, out);
          return true;
        }

        if (method === 'POST' && segments.length === 5 && segments[4] === 'pairing-code') {
          assertMasterPrincipal(req, 'POST /api/im/channels/:id/pairing-code');
          const body = await readJsonBody(req);
          const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined;
          sendJson(res, 200, ctx.imBridge.regeneratePairingCode(channelId, ttlMs));
          return true;
        }

        if (method === 'POST' && segments.length === 5 && segments[4] === 'pair') {
          assertMasterPrincipal(req, 'POST /api/im/channels/:id/pair');
          const body = await readJsonBody(req);
          const paired = ctx.imBridge.pairSender(channelId, {
            pairingCode: typeof body.pairingCode === 'string' ? body.pairingCode : '',
            senderId: typeof body.senderId === 'string' ? body.senderId : '',
            displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
          });
          sendJson(res, 200, paired);
          return true;
        }

        if (method === 'POST' && segments.length === 5 && segments[4] === 'revoke') {
          assertMasterPrincipal(req, 'POST /api/im/channels/:id/revoke');
          const body = await readJsonBody(req);
          const senderId = typeof body.senderId === 'string' ? body.senderId : '';
          if (!senderId.trim()) {
            throw new HttpRequestError(400, 'senderId is required');
          }
          sendJson(res, 200, ctx.imBridge.revokeSender(channelId, senderId));
          return true;
        }

        if (method === 'POST' && segments.length === 5 && segments[4] === 'events') {
          const principal = getRequestPrincipal(req);
          if (principal.role === 'mobile_pairing') {
            throw new HttpRequestError(403, 'Forbidden: mobile pairing cannot post IM events');
          }
          const body = await readJsonBody(req);
          const out = ctx.imBridge.ingestEvent(channelId, {
            eventId: typeof body.eventId === 'string' ? body.eventId : '',
            senderId: typeof body.senderId === 'string' ? body.senderId : '',
            senderName: typeof body.senderName === 'string' ? body.senderName : undefined,
            text: typeof body.text === 'string' ? body.text : '',
            spaceId: typeof body.spaceId === 'string' ? body.spaceId : undefined,
            intent:
              body.intent === 'status' || body.intent === 'approve_action' ? body.intent : 'draft',
            simulateRegisterFailure: body.simulateRegisterFailure === true,
          });
          sendJson(res, 200, out);
          return true;
        }

        if (method === 'POST' && segments.length === 5 && segments[4] === 'poll') {
          assertMasterPrincipal(req, 'POST /api/im/channels/:id/poll');
          const body = await readJsonBody(req);
          const out = await ctx.imBridge.pollTelegramOnce(channelId, {
            simulateRegisterFailureEventId:
              typeof body.simulateRegisterFailureEventId === 'string'
                ? body.simulateRegisterFailureEventId
                : undefined,
          });
          sendJson(res, 200, out);
          return true;
        }
      }

      if (method === 'GET' && pathname === '/api/im/drafts') {
        assertMasterPrincipal(req, 'GET /api/im/drafts');
        const statusParam = url.searchParams.get('status') || undefined;
        const channelId = url.searchParams.get('channelId') || undefined;
        const drafts = ctx.imBridge.listDrafts({
          status: statusParam as ImInboxDraftStatus | undefined,
          channelId,
        });
        sendJson(res, 200, { enabled: ctx.imBridge.isEnabled(), drafts });
        return true;
      }

      if (segments.length >= 4 && segments[2] === 'drafts') {
        const draftId = segments[3];
        if (method === 'POST' && segments.length === 5 && segments[4] === 'review') {
          assertMasterPrincipal(req, 'POST /api/im/drafts/:id/review');
          const body = await readJsonBody(req);
          const decision = body.decision === 'rejected' ? 'rejected' : 'accepted';
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
          const draft = ctx.imBridge.updateDraftStatus(draftId, decision, sessionId);
          sendJson(res, 200, { draft });
          return true;
        }
        if (method === 'POST' && segments.length === 5 && segments[4] === 'preview-reply') {
          assertMasterPrincipal(req, 'POST /api/im/drafts/:id/preview-reply');
          const body = await readJsonBody(req);
          const replyText = typeof body.replyText === 'string' ? body.replyText : '';
          const draft = ctx.imBridge.previewReply(draftId, replyText);
          sendJson(res, 200, { draft });
          return true;
        }
        if (method === 'POST' && segments.length === 5 && segments[4] === 'send-reply') {
          assertMasterPrincipal(req, 'POST /api/im/drafts/:id/send-reply');
          const body = await readJsonBody(req);
          const out = await ctx.imBridge.sendReply(draftId, {
            confirmed: body.confirmed === true,
          });
          sendJson(res, 200, out);
          return true;
        }
      }
    } catch (err) {
      if (err instanceof ImBridgeError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  // =========================================================================
  // 2. A2A v1.0 Cross-Agent Bridge (/api/a2a/*, Pack 21)
  // =========================================================================
  if (segments.length >= 2 && segments[1] === 'a2a') {
    try {
      if (method === 'GET' && pathname === '/api/a2a/status') {
        assertMasterPrincipal(req, 'GET /api/a2a/status');
        sendJson(res, 200, ctx.a2aBridge.getStatus());
        return true;
      }

      if (method === 'GET' && pathname === '/api/a2a/endpoints') {
        assertMasterPrincipal(req, 'GET /api/a2a/endpoints');
        sendJson(res, 200, {
          enabled: ctx.a2aBridge.isEnabled(),
          endpoints: ctx.a2aBridge.listEndpoints(),
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/a2a/endpoints') {
        assertMasterPrincipal(req, 'POST /api/a2a/endpoints');
        const body = await readJsonBody(req);
        const endpoint = ctx.a2aBridge.upsertEndpoint({
          endpointId: typeof body.endpointId === 'string' ? body.endpointId : undefined,
          name: typeof body.name === 'string' ? body.name : '',
          baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : '',
          agentCardUrl: typeof body.agentCardUrl === 'string' ? body.agentCardUrl : undefined,
          authHeaderName: typeof body.authHeaderName === 'string' ? body.authHeaderName : undefined,
          authToken: typeof body.authToken === 'string' ? body.authToken : undefined,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
        });
        sendJson(res, 201, { endpoint });
        return true;
      }

      if (method === 'DELETE' && segments.length === 4 && segments[2] === 'endpoints') {
        assertMasterPrincipal(req, 'DELETE /api/a2a/endpoints/:id');
        sendJson(res, 200, ctx.a2aBridge.deleteEndpoint(segments[3]));
        return true;
      }

      if (method === 'GET' && pathname === '/api/a2a/tasks') {
        assertMasterPrincipal(req, 'GET /api/a2a/tasks');
        const sessionId = url.searchParams.get('sessionId') || undefined;
        const contextId = url.searchParams.get('contextId') || undefined;
        sendJson(res, 200, {
          enabled: ctx.a2aBridge.isEnabled(),
          tasks: ctx.a2aBridge.listTasks({ sessionId, contextId }),
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/a2a/tasks') {
        assertMasterPrincipal(req, 'POST /api/a2a/tasks');
        const body = await readJsonBody(req);
        const out = await ctx.a2aBridge.dispatchTask({
          endpointId: typeof body.endpointId === 'string' ? body.endpointId : '',
          sessionId: typeof body.sessionId === 'string' && body.sessionId.trim()
            ? body.sessionId.trim()
            : 'default-session',
          spaceId: typeof body.spaceId === 'string' ? body.spaceId : undefined,
          contextId: typeof body.contextId === 'string' ? body.contextId : undefined,
          prompt: typeof body.prompt === 'string' ? body.prompt : '',
        });
        sendJson(res, 201, out);
        return true;
      }

      if (segments.length >= 4 && segments[2] === 'tasks') {
        const taskId = segments[3];
        if (method === 'GET' && segments.length === 4) {
          assertMasterPrincipal(req, 'GET /api/a2a/tasks/:id');
          const refreshRemote = url.searchParams.get('refresh') === 'true';
          sendJson(res, 200, await ctx.a2aBridge.getTaskStatus(taskId, { refreshRemote }));
          return true;
        }
        if (method === 'POST' && segments.length === 5 && segments[4] === 'input') {
          assertMasterPrincipal(req, 'POST /api/a2a/tasks/:id/input');
          const body = await readJsonBody(req);
          const message = typeof body.message === 'string' ? body.message : '';
          sendJson(res, 200, await ctx.a2aBridge.sendFollowUpInput({ taskId, message }));
          return true;
        }
        if (method === 'POST' && segments.length === 5 && segments[4] === 'cancel') {
          assertMasterPrincipal(req, 'POST /api/a2a/tasks/:id/cancel');
          sendJson(res, 200, await ctx.a2aBridge.cancelTask(taskId));
          return true;
        }
        if (method === 'GET' && segments.length === 6 && segments[4] === 'artifacts') {
          assertMasterPrincipal(req, 'GET /api/a2a/tasks/:id/artifacts/:artifactId');
          const artifactId = segments[5];
          sendJson(res, 200, { artifact: ctx.a2aBridge.readArtifact(taskId, artifactId) });
          return true;
        }
      }
    } catch (err) {
      if (err instanceof A2aBridgeError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  // =========================================================================
  // 3. MCP Apps Interactive Tool Views (/api/mcp-apps/*, Pack 29)
  // =========================================================================
  if (segments.length >= 2 && segments[1] === 'mcp-apps') {
    try {
      if (method === 'GET' && pathname === '/api/mcp-apps/resources') {
        assertMasterPrincipal(req, 'GET /api/mcp-apps/resources');
        const enabled = ctx.geneCatalog.isEnabled('mcp_apps');
        const serverId = url.searchParams.get('serverId')?.trim();
        let resources = ctx.mcpClient.listAllUiResources();
        if (enabled && serverId) {
          resources = await ctx.mcpClient.discoverUiResources(serverId);
        }
        sendJson(res, 200, {
          enabled,
          resources,
          instances: ctx.mcpAppSandbox.listInstances(url.searchParams.get('sessionId') || undefined),
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/mcp-apps/render') {
        assertMasterPrincipal(req, 'POST /api/mcp-apps/render');
        if (!ctx.geneCatalog.isEnabled('mcp_apps')) {
          sendJson(res, 403, { error: 'Capability disabled: mcp_apps', code: 'CAPABILITY_DISABLED' });
          return true;
        }
        const body = await readJsonBody(req);
        const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';
        const resourceUri = typeof body.resourceUri === 'string' ? body.resourceUri.trim() : '';
        const requestedSessionId =
          typeof body.sessionId === 'string' && body.sessionId.trim()
            ? body.sessionId.trim()
            : '';
        const sessionId =
          (requestedSessionId && ctx.db.getSession(requestedSessionId)?.id) ||
          ctx.db.listSessions()[0]?.id ||
          'default-session';
        if (!serverId || !resourceUri) {
          throw new HttpRequestError(400, 'serverId and resourceUri are required');
        }
        if (!resourceUri.startsWith('ui://')) {
          sendJson(res, 403, {
            error: 'Only ui:// MCP App resources may be rendered',
            code: 'FORBIDDEN_RESOURCE_SCHEME',
          });
          return true;
        }

        const loaded = await ctx.mcpClient.readUiResource(serverId, resourceUri);
        const instance = ctx.mcpAppSandbox.createRenderInstance({
          serverId,
          resourceUri: loaded.uri,
          sessionId,
          html: loaded.html,
          textFallback: loaded.textFallback,
          clientSupportsIsolation: body.clientSupportsIsolation !== false,
          isolationAvailable: body.isolationAvailable !== false,
        });
        ctx.emitEvent(sessionId, 'mcp_app.updated', { instance });
        sendJson(res, 200, { instance });
        return true;
      }

      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[2] === 'instances' &&
        segments[4] === 'message'
      ) {
        assertMasterPrincipal(req, 'POST /api/mcp-apps/instances/:id/message');
        if (!ctx.geneCatalog.isEnabled('mcp_apps')) {
          sendJson(res, 403, { error: 'Capability disabled: mcp_apps', code: 'CAPABILITY_DISABLED' });
          return true;
        }
        const instanceId = segments[3];
        const body = await readJsonBody(req);
        const result = await ctx.mcpAppSandbox.handleMessage(ctx, instanceId, {
          type: typeof body.type === 'string' ? body.type : '',
          sourceInstanceId:
            typeof body.sourceInstanceId === 'string' ? body.sourceInstanceId : undefined,
          nonce: typeof body.nonce === 'string' ? body.nonce : undefined,
          payload:
            body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
              ? (body.payload as Record<string, unknown>)
              : undefined,
          directToolCall: body.directToolCall === true,
          waitForApprovalDecision: body.waitForApprovalDecision !== false,
        });
        sendJson(res, 200, result);
        return true;
      }
    } catch (err) {
      if (err instanceof McpAppSandboxError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  return false;
}
