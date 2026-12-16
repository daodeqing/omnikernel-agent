import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { LivePilotError, type LivePilotSidecarOverride } from '../../runtime/live-pilot-bridge.js';
import { PtyError } from '../../runtime/pty-manager.js';
import { VoiceAdapterError } from '../../runtime/voice-adapter.js';
import type { VoiceProviderMode } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

export async function handleWave5Routes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // =========================================================================
  // 1. Reconnectable Interactive PTY Terminal (/api/pty/*)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/pty/capabilities') {
    assertMasterPrincipal(req, 'GET /api/pty/capabilities');
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('interactive_pty'),
      ...ctx.ptyManager.getCapabilities(),
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/pty/sessions') {
    assertMasterPrincipal(req, 'GET /api/pty/sessions');
    const sessionId = url.searchParams.get('sessionId') || undefined;
    const spaceId = url.searchParams.get('spaceId') || undefined;
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('interactive_pty'),
      sessions: ctx.ptyManager.listSessions({ sessionId, spaceId }),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/pty/sessions') {
    const principal = assertMasterPrincipal(req, 'POST /api/pty/sessions');
    if (!ctx.geneCatalog.isEnabled('interactive_pty')) {
      throw new HttpRequestError(403, 'Capability disabled: interactive_pty');
    }
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const session = ctx.db.getSession(sessionId);
    if (!session) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    const cwd =
      typeof body.cwd === 'string' && body.cwd.trim()
        ? path.resolve(body.cwd.trim())
        : ctx.resolveWorkspaceDir(sessionId);

    try {
      const preferred = ctx.getAppSettings().desktop?.terminalShell ?? 'default';
      const shells = { default: undefined, powershell: 'powershell.exe', cmd: 'cmd.exe', sh: '/bin/sh', bash: '/bin/bash' };
      const created = await ctx.ptyManager.createSession({
        sessionId,
        spaceId: session.space_id,
        actorId: principal.actorId,
        cwd,
        shell: typeof body.shell === 'string' ? body.shell : shells[preferred],
        cols: typeof body.cols === 'number' ? body.cols : undefined,
        rows: typeof body.rows === 'number' ? body.rows : undefined,
      });
      sendJson(res, 201, { pty: created });
    } catch (err) {
      if (err instanceof PtyError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw new HttpRequestError(500, err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (segments.length >= 4 && segments[1] === 'pty' && segments[2] === 'sessions') {
    const ptyId = segments[3];
    const op = segments[4];

    try {
      if (method === 'GET' && segments.length === 4) {
        assertMasterPrincipal(req, 'GET /api/pty/sessions/:id');
        const pty = ctx.ptyManager.getSession(ptyId);
        if (!pty) throw new HttpRequestError(404, `PTY session not found: ${ptyId}`);
        sendJson(res, 200, { pty });
        return true;
      }

      if (method === 'GET' && segments.length === 5 && op === 'reconnect') {
        assertMasterPrincipal(req, 'GET /api/pty/sessions/:id/reconnect');
        const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
        const limit = Number(url.searchParams.get('limit') ?? '500');
        const result = ctx.ptyManager.reconnect(
          ptyId,
          Number.isFinite(afterSeq) ? afterSeq : 0,
          Number.isFinite(limit) ? limit : 500,
        );
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'resize') {
        assertMasterPrincipal(req, 'POST /api/pty/sessions/:id/resize');
        if (!ctx.geneCatalog.isEnabled('interactive_pty')) {
          throw new HttpRequestError(403, 'Capability disabled: interactive_pty');
        }
        const body = await readJsonBody(req);
        const cols = Number(body.cols ?? 80);
        const rows = Number(body.rows ?? 24);
        const pty = ctx.ptyManager.resize(ptyId, cols, rows);
        sendJson(res, 200, { pty });
        return true;
      }

      if (method === 'POST' && segments.length === 5 && (op === 'signal' || op === 'ctrl-c')) {
        assertMasterPrincipal(req, `POST /api/pty/sessions/:id/${op}`);
        if (!ctx.geneCatalog.isEnabled('interactive_pty')) {
          throw new HttpRequestError(403, 'Capability disabled: interactive_pty');
        }
        const body = op === 'ctrl-c' ? {} : await readJsonBody(req);
        const signal = body.signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT';
        const pty = ctx.ptyManager.sendSignal(ptyId, signal);
        sendJson(res, 200, { pty, signal });
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'takeover') {
        assertMasterPrincipal(req, 'POST /api/pty/sessions/:id/takeover');
        if (!ctx.geneCatalog.isEnabled('interactive_pty')) {
          throw new HttpRequestError(403, 'Capability disabled: interactive_pty');
        }
        const body = await readJsonBody(req);
        const active = body.active !== false;
        const reason = typeof body.reason === 'string' ? body.reason : undefined;
        const resObj = ctx.ptyManager.setTakeover(ptyId, active, reason);
        sendJson(res, 200, resObj);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'input') {
        const principal = assertMasterPrincipal(req, 'POST /api/pty/sessions/:id/input');
        if (!ctx.geneCatalog.isEnabled('interactive_pty')) {
          throw new HttpRequestError(403, 'Capability disabled: interactive_pty');
        }
        const body = await readJsonBody(req);
        const source = body.source === 'agent' ? 'agent' : 'human';
        const data = typeof body.data === 'string' ? body.data : typeof body.command === 'string' ? body.command : '';
        if (!data) {
          throw new HttpRequestError(400, 'data or command string is required');
        }

        if (source === 'human') {
          const out = ctx.ptyManager.sendHumanInput(ptyId, data, {
            sensitive: body.sensitive === true,
          });
          sendJson(res, 200, out);
          return true;
        }

        const pty = ctx.ptyManager.getSession(ptyId);
        if (!pty) throw new HttpRequestError(404, `PTY session not found: ${ptyId}`);
        const sess = ctx.db.getSession(pty.sessionId);
        const permissionMode = sess?.permission_mode ?? ctx.getAppSettings().defaultPermissionMode;
        const workspaceDir = ctx.resolveWorkspaceDir(pty.sessionId);

        if (body.queue === true) {
          const delayMs = typeof body.delayMs === 'number' ? body.delayMs : 120;
          // Fire-and-hold queue for takeover tests; return immediately with queued count
          const pendingPromise = ctx.ptyManager.enqueueAgentCommand({
            ptyId,
            command: data,
            actorId: principal.actorId,
            permissionMode,
            workspaceDir,
            delayMs,
          });
          pendingPromise.catch(() => {});
          const after = ctx.ptyManager.getSession(ptyId);
          sendJson(res, 202, {
            queued: true,
            ptyId,
            queuedAgentInputCount: after?.queuedAgentInputCount ?? 0,
          });
          return true;
        }

        const result = await ctx.ptyManager.sendAgentCommand({
          ptyId,
          command: data,
          rawBytes: body.rawBytes === true,
          actorId: principal.actorId,
          permissionMode,
          workspaceDir,
          waitForApproval: body.waitForApproval === true,
        });
        const statusCode = result.ok ? 200 : result.awaitingApproval ? 202 : 403;
        sendJson(res, statusCode, result);
        return true;
      }

      if (
        (method === 'POST' && segments.length === 5 && op === 'close') ||
        (method === 'DELETE' && segments.length === 4)
      ) {
        assertMasterPrincipal(req, 'close PTY session');
        const pty = await ctx.ptyManager.closeSession(ptyId);
        sendJson(res, 200, { pty });
        return true;
      }
    } catch (err) {
      if (err instanceof PtyError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  // =========================================================================
  // 2. LivePilot Native Desktop Sidecar (/api/live-pilot/*, default disabled)
  // =========================================================================

  if (segments[1] === 'live-pilot' && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) {
    throw new HttpRequestError(403, 'Desktop control is local-only');
  }

  if ((pathname === '/api/live-pilot/windows' || (pathname === '/api/live-pilot/sessions' && method === 'POST')) &&
      ctx.getAppSettings(true).desktop?.broadcast) {
    throw new HttpRequestError(403, 'Computer use is off in streamer mode');
  }
  if (method === 'GET' && pathname === '/api/live-pilot/windows') {
    assertMasterPrincipal(req, 'List supported local windows');
    res.setHeader('Cache-Control', 'no-store');
    try {
      sendJson(res, 200, { windows: ctx.livePilotBridge.windows() });
    } catch (error) {
      if (error instanceof LivePilotError) throw new HttpRequestError(error.status, error.message);
      throw error;
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/live-pilot/capabilities') {
    assertMasterPrincipal(req, 'GET /api/live-pilot/capabilities');
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('live_pilot'),
      capabilities: ctx.livePilotBridge.probeCapabilities(),
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/live-pilot/sessions') {
    assertMasterPrincipal(req, 'GET /api/live-pilot/sessions');
    const sessionId = url.searchParams.get('sessionId') || undefined;
    sendJson(res, 200, {
      enabled: ctx.geneCatalog.isEnabled('live_pilot'),
      sessions: ctx.livePilotBridge.listSessions(sessionId),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/live-pilot/sessions') {
    const principal = assertMasterPrincipal(req, 'POST /api/live-pilot/sessions');
    const body = await readJsonBody(req);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : 'default-session';
    const session = ctx.db.getSession(sessionId);
    if (!session) {
      throw new HttpRequestError(404, `Session not found: ${sessionId}`);
    }
    try {
      const pilot = ctx.livePilotBridge.startSession({
        sessionId,
        spaceId: session.space_id,
        actorId: principal.actorId,
        ownerSelected: body.ownerSelected === true,
        shareWithAgent: body.shareWithAgent === true,
        lockedWindowId: typeof body.lockedWindowId === 'string' ? body.lockedWindowId : undefined,
        lockedWindowTitle:
          typeof body.lockedWindowTitle === 'string' ? body.lockedWindowTitle : undefined,
        desktopTarget:
          body.desktopTarget === 'isolated_virtual_desktop'
            ? 'isolated_virtual_desktop'
            : 'native',
        desktopAdapterId:
          typeof body.desktopAdapterId === 'string' ? body.desktopAdapterId : undefined,
        sidecarOverride:
          body.sidecarOverride && typeof body.sidecarOverride === 'object'
            ? (body.sidecarOverride as LivePilotSidecarOverride)
            : undefined,
      });
      sendJson(res, 201, { pilot });
    } catch (err) {
      if (err instanceof LivePilotError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
    return true;
  }

  if (segments.length >= 4 && segments[1] === 'live-pilot' && segments[2] === 'sessions') {
    const pilotSessionId = segments[3];
    const op = segments[4];

    try {
      if (method === 'GET' && segments.length === 4) {
        assertMasterPrincipal(req, 'GET /api/live-pilot/sessions/:id');
        if (!ctx.geneCatalog.isEnabled('live_pilot')) {
          throw new LivePilotError(403, 'CAPABILITY_DISABLED', 'Capability disabled: live_pilot');
        }
        const pilot = ctx.livePilotBridge.getSession(pilotSessionId);
        if (!pilot) throw new HttpRequestError(404, `LivePilot session not found: ${pilotSessionId}`);
        sendJson(res, 200, { pilot });
        return true;
      }

      if (method === 'GET' && segments.length === 5 && op === 'audit') {
        assertMasterPrincipal(req, 'GET /api/live-pilot/sessions/:id/audit');
        const limit = Number(url.searchParams.get('limit') ?? '100');
        const audit = ctx.livePilotBridge.listAudit(
          pilotSessionId,
          Number.isFinite(limit) ? limit : 100,
        );
        sendJson(res, 200, { audit });
        return true;
      }

      if (method === 'POST' && segments.length === 5 && ['snapshot', 'inspect', 'propose', 'decide'].includes(op)) {
        assertMasterPrincipal(req, 'Review selected window actions');
        res.setHeader('Cache-Control', 'no-store');
        const result = await ctx.livePilotBridge.nativeAction(pilotSessionId, op, await readJsonBody(req));
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'stream-dsl') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/stream-dsl');
        const body = await readJsonBody(req);
        const result = await ctx.livePilotBridge.streamDslActions({
          pilotSessionId,
          chunks: Array.isArray(body.chunks) ? body.chunks.map(String) : undefined,
          dslText: typeof body.dslText === 'string' ? body.dslText : undefined,
          chunkDelayMs: typeof body.chunkDelayMs === 'number' ? body.chunkDelayMs : undefined,
          useFastDecisionModel: body.useFastDecisionModel === true,
          beforeContext: typeof body.beforeContext === 'string' ? body.beforeContext : undefined,
          waitForApproval: body.waitForApproval === true,
        });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'physical-input') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/physical-input');
        const body = await readJsonBody(req);
        const device = body.device === 'keyboard' ? 'keyboard' : 'mouse';
        const out = ctx.livePilotBridge.notifyPhysicalInput(pilotSessionId, {
          device,
          detail: typeof body.detail === 'string' ? body.detail : undefined,
        });
        sendJson(res, 200, out);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'key-event') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/key-event');
        const body = await readJsonBody(req);
        const key = typeof body.key === 'string' ? body.key : '';
        if (!key) throw new HttpRequestError(400, 'key is required');
        const out = ctx.livePilotBridge.notifyKeyEvent(pilotSessionId, {
          key,
          timestampMs: typeof body.timestampMs === 'number' ? body.timestampMs : undefined,
        });
        sendJson(res, 200, out);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'window-event') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/window-event');
        const body = await readJsonBody(req);
        const out = ctx.livePilotBridge.notifyWindowEvent(pilotSessionId, {
          activeWindowId: typeof body.activeWindowId === 'string' ? body.activeWindowId : undefined,
          focused: typeof body.focused === 'boolean' ? body.focused : undefined,
          screenLocked: typeof body.screenLocked === 'boolean' ? body.screenLocked : undefined,
          passwordFieldFocused:
            typeof body.passwordFieldFocused === 'boolean' ? body.passwordFieldFocused : undefined,
        });
        sendJson(res, 200, out);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'capture') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/capture');
        const body = await readJsonBody(req);
        const out = ctx.livePilotBridge.captureFrame(pilotSessionId, {
          frameSummary: typeof body.frameSummary === 'string' ? body.frameSummary : undefined,
          inspectWithVision: body.inspectWithVision === true,
        });
        sendJson(res, 200, out);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'emergency-stop') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/emergency-stop');
        const body = await readJsonBody(req);
        const out = ctx.livePilotBridge.emergencyStop(
          pilotSessionId,
          typeof body.reason === 'string' ? body.reason : undefined,
        );
        sendJson(res, 200, out);
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'resume') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/resume');
        const pilot = ctx.livePilotBridge.resumeSession(pilotSessionId);
        sendJson(res, 200, { pilot });
        return true;
      }

      if (method === 'POST' && segments.length === 5 && op === 'stop') {
        assertMasterPrincipal(req, 'POST /api/live-pilot/sessions/:id/stop');
        const pilot = ctx.livePilotBridge.stopSession(pilotSessionId);
        sendJson(res, 200, { pilot });
        return true;
      }
    } catch (err) {
      if (err instanceof LivePilotError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
  }

  // =========================================================================
  // 3. Pluggable Offline Voice Input (/api/voice/*, default disabled)
  // =========================================================================

  if (method === 'GET' && pathname === '/api/voice/status') {
    assertMasterPrincipal(req, 'GET /api/voice/status');
    sendJson(res, 200, ctx.voiceAdapter.getStatus());
    return true;
  }

  if (method === 'PUT' && pathname === '/api/voice/config') {
    assertMasterPrincipal(req, 'PUT /api/voice/config');
    const body = await readJsonBody(req);
    const config = ctx.voiceAdapter.saveConfig({
      provider:
        body.provider === 'web_speech' ||
        body.provider === 'whisper_cpp' ||
        body.provider === 'openai_stt'
          ? (body.provider as VoiceProviderMode)
          : undefined,
      language: typeof body.language === 'string' ? body.language : undefined,
      whisperBinaryPath:
        typeof body.whisperBinaryPath === 'string' ? body.whisperBinaryPath : undefined,
      whisperModelPath:
        typeof body.whisperModelPath === 'string' ? body.whisperModelPath : undefined,
      sttGatewayId: typeof body.sttGatewayId === 'string' ? body.sttGatewayId : undefined,
      sttModelId: typeof body.sttModelId === 'string' ? body.sttModelId : undefined,
    });
    sendJson(res, 200, { config, status: ctx.voiceAdapter.getStatus() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/voice/transcribe') {
    assertMasterPrincipal(req, 'POST /api/voice/transcribe');
    const body = await readJsonBody(req);
    try {
      const result = await ctx.voiceAdapter.transcribe({
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        configVersion: typeof body.configVersion === 'string' ? body.configVersion : undefined,
        audioBase64: typeof body.audioBase64 === 'string' ? body.audioBase64 : undefined,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        language: typeof body.language === 'string' ? body.language : undefined,
        providerOverride:
          body.provider === 'web_speech' ||
          body.provider === 'whisper_cpp' ||
          body.provider === 'openai_stt'
            ? (body.provider as VoiceProviderMode)
            : undefined,
        browserTranscript:
          typeof body.browserTranscript === 'string' ? body.browserTranscript : undefined,
      });
      sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof VoiceAdapterError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return true;
      }
      throw err;
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/voice/stop') {
    assertMasterPrincipal(req, 'POST /api/voice/stop');
    sendJson(res, 200, ctx.voiceAdapter.stopAll());
    return true;
  }

  return false;
}
