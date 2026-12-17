import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  Eye,
  MessageSquare,
  Network,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  A2aEndpointRecord,
  A2aTaskRecord,
  ImChannelRecord,
  ImInboxDraftRecord,
  ImPlatform,
  McpAppInstanceView,
  McpUiResource,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface Wave7IntegrationsPanelProps {
  sessionId: string;
  onToggleGene?: (id: string, enabled: boolean) => Promise<void>;
}

type SubTab = 'im' | 'a2a' | 'mcp_apps';

function shortId(id: string): string {
  return id.length > 10 ? id.slice(0, 8) : id;
}

const DISABLED_PRIMARY_BTN =
  'disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100';
const VISIBLE_A2A_TASKS = 3;

const Wave7IntegrationsPanel: React.FC<Wave7IntegrationsPanelProps> = ({
  sessionId,
  onToggleGene,
}) => {
  const { locale } = useI18n();
  const [subTab, setSubTab] = useState<SubTab>('im');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // IM Bridge state
  const [imEnabled, setImEnabled] = useState(false);
  const [imChannels, setImChannels] = useState<ImChannelRecord[]>([]);
  const [imDrafts, setImDrafts] = useState<ImInboxDraftRecord[]>([]);
  const [newChName, setNewChName] = useState('');
  const [newChPlatform, setNewChPlatform] = useState<ImPlatform>('telegram');
  const [newChTokenOrUrl, setNewChTokenOrUrl] = useState('');
  const [showAddImChannel, setShowAddImChannel] = useState(false);
  const [showSentDrafts, setShowSentDrafts] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // A2A Bridge state
  const [a2aEnabled, setA2aEnabled] = useState(false);
  const [a2aEndpoints, setA2aEndpoints] = useState<A2aEndpointRecord[]>([]);
  const [a2aTasks, setA2aTasks] = useState<A2aTaskRecord[]>([]);
  const [showAddA2aEndpoint, setShowAddA2aEndpoint] = useState(false);
  const [showAllA2aTasks, setShowAllA2aTasks] = useState(false);
  const [newEpName, setNewEpName] = useState('');
  const [newEpUrl, setNewEpUrl] = useState('');
  const [newEpToken, setNewEpToken] = useState('');
  const [dispatchEpId, setDispatchEpId] = useState('');
  const [dispatchCtxId, setDispatchCtxId] = useState('');
  const [dispatchPrompt, setDispatchPrompt] = useState('');

  // MCP Apps state
  const [mcpAppsEnabled, setMcpAppsEnabled] = useState(false);
  const [uiResources, setUiResources] = useState<McpUiResource[]>([]);
  const [activeAppInstance, setActiveAppInstance] = useState<McpAppInstanceView | null>(null);
  const [forceTextFallback, setForceTextFallback] = useState(false);

  const loadAll = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const [chRes, drRes, epRes, tkRes, appRes] = await Promise.all([
        api.listImChannels().catch(() => ({ enabled: false, channels: [] })),
        api.listImDrafts().catch(() => ({ enabled: false, drafts: [] })),
        api.listA2aEndpoints().catch(() => ({ enabled: false, endpoints: [] })),
        api.listA2aTasks().catch(() => ({ enabled: false, tasks: [] })),
        api.listMcpAppResources().catch(() => ({ enabled: false, resources: [], instances: [] })),
      ]);
      setImEnabled(Boolean(chRes.enabled));
      setImChannels(chRes.channels || []);
      setImDrafts(drRes.drafts || []);
      setA2aEnabled(Boolean(epRes.enabled));
      setA2aEndpoints(epRes.endpoints || []);
      setA2aTasks(tkRes.tasks || []);
      if (!dispatchEpId && epRes.endpoints?.[0]?.endpoint_id) {
        setDispatchEpId(epRes.endpoints[0].endpoint_id);
      }
      setMcpAppsEnabled(Boolean(appRes.enabled));
      setUiResources(appRes.resources || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [dispatchEpId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleGene = async (id: 'im_bridge' | 'a2a_bridge' | 'mcp_apps', next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (onToggleGene) {
        await onToggleGene(id, next);
      } else {
        await api.patchGene(id, { enabled: next });
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateImChannel = async () => {
    if (!newChName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.createImChannel({
        name: newChName.trim(),
        platform: newChPlatform,
        config:
          newChPlatform === 'telegram'
            ? { botToken: newChTokenOrUrl.trim() || undefined }
            : { webhookUrl: newChTokenOrUrl.trim() || undefined },
      });
      setNewChName('');
      setNewChTokenOrUrl('');
      setShowAddImChannel(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateA2aEndpoint = async () => {
    if (!newEpName.trim() || !newEpUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.upsertA2aEndpoint({
        name: newEpName.trim(),
        baseUrl: newEpUrl.trim(),
        authToken: newEpToken.trim() || undefined,
      });
      setNewEpName('');
      setNewEpUrl('');
      setNewEpToken('');
      setShowAddA2aEndpoint(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchA2a = async () => {
    if (!dispatchEpId || !dispatchPrompt.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.dispatchA2aTask({
        endpointId: dispatchEpId,
        sessionId,
        contextId: dispatchCtxId.trim() || undefined,
        prompt: dispatchPrompt.trim(),
      });
      setDispatchPrompt('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRenderMcpApp = async (res: McpUiResource) => {
    setBusy(true);
    setError(null);
    try {
      const out = await api.renderMcpApp({
        serverId: res.serverId,
        resourceUri: res.uri,
        sessionId,
        clientSupportsIsolation: !forceTextFallback,
      });
      setActiveAppInstance(out.instance);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pendingDrafts = imDrafts.filter((d) => !d.outbound_confirmed);
  const sentDrafts = imDrafts.filter((d) => d.outbound_confirmed);
  const shouldFoldDrafts = pendingDrafts.length > 0 && sentDrafts.length > 0;
  const visibleDrafts = shouldFoldDrafts
    ? showSentDrafts
      ? [...pendingDrafts, ...sentDrafts]
      : pendingDrafts
    : imDrafts;

  const activeA2aTasks = a2aTasks.filter(
    (tk) => tk.status !== 'completed' && tk.status !== 'canceled',
  );
  const otherA2aTasks = a2aTasks.filter(
    (tk) => tk.status === 'completed' || tk.status === 'canceled',
  );
  const orderedA2aTasks = [...activeA2aTasks, ...otherA2aTasks];
  const minA2aVisible = Math.max(VISIBLE_A2A_TASKS, activeA2aTasks.length);
  const visibleA2aTasks = showAllA2aTasks
    ? orderedA2aTasks
    : orderedA2aTasks.slice(0, minA2aVisible);
  const hiddenA2aCount = Math.max(0, orderedA2aTasks.length - visibleA2aTasks.length);

  return (
    <div className="space-y-3 text-xs" data-testid="wave7-integrations-panel">
      {/* Sub-tab header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="w7-subtab-im"
            onClick={() => setSubTab('im')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer ${
              subTab === 'im'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{locale === 'en' ? 'IM Entry' : 'IM 入口'}</span>
            {imEnabled && <span className="text-[10px] text-[var(--status-ok)]">ON</span>}
          </button>

          <button
            type="button"
            data-testid="w7-subtab-a2a"
            onClick={() => setSubTab('a2a')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer ${
              subTab === 'a2a'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Network className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>A2A v1.0</span>
            {a2aEnabled && <span className="text-[10px] text-[var(--status-ok)]">ON</span>}
          </button>

          <button
            type="button"
            data-testid="w7-subtab-mcp-apps"
            onClick={() => setSubTab('mcp_apps')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer ${
              subTab === 'mcp_apps'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <AppWindow className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>MCP Apps</span>
            {mcpAppsEnabled && <span className="text-[10px] text-[var(--status-ok)]">ON</span>}
          </button>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          <span>{locale === 'en' ? 'Refresh' : '刷新'}</span>
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)] text-[11px]">
          {error}
        </div>
      )}

      {/* 1. IM External Task Entry */}
      {subTab === 'im' && (
        <div className="space-y-3">
          <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium text-[var(--fg-primary)] flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                <span>{locale === 'en' ? 'IM Entry' : 'IM 外部入口'}</span>
              </div>
              <p className="text-[11px] text-[var(--fg-muted)] m-0">
                {locale === 'en'
                  ? 'Sends replies to external IM platforms; external identities cannot approve high-risk actions.'
                  : '外发消息将发送至第三方 IM 平台；外部身份无法批准高危操作。'}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleGene('im_bridge', !imEnabled)}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer shrink-0 ${
                imEnabled
                  ? 'border-[var(--status-ok)] text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
              }`}
            >
              {imEnabled
                ? locale === 'en'
                  ? 'Disable'
                  : '停用'
                : locale === 'en'
                  ? 'Enable'
                  : '启用'}
            </button>
          </div>

          {imEnabled && (
            <>
              {imChannels.length > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowAddImChannel((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border cursor-pointer ${
                      showAddImChannel
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <Plus className="w-3 h-3" strokeWidth={1.5} />
                    <span>{locale === 'en' ? 'Add Channel' : '添加通道'}</span>
                  </button>
                </div>
              )}

              {(imChannels.length === 0 || showAddImChannel) && (
                <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={newChPlatform}
                      onChange={(e) => setNewChPlatform(e.target.value as ImPlatform)}
                      className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                      <option value="telegram">Telegram</option>
                      <option value="discord">Discord</option>
                      <option value="webhook">Webhook</option>
                    </select>
                    <input
                      type="text"
                      value={newChName}
                      onChange={(e) => setNewChName(e.target.value)}
                      placeholder={locale === 'en' ? 'Channel name' : '通道名称'}
                      className="flex-1 min-w-[140px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    />
                    <input
                      type="text"
                      value={newChTokenOrUrl}
                      onChange={(e) => setNewChTokenOrUrl(e.target.value)}
                      placeholder={newChPlatform === 'telegram' ? 'Bot Token' : 'https://...'}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                    />
                    <button
                      type="button"
                      disabled={busy || !newChName.trim()}
                      onClick={() => void handleCreateImChannel()}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{locale === 'en' ? 'Add' : '添加'}</span>
                    </button>
                  </div>
                </div>
              )}

              {imChannels.length > 0 && (
                <div className="space-y-2">
                  {imChannels.map((ch) => (
                    <div
                      key={ch.channel_id}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--fg-primary)]">{ch.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                            {ch.platform}
                          </span>
                          {ch.allowed_senders.length > 0 && (
                            <span className="text-[10px] text-[var(--fg-muted)]">
                              {ch.allowed_senders.length} {locale === 'en' ? 'paired' : '已配对'}
                            </span>
                          )}
                        </div>
                        {ch.pairing_code && (
                          <div className="text-[11px] omni-mono text-[var(--accent)]">
                            {locale === 'en' ? 'Pairing:' : '配对码：'} {ch.pairing_code}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void api.deleteImChannel(ch.channel_id).then(loadAll)}
                        title={
                          locale === 'en'
                            ? 'Removes local channel config only'
                            : '仅删除本地通道配置，不影响外部机器人'
                        }
                        aria-label="Delete channel"
                        className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Pending IM Drafts with local preview before outbound reply */}
              <div className="space-y-2">
                <div className="font-medium text-[var(--fg-primary)]">
                  {locale === 'en' ? 'Inbox IM Drafts' : '收件箱 IM 草稿'}
                  {imDrafts.length > 0 ? ` (${imDrafts.length})` : ''}
                </div>
                {imDrafts.length === 0 ? (
                  <div className="text-[11px] text-[var(--fg-muted)]">
                    {locale === 'en' ? 'No drafts' : '暂无草稿'}
                  </div>
                ) : (
                  <>
                    {visibleDrafts.map((dr) => (
                      <div
                        key={dr.draft_id}
                        className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--fg-primary)] truncate">
                            [{dr.platform}] {dr.title}
                          </span>
                          <span className="text-[10px] omni-mono text-[var(--fg-muted)] shrink-0">
                            {dr.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap">
                          {dr.content}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            value={replyDrafts[dr.draft_id] ?? dr.outbound_reply_preview ?? ''}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({ ...prev, [dr.draft_id]: e.target.value }))
                            }
                            placeholder={locale === 'en' ? 'Reply text' : '回复内容'}
                            className="flex-1 min-w-[160px] px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void api
                                .previewImReply(
                                  dr.draft_id,
                                  replyDrafts[dr.draft_id] ?? dr.outbound_reply_preview ?? '',
                                )
                                .then(loadAll)
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer text-[11px]"
                          >
                            <Eye className="w-3 h-3" strokeWidth={1.5} />
                            <span>{locale === 'en' ? 'Preview' : '生成预览'}</span>
                          </button>
                          {dr.outbound_reply_preview && !dr.outbound_confirmed && (
                            <button
                              type="button"
                              onClick={() => void api.sendImReply(dr.draft_id, true).then(loadAll)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer text-[11px]"
                            >
                              <Send className="w-3 h-3" strokeWidth={1.5} />
                              <span>{locale === 'en' ? 'Confirm Send' : '确认回传'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                    {shouldFoldDrafts && (
                      <button
                        type="button"
                        onClick={() => setShowSentDrafts((v) => !v)}
                        className="w-full py-1 text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                      >
                        {showSentDrafts
                          ? locale === 'en'
                            ? 'Hide sent'
                            : '收起已处理'
                          : `+${sentDrafts.length} ${locale === 'en' ? 'sent' : '已处理'}`}
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. A2A v1.0 Remote Bridge */}
      {subTab === 'a2a' && (
        <div className="space-y-3">
          <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium text-[var(--fg-primary)]">
                {locale === 'en' ? 'A2A Bridge' : 'A2A 远端代理'}
              </div>
              <p className="text-[11px] text-[var(--fg-muted)] m-0">
                {locale === 'en'
                  ? 'Sends task prompts to remote A2A endpoints using separate credentials.'
                  : '任务将发送至配置的远端 A2A 端点（使用独立凭证）。'}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleGene('a2a_bridge', !a2aEnabled)}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer shrink-0 ${
                a2aEnabled
                  ? 'border-[var(--status-ok)] text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
              }`}
            >
              {a2aEnabled
                ? locale === 'en'
                  ? 'Disable'
                  : '停用'
                : locale === 'en'
                  ? 'Enable'
                  : '启用'}
            </button>
          </div>

          {a2aEnabled && (
            <>
              {a2aEndpoints.length > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowAddA2aEndpoint((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border cursor-pointer ${
                      showAddA2aEndpoint
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <Plus className="w-3 h-3" strokeWidth={1.5} />
                    <span>{locale === 'en' ? 'Add Endpoint' : '添加端点'}</span>
                  </button>
                </div>
              )}

              {(a2aEndpoints.length === 0 || showAddA2aEndpoint) && (
                <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={newEpName}
                      onChange={(e) => setNewEpName(e.target.value)}
                      placeholder={locale === 'en' ? 'Agent name' : '代理名称'}
                      className="w-36 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    />
                    <input
                      type="text"
                      value={newEpUrl}
                      onChange={(e) => setNewEpUrl(e.target.value)}
                      placeholder="https://..."
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                    />
                    <input
                      type="password"
                      value={newEpToken}
                      onChange={(e) => setNewEpToken(e.target.value)}
                      placeholder={locale === 'en' ? 'Auth token' : '独立凭证'}
                      className="w-40 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                    />
                    <button
                      type="button"
                      disabled={busy || !newEpName.trim() || !newEpUrl.trim()}
                      onClick={() => void handleCreateA2aEndpoint()}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{locale === 'en' ? 'Add' : '添加'}</span>
                    </button>
                  </div>
                </div>
              )}

              {a2aEndpoints.length > 0 && (
                <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={dispatchEpId}
                      onChange={(e) => setDispatchEpId(e.target.value)}
                      className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                      {a2aEndpoints.map((ep) => (
                        <option key={ep.endpoint_id} value={ep.endpoint_id}>
                          {ep.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={dispatchCtxId}
                      onChange={(e) => setDispatchCtxId(e.target.value)}
                      placeholder="contextId"
                      className="w-36 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                    />
                    <input
                      type="text"
                      value={dispatchPrompt}
                      onChange={(e) => setDispatchPrompt(e.target.value)}
                      placeholder={locale === 'en' ? 'Task prompt' : '任务内容'}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    />
                    <button
                      type="button"
                      disabled={busy || !dispatchPrompt.trim()}
                      onClick={() => void handleDispatchA2a()}
                      className={`px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      {locale === 'en' ? 'Dispatch' : '派发'}
                    </button>
                  </div>
                </div>
              )}

              {a2aTasks.length > 0 && (
                <div className="space-y-2">
                  {visibleA2aTasks.map((tk) => (
                    <div
                      key={tk.task_id}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className="omni-mono font-medium text-[var(--fg-primary)]"
                          title={`${tk.task_id} · ctx=${tk.context_id}`}
                        >
                          {shortId(tk.task_id)} · {shortId(tk.context_id)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] omni-mono ${
                            tk.status === 'needs_reconcile' || tk.status === 'rejected'
                              ? 'bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                              : tk.status === 'completed'
                                ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                                : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                          }`}
                        >
                          {tk.status === 'needs_reconcile' && (
                            <AlertTriangle className="w-3 h-3" strokeWidth={1.5} />
                          )}
                          {tk.status === 'completed' && (
                            <CheckCircle2 className="w-3 h-3" strokeWidth={1.5} />
                          )}
                          {tk.status === 'rejected' && (
                            <XCircle className="w-3 h-3" strokeWidth={1.5} />
                          )}
                          <span>{tk.status}</span>
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--fg-muted)] truncate">{tk.prompt}</div>
                      {tk.error_message && (
                        <div className="text-[11px] text-[var(--status-warn)]">{tk.error_message}</div>
                      )}
                    </div>
                  ))}
                  {(hiddenA2aCount > 0 || (showAllA2aTasks && orderedA2aTasks.length > minA2aVisible)) && (
                    <button
                      type="button"
                      onClick={() => setShowAllA2aTasks((v) => !v)}
                      className="w-full py-1 text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      {showAllA2aTasks
                        ? locale === 'en'
                          ? 'Show less'
                          : '收起'
                        : `+${hiddenA2aCount} ${locale === 'en' ? 'older' : '历史任务'}`}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* 3. MCP Apps Sandboxed Interactive Tool Views */}
      {subTab === 'mcp_apps' && (
        <div className="space-y-3">
          <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium text-[var(--fg-primary)]">MCP Apps</div>
              <p className="text-[11px] text-[var(--fg-muted)] m-0">
                {locale === 'en'
                  ? 'Renders external MCP ui:// views in an isolated sandbox.'
                  : '在隔离沙盒中渲染外部 MCP 服务的 ui:// 视图。'}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleGene('mcp_apps', !mcpAppsEnabled)}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] border cursor-pointer shrink-0 ${
                mcpAppsEnabled
                  ? 'border-[var(--status-ok)] text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)]'
              }`}
            >
              {mcpAppsEnabled
                ? locale === 'en'
                  ? 'Disable'
                  : '停用'
                : locale === 'en'
                  ? 'Enable'
                  : '启用'}
            </button>
          </div>

          {mcpAppsEnabled && (
            <>
              <details className="text-[11px] text-[var(--fg-muted)]">
                <summary className="cursor-pointer select-none">
                  {locale === 'en' ? 'Advanced' : '高级'}
                </summary>
                <label className="mt-1.5 inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceTextFallback}
                    onChange={(e) => setForceTextFallback(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>
                    {locale === 'en' ? 'Force plain-text fallback' : '强制纯文本回退'}
                  </span>
                </label>
              </details>

              {uiResources.length === 0 ? (
                <div className="py-5 text-center text-[11px] text-[var(--fg-muted)]">
                  {locale === 'en' ? 'No UI resources' : '暂无可用视图'}
                </div>
              ) : (
                <div className="space-y-2">
                  {uiResources.map((r) => (
                    <div
                      key={`${r.serverId}:${r.uri}`}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--fg-primary)] truncate">{r.name}</div>
                        <div
                          className="text-[10px] omni-mono text-[var(--fg-muted)] truncate"
                          title={r.uri}
                        >
                          {r.uri}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRenderMcpApp(r)}
                        className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] cursor-pointer shrink-0"
                      >
                        {locale === 'en' ? 'Open View' : '打开视图'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {activeAppInstance && (
                <div
                  data-testid="mcp-app-viewer"
                  className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden"
                >
                  <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-[11px]">
                    <span className="omni-mono truncate" title={activeAppInstance.resourceUri}>
                      {activeAppInstance.resourceUri}
                    </span>
                    <span className="text-[10px] text-[var(--fg-muted)] shrink-0">
                      {activeAppInstance.renderMode === 'sandboxed_iframe'
                        ? locale === 'en'
                          ? 'Sandbox'
                          : '隔离沙盒'
                        : locale === 'en'
                          ? 'Plain Text'
                          : '纯文本'}
                    </span>
                  </div>
                  {activeAppInstance.renderMode === 'sandboxed_iframe' &&
                  activeAppInstance.iframeUrl ? (
                    <iframe
                      title={activeAppInstance.resourceUri}
                      src={activeAppInstance.iframeUrl}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                      className="w-full h-64 border-0 bg-[var(--bg-canvas)]"
                    />
                  ) : (
                    <pre className="p-3 text-[11px] omni-mono whitespace-pre-wrap text-[var(--fg-primary)] m-0">
                      {activeAppInstance.textContent}
                    </pre>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default Wave7IntegrationsPanel;
