import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  GitBranch,
  Link2,
  Plug,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ExtensionSummary,
  HookDefinition,
  McpServerRecord,
  McpTransport,
  WorktreeInfo,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface EcosystemPanelProps {
  open: boolean;
  onClose: () => void;
  activeSessionId?: string;
  activeSpacePath: string;
}

type PanelTab = 'mcp' | 'workspace';

function parseKvLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    const colon = trimmed.indexOf(':');
    const idx = eq > 0 ? eq : colon > 0 ? colon : -1;
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export const EcosystemPanel: React.FC<EcosystemPanelProps> = ({
  open,
  onClose,
  activeSessionId,
  activeSpacePath,
}) => {
  const { locale, t } = useI18n();
  const isEn = locale === 'en';
  const [tab, setTab] = useState<PanelTab>('mcp');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // MCP state
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState('');

  // Workspace Phase 2 state (Worktrees + Extensions + Hooks)
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [extensions, setExtensions] = useState<ExtensionSummary[]>([]);
  const [hooks, setHooks] = useState<HookDefinition[]>([]);

  const refreshAll = useCallback(async () => {
    setErrorMsg(null);
    try {
      const [mcpRes, wtRes, extRes, hookRes] = await Promise.all([
        api.listMcpServers(),
        api.listWorktrees().catch(() => []),
        api.listExtensions().catch(() => []),
        api.listHooks().catch(() => []),
      ]);
      setServers(mcpRes);
      setWorktrees(wtRes);
      setExtensions(extRes);
      setHooks(hookRes);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshAll();
  }, [open, refreshAll]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleAddMcp = async (connectNow: boolean) => {
    if (!mcpName.trim()) {
      setErrorMsg(isEn ? 'Server name is required' : '请填写 MCP 服务名称');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const env = parseKvLines(mcpEnvText);
      const headers = parseKvLines(mcpHeadersText);
      await api.saveMcpServer({
        name: mcpName.trim(),
        transport: mcpTransport,
        ...(mcpTransport === 'stdio'
          ? {
              command: mcpCommand.trim(),
              args: mcpArgs
                .trim()
                .split(/\s+/)
                .filter(Boolean),
              ...(Object.keys(env).length > 0 ? { env } : {}),
            }
          : {
              url: mcpUrl.trim(),
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
            }),
        enabled: true,
        connect: connectNow,
      });
      setMcpName('');
      setMcpArgs('');
      setMcpEnvText('');
      setMcpUrl('');
      setMcpHeadersText('');
      setStatusMsg(isEn ? 'MCP server saved.' : '已保存 MCP 服务。');
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportMcpJson = async () => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const parsed = JSON.parse(importJson) as {
        mcpServers?: Record<
          string,
          {
            command?: string;
            args?: string[];
            env?: Record<string, string>;
            url?: string;
            headers?: Record<string, string>;
          }
        >;
      };
      const map = parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : parsed;
      let count = 0;
      for (const [name, cfg] of Object.entries(map as Record<string, Record<string, unknown>>)) {
        if (!cfg || typeof cfg !== 'object') continue;
        const isHttp = typeof cfg.url === 'string' && cfg.url.trim().length > 0;
        await api.saveMcpServer({
          name,
          transport: isHttp ? 'http' : 'stdio',
          ...(isHttp
            ? {
                url: String(cfg.url),
                ...(cfg.headers && typeof cfg.headers === 'object'
                  ? { headers: cfg.headers as Record<string, string> }
                  : {}),
              }
            : {
                command: typeof cfg.command === 'string' ? cfg.command : 'npx',
                args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
                ...(cfg.env && typeof cfg.env === 'object'
                  ? { env: cfg.env as Record<string, string> }
                  : {}),
              }),
          enabled: true,
          connect: false,
        });
        count += 1;
      }
      setImportJson('');
      setImportOpen(false);
      setStatusMsg(isEn ? `Imported ${count} MCP server(s).` : `已导入 ${count} 个 MCP 服务。`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMcpConnection = async (srv: McpServerRecord) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      if (srv.status === 'connected') {
        await api.disconnectMcpServer(srv.id);
      } else {
        await api.connectMcpServer(srv.id);
      }
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteMcp = async (id: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.removeMcpServer(id);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWorktree = async () => {
    if (!activeSessionId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.createWorktree({ sessionId: activeSessionId });
      setStatusMsg(isEn ? 'Worktree created for active session.' : '已为当前会话创建隔离 Worktree。');
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReloadExtensions = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const reloaded = await api.reloadExtensions();
      const list = reloaded.extensions ?? [];
      setExtensions(list);
      setStatusMsg(
        isEn ? `Reloaded ${list.length} extension(s).` : `已热重载 ${list.length} 个扩展。`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const connectedCount = servers.filter((s) => s.status === 'connected').length;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[86vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Plug className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.6} />
            <h2 className="text-[14px] font-semibold truncate">{t.integrations.title}</h2>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)] omni-mono">
              {connectedCount}/{servers.length} MCP
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={busy}
              className="p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--fg-muted)] cursor-pointer"
              title={t.common.refresh}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--fg-muted)] cursor-pointer"
              title={t.common.close}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Focused 2-Tab Bar */}
        <div className="px-4 pt-2 border-b border-[var(--border-subtle)] flex items-center gap-2 text-[12px]">
          <button
            type="button"
            onClick={() => setTab('mcp')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 cursor-pointer transition-colors ${
              tab === 'mcp'
                ? 'border-[var(--accent)] text-[var(--fg-primary)] font-medium'
                : 'border-transparent text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Plug className="w-3.5 h-3.5" />
            <span>{isEn ? 'MCP Servers' : 'MCP 工具服务'}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('workspace')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 cursor-pointer transition-colors ${
              tab === 'workspace'
                ? 'border-[var(--accent)] text-[var(--fg-primary)] font-medium'
                : 'border-transparent text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>{isEn ? 'Worktrees & Extensions' : '工作区隔离与扩展'}</span>
          </button>
        </div>

        {/* Status / Error banners */}
        {(statusMsg || errorMsg) && (
          <div className="px-4 pt-2.5">
            {statusMsg && (
              <div className="px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-ok)]/40 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[11px] text-[var(--status-ok)]">
                {statusMsg}
              </div>
            )}
            {errorMsg && (
              <div className="px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[11px] text-[var(--status-danger)]">
                {errorMsg}
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'mcp' && (
            <>
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-medium">
                    {isEn ? 'Add MCP Server (0 Cold-Start Tokens via ToolSearch)' : '添加 MCP 工具服务（按需零冷启动 Token）'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setImportOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>{isEn ? 'Import mcp.json' : '导入 mcp.json'}</span>
                  </button>
                </div>

                {importOpen && (
                  <div className="space-y-2 p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <textarea
                      value={importJson}
                      onChange={(e) => setImportJson(e.target.value)}
                      rows={4}
                      placeholder='{"mcpServers":{"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}}}'
                      className="w-full px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setImportOpen(false)}
                        className="px-2.5 py-1 rounded border border-[var(--border-subtle)] text-[11px] cursor-pointer"
                      >
                        {t.common.cancel}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !importJson.trim()}
                        onClick={() => void handleImportMcpJson()}
                        className="px-2.5 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium disabled:opacity-40 cursor-pointer"
                      >
                        {isEn ? 'Import' : '确认导入'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[12px]">
                  <input
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    placeholder={isEn ? 'Server name (e.g. github)' : '服务名（如 github）'}
                    className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <select
                    value={mcpTransport}
                    onChange={(e) => setMcpTransport(e.target.value === 'http' ? 'http' : 'stdio')}
                    className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="stdio">Stdio (Local CLI)</option>
                    <option value="http">HTTP / JSON-RPC</option>
                  </select>
                  {mcpTransport === 'stdio' ? (
                    <input
                      value={mcpCommand}
                      onChange={(e) => setMcpCommand(e.target.value)}
                      placeholder="npx / uvx / node"
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  ) : (
                    <input
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="http://127.0.0.1:3000/mcp"
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  )}
                </div>

                {mcpTransport === 'stdio' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    <input
                      value={mcpArgs}
                      onChange={(e) => setMcpArgs(e.target.value)}
                      placeholder={isEn ? 'Args (space-separated)' : '命令行参数（空格分隔）'}
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      value={mcpEnvText}
                      onChange={(e) => setMcpEnvText(e.target.value)}
                      placeholder="ENV_KEY=value (optional)"
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                ) : (
                  <input
                    value={mcpHeadersText}
                    onChange={(e) => setMcpHeadersText(e.target.value)}
                    placeholder="Authorization=Bearer ... (optional headers, one per line)"
                    className="w-full px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  />
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddMcp(false)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isEn ? 'Save' : '仅保存'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddMcp(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium cursor-pointer"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>{isEn ? 'Save & Connect' : '保存并连接'}</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {servers.length === 0 ? (
                  <div className="text-[12px] text-[var(--fg-muted)] py-6 text-center border border-dashed border-[var(--border-subtle)] rounded-[var(--radius-md)]">
                    {isEn ? 'No MCP servers configured yet.' : '尚未配置 MCP 工具服务。'}
                  </div>
                ) : (
                  servers.map((srv) => (
                    <div
                      key={srv.id}
                      className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[12px] font-medium truncate">{srv.name}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)] omni-mono">
                            {srv.transport}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded ${
                              srv.status === 'connected'
                                ? 'text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)]'
                                : 'text-[var(--fg-muted)] bg-[var(--bg-elevated)]'
                            }`}
                          >
                            {srv.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--fg-muted)] omni-mono truncate mt-0.5">
                          {srv.transport === 'stdio'
                            ? `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`
                            : srv.url ?? ''}
                        </div>
                        {srv.tools && srv.tools.length > 0 && (
                          <div className="text-[10px] text-[var(--fg-muted)] mt-1">
                            {srv.tools.length} {isEn ? 'tools' : '个工具'}:{' '}
                            {srv.tools
                              .slice(0, 6)
                              .map((tl) => tl.name)
                              .join(', ')}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleMcpConnection(srv)}
                          className="px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-[11px] cursor-pointer"
                        >
                          {srv.status === 'connected'
                            ? isEn
                              ? 'Disconnect'
                              : '断开'
                            : isEn
                              ? 'Connect'
                              : '连接'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteMcp(srv.id)}
                          className="p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--status-danger)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          title={t.common.delete}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {tab === 'workspace' && (
            <div className="space-y-4">
              {/* Git Worktrees */}
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium">
                    <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{isEn ? 'Git Worktree Isolation' : 'Git Worktree 隔离工作区'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busy || !activeSessionId}
                    onClick={() => void handleCreateWorktree()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isEn ? 'Create for Session' : '为当前会话创建'}</span>
                  </button>
                </div>
                {worktrees.length === 0 ? (
                  <p className="text-[11px] text-[var(--fg-muted)]">
                    {isEn ? 'No active worktrees.' : '暂无隔离工作区。'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {worktrees.map((wt) => (
                      <div
                        key={wt.id}
                        className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="font-medium omni-mono truncate">{wt.branchName}</div>
                          <div className="text-[var(--fg-muted)] omni-mono truncate">{wt.worktreePath}</div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await api.removeWorktree(wt.id);
                              await refreshAll();
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="text-[var(--status-danger)] hover:underline shrink-0 cursor-pointer"
                        >
                          {t.common.delete}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Hot-Reload TS Extensions */}
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium">
                    <Wrench className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{isEn ? 'In-Process TS Extensions' : '热重载 TS 扩展'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReloadExtensions()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>/reload</span>
                  </button>
                </div>
                {extensions.length === 0 ? (
                  <p className="text-[11px] text-[var(--fg-muted)]">
                    {isEn
                      ? 'Drop .ts/.mjs files into .omnikernel/extensions/ and click /reload.'
                      : '将 .ts/.mjs 扩展放入 .omnikernel/extensions/ 目录后点击 /reload 即可生效。'}
                  </p>
                ) : (
                  extensions.map((ext) => (
                    <div
                      key={ext.id}
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] flex items-center justify-between"
                    >
                      <span className="font-medium truncate">{ext.name}</span>
                      <span className="text-[var(--status-ok)] inline-flex items-center gap-1">
                        <Check className="w-3 h-3" />
                        {ext.toolsRegistered.length} tools
                      </span>
                    </div>
                  ))
                )}
              </div>

              {/* Deterministic Hooks Summary */}
              <div className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
                <div className="flex items-center gap-1.5 text-[12px] font-medium">
                  <Shield className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>
                    {isEn ? `Deterministic Hooks (${hooks.length})` : `确定性触发规则 (${hooks.length})`}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--fg-muted)]">
                  {isEn
                    ? 'Configure PreToolUse / PostToolUse / TurnEnd shell, HTTP, or builtin rules in .omnikernel/hooks.json.'
                    : '支持在工作区 .omnikernel/hooks.json 配置 PreToolUse / PostToolUse / TurnEnd 的 shell、HTTP 与内置拦截规则。'}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
