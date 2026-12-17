import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { MessageRecord } from '../../../src/types';
import { useI18n } from '../lib/i18n';

export interface ConversationSearchProps {
  focusSignal: number;
  onOpen: () => void;
  onClose: () => void;
}

export function SearchButton({ onOpen }: Pick<ConversationSearchProps, 'onOpen'>) {
  const { locale } = useI18n();
  const label = locale === 'en' ? 'Find in branch' : '搜索当前分支';
  return (
    <button type="button" aria-label={label} title={label} onClick={onOpen}
      className="p-1 rounded text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]">
      <Search size={14} />
    </button>
  );
}

export function ConversationSearch({ messages, live, focusSignal, onClose }:
  ConversationSearchProps & { messages: MessageRecord[]; live: string }) {
  const { t, locale } = useI18n();
  const en = locale === 'en';
  const input = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const [value, setValue] = useState('');
  const [committedValue, setCommittedValue] = useState('');
  const [index, setIndex] = useState(-1);
  const query = committedValue.trim().toLowerCase();
  // Keep streaming deltas from rescanning the entire saved branch.
  const saved = useMemo(() => messages.flatMap(({ id, role, content }) => {
    if (role !== 'user' && (role !== 'assistant' || !query)) return [];
    if (!content.trim()) return [];
    const offset = query ? content.toLowerCase().indexOf(query) : 0;
    return offset < 0 ? [] : [{ id, role, content, offset }];
  }), [messages, query]);
  const liveOffset = query ? live.toLowerCase().indexOf(query) : -1;
  const results = liveOffset < 0 ? saved : [...saved, { id: 'live', role: 'assistant', content: live, offset: liveOffset }];
  const current = Math.min(index, results.length - 1);
  const target = results[current]?.id;
  const selected = useRef<HTMLButtonElement>(null);
  const move = (direction: number) => {
    if (results.length) setIndex(current < 0 ? (direction > 0 ? 0 : results.length - 1)
      : (current + direction + results.length) % results.length);
    input.current?.focus();
  };

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);
  useEffect(() => {
    if (!target) return;
    selected.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const node = document.querySelector<HTMLElement>(`[data-branch-message="${CSS.escape(target)}"]`);
    if (!node) return;
    node.dataset.searchHit = 'true';
    const match = query && Array.from(node.querySelectorAll<HTMLDetailsElement>('details[data-testid=code-block]'))
      .find(block => block.querySelector('code')?.textContent?.toLowerCase().includes(query));
    if (match) match.open = true;
    (match || node).scrollIntoView({ block: 'center', behavior: 'instant' });
    return () => { delete node.dataset.searchHit; };
  }, [target, query]);

  return (
    <section role="search" data-testid="conversation-search" className="min-w-0 shrink-0 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (event.target === input.current && event.key === 'Enter')) {
          event.preventDefault();
          move(event.key === 'ArrowUp' || event.shiftKey ? -1 : 1);
        }
      }}>
      <div className="flex items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 focus-within:border-[var(--accent)]">
        <Search size={14} className="text-[var(--fg-muted)] shrink-0" />
        <input ref={input} value={value} maxLength={256} autoComplete="off" spellCheck={false}
          aria-label={en ? 'Find in branch' : '搜索当前分支'}
          placeholder={en ? 'Search' : '搜索消息'}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const next = e.currentTarget.value;
            setCommittedValue(next);
            setIndex(next.trim() ? 0 : -1);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            if (!composingRef.current) {
              setCommittedValue(next);
              setIndex(next.trim() ? 0 : -1);
            }
          }}
          className="w-0 min-w-0 flex-1 px-1 py-0.5 bg-transparent outline-none" />
        {results.length > 0 && (
          <span aria-live="polite" className="tabular-nums text-[var(--fg-muted)]">
            {current >= 0 ? `${current + 1}/${results.length}` : results.length}
          </span>
        )}
        <button type="button" disabled={!results.length} onClick={() => move(-1)} aria-label={en ? 'Previous' : '上一条'} className="p-1 hover:bg-[var(--bg-hover)] rounded"><ChevronUp size={14} /></button>
        <button type="button" disabled={!results.length} onClick={() => move(1)} aria-label={en ? 'Next' : '下一条'} className="p-1 hover:bg-[var(--bg-hover)] rounded"><ChevronDown size={14} /></button>
        <button type="button" aria-label={t.common.close} onClick={onClose} className="p-1 hover:bg-[var(--bg-hover)] rounded"><X size={14} /></button>
      </div>
      {!results.length && <p className="py-1 mt-1 text-[var(--fg-muted)]">{query ? (en ? 'No matches' : '无匹配') : (en ? 'No questions' : '暂无提问')}</p>}
      <div className="max-h-[20vh] overflow-y-auto">
        {results.map(({ id, role, content, offset }, i) => (
          <button type="button" key={id} data-testid="branch-result" ref={i === current ? selected : undefined} aria-current={i === current}
            onClick={() => { setIndex(i); input.current?.focus(); }}
            className="flex items-center gap-2 w-full rounded-[var(--radius-sm)] text-left px-2 py-1.5 hover:bg-[var(--bg-hover)] aria-current:bg-[var(--accent-soft)]">
            <span className="shrink-0 text-[11px] text-[var(--fg-muted)]">{i + 1} · {role === 'user' ? t.mobile.roleUser : t.mobile.roleAssistant}</span>
            <span className="min-w-0 truncate">
              {offset > 12 ? '…' : ''}{content.slice(Math.max(0, offset - 12), offset)}
              {query && <mark className="bg-[var(--accent-soft)] text-[var(--accent)] font-semibold">{content.slice(offset, offset + query.length)}</mark>}
              {content.slice(offset + query.length, offset + query.length + 140)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
