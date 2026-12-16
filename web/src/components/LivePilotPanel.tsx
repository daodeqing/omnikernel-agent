import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  Hand,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import type {
  LivePilotAuditRecord,
  LivePilotCapabilities,
  LivePilotSessionView,
} from '../../../src/types';
import { WindowControl } from './WindowControl';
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
  const [error, setError] = useState<string | null>(null);

  const activePilot = sessions.find(s => s.state !== 'stopped' && s.state !== 'emergency_stopped') ?? null;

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

  useEffect(() => {
    if (!enabled) return;
    const changed = () => void refresh();
    window.addEventListener('omni:desktop-changed', changed);
    return () => window.removeEventListener('omni:desktop-changed', changed);
  }, [refresh, enabled]);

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
            {isEn ? 'Computer control' : '电脑控制'}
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
          <span>{isEn ? 'Refresh' : '刷新'}</span>
        </button>
      </div>

      {!enabled && (
        <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
          <p className="m-0 text-[var(--fg-muted)] leading-relaxed">
            {isEn
              ? 'Enable to check availability. You choose a window before reading its controls. Each change requires approval.'
              : '开启后先检查系统是否支持。你选好窗口后才会读取控件，每次改动都需要确认。'}
          </p>
          {onEnableGene && (
            <button
              type="button"
              data-testid="enable-pilot" onClick={() => void onEnableGene()}
              className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
            >
              {isEn ? 'Enable computer control' : '开启电脑控制'}
            </button>
          )}
        </div>
      )}

      {enabled && caps && (
        <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="omni-mono px-1.5 py-0.5 rounded bg-[var(--bg-elevated)]">
              {caps.platform === 'win32' ? 'Windows' : caps.platform === 'darwin' ? 'macOS' : caps.platform}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)]">
              {caps.effectiveMode === 'selected_window' ? (isEn ? 'Selected window' : '仅所选窗口') : (isEn ? 'Unavailable' : '暂不可用')}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]">
              {isEn ? 'No coordinate clicks' : '禁止按坐标点击'}
            </span>
          </div>
          <p className="m-0 text-[11px] text-[var(--fg-muted)]">{isEn ? caps.reason :
            caps.effectiveMode === 'selected_window' ? '读取窗口控件，不截屏，不发送全局按键。' : '当前无法读取窗口。请使用包含电脑控制组件的 Windows 桌面版，确保已解锁桌面。'}</p>

          {caps.effectiveMode === 'selected_window' && (
            <WindowControl key={activePilot?.pilotSessionId ?? 'select'} sessionId={sessionId}
              pilotId={activePilot?.effectiveMode === 'selected_window' ? activePilot.pilotSessionId : undefined}
              refresh={refresh} />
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
