import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  FileCode,
  FileJson,
  Globe,
  Monitor,
  Moon,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type {
  AcpWorkerInfo,
  LspDiagnostic,
  LspStatus,
  McpServerRecord,
  McpToolSummary,
  McpTransport,
  RagChunk,
  RagQueryResult,
  RagStatus,
} from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

const LazyLivePilotPanel = lazy(() => import('./LivePilotPanel'));
const LazyWave7IntegrationsPanel = lazy(() => import('./Wave7IntegrationsPanel'));

export interface EcosystemPanelProps {
  open: boolean;
  activeSessionId?: string;
  activeSpacePath?: string;
  livePilotEnabled?: boolean;
  pilotSignal?: number;
  onEnableLivePilot?: () => Promise<void>;
  onInsertPrompt: (text: string) => void;
  onClose: () => void;
}

type EcoTab = 'mcp' | 'acp' | 'lsp' | 'rag' | 'livepilot' | 'integrations';

interface McpPresetTemplate {
  id: string;
  label: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  envText: string;
}

const MCP_PRESETS: McpPresetTemplate[] = [
  {
    id: 'filesystem',
    label: 'Filesystem',
    name: 'filesystem',
    transport: 'stdio',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-filesystem .',
    envText: '',
  },
  {
    id: 'github',
    label: 'GitHub',
    name: 'github',
    transport: 'stdio',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-github',
    envText: 'GITHUB_PERSONAL_ACCESS_TOKEN=',
  },
  {
    id: 'fetch',
    label: 'Fetch',
    name: 'fetch',
    transport: 'stdio',
    command: 'uvx',
    args: 'mcp-server-fetch',
    envText: '',
  },
];

function parseKvLines(raw: string, separator: '=' | ':'): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(separator);
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function getChunkCitation(chunk: RagChunk): string {
  const startLine =
    typeof chunk.metadata?.startLine === 'number' ? (chunk.metadata.startLine as number) : undefined;
  const endLine =
    typeof chunk.metadata?.endLine === 'number' ? (chunk.metadata.endLine as number) : undefined;
  return startLine
    ? `${chunk.documentPath}:${startLine}${endLine && endLine !== startLine ? `-${endLine}` : ''}`
    : `${chunk.documentPath}#${chunk.chunkIndex + 1}`;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

function compactPath(raw: string): string {
  const norm = raw.replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/)/.test(norm)) return norm;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 2) return norm;
  return `.../${parts.slice(-2).join('/')}`;
}

const DISABLED_PRIMARY_BTN =
  'disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100';
const VISIBLE_TOOL_CHIPS = 6;

export const EcosystemPanel: React.FC<EcosystemPanelProps> = ({
  open,
  activeSessionId = 'default-session',
  activeSpacePath = '',
  livePilotEnabled = false,
  pilotSignal,
  onEnableLivePilot,
  onInsertPrompt,
  onClose,
}) => {
  const { locale, t } = useI18n();
  const [tab, setTab] = useState<EcoTab>('mcp');
  useEffect(() => { if (pilotSignal) setTab('livepilot'); }, [pilotSignal]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // External MCP Servers
  const [mcpServers, setMcpServers] = useState<McpServerRecord[]>([]);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpHeadersText, setMcpHeadersText] = useState('');
  const [mcpImportOpen, setMcpImportOpen] = useState(false);
  const [mcpImportJson, setMcpImportJson] = useState('');
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [showInactiveMcp, setShowInactiveMcp] = useState(false);
  const [expandedToolsByServer, setExpandedToolsByServer] = useState<Record<string, boolean>>({});
  const [expandedTool, setExpandedTool] = useState<{
    serverId: string;
    tool: McpToolSummary;
  } | null>(null);

  // External CLI Agents
  const [workers, setWorkers] = useState<AcpWorkerInfo[]>([]);
  const [showUnavailableWorkers, setShowUnavailableWorkers] = useState(false);
  const [workerPrompts, setWorkerPrompts] = useState<Record<string, string>>({});
  const [workerResponses, setWorkerResponses] = useState<
    Record<string, { ok: boolean; output: string; error?: string }>
  >({});
  const [showAddWorker, setShowAddWorker] = useState(false);
  const [workerName, setWorkerName] = useState('');
  const [workerProtocol, setWorkerProtocol] = useState<'cli' | 'acp'>('cli');
  const [workerCommand, setWorkerCommand] = useState('');
  const [workerArgs, setWorkerArgs] = useState('');

  // Diagnostics (LSP)
  const [lspStatus, setLspStatus] = useState<LspStatus>({
    active: false,
    state: 'sleeping',
    servers: [],
    totalMemoryMb: 0,
  });
  const [diagPath, setDiagPath] = useState('src/types.ts');
  const [diagnostics, setDiagnostics] = useState<LspDiagnostic[]>([]);
  const [diagFormatted, setDiagFormatted] = useState<string | null>(null);

  // Local Docs (RAG)
  const [ragStatus, setRagStatus] = useState<RagStatus>({
    state: 'dormant',
    documentsCount: 0,
    chunksCount: 0,
    memoryMb: 0,
  });
  const [ragDir, setRagDir] = useState(activeSpacePath);
  const [ragQueryText, setRagQueryText] = useState('');
  const [ragResult, setRagResult] = useState<RagQueryResult | null>(null);
  const [ragChunks, setRagChunks] = useState<RagChunk[]>([]);
  const [showAllChunks, setShowAllChunks] = useState(false);

  useEffect(() => {
    setRagDir(activeSpacePath);
  }, [activeSpacePath]);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [mcpRes, acpRes, lspRes, ragRes] = await Promise.all([
        api.listMcpServers(),
        api.listAcpWorkers(),
        api.getLspStatus(),
        api.getRagStatus(),
      ]);
      setMcpServers(mcpRes);
      setWorkers(acpRes);
      setLspStatus(lspRes);
      setRagStatus(ragRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowAddMcp(false);
    setShowInactiveMcp(false);
    setShowUnavailableWorkers(false);
    void loadAll();
  }, [open, loadAll]);

  if (!open) return null;

  // --- MCP Handlers ---
  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim()) return;
    if (mcpTransport === 'stdio' && !mcpCommand.trim()) return;
    if (mcpTransport === 'http' && !mcpUrl.trim()) return;

    setBusy(true);
    setError(null);
    try {
      const args = mcpArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const env = mcpTransport === 'stdio' ? parseKvLines(mcpEnvText, '=') : undefined;
      const headers = mcpTransport === 'http' ? parseKvLines(mcpHeadersText, ':') : undefined;
      await api.saveMcpServer({
        name: mcpName.trim(),
        transport: mcpTransport,
        ...(mcpTransport === 'stdio'
          ? { command: mcpCommand.trim(), args, ...(env ? { env } : {}) }
          : { url: mcpUrl.trim(), ...(headers ? { headers } : {}) }),
        connect: true,
      });
      setMcpName('');
      setMcpCommand('');
      setMcpArgs('');
      setMcpUrl('');
      setMcpEnvText('');
      setMcpHeadersText('');
      setShowAddMcp(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const applyMcpPreset = (preset: McpPresetTemplate) => {
    setMcpName(preset.name);
    setMcpTransport(preset.transport);
    setMcpCommand(preset.command);
    setMcpArgs(preset.args);
    setMcpEnvText(preset.envText);
    setMcpUrl('');
    setMcpHeadersText('');
  };

  const handleImportMcpJson = async () => {
    if (!mcpImportJson.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = JSON.parse(mcpImportJson) as Record<string, unknown>;
      const mapObj =
        parsed.mcpServers && typeof parsed.mcpServers === 'object'
          ? (parsed.mcpServers as Record<string, unknown>)
          : parsed.command || parsed.url
            ? { [String(parsed.name || 'imported-mcp')]: parsed }
            : parsed;

      const entries = Object.entries(mapObj).filter(
        ([, val]) => val && typeof val === 'object',
      );
      if (entries.length === 0) {
        throw new Error(
          locale === 'en' ? 'No valid server definitions found in JSON.' : 'JSON 中未发现有效的 MCP 服务定义。',
        );
      }

      for (const [srvName, rawCfg] of entries) {
        const cfg = rawCfg as Record<string, unknown>;
        const isHttp = typeof cfg.url === 'string' && cfg.url.trim().length > 0;
        const cmd = typeof cfg.command === 'string' ? cfg.command.trim() : '';
        if (!isHttp && !cmd) continue;
        const argsArr = Array.isArray(cfg.args)
          ? cfg.args.map((a) => String(a))
          : typeof cfg.args === 'string'
            ? cfg.args.split(/\s+/).filter(Boolean)
            : [];
        const envObj =
          cfg.env && typeof cfg.env === 'object'
            ? Object.fromEntries(
                Object.entries(cfg.env as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
              )
            : undefined;
        const headersObj =
          cfg.headers && typeof cfg.headers === 'object'
            ? Object.fromEntries(
                Object.entries(cfg.headers as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
              )
            : undefined;

        await api.saveMcpServer({
          name: srvName,
          transport: isHttp ? 'http' : 'stdio',
          ...(isHttp
            ? { url: String(cfg.url).trim(), ...(headersObj ? { headers: headersObj } : {}) }
            : { command: cmd, args: argsArr, ...(envObj ? { env: envObj } : {}) }),
          connect: false,
        });
      }

      setMcpImportJson('');
      setMcpImportOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConnectMcp = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.connectMcpServer(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectMcp = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.disconnectMcpServer(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMcp = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.removeMcpServer(id);
      if (expandedTool && expandedTool.serverId === id) {
        setExpandedTool(null);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- External CLI Handlers ---
  const handleDetectWorkers = async () => {
    setBusy(true);
    setError(null);
    try {
      const list = await api.detectAcpWorkers();
      setWorkers(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workerName.trim() || !workerCommand.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const args = workerArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.registerAcpWorker({
        name: workerName.trim(),
        provider: 'custom',
        protocol: workerProtocol,
        command: workerCommand.trim(),
        args,
      });
      setWorkerName('');
      setWorkerCommand('');
      setWorkerArgs('');
      setShowAddWorker(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveWorker = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.removeAcpWorker(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePromptWorker = async (id: string) => {
    const prompt = (workerPrompts[id] ?? '').trim();
    if (!prompt) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.promptAcpWorker(id, {
        prompt,
        ...(activeSpacePath ? { cwd: activeSpacePath } : {}),
      });
      setWorkerResponses((prev) => ({
        ...prev,
        [id]: { ok: res.ok, output: res.output },
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWorkerResponses((prev) => ({
        ...prev,
        [id]: { ok: false, output: '', error: msg },
      }));
    } finally {
      setBusy(false);
    }
  };

  // --- LSP Handlers ---
  const handleDiagnose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!diagPath.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.diagnoseFile({
        filePath: diagPath.trim(),
        ...(activeSpacePath ? { workspaceDir: activeSpacePath } : {}),
      });
      setDiagnostics(res.diagnostics);
      setDiagFormatted(res.formatted);
      setLspStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSleepLsp = async () => {
    setBusy(true);
    setError(null);
    try {
      setLspStatus(await api.sleepLsp());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- RAG Handlers ---
  const handleIndexRag = async () => {
    setBusy(true);
    setError(null);
    try {
      const target = ragDir.trim() || activeSpacePath;
      const st = await api.indexRagDirectory(target ? { dirPath: target } : {});
      setRagStatus(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleQueryRag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ragQueryText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.queryRag({ query: ragQueryText.trim(), topK: 5 });
      setRagResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSleepRag = async () => {
    setBusy(true);
    setError(null);
    try {
      setRagStatus(await api.sleepRag());
      setRagResult(null);
      setRagChunks([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleChunks = async () => {
    const next = !showAllChunks;
    setShowAllChunks(next);
    if (next) {
      try {
        const res = await api.listRagChunks(24, 0);
        setRagChunks(res.chunks);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const lspSleeping = !lspStatus.active || lspStatus.state === 'sleeping';
  const ragDormant = ragStatus.state === 'dormant';
  const connectedMcpServers = mcpServers.filter((s) => s.status === 'connected');
  const inactiveMcpServers = mcpServers.filter((s) => s.status !== 'connected');
  const shouldFoldMcp = connectedMcpServers.length > 0 && inactiveMcpServers.length > 0;
  const visibleMcpServers = shouldFoldMcp
    ? showInactiveMcp
      ? [...connectedMcpServers, ...inactiveMcpServers]
      : connectedMcpServers
    : mcpServers;
  const availableWorkers = workers.filter((w) => w.available);
  const unavailableWorkers = workers.filter((w) => !w.available);
  const visibleWorkers = showUnavailableWorkers
    ? [...availableWorkers, ...unavailableWorkers]
    : availableWorkers;
  const showMcpForm = mcpServers.length === 0 || showAddMcp;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.integrations.title}
    >
      <div
        className="w-full max-w-3xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex items-center gap-2.5">
            <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold truncate">{t.integrations.title}</h2>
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

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setTab('mcp')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'mcp'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <PlugZap className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>
              {t.integrations.tabMcp}
              {mcpServers.length > 0 ? ` (${mcpServers.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTab('acp')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'acp'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Bot className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>
              {t.integrations.tabExternalClis}
              {workers.length > 0 ? ` (${workers.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTab('lsp')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'lsp'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.integrations.tabDiagnostics}</span>
            {!lspSleeping && lspStatus.totalMemoryMb > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]">
                {lspStatus.totalMemoryMb} MB
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('rag')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'rag'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Database className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{t.integrations.tabLocalDocs}</span>
            {!ragDormant && ragStatus.chunksCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]">
                {ragStatus.chunksCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('livepilot')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'livepilot'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{locale === 'en' ? 'Computer control' : '电脑控制'}</span>
          </button>

          <button
            type="button"
            data-testid="ecosystem-tab-integrations"
            onClick={() => setTab('integrations')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs border cursor-pointer transition-colors ${
              tab === 'integrations'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
            }`}
          >
            <Globe className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{locale === 'en' ? 'Channels & Apps' : '通道与协议'}</span>
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Tab 1: External MCP Servers */}
          {tab === 'mcp' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--fg-primary)]">
                  {t.integrations.mcpHeading}
                </span>

                <div className="flex items-center gap-1.5">
                  {mcpServers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAddMcp((v) => !v)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border text-[11px] cursor-pointer ${
                        showAddMcp
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{locale === 'en' ? 'Add' : '添加服务'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="mcp-import-toggle"
                    onClick={() => setMcpImportOpen((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] border text-[11px] cursor-pointer ${
                      mcpImportOpen
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <FileJson className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{t.integrations.mcpImportBtn}</span>
                  </button>
                </div>
              </div>

              {mcpImportOpen && (
                <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--accent)]/45 bg-[var(--bg-canvas)] space-y-2.5">
                  <textarea
                    rows={4}
                    value={mcpImportJson}
                    onChange={(e) => setMcpImportJson(e.target.value)}
                    placeholder={t.integrations.mcpImportPlaceholder}
                    className="w-full p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setMcpImportOpen(false)}
                      className="px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] cursor-pointer"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !mcpImportJson.trim()}
                      onClick={() => void handleImportMcpJson()}
                      className={`px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      {t.integrations.mcpImportApply}
                    </button>
                  </div>
                </div>
              )}

              {/* Quick Starter Templates + Main Form */}
              {showMcpForm && (
                <form
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                  }}
                  onSubmit={(e) => void handleAddMcp(e)}
                  className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3"
                >
                  <div className="flex flex-wrap items-center gap-1.5 pb-1.5 border-b border-[var(--border-subtle)]/70">
                    <span className="text-[11px] text-[var(--fg-muted)]">
                      {t.integrations.mcpTemplatesLabel}
                    </span>
                    {MCP_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyMcpPreset(preset)}
                        className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-[11px] text-[var(--fg-primary)] cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder={t.integrations.mcpNamePlaceholder}
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <select
                      value={mcpTransport}
                      onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="stdio">{t.integrations.mcpTransportStdio}</option>
                      <option value="http">{t.integrations.mcpTransportHttp}</option>
                    </select>

                    {mcpTransport === 'stdio' ? (
                      <>
                        <input
                          type="text"
                          value={mcpCommand}
                          onChange={(e) => setMcpCommand(e.target.value)}
                          placeholder={t.integrations.mcpCommandPlaceholder}
                          className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                        />
                        <input
                          type="text"
                          value={mcpArgs}
                          onChange={(e) => setMcpArgs(e.target.value)}
                          placeholder={t.integrations.mcpArgsPlaceholder}
                          className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                        />
                        <details className="min-[600px]:col-span-2 text-[11px] text-[var(--fg-muted)]">
                          <summary className="cursor-pointer select-none">
                            {t.integrations.mcpEnvLabel}
                          </summary>
                          <textarea
                            rows={2}
                            value={mcpEnvText}
                            onChange={(e) => setMcpEnvText(e.target.value)}
                            placeholder={t.integrations.mcpEnvPlaceholder}
                            className="mt-1.5 w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                          />
                        </details>
                      </>
                    ) : (
                      <>
                        <input
                          type="url"
                          value={mcpUrl}
                          onChange={(e) => setMcpUrl(e.target.value)}
                          placeholder={t.integrations.mcpUrlPlaceholder}
                          className="min-[600px]:col-span-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                        />
                        <p className="min-[600px]:col-span-2 m-0 text-[11px] text-[var(--fg-muted)]">
                          {locale === 'en'
                            ? 'Remote server receives tool inputs.'
                            : '远程服务将接收工具调用参数。'}
                        </p>
                        <details className="min-[600px]:col-span-2 text-[11px] text-[var(--fg-muted)]">
                          <summary className="cursor-pointer select-none">
                            {t.integrations.mcpHeadersLabel}
                          </summary>
                          <textarea
                            rows={2}
                            value={mcpHeadersText}
                            onChange={(e) => setMcpHeadersText(e.target.value)}
                            placeholder={t.integrations.mcpHeadersPlaceholder}
                            className="mt-1.5 w-full px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
                          />
                        </details>
                      </>
                    )}
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={
                        busy ||
                        !mcpName.trim() ||
                        (mcpTransport === 'stdio' ? !mcpCommand.trim() : !mcpUrl.trim())
                      }
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.integrations.mcpAddConnectBtn}</span>
                    </button>
                  </div>
                </form>
              )}

              {mcpServers.length === 0 ? (
                <div className="py-8 text-center text-[var(--fg-muted)]">
                  {t.integrations.mcpEmpty}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {visibleMcpServers.map((srv) => {
                    const cmdOrUrl =
                      srv.transport === 'stdio'
                        ? `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`.trim()
                        : srv.url ?? '';
                    const tools = srv.tools ?? [];
                    const showAllSrvTools = Boolean(expandedToolsByServer[srv.id]);
                    const visibleTools = showAllSrvTools ? tools : tools.slice(0, VISIBLE_TOOL_CHIPS);
                    return (
                      <div
                        key={srv.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold truncate">{srv.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] omni-mono text-[var(--fg-muted)]">
                              {srv.transport}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                srv.status === 'connected'
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                                  : srv.status === 'error'
                                    ? 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                                    : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                              }`}
                            >
                              {srv.status}
                              {srv.toolsCount > 0 ? ` · ${srv.toolsCount} tools` : ''}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {srv.status === 'connected' ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDisconnectMcp(srv.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                              >
                                <Unplug className="w-3 h-3" strokeWidth={1.5} />
                                <span>{t.integrations.mcpDisconnectBtn}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleConnectMcp(srv.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)] cursor-pointer"
                              >
                                <PlugZap className="w-3 h-3" strokeWidth={1.5} />
                                <span>{t.integrations.mcpConnectBtn}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRemoveMcp(srv.id)}
                              title={t.integrations.mcpRemoveBtn}
                              aria-label={`${t.integrations.mcpRemoveBtn} ${srv.name}`}
                              className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>

                        <div
                          className="text-[11px] omni-mono text-[var(--fg-muted)] truncate"
                          title={cmdOrUrl}
                        >
                          {compactPath(cmdOrUrl)}
                        </div>

                        {srv.lastError && (
                          <div className="text-[11px] text-[var(--status-danger)] omni-mono">
                            {srv.lastError}
                          </div>
                        )}

                        {tools.length > 0 && (
                          <div className="space-y-2 pt-1">
                            <div className="flex flex-wrap gap-1.5">
                              {visibleTools.map((tl) => {
                                const isSchemaOpen = expandedTool?.tool.registeredName === tl.registeredName;
                                return (
                                  <button
                                    key={tl.registeredName}
                                    type="button"
                                    onClick={() =>
                                      setExpandedTool((cur) =>
                                        cur?.tool.registeredName === tl.registeredName
                                          ? null
                                          : { serverId: srv.id, tool: tl },
                                      )
                                    }
                                    title={tl.description || t.integrations.mcpInspectSchema}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded omni-mono text-[10px] border cursor-pointer transition-colors ${
                                      isSchemaOpen
                                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                        : 'border-transparent bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[var(--accent)]/50'
                                    }`}
                                  >
                                    {isSchemaOpen ? (
                                      <ChevronDown className="w-2.5 h-2.5" strokeWidth={1.5} />
                                    ) : (
                                      <ChevronRight className="w-2.5 h-2.5" strokeWidth={1.5} />
                                    )}
                                    <span>{tl.name}</span>
                                  </button>
                                );
                              })}
                              {tools.length > VISIBLE_TOOL_CHIPS && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedToolsByServer((prev) => ({
                                      ...prev,
                                      [srv.id]: !showAllSrvTools,
                                    }))
                                  }
                                  className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] text-[10px] cursor-pointer"
                                >
                                  {showAllSrvTools
                                    ? locale === 'en'
                                      ? 'Less'
                                      : '收起'
                                    : `+${tools.length - VISIBLE_TOOL_CHIPS}`}
                                </button>
                              )}
                            </div>

                            {expandedTool && expandedTool.serverId === srv.id && (
                              <div className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] space-y-1.5">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="font-semibold omni-mono text-[var(--fg-primary)]">
                                    {expandedTool.tool.name}
                                  </span>
                                  <span className="text-[10px] text-[var(--fg-muted)]">
                                    {t.integrations.mcpInspectSchema}
                                  </span>
                                </div>
                                {expandedTool.tool.description && (
                                  <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
                                    {expandedTool.tool.description}
                                  </p>
                                )}
                                <pre className="p-2 rounded bg-[var(--bg-canvas)] text-[10px] omni-mono text-[var(--fg-primary)] max-h-40 overflow-auto whitespace-pre-wrap m-0">
                                  {JSON.stringify(expandedTool.tool.inputSchema ?? {}, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {shouldFoldMcp && (
                    <button
                      type="button"
                      onClick={() => setShowInactiveMcp((v) => !v)}
                      className="w-full py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      {showInactiveMcp
                        ? locale === 'en'
                          ? 'Hide disconnected'
                          : '收起未连接'
                        : `+${inactiveMcpServers.length} ${locale === 'en' ? 'disconnected' : '未连接'}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tab 2: External CLIs */}
          {tab === 'acp' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDetectWorkers()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                  <span>{t.integrations.detectClisBtn}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowAddWorker((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{locale === 'en' ? 'Register CLI' : '添加助手'}</span>
                </button>
              </div>

              {availableWorkers.length > 0 && (
                <p className="m-0 text-[11px] text-[var(--fg-muted)]">
                  {locale === 'en'
                    ? 'Sends task prompts and workspace context to external CLIs.'
                    : '派发时将向外部命令行代理发送任务与工作区上下文。'}
                </p>
              )}

              {showAddWorker && (
                <form
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                  }}
                  onSubmit={(e) => void handleAddWorker(e)}
                  className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                >
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={workerName}
                      onChange={(e) => setWorkerName(e.target.value)}
                      placeholder={locale === 'en' ? 'Name' : '名称'}
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <select
                      value={workerProtocol}
                      onChange={(e) =>
                        setWorkerProtocol(e.target.value === 'acp' ? 'acp' : 'cli')
                      }
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="cli">{t.integrations.protocolCliBadge}</option>
                      <option value="acp">{t.integrations.protocolAcpBadge}</option>
                    </select>
                    <input
                      type="text"
                      value={workerCommand}
                      onChange={(e) => setWorkerCommand(e.target.value)}
                      placeholder={locale === 'en' ? 'Command' : '命令'}
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      value={workerArgs}
                      onChange={(e) => setWorkerArgs(e.target.value)}
                      placeholder={locale === 'en' ? 'Args' : '启动参数'}
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddWorker(false)}
                      className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] cursor-pointer"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !workerName.trim() || !workerCommand.trim()}
                      className={`px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer`}
                    >
                      {t.common.save}
                    </button>
                  </div>
                </form>
              )}

              {workers.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">{t.common.empty}</div>
              ) : (
                <div className="space-y-2.5">
                  {visibleWorkers.map((w) => {
                    const resp = workerResponses[w.id];
                    const isCli = (w.protocol ?? 'acp') === 'cli';
                    const fullCmd = `${w.command} ${(w.args ?? []).join(' ')}`.trim();
                    return (
                      <div
                        key={w.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-semibold truncate">{w.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] text-[10px] text-[var(--fg-muted)]">
                              {isCli ? t.integrations.protocolCliBadge : t.integrations.protocolAcpBadge}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                w.available
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                                  : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                              }`}
                            >
                              {w.available ? w.status : t.common.disabled}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRemoveWorker(w.id)}
                            title={t.common.delete}
                            aria-label={`${t.common.delete} ${w.name}`}
                            className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </div>

                        <div
                          className="text-[11px] omni-mono text-[var(--fg-muted)] truncate"
                          title={fullCmd}
                        >
                          {compactPath(fullCmd)}
                        </div>

                        {w.available && (
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={workerPrompts[w.id] ?? ''}
                              onChange={(e) =>
                                setWorkerPrompts((p) => ({ ...p, [w.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !isImeComposing(e)) {
                                  e.preventDefault();
                                  void handlePromptWorker(w.id);
                                }
                              }}
                              placeholder={t.integrations.cliPromptPlaceholder}
                              className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="button"
                              disabled={busy || !(workerPrompts[w.id] ?? '').trim()}
                              onClick={() => void handlePromptWorker(w.id)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
                            >
                              <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span>{t.integrations.sendCliPromptBtn}</span>
                            </button>
                          </div>
                        )}

                        {resp && (
                          <pre
                            className={`p-2.5 rounded-[var(--radius-sm)] text-[11px] omni-mono whitespace-pre-wrap m-0 ${
                              resp.ok
                                ? 'bg-[var(--bg-surface)] text-[var(--fg-primary)]'
                                : 'bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)]'
                            }`}
                          >
                            {resp.error || resp.output}
                          </pre>
                        )}
                      </div>
                    );
                  })}

                  {unavailableWorkers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowUnavailableWorkers((v) => !v)}
                      className="w-full py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      {showUnavailableWorkers
                        ? locale === 'en'
                          ? 'Hide unavailable'
                          : '收起未安装'
                        : `+${unavailableWorkers.length} ${locale === 'en' ? 'unavailable' : '未安装'}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Code Diagnostics */}
          {tab === 'lsp' && (
            <div className="space-y-3.5">
              <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Activity
                    className={`w-4 h-4 ${
                      lspSleeping ? 'text-[var(--fg-muted)]' : 'text-[var(--status-ok)]'
                    }`}
                    strokeWidth={1.5}
                  />
                  <div className="font-semibold flex items-center gap-2">
                    <span>{t.integrations.tabDiagnostics}</span>
                    {!lspSleeping && lspStatus.totalMemoryMb > 0 ? (
                      <span className="px-2 py-0.5 rounded-full text-[11px] tabular-nums bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]">
                        {lspStatus.totalMemoryMb} MB
                      </span>
                    ) : (
                      <span className="text-[11px] font-normal text-[var(--fg-muted)]">
                        {locale === 'en' ? 'Idle' : '休眠'}
                      </span>
                    )}
                  </div>
                </div>

                {!lspSleeping && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSleepLsp()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
                  >
                    <Moon className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{t.integrations.lspSleepBtn}</span>
                  </button>
                )}
              </div>

              <form
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                }}
                onSubmit={(e) => void handleDiagnose(e)}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={diagPath}
                  onChange={(e) => setDiagPath(e.target.value)}
                  placeholder={t.integrations.lspFilePlaceholder}
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={busy || !diagPath.trim()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
                >
                  <FileCode className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{busy ? t.common.running : t.integrations.lspWakeDiagnoseBtn}</span>
                </button>
              </form>

              {diagFormatted && diagnostics.length === 0 && (
                <div className="p-3 rounded-[var(--radius-sm)] border border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                  <span>{diagFormatted}</span>
                </div>
              )}

              {diagnostics.length > 0 && (
                <div className="space-y-2">
                  {diagnostics.map((d, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() =>
                        onInsertPrompt(
                          `${locale === 'en' ? 'Fix diagnostic' : '修复报错'} (${d.filePath}:${d.line}:${d.column}): ${d.message}`,
                        )
                      }
                      className="w-full text-left p-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent)] space-y-1 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-semibold ${
                            d.severity === 'error'
                              ? 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                              : d.severity === 'warning'
                                ? 'bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                                : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          }`}
                        >
                          {d.severity}
                        </span>
                        <span
                          className="omni-mono text-[11px] text-[var(--fg-muted)] truncate"
                          title={`${d.filePath}:${d.line}:${d.column}`}
                        >
                          {compactPath(d.filePath)}:{d.line}:{d.column}
                        </span>
                      </div>
                      <p className="text-[var(--fg-primary)]">{d.message}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 4: Local Knowledge Docs */}
          {tab === 'rag' && (
            <div className="space-y-3.5">
              <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold flex flex-wrap items-center gap-2">
                  <span>{t.integrations.tabLocalDocs}</span>
                  {!ragDormant && ragStatus.chunksCount > 0 ? (
                    <>
                      <span className="px-2 py-0.5 rounded-full text-[11px] tabular-nums bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]">
                        {ragStatus.documentsCount} docs · {ragStatus.chunksCount} chunks
                        {ragStatus.memoryMb > 0 ? ` · ${ragStatus.memoryMb} MB` : ''}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
                        {ragStatus.mode === 'hybrid'
                          ? t.integrations.ragModeHybrid
                          : t.integrations.ragModeBm25}
                        {ragStatus.embeddingModel ? ` (${ragStatus.embeddingModel})` : ''}
                      </span>
                    </>
                  ) : (
                    <span className="text-[11px] font-normal text-[var(--fg-muted)]">
                      {locale === 'en' ? 'Idle' : '未索引'}
                    </span>
                  )}
                </div>

                {!ragDormant && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleChunks()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{showAllChunks ? t.common.close : t.integrations.tabLocalDocs}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSleepRag()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
                    >
                      <Moon className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>{t.integrations.ragSleepBtn}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={ragDir}
                  onChange={(e) => setRagDir(e.target.value)}
                  placeholder={locale === 'en' ? 'Directory' : '索引目录'}
                  title={ragDir || activeSpacePath}
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleIndexRag()}
                  className="px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                >
                  {t.integrations.ragIndexBtn}
                </button>
              </div>

              <form
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
                }}
                onSubmit={(e) => void handleQueryRag(e)}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={ragQueryText}
                  onChange={(e) => setRagQueryText(e.target.value)}
                  placeholder={t.integrations.ragQueryPlaceholder}
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={busy || !ragQueryText.trim()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium ${DISABLED_PRIMARY_BTN} cursor-pointer shrink-0`}
                >
                  <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{t.integrations.ragQueryBtn}</span>
                </button>
              </form>

              {ragResult && (
                <div className="space-y-2.5">
                  <div className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                    {ragResult.chunks.length} / {ragResult.totalChunksSearched} · {ragResult.latencyMs}ms
                  </div>
                  {ragResult.chunks.map((chunk) => {
                    const citation = getChunkCitation(chunk);
                    const scorePct = Math.min(
                      100,
                      Math.max(8, Math.round((chunk.rerankScore ?? chunk.score) * 100)),
                    );
                    return (
                      <div
                        key={chunk.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] omni-mono text-[11px] bg-[var(--accent-soft)] text-[var(--accent)]">
                            {citation}
                          </span>
                          <div className="flex items-center gap-2 tabular-nums text-[11px]">
                            <span className="w-16 h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                              <span
                                className="block h-full bg-[var(--status-ok)]"
                                style={{ width: `${scorePct}%` }}
                              />
                            </span>
                            <span className="text-[var(--fg-muted)]">
                              {chunk.score.toFixed(3)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onInsertPrompt(
                                  `${citation}:\n\`\`\`\n${chunk.content.slice(0, 800)}\n\`\`\`\n`,
                                )
                              }
                              className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                            >
                              {locale === 'en' ? 'Insert' : '引用到对话'}
                            </button>
                          </div>
                        </div>

                        <pre className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] text-[11px] omni-mono text-[var(--fg-primary)] max-h-40 overflow-auto whitespace-pre-wrap m-0">
                          {chunk.content}
                        </pre>
                      </div>
                    );
                  })}
                </div>
              )}

              {showAllChunks && ragChunks.length > 0 && (
                <div className="space-y-2 pt-2.5 border-t border-[var(--border-subtle)]">
                  {ragChunks.map((c) => (
                    <div
                      key={c.id}
                      className="p-2.5 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)] space-y-1"
                    >
                      <div className="omni-mono text-[11px] text-[var(--accent)]">
                        {getChunkCitation(c)}
                      </div>
                      <div className="text-[11px] omni-mono text-[var(--fg-muted)] line-clamp-3">
                        {c.content}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'livepilot' && (
            <Suspense
              fallback={
                <div className="py-6 text-center text-xs text-[var(--fg-muted)]">
                  {locale === 'en' ? 'Loading...' : '加载中...'}
                </div>
              }
            >
              <LazyLivePilotPanel key={activeSessionId}
                sessionId={activeSessionId}
                enabled={livePilotEnabled}
                onEnableGene={onEnableLivePilot}
              />
            </Suspense>
          )}

          {tab === 'integrations' && (
            <Suspense
              fallback={
                <div className="py-6 text-center text-xs text-[var(--fg-muted)]">
                  {locale === 'en' ? 'Loading...' : '加载中...'}
                </div>
              }
            >
              <LazyWave7IntegrationsPanel sessionId={activeSessionId} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
};
