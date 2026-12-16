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

export async function handleGatewayRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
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

  // POST /api/gateways/discover
  if (method === 'POST' && pathname === '/api/gateways/discover') {
    assertMasterPrincipal(req, 'POST /api/gateways/discover');
    const body = await readJsonBody(req);
    const autoAssign = body.autoAssign !== false;
    const discovered = await ctx.gatewayPool.discoverLocalGateways();
    const modelNames = Array.from(new Set(discovered.models.map((m) => m.id)));

    let routing = ctx.orchestrator.getModelRouting();
    if (autoAssign && discovered.models.length > 0) {
      const first = discovered.models[0];
      const second = discovered.models[1] ?? first;
      const patch: Partial<ModelRoutingConfig> = {};
      if (!routing.chat.modelId) patch.chat = { gatewayId: first.gatewayId, modelId: first.id };
      if (!routing.planner.modelId) patch.planner = { gatewayId: first.gatewayId, modelId: first.id };
      if (!routing.executor.modelId) patch.executor = { gatewayId: first.gatewayId, modelId: first.id };
      if (!routing.reviewer.modelId) patch.reviewer = { gatewayId: second.gatewayId, modelId: second.id };
      if (!routing.judge.modelId) patch.judge = { gatewayId: second.gatewayId, modelId: second.id };
      if (Object.keys(patch).length > 0) {
        routing = ctx.orchestrator.saveModelRouting(patch);
      }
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
          patch[role] = { gatewayId: 'default-8317', modelId: '' };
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
    const rawMap =
      body.customPricing && typeof body.customPricing === 'object' && !Array.isArray(body.customPricing)
        ? (body.customPricing as Record<string, unknown>)
        : body;
    const sanitized: CustomPricingMap = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const rec = v as Record<string, unknown>;
        const inputUsdPerMillion = Number(rec.inputUsdPerMillion ?? rec.input);
        const outputUsdPerMillion = Number(rec.outputUsdPerMillion ?? rec.output);
        const cachedRaw = rec.cachedInputUsdPerMillion ?? rec.cachedInput;
        const cachedInputUsdPerMillion =
          cachedRaw !== undefined ? Number(cachedRaw) : undefined;
        if (
          Number.isFinite(inputUsdPerMillion) &&
          inputUsdPerMillion >= 0 &&
          Number.isFinite(outputUsdPerMillion) &&
          outputUsdPerMillion >= 0
        ) {
          sanitized[k] = {
            inputUsdPerMillion,
            outputUsdPerMillion,
            ...(cachedInputUsdPerMillion !== undefined &&
            Number.isFinite(cachedInputUsdPerMillion) &&
            cachedInputUsdPerMillion >= 0
              ? { cachedInputUsdPerMillion }
              : {}),
          };
        }
      }
    }
    ctx.db.setSetting('model_pricing', sanitized);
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
