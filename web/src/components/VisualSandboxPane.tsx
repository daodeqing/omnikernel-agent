import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  ExternalLink,
  Image as ImageIcon,
  Monitor,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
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
}

interface SandboxRuntimeError {
  artifactId: string;
  message: string;
  line?: number;
  col?: number;
  stack?: string;
}

type ViewportPreset = 'desktop' | 'mobile' | 'poster';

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
}) => {
  const { locale, t } = useI18n();
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [compareOpen, setCompareOpen] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [capturing, setCapturing] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [runtimeError, setRuntimeError] = useState<SandboxRuntimeError | null>(null);
  const compareRef = useRef<HTMLDivElement | null>(null);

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

  const baselineSnapUrl =
    snapshotUrl(prevArtifact?.snapshot_path) || snapshotUrl(activeArtifact?.snapshot_path);

  useEffect(() => {
    setRuntimeError(null);
  }, [activeArtifact?.id, activeArtifact?.created_at]);

  useEffect(() => {
    const onWindowMessage = (event: MessageEvent) => {
      const payload = event.data as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type !== 'omnikernel:sandbox-error') return;
      const errArtifactId = typeof payload.artifactId === 'string' ? payload.artifactId : '';
      if (activeArtifact?.id && errArtifactId && errArtifactId !== activeArtifact.id) {
        return;
      }
      const message =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Script error';
      setRuntimeError({
        artifactId: errArtifactId || activeArtifact?.id || '',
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
    if (!sandboxUrl || !activeArtifact) return;
    const handledByTauri = await openTauriSandboxWindow(sandboxUrl, activeArtifact.title);
    if (handledByTauri) return;
    window.open(sandboxUrl, '_blank', 'popup=yes,width=1080,height=760,noopener,noreferrer');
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
      const artifactInfo = activeArtifact
        ? `${activeArtifact.title} (${activeArtifact.entry_file})`
        : runtimeError.artifactId;
      const prompt =
        locale === 'en'
          ? `The live preview "${artifactInfo}" threw a runtime error${loc}:\n\`\`\`\n${runtimeError.message}${runtimeError.stack ? `\n${runtimeError.stack.slice(0, 800)}` : ''}\n\`\`\`\nPlease inspect the file, fix the bug, and update the artifact cleanly.`
          : `实时预览作品「${artifactInfo}」运行时出现脚本报错${loc}：\n\`\`\`\n${runtimeError.message}${runtimeError.stack ? `\n${runtimeError.stack.slice(0, 800)}` : ''}\n\`\`\`\n请定位原因并修复文件，更新预览作品。`;
      await onFixRuntimeError(prompt);
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="h-full flex flex-col min-w-0 bg-[var(--bg-canvas)] text-[var(--fg-primary)] overflow-hidden">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex items-center p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px]">
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            className={`omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] cursor-pointer ${
              viewport === 'desktop'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.sandbox.viewportDesktop}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            className={`omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] cursor-pointer ${
              viewport === 'mobile'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.sandbox.viewportMobile}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewport('poster')}
            className={`omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] cursor-pointer ${
              viewport === 'poster'
                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)] font-medium border border-[var(--border-subtle)]'
                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)] border border-transparent'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.sandbox.viewportPoster}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <button
            type="button"
            disabled={!activeArtifact}
            onClick={() => setCompareOpen((v) => !v)}
            className={`omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] border disabled:opacity-40 cursor-pointer ${
              compareOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.sandbox.compareSnapshots}</span>
          </button>

          <button
            type="button"
            disabled={!activeArtifact}
            onClick={() => void handlePopout()}
            title={t.sandbox.popoutWindow}
            className="omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] disabled:opacity-40 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.sandbox.popoutWindow}</span>
          </button>
        </div>
      </div>

      {/* Main Live Canvas Stage */}
      <div className="flex-1 overflow-auto p-3.5 flex items-center justify-center bg-[var(--bg-canvas)] min-h-0">
        {!activeArtifact || !sandboxUrl ? (
          <div className="text-center max-w-sm space-y-3 text-xs text-[var(--fg-muted)] p-5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <Sparkles className="w-7 h-7 mx-auto text-[var(--accent)] opacity-80" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[var(--fg-primary)]">{t.sandbox.emptyTitle}</p>
            <p className="leading-relaxed">{t.sandbox.emptySubtitle}</p>
            {onQuickCreatePreview && (
              <button
                type="button"
                onClick={onQuickCreatePreview}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium hover:opacity-90 cursor-pointer"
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
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1 rounded-full bg-[var(--accent)] text-[var(--bg-canvas)] shadow">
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
          className="mx-3 mb-2.5 px-3 py-2 rounded-xl border border-[var(--status-danger)]/55 bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--bg-surface))] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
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
              <span className="omni-mono text-[11px] text-[var(--fg-primary)] break-all">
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
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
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

      {/* Footer / Artifact Version Stepper */}
      {activeArtifact && (
        <div className="px-3.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium shrink-0">
              {t.sandbox.liveBadge}
            </span>
            {artifacts.length > 1 ? (
              <div className="flex items-center gap-1 overflow-x-auto max-w-[260px]">
                {artifacts.map((art, i) => (
                  <button
                    key={art.id}
                    type="button"
                    onClick={() => onSelectArtifact(art.id)}
                    className={`px-2 py-0.5 rounded-[var(--radius-sm)] border text-[11px] truncate max-w-[120px] cursor-pointer ${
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
              <span className="font-medium truncate max-w-[220px]">{activeArtifact.title}</span>
            )}
            <span className="text-[11px] omni-mono text-[var(--fg-muted)] truncate">
              {activeArtifact.entry_file}
            </span>
          </div>

          <button
            type="button"
            disabled={capturing}
            onClick={() => void handleCapture()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[11px] disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Camera className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
            <span>{capturing ? t.sandbox.capturing : t.sandbox.captureSnapshot}</span>
          </button>
        </div>
      )}
    </div>
  );
};
