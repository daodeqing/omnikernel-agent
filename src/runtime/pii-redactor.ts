export interface RedactionResult {
  redacted: string;
  count: number;
  tokensUsed: string[];
}

export interface StreamRestorer {
  push(chunk: string): string;
  flush(): string;
}

interface RedactionRule {
  category: 'SECRET' | 'PHONE' | 'EMAIL';
  pattern: RegExp;
}

const REDACTION_RULES: RedactionRule[] = [
  // 1. PEM Private Keys (multiline)
  {
    category: 'SECRET',
    pattern:
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  // 2. Bearer Tokens
  {
    category: 'SECRET',
    pattern: /\bBearer [A-Za-z0-9._~+/=-]{16,}/g,
  },
  // 3. GitHub Fine-Grained & Classic PATs
  {
    category: 'SECRET',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
  },
  {
    category: 'SECRET',
    pattern: /\bghp_[A-Za-z0-9]{12,}\b/g,
  },
  // 4. AWS Access Key IDs
  {
    category: 'SECRET',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  // 5. Google API Keys
  {
    category: 'SECRET',
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  },
  // 6. OpenAI / Anthropic / Gateway API Keys
  {
    category: 'SECRET',
    pattern: /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  },
  // 7. Email Addresses (before phones so numbers inside emails are untouched)
  {
    category: 'EMAIL',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  },
  // 8. China Mobile Numbers
  {
    category: 'PHONE',
    pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  },
  // 9. US / International Phone Numbers
  {
    category: 'PHONE',
    pattern: /(?<!\d)(?:\+?\d{1,3}[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?!\d)/g,
  },
];

const PLACEHOLDER_REGEX = /\[\[PII_[A-Z]+_\d+\]\]/g;
const PARTIAL_PREFIX_REGEX =
  /^\[\[(?:P(?:I(?:I(?:_(?:[A-Z]+(?:_(?:\d+(?:\])?)?)?)?)?)?)?)?$/;

function isPartialPlaceholderPrefix(tail: string): boolean {
  if (tail === '[') {
    return true;
  }
  return PARTIAL_PREFIX_REGEX.test(tail);
}

export class PiiRedactor {
  private readonly valueToToken = new Map<string, string>();
  private readonly tokenToValue = new Map<string, string>();
  private counter = 0;

  private getOrCreateToken(rawValue: string, category: RedactionRule['category']): string {
    const existing = this.valueToToken.get(rawValue);
    if (existing) {
      return existing;
    }

    this.counter += 1;
    const token = `[[PII_${category}_${this.counter}]]`;
    this.valueToToken.set(rawValue, token);
    this.tokenToValue.set(token, rawValue);
    return token;
  }

  redact(text: string): RedactionResult {
    if (!text) {
      return {
        redacted: text,
        count: 0,
        tokensUsed: [],
      };
    }

    let current = text;
    let count = 0;
    const usedSet = new Set<string>();

    for (const rule of REDACTION_RULES) {
      rule.pattern.lastIndex = 0;
      current = current.replace(rule.pattern, (match) => {
        const token = this.getOrCreateToken(match, rule.category);
        count += 1;
        usedSet.add(token);
        return token;
      });
    }

    return {
      redacted: current,
      count,
      tokensUsed: Array.from(usedSet),
    };
  }

  restore(text: string): string {
    if (!text || this.tokenToValue.size === 0) {
      return text;
    }

    PLACEHOLDER_REGEX.lastIndex = 0;
    return text.replace(PLACEHOLDER_REGEX, (token) => this.tokenToValue.get(token) ?? token);
  }

  createStreamRestorer(): StreamRestorer {
    let buffer = '';

    return {
      push: (chunk: string): string => {
        if (!chunk) {
          return '';
        }
        buffer += chunk;

        const scanStart = Math.max(0, buffer.length - 64);
        let splitIdx = buffer.length;

        for (let i = scanStart; i < buffer.length; i += 1) {
          if (buffer[i] === '[' && isPartialPlaceholderPrefix(buffer.slice(i))) {
            splitIdx = i;
            break;
          }
        }

        const ready = buffer.slice(0, splitIdx);
        buffer = buffer.slice(splitIdx);
        return this.restore(ready);
      },

      flush: (): string => {
        const out = this.restore(buffer);
        buffer = '';
        return out;
      },
    };
  }
}
