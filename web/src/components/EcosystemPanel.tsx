import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  GitBranch,
  Link2,
  Pencil,
  Play,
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
  McpToolSummary,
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

function formatKvLines(map?: Record<string, string>, sep = '='): string {
  if (!map) return '';
  return Object.entries(map)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n');
}

function seedArgsTemplate(tool: McpToolSummary): string {
  const props = tool.inputSchema?.properties;
  if (!props || typeof props !== 'object') return '{}';
  const sample: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props)) {
    const t = typeof spec?.type === 'string' ? spec.type : 'string';
    if (t === 'number' || t === 'integer') sample[key] = 0;
    else if (t === 'boolean') sample[key] = false;
    else if (t === 'array') sample[key] = [];
    else if (t === 'object') sample[key] = {};
    else sample[key] = '';
  }
  return JSON.stringify(sample, null, 2);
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
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportJsonText, setExportJsonText] = useState('');

  // Live MCP single-tool tester state
  const [testingTarget, setTestingTarget] = useState<{
    serverId: string;
    tool: McpToolSummary;
  } | null>(null);
  const [testArgsJson, setTestArgsJson] = useState('{}');
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    output: string;
    error?: string;
  } | null>(null);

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

  const resetMcpForm = () => {
    setEditingMcpId(null);
    setMcpName('');
    setMcpTransport('stdio');
    setMcpCommand('npx');
    setMcpArgs('');
    setMcpEnvText('');
    setMcpUrl('');
    setMcpHeadersText('');
  };

  const handleStartEditMcp = (srv: McpServerRecord) => {
    setEditingMcpId(srv.id);
    setMcpName(srv.name);
    setMcpTransport(srv.transport);
    setMcpCommand(srv.command ?? 'npx');
    setMcpArgs((srv.args ?? []).join(' '));
    setMcpEnvText(formatKvLines(srv.env, '='));
    setMcpUrl(srv.url ?? '');
    setMcpHeadersText(formatKvLines(srv.headers, ': '));
    setStatusMsg(null);
    setErrorMsg(null);
  };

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
      const payload = {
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
      };
      if (editingMcpId) {
        await api.updateMcpServer(editingMcpId, payload);
        setStatusMsg(isEn ? 'MCP server updated.' : '已更新 MCP 服务配置。');
      } else {
        await api.saveMcpServer(payload);
        setStatusMsg(isEn ? 'MCP server saved.' : '已保存 MCP 服务。');
      }
      resetMcpForm();
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportMcpJson = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const exported = await api.exportMcpJson();
      setExportJsonText(JSON.stringify(exported, null, 2));
      setExportOpen(true);
      setImportOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunMcpToolTest = async () => {
    if (!testingTarget) return;
    setBusy(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const parsedArgs = testArgsJson.trim()
        ? (JSON.parse(testArgsJson) as Record<string, unknown>)
        : {};
      const res = await api.callMcpTool(testingTarget.serverId, testingTarget.tool.name, parsedArgs);
      setTestResult({
        ok: res.ok,
        latencyMs: res.latencyMs,
        output: res.output,
        error: res.error,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        output: '',
        error: err instanceof Error ? err.message : String(err),
      });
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[12px] font-medium">
                    {editingMcpId
                      ? isEn
                        ? 'Edit MCP Server Configuration'
                        : '编辑 MCP 服务配置'
                      : isEn
                        ? 'Add MCP Server (0 Cold-Start Tokens via ToolSearch)'
                        : '添加 MCP 工具服务（按需零冷启动 Token）'}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setImportOpen((v) => !v);
                        setExportOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{isEn ? 'Import mcp.json' : '导入 mcp.json'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleExportMcpJson()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>{isEn ? 'Export mcp.json' : '导出 mcp.json'}</span>
                    </button>
                  </div>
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

                {exportOpen && (
                  <div className="space-y-2 p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <textarea
                      readOnly
                      value={exportJsonText}
                      rows={5}
                      className="w-full px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono focus:outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(exportJsonText);
                          setStatusMsg(isEn ? 'Copied mcp.json to clipboard.' : '已复制 mcp.json 到剪贴板。');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-subtle)] text-[11px] hover:border-[var(--accent)] cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{isEn ? 'Copy JSON' : '复制 JSON'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExportOpen(false)}
                        className="px-2.5 py-1 rounded border border-[var(--border-subtle)] text-[11px] cursor-pointer"
                      >
                        {t.common.close}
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
                    <textarea
                      value={mcpEnvText}
                      onChange={(e) => setMcpEnvText(e.target.value)}
                      rows={2}
                      placeholder={isEn ? 'ENV_KEY=value (one per line)' : '环境变量 KEY=VALUE（每行一条）'}
                      className="px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                ) : (
                  <textarea
                    value={mcpHeadersText}
                    onChange={(e) => setMcpHeadersText(e.target.value)}
                    rows={2}
                    placeholder={
                      isEn
                        ? 'HTTP Headers (one per line, e.g. Authorization: Bearer ...)'
                        : 'HTTP 请求头（每行一条，如 Authorization: Bearer ...）'
                    }
                    className="w-full px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] omni-mono focus:outline-none focus:border-[var(--accent)]"
                  />
                )}

                <div className="flex justify-end gap-2">
                  {editingMcpId && (
                    <button
                      type="button"
                      onClick={resetMcpForm}
                      className="px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] cursor-pointer"
                    >
                      {t.common.cancel}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddMcp(false)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{editingMcpId ? (isEn ? 'Update' : '更新配置') : isEn ? 'Save' : '仅保存'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddMcp(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium cursor-pointer"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>
                      {editingMcpId
                        ? isEn
                          ? 'Update & Reconnect'
                          : '更新并重连'
                        : isEn
                          ? 'Save & Connect'
                          : '保存并连接'}
                    </span>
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
                      className="p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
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
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleStartEditMcp(srv)}
                            title={isEn ? 'Edit server' : '编辑配置'}
                            className="p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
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

                      {srv.tools && srv.tools.length > 0 && (
                        <div className="pt-1.5 border-t border-[var(--border-subtle)]/60 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] text-[var(--fg-muted)]">
                              {srv.tools.length} {isEn ? 'tools (click to test):' : '个工具（点击在线实测）：'}
                            </span>
                            {srv.tools.map((tl) => {
                              const selected =
                                testingTarget?.serverId === srv.id &&
                                testingTarget?.tool.name === tl.name;
                              return (
                                <button
                                  key={tl.registeredName}
                                  type="button"
                                  onClick={() => {
                                    if (selected) {
                                      setTestingTarget(null);
                                      setTestResult(null);
                                    } else {
                                      setTestingTarget({ serverId: srv.id, tool: tl });
                                      setTestArgsJson(seedArgsTemplate(tl));
                                      setTestResult(null);
                                    }
                                  }}
                                  className={`px-2 py-0.5 rounded-full text-[10px] omni-mono border cursor-pointer transition-colors ${
                                    selected
                                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] hover:border-[var(--accent)]/60'
                                  }`}
                                >
                                  {tl.name}
                                </button>
                              );
                            })}
                          </div>

                          {testingTarget && testingTarget.serverId === srv.id && (
                            <div
                              data-testid="mcp-tool-tester"
                              className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--accent)]/40 bg-[var(--bg-surface)] space-y-2 text-[11px]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium omni-mono text-[var(--accent)]">
                                  {testingTarget.tool.name}
                                </span>
                                <span className="text-[10px] text-[var(--fg-muted)] truncate">
                                  {testingTarget.tool.description || ''}
                                </span>
                              </div>
                              <textarea
                                value={testArgsJson}
                                onChange={(e) => setTestArgsJson(e.target.value)}
                                rows={3}
                                className="w-full px-2 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTestingTarget(null);
                                    setTestResult(null);
                                  }}
                                  className="px-2 py-1 rounded border border-[var(--border-subtle)] text-[11px] cursor-pointer"
                                >
                                  {t.common.close}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRunMcpToolTest()}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium cursor-pointer"
                                >
                                  <Play className="w-3 h-3" />
                                  <span>{isEn ? 'Invoke Tool' : '执行测试'}</span>
                                </button>
                              </div>
                              {testResult && (
                                <div
                                  className={`p-2 rounded border text-[11px] omni-mono whitespace-pre-wrap [overflow-wrap:anywhere] max-h-40 overflow-y-auto ${
                                    testResult.ok
                                      ? 'border-[var(--status-ok)]/40 bg-[color-mix(in_srgb,var(--status-ok)_8%,var(--bg-canvas))] text-[var(--fg-primary)]'
                                      : 'border-[var(--status-danger)]/40 bg-[color-mix(in_srgb,var(--status-danger)_8%,var(--bg-canvas))] text-[var(--status-danger)]'
                                  }`}
                                >
                                  <div className="text-[10px] text-[var(--fg-muted)] mb-1">
                                    {testResult.ok ? 'OK' : 'ERROR'} · {testResult.latencyMs}ms
                                  </div>
                                  {testResult.ok ? testResult.output : testResult.error}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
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
