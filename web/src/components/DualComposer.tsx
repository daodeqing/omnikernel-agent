import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  EyeOff,
  FileCode2,
  GitFork,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Shield,
  Split,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  AttachmentInput,
  SkillIndexEntry,
  DocumentRecord,
  PermissionMode,
  QueuedMessage,
  SendMode,
} from '../../../src/types';
import { api, ApiError } from '../lib/api';
import { useI18n } from '../lib/i18n';

import type { SideQuestion } from '../hooks/useSessionStream';

export interface ComposerPreferences {
  defaultModelId?: string;
  waitingForRetry: boolean;
  modifiedEnter: boolean;
  busySendMode?: 'queue' | 'inject';
  mustQueue?: boolean;
  skills: SkillIndexEntry[];
  skillsEnabled: boolean;
  skillError: string;
  openSkills: () => void;
  sideQuestion: SideQuestion | null;
  dismissSideQuestion: () => void;
}

export interface DualComposerProps extends ComposerPreferences {
  sessionId?: string;
  spaceId?: string;
  compact?: boolean;
  value: string;
  onChange: (next: string) => void;
  attachments: AttachmentInput[];
  onChangeAttachments: (next: AttachmentInput[]) => void;
  onDocumentUploaded?: (doc: DocumentRecord) => void;
  isRunning: boolean;
  permissionMode: PermissionMode;
  onChangePermissionMode: (next: PermissionMode) => void;
  modelId: string;
  availableModels: string[];
  onChangeModel: (modelId: string) => void;
  piiRedaction: boolean;
  onTogglePii: () => void;
  strictHonesty?: boolean;
  onToggleStrictHonesty?: () => void;
  voiceInputEnabled?: boolean;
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

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

async function readSmallImageInline(file: File): Promise<AttachmentInput> {
  const mimeType = file.type || 'image/png';
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
  return {
    attachmentId: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name || 'image.png',
    mimeType,
    size: file.size,
    dataUrl: dataUrl || undefined,
    uploadStage: 'ready',
    uploadProgress: 100,
  };
}

export const DualComposer: React.FC<DualComposerProps> = ({
  sessionId,
  spaceId,
  compact = false,
  defaultModelId,
  waitingForRetry,
  modifiedEnter,
  busySendMode = 'inject',
  mustQueue = false,
  skills,
  skillsEnabled,
  skillError,
  openSkills,
  sideQuestion,
  dismissSideQuestion,
  value,
  onChange,
  attachments,
  onChangeAttachments,
  onDocumentUploaded,
  isRunning,
  permissionMode,
  onChangePermissionMode,
  modelId,
  availableModels,
  onChangeModel,
  piiRedaction,
  onTogglePii,
  strictHonesty = false,
  onToggleStrictHonesty,
  voiceInputEnabled = false,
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
  const attachmentsRef = useRef<AttachmentInput[]>(attachments);
  attachmentsRef.current = attachments;
  const valueRef = useRef<string>(value);
  valueRef.current = value;
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const voiceRecRef = useRef<{ stop: () => void } | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceHoldStartRef = useRef<number>(0);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [atDismissed, setAtDismissed] = useState(false);
  const [atIdx, setAtIdx] = useState(0);
  const [cursorPos, setCursorPos] = useState<number | null>(null);
  const [atResults, setAtResults] = useState<Array<{ path: string; name: string }>>([]);
  const [dragging, setDragging] = useState(false);

  const insertDraftAtCursor = (transcript: string) => {
    const clean = transcript.trim();
    if (!clean) return;
    const el = textareaRef.current;
    const current = valueRef.current;
    const start = el ? el.selectionStart ?? current.length : current.length;
    const end = el ? el.selectionEnd ?? current.length : current.length;
    const prefix = current.slice(0, start);
    const suffix = current.slice(end);
    const spacer = prefix && !/\s$/.test(prefix) ? ' ' : '';
    const nextValue = `${prefix}${spacer}${clean}${suffix}`;
    const nextPos = prefix.length + spacer.length + clean.length;
    // Draft-only invariant: insert at cursor for editing, NEVER auto-send
    onChange(nextValue);
    window.setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextPos, nextPos);
      }
      setCursorPos(nextPos);
    }, 0);
  };

  const stopVoiceDictation = () => {
    try {
      voiceRecRef.current?.stop();
    } catch {
      // ignore
    }
    voiceRecRef.current = null;
    if (voiceStreamRef.current) {
      for (const track of voiceStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      voiceStreamRef.current = null;
    }
    setVoiceActive(false);
    void api.stopVoice().catch(() => {});
  };

  useEffect(() => {
    return () => {
      if (voiceRecRef.current || voiceStreamRef.current) {
        try {
          voiceRecRef.current?.stop();
        } catch {
          // ignore
        }
        if (voiceStreamRef.current) {
          for (const track of voiceStreamRef.current.getTracks()) {
            try {
              track.stop();
            } catch {
              // ignore
            }
          }
        }
      }
    };
  }, []);

  const startVoiceDictation = () => {
    if (!voiceInputEnabled || disabled) return;
    setVoiceError(null);
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const RecCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (RecCtor) {
      try {
        const rec = new RecCtor();
        rec.lang = locale === 'en' ? 'en-US' : 'zh-CN';
        rec.continuous = false;
        rec.interimResults = false;
        rec.onresult = (ev) => {
          const pieces: string[] = [];
          for (let i = 0; i < ev.results.length; i += 1) {
            const item = ev.results[i];
            if (item && item[0]?.transcript) {
              pieces.push(item[0].transcript);
            }
          }
          insertDraftAtCursor(pieces.join(' '));
        };
        rec.onerror = (ev) => {
          setVoiceError(ev.error || (locale === 'en' ? 'Voice input error' : '语音识别异常'));
          stopVoiceDictation();
        };
        rec.onend = () => {
          voiceRecRef.current = null;
          setVoiceActive(false);
        };
        voiceRecRef.current = rec;
        setVoiceActive(true);
        rec.start();
        return;
      } catch (err) {
        setVoiceError(err instanceof Error ? err.message : String(err));
        stopVoiceDictation();
        return;
      }
    }
    setVoiceError(
      locale === 'en'
        ? 'Browser Web Speech API unavailable; configure local whisper.cpp or STT gateway in Settings.'
        : '当前浏览器不支持 Web Speech API，请在设置中配置本地 whisper.cpp 或网关 STT。',
    );
  };

  const sideMode = /^\s*\/btw(?:\s|$)/i.test(value);
  const skillMode = /^\s*\/skill:/i.test(value);
  const keyLabel = modifiedEnter ? (/Mac/.test(navigator.platform) ? '⌘+Enter' : 'Ctrl+Enter') : 'Enter';
  const approvalHint = locale === 'en' ? 'Waiting for approval · Tab to queue' : '等待确认 · Tab 排队下条';
  const primaryMode: SendMode = !isRunning ? 'normal' : mustQueue ? 'queue' : busySendMode;
  const alternateMode = primaryMode === 'queue' ? 'inject' : 'queue';
  const sendLabel = sideMode ? (locale === 'en' ? 'Ask aside' : '侧问')
    : primaryMode === 'queue' ? t.composer.queue : isRunning ? t.composer.steer : t.composer.send;
  const busyHint = primaryMode === 'queue'
    ? keyLabel + (locale === 'en' ? ' to queue' : ' 排到下一轮') +
      (mustQueue ? '' : locale === 'en' ? ' · Alt+Enter to steer' : ' · Alt+Enter 插话')
    : t.composer.runningHint.replace('Enter', keyLabel);
  const slashList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    slashList.current?.children[slashIdx]?.scrollIntoView({ block: 'nearest' });
  }, [slashIdx]);

  const slashCommands = useMemo<SlashCommandItem[]>(
    () => [
      {
        command: '/honest',
        desc:
          locale === 'en'
            ? 'Strict honesty mode (/honest on|off|status|<question>)'
            : '严格求真即时反馈模式 (/honest on|off|status|<问题>)',
        fillText: '/honest ',
      },
      {
        command: '/strict',
        desc:
          locale === 'en'
            ? 'Alias for /honest strict honesty mode'
            : '/honest 严格求真模式别名 (/strict)',
        fillText: '/strict ',
      },
      { command: '/btw', desc: locale === 'en' ? 'Temporary question · no tools · billed normally' : '临时侧问 · 不用工具 · 正常计费', fillText: '/btw ' },
      { command: '/skill:', desc: locale === 'en' ? 'Select a trusted skill for this turn' : '选择本轮使用的可信技能' },
      { command: '/grill-me', desc: locale === 'en' ? 'Start decision interview (/grill-me)' : '发起决策访谈澄清范围 (/grill-me)', fillText: '/grill-me ' },
      { command: '/research', desc: locale === 'en' ? 'Plan cited research (/research)' : '发起有来源受控研究 (/research)', fillText: '/research ' },
      { command: '/swarm', desc: locale === 'en' ? 'Run read-only parallel subagents (/swarm)' : '启动只读并行协作子代理 (/swarm)', fillText: '/swarm ' },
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
    [t, locale],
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
    if (q.startsWith('/skill:')) {
      if (!skillsEnabled) return [];
      const prefix = q.slice(7);
      return skills.filter((skill) => skill.trustStatus === 'trusted' &&
        (skill.name.startsWith(prefix) || skill.skillKey.startsWith(prefix))).map((skill) => {
        const ambiguous = skills.some((other) => other.name === skill.name && other.skillKey !== skill.skillKey);
        const command = '/skill:' + (ambiguous ? skill.skillKey : skill.name);
        return { command, desc: skill.description, fillText: command + ' ' };
      });
    }
    return slashCommands.filter((item) => item.command.startsWith(q) && (skillsEnabled || item.command !== '/skill:'));
  }, [value, slashDismissed, slashCommands, skills, skillsEnabled]);

  const activeAtMention = useMemo(() => {
    if (sideMode || atDismissed || slashSuggestions.length > 0) return null;
    return extractAtMention(value, cursorPos);
  }, [value, cursorPos, atDismissed, slashSuggestions.length, sideMode]);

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
    setSlashDismissed(next !== '/skill:');
    setSlashIdx(0);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const applyAtFile = (filePath: string) => {
    if (!activeAtMention) return;
    const prefix = value.slice(0, activeAtMention.start);
    const suffix = value.slice(activeAtMention.end);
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

  const hasUploadingAttachment = attachments.some(
    (a) => a.uploadStage === 'uploading' || a.uploadStage === 'parsing',
  );
  const canSend =
    (value.trim().length > 0 || attachments.some((a) => a.uploadStage !== 'error')) &&
    (sideMode ? !(sideQuestion && !sideQuestion.answer && !sideQuestion.error) : !hasUploadingAttachment) &&
    !disabled;

  const patchAttachmentById = (
    localId: string,
    patch: Partial<AttachmentInput>,
  ) => {
    const next = attachmentsRef.current.map((item) =>
      item.attachmentId === localId ? { ...item, ...patch } : item,
    );
    attachmentsRef.current = next;
    onChangeAttachments(next);
  };

  const removeAttachmentAt = (idx: number) => {
    const target = attachmentsRef.current[idx];
    if (target?.attachmentId) {
      const ctrl = uploadControllersRef.current.get(target.attachmentId);
      if (ctrl) {
        ctrl.abort();
        uploadControllersRef.current.delete(target.attachmentId);
      }
      if (target.uploadId && target.uploadStage === 'uploading') {
        void api.cancelUpload(target.uploadId, spaceId).catch(() => {});
      }
    }
    const next = attachmentsRef.current.filter((_, i) => i !== idx);
    attachmentsRef.current = next;
    onChangeAttachments(next);
  };

  const handleAttachFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 8);

    for (const file of files) {
      const mimeType = file.type || 'application/octet-stream';
      // Small images stay inline as dataUrl for instant visual preview
      if (mimeType.startsWith('image/') && file.size <= 2 * 1024 * 1024) {
        const imgAtt = await readSmallImageInline(file);
        const next = [...attachmentsRef.current, imgAtt];
        attachmentsRef.current = next;
        onChangeAttachments(next);
        continue;
      }

      const localId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const pendingAtt: AttachmentInput = {
        attachmentId: localId,
        name: file.name || 'file.bin',
        mimeType,
        size: file.size,
        uploadStage: 'uploading',
        uploadProgress: 0,
      };
      const added = [...attachmentsRef.current, pendingAtt];
      attachmentsRef.current = added;
      onChangeAttachments(added);

      const ctrl = new AbortController();
      uploadControllersRef.current.set(localId, ctrl);

      void api
        .uploadFileResumable(file, {
          spaceId,
          sessionId,
          signal: ctrl.signal,
          onProgress: (st) => {
            patchAttachmentById(localId, {
              uploadId: st.uploadId,
              uploadStage: st.stage,
              uploadProgress: st.progress,
            });
          },
        })
        .then((res) => {
          uploadControllersRef.current.delete(localId);
          patchAttachmentById(localId, {
            uploadId: res.upload.upload_id,
            documentId: res.document.document_id,
            versionId: res.version.version_id,
            status: res.document.status,
            detectedFormat: res.document.detected_format,
            uploadStage: 'ready',
            uploadProgress: 100,
            errorMessage:
              res.document.status === 'ready' ? undefined : res.document.status_detail || undefined,
          });
          onDocumentUploaded?.(res.document);
        })
        .catch(async (err) => {
          uploadControllersRef.current.delete(localId);
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          // Graceful fallback if document_intelligence capability is explicitly disabled for small text files
          if (err instanceof ApiError && err.status === 403 && file.size <= 256 * 1024) {
            const textContent = await file.text().catch(() => '');
            if (textContent) {
              patchAttachmentById(localId, {
                textContent,
                uploadStage: 'ready',
                uploadProgress: 100,
              });
              return;
            }
          }
          patchAttachmentById(localId, {
            uploadStage: 'error',
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (isRunning && e.key === 'Enter' && e.altKey && !e.shiftKey && !sideMode && !skillMode) {
      e.preventDefault();
      if (canSend && !mustQueue) onSend(alternateMode);
      return;
    }
    if (e.key === 'Enter' && (e.shiftKey || (modifiedEnter && !e.ctrlKey && !e.metaKey))) return;
    if (e.key === 'Escape' && sideQuestion && !slashSuggestions.length && !activeAtMention) {
      e.preventDefault();
      e.stopPropagation();
      dismissSideQuestion();
      return;
    }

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

    if (e.key === 'Tab' && !e.shiftKey && isRunning && !sideMode && !skillMode) {
      e.preventDefault();
      if (canSend) onSend('queue');
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!canSend) return;
      onSend(primaryMode);
    }
  };

  const modelList = useMemo(() => {
    const merged = [...availableModels];
    if (modelId && !merged.includes(modelId)) merged.unshift(modelId);
    return Array.from(new Set(merged.filter(Boolean)));
  }, [availableModels, modelId]);

  const renderAttachmentStatus = (att: AttachmentInput) => {
    if (att.uploadStage === 'uploading') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--accent)] tabular-nums">
          <Loader2 className="w-2.5 h-2.5 animate-spin" strokeWidth={1.75} />
          <span>
            {t.composer.uploadUploading} {att.uploadProgress ?? 0}%
          </span>
        </span>
      );
    }
    if (att.uploadStage === 'parsing') {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--status-warn)]">
          <Loader2 className="w-2.5 h-2.5 animate-spin" strokeWidth={1.75} />
          <span>{t.composer.uploadParsing}</span>
        </span>
      );
    }
    if (att.uploadStage === 'error') {
      return (
        <span
          title={att.errorMessage}
          className="inline-flex items-center gap-1 text-[10px] text-[var(--status-danger)]"
        >
          <AlertCircle className="w-2.5 h-2.5" strokeWidth={1.75} />
          <span>{t.composer.uploadError}</span>
        </span>
      );
    }
    if (att.documentId) {
      if (att.status === 'parser_missing') {
        return (
          <span
            title={att.errorMessage}
            className="inline-flex items-center gap-1 text-[10px] text-[var(--status-warn)]"
          >
            <AlertCircle className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>{t.composer.uploadParserMissing}</span>
          </span>
        );
      }
      if (att.status === 'partial') {
        return (
          <span className="inline-flex items-center gap-1 text-[10px] text-[var(--status-warn)]">
            <Check className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>{t.composer.uploadPartial}</span>
          </span>
        );
      }
      if (att.status === 'encrypted' || att.status === 'corrupted' || att.status === 'unsupported') {
        return (
          <span
            title={att.errorMessage}
            className="inline-flex items-center gap-1 text-[10px] text-[var(--status-danger)]"
          >
            <AlertCircle className="w-2.5 h-2.5" strokeWidth={1.75} />
            <span>{att.status}</span>
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--status-ok)]">
          <Check className="w-2.5 h-2.5" strokeWidth={1.75} />
          <span>{t.composer.uploadReady}</span>
        </span>
      );
    }
    return null;
  };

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

      {skillMode && skillError && (
        <p role="alert" data-testid="skill-error" className="mb-2 text-xs text-[var(--status-danger)] [overflow-wrap:anywhere]">
          {skillError}
          {!isRunning && skillsEnabled && (
            <button type="button" onClick={openSkills} className="ml-2 text-[var(--accent)] underline cursor-pointer">
              {locale === 'en' ? 'Review skills' : '查看技能与信任'}
            </button>
          )}
        </p>
      )}
      {sideQuestion && (
        <section data-testid="side-question" aria-live="polite" className="mb-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-xs">
          <div className="flex items-center gap-2">
            <strong className="text-[var(--accent)] shrink-0">{locale === 'en' ? 'Aside' : '临时侧问'}</strong>
            <span className="truncate flex-1" title={sideQuestion.question}>{sideQuestion.question}</span>
            <button type="button" onClick={dismissSideQuestion} aria-label={t.common.close} className="p-1 rounded hover:bg-[var(--bg-hover)]"><X size={14} /></button>
          </div>
          <div className="mt-1 overflow-y-auto max-h-[20vh] whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed" tabIndex={0}>
            {sideQuestion.answer?.text || sideQuestion.error || (locale === 'en' ? 'Waiting for an answer…' : '正在回答…')}
          </div>
          <div className="mt-1 text-[11px] text-[var(--fg-muted)] [overflow-wrap:anywhere]">
            {sideQuestion.answer && <>{sideQuestion.answer.model} · {sideQuestion.answer.promptTokens + sideQuestion.answer.completionTokens} tokens · ${sideQuestion.answer.estimatedUsd.toFixed(6)} · </>}
            {locale === 'en' ? 'Not saved to chat' : '不写入对话'}
          </div>
        </section>
      )}
      {sideMode && <p className="mb-1.5 text-[11px] text-[var(--fg-muted)]">
        {locale === 'en' ? 'Text only · recent branch context · billed normally · no chat history' : '仅参考本分支近期文字 · 不使用附件和工具 · 正常计费 · 不写入对话'}
      </p>}

      {/* Slash Command Auto-Complete */}
      {slashSuggestions.length > 0 && (
        <div
          role="listbox"
          ref={slashList}
          aria-label={t.composer.slashListLabel}
          className="mb-2 max-h-[28vh] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-lg)]"
        >
          {slashSuggestions.map((item, idx) => (
            <button
              key={item.command}
              role="option"
              aria-selected={idx === slashIdx}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applySlashCommand(item)}
              className={`w-full px-3.5 py-2 flex items-center justify-between text-xs text-left cursor-pointer transition-colors ${
                idx === slashIdx
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
              }`}
            >
              <span className="omni-mono font-semibold truncate shrink-0 max-w-[70%]" title={item.command}>{item.command}</span>
              <span className="text-[var(--fg-muted)] truncate ml-3">{item.desc}</span>
            </button>
          ))}
        </div>
      )}

      {/* Attachments Strip */}
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5" data-testid="composer-attachments-strip">
          {attachments.map((att, idx) => (
            <span
              key={att.attachmentId ?? `${att.name}-${idx}`}
              data-testid="attachment-chip"
              data-upload-stage={att.uploadStage || 'ready'}
              data-document-id={att.documentId || ''}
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
                {formatByteSize(att.size)}
              </span>
              {renderAttachmentStatus(att)}
              <button
                type="button"
                aria-label={`${t.common.delete} ${att.name}`}
                onClick={() => removeAttachmentAt(idx)}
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

      {/* Voice Error Notice */}
      {voiceError && (
        <div className="mb-2 px-3 py-1.5 rounded-xl border border-[var(--status-warn)]/40 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] flex items-center justify-between gap-2 text-[11px] text-[var(--status-warn)]">
          <span className="truncate">{voiceError}</span>
          <button
            type="button"
            onClick={() => setVoiceError(null)}
            aria-label={t.common.close}
            className="text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer shrink-0"
          >
            <X className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* Running Status Steering Bar */}
      {isRunning && (
        <div className="mb-2 px-3 py-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-[var(--accent)]">
            {waitingForRetry
              ? <Clock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              : <Zap className="w-3.5 h-3.5 shrink-0 animate-pulse" strokeWidth={1.5} />}
            <span className="truncate">{waitingForRetry ? approvalHint : busyHint}</span>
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
          data-testid="message-composer"
          aria-keyshortcuts={modifiedEnter ? 'Control+Enter Meta+Enter' : 'Enter'}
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
          placeholder={waitingForRetry ? (locale === 'en' ? 'Write the next message…' : '输入下一条消息…')
            : isRunning ? (primaryMode === 'queue' ? busyHint : t.composer.placeholderRunning.replace('Enter', keyLabel)) : modifiedEnter
            ? (locale === 'en' ? `Ask anything · ${keyLabel} to send · / for commands` : `输入问题，${keyLabel} 发送，/ 查看命令`) : t.composer.placeholderIdle}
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
                data-testid="session-model"
                onChange={(e) => onChangeModel(e.target.value)}
                aria-label={t.composer.modelSelectLabel}
                className="min-w-0 flex-1 max-w-[160px] px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">{defaultModelId
                  ? (locale === 'en' ? 'Default · ' : '默认 · ') + defaultModelId
                  : t.composer.noModelOption}</option>
                {modelList.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>

            <button
              type="button"
              disabled={!canSend}
              onClick={() => onSend(primaryMode)}
              aria-label={sendLabel} title={`${sendLabel} · ${keyLabel}`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap transition-opacity"
            >
              <ArrowUp className="w-3 h-3" strokeWidth={1.8} />
              <span>{sendLabel}</span>
            </button>
          </div>
        ) : (
          <div
            data-testid="composer-toolbar"
            className="omni-composer-toolbar flex items-center justify-between gap-1 px-2.5 py-1.5 border-t border-[var(--border-subtle)] text-[11px] flex-wrap"
          >
            <div className="flex flex-wrap items-center gap-1 min-w-0">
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
                data-testid="session-model"
                onChange={(e) => onChangeModel(e.target.value)}
                aria-label={t.composer.modelSelectLabel}
                className="omni-model-choice max-w-[126px] min-w-[80px] px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] omni-mono truncate cursor-pointer focus:outline-none focus:border-[var(--accent)] shrink-0"
              >
                <option value="">{defaultModelId
                  ? (locale === 'en' ? 'Default · ' : '默认 · ') + defaultModelId
                  : t.composer.noModelOption}</option>
                {modelList.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>

              <button
                type="button"
                onClick={onTogglePii}
                title={piiRedaction ? t.composer.privacyOnTitle : t.composer.privacyOffTitle}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  piiRedaction
                    ? 'border-[var(--status-ok)]/50 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                <EyeOff className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span className="omni-composer-detail">{t.composer.privacyMask}</span>
              </button>

              {onToggleStrictHonesty && (
                <button
                  type="button"
                  data-testid="honest-mode-chip"
                  aria-pressed={strictHonesty}
                  onClick={onToggleStrictHonesty}
                  title={
                    strictHonesty
                      ? locale === 'en'
                        ? 'Strict honesty (/honest) ON — click to disable'
                        : '求真反馈 (/honest) 已开启 — 点击关闭'
                      : locale === 'en'
                        ? 'Enable strict honesty (/honest): surface blockers upfront without fabrication'
                        : '开启求真反馈 (/honest)：遇做不到或查不到立即在顶部反馈阻塞项'
                  }
                  className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    strictHonesty
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                  <span className="omni-composer-detail">
                    {locale === 'en' ? 'Honest' : '求真反馈'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t.composer.attachTitle}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Paperclip className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span className="omni-composer-detail">{t.composer.attach}</span>
              </button>

              {voiceInputEnabled && (
                <button
                  type="button"
                  data-testid="voice-dictation-btn"
                  onPointerDown={() => {
                    voiceHoldStartRef.current = Date.now();
                    if (!voiceActive) startVoiceDictation();
                  }}
                  onPointerUp={() => {
                    const heldMs = Date.now() - voiceHoldStartRef.current;
                    if (heldMs > 280 && voiceActive) {
                      stopVoiceDictation();
                    }
                  }}
                  onClick={() => {
                    const heldMs = Date.now() - voiceHoldStartRef.current;
                    if (heldMs <= 280 && voiceActive) {
                      stopVoiceDictation();
                    }
                  }}
                  title={
                    voiceActive
                      ? locale === 'en'
                        ? 'Stop voice input (releases mic, draft only)'
                        : '停止语音听写（立即释放麦克风，仅进草稿）'
                      : locale === 'en'
                        ? 'Voice dictation (click or hold; inserts at cursor, never auto-sends)'
                        : '语音听写（点击或按住说话，转写仅入草稿不自动发送）'
                  }
                  aria-label={
                    voiceActive
                      ? locale === 'en'
                        ? 'Stop voice input'
                        : '停止语音听写'
                      : locale === 'en'
                        ? 'Voice input'
                        : '语音输入'
                  }
                  className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    voiceActive
                      ? 'border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                  }`}
                >
                  {voiceActive ? (
                    <MicOff className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                  ) : (
                    <Mic className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                  )}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1 ml-auto">
              <button
                type="button"
                onClick={onForkLatest}
                title={t.composer.branchTitle}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <GitFork className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span className="omni-composer-action">{t.composer.branch}</span>
              </button>

              <button
                type="button"
                onClick={onOpenHandoff}
                title={t.composer.handoffTitle}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Split className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span className="omni-composer-action">{t.composer.handoff}</span>
              </button>

              <button
                type="button"
                onClick={onProposePlan}
                disabled={disabled || isRunning || sideMode || skillMode}
                title={t.composer.planTitle}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <ListChecks className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span className="omni-composer-action">{t.composer.plan}</span>
              </button>

              {isRunning && !sideMode && !skillMode && !mustQueue && (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => onSend(alternateMode)}
                  title={alternateMode === 'queue' ? t.composer.queueTitle : t.composer.steer + ' · Alt+Enter'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/50 text-[var(--status-warn)] bg-[var(--bg-canvas)] hover:bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {alternateMode === 'queue' ? <Clock className="w-3 h-3 shrink-0" /> : <Zap className="w-3 h-3 shrink-0" />}
                  <span>{alternateMode === 'queue' ? t.composer.queue : t.composer.steer}</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canSend}
                onClick={() => onSend(primaryMode)}
                aria-label={sendLabel} title={`${sendLabel} · ${keyLabel}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 whitespace-nowrap shrink-0 cursor-pointer transition-opacity"
              >
                <ArrowUp className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                <span>{sendLabel}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
