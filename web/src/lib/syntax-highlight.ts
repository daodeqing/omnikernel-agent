export type SyntaxLanguage =
  | 'typescript'
  | 'javascript'
  | 'json'
  | 'python'
  | 'go'
  | 'rust'
  | 'css'
  | 'html'
  | 'markdown'
  | 'yaml'
  | 'shell'
  | 'plain';

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'type'
  | 'fn'
  | 'punct';

export interface SyntaxToken {
  text: string;
  kind: SyntaxTokenKind;
}

export const SYNTAX_TOKEN_CLASS: Record<SyntaxTokenKind, string> = {
  plain: '',
  keyword: 'text-[var(--syn-keyword)]',
  string: 'text-[var(--syn-string)]',
  comment: 'text-[var(--syn-comment)] italic',
  number: 'text-[var(--syn-number)]',
  type: 'text-[var(--syn-type)]',
  fn: 'text-[var(--syn-fn)]',
  punct: 'text-[var(--syn-punct)]',
};

const KEYWORDS_BY_LANG: Record<string, Set<string>> = {
  typescript: new Set([
    'import', 'export', 'from', 'as', 'type', 'interface', 'class', 'extends', 'implements',
    'const', 'let', 'var', 'function', 'async', 'await', 'return', 'if', 'else', 'switch',
    'case', 'default', 'for', 'while', 'do', 'break', 'continue', 'try', 'catch', 'finally',
    'throw', 'new', 'typeof', 'keyof', 'in', 'of', 'true', 'false', 'null', 'undefined',
    'readonly', 'private', 'public', 'protected', 'enum', 'namespace', 'void', 'never',
  ]),
  javascript: new Set([
    'import', 'export', 'from', 'as', 'class', 'extends', 'const', 'let', 'var', 'function',
    'async', 'await', 'return', 'if', 'else', 'switch', 'case', 'default', 'for', 'while',
    'do', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'in', 'of',
    'true', 'false', 'null', 'undefined', 'void',
  ]),
  python: new Set([
    'import', 'from', 'as', 'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while',
    'break', 'continue', 'try', 'except', 'finally', 'raise', 'with', 'async', 'await',
    'lambda', 'yield', 'pass', 'in', 'is', 'not', 'and', 'or', 'True', 'False', 'None',
  ]),
  go: new Set([
    'package', 'import', 'func', 'type', 'struct', 'interface', 'var', 'const', 'return',
    'if', 'else', 'for', 'range', 'switch', 'case', 'default', 'go', 'defer', 'select',
    'chan', 'map', 'make', 'new', 'true', 'false', 'nil', 'err',
  ]),
  rust: new Set([
    'use', 'mod', 'pub', 'fn', 'struct', 'enum', 'trait', 'impl', 'for', 'in', 'let', 'mut',
    'const', 'static', 'return', 'if', 'else', 'match', 'loop', 'while', 'break', 'continue',
    'async', 'await', 'move', 'type', 'where', 'crate', 'self', 'super', 'true', 'false',
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'case', 'esac', 'while',
    'export', 'local', 'return', 'exit', 'true', 'false', 'echo', 'cd', 'set',
  ]),
  json: new Set(['true', 'false', 'null']),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no']),
  css: new Set(['!important', '@media', '@import', '@keyframes', 'from', 'to']),
};

export function detectLanguage(filePath: string): SyntaxLanguage {
  const lower = (filePath || '').toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return 'typescript';
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.svg') || lower.endsWith('.xml')) {
    return 'html';
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml') || lower.endsWith('.toml')) return 'yaml';
  if (lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.zsh')) return 'shell';
  return 'plain';
}

export function tokenizeLine(line: string, lang: SyntaxLanguage): SyntaxToken[] {
  if (!line || lang === 'plain') {
    return line ? [{ text: line, kind: 'plain' }] : [];
  }

  if (lang === 'markdown') {
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      return [{ text: line, kind: 'keyword' }];
    }
    if (/^\s*```/.test(line)) {
      return [{ text: line, kind: 'comment' }];
    }
    if (/^\s*[-*+]\s/.test(line)) {
      const m = /^(\s*[-*+]\s)(.*)$/.exec(line);
      if (m) {
        return [
          { text: m[1], kind: 'punct' },
          { text: m[2], kind: 'plain' },
        ];
      }
    }
    return [{ text: line, kind: 'plain' }];
  }

  const tokens: SyntaxToken[] = [];
  const keywords = KEYWORDS_BY_LANG[lang];
  const hashCommentLang = lang === 'python' || lang === 'yaml' || lang === 'shell';
  const slashCommentLang =
    lang === 'typescript' ||
    lang === 'javascript' ||
    lang === 'go' ||
    lang === 'rust' ||
    lang === 'css';

  let i = 0;
  const push = (text: string, kind: SyntaxTokenKind) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += text;
    } else {
      tokens.push({ text, kind });
    }
  };

  while (i < line.length) {
    const ch = line[i];

    // Comments
    if (slashCommentLang && ch === '/' && line[i + 1] === '/') {
      push(line.slice(i), 'comment');
      break;
    }
    if (slashCommentLang && ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end !== -1) {
        push(line.slice(i, end + 2), 'comment');
        i = end + 2;
        continue;
      }
      push(line.slice(i), 'comment');
      break;
    }
    if (hashCommentLang && ch === '#') {
      push(line.slice(i), 'comment');
      break;
    }
    if (lang === 'html' && line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      if (end !== -1) {
        push(line.slice(i, end + 3), 'comment');
        i = end + 3;
        continue;
      }
      push(line.slice(i), 'comment');
      break;
    }

    // HTML tags
    if (lang === 'html' && ch === '<') {
      const tagMatch = /^<\/?[A-Za-z0-9_-]+/.exec(line.slice(i));
      if (tagMatch) {
        push(tagMatch[0], 'keyword');
        i += tagMatch[0].length;
        continue;
      }
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      const strText = line.slice(i, j);
      if (lang === 'json' && ch === '"' && /^\s*:/.test(line.slice(j))) {
        push(strText, 'type');
      } else {
        push(strText, 'string');
      }
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      const numMatch = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/.exec(line.slice(i));
      if (numMatch) {
        push(numMatch[0], 'number');
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers / keywords / types / functions
    if (/[A-Za-z_$@]/.test(ch)) {
      const idMatch = /^[@A-Za-z_$][A-Za-z0-9_$-]*/.exec(line.slice(i));
      if (idMatch) {
        const word = idMatch[0];
        const nextChar = line[i + word.length];
        if (keywords?.has(word)) {
          push(word, 'keyword');
        } else if (nextChar === '(') {
          push(word, 'fn');
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          push(word, 'type');
        } else if (lang === 'yaml' && nextChar === ':') {
          push(word, 'type');
        } else {
          push(word, 'plain');
        }
        i += word.length;
        continue;
      }
    }

    // Punctuation
    if (/[{}()[\].,:;+-/*=<>!&|?~]/.test(ch)) {
      push(ch, 'punct');
      i += 1;
      continue;
    }

    push(ch, 'plain');
    i += 1;
  }

  return tokens;
}
