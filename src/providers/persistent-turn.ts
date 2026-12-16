import { supportsPersistent } from '../conversation-preferences.js';
import type { GatewayEndpoint, ModelRoutingConfig } from '../types.js';
import type { ChatMessagePayload } from './provider-types.js';

type Item = Record<string, unknown>;

/** Stateless Responses replay, scoped to one task and one unchanged destination. */
export class PersistentTurn {
  private history: Item[] = [];
  private calls: string[] = [];
  private deadline?: number;
  private readonly localEnd = Date.now() + 86_400_000;

  private constructor(
    readonly gatewayId: string, readonly modelId: string, private readonly endpoint: string,
  ) {}

  static start(gateways: GatewayEndpoint[], routing: ModelRoutingConfig, override?: string | null) {
    const model = override || routing.chat.modelId;
    const forced = gateways.find(g => model.startsWith(g.id + '/'));
    const target = forced ?? gateways.find(g => g.id === routing.chat.gatewayId);
    const name = forced ? model.slice(forced.id.length + 1) : model;
    if (target && supportsPersistent(target, name)) return new PersistentTurn(target.id, name, target.baseUrl);
  }

  checkDestination(gateway: GatewayEndpoint, model: string, responses: boolean) {
    if (!responses || this.gatewayId !== gateway.id || this.endpoint !== gateway.baseUrl || this.modelId !== model) {
      throw new Error('Persistent mode stopped because the model or endpoint changed.');
    }
    if (Date.now() >= Math.min(this.deadline ?? Infinity, this.localEnd)) {
      throw new Error('Persistent mode deadline reached.');
    }
  }

  /** Keep provider items verbatim. Rebuilding an assistant message would lose phase and timing items. */
  prepare(messages: ChatMessagePayload[]) {
    if (!this.history.length) return { history: this.history, messages };
    const last = messages.findLastIndex(msg => msg.role === 'assistant');
    const delta = messages.slice(last + 1);
    const outputs = delta.filter(m => m.role === 'tool');
    if (last < 0 || delta.some(m => m.role !== 'user' && m.role !== 'tool') ||
        outputs.length !== this.calls.length || outputs.some((m, i) => m.tool_call_id !== this.calls[i])) {
      throw new Error('Persistent mode stopped because the tool history is incomplete.');
    }
    return { history: this.history, messages: delta };
  }

  accept(sent: Item[], output: Item[], ids: string[]) {
    const timing = output.filter(v => v.type === 'reasoning_deadline');
    for (const item of timing) {
      const end = typeof item.deadline === 'string' ? Date.parse(item.deadline) : NaN;
      if (!Number.isFinite(end) || (this.deadline !== undefined && end !== this.deadline)) return 'persistent_unconfirmed';
      this.deadline = end;
    }
    if (!this.deadline) return 'persistent_unconfirmed';
    if (this.deadline <= Date.now() && ids.length) return 'reasoning_deadline_exceeded';
    if (new Set(ids).size !== ids.length || ids.some(id => this.history.some(row => row.type === 'function_call' && row.call_id === id))) {
      return 'persistent_unconfirmed';
    }
    this.history = [...sent, ...output];
    this.calls = ids;
    return undefined;
  }
}
