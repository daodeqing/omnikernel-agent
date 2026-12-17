import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  FlaskConical,
  GitFork,
  Keyboard,
  ArrowUpRight,
  Monitor,
  Network,
  Plus,
  Radar,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppLocale,
  AppSettings,
  DocumentParserConfig,
  GatewayEndpoint,
  GatewayProtocol,
  GeneDefinition,
  LocalModelLifecycleStatus,
  ModelRole,
  ModelRoutingConfig,
  PermissionMode,
  ThemeMode,
  VoiceInputConfig,
  VoiceProviderMode,
  WebSearchConfig,
} from '../../../src/types';
import { api } from '../lib/api';
import { conversationPreferences, parseConversation } from '../../../src/conversation-preferences';
import { desktopPreferences } from '../../../src/desktop-preferences';
import { SettingsNavigation, usePageNames, type DetailPage, type SettingsPage, type ToolPage } from './SettingsNavigation';
import { DataSettings, type LocalData } from './DataSettings';
import { AboutPage, ToolDetails, isToolPage } from './ToolDetails';
import { ReadingSettings } from './ReadAloud';
import { changeLoginLaunch, loginLaunch } from '../lib/login-launch';
import { GeneralSettings } from './GeneralSettings';
import { SettingRow } from './SettingRow';
import { ShortcutSettings } from './ShortcutSettings';
import { DesktopSettings, validPalettes } from './DesktopSettings';
import { ConversationSettings } from './ConversationSettings';
import { canTranscribe, chatCandidate, PLAYGROUND_BASE_URL } from '../../../src/model-selection';
import { parseSpeed } from '../../../src/inference-speed';
import { ModelPrices, priceDrafts, readPrices } from './ModelPrices';
import { GatewayCredentials } from './GatewayCredentials';
import { useI18n } from '../lib/i18n';
import type { SendKey } from '../../../src/types';

export interface GatewaySettingsProps {
  sendKey: SendKey;
  open: boolean;
  initialTab?: SettingsTab;
  onOpenTool: (name: ToolPage) => void;
  localData: LocalData;
  settings: AppSettings;
  genes?: GeneDefinition[];
  probedModels: string[];
  onToggleGene?: (id: string, enabled: boolean) => Promise<void>;
  onCheckFinished: () => Promise<void>;
  onProbeModels: (drafts: GatewayEndpoint[]) => Promise<{ endpoints: GatewayEndpoint[]; models: string[] }>;
  onDiscoverGateways?: () => Promise<{
    endpoints: GatewayEndpoint[];
    models: string[];
    discoveredProviders: string[];
    routing: ModelRoutingConfig;
  }>;
  onTogglePlayground?: (enabled: boolean) => Promise<void>;
  onSaveAll: (payload: {
    gateways?: GatewayEndpoint[];
    routing?: ModelRoutingConfig;
    settings: Partial<AppSettings>;
  }) => Promise<void>;
  onClose: () => void;
}

export type SettingsTab = 'shortcuts' | 'desktop' | 'conversation' | 'providers' | 'routing' | 'capabilities' | 'integrations' | 'safety' | 'diagnostics';
type LogLevelFilter = 'ALL' | 'INFO' | 'WARN' | 'ERROR';

const DEFAULT_DOC_PARSER: DocumentParserConfig = {
  mode: 'none',
  mcpServerId: '',
  mcpToolName: '',
  cliCommand: '',
  pinnedVersion: '',
  pinnedSha256: '',
  conversionMode: 'local',
};

const DEFAULT_WEB_SEARCH: WebSearchConfig = {
  mode: 'none',
  searxngUrl: '',
  mcpServerId: '',
  mcpToolName: '',
  defaultAllowedDomains: [],
  authorizedLocalTestOrigins: [],
  maxFetchBytes: 1_500_000,
  fetchTimeoutMs: 12_000,
  maxRedirects: 5,
};

const DEFAULT_VOICE_CFG: VoiceInputConfig = {
  provider: 'web_speech',
  language: 'zh-CN',
  whisperBinaryPath: '',
  whisperModelPath: '',
  sttGatewayId: '',
  sttModelId: 'whisper-1',
  autoSend: false,
};

export const GatewaySettings: React.FC<GatewaySettingsProps> = ({
  open,
  initialTab = 'providers',
  onOpenTool,
  localData,
  settings,
  genes = [],
  probedModels,
  onToggleGene,
  onProbeModels,
  onCheckFinished,
  onDiscoverGateways,
  onTogglePlayground,
  onSaveAll,
  sendKey,
  onClose,
}) => {
  const { locale, t } = useI18n();
  const names = usePageNames();
  const [detail, setDetail] = useState<DetailPage | null>(null);
  const [shortcutReset, setShortcutReset] = useState(0);
  const [activeTab, setActiveTab] = useState<SettingsTab>('providers');
  const [gateways, setGateways] = useState<GatewayEndpoint[]>(settings.gateways);
  const [routing, setRouting] = useState<ModelRoutingConfig>(settings.modelRouting);
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState(String(settings.dailyBudgetUsd));
  const [desktop, setDesktop] = useState(() => desktopPreferences(settings.desktop));
  const draftKey = desktop.sendKey ?? sendKey;
  const changeKey = (sendKey: SendKey) => setDesktop(prev => ({ ...prev, sendKey }));
  const [prefs, setPrefs] = useState(() => conversationPreferences(settings.conversation));
  const [prices, setPrices] = useState(() => priceDrafts(settings.customPricing));
  const [strictBudget, setStrictBudget] = useState<boolean>(Boolean(settings.strictBudget));
  const [defaultStrictHonesty, setDefaultStrictHonesty] = useState<boolean>(
    Boolean(settings.defaultStrictHonesty),
  );
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<PermissionMode>(
    settings.defaultPermissionMode,
  );
  const [piiRedaction, setPiiRedaction] = useState<boolean>(settings.piiRedaction);
  const [themeMode, setThemeMode] = useState<ThemeMode>(settings.themeMode);
  const [allowLanRemote, setAllowLanRemote] = useState<boolean>(settings.allowLanRemote);
  const [webAccess, setWebAccess] = useState<boolean>();
  const [localAccess, setLocalAccess] = useState<boolean>();
  const access = (id: string) => !!genes.find(g => g.id === id)?.enabled;
  const [plugins, setPlugins] = useState<boolean>();
  const [login, setLogin] = useState<boolean | 'error'>();
  const [loginDraft, setLoginDraft] = useState<boolean>();
  useEffect(() => {
    let active = true;
    if (open) void loginLaunch().then(value => { if (active) setLogin(value); })
      .catch(() => { if (active) setLogin('error'); });
    return () => { active = false; };
  }, [open]);

  const [selectedLocale, setSelectedLocale] = useState<AppLocale>(locale);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(probedModels);
  const [logsLoading, setLogsLoading] = useState(false);
  const [daemonLogPath, setDaemonLogPath] = useState('');
  const [daemonLogs, setDaemonLogs] = useState<string[]>([]);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>('ALL');
  const [logQuery, setLogQuery] = useState('');
  const [logsCopied, setLogsCopied] = useState(false);

  // Wave 6: Local Model Residency & TTL status
  const [localModelsStatus, setLocalModelsStatus] = useState<LocalModelLifecycleStatus | null>(
    null,
  );
  const [localModelsBusy, setLocalModelsBusy] = useState(false);
  const [ttlDrafts, setTtlDrafts] = useState<Record<string, string>>({});

  // Wave 6: Unified Capabilities & Sources state
  const [docParserConfig, setDocParserConfig] = useState<DocumentParserConfig>(DEFAULT_DOC_PARSER);
  const [webSearchConfig, setWebSearchConfig] = useState<WebSearchConfig>(DEFAULT_WEB_SEARCH);
  const [allowedDomainsText, setAllowedDomainsText] = useState('');
  const [voiceConfig, setVoiceConfig] = useState<VoiceInputConfig>(DEFAULT_VOICE_CFG);
  const [voiceEnabledDraft, setVoiceEnabledDraft] = useState<boolean>(
    Boolean(genes.find((g) => g.id === 'voice_input')?.enabled),
  );
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);

  // Wave 7: Integrations & Channels state (all default OFF)
  const [imEnabledDraft, setImEnabledDraft] = useState<boolean>(
    Boolean(genes.find((g) => g.id === 'im_bridge')?.enabled),
  );
  const [a2aEnabledDraft, setA2aEnabledDraft] = useState<boolean>(
    Boolean(genes.find((g) => g.id === 'a2a_bridge')?.enabled),
  );
  const [mcpAppsEnabledDraft, setMcpAppsEnabledDraft] = useState<boolean>(
    Boolean(genes.find((g) => g.id === 'mcp_apps')?.enabled),
  );
  const [w7Summary, setW7Summary] = useState<{
    imChannels: number;
    imPendingDrafts: number;
    a2aEndpoints: number;
    a2aTasks: number;
    a2aReconcile: number;
    mcpUiResources: number;
  }>({
    imChannels: 0,
    imPendingDrafts: 0,
    a2aEndpoints: 0,
    a2aTasks: 0,
    a2aReconcile: 0,
    mcpUiResources: 0,
  });
  const [integrationsLoaded, setIntegrationsLoaded] = useState(false);

  const prevOpenRef = useRef(false);
  const formComposingRef = useRef(false);
  const revision = useRef(0);
  const formVersion = useRef(0);
  const edited = useRef(new Set<string>());
  const [missing, setMissing] = useState<string[]>([]);
  const original = useRef(settings);

  const loadLocalModels = async () => {
    setLocalModelsBusy(true);
    try {
      const status = await api.getLocalModelsStatus();
      setLocalModelsStatus(status);
      const nextDrafts: Record<string, string> = {};
      for (const gw of status.supportedGateways) {
        for (const inst of gw.instances) {
          nextDrafts[`${gw.gatewayId}::${inst.modelId}`] = String(
            inst.ttlSeconds ?? gw.defaultTtlSeconds ?? 3600,
          );
        }
      }
      setTtlDrafts(nextDrafts);
    } catch {
      setLocalModelsStatus(null);
    } finally {
      setLocalModelsBusy(false);
    }
  };

  const loadCapabilities = async () => {
    const generation = revision.current;
    try {
      const [docRes, webRes, voiceRes, imSt, a2aSt, mcpAppSt] = await Promise.all([
        api.getDocumentParserConfig().catch(() => null),
        api.getWebSearchConfig().catch(() => null),
        api.getVoiceStatus().catch(() => null),
        api.getImStatus().catch(() => null),
        api.getA2aStatus().catch(() => null),
        api.listMcpAppResources().catch(() => null),
      ]);
      if (revision.current !== generation) return;
      setMissing([
        !docRes?.config && 'document', !webRes?.config && 'search', !voiceRes?.config && 'voice',
        !imSt && 'IM', !a2aSt && 'A2A', !mcpAppSt && 'MCP Apps',
      ].filter(Boolean) as string[]);
      if (docRes?.config && !edited.current.has('document')) {
        setDocParserConfig({ ...DEFAULT_DOC_PARSER, ...docRes.config });
      }
      if (webRes?.config && !edited.current.has('search')) {
        setWebSearchConfig({ ...DEFAULT_WEB_SEARCH, ...webRes.config });
        setAllowedDomainsText((webRes.config.defaultAllowedDomains ?? []).join(', '));
      }
      if (voiceRes && !edited.current.has('voice')) {
        setVoiceConfig({ ...DEFAULT_VOICE_CFG, ...voiceRes.config });
        setVoiceEnabledDraft(Boolean(voiceRes.enabled));
      }
      if (imSt && !edited.current.has('IM')) setImEnabledDraft(Boolean(imSt.enabled));
      if (a2aSt && !edited.current.has('A2A')) setA2aEnabledDraft(Boolean(a2aSt.enabled));
      if (mcpAppSt && !edited.current.has('MCP Apps')) setMcpAppsEnabledDraft(Boolean(mcpAppSt.enabled));
      setW7Summary({
        imChannels: imSt?.channelsCount ?? 0,
        imPendingDrafts: imSt?.pendingDraftsCount ?? 0,
        a2aEndpoints: a2aSt?.endpointsCount ?? 0,
        a2aTasks: a2aSt?.tasksCount ?? 0,
        a2aReconcile: a2aSt?.needsReconcileCount ?? 0,
        mcpUiResources: mcpAppSt?.resources?.length ?? 0,
      });
      setCapabilitiesLoaded(true);
      setIntegrationsLoaded(true);
    } catch {
      if (revision.current !== generation) return;
      setMissing(['document', 'search', 'voice', 'IM', 'A2A', 'MCP Apps']);
      setCapabilitiesLoaded(true);
      setIntegrationsLoaded(true);
    }
  };

  useEffect(() => () => {
    revision.current++;
    prevOpenRef.current = false;
  }, []);

  // Initialize one draft on opening. Background refresh must never reset edits.
  useEffect(() => {
    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;
    revision.current++;
    edited.current.clear();
    if (!open) {
      setGateways([]);
      setProbing(false);
      return;
    }
    original.current = settings;
    setDetail(null);
    setActiveTab(initialTab);
    setLogLevelFilter('ALL');
    setLogQuery('');
    setProbeError(null);
    setProbeNotice(null);
    setMissing([]);
    setCapabilitiesLoaded(false);
    setIntegrationsLoaded(false);
    void loadLocalModels();
    void loadCapabilities();
    setDesktop(desktopPreferences(settings.desktop));
    setPrefs(conversationPreferences(settings.conversation));
    setGateways(settings.gateways);
    setRouting(settings.modelRouting);
    setDailyBudgetUsd(String(settings.dailyBudgetUsd));
    setPrices(priceDrafts(settings.customPricing));
    setStrictBudget(Boolean(settings.strictBudget));
    setDefaultStrictHonesty(Boolean(settings.defaultStrictHonesty));
    setDefaultPermissionMode(settings.defaultPermissionMode);
    setPiiRedaction(settings.piiRedaction);
    setThemeMode(settings.themeMode);
    setAllowLanRemote(settings.allowLanRemote);
    setSelectedLocale(settings.locale ?? locale);
    setDiscoveredModels(probedModels);
  }, [open, settings, probedModels, locale, initialTab]);

  const panel = useRef<HTMLDivElement>(null);
  const [visit, navigate] = React.useReducer(n => n + 1, 0);
  const [visibleSection, setVisibleSection] = useState<SettingsPage>();
  // Each pair shares one mounted list, so scrolling and sidebar navigation
  // reach the same controls and keep any in-progress edits.
  React.useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const next = el.querySelector<HTMLElement>('[data-section="notifications"],[data-section="configuration"]');
    if (!next) {
      setVisibleSection(undefined); el.scrollTop = 0; return;
    }
    const second = next.dataset.section as 'notifications' | 'configuration';
    const sectionTop = () => next.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const offset = 16;
    let prevW = el.clientWidth;
    let prevH = el.clientHeight;
    let aligned = detail === second;
    const update = () => {
      const top = sectionTop();
      if (el.clientWidth === prevW && el.clientHeight === prevH) {
        aligned = Math.abs(top - offset) <= 2;
      }
      setVisibleSection(top < Math.max(48, el.clientHeight * .3) ||
        (el.scrollTop > 0 && el.scrollHeight - el.scrollTop <= el.clientHeight + 1) ? second : activeTab);
    };
    const position = () => {
      prevW = el.clientWidth;
      prevH = el.clientHeight;
      if (aligned) el.scrollTop += sectionTop() - offset;
      update();
    };
    if (!aligned) el.scrollTop = 0;
    position();
    // Preserve an explicit destination as the window changes size. After a
    // manual scroll, leave the user's reading position alone.
    const resize = new ResizeObserver(position);
    resize.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => { resize.disconnect(); el.removeEventListener('scroll', update); };
  }, [open, activeTab, detail, visit]);
  const [jump, setJump] = useState<{ tab: SettingsPage; selector: string } | null>(null);
  useEffect(() => {
    if (!open || !panel.current) return;
    if (!detail && activeTab === initialTab && activeTab !== 'providers') {
      const selector = activeTab === 'shortcuts' ? '[data-shortcut=mode]'
        : activeTab === 'desktop' ? '[data-desktop=broadcast]' : activeTab === 'routing' ? '[data-role-model=chat]'
        : activeTab === 'conversation' ? '[data-pref=reasoningEffort]' : '[data-default-permission]';
      const target = panel.current.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
    }
  }, [open, activeTab, initialTab, detail]);

  useEffect(() => {
    if (!open || !jump || !panel.current || jump.tab !== (detail ?? activeTab)) return;
    const root = panel.current;
    const target = root.querySelector<HTMLElement>(jump.selector)
      ?? (jump.selector.startsWith('[data-color') || jump.selector === '[data-testid=color-preset]' ? root.querySelector<HTMLElement>('[data-testid=settings-theme]') : null)
      ?? (jump.selector === '[data-testid=check-chat]' ? root.querySelector<HTMLElement>('[data-testid=check-chat-guide]') : null)
      ?? root.querySelector<HTMLElement>('[data-testid=add-endpoint]')
      ?? root.querySelector<HTMLElement>('[data-settings-panel]');
    setJump(null);
    if (!target) return;
    for (let d = target.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
      d.open = true;
    }
    const focus = target.matches(':disabled') || target.closest('fieldset:disabled')
      ? (target.closest<HTMLElement>('[data-testid=check-chat-guide], fieldset') ?? target.parentElement ?? target) : target;
    if (focus.tabIndex < 0) focus.tabIndex = -1;
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: 'center' });
  }, [jump, activeTab, detail, open]);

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

  const gatewaysDirty = JSON.stringify(original.current.gateways) !== JSON.stringify(gateways);
  const routingDirty = JSON.stringify(original.current.modelRouting) !== JSON.stringify(routing);
  const disabledSource = (key: string) => !capabilitiesLoaded || missing.includes(key);
  const disabledBridge = (key: string) => !integrationsLoaded || missing.includes(key);
  const requireCleanRoutes = () => {
    if (!gatewaysDirty && !routingDirty) return true;
    setProbeError(locale === 'en' ? 'Save or cancel gateway and role edits before this action.'
      : '请先保存或取消对服务商和模型的更改。');
    return false;
  };

  const useEcpa = () => {
    const baseUrl = 'http://127.0.0.1:8317/v1';
    const existing = gateways.find(g => /^http:\/\/(?:127\.0\.0\.1|localhost):8317\/v1(?:\/responses)?\/?$/i.test(g.baseUrl));
    // Never move credentials from a different protocol or discard an existing route.
    const hasKeys = existing && (existing.savedKeyCount || existing.apiKeys.some(k => k.trim()));
    const id = existing?.id ?? 'ecpa-' + Date.now().toString(36);
    const needsChoice = hasKeys && existing.protocol !== 'responses';
    if (!needsChoice) {
      const endpoint: GatewayEndpoint = {
        id, name: 'EasyCLIProxyAPI', baseUrl, apiKeys: [], sessionKeys: true,
        ...existing, protocol: 'responses', enabled: true, ttlProvider: 'none',
        ...(!hasKeys && existing?.id === 'default-8317' ? { name: 'EasyCLIProxyAPI', sessionKeys: true } : {}),
        ...(existing?.protocol === 'responses' ? {} : { lastError: undefined, models: [], latencyMs: undefined }),
      };
      setGateways(existing ? gateways.map(g => g === existing ? endpoint : g) : [...gateways, endpoint]);
    }
    setProbeError(null);
    setProbeNotice(needsChoice
      ? (locale === 'en' ? 'Keys exist; switch to Responses manually.' : '已存在密钥，请手动切换 Responses。')
      : (locale === 'en' ? 'ECPA preset ready' : '已填入 ECPA 模板'));
    // Focus with the committed draft. A queued animation frame could steal
    // focus back from the address field while the user is already typing.
    const field = needsChoice ? 'gateway-protocol' : 'gateway-key';
    setJump({ tab: 'providers', selector: '[data-gateway="' + CSS.escape(id) + '"] [data-testid=' + field + ']' });
  };

  const handleAddEndpoint = () => {
    const id = `gw-${Date.now().toString(36)}`;
    setGateways((prev) => [
      ...prev,
      {
        id,
        name: locale === 'en' ? 'Custom Endpoint' : '自定义模型接口',
        baseUrl: 'http://127.0.0.1:11434/v1',
        protocol: 'openai',
        apiKeys: [],
        enabled: true,
        ttlProvider: 'none',
      },
    ]);
  };

  const handleUpdateEndpoint = (idx: number, patch: Partial<GatewayEndpoint>) => {
    const changed = patch.baseUrl !== undefined || patch.protocol !== undefined || patch.apiKeys !== undefined;
    setProbeNotice(null);
    setGateways((prev) => prev.map((g, i) => (i === idx ? {
      ...g, ...(changed ? { lastError: undefined, latencyMs: undefined, models: [] } : {}), ...patch,
    } : g)));
  };

  const handleRemoveEndpoint = (idx: number) => {
    setGateways((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleProbe = async () => {
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const generation = revision.current;
      const res = await onProbeModels(gateways);
      if (generation !== revision.current) return;
      // Merge metadata only. New credentials remain in the draft until explicit save.
      setGateways((current) => current.map((gw) => {
        const originalDraft = gateways.find((item) => item.id === gw.id);
        const response = res.endpoints.find((item) => item.id === gw.id);
        if (!response || originalDraft !== gw) return gw;
        return { ...gw, baseUrl: response.baseUrl, models: response.models,
          latencyMs: response.latencyMs, lastError: response.lastError };
      }));
      setDiscoveredModels(res.models);
      const failed = res.endpoints.filter((item) => item.enabled && item.lastError);
      const count = res.models.length;
      if (!count || failed.length) {
        setProbeError(locale === 'en' ? `Found ${count} models; check enabled endpoints.`
          : `发现 ${count} 个模型，请检查启用接口。`);
      } else {
        setProbeNotice(locale === 'en' ? `Found ${count} models`
          : `已获取 ${count} 个模型`);
      }
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const chatGateway = gateways.find((g) => g.id === routing.chat.gatewayId && g.enabled);
  const checkReady = chatGateway && chatGateway.baseUrl !== PLAYGROUND_BASE_URL && chatCandidate(routing.chat.modelId);
  const checkDirty = gatewaysDirty || routingDirty || edited.current.has('pricing') ||
    strictBudget !== Boolean(original.current.strictBudget) || Number(dailyBudgetUsd) !== original.current.dailyBudgetUsd ||
    JSON.stringify(prefs) !== JSON.stringify(conversationPreferences(original.current.conversation));
  const checkChat = async () => {
    if (!chatGateway || !checkReady || checkDirty || checking || probing) return;
    const generation = revision.current;
    const change = formVersion.current;
    const current = () => generation === revision.current && change === formVersion.current;
    setChecking(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const result = await api.checkChat({
        gatewayId: chatGateway.id, baseUrl: chatGateway.baseUrl, modelId: routing.chat.modelId,
      });
      if (!current()) return;
      // This dialog owns a draft. The background refresh deliberately does not
      // replace it. Merge only this endpoint's health into both draft and base.
      const checked = (g: GatewayEndpoint) =>
        g.id === chatGateway.id && g.baseUrl === chatGateway.baseUrl && g.protocol === chatGateway.protocol
          ? { ...g, lastError: undefined, latencyMs: result.latencyMs } : g;
      original.current = { ...original.current, gateways: original.current.gateways.map(checked) };
      setGateways(prev => prev.map(checked));
      const usage = result.estimatedUsd === null
        ? (locale === 'en' ? 'Usage not reported' : '服务商未返回用量')
        : (result.promptTokens + result.completionTokens) + ' tokens · ≈ $' + result.estimatedUsd.toFixed(6);
      setProbeNotice((locale === 'en' ? 'Received text' : '已收到文本回复') + ' · ' + routing.chat.modelId +
        ' · ' + result.latencyMs + ' ms · ' + usage);
    } catch (err) {
      if (current()) setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
      await onCheckFinished();
    }
  };

  const handleDiscover = async () => {
    if (!onDiscoverGateways || !requireCleanRoutes()) return;
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const res = await onDiscoverGateways();
      original.current = { ...original.current, gateways: res.endpoints, modelRouting: res.routing };
      setGateways(res.endpoints);
      if (res.models?.length) setDiscoveredModels(res.models);
      if (res.routing) setRouting(res.routing);
      setProbeNotice(
        res.discoveredProviders.length > 0
          ? locale === 'en'
            ? `Found: ${res.discoveredProviders.join(', ')} (${res.models.length} models)`
            : `已发现：${res.discoveredProviders.join('、')}（${res.models.length} 个模型）`
          : locale === 'en'
            ? 'No local service found'
            : '未发现本地服务',
      );
      await loadLocalModels();
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleTogglePlaygroundClick = async () => {
    if (!onTogglePlayground || !requireCleanRoutes()) return;
    setProbing(true);
    setProbeError(null);
    setProbeNotice(null);
    try {
      const next = !settings.localPlaygroundEnabled;
      await onTogglePlayground(next);
      const saved = await api.getSettings();
      original.current = { ...original.current, gateways: saved.gateways, modelRouting: saved.modelRouting };
      setGateways(saved.gateways);
      setRouting(saved.modelRouting);
      setDiscoveredModels(saved.gateways.flatMap((gw) => gw.models ?? []));
      setProbeNotice(
        next
          ? locale === 'en'
            ? 'Offline demo on'
            : '已开启离线演示'
          : locale === 'en'
            ? 'Offline demo off'
            : '已退出离线演示',
      );
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleApplyInstanceTtl = async (gatewayId: string, modelId: string) => {
    const raw = ttlDrafts[`${gatewayId}::${modelId}`];
    const ttlSeconds = Number(raw);
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return;
    setLocalModelsBusy(true);
    setProbeError(null);
    try {
      await api.setLocalModelTtl({ gatewayId, modelId, ttlSeconds });
      await loadLocalModels();
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalModelsBusy(false);
    }
  };

  const handleEvictOwnedModel = async (gatewayId: string, modelId: string) => {
    setLocalModelsBusy(true);
    setProbeError(null);
    try {
      await api.evictLocalModel({ gatewayId, modelId });
      await loadLocalModels();
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalModelsBusy(false);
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
    navigate();
    setDetail(null);
    setActiveTab(nextTab);
    if (nextTab === 'diagnostics') {
      void loadLogs();
    } else if (nextTab === 'providers') {
      void loadLocalModels();
    }
  };

  const handleSave = async (e: React.FormEvent, tool?: ToolPage) => {
    e.preventDefault();
    setSaving(true);
    setProbeError(null);
    try {
      const en = locale === 'en';
      if (!validPalettes(desktop)) {
        handleSelectTab('desktop');
        throw new Error(en ? 'Choose more distinct text and background colors.' : '文字和背景颜色过于接近，请检查浅色和深色配色。');
      }
      const budget = Number(dailyBudgetUsd);
      if (!dailyBudgetUsd.trim() || !Number.isFinite(budget) || budget < 0 || (budget > 0 && budget < 0.000001)) {
        handleSelectTab('safety');
        throw new Error(en ? 'Use 0 for unlimited, or at least $0.000001.' : '请输入至少 0.000001 美元，0 表示不限额。');
      }
      if (prefs.speed) try { parseSpeed(prefs.speed); } catch {
        jumpTo('safety', '[data-pref=speed]');
        throw new Error(en ? 'Enter positive fast input and output prices, up to six decimal places.' : '快速模式需要大于 0 的输入和输出价格，最多六位小数。');
      }
      try { parseConversation(prefs); } catch {
        handleSelectTab('conversation');
        throw new Error(en ? 'Check the output limit and compaction threshold.' : '请检查输出上限和压缩阈值。');
      }
      const changed = (key: string) => edited.current.has(key) && !missing.includes(key);
      if (changed('voice') && voiceEnabledDraft && voiceConfig.provider === 'openai_stt' &&
          !gateways.some((g) => canTranscribe(g) && g.id === voiceConfig.sttGatewayId)) {
        handleSelectTab('capabilities');
        throw new Error(en ? 'Select an enabled speech gateway before using transcription.' : '请先选择已启用的语音服务商。录音仅发送给该服务商。');
      }
      let customPricing: AppSettings['customPricing'];
      if (changed('pricing')) {
        try { customPricing = readPrices(prices); } catch {
          handleSelectTab('safety');
          throw new Error(en ? 'Use unique model IDs, input and output prices, and up to six decimals. Prices cannot be negative.'
            : '请填写不重复的模型 ID、输入价和输出价。价格不能为负数，最多六位小数。');
        }
      }
      if (changed('search') && webSearchConfig.mode === 'mcp' &&
          (!webSearchConfig.mcpServerId?.trim() || !webSearchConfig.mcpToolName?.trim())) {
        handleSelectTab('capabilities');
        throw new Error(en ? 'Enter the MCP server ID and search tool name.' : '请填写 MCP 服务 ID 和搜索工具名。');
      }
      const applyGene = (id: string, val: boolean) =>
        onToggleGene ? onToggleGene(id, val) : api.patchGene(id, { enabled: val });
      if (changed('document')) {
        await api.saveDocumentParserConfig({
          ...docParserConfig, cliCommand: docParserConfig.cliCommand?.trim(),
          mcpServerId: docParserConfig.mcpServerId?.trim(), mcpToolName: docParserConfig.mcpToolName?.trim(),
          pinnedVersion: docParserConfig.pinnedVersion?.trim(), pinnedSha256: docParserConfig.pinnedSha256?.trim(),
        });
      }
      if (changed('search') && !(webAccess ?? access('web_research'))) {
        jumpTo('configuration', '[data-testid=allow-web-search]');
        throw new Error(en ? 'Enable web search before changing its source.' : '请先启用网页搜索，再更改搜索源。');
      }
      if (webAccess && !access('web_research')) await applyGene('web_research', true);
      if (changed('search')) {
        await api.saveWebSearchConfig({
          mode: webSearchConfig.mode, searxngUrl: webSearchConfig.searxngUrl?.trim(),
          mcpServerId: webSearchConfig.mcpServerId?.trim(), mcpToolName: webSearchConfig.mcpToolName?.trim(),
          defaultAllowedDomains: allowedDomainsText.split(/[\n,，]+/).map((d) => d.trim()).filter(Boolean),
        });
      }
      if (changed('voice')) {
        await api.saveVoiceConfig(voiceConfig);
        await applyGene('voice_input', voiceEnabledDraft);
      }
      if (changed('IM')) await applyGene('im_bridge', imEnabledDraft);
      if (changed('A2A')) await applyGene('a2a_bridge', a2aEnabledDraft);
      if (changed('MCP Apps')) await applyGene('mcp_apps', mcpAppsEnabledDraft);
      const base = original.current;
      const patch: Partial<AppSettings> = {};
      if (customPricing) patch.customPricing = customPricing;
      if (JSON.stringify(desktop) !== JSON.stringify(desktopPreferences(base.desktop))) patch.desktop = desktop;
      if (budget !== base.dailyBudgetUsd) patch.dailyBudgetUsd = budget;
      if (strictBudget !== Boolean(base.strictBudget)) patch.strictBudget = strictBudget;
      if (defaultStrictHonesty !== Boolean(base.defaultStrictHonesty)) patch.defaultStrictHonesty = defaultStrictHonesty;
      if (defaultPermissionMode !== base.defaultPermissionMode) patch.defaultPermissionMode = defaultPermissionMode;
      if (piiRedaction !== base.piiRedaction) patch.piiRedaction = piiRedaction;
      if (selectedLocale !== base.locale) patch.locale = selectedLocale;
      if (themeMode !== base.themeMode) patch.themeMode = themeMode;
      if (allowLanRemote !== base.allowLanRemote) patch.allowLanRemote = allowLanRemote;
      if (JSON.stringify(prefs) !== JSON.stringify(conversationPreferences(base.conversation))) patch.conversation = prefs;
      await onSaveAll({
        gateways: gatewaysDirty ? gateways : undefined, routing: routingDirty ? routing : undefined, settings: patch,
      });
      if (tool === 'skills' || tool === 'browser') {
        const gene = tool === 'skills' ? 'skills_registry' : 'controlled_browser';
        if (!genes?.find(g => g.id === gene)?.enabled) await applyGene(gene, true);
      }
      if (webAccess === false && access('web_research')) await applyGene('web_research', false);
      if (localAccess !== undefined && localAccess !== access('local_rag')) await applyGene('local_rag', localAccess);
      if (plugins !== undefined && plugins !== !!genes.find(g => g.id === 'ts_extensions')?.enabled) {
        await applyGene('ts_extensions', plugins);
      }
      if (loginDraft !== undefined && typeof login === 'boolean' && loginDraft !== login) {
        try {
          await changeLoginLaunch(loginDraft);
          setLogin(loginDraft);
        } catch {
          handleSelectTab('safety');
          throw new Error(en ? 'Other settings saved. Check the login item in your system settings.'
            : '其他设置已保存。无法确认登录时启动，请在系统的启动项中检查。');
        }
      }
      onClose();
      if (tool) onOpenTool(tool);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const ROLE_META: Array<{ role: ModelRole; label: string }> = [
    { role: 'chat', label: t.settings.roleChat },
    { role: 'planner', label: t.settings.rolePlanner },
    { role: 'executor', label: t.settings.roleExecutor },
    { role: 'reviewer', label: t.settings.roleReviewer },
    { role: 'visionHelper', label: t.settings.roleVision },
    { role: 'reasoningHelper', label: t.settings.roleReasoning },
    { role: 'judge', label: t.settings.roleJudge },
    { role: 'fastDecision', label: t.settings.roleFastDecision },
  ];
  const PRIMARY_ROLES = new Set<ModelRole>(['chat', 'planner', 'executor', 'reviewer']);
  const primaryRoleMeta = ROLE_META.filter(({ role }) => {
    if (PRIMARY_ROLES.has(role)) return true;
    const orig = original.current.modelRouting[role];
    return Boolean(orig?.modelId?.trim() || orig?.gatewayId?.trim());
  });
  const foldedRoleMeta = ROLE_META.filter((item) => !primaryRoleMeta.includes(item));

  const en = locale === 'en';
  const tabs: { id: SettingsTab; label: string; icon: typeof Monitor }[] = [
    { id: 'safety', label: t.settings.tabSafety, icon: ShieldCheck },
    { id: 'desktop', label: en ? 'Appearance' : '外观', icon: Monitor },
    { id: 'shortcuts', label: en ? 'Shortcuts' : '快捷键', icon: Keyboard },
    { id: 'conversation', label: en ? 'Chat' : '对话', icon: Cpu },
    { id: 'providers', label: t.settings.tabProviders, icon: Server },
    { id: 'routing', label: t.settings.tabRoles, icon: GitFork },
    { id: 'capabilities', label: en ? 'Tools' : '工具', icon: Sliders },
    { id: 'integrations', label: en ? 'Connectors' : '连接器', icon: Network },
    { id: 'diagnostics', label: t.settings.tabLogs, icon: ScrollText },
  ];
  const toolLinks = [
    ['skills', 'skills_registry', en ? 'Skills' : '技能'],
    ['browser', 'controlled_browser', en ? 'Browser' : '浏览器'],
    ['computer', 'live_pilot', en ? 'Computer control' : '电脑控制'],
  ] as const;

  const primaryPage = detail === 'notifications' || detail === 'configuration' ? activeTab : detail ?? activeTab;
  const activePage = visibleSection ?? primaryPage;
  const heading = (key: SettingsPage) => <div className="settings-heading">
    <h2 tabIndex={-1}>{names[key][0]}</h2>
  </div>;
  const selectDetail = (page: DetailPage) => {
    navigate();
    setJump(null);
    setDetail(page);
    if (page === 'notifications') setActiveTab('desktop');
    if (page === 'configuration') setActiveTab('conversation');
    if (page === 'voice') setActiveTab('capabilities');
  };
  const jumpTo = (tab: SettingsPage, selector: string) => {
    const main = tabs.find(t => t.id === tab);
    if (main) handleSelectTab(main.id);
    else selectDetail(tab as DetailPage);
    if (tab === 'shortcuts') setShortcutReset(n => n + 1);
    setJump({ tab, selector });
  };
  const primary = detail === null;
  return (
    <div className="settings-dialog fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={t.settings.title}>
      <SettingsNavigation tabs={tabs} active={activePage} select={handleSelectTab} detail={selectDetail}
        jump={jumpTo} bindings={desktop.shortcuts} close={onClose} />
      <form
        onSubmit={handleSave}
        onCompositionStart={() => { formComposingRef.current = true; }}
        onCompositionEnd={() => { formComposingRef.current = false; }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.keyCode !== 229) return;
          if (e.nativeEvent.isComposing || e.keyCode === 229 || formComposingRef.current) {
            e.preventDefault();
            return;
          }
          const target = e.target as HTMLElement | null;
          if (
            target instanceof HTMLInputElement &&
            (target.type === 'search' ||
              target.dataset.testid === 'settings-log-query' ||
              target.dataset.testid === 'shortcut-search')
          ) {
            e.preventDefault();
          }
        }}
        onChangeCapture={() => { formVersion.current++; if (probeError) setProbeError(null); if (probeNotice) setProbeNotice(null); }}
        className="settings-sheet"
      >
        <div id="settings-content" role="tabpanel" aria-labelledby={'settings-tab-' + activePage} ref={panel} className="settings-scroll">
          <div className="settings-body">
            {heading(primaryPage)}
            {detail && isToolPage(detail) && <ToolDetails key={detail} page={detail} sessionId={localData.activeId}
              routing={routing} genes={genes} disabled={saving || checking || probing || desktop.broadcast}
              selectModel={() => jumpTo('routing','[data-role-model=reviewer]')}
              launch={e => { if (e.currentTarget.form?.reportValidity()) void handleSave(e, detail); }} />}
            {detail === 'about' && <AboutPage />}
            {(detail === 'import' || detail === 'data' || detail === 'storage' || detail === 'archived' || detail === 'memory') &&
              <DataSettings key={detail} page={detail} data={localData} />}
            {(primary || detail === 'voice') && (activeTab === 'capabilities' || activeTab === 'integrations') && missing.length > 0 && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-[var(--status-warn)]">
                {locale === 'en' ? 'Unavailable settings will stay unchanged' : '以下设置读取失败，保存时会保留原值'} · {missing.join(', ')}
                <button type="button" onClick={() => void loadCapabilities()} className="underline cursor-pointer">{locale === 'en' ? 'Retry' : '重新读取'}</button>
              </div>
            )}
            {activeTab === 'desktop' && (primary || detail === 'notifications') &&
              <DesktopSettings value={desktop} onChange={setDesktop} theme={themeMode} onTheme={setThemeMode} notificationHeading={heading('notifications')} />}
            {primary && activeTab === 'shortcuts' && <section data-settings-panel="shortcuts">
              <ShortcutSettings sendKey={draftKey} changeKey={changeKey} resetSignal={shortcutReset}
                value={desktop.shortcuts} onChange={shortcuts => setDesktop({ ...desktop, shortcuts })} />
            </section>}
            {activeTab === 'conversation' && (primary || detail === 'configuration') &&
              <ConversationSettings blockKeyPaste={desktop.blockKeyPaste} prefs={prefs} onChange={setPrefs}
                model={routing.chat.modelId} routing={routing} sendKey={draftKey}
                localAccess={localAccess ?? access('local_rag')} webAccess={webAccess ?? access('web_research')}
                changeLocal={setLocalAccess} changeWeb={setWebAccess} webSource={webSearchConfig.mode}
                openSearch={() => jumpTo('capabilities','[data-testid=settings-web-search-mode]')}
                openPermissions={() => jumpTo('safety','[data-default-permission]')} permission={defaultPermissionMode}
                manage={() => selectDetail('memory')} configurationHeading={heading('configuration')} />}
            {/* Tab 1: Providers */}
            {primary && activeTab === 'providers' && (() => {
              const visibleGateways = gateways
                .map((gw, idx) => ({ gw, idx }))
                .filter(({ gw }) => !(gw.baseUrl === PLAYGROUND_BASE_URL && gw.id === 'local-playground'));
              const initialEnabledIds = new Set(
                original.current.gateways.filter((g) => g.enabled).map((g) => g.id),
              );
              const activeGateways = visibleGateways.filter(
                ({ gw }) => gw.enabled || initialEnabledIds.has(gw.id),
              );
              const primaryGateways = activeGateways.length > 0 ? activeGateways : visibleGateways;
              const foldedGateways =
                activeGateways.length > 0
                  ? visibleGateways.filter(({ gw }) => !gw.enabled && !initialEnabledIds.has(gw.id))
                  : [];

              const renderGatewayCard = (gw: GatewayEndpoint, idx: number) => {
                const protocol: GatewayProtocol = gw.protocol ?? 'openai';
                const selected = routing.chat.gatewayId === gw.id ? routing.chat.modelId : '';
                const chatModels = gw.models?.filter(chatCandidate) ?? [];
                const unlisted = selected && !chatModels.includes(selected);
                return (
                  <div
                    key={gw.id}
                    data-gateway={gw.id}
                    className="py-3.5 border-t border-[var(--border-subtle)] space-y-3 text-xs"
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
                          data-testid="gateway-protocol"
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
                          <option value="responses">OpenAI Responses</option>
                          <option value="anthropic">{t.settings.protocolAnthropic}</option>
                        </select>
                        <input
                          type="text"
                          data-testid="gateway-url"
                          aria-label={gw.name + ' URL'}
                          value={gw.baseUrl}
                          onChange={(e) =>
                            handleUpdateEndpoint(idx, { baseUrl: e.target.value })
                          }
                          placeholder={en ? 'API base URL' : '接口地址'}
                          className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>

                      <div className="flex items-center gap-2 tabular-nums shrink-0">
                        {gw.models && gw.models.length > 0 && (
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] text-[11px]">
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

                    {protocol === 'responses' && (
                      <p data-testid="responses-guide" className="text-[11px] text-[var(--fg-muted)]">
                        {en
                          ? 'Client API key only; no OAuth or admin keys.'
                          : '仅填客户端密钥，勿填 OAuth 或管理密钥。'}
                      </p>
                    )}
                    {gw.lastError && (
                      <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[11px] text-[var(--status-warn)]">
                        {gw.lastError}
                        {gw.lastError.includes('HTTP 401') &&
                          (en ? ' · Check API key' : ' · 请检查密钥')}
                      </div>
                    )}

                    <GatewayCredentials endpoint={gw} onChange={(patch) => handleUpdateEndpoint(idx, patch)} />
                    {gw.enabled && !!gw.models?.length && (
                      <label className="flex flex-wrap items-center gap-2 min-w-0 text-[11px] text-[var(--fg-muted)]">
                        {en ? 'Default chat model' : '默认对话模型'}
                        <select data-testid="gateway-chat-model"
                          className="flex-1 min-w-0 max-w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1.5 bg-[var(--bg-surface)] text-[var(--fg-primary)]"
                          value={selected}
                          onChange={(e) => setRouting((prev) => ({ ...prev, chat: { gatewayId: gw.id, modelId: e.target.value } }))}>
                          <option value="" disabled>{en ? 'Choose a chat-capable model' : '选择支持对话的模型'}</option>
                          {unlisted && <option disabled value={selected}>
                            {selected} · {en ? 'not listed' : '未列出'}
                          </option>}
                          {chatModels.map((model) => <option key={model} value={model}>{model}</option>)}
                        </select>
                        {unlisted && <span data-testid="model-not-listed" role="status"
                          className="basis-full break-words text-[var(--status-warn)]">
                          {en ? 'Model not listed; pick another if needed.'
                            : '当前模型未在列表中，如无法调用请另选。'}
                        </span>}
                      </label>
                    )}

                    <details
                      open={gw.ttlProvider === 'lmstudio' || gw.ttlProvider === 'ollama' || undefined}
                      className="pt-1"
                    >
                      <summary className="cursor-pointer text-[11px] text-[var(--fg-muted)]">
                        {en ? 'Local model residency' : '本地模型驻留'}
                      </summary>
                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
                          <span>{en ? 'Local model service' : '本地模型服务'}</span>
                          <select
                            data-testid="ttl-provider"
                            value={gw.ttlProvider ?? 'none'}
                            aria-label={en ? 'Local model service' : '本地模型服务'}
                            onChange={(e) =>
                              handleUpdateEndpoint(idx, {
                                ttlProvider: e.target.value as 'none' | 'lmstudio' | 'ollama',
                              })
                            }
                            className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] text-[11px] focus:outline-none focus:border-[var(--accent)]"
                          >
                            <option value="none">{en ? 'Off' : '关闭'}</option>
                            <option value="lmstudio">LM Studio</option>
                            <option value="ollama">Ollama</option>
                          </select>
                        </label>
                        {(gw.ttlProvider === 'lmstudio' || gw.ttlProvider === 'ollama') && (
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
                            <span>{en ? 'Unload after idle (s)' : '空闲后卸载（秒）'}</span>
                            <input
                              type="number"
                              min={10}
                              value={gw.defaultTtlSeconds ?? 3600}
                              onChange={(e) =>
                                handleUpdateEndpoint(idx, {
                                  defaultTtlSeconds: Math.max(10, Number(e.target.value) || 3600),
                                })
                              }
                              className="w-24 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono tabular-nums text-[11px] focus:outline-none focus:border-[var(--accent)]"
                            />
                          </label>
                        )}
                      </div>
                    </details>
                  </div>
                );
              };

              return (
              <section className="space-y-4" data-settings-panel="providers">
                <div className="flex flex-wrap items-center gap-2">
                  {onDiscoverGateways && (
                    <button
                      type="button"
                      disabled={probing || checking}
                      onClick={handleDiscover}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--status-ok)_10%,var(--bg-elevated))] text-[var(--status-ok)] hover:border-[var(--status-ok)] disabled:opacity-50 cursor-pointer"
                    >
                      <Radar className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.chat.discoverLocalBtn}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={probing || checking}
                    data-testid="probe-drafts"
                    onClick={handleProbe}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{probing ? t.settings.probing : t.settings.probeModels}</span>
                  </button>
                  <button type="button" data-testid="ecpa-preset" onClick={useEcpa} disabled={probing || checking}
                    className="px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer">
                    {en ? 'Local ECPA' : 'ECPA 本地代理'}
                  </button>
                  <button
                    type="button"
                    data-testid="add-endpoint"
                    onClick={handleAddEndpoint}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{t.settings.addProvider}</span>
                  </button>
                </div>

                {!checkReady ? (
                  <p data-testid="check-chat-guide" tabIndex={-1} className="text-[11px] leading-relaxed text-[var(--fg-muted)] focus:text-[var(--fg-primary)]">
                    {en ? 'Select and save a chat model to test.' : '先在“模型”中选择并保存对话模型。'}
                  </p>
                ) : (
                  <div data-testid="check-chat-guide" tabIndex={-1} className="flex flex-wrap items-center justify-between gap-2 py-2 border-y border-[var(--border-subtle)]">
                    <div className="min-w-0 flex-1 basis-[200px] text-[11px] text-[var(--fg-muted)]">
                      <span className="text-xs font-medium text-[var(--fg-primary)] break-all">{chatGateway?.name} · {routing.chat.modelId}</span>
                      {checkDirty && <span className="ml-2">{en ? 'Save first' : '需先保存'}</span>}
                    </div>
                    <button type="button" data-testid="check-chat" onClick={() => void checkChat()}
                      disabled={checkDirty || checking || probing || saving}
                      className="text-xs px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50">
                      {checking ? (en ? 'Checking…' : '试发中…') :
                        (en ? 'Send test · may cost' : '试发一条 · 可能计费')}
                    </button>
                  </div>
                )}
                {probeNotice && (
                  <div role="status" data-testid="gateway-notice" className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] break-all text-xs text-[var(--status-ok)]">
                    {probeNotice}
                  </div>
                )}

                <div>
                  {primaryGateways.map(({ gw, idx }) => renderGatewayCard(gw, idx))}
                  {foldedGateways.length > 0 && (
                    <details className="pt-2">
                      <summary className="cursor-pointer text-xs font-medium text-[var(--fg-muted)]">
                        +{foldedGateways.length} {en ? 'disabled providers' : '已停用服务商'}
                      </summary>
                      <div className="mt-2">
                        {foldedGateways.map(({ gw, idx }) => renderGatewayCard(gw, idx))}
                      </div>
                    </details>
                  )}
                </div>

                {/* Local Model Residency & Idle TTL Panel (ONLY rendered when at least one gateway explicitly declares TTL support) */}
                {localModelsStatus && localModelsStatus.supportedGateways.length > 0 && (
                  <div
                    data-testid="local-models-residency-panel"
                    className="mt-4 pt-4 border-t border-[var(--border-subtle)] space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        <h4 className="font-semibold text-[var(--fg-primary)]">
                          {en ? 'Local models' : '本地模型'}
                        </h4>
                      </div>
                      <button
                        type="button"
                        disabled={localModelsBusy}
                        onClick={() => void loadLocalModels()}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${localModelsBusy ? 'animate-spin' : ''}`}
                          strokeWidth={1.5}
                        />
                        <span>{en ? 'Refresh' : '刷新状态'}</span>
                      </button>
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {localModelsStatus.supportedGateways.map((lgw) => {
                        const queueTotal = lgw.instances.reduce(
                          (sum, inst) => sum + (inst.waitQueueLength || 0),
                          0,
                        );
                        return (
                          <div key={lgw.gatewayId} className="py-2.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-medium text-[var(--fg-primary)] truncate">
                                  {lgw.gatewayName}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                                  {lgw.provider}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 text-[11px] tabular-nums">
                                <span
                                  className={
                                    lgw.reachable
                                      ? 'text-[var(--status-ok)]'
                                      : 'text-[var(--status-warn)]'
                                  }
                                >
                                  {lgw.reachable
                                    ? en ? 'Online' : '在线'
                                    : en ? 'Unreachable' : '无法连接'}
                                </span>
                                {queueTotal > 0 && (
                                  <span className="text-[var(--fg-muted)]">
                                    {en ? 'Queue:' : '等待队列：'}
                                    {queueTotal}
                                  </span>
                                )}
                              </div>
                            </div>

                            {lgw.instances.length === 0 ? (
                              <div className="text-[11px] text-[var(--fg-muted)]">
                                {en ? 'None loaded' : '无已加载模型'}
                              </div>
                            ) : (
                              <div className="divide-y divide-[var(--border-subtle)] pl-2">
                                {lgw.instances.map((inst) => {
                                  const key = `${lgw.gatewayId}::${inst.modelId}`;
                                  const isOwned = inst.owner === 'omnikernel';
                                  return (
                                    <div
                                      key={key}
                                      className="py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                        <span className="omni-mono font-medium text-[var(--fg-primary)] truncate">
                                          {inst.modelId}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] text-[var(--fg-muted)]">
                                          {inst.state}
                                        </span>
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[10px] ${
                                            isOwned
                                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                              : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                                          }`}
                                        >
                                          {isOwned
                                            ? en ? 'Owned' : '本客户端'
                                            : en ? 'External' : '其他应用'}
                                        </span>
                                      </div>
                                      {isOwned && (
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          <input
                                            type="number"
                                            min={5}
                                            value={ttlDrafts[key] ?? String(inst.ttlSeconds ?? 3600)}
                                            onChange={(e) =>
                                              setTtlDrafts((prev) => ({
                                                ...prev,
                                                [key]: e.target.value,
                                              }))
                                            }
                                            aria-label={en ? 'Unload after idle (s)' : '空闲后卸载（秒）'}
                                            className="w-20 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono tabular-nums text-[11px]"
                                          />
                                          <button
                                            type="button"
                                            disabled={localModelsBusy}
                                            onClick={() =>
                                              void handleApplyInstanceTtl(lgw.gatewayId, inst.modelId)
                                            }
                                            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                                          >
                                            {en ? 'Apply' : '设置时长'}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={localModelsBusy}
                                            onClick={() =>
                                              void handleEvictOwnedModel(lgw.gatewayId, inst.modelId)
                                            }
                                            className="px-2 py-0.5 rounded border border-[var(--status-danger)]/50 text-[var(--status-danger)] hover:bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] cursor-pointer"
                                          >
                                            {en ? 'Unload' : '立即卸载'}
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Secondary Section: Offline Demo Mode */}
                {onTogglePlayground && (
                  <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="font-medium text-[var(--fg-primary)] flex items-center gap-1.5">
                      <FlaskConical className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                      <span>{t.settings.offlineDemoHeading}</span>
                    </div>
                    <button
                      type="button"
                      disabled={probing || checking}
                      data-testid="toggle-playground"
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
              );
            })()}

            {/* Tab 2: Model Roles */}
            {primary && activeTab === 'routing' && (() => {
              const renderRoleRow = ({ role, label }: { role: ModelRole; label: string }) => {
                const target = routing[role] ?? { modelId: '' };
                return (
                  <div key={role} className="py-3 space-y-2">
                    <div className="font-medium text-[var(--fg-primary)]">{label}</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        data-role-gateway={role}
                        value={target.gatewayId ?? ''}
                        aria-label={label}
                        onChange={(e) =>
                          setRouting((prev) => ({
                            ...prev,
                            [role]: {
                              ...prev[role],
                              gatewayId: e.target.value,
                            },
                          }))
                        }
                        className="w-36 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="">{role === 'chat' ? (en ? 'Match model' : '按模型匹配') : t.settings.autoSelect}</option>
                        {target.gatewayId && !gateways.some((g) => g.id === target.gatewayId) &&
                          <option disabled value={target.gatewayId}>{en ? 'Unavailable' : '原服务商不可用'}</option>}
                        {gateways.map((g) => (
                          <option key={g.id} value={g.id} disabled={!g.enabled}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        data-role-model={role}
                        aria-label={label + ' ID'}
                        list="omni-model-datalist"
                        value={target.modelId}
                        onChange={(e) =>
                          setRouting((prev) => ({
                            ...prev,
                            [role]: { ...prev[role], modelId: e.target.value },
                          }))
                        }
                        placeholder={t.settings.modelInputPlaceholder}
                        className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                  </div>
                );
              };

              return (
              <section className="space-y-4 text-xs" data-settings-panel="routing">
                <div className="divide-y divide-[var(--border-subtle)]">
                  {primaryRoleMeta.map(renderRoleRow)}
                </div>
                {foldedRoleMeta.length > 0 && (
                  <details>
                    <summary className="cursor-pointer font-medium text-[var(--fg-muted)]">
                      +{foldedRoleMeta.length} {en ? 'more roles' : '更多角色'}
                    </summary>
                    <div className="divide-y divide-[var(--border-subtle)] mt-2">
                      {foldedRoleMeta.map(renderRoleRow)}
                    </div>
                  </details>
                )}

                <datalist id="omni-model-datalist">
                  {modelChoices.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </section>
              );
            })()}

            {/* Tab 3: Capabilities & Sources */}
            {activeTab === 'capabilities' && (primary || detail === 'voice') && (
              <section className="space-y-4 text-xs" data-settings-panel="capabilities">
                {primary && <>
                  <h3 className="font-medium">{en ? 'Desktop tools' : '桌面工具'}</h3>
                <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                  {toolLinks.map(([name, gene, title]) => {
                    const enabled = genes?.find(g => g.id === gene)?.enabled;
                    const needsEnable = !enabled && name !== 'computer';
                    return <div key={name} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                      <div className="font-medium">{title}</div>
                      <button type="button" data-testid={'settings-open-' + name} disabled={saving || checking || probing || desktop.broadcast}
                        onClick={e => { if (e.currentTarget.form?.reportValidity()) void handleSave(e, name); }}
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 text-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer">
                        {needsEnable ? (en ? 'Save, enable and open' : '保存、启用并打开') : (en ? 'Save and open' : '保存并打开')}<ArrowUpRight size={13} />
                      </button>
                    </div>;
                  })}
                </div>
                {desktop.broadcast && <p className="text-[var(--fg-muted)]">{en ? 'Exit broadcast mode first.' : '请先退出主播模式。'}</p>}

                {/* 1. Document Parser */}
                <fieldset disabled={disabledSource('document')} onChangeCapture={() => edited.current.add('document')} className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="font-medium text-[var(--fg-primary)]">
                    {en ? 'Document parsing' : '文档解析'}
                  </div>
                  <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Parser' : '解析方式'}
                      </span>
                      <select
                        data-testid="settings-doc-parser-mode"
                        value={docParserConfig.mode}
                        onChange={(e) =>
                          setDocParserConfig((prev) => ({
                            ...prev,
                            mode: e.target.value as DocumentParserConfig['mode'],
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="none">
                          {en ? 'Built-in' : '内置解析器'}
                        </option>
                        <option value="local_mcp">Docling MCP</option>
                        <option value="local_cli">
                          {en ? 'Local program' : '本地程序'}
                        </option>
                      </select>
                    </label>
                    {docParserConfig.mode === 'local_cli' && <label className="space-y-1">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Program SHA-256' : '程序 SHA-256'}
                      </span>
                      <input
                        type="text"
                        data-testid="settings-doc-parser-sha256"
                        value={docParserConfig.pinnedSha256 ?? ''}
                        onChange={(e) =>
                          setDocParserConfig((prev) => ({ ...prev, pinnedSha256: e.target.value }))
                        }
                        placeholder="SHA-256"
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </label>}
                  </div>
                  {docParserConfig.mode === 'local_mcp' && (
                    <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'MCP Server ID' : 'MCP 服务 ID'}
                        </span>
                        <input
                          type="text"
                          value={docParserConfig.mcpServerId ?? ''}
                          onChange={(e) =>
                            setDocParserConfig((prev) => ({ ...prev, mcpServerId: e.target.value }))
                          }
                          placeholder="docling"
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'MCP Tool Name' : 'MCP 工具名'}
                        </span>
                        <input
                          type="text"
                          value={docParserConfig.mcpToolName ?? ''}
                          onChange={(e) =>
                            setDocParserConfig((prev) => ({ ...prev, mcpToolName: e.target.value }))
                          }
                          placeholder="convert_document"
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                    </div>
                  )}
                  {docParserConfig.mode === 'local_cli' && (
                    <label className="space-y-1 block">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'CLI path' : '程序路径'}
                      </span>
                      <input
                        type="text"
                        data-testid="settings-doc-parser-cli"
                        value={docParserConfig.cliCommand ?? ''}
                        onChange={(e) =>
                          setDocParserConfig((prev) => ({ ...prev, cliCommand: e.target.value }))
                        }
                        placeholder={en ? 'CLI path' : '程序路径'}
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </label>
                  )}
                </fieldset>

                {/* 2. Web Search Source */}
                <fieldset disabled={disabledSource('search')} onChangeCapture={() => edited.current.add('search')} className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="font-medium text-[var(--fg-primary)]">
                    {en ? 'Web search' : '联网搜索'}
                  </div>
                  <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Search engine' : '搜索引擎'}
                      </span>
                      <select
                        data-testid="settings-web-search-mode"
                        value={webSearchConfig.mode}
                        onChange={(e) =>
                          setWebSearchConfig((prev) => ({
                            ...prev,
                            mode: e.target.value as WebSearchConfig['mode'],
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="none">{en ? 'Off' : '关闭'}</option>
                        <option value="searxng">SearXNG</option>
                        <option value="mcp">MCP Search</option>
                      </select>
                    </label>
                    {webSearchConfig.mode === 'searxng' && (
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">SearXNG URL</span>
                        <input
                          type="text"
                          data-testid="settings-searxng-url"
                          value={webSearchConfig.searxngUrl ?? ''}
                          onChange={(e) =>
                            setWebSearchConfig((prev) => ({ ...prev, searxngUrl: e.target.value }))
                          }
                          placeholder={en ? 'Service URL' : '服务地址'}
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                    )}
                    {webSearchConfig.mode === 'mcp' && (
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'MCP Server ID' : 'MCP 服务 ID'}
                        </span>
                        <input
                          type="text"
                          data-testid="settings-search-mcp-server" required
                          value={webSearchConfig.mcpServerId ?? ''}
                          onChange={(e) =>
                            setWebSearchConfig((prev) => ({ ...prev, mcpServerId: e.target.value }))
                          }
                          placeholder="search-mcp"
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                    )}
                  </div>
                  {webSearchConfig.mode === 'mcp' && (
                    <label className="block text-[11px] text-[var(--fg-muted)]">
                      {en ? 'MCP search tool name' : 'MCP 搜索工具名'}
                      <input type="text" data-testid="settings-search-mcp-tool" required
                        value={webSearchConfig.mcpToolName ?? ''} placeholder="web_search"
                        onChange={(e) => setWebSearchConfig((prev) => ({ ...prev, mcpToolName: e.target.value }))}
                        className="mt-1 w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono" />
                    </label>
                  )}
                  {(webSearchConfig.mode !== 'none' || allowedDomainsText.trim().length > 0) && (
                    <label className="space-y-1 block">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Allowed domains' : '允许读取的域名'}
                      </span>
                      <input
                        type="text"
                        data-testid="settings-web-allowed-domains"
                        value={allowedDomainsText}
                        onChange={(e) => setAllowedDomainsText(e.target.value)}
                        placeholder={en ? 'Domains' : '允许域名'}
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </label>
                  )}
                </fieldset>
                </>}

                {/* 3. Voice Input Adapter */}
                <fieldset disabled={disabledSource('voice')} onChangeCapture={() => edited.current.add('voice')} className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium text-[var(--fg-primary)]">
                      {en ? 'Voice input' : '语音输入'}
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="settings-voice-enabled-toggle"
                        checked={voiceEnabledDraft}
                        onChange={(e) => setVoiceEnabledDraft(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>{en ? 'Enable voice dictation' : '启用语音输入'}</span>
                    </label>
                  </div>
                  <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Transcription service' : '语音识别方式'}
                      </span>
                      <select
                        data-testid="settings-voice-provider"
                        value={voiceConfig.provider}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({
                            ...prev,
                            provider: e.target.value as VoiceProviderMode,
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                      >
                        <option value="web_speech">
                          {en ? 'Browser' : '浏览器语音识别'}
                        </option>
                        <option value="whisper_cpp">
                          {en ? 'Local whisper.cpp' : '本地 whisper.cpp'}
                        </option>
                        <option value="openai_stt">
                          {en ? 'OpenAI-compatible service' : '兼容 OpenAI 的语音服务'}
                        </option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en ? 'Dictation Language' : '识别语言'}
                      </span>
                      <input
                        type="text"
                        data-testid="settings-voice-language"
                        value={voiceConfig.language}
                        onChange={(e) =>
                          setVoiceConfig((prev) => ({ ...prev, language: e.target.value }))
                        }
                        placeholder="zh-CN"
                        className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </label>
                  </div>
                  {voiceConfig.provider !== 'whisper_cpp' && (
                    <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
                      {voiceConfig.provider === 'openai_stt'
                        ? (en ? 'Audio is sent to the selected provider and billed separately.'
                          : '录音将发往所选服务商，语音费用另计。')
                        : (en ? 'Speech may be processed by browser online services.'
                          : '语音可能由浏览器的在线服务处理。')}
                    </p>
                  )}
                  {voiceConfig.provider === 'whisper_cpp' && (
                    <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'whisper.cpp Binary Path' : 'whisper.cpp 可执行路径'}
                        </span>
                        <input
                          type="text"
                          data-testid="settings-whisper-program"
                          value={voiceConfig.whisperBinaryPath}
                          onChange={(e) =>
                            setVoiceConfig((prev) => ({ ...prev, whisperBinaryPath: e.target.value }))
                          }
                          placeholder={en ? 'Binary path' : '程序路径'}
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'Whisper Model Path' : 'Whisper 模型文件路径'}
                        </span>
                        <input
                          type="text"
                          value={voiceConfig.whisperModelPath}
                          onChange={(e) =>
                            setVoiceConfig((prev) => ({ ...prev, whisperModelPath: e.target.value }))
                          }
                          placeholder={en ? 'Model path' : '模型路径'}
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                    </div>
                  )}
                  {voiceConfig.provider === 'openai_stt' && (
                    <div className="grid grid-cols-1 min-[640px]:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'Service provider' : '语音服务商'}
                        </span>
                        <select
                          data-testid="settings-voice-gateway"
                          value={voiceConfig.sttGatewayId}
                          onChange={(e) =>
                            setVoiceConfig((prev) => ({ ...prev, sttGatewayId: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                        >
                          <option value="">{en ? 'Select speech gateway' : '请选择语音服务商'}</option>
                          {voiceConfig.sttGatewayId && !gateways.some((g) => g.id === voiceConfig.sttGatewayId && canTranscribe(g)) &&
                            <option disabled value={voiceConfig.sttGatewayId}>{en ? 'Unavailable' : '原服务商不可用'}</option>}
                          {gateways.filter(canTranscribe).map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--fg-muted)] block">
                          {en ? 'STT Model ID' : '语音识别模型'}
                        </span>
                        <input
                          type="text"
                          value={voiceConfig.sttModelId}
                          onChange={(e) =>
                            setVoiceConfig((prev) => ({ ...prev, sttModelId: e.target.value }))
                          }
                          placeholder="whisper-1"
                          className="w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </label>
                    </div>
                  )}
                </fieldset>
                {detail === 'voice' && <ReadingSettings value={desktop} change={setDesktop}/>}
              </section>
            )}

            {/* Tab 4: Integrations & Channels */}
            {primary && activeTab === 'integrations' && (() => {
              const imParts = [
                w7Summary.imChannels > 0 ? `${w7Summary.imChannels} ${en ? 'channels' : '通道'}` : '',
                w7Summary.imPendingDrafts > 0 ? `${w7Summary.imPendingDrafts} ${en ? 'pending drafts' : '待审草稿'}` : '',
              ].filter(Boolean);
              const a2aParts = [
                w7Summary.a2aEndpoints > 0 ? `${w7Summary.a2aEndpoints} ${en ? 'endpoints' : '端点'}` : '',
                w7Summary.a2aTasks > 0 ? `${w7Summary.a2aTasks} ${en ? 'tasks' : '任务'}` : '',
                w7Summary.a2aReconcile > 0 ? `${w7Summary.a2aReconcile} needs_reconcile` : '',
              ].filter(Boolean);
              return (
              <section className="space-y-4 text-xs" data-settings-panel="integrations">
                <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                  {/* 1. IM External Task Entry */}
                  <label className="flex items-start gap-2.5 py-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-im-bridge-toggle"
                      checked={imEnabledDraft}
                      disabled={disabledBridge('IM')}
                      onChange={(e) => { edited.current.add('IM'); setImEnabledDraft(e.target.checked); }}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-[var(--fg-primary)]">
                          {en ? 'Messaging apps' : '消息应用'}
                        </span>
                        {imParts.length > 0 && (
                          <span className="text-[10px] omni-mono text-[var(--fg-muted)]">
                            {imParts.join(' · ')}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en
                          ? 'External messaging; approvals and sending stay local.'
                          : '外部消息接入，审批与发送留在本机确认。'}
                      </span>
                    </div>
                  </label>

                  {/* 2. A2A v1.0 Remote Bridge */}
                  <label className="flex items-start gap-2.5 py-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-a2a-bridge-toggle"
                      checked={a2aEnabledDraft}
                      disabled={disabledBridge('A2A')}
                      onChange={(e) => { edited.current.add('A2A'); setA2aEnabledDraft(e.target.checked); }}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-[var(--fg-primary)]">
                          {en ? 'Remote agents (A2A)' : '远程智能体（A2A）'}
                        </span>
                        {a2aParts.length > 0 && (
                          <span className="text-[10px] omni-mono text-[var(--fg-muted)]">
                            {a2aParts.join(' · ')}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--fg-muted)] block">
                        {en
                          ? 'Sends task data to configured remote agents.'
                          : '任务数据将发往已配置的远程智能体。'}
                      </span>
                    </div>
                  </label>

                  {/* 3. MCP Apps Interactive Views */}
                  <label className="flex items-start gap-2.5 py-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-mcp-apps-toggle"
                      checked={mcpAppsEnabledDraft}
                      disabled={disabledBridge('MCP Apps')}
                      onChange={(e) => { edited.current.add('MCP Apps'); setMcpAppsEnabledDraft(e.target.checked); }}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-[var(--fg-primary)]">
                          {en ? 'MCP Apps' : 'MCP 应用'}
                        </span>
                        {w7Summary.mcpUiResources > 0 && (
                          <span className="text-[10px] omni-mono text-[var(--fg-muted)]">
                            {w7Summary.mcpUiResources} {en ? 'ui:// views' : '个只读视图'}
                          </span>
                        )}
                      </div>
                    </div>
                  </label>
                </div>
              </section>
              );
            })()}

            {/* Tab 5: Safety, Theme & Language */}
            {primary && activeTab === 'safety' && (
              <section className="setting-groups" data-settings-panel="safety">
                <GeneralSettings terminalFamily={localData.terminalFamily} defaultFolder={localData.defaultFolder}
                  login={loginDraft ?? login} changeLogin={setLoginDraft}
                  plugins={plugins ?? !!genes.find(g => g.id === 'ts_extensions')?.enabled} changePlugins={setPlugins}
                  gateway={chatGateway} gateways={gateways} model={routing.chat.modelId} value={desktop} onChange={setDesktop} language={selectedLocale}
                  setLanguage={setSelectedLocale} sendKey={draftKey} changeKey={changeKey}
                  permission={defaultPermissionMode} setPermission={setDefaultPermissionMode} prefs={prefs} setPrefs={setPrefs} />
                <div>
                  <h3>{en ? 'Budget and privacy' : '预算与隐私'}</h3>
                  <SettingRow title={t.settings.dailyBudgetLabel} help={en ? '0 = unlimited' : '0 表示不限额'}>
                    <input type="number" aria-label={t.settings.dailyBudgetLabel} min={0} step="any" data-testid="settings-budget" required
                      value={dailyBudgetUsd} onChange={e => setDailyBudgetUsd(e.target.value)} />
                  </SettingRow>
                <div className="settings-checklist">
                  <label className="cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-default-honest-toggle"
                      checked={defaultStrictHonesty}
                      onChange={(e) => setDefaultStrictHonesty(e.target.checked)}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div>
                      <span className="font-medium text-[var(--fg-primary)] block">
                        {en ? 'Explain blockers first' : '先说明任务受阻的原因'}
                      </span>
                    </div>
                  </label>

                  <label className="cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-strict-budget-toggle"
                      checked={strictBudget}
                      onChange={(e) => setStrictBudget(e.target.checked)}
                      className="accent-[var(--accent)] mt-0.5"
                    />
                    <div>
                      <span className="font-medium text-[var(--fg-primary)] block">
                        {en ? 'Block unpriced models' : '阻止使用未设置价格的模型'}
                      </span>
                    </div>
                  </label>

                  <label className="cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="settings-redaction"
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

                  <label className="cursor-pointer">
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
                </div>
                <ModelPrices rows={prices} selectedModel={routing.chat.modelId ?? ''} models={modelChoices}
                  expanded={edited.current.has('pricing')}
                  onChange={(next) => { edited.current.add('pricing'); setPrices(next); }} />
              </section>
            )}

            {/* Tab 4: Logs */}
            {primary && activeTab === 'diagnostics' &&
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
                        {daemonLogPath && (
                          <span
                            title={daemonLogPath}
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)] truncate"
                          >
                            <ScrollText className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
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
                          data-testid="settings-log-query"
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
          </div>

          {probeError && <div role="alert" className="mx-5 mb-2 px-3 py-2 text-xs max-h-20 overflow-auto break-words text-[var(--status-danger)]">{probeError}</div>}
          <div className="settings-footer">
            {primary && activeTab === 'diagnostics' ? (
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
                  disabled={saving || probing || checking}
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
  );
};
