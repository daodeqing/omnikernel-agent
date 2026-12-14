/// <reference types="vite/client" />
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Play,
  RotateCcw,
  Send,
  Square,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { PermissionMode, WorkspaceConsoleSessionInfo } from '../../../src/types';
import { api, buildConsoleWsUrl } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface WorkspaceConsolePaneProps {
  sessionId: string;
  permissionMode: PermissionMode;
  onOpenDevServerUrl: (url: string) => void;
  onFixConsoleError: (prompt: string) => Promise<void>;
}

function readCssVar(name: string): string {
  if (typeof window === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export const WorkspaceConsolePane: React.FC<WorkspaceConsolePaneProps> = ({
  sessionId,
  permissionMode,
  onOpenDevServerUrl,
  onFixConsoleError,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<{
    write: (data: string) => void;
    clear: () => void;
    dispose: () => void;
  } | null>(null);
  const fitRef = useRef<{ fit: () => void } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [consoleInfo, setConsoleInfo] = useState<WorkspaceConsoleSessionInfo | null>(null);
  const [detectedUrls, setDetectedUrls] = useState<string[]>([]);
  const [commandInput, setCommandInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [xtermReady, setXtermReady] = useState(false);

  const readonlyBlocked = permissionMode === 'readonly';

  // Lazy-load @xterm/xterm + @xterm/addon-fit on mount (zero initial bundle bloat)
  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;

    void (async () => {
      try {
        const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/xterm/css/xterm.css'),
        ]);
        if (disposed || !containerRef.current) return;

        const theme = {
          background: readCssVar('--bg-canvas') || undefined,
          foreground: readCssVar('--fg-primary') || undefined,
          cursor: readCssVar('--accent') || undefined,
          selectionBackground: readCssVar('--accent-soft') || undefined,
        };

        const term = new XTerm({
          convertEol: true,
          cursorBlink: true,
          fontSize: 12,
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
          scrollback: 2000,
          theme,
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.open(containerRef.current);
        try {
          fitAddon.fit();
        } catch {
          // container might still be animating
        }

        term.onData((data) => {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'input', data }));
          }
        });

        termRef.current = term;
        fitRef.current = fitAddon;
        setXtermReady(true);

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            try {
              fitAddon.fit();
            } catch {
              // ignore transient zero-size layout
            }
          });
          resizeObserver.observe(containerRef.current);
        }
      } catch (err) {
        if (!disposed) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      wsRef.current?.close();
      wsRef.current = null;
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  const connectConsoleWs = useCallback((info: WorkspaceConsoleSessionInfo) => {
    wsRef.current?.close();
    const wsUrl = buildConsoleWsUrl(info.id);
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data || '{}')) as {
          type?: string;
          data?: string;
          url?: string;
          exitCode?: number | null;
          info?: WorkspaceConsoleSessionInfo;
          message?: string;
        };
        if (msg.type === 'replay') {
          if (msg.data) termRef.current?.write(msg.data);
          if (msg.info) {
            setConsoleInfo(msg.info);
            setDetectedUrls(msg.info.detectedUrls || []);
          }
        } else if (msg.type === 'output' && msg.data) {
          termRef.current?.write(msg.data);
        } else if (msg.type === 'url_detected' && msg.url) {
          setDetectedUrls((prev) => (prev.includes(msg.url!) ? prev : [...prev, msg.url!]));
        } else if (msg.type === 'exit') {
          setConsoleInfo((prev) =>
            prev ? { ...prev, running: false, exitCode: msg.exitCode ?? -1 } : prev,
          );
        } else if (msg.type === 'error' && msg.message) {
          setErrorMsg(msg.message);
        }
      } catch {
        // ignore malformed frame
      }
    };
  }, []);

  // Reattach to existing console session for this chat if one is already running
  useEffect(() => {
    if (!sessionId || !xtermReady) return;
    let cancelled = false;
    void api
      .listWorkspaceConsoles(sessionId)
      .then((res) => {
        if (cancelled) return;
        const active = (res.sessions || []).find((s) => s.running) || res.sessions?.[0] || null;
        if (active) {
          setConsoleInfo(active);
          setDetectedUrls(active.detectedUrls || []);
          if (!readonlyBlocked) {
            connectConsoleWs(active);
          }
        }
      })
      .catch(() => {
        // ignore initial probe errors
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, xtermReady, readonlyBlocked, connectConsoleWs]);

  const handleStartConsole = async () => {
    if (!sessionId || readonlyBlocked) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      termRef.current?.clear();
      const created = await api.createWorkspaceConsole(sessionId);
      setConsoleInfo(created);
      setDetectedUrls(created.detectedUrls || []);
      connectConsoleWs(created);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStopConsole = async () => {
    if (!consoleInfo) return;
    setBusy(true);
    try {
      wsRef.current?.close();
      wsRef.current = null;
      await api.deleteWorkspaceConsole(consoleInfo.id);
      setConsoleInfo((prev) => (prev ? { ...prev, running: false } : null));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunCommand = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || readonlyBlocked) return;
    setErrorMsg(null);
    setHistory((prev) => [cmd, ...prev.filter((item) => item !== cmd)].slice(0, 30));
    setHistoryIdx(-1);
    setCommandInput('');

    try {
      if (!consoleInfo || !consoleInfo.running) {
        termRef.current?.clear();
        const created = await api.createWorkspaceConsole(sessionId, cmd);
        setConsoleInfo(created);
        setDetectedUrls(created.detectedUrls || []);
        connectConsoleWs(created);
        return;
      }
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data: `${cmd}\n` }));
      } else {
        await api.writeWorkspaceConsole(consoleInfo.id, `${cmd}\n`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSendErrorToAi = async () => {
    if (!consoleInfo) return;
    try {
      const res = await api.getWorkspaceConsoleErrors(consoleInfo.id);
      const snippet = res.errorSnippet?.trim();
      const prompt = snippet
        ? isEn
          ? `The workspace console reported the following error output. Please diagnose and fix it:\n\n\`\`\`\n${snippet}\n\`\`\``
          : `工作区命令控制台输出了以下报错，请定位并修复：\n\n\`\`\`\n${snippet}\n\`\`\``
        : isEn
          ? 'Please inspect the recent workspace build/dev command error and suggest a fix.'
          : '请帮我排查当前工作区命令控制台最近的运行或编译问题。';
      await onFixConsoleError(prompt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="h-full flex flex-col min-h-0 overflow-hidden bg-[var(--bg-canvas)]"
      data-testid="workspace-console-pane"
    >
      {/* Honest header bar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <span className="font-medium text-[var(--fg-primary)] truncate">
            {isEn ? 'Workspace Console' : '工作区命令控制台'}
          </span>
          <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] text-[var(--fg-muted)] omni-mono">
            {consoleInfo ? `${consoleInfo.shell} · ${consoleInfo.mode}` : 'streaming-shell · 127.0.0.1'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!consoleInfo?.running ? (
            <button
              type="button"
              disabled={busy || readonlyBlocked}
              onClick={() => void handleStartConsole()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium disabled:opacity-40 cursor-pointer"
            >
              <Play className="w-3 h-3" strokeWidth={1.5} />
              <span>{isEn ? 'Start Shell' : '启动控制台'}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStopConsole()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/50 text-[var(--status-danger)] text-[11px] cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" strokeWidth={1.5} />
                <span>{isEn ? 'Stop' : '停止'}</span>
              </button>
              <button
                type="button"
                disabled={busy || readonlyBlocked}
                onClick={() => void handleStartConsole()}
                title={isEn ? 'Restart' : '重启'}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] text-[11px] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            title={isEn ? 'Clear Output' : '清屏'}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] text-[11px] cursor-pointer"
          >
            <Trash2 className="w-3 h-3" strokeWidth={1.5} />
          </button>
          {consoleInfo && (
            <button
              type="button"
              onClick={() => void handleSendErrorToAi()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent)]/60 text-[var(--accent)] text-[11px] cursor-pointer"
            >
              <Wrench className="w-3 h-3" strokeWidth={1.5} />
              <span>{isEn ? 'Fix Error' : '报错发给 AI'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Readonly mode honest security lock notice */}
      {readonlyBlocked && (
        <div className="px-3 py-2 border-b border-[var(--status-warn)]/40 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[11px] text-[var(--status-warn)] flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>
            {isEn
              ? 'Workspace Console is disabled in Read-Only mode. Switch permission scope to Workspace or Auto to run local commands.'
              : '当前为只读权限模式，工作区命令控制台已安全锁定。请切换为「仅当前目录」或「自动」后再启动。'}
          </span>
        </div>
      )}

      {/* Detected local Dev Server URL pills -> 1-click cross-origin preview */}
      {detectedUrls.length > 0 && (
        <div
          className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center gap-1.5 text-[11px] shrink-0"
          data-testid="console-detected-urls"
        >
          <span className="text-[var(--fg-muted)]">
            {isEn ? 'Local Dev Server detected:' : '检测到本地服务：'}
          </span>
          {detectedUrls.map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => onOpenDevServerUrl(url)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] omni-mono hover:underline cursor-pointer"
            >
              <span>{url}</span>
              <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
            </button>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="px-3 py-1.5 border-b border-[var(--status-danger)]/40 bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[11px] text-[var(--status-danger)] shrink-0">
          {errorMsg}
        </div>
      )}

      {/* xterm.js viewport */}
      <div ref={containerRef} className="flex-1 min-h-0 w-full p-2 overflow-hidden" />

      {/* Cross-platform command input bar */}
      <form
        onSubmit={(e) => void handleRunCommand(e)}
        className="px-2.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2 shrink-0"
      >
        <span className="text-xs omni-mono text-[var(--accent)] select-none">$</span>
        <input
          type="text"
          value={commandInput}
          disabled={readonlyBlocked}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && history.length > 0) {
              e.preventDefault();
              const next = Math.min(historyIdx + 1, history.length - 1);
              setHistoryIdx(next);
              setCommandInput(history[next] ?? '');
            } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
              e.preventDefault();
              const next = historyIdx - 1;
              setHistoryIdx(next);
              setCommandInput(next >= 0 ? (history[next] ?? '') : '');
            }
          }}
          placeholder={
            readonlyBlocked
              ? isEn
                ? 'Locked in Read-Only mode'
                : '只读模式下已锁定'
              : isEn
                ? 'Run command in workspace (e.g. npm run dev, git status)...'
                : '输入工作区命令（如 npm run dev、git status）回车执行...'
          }
          className="flex-1 min-w-0 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-[var(--radius-sm)] px-2.5 py-1 text-xs omni-mono text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={readonlyBlocked || !commandInput.trim()}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium disabled:opacity-40 cursor-pointer shrink-0"
        >
          <Send className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Run' : '执行'}</span>
        </button>
      </form>
    </div>
  );
};
