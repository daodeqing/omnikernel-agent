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
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // A2A Bridge state
  const [a2aEnabled, setA2aEnabled] = useState(false);
  const [a2aEndpoints, setA2aEndpoints] = useState<A2aEndpointRecord[]>([]);
  const [a2aTasks, setA2aTasks] = useState<A2aTaskRecord[]>([]);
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
            <span className="text-[10px] opacity-80">{imEnabled ? 'ON' : 'OFF'}</span>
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
            <span className="text-[10px] opacity-80">{a2aEnabled ? 'ON' : 'OFF'}</span>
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
            <span className="text-[10px] opacity-80">{mcpAppsEnabled ? 'ON' : 'OFF'}</span>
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
                <span>
                  {locale === 'en'
                    ? 'IM External Task Entry (Default Off · Zero Idle Egress)'
                    : 'IM 外部任务入口（默认关闭 · 空闲零外联）'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--fg-muted)]">
                {locale === 'en'
                  ? 'Paired senders may only check own task status or submit drafts to Inbox. External IM identities can NEVER approve SafetyGuard operations.'
                  : '配对白名单发送人仅可查本人状态与向收件箱提交待审草稿；IM 身份绝对无权批准高危操作，外发回复须本地预览确认。'}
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
                  ? 'Disable IM Bridge'
                  : '停用 IM 入口'
                : locale === 'en'
                  ? 'Enable IM Bridge'
                  : '启用 IM 入口'}
            </button>
          </div>

          {imEnabled && (
            <>
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="font-medium text-[var(--fg-primary)]">
                  {locale === 'en' ? 'Add IM Channel' : '新增通信通道'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={newChPlatform}
                    onChange={(e) => setNewChPlatform(e.target.value as ImPlatform)}
                    className="px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  >
                    <option value="telegram">Telegram (Long-Polling)</option>
                    <option value="discord">Discord Webhook</option>
                    <option value="webhook">Generic Webhook</option>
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
                    placeholder={
                      newChPlatform === 'telegram'
                        ? locale === 'en'
                          ? 'Bot token (optional)'
                          : 'Bot Token（可选）'
                        : 'https://...'
                    }
                    className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                  />
                  <button
                    type="button"
                    disabled={busy || !newChName.trim()}
                    onClick={() => void handleCreateImChannel()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{locale === 'en' ? 'Add' : '添加'}</span>
                  </button>
                </div>
              </div>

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
                          <span className="text-[10px] text-[var(--fg-muted)]">
                            {ch.allowed_senders.length} {locale === 'en' ? 'paired' : '已配对'}
                          </span>
                        </div>
                        {ch.pairing_code && (
                          <div className="text-[11px] omni-mono text-[var(--accent)]">
                            {locale === 'en' ? 'Pairing code:' : '配对码：'} {ch.pairing_code}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void api.deleteImChannel(ch.channel_id).then(loadAll)}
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
                  {locale === 'en'
                    ? `Inbox IM Drafts (${imDrafts.length})`
                    : `收件箱 IM 待审草稿 (${imDrafts.length})`}
                </div>
                {imDrafts.length === 0 ? (
                  <div className="text-[11px] text-[var(--fg-muted)]">
                    {locale === 'en' ? 'No external IM drafts yet.' : '暂无外部 IM 提交的草稿。'}
                  </div>
                ) : (
                  imDrafts.map((dr) => (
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
                          placeholder={locale === 'en' ? 'Draft reply preview...' : '输入回传预览文本...'}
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
                  ))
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
                {locale === 'en'
                  ? 'A2A v1.0 Cross-Agent Bridge (Default Off · Independent Credentials)'
                  : 'A2A v1.0 跨代理交接桥（默认关闭 · 独立凭证无主令牌透传）'}
              </div>
              <p className="text-[11px] text-[var(--fg-muted)]">
                {locale === 'en'
                  ? 'Connects only to explicitly configured remote A2A endpoints (never local subagents). Enforces artifact isolation and needs_reconcile on cancel disconnect.'
                  : '仅对接显式配置的远端 A2A 端点（不强加于本地子代理）；严格隔离跨任务产物，断线取消自动标为待核（needs_reconcile）。'}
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
                  ? 'Disable A2A'
                  : '停用 A2A'
                : locale === 'en'
                  ? 'Enable A2A'
                  : '启用 A2A'}
            </button>
          </div>

          {a2aEnabled && (
            <>
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="font-medium text-[var(--fg-primary)]">
                  {locale === 'en' ? 'Add Remote A2A Endpoint' : '添加远端 A2A 端点'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={newEpName}
                    onChange={(e) => setNewEpName(e.target.value)}
                    placeholder={locale === 'en' ? 'Remote agent name' : '远端代理名称'}
                    className="w-36 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  />
                  <input
                    type="text"
                    value={newEpUrl}
                    onChange={(e) => setNewEpUrl(e.target.value)}
                    placeholder="http://127.0.0.1:9000/a2a"
                    className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                  />
                  <input
                    type="password"
                    value={newEpToken}
                    onChange={(e) => setNewEpToken(e.target.value)}
                    placeholder={locale === 'en' ? 'Remote auth token' : '独立远端凭证'}
                    className="w-40 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                  />
                  <button
                    type="button"
                    disabled={busy || !newEpName.trim() || !newEpUrl.trim()}
                    onClick={() => void handleCreateA2aEndpoint()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{locale === 'en' ? 'Add' : '添加'}</span>
                  </button>
                </div>
              </div>

              {a2aEndpoints.length > 0 && (
                <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                  <div className="font-medium text-[var(--fg-primary)]">
                    {locale === 'en' ? 'Dispatch Remote Task' : '发起跨代理任务'}
                  </div>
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
                      placeholder="contextId (optional)"
                      className="w-40 px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono"
                    />
                    <input
                      type="text"
                      value={dispatchPrompt}
                      onChange={(e) => setDispatchPrompt(e.target.value)}
                      placeholder={locale === 'en' ? 'Task prompt...' : '输入交接任务说明...'}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    />
                    <button
                      type="button"
                      disabled={busy || !dispatchPrompt.trim()}
                      onClick={() => void handleDispatchA2a()}
                      className="px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
                    >
                      {locale === 'en' ? 'Dispatch' : '派发'}
                    </button>
                  </div>
                </div>
              )}

              {a2aTasks.length > 0 && (
                <div className="space-y-2">
                  {a2aTasks.map((tk) => (
                    <div
                      key={tk.task_id}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="omni-mono font-medium text-[var(--fg-primary)]">
                          {tk.task_id} · ctx={tk.context_id}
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
              <div className="font-medium text-[var(--fg-primary)]">
                {locale === 'en'
                  ? 'MCP Apps Interactive Views (Default Off · Isolated Sandbox + CSP)'
                  : 'MCP Apps 工具交互视图（默认关闭 · 独立沙盒源 + 严格 CSP）'}
              </div>
              <p className="text-[11px] text-[var(--fg-muted)]">
                {locale === 'en'
                  ? 'Renders trusted ui:// resources in an opaque-origin iframe (zero master token, zero external links, per-render nonce). Actions re-run SafetyGuard.'
                  : '仅挂载可信 MCP Server 提供的 ui:// 只读视图；独立隔离源无主令牌/无外链，动作经宿主重走 SafetyGuard，不支持隔离时自动纯文本回退。'}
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
                  ? 'Disable MCP Apps'
                  : '停用 MCP Apps'
                : locale === 'en'
                  ? 'Enable MCP Apps'
                  : '启用 MCP Apps'}
            </button>
          </div>

          {mcpAppsEnabled && (
            <>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceTextFallback}
                  onChange={(e) => setForceTextFallback(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>
                  {locale === 'en'
                    ? 'Simulate unsupported client (plain-text fallback)'
                    : '模拟不支持沙盒客户端（强制纯文本回退）'}
                </span>
              </label>

              {uiResources.length === 0 ? (
                <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)]">
                  {locale === 'en'
                    ? 'No ui:// resources discovered from connected trusted MCP servers yet.'
                    : '当前已连接的可信 MCP 服务未提供 ui:// 交互视图资源。'}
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
                        <div className="text-[10px] omni-mono text-[var(--fg-muted)] truncate">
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
                    <span className="omni-mono truncate">{activeAppInstance.resourceUri}</span>
                    <span className="text-[10px] text-[var(--fg-muted)] shrink-0">
                      {activeAppInstance.renderMode === 'sandboxed_iframe'
                        ? locale === 'en'
                          ? 'Isolated Sandbox'
                          : '独立隔离沙盒'
                        : locale === 'en'
                          ? 'Plain-Text Fallback'
                          : '纯文本回退'}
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
