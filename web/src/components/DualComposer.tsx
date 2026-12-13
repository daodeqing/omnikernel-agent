import React, { useMemo, useRef, useState } from 'react';
import {
  ClipboardList,
  Clock,
  CornerDownLeft,
  FileCode2,
  GitFork,
  Handshake,
  Image as ImageIcon,
  Paperclip,
  Send,
  Shield,
  ShieldAlert,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type { AttachmentInput, PermissionMode, QueuedMessage, SendMode } from '../../../src/types';

export interface DualComposerProps {
  value: string;
  onChange: (val: string) => void;
  attachments: AttachmentInput[];
  onChangeAttachments: (next: AttachmentInput[]) => void;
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
  readonly: '只读',
  workspace: '工作区',
  auto: '自动',
};

interface SlashCommandItem {
  command: string;
  desc: string;
  fillText?: string;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { command: '/plan', desc: '先生成可逐行批注的执行计划 (Plan-before-edit)', fillText: '/plan ' },
  { command: '/fork', desc: '从当前叶节点开辟平行分叉 (/fork)', fillText: '/fork ' },
  { command: '/review', desc: '召唤异构模型交叉审查当前 Diff', fillText: '/review' },
  { command: '/handoff', desc: '打开 Amp 可编辑结构化交接弹窗', fillText: '/handoff' },
  { command: '/arena', desc: '打开 2-4 模型同屏盲测竞技场', fillText: '/arena' },
  { command: '/reload', desc: '热重载进程内 TS 扩展（免重启）', fillText: '/reload' },
  { command: '/clear', desc: '从根重启一条洁净对话支路（保留历史分支）', fillText: '/clear' },
  { command: '/help', desc: '在会话中展示斜杠命令帮助', fillText: '/help' },
];

async function readFilesToAttachments(files: FileList | File[]): Promise<AttachmentInput[]> {
  const list = Array.from(files).slice(0, 6);
  const results: AttachmentInput[] = [];
  for (const file of list) {
    if (file.size > 4 * 1024 * 1024) continue;
    const mimeType = file.type || 'text/plain';
    if (mimeType.startsWith('image/')) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      });
      if (dataUrl) {
        results.push({ name: file.name, mimeType, size: file.size, dataUrl });
      }
    } else {
      const textContent = await file.text().catch(() => '');
      results.push({
        name: file.name,
        mimeType,
        size: file.size,
        textContent: textContent.slice(0, 24000),
      });
    }
  }
  return results;
}

export const DualComposer: React.FC<DualComposerProps> = ({
  value,
  onChange,
  attachments,
  onChangeAttachments,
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [dragging, setDragging] = useState(false);

  const slashSuggestions = useMemo(() => {
    if (slashDismissed) return [];
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes('\n') || trimmed.includes(' ')) {
      return [];
    }
    const q = trimmed.toLowerCase();
    return SLASH_COMMANDS.filter((item) => item.command.startsWith(q));
  }, [value, slashDismissed]);

  const cyclePermission = () => {
    const order: PermissionMode[] = ['readonly', 'workspace', 'auto'];
    const idx = order.indexOf(permissionMode);
    onChangePermissionMode(order[(idx + 1) % order.length]);
  };

  const applySlashCommand = (item: SlashCommandItem) => {
    const next = item.fillText ?? item.command;
    onChange(next);
    setSlashDismissed(true);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !disabled;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (slashSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIdx((i) => (i + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIdx((i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const picked = slashSuggestions[slashIdx % slashSuggestions.length];
        if (picked) applySlashCommand(picked);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        const picked = slashSuggestions[slashIdx % slashSuggestions.length];
        if (picked && picked.command !== value.trim()) {
          e.preventDefault();
          applySlashCommand(picked);
          return;
        }
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!canSend) return;
      onSend(isRunning ? 'inject' : 'normal');
      return;
    }

    if (e.key === 'Tab' && !e.shiftKey && isRunning) {
      e.preventDefault();
      if (!canSend) return;
      onSend('queue');
    }
  };

  const handleAttachFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const loaded = await readFilesToAttachments(files);
    if (loaded.length > 0) {
      onChangeAttachments([...attachments, ...loaded].slice(0, 6));
    }
  };

  const modelList = Array.from(new Set([modelId, ...availableModels].filter(Boolean)));

  return (
    <div
      className="relative w-full max-w-[780px] mx-auto px-4 pb-4 pt-1.5 shrink-0"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setDragging(false);
        await handleAttachFiles(e.dataTransfer.files);
      }}
    >
      {/* Slash Command Autocomplete Popup */}
      {slashSuggestions.length > 0 && (
        <div
          role="listbox"
          aria-label="斜杠命令补全"
          className="absolute left-4 right-4 bottom-full mb-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] p-1.5 z-30 max-h-56 overflow-y-auto"
        >
          {slashSuggestions.map((item, idx) => {
            const active = idx === slashIdx % slashSuggestions.length;
            return (
              <button
                key={item.command}
                type="button"
                onMouseEnter={() => setSlashIdx(idx)}
                onClick={() => applySlashCommand(item)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-sm)] text-xs text-left cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--fg-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="omni-mono font-semibold shrink-0">{item.command}</span>
                <span className="text-[11px] text-[var(--fg-muted)] truncate">{item.desc}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Attachments preview chips */}
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {attachments.map((att, idx) => (
            <span
              key={`${att.name}-${idx}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-md)] text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] max-w-full"
            >
              {att.dataUrl ? (
                <img
                  src={att.dataUrl}
                  alt={att.name}
                  className="w-4 h-4 rounded-[3px] object-cover shrink-0"
                />
              ) : att.mimeType.startsWith('image/') ? (
                <ImageIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              ) : (
                <FileCode2 className="w-3.5 h-3.5 text-[var(--status-info)] shrink-0" strokeWidth={1.5} />
              )}
              <span className="truncate max-w-[160px] omni-mono">{att.name}</span>
              <span className="text-[10px] text-[var(--fg-muted)] tabular-nums">
                {Math.max(1, Math.round(att.size / 1024))}KB
              </span>
              <button
                type="button"
                aria-label={`移除附件 ${att.name}`}
                onClick={() => onChangeAttachments(attachments.filter((_, i) => i !== idx))}
                className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Queued / Steering pills */}
      {queuedItems.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {queuedItems.map((item) => (
            <span
              key={item.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] max-w-full"
            >
              <span
                className={`inline-flex items-center gap-1 ${
                  item.mode === 'inject' ? 'text-[var(--accent)]' : 'text-[var(--status-warn)]'
                }`}
              >
                {item.mode === 'inject' ? (
                  <Zap className="w-3 h-3" strokeWidth={1.5} />
                ) : (
                  <Clock className="w-3 h-3" strokeWidth={1.5} />
                )}
                <span>{item.mode === 'inject' ? '注入' : '队列'}</span>
              </span>
              <span className="truncate max-w-[240px]">{item.content}</span>
              <button
                type="button"
                onClick={() => onCancelQueued(item.id)}
                title="取消此队列指令"
                aria-label="取消此队列指令"
                className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Running status steering bar */}
      {isRunning && (
        <div className="mb-2 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-[var(--accent)]">
            <Zap className="w-3.5 h-3.5 shrink-0 animate-pulse" strokeWidth={1.5} />
            <span className="truncate">
              正在执行中：<strong>Enter</strong> 立即温和注入转向 · <strong>Tab</strong> 排入下轮队列
            </span>
          </div>
          <button
            type="button"
            onClick={onAbort}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/50 text-[var(--status-danger)] hover:bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[11px] shrink-0 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" strokeWidth={1.5} />
            <span>中止</span>
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleAttachFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div
        className={`rounded-2xl border bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] transition-colors ${
          dragging || isRunning
            ? 'border-[var(--accent)]'
            : 'border-[var(--border-subtle)] focus-within:border-[var(--accent)]/60'
        }`}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            setSlashDismissed(false);
            setSlashIdx(0);
            onChange(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          rows={3}
          disabled={disabled}
          placeholder={
            isRunning
              ? '运行中随时补充指令：Enter 立即注入本轮 / Tab 排入下轮队列...'
              : '输入指令、问题或 / 唤起快捷命令（Enter 发送 · Shift+Enter 换行 · 支持拖拽附件）...'
          }
          className="w-full px-4 pt-3 pb-2 text-[14px] bg-transparent text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none resize-none leading-relaxed"
        />

        {/* Bottom action bar */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-2 border-t border-[var(--border-subtle)] text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={cyclePermission}
              title={`权限边界: ${permissionMode} (点击切换)`}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${
                permissionMode === 'auto'
                  ? 'text-[var(--status-warn)]'
                  : permissionMode === 'readonly'
                    ? 'text-[var(--status-ok)]'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <Shield className="w-3 h-3" strokeWidth={1.5} />
              <span>{PERMISSION_LABELS[permissionMode]}</span>
            </button>

            <select
              value={modelId}
              onChange={(e) => onChangeModel(e.target.value)}
              aria-label="选择当前对话模型"
              className="max-w-[170px] px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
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
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border cursor-pointer transition-colors ${
                piiRedaction
                  ? 'border-[var(--status-ok)]/50 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <ShieldAlert className="w-3 h-3" strokeWidth={1.5} />
              <span>PII {piiRedaction ? '开' : '关'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="添加代码文件或图片附件 (支持 Vision Helper 前置识图)"
              aria-label="添加附件"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Paperclip className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span className="hidden min-[820px]:inline">附件</span>
            </button>

            <button
              type="button"
              onClick={onForkLatest}
              title="从当前叶节点分叉 (Ctrl+Shift+F)"
              aria-label="从当前叶节点分叉"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <GitFork className="w-3.5 h-3.5 text-[var(--status-ok)]" strokeWidth={1.5} />
              <span className="hidden min-[740px]:inline">/fork</span>
            </button>

            <button
              type="button"
              onClick={onOpenHandoff}
              title="Amp 结构化可编辑交接 (Ctrl+Shift+H)"
              aria-label="打开结构化交接"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Handshake className="w-3.5 h-3.5 text-[var(--status-info)]" strokeWidth={1.5} />
              <span className="hidden min-[740px]:inline">Handoff</span>
            </button>

            <button
              type="button"
              onClick={onProposePlan}
              title="先生成可批注执行计划 (Plan-before-edit)"
              aria-label="生成执行计划"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <ClipboardList className="w-3.5 h-3.5 text-[var(--status-warn)]" strokeWidth={1.5} />
              <span className="hidden min-[740px]:inline">Plan</span>
            </button>

            {isRunning && (
              <button
                type="button"
                disabled={!canSend}
                onClick={() => onSend('queue')}
                title="Tab 排入下轮队列"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/50 text-[var(--status-warn)] disabled:opacity-40 cursor-pointer"
              >
                <span>排队</span>
              </button>
            )}

            <button
              type="button"
              disabled={!canSend}
              onClick={() => onSend(isRunning ? 'inject' : 'normal')}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[var(--accent)] text-[var(--bg-canvas)] font-medium disabled:opacity-35 hover:opacity-90 transition-opacity cursor-pointer ml-0.5"
            >
              <Send className="w-3 h-3" strokeWidth={1.5} />
              <span>{isRunning ? '注入' : '发送'}</span>
              <CornerDownLeft className="w-3 h-3 opacity-80 hidden min-[640px]:inline" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
