import React, { useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  FileText,
  GitBranch,
  Layers,
  Pencil,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { InboxReviewItem, MessageRecord, SessionInboxItem, SpaceRecord } from '../../../src/types';
import { localizeDefaultName, useI18n, type AppLocale } from '../lib/i18n';

export interface InboxTreeSidebarProps {
  activeSpace?: SpaceRecord;
  sessions: SessionInboxItem[];
  activeSessionId: string;
  nodes: MessageRecord[];
  activeLeafId: string | null;
  inboxReviews?: InboxReviewItem[];
  onAckScheduleExecution?: (executionId: string) => Promise<void>;
  onOpenScheduleOrSwarm?: (kind: 'schedules' | 'swarm') => void;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onDeleteSession?: (sessionId: string) => Promise<void>;
  onOpenCommandPalette: () => void;
  onSelectLeaf: (leafId: string) => void;
  onForkFromNode: (nodeId: string) => void;
  onPruneNode: (nodeId: string) => void;
  onSaveMemoryBank: (spaceId: string, markdown: string) => Promise<void>;
  compactRail?: boolean;
  onExpandRail?: () => void;
}

interface TreeItem {
  node: MessageRecord;
  label: string;
  badgeText?: string;
  depth: number;
  hasChildren: boolean;
  isBranchStart: boolean;
}

function isMeaningfulTreeNode(node: MessageRecord): boolean {
  if (node.role === 'tool' || node.role === 'system_note') return false;
  if (node.branch_label) return true;
  if (node.role === 'plan') return true;
  const trimmed = (node.content || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') && (trimmed.includes('"activated"') || trimmed.includes('"artifactId"'))) {
    return false;
  }
  return node.role === 'user' || node.role === 'assistant';
}

function stripPlanPrefix(raw: string): string {
  return raw
    .replace(/^(?:实施方案|执行方案|方案|Execution Plan|Plan)\s*[:：]\s*/i, '')
    .replace(/^(?:实施方案|执行方案|方案|Execution Plan|Plan)\s*[:：]\s*/i, '')
    .trim();
}

function formatTreeNodeLabel(node: MessageRecord, locale: AppLocale, planPrefix: string): string {
  const trimmed = (node.content || '').trim();
  if (node.role === 'plan') {
    try {
      const parsed = JSON.parse(trimmed) as { title?: unknown };
      if (typeof parsed?.title === 'string' && parsed.title.trim()) {
        const cleaned = stripPlanPrefix(parsed.title);
        return cleaned || planPrefix;
      }
    } catch {
      // ignore parse failure
    }
    return planPrefix;
  }
  const clean = trimmed
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean) return clean.slice(0, 64);
  if (node.branch_label && !node.branch_label.startsWith('skill:')) {
    return node.branch_label;
  }
  return locale === 'en' ? 'Message' : '消息';
}

function localizePreview(preview: string | undefined, locale: AppLocale, planWord: string): string | undefined {
  if (!preview) return undefined;
  const trimmed = preview.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('{') && (trimmed.includes('"id"') || trimmed.includes('"artifactId"') || trimmed.includes('"activated"'))) {
    return undefined;
  }
  if (/^(?:方案|实施方案|Plan|Execution Plan)\s*[:：]/i.test(trimmed)) {
    const cleaned = stripPlanPrefix(trimmed);
    const sep = locale === 'en' ? ': ' : '：';
    return cleaned ? `${planWord}${sep}${cleaned}` : planWord;
  }
  return trimmed;
}

function buildFlattenedTree(
  nodes: MessageRecord[],
  locale: AppLocale,
  planPrefix: string,
): TreeItem[] {
  const rawMap = new Map<string, MessageRecord>();
  for (const n of nodes) rawMap.set(n.id, n);

  const visibleNodes = nodes.filter(isMeaningfulTreeNode);
  const visibleIds = new Set(visibleNodes.map((n) => n.id));

  const findVisibleParent = (node: MessageRecord): string | null => {
    let cursor = node.parent_id;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      if (visibleIds.has(cursor)) return cursor;
      cursor = rawMap.get(cursor)?.parent_id ?? null;
    }
    return null;
  };

  const byParent = new Map<string, MessageRecord[]>();
  const roots: MessageRecord[] = [];
  for (const node of visibleNodes) {
    const vp = findVisibleParent(node);
    if (!vp) {
      roots.push(node);
    } else {
      const arr = byParent.get(vp) ?? [];
      arr.push(node);
      byParent.set(vp, arr);
    }
  }

  for (const arr of byParent.values()) {
    arr.sort((a, b) => a.created_at - b.created_at);
  }
  roots.sort((a, b) => a.created_at - b.created_at);

  const result: TreeItem[] = [];
  const visit = (node: MessageRecord, depth: number, siblingCount: number) => {
    const children = byParent.get(node.id) ?? [];
    result.push({
      node,
      label: formatTreeNodeLabel(node, locale, planPrefix),
      badgeText: node.role === 'user' ? (locale === 'en' ? 'You' : '我') : node.role === 'plan' ? planPrefix : undefined,
      depth,
      hasChildren: children.length > 0,
      isBranchStart: siblingCount > 1 || Boolean(node.branch_label && !node.branch_label.startsWith('skill:')),
    });
    for (const child of children) {
      visit(child, children.length > 1 ? depth + 1 : depth, children.length);
    }
  };

  for (const root of roots) {
    visit(root, 0, roots.length);
  }
  return result;
}

function statusDotClass(status: SessionInboxItem['status']): string {
  switch (status) {
    case 'running':
      return 'bg-[var(--accent)] animate-pulse';
    case 'awaiting_approval':
      return 'bg-[var(--status-warn)]';
    case 'completed':
      return 'bg-[var(--status-ok)]';
    case 'error':
      return 'bg-[var(--status-danger)]';
    default:
      return 'bg-[var(--fg-muted)] opacity-55';
  }
}

export const InboxTreeSidebar: React.FC<InboxTreeSidebarProps> = ({
  activeSpace,
  sessions,
  activeSessionId,
  nodes,
  activeLeafId,
  inboxReviews = [],
  onAckScheduleExecution,
  onOpenScheduleOrSwarm,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onDeleteSession,
  onOpenCommandPalette,
  onSelectLeaf,
  onForkFromNode,
  onPruneNode,
  onSaveMemoryBank,
  compactRail = false,
  onExpandRail,
}) => {
  const { locale, t } = useI18n();
  const [inboxOpen, setInboxOpen] = useState(true);
  const [inboxMode, setInboxMode] = useState<'all' | 'reviews'>('all');
  const [treeOpen, setTreeOpen] = useState(true);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [savingMemory, setSavingMemory] = useState(false);
  const [sessionFilter, setSessionFilter] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const statusLabel = (status: SessionInboxItem['status']): string => {
    switch (status) {
      case 'running':
        return t.sidebar.statusRunning;
      case 'awaiting_approval':
        return t.sidebar.statusApproval;
      case 'completed':
        return t.sidebar.statusCompleted;
      case 'error':
        return t.sidebar.statusError;
      default:
        return t.sidebar.statusIdle;
    }
  };

  const treeItems = useMemo(
    () => buildFlattenedTree(nodes, locale, t.sidebar.branchLabelPlan),
    [nodes, locale, t.sidebar.branchLabelPlan],
  );
  const memoryText = memoryDraft ?? activeSpace?.memory_bank_md ?? '';

  const filteredSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const displayTitle = localizeDefaultName(s.title, locale).toLowerCase();
      const preview = localizePreview(s.last_message_preview, locale, t.sidebar.branchLabelPlan);
      return displayTitle.includes(q) || Boolean(preview && preview.toLowerCase().includes(q));
    });
  }, [sessions, sessionFilter, locale, t.sidebar.branchLabelPlan]);

  const commitRename = async () => {
    if (!editingSessionId || !onRenameSession) {
      setEditingSessionId(null);
      return;
    }
    const clean = editingTitle.trim();
    if (clean) {
      await onRenameSession(editingSessionId, clean);
    }
    setEditingSessionId(null);
  };

  const handleSaveMemory = async () => {
    if (!activeSpace) return;
    setSavingMemory(true);
    try {
      await onSaveMemoryBank(activeSpace.id, memoryText);
      setMemoryDraft(null);
    } finally {
      setSavingMemory(false);
    }
  };

  if (compactRail) {
    return (
      <aside className="h-full flex flex-col items-center py-2.5 gap-2 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={onCreateSession}
          title={t.sidebar.newChat}
          aria-label={t.sidebar.newChat}
          className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center cursor-pointer hover:opacity-90 transition-opacity"
        >
          <Plus className="w-4 h-4" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title={t.topbar.commandPalette}
          aria-label={t.topbar.commandPalette}
          className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] flex items-center justify-center cursor-pointer transition-colors"
        >
          <Command className="w-4 h-4" strokeWidth={1.5} />
        </button>
        <div className="w-6 border-t border-[var(--border-subtle)] my-0.5" />
        <div className="flex-1 w-full overflow-y-auto flex flex-col items-center gap-1.5 px-1">
          {sessions.map((s) => {
            const displayTitle = localizeDefaultName(s.title, locale);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectSession(s.id)}
                title={`${displayTitle} (${statusLabel(s.status)})`}
                className={`relative w-9 h-9 rounded-[var(--radius-md)] flex items-center justify-center text-xs font-medium border cursor-pointer transition-colors ${
                  s.id === activeSessionId
                    ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-transparent bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--border-subtle)]'
                }`}
              >
                <span>{displayTitle.slice(0, 1).toUpperCase()}</span>
                <span
                  className={`absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full ${statusDotClass(s.status)}`}
                />
                {(s.pending_approvals ?? 0) > 0 && (
                  <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[var(--status-warn)] text-[var(--bg-canvas)] text-[9px] leading-3.5 font-semibold">
                    {s.pending_approvals}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {onExpandRail && (
          <button
            type="button"
            onClick={onExpandRail}
            title={t.sidebar.expandRail}
            aria-label={t.sidebar.expandRail}
            className="w-9 h-9 rounded-[var(--radius-md)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] flex items-center justify-center cursor-pointer transition-colors"
          >
            <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
          </button>
        )}
      </aside>
    );
  }

  return (
    <aside className="h-full flex flex-col min-w-0 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] text-[var(--fg-primary)] overflow-hidden">
      {/* Top actions */}
      <div className="px-2.5 py-2.5 border-b border-[var(--border-subtle)] flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onCreateSession}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[var(--radius-md)] text-xs font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-primary)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
          <span>{t.sidebar.newChat}</span>
        </button>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title={t.topbar.commandPalette}
          aria-label={t.topbar.commandPalette}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-md)] text-[11px] omni-mono border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
        >
          <span>Ctrl+K</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
        {/* Section 1: Chats & Pending Reviews */}
        <section className="p-2.5">
          <div className="flex items-center justify-between gap-1 py-1 px-1">
            <button
              type="button"
              onClick={() => setInboxOpen((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer transition-colors"
            >
              <span>
                {t.sidebar.chats} ({sessions.length})
              </span>
              {inboxOpen ? (
                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
            </button>
            <div className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
              <button
                type="button"
                data-testid="inbox-filter-all"
                onClick={() => setInboxMode('all')}
                className={`px-1.5 py-0.5 rounded-[3px] cursor-pointer ${
                  inboxMode === 'all'
                    ? 'bg-[var(--bg-elevated)] text-[var(--fg-primary)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {locale === 'en' ? 'All' : '全部'}
              </button>
              <button
                type="button"
                data-testid="inbox-filter-reviews"
                onClick={() => {
                  setInboxOpen(true);
                  setInboxMode('reviews');
                }}
                className={`px-1.5 py-0.5 rounded-[3px] cursor-pointer tabular-nums ${
                  inboxMode === 'reviews'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {locale === 'en' ? 'Reviews' : '待审'}
                {inboxReviews.length > 0 ? ` (${inboxReviews.length})` : ''}
              </button>
            </div>
          </div>
          {inboxOpen && inboxMode === 'reviews' && (
            <div className="mt-1.5 space-y-1.5" data-testid="inbox-reviews-list">
              {inboxReviews.length === 0 ? (
                <div className="px-2 py-3 text-[11px] text-[var(--fg-muted)] text-center">
                  {locale === 'en' ? 'No pending schedule or swarm reviews.' : '当前暂无待审定时报告或协作补丁。'}
                </div>
              ) : (
                inboxReviews.map((item) => (
                  <div
                    key={item.id}
                    className="p-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--fg-primary)] truncate">
                        {item.kind === 'swarm_patch' ? (
                          <Layers className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        ) : item.kind === 'im_draft' ? (
                          <FileText className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        ) : (
                          <CalendarClock className="w-3 h-3 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
                        )}
                        <span className="truncate">{item.title}</span>
                      </span>
                      <span className="text-[10px] text-[var(--fg-muted)] shrink-0">{item.status}</span>
                    </div>
                    {item.summary && (
                      <p className="text-[10px] text-[var(--fg-muted)] line-clamp-2">{item.summary}</p>
                    )}
                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      {onOpenScheduleOrSwarm && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenScheduleOrSwarm(item.kind === 'swarm_patch' ? 'swarm' : 'schedules')
                          }
                          className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer"
                        >
                          {locale === 'en' ? 'Open' : '查看'}
                        </button>
                      )}
                      {item.kind === 'schedule_execution' && item.executionId && onAckScheduleExecution && (
                        <button
                          type="button"
                          onClick={() => void onAckScheduleExecution(item.executionId!)}
                          className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--status-ok)] cursor-pointer"
                        >
                          {locale === 'en' ? 'Ack' : '已读'}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
          {inboxOpen && inboxMode === 'all' && (
            <div className="mt-1.5 space-y-0.5">
              {sessions.length > 1 && (
                <div className="relative mb-2">
                  <Search
                    className="w-3 h-3 text-[var(--fg-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    strokeWidth={1.5}
                  />
                  <input
                    type="text"
                    value={sessionFilter}
                    onChange={(e) => setSessionFilter(e.target.value)}
                    placeholder={t.sidebar.filterPlaceholder}
                    aria-label={t.sidebar.filterPlaceholder}
                    className="w-full pl-7 pr-6 py-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {sessionFilter && (
                    <button
                      type="button"
                      onClick={() => setSessionFilter('')}
                      aria-label={t.common.close}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              )}

              {filteredSessions.length === 0 ? (
                <div className="px-2 py-3 text-[11px] text-[var(--fg-muted)] text-center">
                  {t.sidebar.noMatches}
                </div>
              ) : (
                filteredSessions.map((s) => {
                  const active = s.id === activeSessionId;
                  const isEditing = editingSessionId === s.id;
                  const displayTitle = localizeDefaultName(s.title, locale);
                  const cleanPreview = localizePreview(
                    s.last_message_preview,
                    locale,
                    t.sidebar.branchLabelPlan,
                  );

                  return (
                    <div
                      key={s.id}
                      className={`group rounded-[var(--radius-md)] transition-colors ${
                        active ? 'bg-[var(--bg-elevated)]' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void commitRename();
                          }}
                          className="flex items-center gap-1 px-1.5 py-1"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditingSessionId(null);
                            }}
                            aria-label={t.sidebar.renameChat}
                            className="flex-1 min-w-0 px-2 py-0.5 text-xs rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            title={t.common.save}
                            aria-label={t.common.save}
                            className="p-1 text-[var(--status-ok)] cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSessionId(null)}
                            title={t.common.cancel}
                            aria-label={t.common.cancel}
                            className="p-1 text-[var(--fg-muted)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start gap-1 px-2 py-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectSession(s.id)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(s.status)}`}
                                />
                                <span
                                  className={`text-xs truncate ${
                                    active
                                      ? 'font-medium text-[var(--fg-primary)]'
                                      : 'text-[var(--fg-primary)]/85'
                                  }`}
                                >
                                  {displayTitle}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {(s.pending_approvals ?? 0) > 0 && (
                                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-[var(--status-warn)] text-[var(--bg-canvas)] tabular-nums">
                                    {s.pending_approvals}
                                  </span>
                                )}
                                <span className="text-[10px] text-[var(--fg-muted)]">
                                  {statusLabel(s.status)}
                                </span>
                              </div>
                            </div>
                            {cleanPreview && (
                              <div
                                data-testid="session-preview"
                                className="mt-0.5 text-[11px] text-[var(--fg-muted)] truncate pl-3.5"
                              >
                                {cleanPreview}
                              </div>
                            )}
                          </button>

                          {(onRenameSession || onDeleteSession) && (
                            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                              {onRenameSession && (
                                <button
                                  type="button"
                                  title={t.sidebar.renameChat}
                                  aria-label={t.sidebar.renameChat}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingSessionId(s.id);
                                    setEditingTitle(displayTitle);
                                  }}
                                  className="p-0.5 rounded text-[var(--fg-muted)] hover:text-[var(--accent)] cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" strokeWidth={1.5} />
                                </button>
                              )}
                              {onDeleteSession && (
                                <button
                                  type="button"
                                  title={t.sidebar.deleteChat}
                                  aria-label={`${t.sidebar.deleteChat} ${displayTitle}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void onDeleteSession(s.id);
                                  }}
                                  className="p-0.5 rounded text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Section 2: Purified Branches Tree */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setTreeOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] py-1 px-1 cursor-pointer transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
              <span>{t.sidebar.branches}</span>
            </span>
            {treeOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>

          {treeOpen && (
            <div className="mt-1.5 space-y-0.5" data-testid="branch-tree">
              {treeItems.length === 0 ? (
                <div className="px-2 py-3 text-[11px] text-[var(--fg-muted)]">
                  {t.sidebar.noBranchNodes}
                </div>
              ) : (
                treeItems.map(({ node, label, badgeText, depth, isBranchStart }) => {
                  const isActiveLeaf = node.id === activeLeafId;
                  return (
                    <div
                      key={node.id}
                      data-testid="branch-node"
                      className={`group flex items-center gap-1.5 px-1.5 py-1 rounded-[var(--radius-sm)] text-[11px] transition-colors ${
                        isActiveLeaf
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'hover:bg-[var(--bg-hover)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                      style={{ paddingLeft: `${8 + depth * 12}px` }}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectLeaf(node.id)}
                        className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                      >
                        {isActiveLeaf ? (
                          <Star className="w-3 h-3 shrink-0 fill-current" strokeWidth={1.5} />
                        ) : (
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              node.role === 'user'
                                ? 'bg-[var(--accent)]'
                                : node.role === 'plan'
                                  ? 'bg-[var(--status-info)]'
                                  : 'bg-[var(--fg-muted)]/60'
                            }`}
                          />
                        )}
                        {badgeText && (
                          <span className="px-1 py-0.2 rounded text-[10px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--fg-muted)] shrink-0">
                            {badgeText}
                          </span>
                        )}
                        <span className="truncate">{label}</span>
                        {isBranchStart && node.branch_label && !node.branch_label.startsWith('skill:') && (
                          <span className="px-1 py-0.2 rounded-[4px] text-[10px] bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] shrink-0">
                            {node.branch_label}
                          </span>
                        )}
                      </button>

                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          title={t.sidebar.branchButton}
                          aria-label={t.sidebar.branchButton}
                          onClick={() => onForkFromNode(node.id)}
                          className="p-0.5 rounded hover:text-[var(--status-ok)] cursor-pointer"
                        >
                          <GitBranch className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          title={t.sidebar.pruneNode}
                          aria-label={t.sidebar.pruneNode}
                          onClick={() => onPruneNode(node.id)}
                          className="p-0.5 rounded hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Section 3: Project Memory */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setMemoryOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] py-1 px-1 cursor-pointer transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[var(--fg-muted)]" strokeWidth={1.5} />
              <span>{t.sidebar.projectMemory}</span>
            </span>
            {memoryOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>
          {memoryOpen && (
            <div className="mt-2 space-y-2 px-0.5">
              <textarea
                rows={4}
                value={memoryText}
                onChange={(e) => setMemoryDraft(e.target.value)}
                placeholder={t.sidebar.memoryPlaceholder}
                className="w-full p-2 text-xs rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)] resize-y"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={savingMemory || memoryDraft === null}
                  onClick={handleSaveMemory}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-primary)] hover:border-[var(--accent)] disabled:opacity-45 cursor-pointer"
                >
                  <Save className="w-3 h-3" strokeWidth={1.5} />
                  <span>{memoryDraft === null ? t.sidebar.memorySaved : t.sidebar.saveMemory}</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
