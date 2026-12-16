import type { GatewayEndpoint, ModelRouteTarget } from './types.js';

export const PLAYGROUND_BASE_URL = 'omnikernel://playground';

// A /models catalog can include speech, moderation and embedding endpoints.
// Only filter known non-chat families. A private gateway may use arbitrary IDs.
export function chatCandidate(id: string): boolean {
  return Boolean(id.trim()) && !/^(?:text-embedding-|text-moderation-|omni-moderation-|dall-e-|gpt-image-|chatgpt-image-|sora-|whisper-|tts-|gpt-(?:audio|realtime|transcribe)|gpt-4o(?:-mini)?-(?:audio|realtime|tts|transcribe|search-preview)|babbage-|davinci-)/i.test(id);
}

export function canTranscribe(g: GatewayEndpoint) {
  return g.enabled && /^https?:\/\//i.test(g.baseUrl) && g.protocol !== 'anthropic' &&
    (g.protocol === 'openai' || !g.baseUrl.toLowerCase().includes('anthropic.com'));
}

// Use the existing gateway/model syntax for a session override outside the
// default route. This also disambiguates identical IDs on two providers.
export function chatOptions(gateways: GatewayEndpoint[], route: ModelRouteTarget) {
  const result = new Set<string>();
  if (route.modelId) result.add(route.modelId);
  const enabled = gateways.filter((g) => g.enabled);
  for (const g of enabled) {
    for (const name of g.models ?? []) {
      if (!chatCandidate(name)) continue;
      const other = route.gatewayId ? g.id !== route.gatewayId : enabled.some(
        (ep) => ep.id !== g.id && ep.models?.includes(name),
      );
      result.add(other ? g.id + '/' + name : name);
    }
  }
  return [...result];
}
