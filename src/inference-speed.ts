import type { GatewayEndpoint } from './types.js';
import { parseCustomPricing, type CustomPricingMap } from './model-pricing.js';

export type RequestSpeed = { mode: 'auto' | 'default' } | {
  mode: 'fast'; gatewayId: string; modelId: string; price: CustomPricingMap[string];
};

export function parseSpeed(raw: unknown): RequestSpeed {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new Error('Invalid speed.');
  const { mode, gatewayId, modelId, price } = raw as Record<string, unknown>;
  if (mode === 'auto' || mode === 'default') return { mode };
  if (mode !== 'fast' || typeof gatewayId !== 'string' || !gatewayId || gatewayId.length > 256 ||
    typeof modelId !== 'string' || !supportsSpeedModel(modelId) || modelId.length > 256) {
    throw new Error('Select an explicit gateway and supported model.');
  }
  const rates = parseCustomPricing({ model: price }).model;
  if (rates.inputUsdPerMillion <= 0 || rates.outputUsdPerMillion <= 0) {
    throw new Error('Enter the fast input and output rates.');
  }
  return { mode, gatewayId, modelId, price: rates };
}

function supportsSpeedModel(id: string) {
  return /^(?:gpt-[456]|o[134])(?:[.0-9a-z-]*)$/i.test(id);
}

export function supportsSpeed(gateway: GatewayEndpoint | undefined, modelId: string) {
  return !!gateway?.enabled && supportsSpeedModel(modelId) &&
    gateway.protocol !== 'anthropic' && !gateway.baseUrl.includes('anthropic.com');
}

/** Fast processing is an explicit request for one priced model at one provider. */
export function requestedTier(speed: RequestSpeed | undefined, gateway: GatewayEndpoint | undefined, modelId: string) {
  if (!speed || speed.mode === 'auto' || !supportsSpeed(gateway, modelId)) return;
  if (speed.mode === 'default') return 'default' as const;
  if (speed.mode === 'fast' && gateway?.id === speed.gatewayId && modelId === speed.modelId) return 'fast' as const;
}
