import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Terminal, Wrench } from 'lucide-react';

export interface CommandBlockProps {
  command: string;
  exitCode?: number;
  durationMs?: number;
  output?: string;
  running?: boolean;
  onAskFix?: (command: string, exitCode: number, output: string) => void;
}

export const CommandBlock: React.FC<CommandBlockProps> = ({
  command,
  exitCode,
  durationMs,
  output = '',
  running = false,
  onAskFix,
}) => {
  const isFailure = !running && exitCode !== undefined && exitCode !== 0;
  const [expanded, setExpanded] = useState(isFailure);

  return (
    <div className="my-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--fg-muted)] shrink-0" />
          )}
          <Terminal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span className="omni-mono truncate text-[var(--fg-primary)]">{command}</span>
        </button>

        <div className="flex items-center gap-2 shrink-0 tabular-nums">
          {durationMs !== undefined && (
            <span className="text-[11px] text-[var(--fg-muted)]">
              {durationMs >= 1000 ? `${(durationMs / 1000).toFixed(2)}s` : `${durationMs}ms`}
            </span>
          )}
          {running ? (
            <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] animate-pulse">
              ⏳ 运行中
            </span>
          ) : exitCode !== undefined ? (
            <span
              className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-medium omni-mono ${
                exitCode === 0
                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]'
                  : 'bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
              }`}
            >
              {exitCode === 0 ? '✓ 0' : `✗ ${exitCode}`}
            </span>
          ) : null}
        </div>
      </div>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <pre className="p-3 text-xs omni-mono text-[var(--fg-primary)] max-h-72 overflow-auto whitespace-pre-wrap break-all m-0">
            {output || '(无标准输出)'}
          </pre>
          {isFailure && onAskFix && (
            <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex justify-end">
              <button
                type="button"
                onClick={() => onAskFix(command, exitCode ?? 1, output)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-medium bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)] border border-[var(--status-danger)] hover:opacity-90 cursor-pointer"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>让模型分析并修复</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
