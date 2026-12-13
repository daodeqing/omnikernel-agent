import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  FileText,
  GitBranch,
  Pencil,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { MessageRecord, SessionInboxItem, SpaceRecord } from '../../../src/types';

export interface InboxTreeSidebarProps {
  activeSpace?: SpaceRecord;
  sessions: SessionInboxItem[];
  activeSessionId: string;
  nodes: MessageRecord[];
  activeLeafId: string | null;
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
  depth: number;
  hasChildren: boolean;
  isBranchStart: boolean;
}

function buildFlattenedTree(nodes: MessageRecord[]): TreeItem[] {
  const byParent = new Map<string, MessageRecord[]>();
  const idSet = new Set(nodes.map((n) => n.id));
  const roots: MessageRecord[] = [];

  for (const node of nodes) {
    if (!node.parent_id || !idSet.has(node.parent_id)) {
      roots.push(node);
    } else {
      const arr = byParent.get(node.parent_id) ?? [];
      arr.push(node);
      byParent.set(node.parent_id, arr);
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
      depth,
      hasChildren: children.length > 0,
      isBranchStart: siblingCount > 1 || Boolean(node.branch_label),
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

function statusLabel(status: SessionInboxItem['status']): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'awaiting_approval':
      return '待审批';
    case 'completed':
      return '已完成';
    case 'error':
      return '异常';
    default:
      return '空闲';
  }
}

export const InboxTreeSidebar: React.FC<InboxTreeSidebarProps> = ({
  activeSpace,
  sessions,
  activeSessionId,
  nodes,
  activeLeafId,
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
  const [inboxOpen, setInboxOpen] = useState(true);
  const [treeOpen, setTreeOpen] = useState(true);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [savingMemory, setSavingMemory] = useState(false);
  const [sessionFilter, setSessionFilter] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const treeItems = useMemo(() => buildFlattenedTree(nodes), [nodes]);
  const memoryText = memoryDraft ?? activeSpace?.memory_bank_md ?? '';

  const filteredSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.last_message_preview && s.last_message_preview.toLowerCase().includes(q)),
    );
  }, [sessions, sessionFilter]);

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
          title="新建任务"
          aria-label="新建任务"
          className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center cursor-pointer hover:opacity-90 transition-opacity"
        >
          <Plus className="w-4 h-4" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="命令面板 (Ctrl+K)"
          aria-label="打开命令面板"
          className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] flex items-center justify-center cursor-pointer transition-colors"
        >
          <Command className="w-4 h-4" strokeWidth={1.5} />
        </button>
        <div className="w-6 border-t border-[var(--border-subtle)] my-0.5" />
        <div className="flex-1 w-full overflow-y-auto flex flex-col items-center gap-1.5 px-1">
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onSelectSession(s.id)}
              title={`${s.title} (${statusLabel(s.status)})`}
              className={`relative w-9 h-9 rounded-[var(--radius-md)] flex items-center justify-center text-xs font-medium border cursor-pointer transition-colors ${
                s.id === activeSessionId
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-transparent bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--border-subtle)]'
              }`}
            >
              <span>{s.title.slice(0, 1).toUpperCase()}</span>
              <span
                className={`absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full ${statusDotClass(s.status)}`}
              />
              {(s.pending_approvals ?? 0) > 0 && (
                <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[var(--status-warn)] text-[var(--bg-canvas)] text-[9px] leading-3.5 font-semibold">
                  {s.pending_approvals}
                </span>
              )}
            </button>
          ))}
        </div>
        {onExpandRail && (
          <button
            type="button"
            onClick={onExpandRail}
            title="展开收件箱与分叉树 (Alt+1)"
            aria-label="展开收件箱与分叉树"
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
          <span>新建任务</span>
        </button>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="打开全局命令面板 (Ctrl+K)"
          aria-label="打开全局命令面板"
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-[var(--radius-md)] text-[11px] omni-mono border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
        >
          <span>Ctrl+K</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
        {/* Section 1: Agent Manager Inbox */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setInboxOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] py-1 px-1 cursor-pointer transition-colors"
          >
            <span>任务收件箱 ({sessions.length})</span>
            {inboxOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>
          {inboxOpen && (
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
                    placeholder="过滤会话..."
                    aria-label="过滤会话列表"
                    className="w-full pl-7 pr-6 py-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {sessionFilter && (
                    <button
                      type="button"
                      onClick={() => setSessionFilter('')}
                      aria-label="清空会话过滤"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              )}

              {filteredSessions.length === 0 ? (
                <div className="px-2 py-3 text-[11px] text-[var(--fg-muted)] text-center">
                  无匹配会话
                </div>
              ) : (
                filteredSessions.map((s) => {
                  const active = s.id === activeSessionId;
                  const isEditing = editingSessionId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`group rounded-[var(--radius-md)] transition-colors ${
                        active
                          ? 'bg-[var(--bg-elevated)]'
                          : 'hover:bg-[var(--bg-hover)]'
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
                            aria-label="重命名会话标题"
                            className="flex-1 min-w-0 px-2 py-0.5 text-xs rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            title="保存标题"
                            aria-label="保存标题"
                            className="p-1 text-[var(--status-ok)] cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSessionId(null)}
                            title="取消"
                            aria-label="取消重命名"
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
                                  {s.title}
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
                            {s.last_message_preview && (
                              <div className="mt-0.5 text-[11px] text-[var(--fg-muted)] truncate pl-3.5">
                                {s.last_message_preview}
                              </div>
                            )}
                          </button>

                          {(onRenameSession || onDeleteSession) && (
                            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                              {onRenameSession && (
                                <button
                                  type="button"
                                  title="重命名会话"
                                  aria-label={`重命名会话 ${s.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingSessionId(s.id);
                                    setEditingTitle(s.title);
                                  }}
                                  className="p-0.5 rounded text-[var(--fg-muted)] hover:text-[var(--accent)] cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" strokeWidth={1.5} />
                                </button>
                              )}
                              {onDeleteSession && (
                                <button
                                  type="button"
                                  title="删除会话"
                                  aria-label={`删除会话 ${s.title}`}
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

        {/* Section 2: Pi Session Tree (/fork) */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setTreeOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] py-1 px-1 cursor-pointer transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.5} />
              <span>会话分叉树 (/fork)</span>
            </span>
            {treeOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>

          {treeOpen && (
            <div className="mt-1.5 space-y-0.5">
              {treeItems.length === 0 ? (
                <div className="text-xs text-[var(--fg-muted)] py-2 px-1">
                  尚无消息节点，发送首条指令开始建树。
                </div>
              ) : (
                treeItems.map(({ node, depth, isBranchStart }) => {
                  const isActiveLeaf = node.id === activeLeafId;
                  const snippet =
                    node.branch_label ||
                    node.content.replace(/\s+/g, ' ').slice(0, 30) ||
                    `[${node.role}]`;
                  return (
                    <div
                      key={node.id}
                      style={{ paddingLeft: `${Math.min(depth, 5) * 12 + 6}px` }}
                      className={`group relative flex items-center justify-between gap-1 py-1 pr-1 rounded-[var(--radius-sm)] text-xs transition-colors ${
                        isActiveLeaf
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'hover:bg-[var(--bg-hover)] text-[var(--fg-primary)]'
                      }`}
                    >
                      {depth > 0 && (
                        <span
                          aria-hidden="true"
                          style={{ left: `${Math.min(depth, 5) * 12 - 1}px` }}
                          className="absolute top-0 bottom-0 w-px bg-[var(--border-subtle)]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectLeaf(node.id)}
                        title={`切换到节点 ${node.role}: ${node.content.slice(0, 80)}`}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 border ${
                            isActiveLeaf
                              ? 'bg-[var(--accent)] border-[var(--accent)]'
                              : isBranchStart
                                ? 'bg-[var(--status-info)] border-[var(--status-info)]'
                                : 'bg-[var(--bg-canvas)] border-[var(--fg-muted)]'
                          }`}
                        />
                        <span className="text-[10px] uppercase omni-mono text-[var(--fg-muted)] shrink-0">
                          {node.role === 'user'
                            ? 'U'
                            : node.role === 'assistant'
                              ? 'A'
                              : node.role === 'tool'
                                ? 'T'
                                : node.role === 'plan'
                                  ? 'P'
                                  : 'N'}
                        </span>
                        <span className="truncate">{snippet}</span>
                        {isActiveLeaf && (
                          <Star
                            className="w-3 h-3 text-[var(--accent)] fill-[var(--accent)] shrink-0"
                            strokeWidth={1.5}
                          />
                        )}
                      </button>

                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          onClick={() => onForkFromNode(node.id)}
                          title="从此节点分叉 (/fork)"
                          aria-label="从此节点分叉"
                          className="p-1 rounded hover:bg-[var(--bg-surface)] text-[var(--status-ok)] cursor-pointer"
                        >
                          <GitBranch className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onPruneNode(node.id)}
                          title="剪枝删除此子树"
                          aria-label="剪枝删除此子树"
                          className="p-1 rounded hover:bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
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

        {/* Section 3: Collapsible Memory Bank Markdown Editor */}
        <section className="p-2.5">
          <button
            type="button"
            onClick={() => setMemoryOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-[var(--fg-muted)] hover:text-[var(--fg-primary)] py-1 px-1 cursor-pointer transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[var(--status-info)]" strokeWidth={1.5} />
              <span>Memory Bank</span>
            </span>
            {memoryOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>
          {memoryOpen && activeSpace && (
            <div className="mt-1.5 space-y-1.5">
              <textarea
                value={memoryText}
                onChange={(e) => setMemoryDraft(e.target.value)}
                rows={5}
                placeholder="记录本 Space 的架构红线、接口约定或目录说明（Markdown）..."
                className="w-full p-2 text-xs omni-mono rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)] resize-y"
              />
              <div className="flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
                <span className="tabular-nums">{memoryText.length} chars</span>
                <button
                  type="button"
                  disabled={savingMemory || memoryDraft === null}
                  onClick={handleSaveMemory}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)] disabled:opacity-40 cursor-pointer"
                >
                  <Save className="w-3 h-3" strokeWidth={1.5} />
                  <span>{savingMemory ? '保存中...' : '保存 Memory'}</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
