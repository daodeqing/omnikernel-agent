import { RoleRequestError } from '../../providers/role-request-service.js';
import { temporaryChat } from './temporary-chat.js';
import { chatCandidate } from '../../model-selection.js';
import { parseCustomPricing } from '../../model-pricing.js';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  type CustomPricingMap,
  PLAYGROUND_BASE_URL,
  PLAYGROUND_MODELS,
  PRICING_VERSION,
  publicGateways,
} from '../../providers/gateway-pool.js';
import type { GatewayEndpoint, ModelRole, ModelRoutingConfig } from '../../types.js';
import {
  assertMasterPrincipal,
  getRequestPrincipal,
  type DaemonRouteContext,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

const checking = new WeakSet<DaemonRouteContext>();

export async function handleGatewayRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (method === 'POST' && pathname === '/api/temporary-chat') {
    await temporaryChat(ctx, req, res);
    return true;
  }

  // GET /api/gateways
  if (method === 'GET' && pathname === '/api/gateways') {
    sendJson(res, 200, { gateways: publicGateways(ctx.gatewayPool.getGateways()) });
    return true;
  }

  // PUT /api/gateways
  if (method === 'PUT' && pathname === '/api/gateways') {
    assertMasterPrincipal(req, 'PUT /api/gateways');
    const body = await readJsonBody(req);
    const list = Array.isArray(body._value)
      ? body._value
      : Array.isArray(body.gateways)
        ? body.gateways
        : null;
    if (!list) {
      throw new HttpRequestError(400, 'gateways array is required');
    }
    const saved = ctx.gatewayPool.saveGateways(ctx.gatewayPool.resolveDrafts(list as GatewayEndpoint[]));
    ctx.safetyGuard.bumpPolicyVersion();
    sendJson(res, 200, { gateways: publicGateways(saved) });
    return true;
  }

  // POST tests unsaved inputs and never persists credentials, catalogs or routing.
  if ((method === 'GET' || method === 'POST') && pathname === '/api/gateways/models') {
    assertMasterPrincipal(req, 'Probe gateways');
    let drafts: GatewayEndpoint[] | undefined;
    if (method === 'POST') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.gateways)) throw new HttpRequestError(400, 'gateways array is required');
      drafts = ctx.gatewayPool.resolveDrafts(body.gateways as GatewayEndpoint[]);
    }
    const probed = await ctx.gatewayPool.probeModels(drafts);
    const modelNames = Array.from(new Set(probed.models.map((m) => m.id)));
    sendJson(res, 200, {
      endpoints: publicGateways(probed.endpoints),
      models: modelNames,
      probedModels: probed.models,
    });
    return true;
  }

  // One user-triggered, billed request on the saved route only. Never accept
  // arbitrary prompts, endpoints or credentials here, or return upstream bodies.
  if (method === 'POST' && pathname === '/api/gateways/check-chat') {
    assertMasterPrincipal(req, 'Check chat model');
    const body = await readJsonBody(req);
    const settings = ctx.getAppSettings();
    const chat = settings.modelRouting.chat;
    const en = settings.locale === 'en';
    const title = (zh: string, english: string) => en ? english : zh;
    const target = settings.gateways.find((g) => g.id === chat.gatewayId && g.enabled);
    if (!target || !chat.modelId || target.baseUrl === PLAYGROUND_BASE_URL ||
        body.gatewayId !== target.id || body.modelId !== chat.modelId || body.baseUrl !== target.baseUrl) {
      throw new HttpRequestError(409, title('请先保存明确的网关和对话模型，再重新打开设置。', 'Save a specific gateway and chat model, then reopen settings.'));
    }
    if (checking.has(ctx)) throw new HttpRequestError(409, title('正在试发。', 'A check is in progress.'));
    checking.add(ctx);
    const started = Date.now();
    try {
      const locked = ctx.roleRequestService.resolveLockedTarget({ role: 'chat', allowPlayground: false });
      if (locked.gatewayId !== target.id || locked.modelId !== chat.modelId) {
        throw new HttpRequestError(409, title('请核对所选网关和模型 ID。', 'Check the gateway and model ID.'));
      }
      const result = await ctx.roleRequestService.executeRoleRequest({
        role: 'chat', stepId: 'desktop_check', gatewayId: target.id, modelId: chat.modelId,
        messages: [{ role: 'user', content: 'Reply with only OK.' }], stream: false, maxTokens: 128,
        locale: settings.locale, singleAttempt: true, allowPlayground: false, signal: AbortSignal.timeout(30_000),
      });
      const { content, toolCalls, promptTokens, completionTokens, finishReason } = result.response;
      if (finishReason === 'length' || toolCalls.length || !content.trim()) {
        throw new HttpRequestError(422, finishReason === 'length'
          ? title('已连接，但在试发上限内没有完整回答。', 'Connected, but the test reply was truncated.')
          : title('网关没有返回可用的文本回答。', 'No usable text from the model.'));
      }
      sendJson(res, 200, {
        ok: true, latencyMs: Math.max(1, Date.now() - started),
        promptTokens, completionTokens,
        estimatedUsd: promptTokens + completionTokens > 0 ? result.estimatedUsd : null,
        budget: ctx.roleRequestService.getBudgetStatus(),
      });
    } catch (err) {
      if (err instanceof HttpRequestError) throw err;
      const code = err instanceof RoleRequestError ? err.code : '';
      const status = err instanceof Error && err.message.match(/#key1 HTTP (\d{3})\b/)?.[1];
      const reason =
        code === 'DAILY_BUDGET_EXCEEDED' ? title('试发将超过今日预算，未发送。', 'Daily budget would be exceeded. Nothing sent.') :
        code === 'PRICING_UNKNOWN' ? title('严格预算要求先填写模型价格，未发送。', 'Strict budget requires a price. Nothing sent.') :
        code === 'MODEL_UNCONFIGURED' ? title('请选择支持对话的模型。', 'Select a chat model.') :
        status === '401' ? title('请检查第一把密钥。', 'Check the first key.') :
        status === '403' ? title('服务拒绝访问，请检查模型权限。', 'Access denied. Check model permissions.') :
        status === '404' ? title('请检查接口地址和模型 ID。', 'Check the endpoint and model ID.') :
        status === '429' ? title('限流或可用额度不足。', 'Rate limit or insufficient quota.') :
        title('未收到有效回答，请检查连接和协议。', 'No valid answer. Check the connection and protocol.');
      throw new HttpRequestError(code === 'DAILY_BUDGET_EXCEEDED' || code === 'PRICING_UNKNOWN' ? 402 : 422,
        (status ? 'HTTP ' + status + ' · ' : '') + reason);
    } finally {
      checking.delete(ctx);
    }
    return true;
  }

  // POST /api/gateways/discover
  if (method === 'POST' && pathname === '/api/gateways/discover') {
    assertMasterPrincipal(req, 'POST /api/gateways/discover');
    const body = await readJsonBody(req);
    const autoAssign = body.autoAssign !== false;
    const discovered = await ctx.gatewayPool.discoverLocalGateways();
    const modelNames = Array.from(new Set(discovered.models.map((m) => m.id)));

    let routing = ctx.orchestrator.getModelRouting();
    // Do not silently select a second model for judging, or replace an
    // explicitly configured endpoint while the user is entering its model ID.
    const candidates = discovered.models.filter((m) => chatCandidate(m.id));
    const first = candidates.find((m) => m.gatewayId === routing.chat.gatewayId) ??
      (!routing.chat.gatewayId || routing.chat.gatewayId === 'default-8317' &&
        discovered.endpoints.some((ep) => ep.id === 'default-8317' && ep.enabled &&
          ep.baseUrl === 'http://127.0.0.1:8317/v1') ? candidates[0] : undefined);
    if (autoAssign && first && !routing.chat.modelId) {
      routing = ctx.orchestrator.saveModelRouting({ chat: { gatewayId: first.gatewayId, modelId: first.id } });
    }

    sendJson(res, 200, {
      endpoints: publicGateways(discovered.endpoints),
      models: modelNames,
      probedModels: discovered.models,
      discoveredProviders: discovered.discoveredProviders,
      routing,
    });
    return true;
  }

  // POST /api/gateways/playground
  if (method === 'POST' && pathname === '/api/gateways/playground') {
    assertMasterPrincipal(req, 'POST /api/gateways/playground');
    const body = await readJsonBody(req);
    const enabled = body.enabled !== false;
    const current = ctx.gatewayPool.getGateways();
    const withoutPg = current.filter((g) => g.baseUrl !== PLAYGROUND_BASE_URL);
    let nextGateways = withoutPg;

    if (enabled) {
      nextGateways = [
        ...withoutPg,
        {
          id: 'local-playground',
          name: 'Local Interactive Demo',
          baseUrl: PLAYGROUND_BASE_URL,
          apiKeys: ['playground'],
          enabled: true,
          models: [...PLAYGROUND_MODELS],
          latencyMs: 1,
        },
      ];
    }

    const savedGateways = ctx.gatewayPool.saveGateways(nextGateways);
    const routing = ctx.orchestrator.getModelRouting();
    if (enabled) {
      const patch: Partial<ModelRoutingConfig> = {};
      for (const role of [
        'chat',
        'planner',
        'executor',
        'reviewer',
        'visionHelper',
        'reasoningHelper',
        'judge',
      ] as ModelRole[]) {
        if (!routing[role]?.modelId) {
          patch[role] = {
            gatewayId: 'local-playground',
            modelId:
              role === 'judge'
                ? 'omnikernel-playground-judge'
                : role === 'executor'
                  ? 'omnikernel-playground-fast'
                  : 'omnikernel-playground',
          };
        }
      }
      if (Object.keys(patch).length > 0) {
        ctx.orchestrator.saveModelRouting(patch);
      }
    } else {
      const patch: Partial<ModelRoutingConfig> = {};
      for (const role of [
        'chat',
        'planner',
        'executor',
        'reviewer',
        'visionHelper',
        'reasoningHelper',
        'judge',
      ] as ModelRole[]) {
        if (routing[role]?.gatewayId === 'local-playground') {
          patch[role] = { gatewayId: '', modelId: '' };
        }
      }
      if (Object.keys(patch).length > 0) {
        ctx.orchestrator.saveModelRouting(patch);
      }
    }

    const savedSettings = ctx.saveAppSettings({ localPlaygroundEnabled: enabled });
    sendJson(res, 200, {
      enabled,
      gateways: publicGateways(savedGateways),
      settings: savedSettings,
    });
    return true;
  }

  // GET /api/pricing
  if (method === 'GET' && pathname === '/api/pricing') {
    sendJson(res, 200, {
      pricingVersion: PRICING_VERSION,
      customPricing: ctx.db.getSetting<CustomPricingMap>('model_pricing', {}),
    });
    return true;
  }

  // PUT /api/pricing
  if (method === 'PUT' && pathname === '/api/pricing') {
    assertMasterPrincipal(req, 'PUT /api/pricing');
    const body = await readJsonBody(req);
    let sanitized: CustomPricingMap;
    try {
      sanitized = parseCustomPricing(Object.hasOwn(body, 'customPricing') ? body.customPricing : body);
    } catch (error) {
      throw new HttpRequestError(400, (error as Error).message);
    }
    ctx.roleRequestService.setCustomPricing(sanitized);
    sendJson(res, 200, { pricingVersion: PRICING_VERSION, customPricing: sanitized });
    return true;
  }

  // GET /api/logs
  if (method === 'GET' && pathname === '/api/logs') {
    const rawLines = Number(url.searchParams.get('lines') ?? '120');
    const maxLines = Number.isFinite(rawLines) && rawLines > 0 ? Math.min(rawLines, 500) : 120;
    const logPath = path.join(ctx.config.dataDir, 'daemon.log');
    if (!fs.existsSync(logPath)) {
      sendJson(res, 200, { logPath, lines: [] });
      return true;
    }
    const text = fs.readFileSync(logPath, 'utf8');
    const allLines = text.split(/\r?\n/).filter(Boolean);
    sendJson(res, 200, {
      logPath,
      lines: allLines.slice(-maxLines),
    });
    return true;
  }

  // GET /api/routing
  if (method === 'GET' && pathname === '/api/routing') {
    sendJson(res, 200, ctx.orchestrator.getModelRouting());
    return true;
  }

  // PUT /api/routing
  if (method === 'PUT' && pathname === '/api/routing') {
    assertMasterPrincipal(req, 'PUT /api/routing');
    const body = await readJsonBody(req);
    const patch =
      body.modelRouting && typeof body.modelRouting === 'object'
        ? (body.modelRouting as Partial<ModelRoutingConfig>)
        : body.routing && typeof body.routing === 'object'
          ? (body.routing as Partial<ModelRoutingConfig>)
          : (body as Partial<ModelRoutingConfig>);
    const saved = ctx.orchestrator.saveModelRouting(patch);
    sendJson(res, 200, saved);
    return true;
  }

  // GET /api/settings
  if (method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, ctx.getAppSettings(getRequestPrincipal(req).role === 'master'));
    return true;
  }

  // PUT /api/settings
  if (method === 'PUT' && pathname === '/api/settings') {
    assertMasterPrincipal(req, 'PUT /api/settings');
    const body = await readJsonBody(req);
    const patch =
      body.settings && typeof body.settings === 'object'
        ? (body.settings as Record<string, unknown>)
        : body;
    const saved = ctx.saveAppSettings(patch);
    // Screen sharing removes the control strip. Revoke access and pending
    // proposals in the daemon as well, including after leaving streamer mode.
    if (saved.desktop?.broadcast) ctx.livePilotBridge.stopAll();
    sendJson(res, 200, saved);
    return true;
  }

  // GET /api/genes
  if (method === 'GET' && pathname === '/api/genes') {
    sendJson(res, 200, { genes: ctx.geneCatalog.listGenes() });
    return true;
  }

  // PATCH /api/genes/:id
  if (method === 'PATCH' && segments.length === 3 && segments[1] === 'genes') {
    assertMasterPrincipal(req, 'PATCH /api/genes/:id');
    const geneId = segments[2];
    const body = await readJsonBody(req);
    let gene = ctx.geneCatalog.getGene(geneId);
    if (!gene) {
      throw new HttpRequestError(404, `Gene not found: ${geneId}`);
    }
    if (typeof body.enabled === 'boolean') {
      if (gene.locked && !body.enabled) {
        throw new HttpRequestError(400, `Capability ${geneId} is a locked security invariant`);
      }
      gene = ctx.geneCatalog.setGeneEnabled(geneId, body.enabled) ?? gene;
      if (geneId === 'ts_extensions' && !body.enabled) ctx.extensionManager.unload();
      if (geneId === 'live_pilot' && !body.enabled) ctx.livePilotBridge.stopAll();
      if (geneId === 'omarchy_theme_sync') {
        if (body.enabled) {
          ctx.omarchyWatcher.start();
        } else {
          ctx.omarchyWatcher.stop();
        }
      } else if (geneId === 'pii_redactor') {
        ctx.saveAppSettings({ piiRedaction: body.enabled });
      } else if (geneId === 'local_scheduler') {
        if (body.enabled) {
          ctx.localScheduler.start();
        } else {
          ctx.localScheduler.stop();
        }
      } else if (geneId === 'controlled_browser' && !body.enabled) {
        await ctx.browserManager.shutdownAll().catch(() => {});
      } else if (geneId === 'swarm_readonly' && !body.enabled) {
        await ctx.swarmCoordinator.stopAll().catch(() => {});
      }
    }
    if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
      gene = ctx.geneCatalog.updateGeneConfig(geneId, body.config as Record<string, unknown>) ?? gene;
    }
    ctx.safetyGuard.bumpPolicyVersion();
    sendJson(res, 200, gene);
    return true;
  }

  // GET /api/metrics/cold-start
  if (method === 'GET' && pathname === '/api/metrics/cold-start') {
    sendJson(res, 200, ctx.toolRegistry.getColdStartBreakdown());
    return true;
  }

  // GET /api/mobile/pairing
  if (method === 'GET' && pathname === '/api/mobile/pairing') {
    assertMasterPrincipal(req, 'GET /api/mobile/pairing');
    const pairingToken = ctx.issuePairingToken();
    const lanHost = ctx.detectLanIpv4Host();
    const port = ctx.getBoundPort() > 0 ? ctx.getBoundPort() : ctx.config.port;
    const settings = ctx.getAppSettings();
    const pairingUrl = `http://${lanHost}:${port}/mobile?token=${encodeURIComponent(pairingToken)}`;

    sendJson(res, 200, {
      url: pairingUrl,
      lanHost,
      port,
      pairingToken,
      allowedLan: settings.allowLanRemote,
    });
    return true;
  }

  return false;
}
