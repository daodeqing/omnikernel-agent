import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Monitor,
  RefreshCw,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { ArtifactRecord } from '../../../src/types';
import { buildAuthorizedUrl, openTauriSandboxWindow, resolveDaemonUrl } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface VisualSandboxPaneProps {
  artifacts: ArtifactRecord[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onCaptureSnapshot: (artifactId: string) => Promise<void>;
  onQuickCreatePreview?: () => void;
  onFixRuntimeError?: (summaryPrompt: string) => Promise<void>;
  devServerUrl?: string;
  onChangeDevServerUrl?: (nextUrl: string) => void;
}

interface SandboxRuntimeError {
  artifactId: string;
  message: string;
  line?: number;
  col?: number;
  stack?: string;
}

interface SandboxConsoleEntry {
  id: number;
  level: 'log' | 'warn' | 'error';
  message: string;
  ts: number;
}

type ViewportPreset = 'desktop' | 'mobile' | 'poster';

export function validateCrossOriginLocalDevUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'URL is empty' };
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// or https:// local URLs are allowed' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    return { ok: false, error: 'Only 127.0.0.1 or localhost Dev Server URLs are allowed' };
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Explicit port is required (e.g. http://127.0.0.1:5173)' };
  }
  // Security invariant: NEVER embed OmniKernel's own origin inside the Dev Server iframe
  if (typeof window !== 'undefined' && parsed.origin === window.location.origin) {
    return { ok: false, error: 'Cannot embed OmniKernel own origin in Dev Server preview' };
  }
  return { ok: true, url: parsed.toString() };
}

function snapshotUrl(snapshotPath: string | null | undefined): string | null {
  if (!snapshotPath) return null;
  const parts = snapshotPath.split(/[\\/]/);
  const filename = parts[parts.length - 1];
  if (!filename) return null;
  return buildAuthorizedUrl(resolveDaemonUrl(`/snapshots/${encodeURIComponent(filename)}`));
}

export const VisualSandboxPane: React.FC<VisualSandboxPaneProps> = ({
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  onCaptureSnapshot,
  onQuickCreatePreview,
  onFixRuntimeError,
  devServerUrl = '',
  onChangeDevServerUrl,
}) => {
  const { locale, t } = useI18n();
  const isEn = locale === 'en';
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [compareOpen, setCompareOpen] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [capturing, setCapturing] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [runtimeError, setRuntimeError] = useState<SandboxRuntimeError | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleLogs, setConsoleLogs] = useState<SandboxConsoleEntry[]>([]);
  const [devUrlInput, setDevUrlInput] = useState(devServerUrl);
  const [devUrlError, setDevUrlError] = useState<string | null>(null);
  const [devReloadNonce, setDevReloadNonce] = useState(0);
  const compareRef = useRef<HTMLDivElement | null>(null);
  const consoleSeqRef = useRef(0);

  useEffect(() => {
    setDevUrlInput(devServerUrl);
    setDevUrlError(null);
  }, [devServerUrl]);

  const activeIndex = useMemo(() => {
    if (artifacts.length === 0) return -1;
    const idx = artifacts.findIndex((a) => a.id === activeArtifactId);
    return idx >= 0 ? idx : artifacts.length - 1;
  }, [artifacts, activeArtifactId]);

  const activeArtifact = activeIndex >= 0 ? artifacts[activeIndex] : undefined;
  const prevArtifact = activeIndex > 0 ? artifacts[activeIndex - 1] : activeArtifact;

  const sandboxUrl = activeArtifact
    ? buildAuthorizedUrl(resolveDaemonUrl(`/sandbox/${encodeURIComponent(activeArtifact.id)}`))
    : null;

  const activeDevServerUrl = useMemo(() => {
    if (!devServerUrl) return null;
    const v = validateCrossOriginLocalDevUrl(devServerUrl);
    return v.ok ? v.url : null;
  }, [devServerUrl]);

  const baselineSnapUrl =
    snapshotUrl(prevArtifact?.snapshot_path) || snapshotUrl(activeArtifact?.snapshot_path);

  useEffect(() => {
    setRuntimeError(null);
    setConsoleLogs([]);
  }, [activeArtifact?.id, activeArtifact?.created_at]);

  useEffect(() => {
    const onWindowMessage = (event: MessageEvent) => {
      const payload = event.data as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') return;
      const msgArtifactId = typeof payload.artifactId === 'string' ? payload.artifactId : '';
      if (activeArtifact?.id && msgArtifactId && msgArtifactId !== activeArtifact.id) {
        return;
      }

      if (payload.type === 'omnikernel:sandbox-console') {
        const lvl =
          payload.level === 'warn' || payload.level === 'error' ? payload.level : 'log';
        const message =
          typeof payload.message === 'string' ? payload.message : String(payload.message ?? '');
        if (!message) return;
        const nextEntry: SandboxConsoleEntry = {
          id: ++consoleSeqRef.current,
          level: lvl,
          message,
          ts: typeof payload.ts === 'number' ? payload.ts : Date.now(),
        };
        setConsoleLogs((prev) => [...prev.slice(-99), nextEntry]);
        return;
      }

      if (payload.type !== 'omnikernel:sandbox-error') return;
      const message =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Script error';
      setRuntimeError({
        artifactId: msgArtifactId || activeArtifact?.id || '',
        message,
        line: typeof payload.line === 'number' ? payload.line : undefined,
        col: typeof payload.col === 'number' ? payload.col : undefined,
        stack: typeof payload.stack === 'string' ? payload.stack : undefined,
      });
    };
    window.addEventListener('message', onWindowMessage);
    return () => window.removeEventListener('message', onWindowMessage);
  }, [activeArtifact?.id]);

  const handlePopout = async () => {
    const targetUrl = activeDevServerUrl || sandboxUrl;
    const targetTitle = activeDevServerUrl
      ? `Dev Server (${activeDevServerUrl})`
      : activeArtifact?.title || 'Preview';
    if (!targetUrl) return;
    const handledByTauri = await openTauriSandboxWindow(targetUrl, targetTitle);
    if (handledByTauri) return;
    window.open(targetUrl, '_blank', 'popup=yes,width=1080,height=760,noopener,noreferrer');
  };

  const handleApplyDevUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!devUrlInput.trim()) {
      setDevUrlError(null);
      onChangeDevServerUrl?.('');
      return;
    }
    const res = validateCrossOriginLocalDevUrl(devUrlInput);
    if (!res.ok) {
      setDevUrlError(res.error);
      return;
    }
    setDevUrlError(null);
    setDevUrlInput(res.url);
    onChangeDevServerUrl?.(res.url);
  };

  const handleCapture = async () => {
    if (!activeArtifact) return;
    setCapturing(true);
    try {
      await onCaptureSnapshot(activeArtifact.id);
    } finally {
      setCapturing(false);
    }
  };

  const handleComparePointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1 && e.type !== 'pointerdown') return;
    const rect = compareRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = Math.min(95, Math.max(5, ((e.clientX - rect.left) / rect.width) * 100));
    setSplitPct(pct);
  };

  const handleAskFix = async () => {
    if (!runtimeError || !onFixRuntimeError || fixing) return;
    setFixing(true);
    try {
      const loc =
        runtimeError.line !== undefined
          ? ` (${runtimeError.line}${runtimeError.col !== undefined ? `:${runtimeError.col}` : ''})`
          : '';
      const artifactLabel = activeArtifact ? activeArtifact.title : runtimeError.artifactId;
      const prompt =
        locale === 'en'
          ? `The live preview "${artifactLabel}" threw a runtime error${loc}:\n\`\`\`\n${runtimeError.message}${runtimeError.stack ? `\n${runtimeError.stack.slice(0, 800)}` : ''}\n\`\`\`\nPlease inspect the artifact source, fix the bug, and update the preview.`
          : `实时预览作品「${artifactLabel}」运行时出现脚本报错${loc}：\n\`\`\`\n${runtimeError.message}${runtimeError.stack ? `\n${runtimeError.stack.slice(0, 800)}` : ''}\n\`\`\`\n请定位原因并修复，更新预览作品。`;
      await onFixRuntimeError(prompt);
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="h-full flex flex-col min-w-0 bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Wrap-Safe Top Toolbar (zero horizontal clipping at 1440px and split widths) */}
      <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="inline-flex flex-nowrap items-center p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            title={t.sandbox.viewportDesktop}
            className={`omni-touch-target inline-flex items-center gap-1 px-1.5 py-1 rounded-[4px] whitespace-nowrap cursor-pointer ${
              viewport === 'desktop'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <Monitor className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{t.sandbox.viewportDesktop}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            title={t.sandbox.viewportMobile}
            className={`omni-touch-target inline-flex items-center gap-1 px-1.5 py-1 rounded-[4px] whitespace-nowrap cursor-pointer ${
              viewport === 'mobile'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{t.sandbox.viewportMobile}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewport('poster')}
            title={t.sandbox.viewportPoster}
            className={`omni-touch-target inline-flex items-center gap-1 px-1.5 py-1 rounded-[4px] whitespace-nowrap cursor-pointer ${
              viewport === 'poster'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{t.sandbox.viewportPoster}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 text-[11px] shrink-0">
          <button
            type="button"
            disabled={!activeArtifact}
            onClick={() => setCompareOpen((v) => !v)}
            title={t.sandbox.compareSnapshots}
            className={`omni-touch-target inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap disabled:opacity-40 cursor-pointer ${
              compareOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{t.sandbox.compareSnapshots}</span>
          </button>

          <button
            type="button"
            disabled={!activeArtifact && !activeDevServerUrl}
            onClick={() => void handlePopout()}
            title={t.sandbox.popoutWindow}
            className="omni-touch-target inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] whitespace-nowrap disabled:opacity-40 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{t.sandbox.popoutWindow}</span>
          </button>
        </div>
      </div>

      {/* Cross-Origin Local Dev Server URL Bar (strictly 127.0.0.1/localhost, zero same-origin proxy) */}
      {onChangeDevServerUrl && (
        <form
          onSubmit={handleApplyDevUrl}
          className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center gap-1.5 text-[11px] shrink-0"
          data-testid="dev-server-url-bar"
        >
          <Globe className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          <input
            type="text"
            value={devUrlInput}
            onChange={(e) => {
              setDevUrlInput(e.target.value);
              if (devUrlError) setDevUrlError(null);
            }}
            placeholder={
              isEn
                ? 'Local Dev Server URL (e.g. http://127.0.0.1:5173)'
                : '本地开发服务地址（如 http://127.0.0.1:5173）'
            }
            className="flex-1 min-w-[160px] px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer shrink-0"
          >
            {isEn ? 'Connect' : '预览'}
          </button>
          {activeDevServerUrl && (
            <>
              <button
                type="button"
                onClick={() => setDevReloadNonce((n) => n + 1)}
                title={isEn ? 'Reload Dev Server' : '刷新预览'}
                className="p-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setDevUrlInput('');
                  setDevUrlError(null);
                  onChangeDevServerUrl('');
                }}
                title={isEn ? 'Back to Sandbox Artifacts' : '切回单文件画布'}
                className="p-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </>
          )}
          {devUrlError && (
            <span className="w-full text-[10px] text-[var(--status-danger)]">{devUrlError}</span>
          )}
        </form>
      )}

      {/* Main Live Canvas Stage */}
      <div className="flex-1 overflow-auto p-3.5 flex items-center justify-center bg-[var(--bg-canvas)] min-h-0">
        {activeDevServerUrl ? (
          <div
            className={`h-full rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-md)] overflow-hidden transition-all duration-200 ${
              viewport === 'desktop'
                ? 'w-full'
                : viewport === 'mobile'
                  ? 'w-[390px] max-w-full'
                  : 'w-auto max-w-full aspect-[4/3]'
            }`}
          >
            <iframe
              key={`${activeDevServerUrl}-${devReloadNonce}`}
              data-testid="cross-origin-dev-iframe"
              title={`Local Dev Server ${activeDevServerUrl}`}
              src={activeDevServerUrl}
              referrerPolicy="no-referrer"
              className="w-full h-full border-0 bg-[var(--bg-canvas)]"
            />
          </div>
        ) : !activeArtifact || !sandboxUrl ? (
          <div className="text-center max-w-sm space-y-3 text-xs text-[var(--fg-muted)] p-5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <Sparkles className="w-7 h-7 mx-auto text-[var(--accent)] opacity-80" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[var(--fg-primary)]">{t.sandbox.emptyTitle}</p>
            <p className="leading-relaxed">{t.sandbox.emptySubtitle}</p>
            {onQuickCreatePreview && (
              <button
                type="button"
                onClick={onQuickCreatePreview}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{t.sandbox.quickCreateBtn}</span>
              </button>
            )}
          </div>
        ) : compareOpen ? (
          <div
            ref={compareRef}
            onPointerDown={handleComparePointer}
            onPointerMove={handleComparePointer}
            className="relative w-full h-full min-h-[320px] rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden select-none cursor-ew-resize"
          >
            <iframe
              title={activeArtifact.title}
              src={sandboxUrl}
              sandbox="allow-scripts allow-forms allow-modals"
              className="w-full h-full border-0 bg-[var(--bg-canvas)] pointer-events-none"
            />
            <div
              className="absolute inset-0 overflow-hidden bg-[var(--bg-elevated)] border-r border-[var(--accent)]"
              style={{ width: `${splitPct}%` }}
            >
              {baselineSnapUrl ? (
                <img
                  src={baselineSnapUrl}
                  alt={t.sandbox.prevSnapshotLabel}
                  className="w-full h-full object-contain pointer-events-none"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center p-4 text-xs text-[var(--fg-muted)] text-center">
                  {t.sandbox.noBaselineSnap}
                </div>
              )}
            </div>
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-[var(--accent)] pointer-events-none"
              style={{ left: `${splitPct}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow">
                <ArrowLeftRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              </div>
            </div>
            <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] text-[10px] text-[var(--fg-muted)]">
              {t.sandbox.prevSnapshotLabel}
            </span>
            <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] text-[10px] text-[var(--accent)]">
              {t.sandbox.liveFrameLabel}
            </span>
          </div>
        ) : (
          <div
            className={`h-full rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-md)] overflow-hidden transition-all duration-200 ${
              viewport === 'desktop'
                ? 'w-full'
                : viewport === 'mobile'
                  ? 'w-[390px] max-w-full'
                  : 'w-auto max-w-full aspect-[4/3]'
            }`}
          >
            <iframe
              key={`${activeArtifact.id}-${activeArtifact.created_at}`}
              title={activeArtifact.title}
              src={sandboxUrl}
              sandbox="allow-scripts allow-forms allow-modals"
              className="w-full h-full border-0 bg-[var(--bg-canvas)]"
            />
          </div>
        )}
      </div>

      {/* Captured Runtime JS Error Banner */}
      {runtimeError && (
        <div
          data-testid="sandbox-runtime-error"
          className="mx-3 mb-2 px-3 py-2 rounded-xl border border-[var(--status-danger)]/55 bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--bg-surface))] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertTriangle
              className="w-4 h-4 text-[var(--status-danger)] shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
            <div className="min-w-0">
              <span className="font-semibold text-[var(--status-danger)]">
                {t.sandbox.runtimeErrorPrefix}
              </span>
              <span className="omni-mono text-[11px] text-[var(--fg-primary)] break-words">
                {runtimeError.message}
                {runtimeError.line !== undefined ? ` (L${runtimeError.line})` : ''}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onFixRuntimeError && (
              <button
                type="button"
                data-testid="sandbox-fix-error-btn"
                disabled={fixing}
                onClick={() => void handleAskFix()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Wrench className="w-3 h-3" strokeWidth={1.5} />
                <span>{t.sandbox.fixWithAi}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setRuntimeError(null)}
              title={t.sandbox.dismissError}
              aria-label={t.sandbox.dismissError}
              className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Live Console Output Panel */}
      {consoleOpen && (
        <div
          data-testid="sandbox-console-panel"
          className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] max-h-36 flex flex-col shrink-0"
        >
          <div className="px-3 py-1 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
            <span className="font-medium inline-flex items-center gap-1.5">
              <Terminal className="w-3 h-3 text-[var(--accent)]" strokeWidth={1.5} />
              <span>{t.sandbox.consoleToggle}</span>
            </span>
            <button
              type="button"
              onClick={() => setConsoleLogs([])}
              className="inline-flex items-center gap-1 hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.sandbox.clearConsole}</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-3 py-1.5 space-y-1 omni-mono text-[11px]">
            {consoleLogs.length === 0 ? (
              <div className="text-[var(--fg-muted)] py-2">{t.sandbox.consoleEmpty}</div>
            ) : (
              consoleLogs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 leading-4">
                  <span
                    className={`uppercase text-[10px] font-semibold shrink-0 ${
                      entry.level === 'error'
                        ? 'text-[var(--status-danger)]'
                        : entry.level === 'warn'
                          ? 'text-[var(--status-warn)]'
                          : 'text-[var(--accent)]'
                    }`}
                  >
                    {entry.level}
                  </span>
                  <span className="text-[var(--fg-primary)] break-words min-w-0 flex-1">
                    {entry.message}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Single-Row Footer / Artifact Selector + Console + Snapshot */}
      {activeArtifact && (
        <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-nowrap items-center justify-between gap-2 text-xs shrink-0 overflow-x-auto">
          <div className="flex flex-nowrap items-center gap-2 min-w-0">
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium whitespace-nowrap shrink-0">
              {t.sandbox.liveBadge}
            </span>
            {artifacts.length > 1 ? (
              <div className="flex flex-nowrap items-center gap-1 overflow-x-auto max-w-[260px]">
                {artifacts.map((art, i) => (
                  <button
                    key={art.id}
                    type="button"
                    onClick={() => onSelectArtifact(art.id)}
                    className={`px-2 py-0.5 rounded-[var(--radius-sm)] border text-[11px] truncate max-w-[120px] whitespace-nowrap cursor-pointer ${
                      art.id === activeArtifact.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)]'
                    }`}
                  >
                    #{i + 1} {art.title}
                  </button>
                ))}
              </div>
            ) : (
              <span className="font-medium truncate max-w-[240px]" title={activeArtifact.title}>
                {activeArtifact.title}
              </span>
            )}
          </div>

          <div className="flex flex-nowrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="sandbox-console-toggle"
              onClick={() => setConsoleOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border text-[11px] whitespace-nowrap cursor-pointer ${
                consoleOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
              }`}
            >
              <Terminal className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.sandbox.consoleToggle}</span>
              {consoleLogs.length > 0 && (
                <span className="px-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] tabular-nums">
                  {consoleLogs.length}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={capturing}
              onClick={() => void handleCapture()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[11px] whitespace-nowrap disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Camera className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              <span>{capturing ? t.sandbox.capturing : t.sandbox.captureSnapshot}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
