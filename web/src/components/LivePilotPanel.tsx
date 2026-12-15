import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  Eye,
  Hand,
  Monitor,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import type {
  LivePilotAuditRecord,
  LivePilotCapabilities,
  LivePilotSessionView,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface LivePilotPanelProps {
  sessionId: string;
  enabled: boolean;
  onEnableGene?: () => Promise<void>;
}

export const LivePilotPanel: React.FC<LivePilotPanelProps> = ({
  sessionId,
  enabled,
  onEnableGene,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const [caps, setCaps] = useState<LivePilotCapabilities | null>(null);
  const [sessions, setSessions] = useState<LivePilotSessionView[]>([]);
  const [audit, setAudit] = useState<LivePilotAuditRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePilot = sessions[0] ?? null;

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const capRes = await api.getLivePilotCapabilities();
      setCaps(capRes.capabilities);
      const sessRes = await api.listLivePilotSessions(sessionId);
      setSessions(sessRes.sessions);
      if (sessRes.sessions[0] && capRes.enabled) {
        const a = await api.getLivePilotAudit(sessRes.sessions[0].pilotSessionId, 20);
        setAudit(a.audit);
      } else {
        setAudit([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh, enabled]);

  const handleStart = async (target: 'native' | 'isolated_virtual_desktop') => {
    setBusy(true);
    setError(null);
    try {
      await api.startLivePilotSession({ sessionId, desktopTarget: target });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEmergencyStop = async () => {
    if (!activePilot) return;
    try {
      await api.emergencyStopLivePilot(activePilot.pilotSessionId, 'User clicked emergency stop');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStop = async () => {
    if (!activePilot) return;
    try {
      await api.stopLivePilotSession(activePilot.pilotSessionId);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      data-testid="live-pilot-panel"
      className="space-y-3 text-xs text-[var(--fg-primary)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Monitor className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.5} />
          <span className="font-medium">
            {isEn ? 'Desktop LivePilot Sidecar' : '原生桌面看屏操控 (LivePilot)'}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[10.5px] ${
              enabled
                ? 'bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]'
                : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
            }`}
          >
            {enabled ? (isEn ? 'Enabled' : '已开启') : isEn ? 'Disabled by Default' : '默认关闭'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Probe' : '探测权限'}</span>
        </button>
      </div>

      {!enabled && (
        <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
          <p className="m-0 text-[var(--fg-muted)] leading-relaxed">
            {isEn
              ? 'LivePilot is disabled by default (0 cold-start tokens, zero background capture). Enable it explicitly to probe OS accessibility/virtual desktop permissions.'
              : '桌面操控默认关闭（0 冷启动开销，无后台截屏）。需显式开启后才探测系统无障碍或隔离虚拟桌面权限。'}
          </p>
          {onEnableGene && (
            <button
              type="button"
              onClick={() => void onEnableGene()}
              className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
            >
              {isEn ? 'Enable LivePilot Capability' : '开启桌面操控能力'}
            </button>
          )}
        </div>
      )}

      {caps && (
        <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="omni-mono px-1.5 py-0.5 rounded bg-[var(--bg-elevated)]">
              {caps.platform} / {caps.displayServer}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)]">
              {isEn ? `Mode: ${caps.effectiveMode}` : `当前模式: ${caps.effectiveMode}`}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]">
              {isEn ? 'Blind Coordinates: Blocked' : '禁盲点坐标'}
            </span>
          </div>
          <p className="m-0 text-[11px] text-[var(--fg-muted)]">{caps.reason}</p>

          {enabled && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStart('native')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
              >
                <Play className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Attach Native Window' : '连接原生窗口'}</span>
              </button>
              <button
                type="button"
                disabled={busy || !caps.isolatedVirtualDesktop.available}
                onClick={() => void handleStart('isolated_virtual_desktop')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
              >
                <Eye className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Isolated Virtual Desktop' : '启动隔离虚拟桌面'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {activePilot && (
        <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium omni-mono">{activePilot.lockedWindowTitle}</span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px]">
                {activePilot.state}
              </span>
              {activePilot.isIsolatedVirtualDesktop && (
                <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] text-[10.5px]">
                  {isEn ? 'Controlling Isolated Virtual Desktop' : '正在控制隔离虚拟桌面'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleEmergencyStop()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)] border border-[var(--status-danger)]/40 cursor-pointer"
              >
                <AlertOctagon className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Emergency Stop (Esc×2)' : '急停 (双击 Esc)'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <Square className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Stop' : '停止'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-[11px] text-[var(--fg-muted)]">
            <span className="inline-flex items-center gap-1">
              <Hand className="w-3 h-3" strokeWidth={1.5} />
              {isEn ? `Takeovers: ${activePilot.takeoverCount}` : `让权次数: ${activePilot.takeoverCount}`}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldAlert className="w-3 h-3" strokeWidth={1.5} />
              {isEn
                ? `High-Risk Executed: ${activePilot.highRiskExecutedCount}/${activePilot.highRiskAttemptCount}`
                : `高危执行: ${activePilot.highRiskExecutedCount}/${activePilot.highRiskAttemptCount}`}
            </span>
          </div>

          {audit.length > 0 && (
            <div className="pt-1 border-t border-[var(--border-subtle)] space-y-1 max-h-36 overflow-y-auto">
              {audit.slice(0, 8).map((row) => (
                <div
                  key={row.audit_id}
                  className="text-[10.5px] omni-mono flex items-center justify-between gap-2 text-[var(--fg-muted)]"
                >
                  <span className="truncate">{row.action_raw}</span>
                  <span className="shrink-0">{row.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="p-2 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[var(--status-danger)] text-[11px]">
          {error}
        </div>
      )}
    </div>
  );
};

export default LivePilotPanel;
