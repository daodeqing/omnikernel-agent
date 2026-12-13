import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  FileCode,
  Globe,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AcpWorkerInfo,
  LspDiagnostic,
  LspStatus,
  RagChunk,
  RagQueryResult,
  RagStatus,
} from '../../../src/types';
import { api } from '../lib/api';

export interface EcosystemPanelProps {
  open: boolean;
  activeSpacePath?: string;
  onInsertPrompt: (text: string) => void;
  onClose: () => void;
}

type EcoTab = 'acp' | 'lsp' | 'rag';

function getChunkCitation(chunk: RagChunk): string {
  const meta = chunk.metadata as Record<string, unknown> | undefined;
  if (meta && typeof meta.citation === 'string' && meta.citation.trim()) {
    return meta.citation;
  }
  const startLine = meta && typeof meta.startLine === 'number' ? meta.startLine : undefined;
  const endLine = meta && typeof meta.endLine === 'number' ? meta.endLine : undefined;
  if (startLine !== undefined && endLine !== undefined) {
    return `${chunk.documentPath}:L${startLine}-L${endLine}`;
  }
  return `${chunk.documentPath}#${chunk.chunkIndex}`;
}

export const EcosystemPanel: React.FC<EcosystemPanelProps> = ({
  open,
  activeSpacePath,
  onInsertPrompt,
  onClose,
}) => {
  const [tab, setTab] = useState<EcoTab>('acp');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ACP Workers state
  const [workers, setWorkers] = useState<AcpWorkerInfo[]>([]);
  const [showAddWorker, setShowAddWorker] = useState(false);
  const [workerName, setWorkerName] = useState('');
  const [workerProvider, setWorkerProvider] = useState<AcpWorkerInfo['provider']>('custom');
  const [workerCommand, setWorkerCommand] = useState('');
  const [workerArgs, setWorkerArgs] = useState('');
  const [workerPrompts, setWorkerPrompts] = useState<Record<string, string>>({});
  const [workerResponses, setWorkerResponses] = useState<
    Record<string, { ok: boolean; output: string; error?: string; latencyMs?: number }>
  >({});

  // On-Demand LSP state
  const [lspStatus, setLspStatus] = useState<LspStatus>({
    active: false,
    state: 'sleeping',
    servers: [],
    totalMemoryMb: 0,
  });
  const [diagPath, setDiagPath] = useState('src/types.ts');
  const [diagnostics, setDiagnostics] = useState<LspDiagnostic[]>([]);
  const [diagFormatted, setDiagFormatted] = useState('');

  // Local Transparent RAG state
  const [ragStatus, setRagStatus] = useState<RagStatus>({
    state: 'dormant',
    documentsCount: 0,
    chunksCount: 0,
    memoryMb: 0,
  });
  const [ragDir, setRagDir] = useState('');
  const [ragQueryText, setRagQueryText] = useState('');
  const [ragResult, setRagResult] = useState<RagQueryResult | null>(null);
  const [ragChunks, setRagChunks] = useState<RagChunk[]>([]);
  const [showAllChunks, setShowAllChunks] = useState(false);

  const loadAll = async () => {
    setError(null);
    const [wRes, lRes, rRes] = await Promise.allSettled([
      api.listAcpWorkers(),
      api.getLspStatus(),
      api.getRagStatus(),
    ]);
    if (wRes.status === 'fulfilled') setWorkers(wRes.value);
    if (lRes.status === 'fulfilled') setLspStatus(lRes.value);
    if (rRes.status === 'fulfilled') setRagStatus(rRes.value);
  };

  useEffect(() => {
    if (open) {
      void loadAll();
    }
  }, [open]);

  if (!open) return null;

  const handleDetectWorkers = async () => {
    setBusy(true);
    setError(null);
    try {
      setWorkers(await api.detectAcpWorkers());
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
      const created = await api.registerAcpWorker({
        name: workerName.trim(),
        provider: workerProvider,
        command: workerCommand.trim(),
        args: workerArgs
          .split(/\s+/)
          .map((a) => a.trim())
          .filter(Boolean),
      });
      setWorkers((prev) => [...prev.filter((w) => w.id !== created.id), created]);
      setWorkerName('');
      setWorkerCommand('');
      setWorkerArgs('');
      setShowAddWorker(false);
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
      setWorkers((prev) => prev.filter((w) => w.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePromptWorker = async (workerId: string) => {
    const prompt = (workerPrompts[workerId] ?? '').trim();
    if (!prompt) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.promptAcpWorker(workerId, {
        prompt,
        cwd: activeSpacePath || undefined,
      });
      setWorkerResponses((prev) => ({ ...prev, [workerId]: res }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDiagnose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!diagPath.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.diagnoseFile({
        filePath: diagPath.trim(),
        workspaceDir: activeSpacePath || undefined,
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

  const handleIndexRag = async () => {
    setBusy(true);
    setError(null);
    try {
      const status = await api.indexRagDirectory({
        dirPath: ragDir.trim() || activeSpacePath || undefined,
        workspaceDir: activeSpacePath || undefined,
      });
      setRagStatus(status);
      if (showAllChunks) {
        const chunkRes = await api.listRagChunks(24, 0);
        setRagChunks(chunkRes.chunks);
      }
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
      const res = await api.queryRag({ query: ragQueryText.trim(), topK: 6 });
      setRagResult(res);
      setRagStatus(await api.getRagStatus());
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Phase 3 开放生态互联与按需重装能力"
    >
      <div className="w-full max-w-3xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] text-[var(--fg-primary)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex items-center gap-2.5">
            <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                开放生态互联与按需重装中心 (ACP · On-Demand LSP · Local RAG)
              </h2>
              <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                LSP 与 RAG 默认休眠 0 MB 内存；用完即眠，拒绝常驻吃 1.2GB 内存
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭开放生态中心"
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* 3 Tabs */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap gap-1.5 shrink-0">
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
            <span>ACP 外部 Workers ({workers.length})</span>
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
            <span>按需 LSP</span>
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                lspSleeping
                  ? 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                  : 'bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]'
              }`}
            >
              {lspSleeping ? '0 MB' : `${lspStatus.totalMemoryMb} MB`}
            </span>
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
            <span>本地透明 RAG</span>
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                ragDormant
                  ? 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                  : 'bg-[color-mix(in_srgb,var(--status-ok)_15%,transparent)] text-[var(--status-ok)]'
              }`}
            >
              {ragDormant ? '0 MB' : `${ragStatus.chunksCount} 块`}
            </span>
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Tab 1: ACP Workers */}
          {tab === 'acp' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDetectWorkers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                  <span>探测本机 CLI (Claude / Codex / OpenCode)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowAddWorker((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>注册自定义 ACP Worker</span>
                </button>
              </div>

              {showAddWorker && (
                <form
                  onSubmit={handleAddWorker}
                  className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                >
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={workerName}
                      onChange={(e) => setWorkerName(e.target.value)}
                      placeholder="Worker 名称 (如: Local Codex ACP)"
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <select
                      value={workerProvider}
                      onChange={(e) =>
                        setWorkerProvider(e.target.value as AcpWorkerInfo['provider'])
                      }
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="claude-code">claude-code</option>
                      <option value="codex">codex</option>
                      <option value="opencode">opencode</option>
                      <option value="custom">custom</option>
                    </select>
                    <input
                      type="text"
                      value={workerCommand}
                      onChange={(e) => setWorkerCommand(e.target.value)}
                      placeholder="可执行命令 (如: node 或 claude)"
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      value={workerArgs}
                      onChange={(e) => setWorkerArgs(e.target.value)}
                      placeholder="启动参数 (空格分隔，如: ./acp-worker.mjs)"
                      className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddWorker(false)}
                      className="px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !workerName.trim() || !workerCommand.trim()}
                      className="px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      保存注册
                    </button>
                  </div>
                </form>
              )}

              {workers.length === 0 ? (
                <div className="py-10 text-center text-[var(--fg-muted)]">
                  尚未检测到外部 ACP Worker。点击上方自动探测本机 CLI，或注册自定义 JSON-RPC stdio Worker。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {workers.map((w) => {
                    const resp = workerResponses[w.id];
                    return (
                      <div
                        key={w.id}
                        className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold truncate">{w.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] omni-mono">
                              {w.provider}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                w.available
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                                  : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                              }`}
                            >
                              {w.available ? w.status : '未安装'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRemoveWorker(w.id)}
                            title="移除 Worker"
                            aria-label={`移除 Worker ${w.name}`}
                            className="p-1 text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </div>

                        <div className="text-[11px] omni-mono text-[var(--fg-muted)] truncate">
                          {w.command} {(w.args ?? []).join(' ')}
                        </div>

                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={workerPrompts[w.id] ?? ''}
                            onChange={(e) =>
                              setWorkerPrompts((p) => ({ ...p, [w.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handlePromptWorker(w.id);
                              }
                            }}
                            placeholder={`向 ${w.name} 派发 ACP JSON-RPC 任务...`}
                            className="flex-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus:outline-none focus:border-[var(--accent)]"
                          />
                          <button
                            type="button"
                            disabled={busy || !w.available || !(workerPrompts[w.id] ?? '').trim()}
                            onClick={() => void handlePromptWorker(w.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                          >
                            <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>派发</span>
                          </button>
                        </div>

                        {resp && (
                          <pre
                            className={`p-2.5 rounded-[var(--radius-sm)] border text-[11px] omni-mono whitespace-pre-wrap m-0 ${
                              resp.ok
                                ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)]'
                                : 'border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[var(--status-danger)]'
                            }`}
                          >
                            {resp.error || resp.output}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab 2: On-Demand LSP */}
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
                  <div>
                    <div className="font-semibold flex items-center gap-2">
                      <span>LSP 诊断引擎状态</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums ${
                          lspSleeping
                            ? 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                            : 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                        }`}
                      >
                        {lspSleeping
                          ? 'Sleeping (0 MB)'
                          : `Ready (${lspStatus.totalMemoryMb} MB)`}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                      按需唤醒诊断编译器错误；闲置 3 分钟自动休眠释放全部内存。
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy || lspSleeping}
                  onClick={handleSleepLsp}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
                >
                  <Moon className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>立即休眠</span>
                </button>
              </div>

              <form onSubmit={handleDiagnose} className="flex gap-2">
                <input
                  type="text"
                  value={diagPath}
                  onChange={(e) => setDiagPath(e.target.value)}
                  placeholder="输入要诊断的相对/绝对文件路径 (如: src/types.ts)"
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={busy || !diagPath.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                >
                  <FileCode className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{busy ? '诊断中...' : '按需诊断'}</span>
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
                          `请修复编译器诊断报错 (${d.filePath}:${d.line}:${d.column} [${d.severity}]): ${d.message}`,
                        )
                      }
                      title="点击将此诊断引用到对话输入框让 Agent 自动修复"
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
                        <span className="omni-mono text-[11px] text-[var(--fg-muted)] truncate">
                          {d.filePath}:{d.line}:{d.column}
                        </span>
                      </div>
                      <p className="text-[var(--fg-primary)]">{d.message}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Local Transparent RAG */}
          {tab === 'rag' && (
            <div className="space-y-3.5">
              <div className="p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold flex items-center gap-2">
                    <span>本地透明分块 RAG</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] tabular-nums ${
                        ragDormant
                          ? 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
                          : 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                      }`}
                    >
                      {ragDormant
                        ? 'Dormant (0 MB)'
                        : `${ragStatus.documentsCount} docs · ${ragStatus.chunksCount} chunks · ${ragStatus.memoryMb} MB`}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--fg-muted)]">
                    支持 Markdown / 代码结构化分块、BM25+词法重排序与精确行号溯源引用。
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleChunks()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{showAllChunks ? '隐藏分块' : '检查分块'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || ragDormant}
                    onClick={handleSleepRag}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
                  >
                    <Moon className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>休眠清零</span>
                  </button>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={ragDir}
                  onChange={(e) => setRagDir(e.target.value)}
                  placeholder={activeSpacePath || '索引目录路径（留空默认当前 Space 工作区）'}
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleIndexRag}
                  className="px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                >
                  索引工作区
                </button>
              </div>

              <form onSubmit={handleQueryRag} className="flex gap-2">
                <input
                  type="text"
                  value={ragQueryText}
                  onChange={(e) => setRagQueryText(e.target.value)}
                  placeholder="输入关键词或语义问题检索并查看重排得分与行号引用..."
                  className="flex-1 px-3 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={busy || !ragQueryText.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 cursor-pointer shrink-0"
                >
                  <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>检索</span>
                </button>
              </form>

              {ragResult && (
                <div className="space-y-2.5">
                  <div className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                    命中 {ragResult.chunks.length} / {ragResult.totalChunksSearched} 分块 · 耗时{' '}
                    {ragResult.latencyMs}ms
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
                              score {chunk.score.toFixed(3)}
                              {chunk.rerankScore !== undefined
                                ? ` · rerank ${chunk.rerankScore.toFixed(3)}`
                                : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onInsertPrompt(
                                  `参考本地引用 \`${citation}\`:\n\`\`\`\n${chunk.content.slice(0, 800)}\n\`\`\`\n`,
                                )
                              }
                              className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                            >
                              引用到对话
                            </button>
                          </div>
                        </div>

                        <pre className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] omni-mono text-[var(--fg-primary)] max-h-40 overflow-auto whitespace-pre-wrap m-0">
                          {chunk.content}
                        </pre>
                      </div>
                    );
                  })}
                </div>
              )}

              {showAllChunks && ragChunks.length > 0 && (
                <div className="space-y-2 pt-2.5 border-t border-[var(--border-subtle)]">
                  <div className="text-[11px] font-semibold text-[var(--fg-muted)]">
                    分块调试预览 (Top {ragChunks.length})
                  </div>
                  {ragChunks.map((c) => (
                    <div
                      key={c.id}
                      className="p-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1"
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
        </div>
      </div>
    </div>
  );
};
