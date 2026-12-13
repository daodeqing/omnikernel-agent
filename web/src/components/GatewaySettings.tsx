import React, { useEffect, useState } from 'react';
import {
  FlaskConical,
  GitFork,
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
  GatewayProtocol,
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

type SettingsTab = 'providers' | 'routing' | 'safety' | 'diagnostics';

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
  const [activeTab, setActiveTab] = useState<SettingsTab>('providers');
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
  const [logsLoading, setLogsLoading] = useState(false);
  const [daemonLogPath, setDaemonLogPath] = useState('');
  const [daemonLogs, setDaemonLogs] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setActiveTab('providers');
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
    new Set(
      [
        ...discoveredModels,
        ...gateways.flatMap((g) => g.models ?? []),
        ...Object.values(routing).map((r) => r?.modelId),
      ].filter(Boolean) as string[],
    ),
  );

  const handleAddEndpoint = () => {
    const id = `gw-${Date.now().toString(36)}`;
    setGateways((prev) => [
      ...prev,
      {
        id,
        name: 'Custom OpenAI Endpoint',
        baseUrl: 'http://127.0.0.1:8317/v1',
        protocol: 'openai',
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

  const handleSelectTab = (nextTab: SettingsTab) => {
    setActiveTab(nextTab);
    if (nextTab === 'diagnostics') {
      void loadLogs();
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

  const TABS: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'providers', label: '模型渠道', icon: <Server className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'routing', label: '角色路由', icon: <GitFork className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'safety', label: '安全与外观', icon: <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'diagnostics', label: '诊断日志', icon: <ScrollText className="w-3.5 h-3.5" strokeWidth={1.5} /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[color-mix(in_srgb,var(--bg-canvas)_74%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="8317 网关与显式角色路由设置中心"
    >
      <div className="w-full max-w-4xl rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">
              8317 网关池、显式 7 角色路由与系统设置
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-0.5 rounded-full text-[11px] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)] hidden min-[640px]:inline-flex items-center gap-1 border border-[color-mix(in_srgb,var(--status-ok)_25%,transparent)]">
              <ShieldCheck className="w-3 h-3" strokeWidth={1.5} />
              <span>100% 零遥测</span>
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* 4-Tab Navigation Bar */}
        <div
          role="tablist"
          aria-label="设置分类"
          className="px-5 pt-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center gap-1.5 shrink-0"
        >
          {TABS.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] text-[var(--fg-primary)]'
                    : 'border-transparent text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <span className={active ? 'text-[var(--accent)]' : 'text-[var(--fg-muted)]'}>
                  {t.icon}
                </span>
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSave} className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Tab 1: Providers */}
            {activeTab === 'providers' && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                      模型渠道与故障转移网关池
                    </h3>
                    <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                      支持 OpenAI / CLIProxyAPI 8317 与 Anthropic Native 协议，遇 429 / 5xx 自动轮询 Key 并故障转移。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onDiscoverGateways && (
                      <button
                        type="button"
                        disabled={probing}
                        onClick={handleDiscover}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-ok)_10%,var(--bg-elevated))] text-[var(--status-ok)] hover:border-[var(--status-ok)] disabled:opacity-50 cursor-pointer"
                      >
                        <Radar className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>自动发现 8317/Ollama</span>
                      </button>
                    )}
                    {onTogglePlayground && (
                      <button
                        type="button"
                        disabled={probing}
                        onClick={handleTogglePlaygroundClick}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer ${
                          settings.localPlaygroundEnabled
                            ? 'border-[var(--status-info)] bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] font-medium'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <FlaskConical className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>
                          {settings.localPlaygroundEnabled ? '演练模式：开启' : '本地演练模式'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={probing}
                      onClick={handleProbe}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{probing ? '探测中...' : '探测模型与延迟'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleAddEndpoint}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>添加端点</span>
                    </button>
                  </div>
                </div>

                {probeNotice && (
                  <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-xs text-[var(--status-ok)]">
                    {probeNotice}
                  </div>
                )}

                {probeError && (
                  <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
                    探测警告：{probeError}
                  </div>
                )}

                <div className="space-y-3">
                  {gateways.map((gw, idx) => {
                    const protocol: GatewayProtocol = gw.protocol ?? 'openai';
                    return (
                      <div
                        key={gw.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                            <input
                              type="checkbox"
                              checked={gw.enabled}
                              aria-label={`启用端点 ${gw.name}`}
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, { enabled: e.target.checked })
                              }
                              className="accent-[var(--accent)]"
                            />
                            <input
                              type="text"
                              value={gw.name}
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, { name: e.target.value })
                              }
                              placeholder="端点名称"
                              className="w-52 max-w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium focus:outline-none focus:border-[var(--accent)]"
                            />
                            <select
                              value={protocol}
                              aria-label="接口协议"
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, {
                                  protocol: e.target.value as GatewayProtocol,
                                })
                              }
                              className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                            >
                              <option value="openai">OpenAI / 8317</option>
                              <option value="anthropic">Anthropic Native</option>
                            </select>
                            <input
                              type="text"
                              value={gw.baseUrl}
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, { baseUrl: e.target.value })
                              }
                              placeholder={
                                protocol === 'anthropic'
                                  ? 'https://api.anthropic.com/v1'
                                  : 'http://127.0.0.1:8317/v1'
                              }
                              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                            />
                          </div>

                          <div className="flex items-center gap-2 tabular-nums shrink-0">
                            {gw.models && gw.models.length > 0 && (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-muted)] text-[11px]">
                                {gw.models.length} 模型
                              </span>
                            )}
                            {gw.latencyMs !== undefined && (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] text-[11px]">
                                {gw.latencyMs}ms
                              </span>
                            )}
                            {gateways.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveEndpoint(idx)}
                                aria-label={`移除端点 ${gw.name}`}
                                className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                              </button>
                            )}
                          </div>
                        </div>

                        {gw.lastError && (
                          <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[11px] text-[var(--status-warn)]">
                            {gw.lastError}
                          </div>
                        )}

                        <div>
                          <span className="text-[11px] text-[var(--fg-muted)] block mb-1.5">
                            多 API Key 轮询池（每行或逗号分隔多个 Key，遇 429 自动故障转移）：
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
                            className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Tab 2: Explicit 7-Role Routing */}
            {activeTab === 'routing' && (
              <section className="space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                    显式 7 角色算力路由（100% 透明，绝不暗中升档）
                  </h3>
                  <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                    为每个独立认知角色明确绑定模型 ID，所有调用均可在顶部 Token 显微镜中实时溯源。
                  </p>
                </div>

                <div className="grid grid-cols-1 min-[680px]:grid-cols-2 gap-3 text-xs">
                  {ROLE_META.map(({ role, label, desc }) => {
                    const target = routing[role] ?? { modelId: '' };
                    return (
                      <div
                        key={role}
                        className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--fg-primary)]">{label}</span>
                          <span className="text-[11px] text-[var(--fg-muted)] truncate">{desc}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={target.gatewayId ?? ''}
                            aria-label={`${label} 绑定渠道`}
                            onChange={(e) =>
                              setRouting((prev) => ({
                                ...prev,
                                [role]: {
                                  ...prev[role],
                                  gatewayId: e.target.value || undefined,
                                },
                              }))
                            }
                            className="w-36 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] focus:outline-none focus:border-[var(--accent)]"
                          >
                            <option value="">自动路由</option>
                            {gateways.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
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
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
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
            )}

            {/* Tab 3: Safety, Budget, Theme & LAN Remote */}
            {activeTab === 'safety' && (
              <section className="space-y-4">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                    安全边界、费用熔断与外观主题驱动
                  </h3>
                  <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                    控制单日费用上限、工具权限沙箱、本地可逆 PII 脱敏以及 Omarchy 实时主题联动。
                  </p>
                </div>

                <div className="grid grid-cols-1 min-[640px]:grid-cols-3 gap-3 text-xs">
                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">单日费用熔断上限 (USD)</span>
                    <input
                      type="number"
                      min={0.0001}
                      step={0.5}
                      value={dailyBudgetUsd}
                      onChange={(e) => setDailyBudgetUsd(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] tabular-nums omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </label>

                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">默认权限模式</span>
                    <select
                      value={defaultPermissionMode}
                      onChange={(e) =>
                        setDefaultPermissionMode(e.target.value as PermissionMode)
                      }
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="readonly">只读 (readonly)</option>
                      <option value="workspace">工作区安全 (workspace)</option>
                      <option value="auto">全自动仍拦截高危 (auto)</option>
                    </select>
                  </label>

                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">外观主题驱动源</span>
                    <select
                      value={themeMode}
                      onChange={(e) => setThemeMode(e.target.value as ThemeMode)}
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="omarchy">Omarchy Sync (colors.toml 联动)</option>
                      <option value="dark">Obsidian Dark (默认暗色)</option>
                      <option value="light">Paper Light (纸感亮色)</option>
                    </select>
                  </label>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] cursor-pointer hover:border-[var(--accent)]">
                    <input
                      type="checkbox"
                      checked={piiRedaction}
                      onChange={(e) => setPiiRedaction(e.target.checked)}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div className="space-y-0.5">
                      <span className="font-medium text-[var(--fg-primary)] block">
                        启用发送前本地可逆 PII / API Key 脱敏
                      </span>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        出站请求前自动替换邮箱、密钥与内网 IP 为局部占位符，响应返回后无损还原。
                      </span>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] cursor-pointer hover:border-[var(--accent)]">
                    <input
                      type="checkbox"
                      checked={allowLanRemote}
                      onChange={(e) => setAllowLanRemote(e.target.checked)}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div className="space-y-0.5">
                      <span className="font-medium text-[var(--fg-primary)] block">
                        显式允许局域网手机扫码遥控 (仍强制 Token 鉴权)
                      </span>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        默认仅绑定 127.0.0.1 防 RCE；开启后允许局域网手机通过 /mobile 与一次性 Bearer Token 审批高危动作。
                      </span>
                    </div>
                  </label>
                </div>
              </section>
            )}

            {/* Tab 4: Diagnostics (Daemon Logs ONLY inside this tab) */}
            {activeTab === 'diagnostics' && (
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--fg-primary)] flex items-center gap-1.5">
                      <ScrollText className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
                      <span>Daemon 运行日志 (daemon.log)</span>
                    </h3>
                    {daemonLogPath && (
                      <p className="text-[11px] omni-mono text-[var(--fg-muted)] mt-0.5 truncate">
                        {daemonLogPath}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={logsLoading}
                    onClick={() => void loadLogs()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${logsLoading ? 'animate-spin' : ''}`}
                      strokeWidth={1.5}
                    />
                    <span>刷新日志</span>
                  </button>
                </div>

                <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[11px] omni-mono">
                  {logsLoading && daemonLogs.length === 0 ? (
                    <div className="text-[var(--fg-muted)] py-6 text-center">
                      正在读取 Daemon 运行日志...
                    </div>
                  ) : daemonLogs.length === 0 ? (
                    <div className="text-[var(--fg-muted)] py-6 text-center">
                      暂无后台日志（通过 npm start 或 Tauri 桌面端启动 Daemon 后自动落盘）。
                    </div>
                  ) : (
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--fg-primary)] m-0">
                      {daemonLogs.join('\n')}
                    </pre>
                  )}
                </div>
              </section>
            )}
          </div>

          {/* Persistent Modal Footer */}
          <div className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--accent)] text-[var(--bg-canvas)] hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{saving ? '保存中...' : '保存并生效'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
