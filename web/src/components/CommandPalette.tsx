import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Command, Search, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  keywords?: string[];
  hint?: string;
  shortcut?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  actions: PaletteAction[];
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, actions, onClose }) => {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    setShowAllSessions(false);
    // A visible palette must own the very next keystroke, even on a busy renderer.
    inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  const { visible: filtered, hiddenSessionCount } = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const matched = actions.filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          a.group.toLowerCase().includes(q) ||
          (a.hint && a.hint.toLowerCase().includes(q)) ||
          (a.keywords && a.keywords.some((k) => k.toLowerCase().includes(q))),
      );
      return { visible: matched, hiddenSessionCount: 0 };
    }
    if (showAllSessions) return { visible: actions, hiddenSessionCount: 0 };
    const visible: PaletteAction[] = [];
    let sessionSeen = 0;
    let hidden = 0;
    for (const action of actions) {
      if (action.group === t.palette.groupSessions) {
        sessionSeen += 1;
        if (sessionSeen <= 5) visible.push(action);
        else hidden += 1;
      } else {
        visible.push(action);
      }
    }
    return { visible, hiddenSessionCount: hidden };
  }, [actions, query, showAllSessions, t.palette.groupSessions]);

  if (!open) return null;

  const safeIdx = filtered.length > 0 ? Math.min(activeIdx, filtered.length - 1) : 0;

  const runSelected = (item: PaletteAction) => {
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-[color-mix(in_srgb,var(--bg-canvas)_68%,transparent)] backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.topbar.commandPalette}
    >
      <div
        className="w-full max-w-[560px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-lg)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) =>
                  filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
                );
              } else if (e.key === 'Enter' && filtered[safeIdx]) {
                e.preventDefault();
                runSelected(filtered[safeIdx]);
              }
            }}
            placeholder={t.palette.placeholder}
            className="flex-1 bg-transparent text-sm text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
              {t.palette.noResults}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === safeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => runSelected(item)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs cursor-pointer transition-colors ${
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--fg-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Command
                      className={`w-3.5 h-3.5 shrink-0 ${
                        selected ? 'text-[var(--accent)]' : 'text-[var(--fg-muted)]'
                      }`}
                      strokeWidth={1.5}
                    />
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="text-[10px] text-[var(--fg-muted)] shrink-0">
                      {item.group}
                    </span>
                    {item.hint && (
                      <span className="text-[10px] text-[var(--fg-muted)] truncate">
                        {item.hint}
                      </span>
                    )}
                  </div>
                  {item.shortcut && (
                    <kbd className="omni-mono text-[10px] text-[var(--fg-muted)] px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-subtle)] shrink-0">
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
              );
            })
          )}
          {hiddenSessionCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllSessions(true)}
              className="w-full px-3 py-1.5 rounded-lg text-center text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
            >
              +{hiddenSessionCount} {locale === 'en' ? 'more chats' : '个历史会话'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
