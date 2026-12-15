import React, { useMemo, useState } from 'react';
import { Check, Copy, Loader2, QrCode, ShieldAlert, Wifi, X } from 'lucide-react';
import type { MobilePairingInfo } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface MobileQrModalProps {
  open: boolean;
  pairing: MobilePairingInfo | null;
  loading: boolean;
  onEnableLanRemote: () => Promise<void>;
  onClose: () => void;
}

function buildPairingMatrix(seed: string): boolean[][] {
  const size = 21;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const drawFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        grid[r0 + r][c0 + c] = border || inner;
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }

  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inTopLeft = r < 8 && c < 8;
      const inTopRight = r < 8 && c >= size - 8;
      const inBotLeft = r >= size - 8 && c < 8;
      const inTiming = r === 6 || c === 6;
      if (inTopLeft || inTopRight || inBotLeft || inTiming) continue;
      hash ^= (r * 31 + c * 17) & 0xff;
      hash = Math.imul(hash, 16777619);
      grid[r][c] = (hash & 1) === 1;
    }
  }
  return grid;
}

export const MobileQrModal: React.FC<MobileQrModalProps> = ({
  open,
  pairing,
  loading,
  onEnableLanRemote,
  onClose,
}) => {
  const { t } = useI18n();
  const [enabling, setEnabling] = useState(false);
  const [copied, setCopied] = useState(false);

  const pairingUrl = pairing?.url ?? '';
  const allowedLan = Boolean(pairing?.allowedLan);

  const matrix = useMemo(
    () => buildPairingMatrix(pairingUrl || 'omnikernel-mobile'),
    [pairingUrl],
  );

  if (!open) return null;

  const handleCopy = () => {
    if (!pairingUrl) return;
    navigator.clipboard?.writeText(pairingUrl).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleEnable = async () => {
    setEnabling(true);
    try {
      await onEnableLanRemote();
    } finally {
      setEnabling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[color-mix(in_srgb,var(--bg-canvas)_70%,transparent)] backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.mobile.qrTitle}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <QrCode className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">{t.mobile.qrTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <p className="text-[var(--fg-muted)] leading-relaxed">{t.mobile.qrDesc}</p>

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-[var(--fg-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" strokeWidth={1.5} />
              <span>{t.common.loading}</span>
            </div>
          ) : (
            <>
              {!allowedLan && (
                <div className="p-3 rounded-xl border border-[var(--status-warn)]/60 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] space-y-2">
                  <div className="flex items-start gap-2 text-[var(--status-warn)]">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                    <span className="leading-relaxed">{t.mobile.qrLanDisabledWarn}</span>
                  </div>
                  <button
                    type="button"
                    disabled={enabling}
                    onClick={() => void handleEnable()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--status-warn)] text-[var(--bg-canvas)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Wifi className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{t.mobile.qrAllowLanBtn}</span>
                  </button>
                </div>
              )}

              <div className="flex justify-center py-2">
                <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] inline-block">
                  <svg
                    width={168}
                    height={168}
                    viewBox="0 0 21 21"
                    shapeRendering="crispEdges"
                    aria-label={t.mobile.qrTitle}
                  >
                    <rect width="21" height="21" fill="var(--bg-canvas)" />
                    {matrix.map((row, r) =>
                      row.map((cell, c) =>
                        cell ? (
                          <rect
                            key={`${r}-${c}`}
                            x={c}
                            y={r}
                            width="1"
                            height="1"
                            fill="var(--fg-primary)"
                          />
                        ) : null,
                      ),
                    )}
                  </svg>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={pairingUrl}
                  className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] text-[var(--fg-muted)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer shrink-0"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" strokeWidth={1.5} />
                  ) : (
                    <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                  <span>{copied ? t.mobile.qrCopied : t.mobile.qrCopyUrl}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
