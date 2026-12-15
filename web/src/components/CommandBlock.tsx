import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';

export interface CommandBlockProps {
  command: string;
  output?: string;
  exitCode?: number;
  durationMs?: number;
  running?: boolean;
  onAskFix?: (command: string, exitCode: number, output: string) => void;
}

export const CommandBlock: React.FC<CommandBlockProps> = ({
  command,
  output = '',
  exitCode,
  durationMs,
  running = false,
  onAskFix,
}) => {
  const { locale, t } = useI18n();
  const [expanded, setExpanded] = useState(
    running || (exitCode !== undefined && exitCode !== 0),
  );
  const [copied, setCopied] = useState(false);

  const isFailed = !running && exitCode !== undefined && exitCode !== 0;

  const handleCopyCommand = () => {
    navigator.clipboard?.writeText(command).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      className={`mt-2 rounded-xl border overflow-hidden text-xs bg-[var(--bg-surface)] ${
        isFailed ? 'border-[var(--status-danger)]/55' : 'border-[var(--border-subtle)]'
      }`}
    >
      <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[var(--bg-elevated)]/60">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" strokeWidth={1.5} />
          )}
          <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <code className="omni-mono text-[11.5px] text-[var(--fg-primary)] truncate">
            {command || (locale === 'en' ? '(empty command)' : '(空命令)')}
          </code>
        </button>

        <div className="flex items-center gap-1.5 shrink-0 tabular-nums text-[11px]">
          {durationMs !== undefined && durationMs > 0 && (
            <span className="text-[var(--fg-muted)] omni-mono">{durationMs}ms</span>
          )}

          {running ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>{t.common.running}</span>
            </span>
          ) : isFailed ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]">
              <XCircle className="w-3 h-3" strokeWidth={1.5} />
              <span>{locale === 'en' ? `exit ${exitCode}` : `退出 ${exitCode}`}</span>
            </span>
          ) : exitCode !== undefined ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]">
              <Check className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.common.done}</span>
            </span>
          ) : null}

          <button
            type="button"
            onClick={handleCopyCommand}
            title={t.chat.copyMessage}
            aria-label={t.chat.copyMessage}
            className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {copied ? (
              <Check className="w-3 h-3 text-[var(--status-ok)]" strokeWidth={1.5} />
            ) : (
              <Copy className="w-3 h-3" strokeWidth={1.5} />
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2">
          {output ? (
            <pre className="omni-mono text-[11px] leading-relaxed text-[var(--fg-primary)] whitespace-pre-wrap break-all max-h-64 overflow-y-auto m-0">
              {output}
            </pre>
          ) : (
            <div className="text-[11px] text-[var(--fg-muted)]">
              {running
                ? locale === 'en'
                  ? 'Waiting for command output...'
                  : '等待命令输出...'
                : locale === 'en'
                  ? '(no output)'
                  : '(无输出)'}
            </div>
          )}

          {isFailed && onAskFix && (
            <div className="pt-1 flex justify-end">
              <button
                type="button"
                onClick={() => onAskFix(command, exitCode ?? 1, output)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/40 hover:opacity-90 text-[11px] font-medium cursor-pointer"
              >
                <Wrench className="w-3 h-3" strokeWidth={1.5} />
                <span>{locale === 'en' ? 'Ask AI to Fix' : '交给 AI 分析修复'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
