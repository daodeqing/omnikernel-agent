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
import { api } from '../lib/api';
import { Archive, Folder, FolderPlus, Pin, PinOff, Settings, SquarePen, MessageCircleDashed } from 'lucide-react';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { localizeDefaultName, useI18n, type AppLocale } from '../lib/i18n';

export interface ProjectNavigation {
  spaces: SpaceRecord[];
  newProject: () => void;
  saveInstructions: (spaceId: string, value: string) => Promise<boolean>;
  blockKeyPaste?: boolean;
  newChat: (spaceId: string) => void;
  newIndependent: () => void;
  temporary: () => void;
  selectProject: (spaceId: string) => void;
  changeChat: (id: string, patch: { pinned?: boolean; archived?: boolean }) => void;
  settings: () => void;
  name?: string;
  previews?: boolean;
  searchSignal: number;
}

export interface InboxTreeSidebarProps {
  projects: ProjectNavigation;
  newChatShortcut: string;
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
  drawerOpen?: boolean;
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
  projects, newChatShortcut,
  activeSpace,
  sessions: allChats,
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
  drawerOpen = false,
  onExpandRail,
}) => {
  const { locale, t } = useI18n();
  const en = locale === 'en';
  const paste = useKeyPasteGuard(!!projects.blockKeyPaste);
  const sessions = useMemo(() => allChats.filter(chat => !chat.archived_at), [allChats]);
  const [inboxOpen, setInboxOpen] = useState(true);
  const [inboxMode, setInboxMode] = useState<'all' | 'reviews'>('all');
  const [treeOpenOverride, setTreeOpenOverride] = useState<boolean | null>(null);
  const [instructions, setInstructions] = useState<string | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [memoryError, setMemoryError] = useState('');
  const [savingMemory, setSavingMemory] = useState(false);
  const [sessionFilter, setSessionFilter] = useState('');
  const [localFilter, setLocalFilter] = useState('');
  const searchComposingRef = React.useRef(false);
  const searchReqIdRef = React.useRef(0);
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
  const treeOpen = treeOpenOverride ?? treeItems.length > 0;
  const memoryText = memoryDraft ?? activeSpace?.memory_bank_md ?? '';

  const [openSpaces, setOpenSpaces] = useState<Record<string, boolean>>({});
  const [matches, setMatches] = useState<string[]>([]);
  const [searchError, setSearchError] = useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    setMemoryDraft(null);
    setMemoryError('');
    setInstructions(null);
    setMemoryOpen(false);
    setInboxMode('all');
    if (activeSpace) setOpenSpaces(map => ({ ...map, [activeSpace.id]: true }));
  }, [activeSpace?.id]);
  React.useEffect(() => {
    if (drawerOpen) setInboxMode('all');
  }, [drawerOpen]);
  React.useEffect(() => {
    if (!projects.searchSignal || compactRail) return;
    setInboxOpen(true);
    setInboxMode('all');
    const frame = requestAnimationFrame(() => {
      if (searchRef.current?.offsetWidth) { searchRef.current.focus(); searchRef.current.select(); }
    });
    return () => cancelAnimationFrame(frame);
  }, [projects.searchSignal, compactRail]);
  const runBackendSearch = React.useCallback((rawTerm: string) => {
    const term = rawTerm.trim();
    const reqId = ++searchReqIdRef.current;
    setSearchError(false);
    if (!term) {
      setMatches([]);
      return;
    }
    void api.searchChats(term)
      .then((response) => {
        if (searchReqIdRef.current === reqId) setMatches(response.ids);
      })
      .catch(() => {
        if (searchReqIdRef.current === reqId) setSearchError(true);
      });
  }, []);
  const groups = useMemo(() => {
    const query = localFilter.trim().toLowerCase();
    const found = new Set(matches);
    return projects.spaces.map(space => {
      const items = sessions.filter(chat => chat.space_id === space.id &&
        (!query || found.has(chat.id) || localizeDefaultName(chat.title, locale).toLowerCase().includes(query) ||
          space.name.toLowerCase().includes(query) || chat.last_message_preview?.toLowerCase().includes(query)))
        .sort((a,b) => (b.pinned_at ?? 0) - (a.pinned_at ?? 0));
      return { space, items };
    }).filter(group => !query || group.items.length > 0)
      .sort((a,b) => Number(b.space.id === activeSpace?.id) - Number(a.space.id === activeSpace?.id));
  }, [projects.spaces, activeSpace?.id, sessions, localFilter, matches, locale]);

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
      setMemoryError('');
      await onSaveMemoryBank(activeSpace.id, memoryText);
      setMemoryDraft(null);
    } catch (err) {
      setMemoryError((err as Error).message);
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
        <button type="button" className="rail-project" onClick={projects.newProject} title={en ? 'New project' : '新建项目'}
          aria-label={en ? 'New project' : '新建项目'}><FolderPlus size={17}/></button>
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
                  <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[var(--status-warn)] text-[var(--status-warn-fg)] text-[9px] leading-3.5 font-semibold">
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
    <aside className="chat-sidebar h-full flex flex-col min-w-0 overflow-hidden">
      <div className="sidebar-actions">
        <div>
          <button type="button" className="grow" onClick={onCreateSession} data-testid="new-chat" title={newChatShortcut || undefined}>
            <SquarePen size={17}/>{t.sidebar.newChat}
          </button>
          <button type="button" onClick={onOpenCommandPalette} title={t.topbar.commandPalette} aria-label={t.topbar.commandPalette}>
            <Command size={16}/>
          </button>
        </div>
        <div>
          <button type="button" className="grow" onClick={projects.newIndependent} data-testid="independent-chat">
            <MessageCircleDashed size={17}/>{en ? 'New standalone chat' : '新建独立聊天'}
          </button>
          <button type="button" onClick={projects.temporary} title={en ? 'Temporary chat' : '临时聊天'}>
            <CalendarClock size={16}/>
          </button>
        </div>
        <button type="button" data-testid="new-project" onClick={projects.newProject}>
          <FolderPlus size={17}/>{en ? 'New project' : '新建项目'}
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
                {t.sidebar.chats}{sessions.length > 0 ? ` (${sessions.length})` : ''}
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
                  {locale === 'en' ? 'No reviews' : '暂无待审'}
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
                          className="px-1.5 py-0.5 rounded text-[10px] text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          {locale === 'en' ? 'Open' : '查看'}
                        </button>
                      )}
                      {item.kind === 'schedule_execution' && item.executionId && onAckScheduleExecution && (
                        <button
                          type="button"
                          onClick={() => void onAckScheduleExecution(item.executionId!)}
                          className="px-1.5 py-0.5 rounded text-[10px] text-[var(--status-ok)] hover:bg-[var(--bg-hover)] cursor-pointer"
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
              {
                <div className="relative mb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setLocalFilter(sessionFilter);
                      runBackendSearch(sessionFilter);
                    }}
                    aria-label={t.sidebar.filterPlaceholder}
                    className="absolute left-2 top-1/2 -translate-y-1/2 p-0.5 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                  >
                    <Search className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                  <input ref={searchRef} maxLength={200}
                    type="text"
                    value={sessionFilter}
                    onCompositionStart={() => { searchComposingRef.current = true; }}
                    onCompositionEnd={(e) => {
                      searchComposingRef.current = false;
                      const next = e.currentTarget.value;
                      setLocalFilter(next);
                      if (!next.trim()) {
                        searchReqIdRef.current += 1;
                        setMatches([]);
                        setSearchError(false);
                      }
                    }}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSessionFilter(next);
                      if (!next.trim()) {
                        searchReqIdRef.current += 1;
                        setLocalFilter('');
                        setMatches([]);
                        setSearchError(false);
                      } else if (!searchComposingRef.current) {
                        setLocalFilter(next);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (e.nativeEvent.isComposing || e.keyCode === 229 || searchComposingRef.current) return;
                        e.preventDefault();
                        setLocalFilter(sessionFilter);
                        runBackendSearch(sessionFilter);
                      }
                    }}
                    placeholder={t.sidebar.filterPlaceholder}
                    aria-label={t.sidebar.filterPlaceholder}
                    className="w-full pl-7 pr-6 py-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {sessionFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        searchReqIdRef.current += 1;
                        setSessionFilter('');
                        setLocalFilter('');
                        setMatches([]);
                        setSearchError(false);
                      }}
                      aria-label={t.common.close}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
                }
                {searchError && <small role="alert">{en ? 'Search unavailable' : '正文搜索不可用'}</small>}
                <div className="project-heading">
                  <span>{en ? 'Projects' : '项目'}</span>
                </div>
                {!groups.length && <small>{t.sidebar.noMatches}</small>}
                {groups.map(({ space, items }) => {
                  const expanded = Boolean(localFilter.trim()) || (openSpaces[space.id] ?? (space.id === activeSpace?.id));
                  return (
                  <section key={space.id} data-project-id={space.id} className="project-group">
                    <div className="project-line">
                      <button type="button" aria-expanded={expanded} disabled={Boolean(localFilter.trim())}
                        aria-label={(en ? 'Toggle ' : '展开或折叠 ') + space.name}
                        onClick={() => setOpenSpaces(map => ({ ...map, [space.id]: !expanded }))}>
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                      <button type="button" title={space.workspace_path} onClick={() => {
                        setOpenSpaces(map => ({ ...map, [space.id]: true }));
                        projects.selectProject(space.id);
                      }}>
                        {space.id.startsWith('loose-') ? <MessageCircleDashed size={16}/> : <Folder size={16} />}
                          <span>{space.id.startsWith('loose-') ? (en ? 'Chats · ' : '项目外 · ') : ''}{localizeDefaultName(space.name, locale)}</span>
                      </button>
                      <button type="button" data-new-in-project={space.id} title={en ? 'New chat in this project' : '在此项目中新建聊天'}
                        aria-label={en ? 'New chat in this project' : '在此项目中新建聊天'}
                        onClick={() => { setOpenSpaces(map => ({ ...map, [space.id]: true })); setSessionFilter(''); setLocalFilter(''); projects.newChat(space.id); }}>
                        <Plus size={14}/>
                      </button>
                    </div>
                    {expanded && items.map((s) => {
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
                      key={s.id} data-chat-id={s.id} aria-current={active || undefined}
                      className={`chat-entry group rounded-[var(--radius-md)] transition-colors ${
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
                              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                                e.preventDefault();
                                return;
                              }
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
                                {s.pinned_at && <Pin size={12} />}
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
                                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-[var(--status-warn)] text-[var(--status-warn-fg)] tabular-nums">
                                    {s.pending_approvals}
                                  </span>
                                )}
                                {(s.status === 'running' || s.status === 'awaiting_approval' || s.status === 'error') && (
                                  <span className="text-[10px] text-[var(--fg-muted)]">
                                    {statusLabel(s.status)}
                                  </span>
                                )}
                              </div>
                            </div>
                            {projects.previews !== false && cleanPreview && (
                              <div
                                data-testid="session-preview"
                                className="mt-0.5 text-[11px] text-[var(--fg-muted)] truncate pl-3.5"
                              >
                                {cleanPreview}
                              </div>
                            )}
                          </button>

                          {(onRenameSession || onDeleteSession) && (
                            <div className="chat-actions opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                              <button type="button" data-testid="pin-chat" aria-pressed={Boolean(s.pinned_at)}
                                title={s.pinned_at ? (en ? 'Unpin' : '取消置顶') : (en ? 'Pin chat' : '置顶聊天')}
                                onClick={() => projects.changeChat(s.id, { pinned: !s.pinned_at })}>
                                {s.pinned_at ? <PinOff size={13}/> : <Pin size={13}/>}
                              </button>
                              <button type="button" data-testid="archive-chat" title={en ? 'Archive' : '归档'}
                                disabled={s.status === 'running' || s.status === 'awaiting_approval' || Boolean(s.pending_approvals)}
                                onClick={() => projects.changeChat(s.id, { archived: true })}>
                                <Archive size={13}/>
                              </button>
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
                    })}
                  </section>
                  );
                })}
            </div>
          )}
        </section>

        {/* Section 2: Purified Branches Tree */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setTreeOpenOverride(!treeOpen)}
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
              {memoryError && <small role="alert">{memoryError}</small>}
            {paste.notice && <small role="alert">{paste.notice}</small>}
            <label className="block text-xs">{en ? 'Project instructions' : '项目指令'}
                <textarea rows={3} maxLength={1500} value={instructions ?? activeSpace?.project_instructions ?? ''}
                  onPaste={paste.prevent} onChange={event => { paste.clear(); setInstructions(event.target.value); }}
                  className="w-full p-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]" />
              </label>
              <button type="button" className="desk-button" disabled={!activeSpace || instructions === null || savingMemory}
                onClick={async () => {
                  if (!activeSpace || instructions === null) return;
                  setSavingMemory(true);
                  try { if (await projects.saveInstructions(activeSpace.id, instructions)) setInstructions(null); }
                  finally { setSavingMemory(false); }
                }}>{en ? 'Save instructions' : '保存项目指令'}</button>
              <p className="text-xs">{en ? 'Notes' : '项目记忆'}</p>
              <textarea
                rows={4}
                value={memoryText}
                onPaste={paste.prevent} onChange={(e) => { paste.clear(); setMemoryDraft(e.target.value); }}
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
      <button type="button" className="profile-row" onClick={projects.settings} data-testid="profile-settings" title={en ? 'Settings' : '设置'}>
        <span>{Array.from(projects.name || (en ? 'L' : '本'))[0]}</span>
        <span>{projects.name || (en ? 'Local' : '本机')}</span>
        <Settings size={16}/>
      </button>
    </aside>
  );
};
