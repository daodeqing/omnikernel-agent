import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, ShieldAlert, Smartphone, X } from 'lucide-react';
import type { MobilePairingInfo } from '../lib/api';
import { generateQrCode } from '../lib/qr';

export interface MobileQrModalProps {
  open: boolean;
  pairing: MobilePairingInfo | null;
  loading: boolean;
  onEnableLanRemote: () => Promise<void>;
  onClose: () => void;
}

export const MobileQrModal: React.FC<MobileQrModalProps> = ({
  open,
  pairing,
  loading,
  onEnableLanRemote,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const [enabling, setEnabling] = useState(false);

  const qr = useMemo(() => {
    if (!pairing?.url) return null;
    return generateQrCode(pairing.url);
  }, [pairing?.url]);

  if (!open) return null;

  const handleCopy = () => {
    if (!pairing?.url) return;
    navigator.clipboard?.writeText(pairing.url).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleEnableLan = async () => {
    setEnabling(true);
    try {
      await onEnableLanRemote();
    } finally {
      setEnabling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[color-mix(in_srgb,var(--bg-canvas)_74%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="手机局域网扫码遥控"
    >
      <div className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold">手机局域网扫码遥控 (/mobile)</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭手机配对弹窗"
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {loading || !pairing ? (
            <div className="py-10 text-center text-[var(--fg-muted)]">
              正在探测局域网接口与生成一次性 Token 二维码...
            </div>
          ) : (
            <>
              {!pairing.allowedLan && (
                <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] space-y-2.5">
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                    <span className="leading-relaxed">
                      当前处于默认最严防 RCE 模式（仅监听 127.0.0.1）。如需手机通过局域网访问，请显式开启 LAN 遥控（仍强制 Bearer Token 鉴权）。
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={enabling}
                    onClick={handleEnableLan}
                    className="w-full py-1.5 rounded-[var(--radius-sm)] bg-[var(--status-warn)] text-[var(--bg-canvas)] font-medium cursor-pointer"
                  >
                    {enabling ? '开启中...' : '显式开启局域网手机遥控'}
                  </button>
                </div>
              )}

              {qr && (
                <div className="flex justify-center">
                  <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--fg-primary)]">
                    <svg
                      viewBox={`0 0 ${qr.size} ${qr.size}`}
                      className="w-48 h-48 block"
                      role="img"
                      aria-label="手机遥控配对二维码"
                    >
                      <rect width={qr.size} height={qr.size} fill="var(--fg-primary)" />
                      <path d={qr.pathD} fill="var(--bg-canvas)" />
                    </svg>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <span className="text-[11px] text-[var(--fg-muted)] block">
                  离线本地生成二维码（0 外部网络请求）· 手机扫码即连：
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={pairing.url}
                    className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" strokeWidth={1.5} />
                    ) : (
                      <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                    )}
                    <span>{copied ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-[var(--fg-muted)] pt-2.5 border-t border-[var(--border-subtle)]">
                <span>
                  LAN: <code className="omni-mono">{pairing.lanHost}:{pairing.port}</code>
                </span>
                <a
                  href={pairing.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                >
                  <span>直接预览 /mobile</span>
                  <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
