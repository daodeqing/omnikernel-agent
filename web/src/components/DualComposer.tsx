import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Clock,
  EyeOff,
  FileCode2,
  GitFork,
  Image as ImageIcon,
  ListChecks,
  MoreHorizontal,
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
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

export interface DualComposerProps {
  sessionId?: string;
  compact?: boolean;
  value: string;
  onChange: (next: string) => void;
  attachments: AttachmentInput[];
  onChangeAttachments: (next: AttachmentInput[]) => void;
  mentionedFiles?: string[];
  onChangeMentionedFiles?: (next: string[]) => void;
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

interface AtMentionMatch {
  start: number;
  end: number;
  query: string;
}

function extractAtMention(text: string, cursorPos: number | null): AtMentionMatch | null {
  const pos = cursorPos === null ? text.length : cursorPos;
  const before = text.slice(0, pos);
  if (before.trimStart().startsWith('/')) return null;
  const match = /(?:^|[\s\n])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = before.lastIndexOf('@');
  if (start < 0) return null;
  return { start, end: pos, query };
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
  sessionId,
  compact = false,
  value,
  onChange,
  attachments,
  onChangeAttachments,
  mentionedFiles = [],
  onChangeMentionedFiles,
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
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [atDismissed, setAtDismissed] = useState(false);
  const [atIdx, setAtIdx] = useState(0);
  const [cursorPos, setCursorPos] = useState<number | null>(null);
  const [atResults, setAtResults] = useState<Array<{ path: string; name: string }>>([]);
  const [dragging, setDragging] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const slashCommands = useMemo<SlashCommandItem[]>(
    () => [
      { command: '/plan', desc: t.composer.slashPlanDesc, fillText: '/plan ' },
      { command: '/fork', desc: t.composer.slashForkDesc, fillText: '/fork ' },
      { command: '/review', desc: t.composer.slashReviewDesc },
      { command: '/compact', desc: t.composer.slashCompactDesc },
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

  const activeAtMention = useMemo(() => {
    if (atDismissed || slashSuggestions.length > 0) return null;
    return extractAtMention(value, cursorPos);
  }, [value, cursorPos, atDismissed, slashSuggestions.length]);

  useEffect(() => {
    if (!sessionId || !activeAtMention) {
      setAtResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .searchWorkspaceFiles(sessionId, activeAtMention.query, 8)
        .then((res) => {
          if (!cancelled) {
            setAtResults(res.files || []);
            setAtIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setAtResults([]);
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, activeAtMention]);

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

  const applyAtFile = (filePath: string) => {
    if (!activeAtMention) return;
    const prefix = value.slice(0, activeAtMention.start);
    const suffix = value.slice(activeAtMention.end);
    if (onChangeMentionedFiles) {
      if (!mentionedFiles.includes(filePath)) {
        onChangeMentionedFiles([...mentionedFiles, filePath]);
      }
      const nextValue = `${prefix}${suffix.replace(/^\s+/, '')}`;
      const nextCursor = prefix.length;
      onChange(nextValue);
      setAtResults([]);
      setAtDismissed(true);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
        setCursorPos(nextCursor);
      }, 0);
      return;
    }
    const insertion = `@${filePath} `;
    const nextValue = `${prefix}${insertion}${suffix}`;
    const nextCursor = prefix.length + insertion.length;
    onChange(nextValue);
    setAtResults([]);
    setAtDismissed(true);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
      setCursorPos(nextCursor);
    }, 0);
  };

  const canSend =
    (value.trim().length > 0 || attachments.length > 0 || mentionedFiles.length > 0) && !disabled;

  const handleAttachFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 8);
    const loaded = await Promise.all(files.map((f) => readFileAsAttachment(f)));
    onChangeAttachments([...attachments, ...loaded]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (atResults.length > 0 && activeAtMention) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAtIdx((i) => (i + 1) % atResults.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAtIdx((i) => (i - 1 + atResults.length) % atResults.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAtDismissed(true);
        setAtResults([]);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        const picked = atResults[atIdx] ?? atResults[0];
        if (picked) {
          e.preventDefault();
          applyAtFile(picked.path);
          return;
        }
      }
    }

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
      className={`relative ${compact ? 'px-2.5 py-2' : 'px-4 pt-2.5 pb-3'} border-t border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]`}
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
      {/* @file Fuzzy Autocomplete */}
      {activeAtMention && atResults.length > 0 && (
        <div
          role="listbox"
          data-testid="at-file-listbox"
          aria-label="@file suggestions"
          className="mb-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)] overflow-hidden"
        >
          {atResults.map((file, idx) => (
            <button
              key={file.path}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyAtFile(file.path);
              }}
              className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-left cursor-pointer transition-colors ${
                idx === atIdx
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-80" strokeWidth={1.5} />
                <span className="omni-mono truncate">{file.path}</span>
              </span>
              <span className="text-[10px] text-[var(--fg-muted)] shrink-0">{file.name}</span>
            </button>
          ))}
        </div>
      )}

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

      {/* Context File Chips & Attachments Strip */}
      {(mentionedFiles.length > 0 || attachments.length > 0) && (
        <div className="mb-2 flex flex-wrap gap-1.5" data-testid="composer-context-chips">
          {mentionedFiles.map((filePath) => (
            <span
              key={`mention-${filePath}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-md)] text-[11px] border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--fg-primary)] max-w-full"
            >
              <FileCode2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
              <span className="truncate max-w-[200px] omni-mono">@{filePath}</span>
              {onChangeMentionedFiles && (
                <button
                  type="button"
                  aria-label={`${t.common.delete} ${filePath}`}
                  onClick={() =>
                    onChangeMentionedFiles(mentionedFiles.filter((item) => item !== filePath))
                  }
                  className="text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                >
                  <X className="w-3 h-3" strokeWidth={1.5} />
                </button>
              )}
            </span>
          ))}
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
            setAtDismissed(false);
            setSlashIdx(0);
            setCursorPos(e.target.selectionStart);
            onChange(e.target.value);
          }}
          onClick={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart)}
          onKeyUp={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart)}
          onKeyDown={handleKeyDown}
          onPaste={(e) => {
            if (e.clipboardData.files && e.clipboardData.files.length > 0) {
              void handleAttachFiles(e.clipboardData.files);
            }
          }}
          rows={compact ? 2 : 3}
          disabled={disabled}
          placeholder={isRunning ? t.composer.placeholderRunning : t.composer.placeholderIdle}
          className={`w-full ${
            compact ? 'px-3 pt-2 pb-1.5 text-[13px]' : 'px-4 pt-3 pb-2 text-[14px]'
          } bg-transparent text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none resize-none leading-relaxed`}
        />

        {/* Bottom Action Bar */}
        {compact ? (
          <div
            data-testid="composer-toolbar"
            data-compact="true"
            className="flex flex-nowrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-[var(--border-subtle)] text-[11px]"
          >
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t.composer.attachTitle}
                aria-label={t.composer.attachTitle}
                className="inline-flex items-center justify-center p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] shrink-0 cursor-pointer transition-colors"
              >
                <Paperclip className="w-3 h-3" strokeWidth={1.5} />
              </button>

              <select
                value={modelId}
                onChange={(e) => onChangeModel(e.target.value)}
                aria-label={t.composer.modelSelectLabel}
                className="min-w-0 flex-1 max-w-[160px] px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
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
            </div>

            <button
              type="button"
              disabled={!canSend}
              onClick={() => onSend(isRunning ? 'inject' : 'normal')}
              aria-label={isRunning ? t.composer.steer : t.composer.send}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap transition-opacity"
            >
              <ArrowUp className="w-3 h-3" strokeWidth={1.8} />
              <span>{isRunning ? t.composer.steer : t.composer.send}</span>
            </button>
          </div>
        ) : (
          <div
            data-testid="composer-toolbar"
            className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-t border-[var(--border-subtle)] text-[11px]"
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={cyclePermission}
                title={permissionLabels[permissionMode]}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  permissionMode === 'auto'
                    ? 'text-[var(--status-warn)]'
                    : permissionMode === 'readonly'
                      ? 'text-[var(--status-ok)]'
                      : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <Shield className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span>{permissionLabels[permissionMode]}</span>
              </button>

              <select
                value={modelId}
                onChange={(e) => onChangeModel(e.target.value)}
                aria-label={t.composer.modelSelectLabel}
                title={modelId || t.composer.noModelOption}
                className="min-w-[140px] max-w-[260px] flex-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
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
            </div>

            <div className="flex items-center gap-1 shrink-0 ml-auto relative">
              <button
                type="button"
                onClick={onTogglePii}
                title={piiRedaction ? t.composer.privacyOnTitle : t.composer.privacyOffTitle}
                aria-label={t.composer.privacyMask}
                className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  piiRedaction
                    ? 'border-[var(--status-ok)]/50 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t.composer.attachTitle}
                aria-label={t.composer.attach}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Paperclip className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  title={`${t.composer.branch} / ${t.composer.handoff} / ${t.composer.plan}`}
                  aria-label="More actions"
                  aria-expanded={moreMenuOpen}
                  data-testid="composer-more-btn"
                  className={`inline-flex items-center justify-center px-1.5 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    moreMenuOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                  }`}
                >
                  <MoreHorizontal className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                </button>

                {moreMenuOpen && (
                  <div className="absolute right-0 bottom-full mb-1.5 w-44 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-lg py-1 z-30">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onForkLatest();
                      }}
                      className="w-full px-3 py-1.5 text-left text-[11px] flex items-center gap-2 text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <GitFork className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                      <span>{t.composer.branch}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenHandoff();
                      }}
                      className="w-full px-3 py-1.5 text-left text-[11px] flex items-center gap-2 text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Split className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                      <span>{t.composer.handoff}</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled || isRunning}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onProposePlan();
                      }}
                      className="w-full px-3 py-1.5 text-left text-[11px] flex items-center gap-2 text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                    >
                      <ListChecks className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
                      <span>{t.composer.plan}</span>
                    </button>
                  </div>
                )}
              </div>

              {isRunning && (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => onSend('queue')}
                  title={t.composer.queueTitle}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/50 text-[var(--status-warn)] bg-[var(--bg-canvas)] hover:bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Clock className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                  <span>{t.composer.queue}</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canSend}
                onClick={() => onSend(isRunning ? 'inject' : 'normal')}
                aria-label={isRunning ? t.composer.steer : t.composer.send}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 whitespace-nowrap shrink-0 cursor-pointer transition-opacity"
              >
                <ArrowUp className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                <span>{isRunning ? t.composer.steer : t.composer.send}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
