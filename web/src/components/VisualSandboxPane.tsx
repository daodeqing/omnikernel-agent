import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Camera,
  ExternalLink,
  Image as ImageIcon,
  Monitor,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import type { ArtifactRecord } from '../../../src/types';
import { buildAuthorizedUrl, openTauriSandboxWindow, resolveDaemonUrl } from '../lib/api';

export interface VisualSandboxPaneProps {
  artifacts: ArtifactRecord[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onCaptureSnapshot: (artifactId: string) => Promise<void>;
  onQuickCreatePreview?: () => void;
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
}) => {
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [compareOpen, setCompareOpen] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [capturing, setCapturing] = useState(false);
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
            <span>桌面</span>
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
            <span>手机</span>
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
            <span>海报</span>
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
            <span>前后对比</span>
          </button>

          <button
            type="button"
            disabled={!activeArtifact}
            onClick={handlePopout}
            title="以独立桌面微应用窗口弹出"
            className="omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] disabled:opacity-40 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>独立窗口</span>
          </button>
        </div>
      </div>

      {/* Main Live Canvas Stage */}
      <div className="flex-1 overflow-auto p-3.5 flex items-center justify-center bg-[var(--bg-canvas)] min-h-0">
        {!activeArtifact || !sandboxUrl ? (
          <div className="text-center max-w-sm space-y-3 text-xs text-[var(--fg-muted)] p-5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <Sparkles className="w-7 h-7 mx-auto text-[var(--accent)] opacity-80" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[var(--fg-primary)]">
              实时交互视觉沙盒舞台 (SEP-1865)
            </p>
            <p className="leading-relaxed">
              当 Agent 通过 <code className="omni-mono text-[var(--accent)]">create_artifact</code>{' '}
              生成网页、小游戏或海报时，画面将在这里实时交互渲染，并支持 0-Token 本地截屏对比。
            </p>
            {onQuickCreatePreview && (
              <button
                type="button"
                onClick={onQuickCreatePreview}
                className="omni-touch-target inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)] hover:opacity-90 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>发起一个实时画布创作任务</span>
              </button>
            )}
          </div>
        ) : (
          <div
            ref={compareRef}
            onPointerDown={compareOpen ? handleComparePointer : undefined}
            onPointerMove={compareOpen ? handleComparePointer : undefined}
            className={`relative border border-[var(--border-subtle)] rounded-[var(--radius-md)] overflow-hidden bg-[var(--bg-surface)] ${
              viewport === 'desktop'
                ? 'w-full h-full min-h-[280px]'
                : viewport === 'mobile'
                  ? 'w-[390px] max-w-full h-[680px] max-h-full'
                  : 'w-[480px] max-w-full aspect-[3/4] max-h-full'
            }`}
          >
            <iframe
              key={sandboxUrl}
              src={sandboxUrl}
              title={activeArtifact.title}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              className="w-full h-full border-0 bg-[var(--bg-surface)]"
            />

            {compareOpen && (
              <>
                <div
                  className="absolute inset-y-0 left-0 overflow-hidden bg-[var(--bg-canvas)] pointer-events-none border-r border-[var(--accent)]"
                  style={{ width: `${splitPct}%` }}
                >
                  {baselineSnapUrl ? (
                    <img
                      src={baselineSnapUrl}
                      alt="历史快照对比"
                      className="h-full max-w-none object-cover"
                      style={{
                        width: compareRef.current ? `${compareRef.current.clientWidth}px` : '100%',
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center p-4 text-xs text-[var(--fg-muted)]">
                      尚无历史快照，点击右下角「手动截屏」即可生成对比基线。
                    </div>
                  )}
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded-[var(--radius-sm)] text-[10px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fg-primary)]">
                    旧快照 ({prevArtifact?.step_caption || `步 ${prevArtifact?.step_index ?? 1}`})
                  </span>
                </div>

                <div
                  className="absolute inset-y-0 w-1 bg-[var(--accent)] cursor-ew-resize flex items-center justify-center"
                  style={{ left: `calc(${splitPct}% - 2px)` }}
                >
                  <span className="w-5 h-7 rounded-full bg-[var(--accent)] text-[var(--bg-canvas)] flex items-center justify-center shadow">
                    <ArrowLeftRight className="w-3 h-3" strokeWidth={1.5} />
                  </span>
                </div>

                <span className="absolute top-2 right-2 px-2 py-0.5 rounded-[var(--radius-sm)] text-[10px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--accent)] pointer-events-none">
                  实时交互画面
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Step Filmstrip */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2 overflow-x-auto shrink-0">
        {artifacts.map((art) => {
          const active = art.id === activeArtifact?.id;
          const snap = snapshotUrl(art.snapshot_path);
          return (
            <button
              key={art.id}
              type="button"
              onClick={() => onSelectArtifact(art.id)}
              className={`omni-touch-target flex items-center gap-2 px-2 py-1 rounded-[var(--radius-sm)] border text-left shrink-0 max-w-[190px] cursor-pointer ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
              }`}
            >
              {snap ? (
                <img
                  src={snap}
                  alt={art.title}
                  className="w-9 h-7 object-cover rounded-[3px] border border-[var(--border-subtle)] shrink-0"
                />
              ) : (
                <span className="w-9 h-7 rounded-[3px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[10px] omni-mono flex items-center justify-center text-[var(--fg-muted)] shrink-0 tabular-nums">
                  #{art.step_index}
                </span>
              )}
              <div className="min-w-0">
                <div className="text-[11px] font-medium truncate text-[var(--fg-primary)]">
                  {art.step_caption || art.title}
                </div>
                <div className="text-[10px] text-[var(--fg-muted)] uppercase omni-mono">
                  {art.category}
                </div>
              </div>
            </button>
          );
        })}

        <button
          type="button"
          disabled={!activeArtifact || capturing}
          onClick={handleCapture}
          className="omni-touch-target inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] disabled:opacity-40 shrink-0 cursor-pointer"
        >
          <Camera className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span>{capturing ? '截屏中...' : '手动截屏'}</span>
        </button>
      </div>
    </div>
  );
};
