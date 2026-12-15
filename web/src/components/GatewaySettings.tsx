import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FlaskConical,
  GitFork,
  Plus,
  Radar,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppLocale,
  AppSettings,
  GatewayEndpoint,
  GatewayProtocol,
  ModelRole,
  ModelRoutingConfig,
  PermissionMode,
  ThemeMode,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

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
type LogLevelFilter = 'ALL' | 'INFO' | 'WARN' | 'ERROR';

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
  const { locale, setLocale, t } = useI18n();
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
  const [selectedLocale, setSelectedLocale] = useState<AppLocale>(locale);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(probedModels);
  const [logsLoading, setLogsLoading] = useState(false);
  const [daemonLogPath, setDaemonLogPath] = useState('');
  const [daemonLogs, setDaemonLogs] = useState<string[]>([]);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>('ALL');
  const [logQuery, setLogQuery] = useState('');
  const [logsCopied, setLogsCopied] = useState(false);

  const prevOpenRef = useRef(false);

  // Sync props ONLY on open transition for activeTab so background settings updates NEVER hijack selected tab
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;

    if (justOpened) {
      setActiveTab('providers');
      setProbeError(null);
      setProbeNotice(null);
    }
    setGateways(settings.gateways);
    setRouting(settings.modelRouting);
    setDailyBudgetUsd(settings.dailyBudgetUsd);
    setDefaultPermissionMode(settings.defaultPermissionMode);
    setPiiRedaction(settings.piiRedaction);
    setThemeMode(settings.themeMode);
    setAllowLanRemote(settings.allowLanRemote);
    setSelectedLocale(settings.locale ?? locale);
    setDiscoveredModels(probedModels);
  }, [open, settings, probedModels, locale]);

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
        name: locale === 'en' ? 'Custom Endpoint' : '自定义模型接口',
        baseUrl: 'http://127.0.0.1:11434/v1',
        protocol: 'openai',
        apiKeys: ['sk-key'],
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
      setProbeNotice(
        locale === 'en'
          ? `Probe complete: found ${res.models?.length ?? 0} model(s).`
          : `探测完成：发现 ${res.models?.length ?? 0} 个可用模型。`,
      );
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
          ? locale === 'en'
            ? `Detected local service: ${res.discoveredProviders.join(', ')} (${res.models.length} models)`
            : `已发现本地服务：${res.discoveredProviders.join('、')}（共 ${res.models.length} 个模型）`
          : locale === 'en'
            ? 'No active local model service detected. Add an API key or base URL below.'
            : '未探测到在线的本地模型服务，请在下方填入接口地址或 API 密钥。',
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
      setProbeNotice(
        next
          ? locale === 'en'
            ? 'Offline demo mode enabled.'
            : '已开启离线模拟体验。'
          : locale === 'en'
            ? 'Offline demo mode disabled.'
            : '已退出离线模拟体验。',
      );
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
      setLocale(selectedLocale);
      await onSaveAll({
        gateways,
        routing,
        settings: {
          locale: selectedLocale,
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

  const ROLE_META: Array<{ role: ModelRole; label: string; desc: string }> = [
    { role: 'chat', label: t.settings.roleChat, desc: t.settings.roleChatDesc },
    { role: 'planner', label: t.settings.rolePlanner, desc: t.settings.rolePlannerDesc },
    { role: 'executor', label: t.settings.roleExecutor, desc: t.settings.roleExecutorDesc },
    { role: 'reviewer', label: t.settings.roleReviewer, desc: t.settings.roleReviewerDesc },
    { role: 'visionHelper', label: t.settings.roleVision, desc: t.settings.roleVisionDesc },
    { role: 'reasoningHelper', label: t.settings.roleReasoning, desc: t.settings.roleReasoningDesc },
    { role: 'judge', label: t.settings.roleJudge, desc: t.settings.roleJudgeDesc },
    { role: 'fastDecision', label: t.settings.roleFastDecision, desc: t.settings.roleFastDecisionDesc },
  ];

  const TABS: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'providers', label: t.settings.tabProviders, icon: <Server className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'routing', label: t.settings.tabRoles, icon: <GitFork className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'safety', label: t.settings.tabSafety, icon: <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} /> },
    { id: 'diagnostics', label: t.settings.tabLogs, icon: <ScrollText className="w-3.5 h-3.5" strokeWidth={1.5} /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[color-mix(in_srgb,var(--bg-canvas)_74%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={t.settings.title}
    >
      <div className="w-full max-w-4xl rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Settings className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">{t.settings.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* 4-Tab Bar with synced explicit underline indicator */}
        <div
          role="tablist"
          aria-label={t.settings.title}
          className="px-5 pt-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center gap-2 shrink-0"
        >
          {TABS.map((tabItem) => {
            const active = activeTab === tabItem.id;
            return (
              <button
                key={tabItem.id}
                type="button"
                role="tab"
                data-settings-tab={tabItem.id}
                aria-selected={active}
                onClick={() => handleSelectTab(tabItem.id)}
                className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'text-[var(--fg-primary)]'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <span className={active ? 'text-[var(--accent)]' : 'text-[var(--fg-muted)]'}>
                  {tabItem.icon}
                </span>
                <span>{tabItem.label}</span>
                {active && (
                  <span
                    data-settings-active-bar={tabItem.id}
                    aria-hidden="true"
                    className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-[var(--accent)]"
                  />
                )}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSave} className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Tab 1: Providers */}
            {activeTab === 'providers' && (
              <section className="space-y-4" data-settings-panel="providers">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                      {t.settings.providersHeading}
                    </h3>
                    <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                      {t.settings.providersDesc}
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
                        <span>{t.chat.discoverLocalBtn}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={probing}
                      onClick={handleProbe}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{probing ? t.settings.probing : t.settings.probeModels}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleAddEndpoint}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.settings.addProvider}</span>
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
                    {probeError}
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
                              aria-label={gw.name}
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
                              placeholder={t.settings.providerNamePlaceholder}
                              className="w-48 max-w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium focus:outline-none focus:border-[var(--accent)]"
                            />
                            <select
                              value={protocol}
                              aria-label={t.settings.protocolLabel}
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, {
                                  protocol: e.target.value as GatewayProtocol,
                                })
                              }
                              className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                            >
                              <option value="openai">{t.settings.protocolOpenAI}</option>
                              <option value="anthropic">{t.settings.protocolAnthropic}</option>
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
                                  : 'http://127.0.0.1:11434/v1'
                              }
                              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                            />
                          </div>

                          <div className="flex items-center gap-2 tabular-nums shrink-0">
                            {gw.models && gw.models.length > 0 && (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-muted)] text-[11px]">
                                {gw.models.length} {t.settings.modelsCount}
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
                                aria-label={t.common.delete}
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
                            {t.settings.apiKeysLabel}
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

                {/* Demoted Secondary Section: Offline Demo Mode */}
                {onTogglePlayground && (
                  <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5 max-w-xl">
                      <div className="font-medium text-[var(--fg-primary)] flex items-center gap-1.5">
                        <FlaskConical className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                        <span>{t.settings.offlineDemoHeading}</span>
                      </div>
                      <p className="text-[11px] text-[var(--fg-muted)]">
                        {t.settings.offlineDemoDesc}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={probing}
                      onClick={handleTogglePlaygroundClick}
                      className={`px-3 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer shrink-0 ${
                        settings.localPlaygroundEnabled
                          ? 'border-[var(--status-warn)] text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                    >
                      {settings.localPlaygroundEnabled
                        ? t.settings.offlineDemoDisable
                        : t.settings.offlineDemoEnable}
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Tab 2: Model Roles */}
            {activeTab === 'routing' && (
              <section className="space-y-4" data-settings-panel="routing">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                    {t.settings.rolesHeading}
                  </h3>
                  <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                    {t.settings.rolesDesc}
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
                            aria-label={label}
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
                            <option value="">{t.settings.autoSelect}</option>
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
                            placeholder={t.settings.modelInputPlaceholder}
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

            {/* Tab 3: Safety, Theme & Language */}
            {activeTab === 'safety' && (
              <section className="space-y-4" data-settings-panel="safety">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                    {t.settings.safetyHeading}
                  </h3>
                  <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                    {t.settings.safetyDesc}
                  </p>
                </div>

                <div className="grid grid-cols-1 min-[640px]:grid-cols-2 min-[820px]:grid-cols-4 gap-3 text-xs">
                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">{t.settings.dailyBudgetLabel}</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={dailyBudgetUsd}
                      onChange={(e) => setDailyBudgetUsd(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] tabular-nums omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </label>

                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">{t.settings.defaultScopeLabel}</span>
                    <select
                      value={defaultPermissionMode}
                      onChange={(e) =>
                        setDefaultPermissionMode(e.target.value as PermissionMode)
                      }
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="readonly">{t.composer.scopeReadonly}</option>
                      <option value="workspace">{t.composer.scopeWorkspace}</option>
                      <option value="auto">{t.composer.scopeAuto}</option>
                    </select>
                  </label>

                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">{t.settings.themeLabel}</span>
                    <select
                      value={themeMode}
                      onChange={(e) => setThemeMode(e.target.value as ThemeMode)}
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="omarchy">{t.settings.themeOmarchy}</option>
                      <option value="dark">{t.settings.themeDark}</option>
                      <option value="light">{t.settings.themeLight}</option>
                    </select>
                  </label>

                  <label className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                    <span className="text-[var(--fg-muted)] block">{t.settings.languageLabel}</span>
                    <select
                      data-testid="settings-locale-select"
                      value={selectedLocale}
                      onChange={(e) => {
                        const next = e.target.value === 'en' ? 'en' : 'zh-CN';
                        setSelectedLocale(next);
                        setLocale(next);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="zh-CN">简体中文</option>
                      <option value="en">English</option>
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
                        {t.settings.piiToggleLabel}
                      </span>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {t.settings.piiToggleDesc}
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
                        {t.settings.lanToggleLabel}
                      </span>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {t.settings.lanToggleDesc}
                      </span>
                    </div>
                  </label>
                </div>
              </section>
            )}

            {/* Tab 4: Logs */}
            {activeTab === 'diagnostics' &&
              (() => {
                const filteredLogs = daemonLogs.filter((line) => {
                  if (
                    logLevelFilter !== 'ALL' &&
                    !line.toUpperCase().includes(logLevelFilter)
                  ) {
                    return false;
                  }
                  const q = logQuery.trim().toLowerCase();
                  if (q && !line.toLowerCase().includes(q)) {
                    return false;
                  }
                  return true;
                });
                const logBasename = daemonLogPath
                  ? daemonLogPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'daemon.log'
                  : 'daemon.log';

                const handleCopyLogs = async () => {
                  try {
                    await navigator.clipboard.writeText(filteredLogs.join('\n'));
                    setLogsCopied(true);
                    window.setTimeout(() => setLogsCopied(false), 1600);
                  } catch {
                    // ignore clipboard restrictions
                  }
                };

                return (
                  <section className="space-y-3" data-settings-panel="diagnostics">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <ScrollText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        <h3 className="text-xs font-semibold text-[var(--fg-primary)]">
                          {t.settings.logsHeading}
                        </h3>
                        {daemonLogPath && (
                          <span
                            title={daemonLogPath}
                            className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] omni-mono text-[var(--fg-muted)] truncate"
                          >
                            {logBasename}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={filteredLogs.length === 0}
                          onClick={() => void handleCopyLogs()}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-45 cursor-pointer"
                        >
                          {logsCopied ? (
                            <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" strokeWidth={1.5} />
                          ) : (
                            <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                          )}
                          <span>{logsCopied ? t.settings.logsCopiedBtn : t.settings.logsCopyBtn}</span>
                        </button>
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
                          <span>{t.settings.logsRefresh}</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 p-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px]">
                        {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setLogLevelFilter(lvl)}
                            className={`px-2 py-0.5 rounded-[4px] cursor-pointer transition-colors ${
                              logLevelFilter === lvl
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                                : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                            }`}
                          >
                            {lvl === 'ALL' ? t.settings.logsFilterAll : lvl}
                          </button>
                        ))}
                      </div>

                      <div className="relative flex-1 min-w-[180px]">
                        <Search
                          className="w-3.5 h-3.5 text-[var(--fg-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          strokeWidth={1.5}
                        />
                        <input
                          type="text"
                          value={logQuery}
                          onChange={(e) => setLogQuery(e.target.value)}
                          placeholder={t.settings.logsSearchPlaceholder}
                          className="w-full h-7 pl-7 pr-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>

                    <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[11px] omni-mono">
                      {logsLoading && daemonLogs.length === 0 ? (
                        <div className="text-[var(--fg-muted)] py-6 text-center">
                          {t.settings.logsLoading}
                        </div>
                      ) : filteredLogs.length === 0 ? (
                        <div className="text-[var(--fg-muted)] py-6 text-center">
                          {t.settings.logsEmpty}
                        </div>
                      ) : (
                        <pre className="max-h-72 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--fg-primary)] m-0">
                          {filteredLogs.join('\n')}
                        </pre>
                      )}
                    </div>
                  </section>
                );
              })()}
          </div>

          <div className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-end gap-2 shrink-0">
            {activeTab === 'diagnostics' ? (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer"
              >
                {t.common.close}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{saving ? t.settings.saving : t.settings.saveAndApply}</span>
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
