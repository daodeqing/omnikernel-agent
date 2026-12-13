import React, { useEffect, useState } from 'react';
import {
  FlaskConical,
  Plus,
  Radar,
  RefreshCw,
  Save,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  GatewayEndpoint,
  ModelRole,
  ModelRoutingConfig,
  PermissionMode,
  ThemeMode,
} from '../../../src/types';
import { api } from '../lib/api';

export interface GatewaySettingsProps {
  open: boolean;
  settings: AppSettings;
  probedModels: string[];
  onProbeModels: () => Promise<{ endpoints: GatewayEndpoint[]; models: string[] }>;
  onDiscoverGateways?: () => Promise<{
    endpoints: GatewayEndpoint[];
    models: string[];
    discoveredProviders: string[];
    routing: ModelRoutingConfig;
  }>;
  onTogglePlayground?: (enabled: boolean) => Promise<void>;
  onSaveAll: (payload: {
    gateways: GatewayEndpoint[];
    routing: ModelRoutingConfig;
    settings: Partial<AppSettings>;
  }) => Promise<void>;
  onClose: () => void;
}

const ROLE_META: Array<{ role: ModelRole; label: string; desc: string }> = [
  { role: 'chat', label: '主力对话 (Chat)', desc: '常规问答与主会话执行' },
  { role: 'planner', label: '规划架构师 (Planner)', desc: 'Antigravity Plan 生成与修订' },
  { role: 'executor', label: '极速执行器 (Executor)', desc: '高频编码与工具调用' },
  { role: 'reviewer', label: '交叉审查官 (Reviewer)', desc: '异构模型 /review 抓虫挑刺' },
  { role: 'visionHelper', label: '辅助识图 (Vision Helper)', desc: 'ChatWise 视觉前置分析' },
  { role: 'reasoningHelper', label: '辅助推理 (Reasoning Helper)', desc: '复杂难题前置思考' },
  { role: 'judge', label: '旁听裁判 (Monitor Judge)', desc: 'Split Arena 客观打分裁判' },
];

export const GatewaySettings: React.FC<GatewaySettingsProps> = ({
  open,
  settings,
  probedModels,
  onProbeModels,
  onDiscoverGateways,
  onTogglePlayground,
  onSaveAll,
  onClose,
}) => {
  const [gateways, setGateways] = useState<GatewayEndpoint[]>(settings.gateways);
  const [routing, setRouting] = useState<ModelRoutingConfig>(settings.modelRouting);
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState<number>(settings.dailyBudgetUsd);
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<PermissionMode>(
    settings.defaultPermissionMode,
  );
  const [piiRedaction, setPiiRedaction] = useState<boolean>(settings.piiRedaction);
  const [themeMode, setThemeMode] = useState<ThemeMode>(settings.themeMode);
  const [allowLanRemote, setAllowLanRemote] = useState<boolean>(settings.allowLanRemote);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(probedModels);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [daemonLogPath, setDaemonLogPath] = useState('');
  const [daemonLogs, setDaemonLogs] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setGateways(settings.gateways);
      setRouting(settings.modelRouting);
      setDailyBudgetUsd(settings.dailyBudgetUsd);
      setDefaultPermissionMode(settings.defaultPermissionMode);
      setPiiRedaction(settings.piiRedaction);
      setThemeMode(settings.themeMode);
      setAllowLanRemote(settings.allowLanRemote);
      setDiscoveredModels(probedModels);
      setProbeError(null);
      setProbeNotice(null);
    }
  }, [open, settings, probedModels]);

  if (!open) return null;

  const modelChoices = Array.from(
    new Set([
      ...discoveredModels,
      ...gateways.flatMap((g) => g.models ?? []),
      ...Object.values(routing).map((r) => r?.modelId),
    ].filter(Boolean) as string[]),
  );

  const handleAddEndpoint = () => {
    const id = `gw-${Date.now().toString(36)}`;
    setGateways((prev) => [
      ...prev,
      {
        id,
        name: 'Custom OpenAI Endpoint',
        baseUrl: 'http://127.0.0.1:8317/v1',
        apiKeys: ['sk-local-gateway'],
        enabled: true,
      },
    ]);
  };

  const handleUpdateEndpoint = (idx: number, patch: Partial<GatewayEndpoint>) => {
    setGateways((prev) => prev.map((g, i) => (i === idx ? { ...g, ...patch } : g)));
  };

  const handleRemoveEndpoint = (idx: number) => {
    setGateways((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleProbe = async () => {
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const res = await onProbeModels();
      if (res.endpoints?.length) setGateways(res.endpoints);
      if (res.models?.length) setDiscoveredModels(res.models);
      setProbeNotice(`探测完成：发现 ${res.models?.length ?? 0} 个可用模型。`);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleDiscover = async () => {
    if (!onDiscoverGateways) return;
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const res = await onDiscoverGateways();
      if (res.endpoints?.length) setGateways(res.endpoints);
      if (res.models?.length) setDiscoveredModels(res.models);
      if (res.routing) setRouting(res.routing);
      setProbeNotice(
        res.discoveredProviders.length > 0
          ? `已发现本地服务：${res.discoveredProviders.join('、')}（共 ${res.models.length} 个模型）`
          : '未探测到在线的本地 8317 或 Ollama (11434) 服务，可填入 BYOK Key 或开启本地演练模式。',
      );
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleTogglePlaygroundClick = async () => {
    if (!onTogglePlayground) return;
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const next = !settings.localPlaygroundEnabled;
      await onTogglePlayground(next);
      setProbeNotice(next ? '已开启本地零成本交互演练模式 (Playground)。' : '已关闭本地演练模式。');
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const loadLogs = async () => {
    setLogsLoading(true);
    try {
      const res = await api.getDaemonLogs(120);
      setDaemonLogPath(res.logPath);
      setDaemonLogs(res.lines);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setLogsLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveAll({
        gateways,
        routing,
        settings: {
          dailyBudgetUsd: Number(dailyBudgetUsd) || 10,
          defaultPermissionMode,
          piiRedaction,
          themeMode,
          allowLanRemote,
        },
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="8317 网关与显式角色路由设置中心"
    >
      <div className="w-full max-w-4xl rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h2 className="text-sm font-semibold truncate">
              ⚙️ 8317 网关池、显式 7 角色路由与安全主题设置
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] hidden min-[640px]:inline-flex items-center gap-1">
              <ShieldCheck className="w-3 h-3" />
              100% 零遥测
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* 1. Gateway Pool */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-[var(--accent)]" />
                OpenAI 兼容网关池 (429 / 5xx 自动故障转移)
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {onDiscoverGateways && (
                  <button
                    type="button"
                    disabled={probing}
                    onClick={handleDiscover}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)] cursor-pointer"
                  >
                    <Radar className="w-3.5 h-3.5" />
                    <span>自动发现 8317/Ollama</span>
                  </button>
                )}
                {onTogglePlayground && (
                  <button
                    type="button"
                    disabled={probing}
                    onClick={handleTogglePlaygroundClick}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border cursor-pointer ${
                      settings.localPlaygroundEnabled
                        ? 'border-[var(--status-info)] bg-[color-mix(in_srgb,var(--status-info)_16%,transparent)] text-[var(--status-info)] font-medium'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span>
                      {settings.localPlaygroundEnabled ? '🧪 演练模式：开启' : '🧪 本地演练模式'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={probing}
                  onClick={handleProbe}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>{probing ? '探测中...' : '⚡ 探测模型与延迟'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleAddEndpoint}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>添加端点</span>
                </button>
              </div>
            </div>

            {probeNotice && (
              <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-xs text-[var(--status-ok)]">
                {probeNotice}
              </div>
            )}

            {probeError && (
              <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)] text-xs text-[var(--status-danger)]">
                探测警告：{probeError}
              </div>
            )}

            <div className="space-y-2.5">
              {gateways.map((gw, idx) => (
                <div
                  key={gw.id}
                  className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                      <input
                        type="checkbox"
                        checked={gw.enabled}
                        onChange={(e) => handleUpdateEndpoint(idx, { enabled: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <input
                        type="text"
                        value={gw.name}
                        onChange={(e) => handleUpdateEndpoint(idx, { name: e.target.value })}
                        placeholder="端点名称"
                        className="w-64 max-w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium"
                      />
                      <input
                        type="text"
                        value={gw.baseUrl}
                        onChange={(e) => handleUpdateEndpoint(idx, { baseUrl: e.target.value })}
                        placeholder="http://127.0.0.1:8317/v1"
                        className="flex-1 min-w-[180px] px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                      />
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      {gw.latencyMs !== undefined && (
                        <span className="px-1.5 py-0.5 rounded bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] text-[11px]">
                          {gw.latencyMs}ms
                        </span>
                      )}
                      {gateways.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveEndpoint(idx)}
                          className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <span className="text-[11px] text-[var(--fg-muted)] block mb-1">
                      多 API Key 轮询池（每行一个 Key，遇 429 自动故障转移）：
                    </span>
                    <textarea
                      rows={2}
                      value={gw.apiKeys.join('\n')}
                      onChange={(e) =>
                        handleUpdateEndpoint(idx, {
                          apiKeys: e.target.value
                            .split(/[\n,]+/)
                            .map((k) => k.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px]"
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 2. Explicit 7-Role Model Routing */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
              显式 7 角色算力路由（100% 透明 · 绝不暗中升档）
            </h3>
            <div className="grid grid-cols-1 min-[680px]:grid-cols-2 gap-2.5 text-xs">
              {ROLE_META.map(({ role, label, desc }) => {
                const target = routing[role] ?? { modelId: '' };
                return (
                  <div
                    key={role}
                    className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--fg-primary)]">{label}</span>
                      <span className="text-[10px] text-[var(--fg-muted)]">{desc}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        list="omni-model-datalist"
                        value={target.modelId}
                        onChange={(e) =>
                          setRouting((prev) => ({
                            ...prev,
                            [role]: { ...prev[role], modelId: e.target.value },
                          }))
                        }
                        placeholder="输入或选择模型 ID"
                        className="flex-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <datalist id="omni-model-datalist">
              {modelChoices.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </section>

          {/* 3. Safety, Budget, Theme & LAN Remote */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
              安全护栏、费用熔断、Omarchy 主题与局域网遥控
            </h3>
            <div className="grid grid-cols-1 min-[640px]:grid-cols-3 gap-3 text-xs">
              <label className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1">
                <span className="text-[var(--fg-muted)] block">单日费用熔断上限 (USD)</span>
                <input
                  type="number"
                  min={0.0001}
                  step={0.5}
                  value={dailyBudgetUsd}
                  onChange={(e) => setDailyBudgetUsd(Number(e.target.value))}
                  className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] tabular-nums omni-mono"
                />
              </label>

              <label className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1">
                <span className="text-[var(--fg-muted)] block">默认权限模式</span>
                <select
                  value={defaultPermissionMode}
                  onChange={(e) => setDefaultPermissionMode(e.target.value as PermissionMode)}
                  className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <option value="readonly">只读 (readonly)</option>
                  <option value="workspace">工作区安全 (workspace)</option>
                  <option value="auto">全自动仍拦截高危 (auto)</option>
                </select>
              </label>

              <label className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1">
                <span className="text-[var(--fg-muted)] block">外观主题驱动源</span>
                <select
                  value={themeMode}
                  onChange={(e) => setThemeMode(e.target.value as ThemeMode)}
                  className="w-full px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <option value="omarchy">Omarchy Sync (colors.toml 联动)</option>
                  <option value="dark">Obsidian Dark (默认暗色)</option>
                  <option value="light">Paper Light (纸感亮色)</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap gap-3 text-xs">
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={piiRedaction}
                  onChange={(e) => setPiiRedaction(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>启用发送前本地可逆 PII / API Key 脱敏</span>
              </label>

              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowLanRemote}
                  onChange={(e) => setAllowLanRemote(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>显式允许局域网手机扫码遥控 (仍强制 Token 鉴权)</span>
              </label>
            </div>
          </section>

          {/* 4. Daemon Logs Diagnostics */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !logsOpen;
                  setLogsOpen(next);
                  if (next && daemonLogs.length === 0) void loadLogs();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <ScrollText className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Daemon 运行日志 (daemon.log)</span>
              </button>
              {logsOpen && (
                <button
                  type="button"
                  disabled={logsLoading}
                  onClick={() => void loadLogs()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${logsLoading ? 'animate-spin' : ''}`} />
                  <span>刷新日志</span>
                </button>
              )}
            </div>

            {logsOpen && (
              <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px] omni-mono space-y-1">
                {daemonLogPath && (
                  <div className="text-[10px] text-[var(--fg-muted)] truncate">{daemonLogPath}</div>
                )}
                {daemonLogs.length === 0 ? (
                  <div className="text-[var(--fg-muted)] py-2">
                    暂无后台日志（通过 `npm start` 或 Tauri 桌面端启动 Daemon 后自动落盘）。
                  </div>
                ) : (
                  <pre className="max-h-44 overflow-auto whitespace-pre-wrap text-[11px] text-[var(--fg-primary)] m-0">
                    {daemonLogs.join('\n')}
                  </pre>
                )}
              </div>
            )}
          </section>

          <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--accent)] text-[var(--bg-canvas)] disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存并生效'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
