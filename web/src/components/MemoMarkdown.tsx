import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ChatDisplay } from './ChatViewport';
import { useI18n } from '../lib/i18n';

/**
 * Splits Markdown into stable block chunks so finalized blocks remain frozen
 * under React.memo while streaming only re-renders the trailing active block.
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  const flush = () => {
    if (current.length > 0) {
      const joined = current.join('\n').trimEnd();
      if (joined.length > 0) {
        blocks.push(joined);
      }
      current = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();

    if (!inFence) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        flush();
        inFence = true;
        fenceMarker = fenceMatch[1][0];
        current.push(line);
        continue;
      }

      if (trimmed.length === 0) {
        flush();
        continue;
      }

      if (/^#{1,6}\s/.test(trimmed) || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flush();
        blocks.push(line);
        continue;
      }

      current.push(line);
    } else {
      current.push(line);
      const closeRe = new RegExp(`^${fenceMarker === '`' ? '```' : '~~~'}+\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = false;
        fenceMarker = '';
        flush();
      }
    }
  }

  flush();
  return blocks;
}

function isSafeHref(href: string): boolean {
  try {
    const lower = href.trim().toLowerCase();
    return (
      lower.startsWith('http://') ||
      lower.startsWith('https://') ||
      lower.startsWith('mailto:') ||
      lower.startsWith('/') ||
      lower.startsWith('#')
    );
  } catch {
    return false;
  }
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches: `code`, **bold**, *italic*, ~~strike~~, [label](url)
  const tokenRe =
    /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="omni-mono rounded-[5px] px-1.5 py-0.5 text-[0.85em] bg-[var(--bg-elevated)] text-[var(--accent)] border border-[var(--border-subtle)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--fg-primary)]">
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={key} className="opacity-65">
          {renderInline(token.slice(2, -2), `${key}-s`)}
        </del>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), `${key}-i`)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch && isSafeHref(linkMatch[2])) {
        nodes.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-[var(--accent)]/60 underline-offset-2 text-[var(--accent)] hover:opacity-85 transition-opacity"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

const FencedCodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const { t, locale } = useI18n();
  const { collapseCode } = React.useContext(ChatDisplay);
  const [result, setResult] = useState<'ok' | 'failed' | ''>('');
  const timer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    try {
      await navigator.clipboard.writeText(code);
      setResult('ok');
    } catch {
      setResult('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setResult(''), 1800);
  };
  const lines = code.split('\n').length;
  const failure = locale === 'en' ? 'Copy failed' : '复制失败';
  return (
    <details data-testid="code-block" open={!collapseCode}
      className="my-3 min-w-0 rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <summary className="cursor-pointer px-3.5 py-1.5 text-[11px] bg-[var(--bg-elevated)]/60 text-[var(--fg-muted)]">
        <span className="inline-flex w-[calc(100%-1.5rem)] min-w-0 items-center align-middle gap-2">
          <span className="omni-mono uppercase tracking-wider truncate">{lang || 'code'}</span>
          <span className="shrink-0 tabular-nums">{lines}{locale === 'en' ? (lines === 1 ? ' line' : ' lines') : ' 行'}</span>
          <button type="button" data-testid="copy-code" onClick={handleCopy}
            className="omni-touch-target ml-auto shrink-0 inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)] cursor-pointer">
            {result === 'ok' ? <Check size={12} className="text-[var(--status-ok)]" /> : <Copy size={12} />}
            <span aria-live="polite">{result === 'ok' ? t.chat.copiedMessage : result === 'failed' ? failure : t.chat.copyMessage}</span>
          </button>
        </span>
      </summary>
      <pre className="border-t border-[var(--border-subtle)] p-3.5 overflow-x-auto text-[12.5px] leading-[1.6] omni-mono text-[var(--fg-primary)] m-0">
        <code>{code}</code>
      </pre>
    </details>
  );
};

interface MarkdownBlockProps {
  block: string;
  isStreamingTail: boolean;
}

const MarkdownBlock: React.FC<MarkdownBlockProps> = React.memo(
  ({ block, isStreamingTail }) => {
    const trimmed = block.trimStart();

    // 1. Fenced code block
    const fenceOpen = trimmed.match(/^(```+|~~~+)([^\n]*)\n([\s\S]*)$/);
    if (fenceOpen) {
      const marker = fenceOpen[1][0];
      const lang = fenceOpen[2].trim();
      let body = fenceOpen[3];
      const closeLineRe = new RegExp(`\\n?${marker === '`' ? '```' : '~~~'}+\\s*$`);
      body = body.replace(closeLineRe, '');
      return <FencedCodeBlock lang={lang} code={body} />;
    }

    // 2. Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      return <hr className="my-4 border-t border-[var(--border-subtle)]" />;
    }

    // 3. Headings
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], 'h');
      const sizeClass =
        level === 1
          ? 'text-[17px] font-semibold tracking-tight mt-4 mb-2'
          : level === 2
            ? 'text-[15px] font-semibold tracking-tight mt-3.5 mb-1.5'
            : 'text-[14px] font-semibold mt-2.5 mb-1';
      return <div className={`${sizeClass} text-[var(--fg-primary)]`}>{content}</div>;
    }

    // 4. Blockquote
    const lines = block.split('\n');
    if (lines.every((l) => l.trimStart().startsWith('>'))) {
      const quoteText = lines.map((l) => l.replace(/^\s*>\s?/, '')).join('\n');
      return (
        <blockquote className="my-2.5 pl-3.5 border-l-2 border-[var(--accent)]/60 text-[var(--fg-muted)] text-[14px] leading-[1.65] whitespace-pre-wrap">
          {renderInline(quoteText, 'bq')}
        </blockquote>
      );
    }

    // 5. Pipe table
    if (
      lines.length >= 2 &&
      lines[0].includes('|') &&
      /^\s*\|?[\s:-]+\|/.test(lines[1])
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(lines[0]);
      const bodyRows = lines.slice(2).map(parseRow);
      return (
        <div className="my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[var(--bg-elevated)]/70 border-b border-[var(--border-subtle)]">
                {headers.map((h, i) => (
                  <th key={i} className="text-left px-3 py-2 font-semibold text-[var(--fg-primary)]">
                    {renderInline(h, `th-${i}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri} className="border-b border-[var(--border-subtle)] last:border-b-0">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-2 text-[var(--fg-primary)]">
                      {renderInline(cell, `td-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    // 6. Lists (bulleted or numbered)
    if (lines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l))) {
      const isOrdered = /^\s*\d+\.\s+/.test(lines[0]);
      const Tag = isOrdered ? 'ol' : 'ul';
      return (
        <Tag
          className={`my-2 pl-5 space-y-1.5 text-[14px] leading-[1.68] text-[var(--fg-primary)] ${
            isOrdered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {lines.map((l, i) => {
            const item = l.replace(/^\s*([-*+]|\d+\.)\s+/, '');
            return <li key={i}>{renderInline(item, `li-${i}`)}</li>;
          })}
        </Tag>
      );
    }

    // 7. Paragraph
    return (
      <p className="my-2 text-[14px] leading-[1.68] text-[var(--fg-primary)] whitespace-pre-wrap break-words">
        {renderInline(block, 'p')}
        {isStreamingTail ? (
          <span
            aria-hidden="true"
            className="inline-block w-1.5 h-3.5 ml-0.5 align-middle rounded-xs bg-[var(--accent)] animate-pulse"
          />
        ) : null}
      </p>
    );
  },
  (prev, next) => prev.block === next.block && prev.isStreamingTail === next.isStreamingTail,
);
MarkdownBlock.displayName = 'MarkdownBlock';

export interface MemoMarkdownProps {
  content: string;
  streaming?: boolean;
  className?: string;
}

export const MemoMarkdown: React.FC<MemoMarkdownProps> = React.memo(
  ({ content, streaming = false, className = '' }) => {
    const { t } = useI18n();
    const blocks = useMemo(() => splitMarkdownBlocks(content), [content]);

    if (blocks.length === 0) {
      return streaming ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-[var(--fg-muted)]">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
          <span>{t.chat.generating}</span>
        </span>
      ) : null;
    }

    return (
      <div className={`omni-markdown min-w-0 max-w-full break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ${className}`}>
        {blocks.map((block, idx) => (
          <MarkdownBlock
            key={`${idx}-${idx === blocks.length - 1 ? 'tail' : block.slice(0, 24)}`}
            block={block}
            isStreamingTail={streaming && idx === blocks.length - 1}
          />
        ))}
      </div>
    );
  },
);
MemoMarkdown.displayName = 'MemoMarkdown';
