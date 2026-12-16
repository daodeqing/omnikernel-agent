import type { OmarchyPalette, StreamEvent, ThemeMode } from '../../../src/types';
import { getApiBaseUrl, getAuthToken } from './api';

export type WsConnectionState = 'disconnected' | 'connecting' | 'connected' | 'auth_error';

const OMARCHY_TOKEN_KEYS = [
  '--bg-canvas',
  '--bg-surface',
  '--bg-elevated',
  '--border-subtle',
  '--fg-primary',
  '--fg-muted',
  '--accent',
  '--accent-soft',
  '--status-ok',
  '--status-warn',
  '--status-danger',
  '--status-info',
];

function isHexLight(color: string | undefined): boolean | null {
  if (!color) return null;
  const clean = color.trim();
  if (!clean.startsWith('#')) return null;
  const hex = clean.slice(1);
  if (hex.length !== 6 && hex.length !== 3) return null;
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => c + c)
          .join('')
      : hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luma > 0.55;
}

/**
 * Applies Omarchy CSS custom properties directly on :root in < 1ms without React re-renders.
 */
export function applyOmarchyTokens(tokens: Record<string, string>): void {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  for (const [key, value] of Object.entries(tokens)) {
    if (key.startsWith('--') && typeof value === 'string' && value.trim().length > 0) {
      style.setProperty(key, value);
    }
  }
  const light = isHexLight(tokens['--bg-canvas']);
  if (light !== null) {
    style.setProperty('color-scheme', light ? 'light' : 'dark');
  }
}

export function clearOmarchyTokens(): void {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  for (const key of OMARCHY_TOKEN_KEYS) {
    style.removeProperty(key);
  }
  style.removeProperty('color-scheme');
}

export function applyThemeState(mode: ThemeMode, omarchyPalette?: OmarchyPalette | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (mode === 'omarchy' && omarchyPalette?.tokens && Object.keys(omarchyPalette.tokens).length > 0) {
    root.setAttribute('data-theme', 'omarchy');
    applyOmarchyTokens(omarchyPalette.tokens);
    return;
  }
  clearOmarchyTokens();
  const light = mode === 'light' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  root.setAttribute('data-theme', light ? 'light' : 'dark');
}

export class OmniWsClient {
  private ws: WebSocket | null = null;
  private activeSessionId = '';
  private lastSeqBySession = new Map<string, number>();
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private stopped = false;
  private themeMode: ThemeMode = 'omarchy';

  private eventListeners = new Set<(event: StreamEvent) => void>();
  private stateListeners = new Set<(state: WsConnectionState) => void>();
  private state: WsConnectionState = 'disconnected';

  setThemeMode(mode: ThemeMode): void {
    this.themeMode = mode;
  }

  getState(): WsConnectionState {
    return this.state;
  }

  getLastSeq(sessionId: string): number {
    return this.lastSeqBySession.get(sessionId) ?? 0;
  }

  onEvent(listener: (event: StreamEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onStateChange(listener: (state: WsConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  private setState(next: WsConnectionState): void {
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  connect(sessionId: string): void {
    this.stopped = false;
    this.activeSessionId = sessionId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.subscribe(sessionId);
      return;
    }
    this.openSocket();
  }

  subscribe(sessionId: string): void {
    this.activeSessionId = sessionId;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (!this.stopped) {
        this.openSocket();
      }
      return;
    }
    const lastSeq = this.getLastSeq(sessionId);
    this.ws.send(JSON.stringify({ type: 'subscribe', sessionId, lastSeq }));
  }

  disconnect(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'client disconnect');
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.setState('disconnected');
  }

  private buildWsUrl(): string {
    const token = getAuthToken();
    const base = getApiBaseUrl();
    let originWs = 'ws://127.0.0.1:18700';
    if (base) {
      try {
        const parsed = new URL(base);
        const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        originWs = `${proto}//${parsed.host}`;
      } catch {
        originWs = base.replace(/^http/i, 'ws').replace(/\/+$/, '');
      }
    } else if (
      typeof window !== 'undefined' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
      window.location.hostname !== 'tauri.localhost'
    ) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      originWs = `${proto}//${window.location.host}`;
    }
    const lastSeq = this.getLastSeq(this.activeSessionId);
    const params = new URLSearchParams();
    if (token) params.set('token', token);
    if (this.activeSessionId) params.set('sessionId', this.activeSessionId);
    params.set('lastSeq', String(lastSeq));
    return `${originWs}/ws?${params.toString()}`;
  }

  private openSocket(): void {
    if (this.stopped) return;
    const token = getAuthToken();
    if (!token) {
      this.setState('auth_error');
      return;
    }

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }

    this.setState('connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.buildWsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.reconnectAttempts = 0;
      this.setState('connected');
    };

    socket.onmessage = (msgEvent) => {
      if (typeof msgEvent.data !== 'string') return;
      let parsed: StreamEvent;
      try {
        parsed = JSON.parse(msgEvent.data) as StreamEvent;
      } catch {
        return;
      }
      if (!parsed || typeof parsed.type !== 'string') return;

      if (parsed.type === 'theme.omarchy_updated') {
        const palette = (parsed.payload?.palette ?? parsed.payload) as OmarchyPalette | undefined;
        if (palette?.tokens && this.themeMode === 'omarchy') {
          document.documentElement.setAttribute('data-theme', 'omarchy');
          applyOmarchyTokens(palette.tokens);
        }
      }

      if (parsed.sessionId && typeof parsed.seq === 'number') {
        const prev = this.lastSeqBySession.get(parsed.sessionId) ?? 0;
        if (parsed.seq <= prev && parsed.type !== 'theme.omarchy_updated') {
          return;
        }
        if (parsed.seq > prev) {
          this.lastSeqBySession.set(parsed.sessionId, parsed.seq);
        }
      }

      for (const listener of this.eventListeners) {
        listener(parsed);
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.stopped) {
        this.setState('disconnected');
        return;
      }
      if (ev.code === 1008 || ev.code === 4401) {
        this.setState('auth_error');
        return;
      }
      this.setState('disconnected');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer !== null) return;
    const delay = Math.min(15000, 500 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 8);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }
}
