import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { desktopDefaults } from '../../../src/desktop-preferences';
import { useI18n } from '../lib/i18n';

export const ChatDisplay = createContext(desktopDefaults);

type Props = React.PropsWithChildren<{
  count: number;
  live: string;
  searching: boolean;
  waitingForRetry: boolean;
  className?: string;
}>;

export function ChatViewport({ children, count, live, searching, waitingForRetry, className = '' }: Props) {
  const { locale } = useI18n();
  const { followReplies } = useContext(ChatDisplay);
  const feed = useRef<HTMLDivElement>(null);
  const entered = useRef(false);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const update = () => {
    const node = feed.current;
    if (!node) return;
    following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
    setAway(!following.current);
  };
  const jump = () => {
    const node = feed.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    following.current = true;
    setAway(false);
  };

  // Initial history and retry prompts are navigational. During generation,
  // preserve the reader's position if they scrolled up or have search open.
  useLayoutEffect(() => {
    if (searching || !feed.current) return;
    const first = !entered.current && count > 0;
    if (first) entered.current = true;
    if (first || waitingForRetry || (followReplies && following.current)) jump();
    else update();
  }, [count, live, waitingForRetry, searching, followReplies]);

  useLayoutEffect(() => {
    const node = feed.current;
    if (!node) return;
    const resize = new ResizeObserver(update);
    resize.observe(node);
    // A disclosure or a font change can alter message height without new text.
    if (node.firstElementChild) resize.observe(node.firstElementChild);
    return () => resize.disconnect();
  }, []);

  const label = locale === 'en' ? 'Jump to latest' : '回到最新消息';
  return (
    <div className="flex-1 min-h-0 relative">
      <div data-testid="chat-viewport" ref={feed} onScroll={update} className={`h-full min-w-0 overflow-y-auto ${className}`}>
        {children}
      </div>
      {away && !searching && <button type="button" data-testid="jump-latest" aria-label={label} title={label}
        onClick={jump} className="absolute bottom-3 right-4 rounded-full border border-[var(--border-subtle)] p-2 bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-[var(--shadow-sm)] cursor-pointer hover:border-[var(--accent)]">
        <ArrowDown size={16} />
      </button>}
    </div>
  );
}
