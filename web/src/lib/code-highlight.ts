import { useEffect, useState } from 'react';

type HljsInstance = typeof import('highlight.js/lib/core').default;

let hljsPromise: Promise<HljsInstance> | null = null;
let hljsReady: HljsInstance | null = null;

async function loadHighlighter(): Promise<HljsInstance> {
  if (hljsReady) return hljsReady;
  if (!hljsPromise) {
    hljsPromise = (async () => {
      const [
        coreMod,
        tsMod,
        jsMod,
        pyMod,
        rustMod,
        goMod,
        jsonMod,
        cssMod,
        xmlMod,
        bashMod,
        sqlMod,
        yamlMod,
        mdMod,
      ] = await Promise.all([
        import('highlight.js/lib/core'),
        import('highlight.js/lib/languages/typescript'),
        import('highlight.js/lib/languages/javascript'),
        import('highlight.js/lib/languages/python'),
        import('highlight.js/lib/languages/rust'),
        import('highlight.js/lib/languages/go'),
        import('highlight.js/lib/languages/json'),
        import('highlight.js/lib/languages/css'),
        import('highlight.js/lib/languages/xml'),
        import('highlight.js/lib/languages/bash'),
        import('highlight.js/lib/languages/sql'),
        import('highlight.js/lib/languages/yaml'),
        import('highlight.js/lib/languages/markdown'),
      ]);

      const hljs = coreMod.default;
      hljs.registerLanguage('typescript', tsMod.default);
      hljs.registerLanguage('ts', tsMod.default);
      hljs.registerLanguage('tsx', tsMod.default);
      hljs.registerLanguage('javascript', jsMod.default);
      hljs.registerLanguage('js', jsMod.default);
      hljs.registerLanguage('jsx', jsMod.default);
      hljs.registerLanguage('python', pyMod.default);
      hljs.registerLanguage('py', pyMod.default);
      hljs.registerLanguage('rust', rustMod.default);
      hljs.registerLanguage('rs', rustMod.default);
      hljs.registerLanguage('go', goMod.default);
      hljs.registerLanguage('json', jsonMod.default);
      hljs.registerLanguage('css', cssMod.default);
      hljs.registerLanguage('xml', xmlMod.default);
      hljs.registerLanguage('html', xmlMod.default);
      hljs.registerLanguage('bash', bashMod.default);
      hljs.registerLanguage('sh', bashMod.default);
      hljs.registerLanguage('shell', bashMod.default);
      hljs.registerLanguage('sql', sqlMod.default);
      hljs.registerLanguage('yaml', yamlMod.default);
      hljs.registerLanguage('yml', yamlMod.default);
      hljs.registerLanguage('markdown', mdMod.default);
      hljs.registerLanguage('md', mdMod.default);

      hljsReady = hljs;
      return hljs;
    })();
  }
  return hljsPromise;
}

export function detectCodeLanguage(filePath?: string): string {
  const lower = (filePath || '').toLowerCase();
  const ext = lower.split('.').pop() || '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'py':
      return 'python';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'css':
    case 'scss':
      return 'css';
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
      return 'xml';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'bash';
    case 'sql':
      return 'sql';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'md':
    case 'mdx':
      return 'markdown';
    default:
      return 'plaintext';
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightWithInstance(hljs: HljsInstance, code: string, language: string): string {
  if (!code) return '';
  if (!language || language === 'plaintext' || !hljs.getLanguage(language)) {
    return escapeHtml(code);
  }
  try {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}

/**
 * Split multi-line highlighted HTML safely into per-line HTML strings while preserving
 * open `<span class="...">` tags across line breaks (fixes multi-line comments,
 * template strings, and TSX blocks cleanly).
 */
function splitHighlightedHtmlIntoLines(html: string): string[] {
  const rawLines = html.split('\n');
  const out: string[] = [];
  const openTags: string[] = [];

  for (const line of rawLines) {
    const prefix = openTags.join('');
    const tagRegex = /<(\/?)span([^>]*)>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(line)) !== null) {
      if (match[1] === '/') {
        openTags.pop();
      } else {
        openTags.push(`<span${match[2]}>`);
      }
    }
    const suffix = '</span>'.repeat(openTags.length);
    out.push(`${prefix}${line}${suffix}`);
  }
  return out;
}

/**
 * React hook for lazy-loaded full-document syntax highlighting (preserves multiline state).
 * Renders immediately with escaped text on frame 0 and upgrades as soon as hljs chunk loads.
 */
export function useHighlightedLines(code: string, language: string): string[] {
  const [hljs, setHljs] = useState<HljsInstance | null>(() => hljsReady);

  useEffect(() => {
    if (hljsReady) {
      if (!hljs) setHljs(() => hljsReady);
      return;
    }
    let cancelled = false;
    void loadHighlighter().then((inst) => {
      if (!cancelled) {
        setHljs(() => inst);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [hljs]);

  if (!hljs || !language || language === 'plaintext') {
    return code.split('\n').map(escapeHtml);
  }
  const html = highlightWithInstance(hljs, code, language);
  return splitHighlightedHtmlIntoLines(html);
}

/**
 * Single-line highlight helper for diff hunks (falls back to escaped text until lazy chunk loads).
 */
export function useHighlighterReady(): HljsInstance | null {
  const [hljs, setHljs] = useState<HljsInstance | null>(() => hljsReady);
  useEffect(() => {
    if (hljsReady) {
      if (!hljs) setHljs(() => hljsReady);
      return;
    }
    let cancelled = false;
    void loadHighlighter().then((inst) => {
      if (!cancelled) setHljs(() => inst);
    });
    return () => {
      cancelled = true;
    };
  }, [hljs]);
  return hljs;
}

export function highlightCodeLineHtml(
  hljs: HljsInstance | null,
  line: string,
  language: string,
): string {
  if (!hljs || !language || language === 'plaintext') {
    return escapeHtml(line);
  }
  return highlightWithInstance(hljs, line, language);
}
