import type { StreamEvent, StreamEventType } from '../types.js';

const DEFAULT_MAX_EVENTS_PER_SESSION = 2000;

/**
 * Per-session ring buffer of structured streaming events with monotonic `seq` numbers
 * to support lossless WebSocket reconnect/resume (`lastSeq`) across refreshes and mobile handoffs.
 */
export class StreamBuffer {
  private readonly maxEventsPerSession: number;
  private readonly buffers = new Map<string, StreamEvent[]>();
  private readonly seqCounters = new Map<string, number>();
  private readonly listeners = new Set<(event: StreamEvent) => void>();

  constructor(maxEventsPerSession: number = DEFAULT_MAX_EVENTS_PER_SESSION) {
    this.maxEventsPerSession = Math.max(1, Math.floor(maxEventsPerSession));
  }

  push(
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ): StreamEvent {
    const nextSeq = (this.seqCounters.get(sessionId) ?? 0) + 1;
    this.seqCounters.set(sessionId, nextSeq);

    const event: StreamEvent = {
      seq: nextSeq,
      sessionId,
      timestamp: Date.now(),
      type,
      payload,
    };

    let list = this.buffers.get(sessionId);
    if (!list) {
      list = [];
      this.buffers.set(sessionId, list);
    }

    list.push(event);
    if (list.length > this.maxEventsPerSession) {
      const overflow = list.length - this.maxEventsPerSession;
      list.splice(0, overflow);
    }

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never allow a single broken subscriber to interrupt stream buffering or other clients
      }
    }

    return event;
  }

  getSince(sessionId: string, lastSeq: number): StreamEvent[] {
    const list = this.buffers.get(sessionId);
    if (!list || list.length === 0) {
      return [];
    }
    const threshold = Number.isFinite(lastSeq) ? lastSeq : 0;
    const result: StreamEvent[] = [];
    for (const event of list) {
      if (event.seq > threshold) {
        result.push(event);
      }
    }
    // `list` is appended monotonically, so `result` is strictly ascending by `seq`.
    return result;
  }

  getLatestSeq(sessionId: string): number {
    return this.seqCounters.get(sessionId) ?? 0;
  }

  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clearSession(sessionId: string): void {
    this.buffers.delete(sessionId);
  }
}
