import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Clock,
  EyeOff,
  FileCode2,
  GitFork,
  Image as ImageIcon,
  ListChecks,
  Paperclip,
  Shield,
  Split,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  AttachmentInput,
  PermissionMode,
  QueuedMessage,
  SendMode,
} from '../../../src/types';
import { useI18n } from '../lib/i18n';

export interface DualComposerProps {
  value: string;
  onChange: (next: string) => void;
  attachments: AttachmentInput[];
  onChangeAttachments: (next: AttachmentInput[]) => void;
  isRunning: boolean;
  permissionMode: PermissionMode;
  onChangePermissionMode: (next: PermissionMode) => void;
  modelId: string;
  availableModels: string[];
  onChangeModel: (modelId: string) => void;
  piiRedaction: boolean;
  onTogglePii: () => void;
  queuedItems: QueuedMessage[];
  onCancelQueued: (itemId: string) => void;
  onSend: (mode: SendMode, explicitText?: string) => void;
  onAbort: () => void;
  onForkLatest: () => void;
  onOpenHandoff: () => void;
  onProposePlan: () => void;
  disabled?: boolean;
}

interface SlashCommandItem {
  command: string;
  desc: string;
  fillText?: string;
}

async function readFileAsAttachment(file: File): Promise<AttachmentInput> {
  const mimeType = file.type || 'application/octet-stream';
  if (mimeType.startsWith('image/')) {
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    return {
      name: file.name || 'image.png',
      mimeType,
      size: file.size,
      dataUrl: dataUrl || undefined,
    };
  }
  const textContent = file.size <= 256 * 1024 ? await file.text().catch(() => '') : '';
  return {
    name: file.name || 'file.txt',
    mimeType,
    size: file.size,
    textContent: textContent || undefined,
  };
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
  const { locale, t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [dragging, setDragging] = useState(false);

  const slashCommands = useMemo<SlashCommandItem[]>(
    () => [
      { command: '/plan', desc: t.composer.slashPlanDesc, fillText: '/plan ' },
      { command: '/fork', desc: t.composer.slashForkDesc, fillText: '/fork ' },
      { command: '/review', desc: t.composer.slashReviewDesc },
      { command: '/handoff', desc: t.composer.slashHandoffDesc },
      { command: '/arena', desc: t.composer.slashArenaDesc },
      { command: '/reload', desc: t.composer.slashReloadDesc },
      { command: '/clear', desc: t.composer.slashClearDesc },
      { command: '/help', desc: t.composer.slashHelpDesc },
    ],
    [t],
  );

  const permissionLabels: Record<PermissionMode, string> = {
    readonly: t.composer.scopeReadonly,
    workspace: t.composer.scopeWorkspace,
    auto: t.composer.scopeAuto,
  };

  const slashSuggestions = useMemo(() => {
    if (slashDismissed) return [];
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes('\n') || trimmed.includes(' ')) {
      return [];
    }
    const q = trimmed.toLowerCase();
    return slashCommands.filter((item) => item.command.startsWith(q));
  }, [value, slashDismissed, slashCommands]);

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

  const handleAttachFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 8);
    const loaded = await Promise.all(files.map((f) => readFileAsAttachment(f)));
    onChangeAttachments([...attachments, ...loaded]);
  };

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
        applySlashCommand(slashSuggestions[slashIdx] ?? slashSuggestions[0]);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        const picked = slashSuggestions[slashIdx] ?? slashSuggestions[0];
        if (picked && picked.command !== value.trim()) {
          e.preventDefault();
          applySlashCommand(picked);
          return;
        }
      }
    }

    if (e.key === 'Tab' && !e.shiftKey && isRunning) {
      e.preventDefault();
      if (canSend) onSend('queue');
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!canSend) return;
      onSend(isRunning ? 'inject' : 'normal');
    }
  };

  const modelList = useMemo(() => {
    const merged = [...availableModels];
    if (modelId && !merged.includes(modelId)) merged.unshift(modelId);
    return Array.from(new Set(merged.filter(Boolean)));
  }, [availableModels, modelId]);

  return (
    <div
      className="relative px-4 pt-2 pb-3 bg-[var(--bg-canvas)]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void handleAttachFiles(e.dataTransfer.files);
      }}
    >
      {/* Slash Command Auto-Complete */}
      {slashSuggestions.length > 0 && (
        <div
          role="listbox"
          aria-label={t.composer.slashListLabel}
          className="mb-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] overflow-hidden"
        >
          {slashSuggestions.map((item, idx) => (
            <button
              key={item.command}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applySlashCommand(item);
              }}
              className={`w-full px-3.5 py-2 flex items-center justify-between text-xs text-left cursor-pointer transition-colors ${
                idx === slashIdx
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
              }`}
            >
              <span className="omni-mono font-semibold">{item.command}</span>
              <span className="text-[var(--fg-muted)] truncate ml-3">{item.desc}</span>
            </button>
          ))}
        </div>
      )}

      {/* Attachments Strip */}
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
                <FileCode2
                  className="w-3.5 h-3.5 text-[var(--status-info)] shrink-0"
                  strokeWidth={1.5}
                />
              )}
              <span className="truncate max-w-[160px] omni-mono">{att.name}</span>
              <span className="text-[10px] text-[var(--fg-muted)] tabular-nums">
                {Math.max(1, Math.round(att.size / 1024))}KB
              </span>
              <button
                type="button"
                aria-label={`${t.common.delete} ${att.name}`}
                onClick={() => onChangeAttachments(attachments.filter((_, i) => i !== idx))}
                className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Queued / Steering Pills */}
      {queuedItems.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5" aria-label={t.composer.queuedListLabel}>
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
                <span>{item.mode === 'inject' ? t.composer.steer : t.composer.queuedBadge}</span>
              </span>
              <span className="truncate max-w-[240px]">{item.content}</span>
              <button
                type="button"
                onClick={() => onCancelQueued(item.id)}
                title={t.common.cancel}
                aria-label={t.common.cancel}
                className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Running Status Steering Bar */}
      {isRunning && (
        <div className="mb-2 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-[var(--accent)]">
            <Zap className="w-3.5 h-3.5 shrink-0 animate-pulse" strokeWidth={1.5} />
            <span className="truncate">{t.composer.runningHint}</span>
          </div>
          <button
            type="button"
            onClick={onAbort}
            title={t.composer.stopTitle}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/50 text-[var(--status-danger)] hover:bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] text-[11px] shrink-0 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" strokeWidth={1.5} />
            <span>{t.composer.stopTitle}</span>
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
          onPaste={(e) => {
            if (e.clipboardData.files && e.clipboardData.files.length > 0) {
              void handleAttachFiles(e.clipboardData.files);
            }
          }}
          rows={3}
          disabled={disabled}
          placeholder={isRunning ? t.composer.placeholderRunning : t.composer.placeholderIdle}
          className="w-full px-4 pt-3 pb-2 text-[14px] bg-transparent text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none resize-none leading-relaxed"
        />

        {/* Bottom Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-2 border-t border-[var(--border-subtle)] text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={cyclePermission}
              title={permissionLabels[permissionMode]}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${
                permissionMode === 'auto'
                  ? 'text-[var(--status-warn)]'
                  : permissionMode === 'readonly'
                    ? 'text-[var(--status-ok)]'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <Shield className="w-3 h-3" strokeWidth={1.5} />
              <span>{permissionLabels[permissionMode]}</span>
            </button>

            <select
              value={modelId}
              onChange={(e) => onChangeModel(e.target.value)}
              aria-label={t.composer.modelSelectLabel}
              className="max-w-[170px] px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
            >
              {modelList.length === 0 ? (
                <option value="">{t.composer.noModelOption}</option>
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
              title={piiRedaction ? t.composer.privacyOnTitle : t.composer.privacyOffTitle}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border cursor-pointer transition-colors ${
                piiRedaction
                  ? 'border-[var(--status-ok)]/50 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              <EyeOff className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.composer.privacyMask}</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={t.composer.attachTitle}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer transition-colors"
            >
              <Paperclip className="w-3 h-3" strokeWidth={1.5} />
              <span>{t.composer.attach}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            <button
              type="button"
              onClick={onForkLatest}
              title={t.composer.branchTitle}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer transition-colors"
            >
              <GitFork className="w-3 h-3" strokeWidth={1.5} />
              <span className="max-[520px]:hidden">{t.composer.branch}</span>
            </button>

            <button
              type="button"
              onClick={onOpenHandoff}
              title={t.composer.handoffTitle}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer transition-colors"
            >
              <Split className="w-3 h-3" strokeWidth={1.5} />
              <span className="max-[520px]:hidden">{t.composer.handoff}</span>
            </button>

            <button
              type="button"
              onClick={onProposePlan}
              disabled={disabled || isRunning}
              title={t.composer.planTitle}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] disabled:opacity-40 cursor-pointer transition-colors"
            >
              <ListChecks className="w-3 h-3" strokeWidth={1.5} />
              <span className="max-[520px]:hidden">{t.composer.plan}</span>
            </button>

            {isRunning && (
              <button
                type="button"
                disabled={!canSend}
                onClick={() => onSend('queue')}
                title={t.composer.queueTitle}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/50 text-[var(--status-warn)] bg-[var(--bg-canvas)] hover:bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] disabled:opacity-40 cursor-pointer"
              >
                <Clock className="w-3 h-3" strokeWidth={1.5} />
                <span>{t.composer.queue}</span>
              </button>
            )}

            <button
              type="button"
              disabled={!canSend}
              onClick={() => onSend(isRunning ? 'inject' : 'normal')}
              aria-label={isRunning ? t.composer.steer : t.composer.send}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--bg-canvas)] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer transition-opacity"
            >
              <ArrowUp className="w-3.5 h-3.5" strokeWidth={1.8} />
              <span>
                {isRunning
                  ? t.composer.steer
                  : locale === 'en'
                    ? t.composer.send
                    : t.composer.send}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
