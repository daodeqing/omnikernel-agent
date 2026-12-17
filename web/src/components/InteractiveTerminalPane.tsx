import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Hand,
  History,
  Lock,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { PtyChunkRecord, PtySessionView } from '../../../src/types';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface InteractiveTerminalPaneProps {
  sessionId: string;
}

// Safely strips unsafe OSC/control escape sequences (prevents terminal title/clipboard injection)
// while preserving printable UTF-8 text and line breaks.
function sanitizeTerminalText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

export const InteractiveTerminalPane: React.FC<InteractiveTerminalPaneProps> = ({ sessionId }) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';

  const [sessions, setSessions] = useState<PtySessionView[]>([]);
  const [activePtyId, setActivePtyId] = useState<string | null>(null);
  const [chunks, setChunks] = useState<PtyChunkRecord[]>([]);
  const [lastSeq, setLastSeq] = useState(0);
  const [inputText, setInputText] = useState('');
  const [sensitiveMode, setSensitiveMode] = useState(false);
  const [cols, setCols] = useState(100);
  const [rows, setRows] = useState(28);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const outputRef = useRef<HTMLPreElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.ptyId === activePtyId) ?? null,
    [sessions, activePtyId],
  );

  const loadSessions = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await api.listPtySessions(sessionId);
      setSessions(res.sessions);
      if (!activePtyId && res.sessions.length > 0) {
        setActivePtyId(res.sessions[0].ptyId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId, activePtyId]);

  const reconnectActive = useCallback(
    async (ptyId: string, afterSeq = 0, reset = false) => {
      try {
        const res = await api.reconnectPtySession(ptyId, afterSeq);
        setSessions((prev) =>
          prev.some((s) => s.ptyId === res.session.ptyId)
            ? prev.map((s) => (s.ptyId === res.session.ptyId ? res.session : s))
            : [res.session, ...prev],
        );
        if (reset) {
          setChunks(res.chunks);
        } else if (res.chunks.length > 0) {
          setChunks((prev) => {
            const seen = new Set(prev.map((c) => c.seq));
            const merged = [...prev];
            for (const c of res.chunks) {
              if (!seen.has(c.seq)) merged.push(c);
            }
            return merged.slice(-800);
          });
        }
        setLastSeq(res.lastSeq);
        setCols(res.session.cols);
        setRows(res.session.rows);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  useEffect(() => {
    setActivePtyId(null);
    setChunks([]);
    setLastSeq(0);
    void loadSessions();
  }, [sessionId, loadSessions]);

  useEffect(() => {
    if (!activePtyId) return;
    setChunks([]);
    setLastSeq(0);
    void reconnectActive(activePtyId, 0, true);
  }, [activePtyId, reconnectActive]);

  // Incremental sequence-based polling while a live PTY is selected (read-only replay, never writes back)
  useEffect(() => {
    if (!activePtyId || !activeSession?.processAlive) return;
    const timer = window.setInterval(() => {
      void reconnectActive(activePtyId, lastSeq, false);
    }, 900);
    return () => window.clearInterval(timer);
  }, [activePtyId, activeSession?.processAlive, lastSeq, reconnectActive]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [chunks.length]);

  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.createPtySession({ sessionId, cols, rows });
      setSessions((prev) => [res.pty, ...prev]);
      setActivePtyId(res.pty.ptyId);
      setNotice(isEn ? 'Started' : '已启动');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendInput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePtyId || !activeSession?.processAlive || !inputText) return;
    setError(null);
    try {
      const masked = sensitiveMode || activeSession.passwordPromptActive;
      await api.sendPtyInput(activePtyId, {
        data: `${inputText}\n`,
        source: 'human',
        sensitive: masked,
      });
      setInputText('');
      if (masked) setSensitiveMode(false);
      await reconnectActive(activePtyId, lastSeq, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCtrlC = async () => {
    if (!activePtyId || !activeSession?.processAlive) return;
    try {
      await api.sendPtySignal(activePtyId, 'SIGINT');
      await reconnectActive(activePtyId, lastSeq, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleTakeover = async () => {
    if (!activePtyId || !activeSession) return;
    try {
      const next = !activeSession.humanTakeover;
      const res = await api.setPtyTakeover(activePtyId, next);
      setSessions((prev) => prev.map((s) => (s.ptyId === activePtyId ? res.session : s)));
      setNotice(
        next
          ? res.clearedAgentQueueCount > 0
            ? isEn
              ? `Takeover on · cleared ${res.clearedAgentQueueCount}`
              : `已接管 · 清空 ${res.clearedAgentQueueCount} 条`
            : isEn
              ? 'Takeover on'
              : '已接管'
          : isEn
            ? 'Agent resumed'
            : '已交还',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResize = async (nextCols: number, nextRows: number) => {
    if (!activePtyId || !activeSession?.processAlive) return;
    setCols(nextCols);
    setRows(nextRows);
    try {
      const res = await api.resizePtySession(activePtyId, nextCols, nextRows);
      setSessions((prev) => prev.map((s) => (s.ptyId === activePtyId ? res.pty : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClose = async () => {
    if (!activePtyId) return;
    try {
      const res = await api.closePtySession(activePtyId);
      setSessions((prev) => prev.map((s) => (s.ptyId === activePtyId ? res.pty : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const renderedOutput = useMemo(
    () =>
      chunks
        .filter((c) => c.direction !== 'input' || c.redacted === 1)
        .map((c) => sanitizeTerminalText(c.text))
        .join(''),
    [chunks],
  );

  const statusBadge = (s: PtySessionView) => {
    if (s.historyOnly) {
      return (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] border border-[var(--border-subtle)] text-[10.5px]">
          <History className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Read-only' : '只读历史'}</span>
        </span>
      );
    }
    if (s.processAlive) {
      return (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)] text-[10.5px]">
          <Play className="w-3 h-3" strokeWidth={1.5} />
          <span>{isEn ? 'Live' : '运行中'}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] text-[10.5px]">
        <Square className="w-3 h-3" strokeWidth={1.5} />
        <span>
          {isEn ? `Exited (${s.exitCode ?? 0})` : `已退出 (${s.exitCode ?? 0})`}
        </span>
      </span>
    );
  };

  return (
    <div
      data-testid="interactive-terminal-pane"
      className="h-full flex flex-col min-w-0 bg-[var(--bg-canvas)] text-[var(--fg-primary)]"
    >
      {/* Header Toolbar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <span className="text-xs font-medium truncate">
            {isEn ? 'Terminal' : '交互终端'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCreate()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3 h-3" strokeWidth={1.6} />
            <span>{isEn ? 'New PTY' : '新建终端'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadSessions()}
            title={isEn ? 'Refresh sessions' : '刷新列表'}
            aria-label={isEn ? 'Refresh sessions' : '刷新列表'}
            className="p-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Session Selector Strip */}
      {sessions.length > 0 && (
        <div className="px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-1.5 overflow-x-auto">
          {sessions.map((s) => (
            <button
              key={s.ptyId}
              type="button"
              onClick={() => setActivePtyId(s.ptyId)}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-[var(--radius-sm)] border text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${
                s.ptyId === activePtyId
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <span className="omni-mono" title={s.ptyId}>
                {s.ptyId.slice(0, 10)}
              </span>
              <span>·</span>
              <span>{s.historyOnly ? (isEn ? 'RO' : '历史') : s.processAlive ? (isEn ? 'Live' : '存活') : (isEn ? 'Exit' : '退出')}</span>
            </button>
          ))}
        </div>
      )}

      {/* Active Session Control Bar */}
      {activeSession && (
        <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {statusBadge(activeSession)}
            <span
              className="omni-mono text-[10.5px] text-[var(--fg-muted)] tabular-nums"
              title={lastSeq > 0 ? `seq #${lastSeq}` : undefined}
            >
              {activeSession.cols}x{activeSession.rows}
            </span>
            {activeSession.passwordPromptActive && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]">
                <Lock className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Password Masking Active' : '密码遮蔽中'}</span>
              </span>
            )}
          </div>

          {activeSession.processAlive && (
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={() => void handleToggleTakeover()}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] border cursor-pointer ${
                  activeSession.humanTakeover
                    ? 'border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <Hand className="w-3 h-3" strokeWidth={1.5} />
                <span>
                  {activeSession.humanTakeover
                    ? isEn
                      ? 'Takeover On'
                      : '已人工接管'
                    : isEn
                      ? 'Takeover'
                      : '人工接管'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleCtrlC()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <Zap className="w-3 h-3" strokeWidth={1.5} />
                <span>Ctrl+C</span>
              </button>
              <button
                type="button"
                onClick={() => void handleResize(cols === 100 ? 120 : 100, rows === 28 ? 36 : 28)}
                title={isEn ? 'Toggle terminal size' : '调整终端尺寸'}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => void handleClose()}
                title={isEn ? 'Close PTY' : '关闭进程'}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <Trash2 className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="px-3 py-1.5 text-[11px] bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[var(--status-danger)] border-b border-[var(--status-danger)]/30">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-3 py-1.5 text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] border-b border-[var(--border-subtle)]">
          {notice}
        </div>
      )}

      {/* Terminal Output Viewport (internal scroll only, zero page overflow) */}
      <div className="flex-1 min-h-0 overflow-hidden p-2.5">
        {!activeSession ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-xs text-[var(--fg-muted)] px-4">
            <Terminal className="w-6 h-6 text-[var(--fg-muted)]/60" strokeWidth={1.5} />
            <p className="m-0">{isEn ? 'No terminal' : '暂无终端'}</p>
          </div>
        ) : (
          <pre
            ref={outputRef}
            className="h-full w-full overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 omni-mono text-[11.5px] leading-relaxed text-[var(--fg-primary)] whitespace-pre-wrap break-words m-0"
          >
            {renderedOutput ||
              (activeSession.historyOnly
                ? isEn
                  ? 'No output'
                  : '无输出'
                : isEn
                  ? 'Waiting...'
                  : '等待输出...')}
          </pre>
        )}
      </div>

      {/* Interactive Human Input Bar */}
      {activeSession && (
        <form
          onKeyDown={(e) => {
            if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleSendInput(e)}
          className="px-2.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-1.5"
        >
          <button
            type="button"
            disabled={!activeSession.processAlive}
            onClick={() => setSensitiveMode((v) => !v)}
            title={isEn ? 'Mask input (not stored)' : '遮蔽输入（不落盘）'}
            className={`p-1.5 rounded-[var(--radius-sm)] border cursor-pointer shrink-0 disabled:opacity-40 ${
              sensitiveMode || activeSession.passwordPromptActive
                ? 'border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_14%,transparent)] text-[var(--status-warn)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)]'
            }`}
          >
            <Lock className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <input
            type={sensitiveMode || activeSession.passwordPromptActive ? 'password' : 'text'}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={!activeSession.processAlive}
            placeholder={
              activeSession.historyOnly
                ? isEn
                  ? 'Read-only'
                  : '只读历史'
                : !activeSession.processAlive
                  ? isEn
                    ? 'Exited'
                    : '已退出'
                  : sensitiveMode || activeSession.passwordPromptActive
                    ? isEn
                      ? 'Password'
                      : '输入密码'
                    : isEn
                      ? 'Command'
                      : '输入命令'
            }
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs omni-mono text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!activeSession.processAlive || !inputText}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium hover:opacity-90 disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 cursor-pointer shrink-0"
          >
            <Send className="w-3 h-3" strokeWidth={1.5} />
            <span>{isEn ? 'Send' : '发送'}</span>
          </button>
        </form>
      )}
    </div>
  );
};

export default InteractiveTerminalPane;
