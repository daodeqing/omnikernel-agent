import type { RoleRequestService } from '../providers/role-request-service.js';
import type {
  BrowserDslAction,
  BrowserElementRef,
  FastDecisionClassification,
  ModelRole,
} from '../types.js';

const FORBIDDEN_VERBS = new Set([
  'eval',
  'evaluate',
  'js',
  'script',
  'run_script',
  'exec',
  'shell',
  'upload',
  'upload_file',
  'set_input_files',
  'download',
  'read_file',
  'write_file',
  'fetch',
]);

const ALLOWED_PRESS_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

const SUBMIT_NAME_RE =
  /\b(?:submit|send|confirm|pay|checkout|purchase|delete|remove|publish|transfer|place order|post)\b|提交|发送|确认提交|支付|删除|发布|下单/i;

const CREDENTIAL_TEXT_RE =
  /\b(?:password|passwd|secret|otp|token|cvv|pin|api[_-]?key|credit[_-]?card)\b|密码|口令|验证码|密钥/i;

export type ParsedDslLineResult =
  | { ok: true; skip: true }
  | { ok: true; skip: false; action: BrowserDslAction }
  | { ok: false; forbidden: boolean; error: string };

function unquoteString(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function normalizeRefToken(token: string): string {
  const t = token.trim();
  return t.startsWith('ref=') ? t.slice(4).trim() : t;
}

/**
 * Strictly parses a single line of the Freefall-style Streaming Action DSL.
 * Supported verbs: `click`, `type`, `press`, `scroll`, `done`.
 * Zero eval, zero arbitrary script/JS, zero arbitrary file access.
 */
export function parseBrowserDslLine(rawLine: string): ParsedDslLineResult {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('```')) {
    return { ok: true, skip: true };
  }

  const spaceIdx = trimmed.search(/\s/);
  const verb = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

  if (FORBIDDEN_VERBS.has(verb)) {
    return {
      ok: false,
      forbidden: true,
      error: `Forbidden browser DSL verb '${verb}' (arbitrary scripts and file access are denied)`,
    };
  }

  if (verb === 'click') {
    const refId = normalizeRefToken(rest.split(/\s+/)[0] || '');
    if (!refId || !/^[A-Za-z0-9_.:-]+$/.test(refId)) {
      return { ok: false, forbidden: false, error: `Invalid click refId in line: ${trimmed}` };
    }
    return { ok: true, skip: false, action: { verb: 'click', refId, rawLine: trimmed } };
  }

  if (verb === 'type') {
    const m = /^(\S+)\s+([\s\S]+)$/.exec(rest);
    if (!m) {
      return {
        ok: false,
        forbidden: false,
        error: `Invalid type syntax (expected: type <refId> "<text>") in line: ${trimmed}`,
      };
    }
    const refId = normalizeRefToken(m[1]);
    if (!refId || !/^[A-Za-z0-9_.:-]+$/.test(refId)) {
      return { ok: false, forbidden: false, error: `Invalid type refId in line: ${trimmed}` };
    }
    const text = unquoteString(m[2]);
    return { ok: true, skip: false, action: { verb: 'type', refId, text, rawLine: trimmed } };
  }

  if (verb === 'press') {
    const parts = rest.split(/\s+/).filter(Boolean);
    if (parts.length === 0 || parts.length > 2) {
      return {
        ok: false,
        forbidden: false,
        error: `Invalid press syntax (expected: press [refId] <key>) in line: ${trimmed}`,
      };
    }
    const refId = parts.length === 2 ? normalizeRefToken(parts[0]) : undefined;
    const key = parts[parts.length - 1];
    if (!ALLOWED_PRESS_KEYS.has(key) && key.length !== 1) {
      return {
        ok: false,
        forbidden: false,
        error: `Unsupported key '${key}' in press action`,
      };
    }
    return {
      ok: true,
      skip: false,
      action: { verb: 'press', key, ...(refId ? { refId } : {}), rawLine: trimmed },
    };
  }

  if (verb === 'scroll') {
    const parts = rest.split(/\s+/).filter(Boolean);
    const dir = (parts[0] || 'down').toLowerCase();
    if (dir !== 'up' && dir !== 'down' && dir !== 'left' && dir !== 'right') {
      return {
        ok: false,
        forbidden: false,
        error: `Invalid scroll direction '${dir}' (expected up|down|left|right)`,
      };
    }
    const rawPx = parts[1] ? Number(parts[1]) : 360;
    const pixels = Number.isFinite(rawPx) ? Math.min(Math.max(10, Math.round(rawPx)), 4000) : 360;
    return {
      ok: true,
      skip: false,
      action: { verb: 'scroll', direction: dir, pixels, rawLine: trimmed },
    };
  }

  if (verb === 'done') {
    const summary = rest ? unquoteString(rest) : 'Completed';
    return { ok: true, skip: false, action: { verb: 'done', summary, rawLine: trimmed } };
  }

  return {
    ok: false,
    forbidden: true,
    error: `Unknown or disallowed browser DSL verb '${verb}'`,
  };
}

/**
 * Incremental newline splitter for streaming LLM/DSL chunks.
 * Emits complete lines immediately upon `\n` without waiting for stream completion.
 */
export class StreamingDslLineBuffer {
  private buffer = '';

  push(chunk: string): string[] {
    if (!chunk) return [];
    this.buffer += chunk;
    const lines: string[] = [];
    let nlIdx = this.buffer.indexOf('\n');
    while (nlIdx !== -1) {
      lines.push(this.buffer.slice(0, nlIdx).replace(/\r$/, ''));
      this.buffer = this.buffer.slice(nlIdx + 1);
      nlIdx = this.buffer.indexOf('\n');
    }
    return lines;
  }

  flush(): string[] {
    const rem = this.buffer.trim();
    this.buffer = '';
    return rem ? [rem] : [];
  }
}

/**
 * Two-stage action safety classification:
 * 1) Deterministic policy (ALWAYS authoritative for forbidden verbs, external submits, and credentials).
 * 2) Optional explicit `fastDecision` role model call via `RoleRequestService` (falls back explicitly
 *    to default route when unconfigured, NEVER silently upgrades, can only escalate safety).
 */
export async function classifyBrowserDslAction(input: {
  action: BrowserDslAction;
  targetElement?: BrowserElementRef | null;
  pageTitle?: string;
  pageUrl?: string;
  useFastDecisionModel?: boolean;
  roleRequestService?: RoleRequestService;
  sessionId?: string;
  runId?: string;
  signal?: AbortSignal;
}): Promise<FastDecisionClassification> {
  const { action, targetElement } = input;

  if (action.verb === 'done' || action.verb === 'scroll') {
    return {
      safetyClass: 'read_only',
      allowImmediate: true,
      requiresApproval: false,
      reason: `Non-destructive ${action.verb} action`,
      classifierSource: 'deterministic',
    };
  }

  // Deterministic hard check: credential/password fields
  if (
    targetElement?.isSensitiveInput ||
    (action.verb === 'type' &&
      targetElement &&
      CREDENTIAL_TEXT_RE.test(`${targetElement.name} ${targetElement.idAttr ?? ''}`))
  ) {
    return {
      safetyClass: 'credential_sensitive',
      allowImmediate: false,
      requiresApproval: true,
      reason: `Credential/sensitive input '${targetElement?.name || targetElement?.refId}' requires human takeover (never auto-typed or screenshotted)`,
      classifierSource: 'deterministic',
    };
  }

  // Deterministic hard check: external submit / destructive button or Enter-submit
  const isDeterministicSubmit =
    Boolean(targetElement?.isSubmitLike) ||
    (action.verb === 'click' &&
      Boolean(targetElement && SUBMIT_NAME_RE.test(targetElement.name || ''))) ||
    (action.verb === 'press' &&
      action.key === 'Enter' &&
      Boolean(
        targetElement?.isSubmitLike ||
          targetElement?.tagName === 'input' ||
          targetElement?.tagName === 'button' ||
          targetElement?.role === 'textbox',
      ));

  if (isDeterministicSubmit) {
    return {
      safetyClass: 'high_risk_submit',
      allowImmediate: false,
      requiresApproval: true,
      reason: `High-risk submit action on '${targetElement?.name || action.rawLine}' requires explicit human approval (countdown auto-send is forbidden)`,
      classifierSource: 'deterministic',
    };
  }

  // Optional explicit `fastDecision` model role classification (strictly via RoleRequestService + budget hold)
  if (input.useFastDecisionModel && input.roleRequestService) {
    try {
      const roleRes = await input.roleRequestService.executeRoleRequest({
        role: 'fastDecision',
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        stream: false,
        maxTokens: 96,
        temperature: 0,
        allowPlayground: true,
        signal: input.signal,
        messages: [
          {
            role: 'system',
            content:
              'Classify a single browser action line as JSON: {"safetyClass":"safe_interactive"|"high_risk_submit"|"forbidden","reason":"..."}. Mark any form submission, payment, deletion, or external send as high_risk_submit.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              url: input.pageUrl ?? '',
              title: input.pageTitle ?? '',
              action: action.rawLine,
              element: targetElement
                ? {
                    role: targetElement.role,
                    name: targetElement.name,
                    tagName: targetElement.tagName,
                    isSubmitLike: targetElement.isSubmitLike,
                  }
                : null,
            }),
          },
        ],
      });

      const raw = (roleRes.response.content || '').trim();
      let modelClass: 'safe_interactive' | 'high_risk_submit' | 'forbidden' = 'safe_interactive';
      let modelReason = 'Fast decision approved interactive step';
      try {
        const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
        const parsed = JSON.parse(fenced ? fenced[1].trim() : raw) as Record<string, unknown>;
        if (
          parsed.safetyClass === 'high_risk_submit' ||
          parsed.safetyClass === 'forbidden' ||
          parsed.safetyClass === 'safe_interactive'
        ) {
          modelClass = parsed.safetyClass;
        }
        if (typeof parsed.reason === 'string' && parsed.reason.trim()) {
          modelReason = parsed.reason.trim();
        }
      } catch {
        if (/high_risk_submit|submit|forbidden/i.test(raw)) {
          modelClass = 'high_risk_submit';
          modelReason = raw.slice(0, 140);
        }
      }

      const fallbackUsed = Boolean(roleRes.fallbackUsed);
      const roleUsed: ModelRole = roleRes.resolvedRole ?? 'fastDecision';
      const classifierSource = fallbackUsed
        ? 'default_route_fallback'
        : 'fast_decision_model';

      return {
        safetyClass: modelClass,
        allowImmediate: modelClass === 'safe_interactive',
        requiresApproval: modelClass !== 'safe_interactive',
        reason: modelReason,
        classifierSource,
        modelUsed: roleRes.modelUsed,
        roleUsed,
        fallbackUsed,
        costMicroUsd: roleRes.actualMicroUsd,
      };
    } catch (err) {
      // Fail-safe: if budget exceeded or model failed, do NOT silently upgrade; surface deterministic conservative result
      const msg = err instanceof Error ? err.message : String(err);
      if (/DAILY_BUDGET_EXCEEDED/i.test(msg)) {
        return {
          safetyClass: 'forbidden',
          allowImmediate: false,
          requiresApproval: true,
          reason: msg,
          classifierSource: 'deterministic',
        };
      }
    }
  }

  return {
    safetyClass: 'safe_interactive',
    allowImmediate: true,
    requiresApproval: false,
    reason: `Safe interactive ${action.verb} on verified element`,
    classifierSource: 'deterministic',
  };
}
