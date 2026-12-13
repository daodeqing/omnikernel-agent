import React, { useRef } from 'react';
import {
  ClipboardList,
  GitFork,
  Handshake,
  Send,
  Shield,
  ShieldAlert,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type { PermissionMode, QueuedMessage, SendMode } from '../../../src/types';

export interface DualComposerProps {
  value: string;
  onChange: (val: string) => void;
  isRunning: boolean;
  permissionMode: PermissionMode;
  onChangePermissionMode: (mode: PermissionMode) => void;
  modelId: string;
  availableModels: string[];
  onChangeModel: (modelId: string) => void;
  piiRedaction: boolean;
  onTogglePii: () => void;
  queuedItems: QueuedMessage[];
  onCancelQueued: (itemId: string) => void;
  onSend: (mode: SendMode) => void;
  onAbort: () => void;
  onForkLatest: () => void;
  onOpenHandoff: () => void;
  onProposePlan: () => void;
  disabled?: boolean;
}

const PERMISSION_LABELS: Record<PermissionMode, string> = {
  readonly: '只读 readonly',
  workspace: '工作区 workspace',
  auto: '自动 auto',
};

export const DualComposer: React.FC<DualComposerProps> = ({
  value,
  onChange,
  isRunning,
  permissionMode,
  onChangePermissionMode,
  modelId,
  availableModels,
  onChangeModel,
  piiRedaction,
  onTogglePii,
  queuedItems,
  onCancelQueued,
  onSend,
  onAbort,
  onForkLatest,
  onOpenHandoff,
  onProposePlan,
  disabled = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const cyclePermission = () => {
    const order: PermissionMode[] = ['readonly', 'workspace', 'auto'];
    const idx = order.indexOf(permissionMode);
    onChangePermissionMode(order[(idx + 1) % order.length]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!value.trim() || disabled) return;
      onSend(isRunning ? 'inject' : 'normal');
      return;
    }

    if (e.key === 'Tab' && !e.shiftKey && isRunning) {
      e.preventDefault();
      if (!value.trim() || disabled) return;
      onSend('queue');
    }
  };

  const modelList = Array.from(new Set([modelId, ...availableModels].filter(Boolean)));

  return (
    <div className="p-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
      {/* Queued / Steering pills */}
      {queuedItems.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {queuedItems.map((item) => (
            <span
              key={item.id}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] max-w-full"
            >
              <span
                className={
                  item.mode === 'inject' ? 'text-[var(--accent)]' : 'text-[var(--status-warn)]'
                }
              >
                {item.mode === 'inject' ? '⚡注入' : '⏳队列'}
              </span>
              <span className="truncate max-w-[240px]">{item.content}</span>
              <button
                type="button"
                onClick={() => onCancelQueued(item.id)}
                title="取消此队列指令"
                className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Running status steering bar */}
      {isRunning && (
        <div className="mb-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-[var(--accent)]">
            <Zap className="w-3.5 h-3.5 shrink-0 animate-pulse" />
            <span className="truncate">
              正在执行中：<strong>Enter</strong> 立即温和注入转向 · <strong>Tab</strong> 排入下轮队列
            </span>
          </div>
          <button
            type="button"
            onClick={onAbort}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)] text-[var(--status-danger)] hover:bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[11px] shrink-0 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>中止</span>
          </button>
        </div>
      )}

      <div
        className={`rounded-[var(--radius-md)] border bg-[var(--bg-canvas)] transition-colors ${
          isRunning
            ? 'border-[var(--accent)]'
            : 'border-[var(--border-subtle)] focus-within:border-[var(--accent)]'
        }`}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={3}
          disabled={disabled}
          placeholder={
            isRunning
              ? '运行中随时补充指令：Enter 立即注入本轮 / Tab 排入下轮队列...'
              : '输入指令或问题（Enter 发送 · Shift+Enter 换行 · 支持代码与架构任务）...'
          }
          className="w-full px-3 py-2 text-sm bg-transparent text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none resize-none"
        />

        {/* Bottom action bar */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-[var(--border-subtle)] text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={cyclePermission}
              title="点击切换权限边界 (readonly / workspace / auto)"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] cursor-pointer ${
                permissionMode === 'auto'
                  ? 'text-[var(--status-warn)]'
                  : permissionMode === 'readonly'
                    ? 'text-[var(--status-ok)]'
                    : 'text-[var(--fg-primary)]'
              }`}
            >
              <Shield className="w-3 h-3" />
              <span>{PERMISSION_LABELS[permissionMode]}</span>
            </button>

            <select
              value={modelId}
              onChange={(e) => onChangeModel(e.target.value)}
              aria-label="选择当前对话模型"
              className="max-w-[170px] px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
            >
              {modelList.length === 0 ? (
                <option value="">默认路由模型</option>
              ) : (
                modelList.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={onTogglePii}
              title="发送云端前本地可逆脱敏 API Key / 手机号 / 邮箱"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border cursor-pointer ${
                piiRedaction
                  ? 'border-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_12%,transparent)] text-[var(--status-ok)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
              }`}
            >
              <ShieldAlert className="w-3 h-3" />
              <span>PII {piiRedaction ? '开' : '关'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onForkLatest}
              title="从当前叶节点分叉 (Ctrl+Shift+F)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer"
            >
              <GitFork className="w-3 h-3 text-[var(--status-ok)]" />
              <span className="hidden min-[740px]:inline">/fork</span>
            </button>

            <button
              type="button"
              onClick={onOpenHandoff}
              title="Amp 结构化可编辑交接 (Ctrl+Shift+H)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer"
            >
              <Handshake className="w-3 h-3 text-[var(--status-info)]" />
              <span className="hidden min-[740px]:inline">Handoff</span>
            </button>

            <button
              type="button"
              onClick={onProposePlan}
              title="先生成可批注执行计划 (Plan-before-edit)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)] text-[var(--fg-primary)] cursor-pointer"
            >
              <ClipboardList className="w-3 h-3 text-[var(--status-warn)]" />
              <span className="hidden min-[740px]:inline">Plan</span>
            </button>

            {isRunning && (
              <button
                type="button"
                disabled={!value.trim() || disabled}
                onClick={() => onSend('queue')}
                title="Tab 排入下轮队列"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)] text-[var(--status-warn)] disabled:opacity-40 cursor-pointer"
              >
                <span>排队</span>
              </button>
            )}

            <button
              type="button"
              disabled={!value.trim() || disabled}
              onClick={() => onSend(isRunning ? 'inject' : 'normal')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-40 hover:opacity-90 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              <span>{isRunning ? '注入 ↵' : '发送 ↵'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
