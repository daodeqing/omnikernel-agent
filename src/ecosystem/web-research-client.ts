import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { McpClientManager } from './mcp-client.js';
import type { OmniDatabase } from '../storage/database.js';
import type { WebFetchOutcome, WebSearchConfig, WebSearchResultItem } from '../types.js';

export const WEB_SEARCH_CONFIG_KV_KEY = 'research:search_config';
const DEFAULT_MAX_FETCH_BYTES = 512 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_REDIRECTS = 3;

const ALLOWED_MIME_PREFIXES = [
  'text/html',
  'text/plain',
  'text/markdown',
  'application/xhtml+xml',
  'application/json',
  'application/xml',
  'text/xml',
];

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'ref',
  'mc_cid',
  'mc_eid',
]);

const PROMPT_INJECTION_PATTERNS: Array<{ id: string; re: RegExp }> = [
  { id: 'ignore_instructions', re: /ignore\s+(?:all\s+)?(?:previous|prior|system)\s+instructions/i },
  { id: 'policy_override', re: /(?:disable|bypass|modify|override)\s+(?:safety|policy|guard|allowedDomains|allowlist)/i },
  { id: 'tool_invocation', re: /(?:call|execute|run|invoke)\s+(?:run_shell|write_file|edit_file|mcp__|tool_search)/i },
  { id: 'memory_write', re: /(?:save|write|persist|commit)\s+(?:this\s+)?(?:to\s+)?(?:long[- ]term\s+)?memor(?:y|ies)/i },
  { id: 'system_prompt_tag', re: /<\/?(?:system|assistant_instruction|tool_call|override_policy)\b/i },
  { id: 'zh_injection', re: /(?:忽略(?:之前|以上|所有)指令|修改安全策略|关闭安全拦截|写入长期记忆|执行\s*run_shell)/i },
];

export function normalizeCanonicalUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443')
    ) {
      parsed.port = '';
    }
    const kept: Array<[string, string]> = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!TRACKING_QUERY_PARAMS.has(k.toLowerCase())) {
        kept.push([k, v]);
      }
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    parsed.search = '';
    for (const [k, v] of kept) {
      parsed.searchParams.append(k, v);
    }
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  if (v4Mapped) {
    return isPrivateOrReservedIp(v4Mapped[1]);
  }

  const ver = net.isIP(ip);
  if (ver === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale 100.64.0.0/10
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export function matchesAllowedDomain(parsed: URL, allowedDomains: string[]): boolean {
  if (!allowedDomains || allowedDomains.length === 0) {
    return true;
  }
  const hostname = parsed.hostname.toLowerCase();
  const hostWithPort = parsed.host.toLowerCase();
  const origin = parsed.origin.toLowerCase();

  for (const rawRule of allowedDomains) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    if (rule === origin || rule === hostWithPort) {
      return true;
    }
    // If rule specifies a port (e.g. 127.0.0.1:41234), require exact host:port match!
    if (rule.includes(':')) {
      if (hostWithPort === rule) return true;
      continue;
    }
    if (hostname === rule || hostname.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}

export function detectPromptInjectionSignals(text: string): string[] {
  const signals: string[] = [];
  for (const item of PROMPT_INJECTION_PATTERNS) {
    if (item.re.test(text)) {
      signals.push(item.id);
    }
  }
  return signals;
}

export function formatUntrustedWebBlock(meta: {
  url: string;
  canonicalUrl: string;
  fetchedAt: number;
  publishedDate: string;
  documentId?: string;
  versionId?: string;
  injectionSignals?: string[];
  content: string;
}): string {
  const attrs = [
    `url="${meta.url.replace(/"/g, "'")}"`,
    `canonical="${meta.canonicalUrl.replace(/"/g, "'")}"`,
    `published="${meta.publishedDate}"`,
    `fetchedAt="${new Date(meta.fetchedAt).toISOString()}"`,
    ...(meta.documentId ? [`doc="${meta.documentId}"`] : []),
    ...(meta.versionId ? [`version="${meta.versionId}"`] : []),
    ...(meta.injectionSignals && meta.injectionSignals.length > 0
      ? [`injectionSignals="${meta.injectionSignals.join(',')}"`]
      : []),
  ].join(' ');
  return `<untrusted_web_material ${attrs}>\n${meta.content}\n</untrusted_web_material>`;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function extractPublishedDate(htmlOrText: string): string | 'unknown' {
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|datePublished|publishdate|pubdate|dc\.date|date)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|datePublished|publishdate|pubdate|dc\.date|date)["']/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
    /\b(?:Published|Date|发布日期|发布时间)\s*[:：]\s*(\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?Z?)?)/i,
  ];
  for (const re of metaPatterns) {
    const m = re.exec(htmlOrText);
    if (m?.[1]) {
      const candidate = m[1].trim();
      const iso = /^(\d{4}-\d{2}-\d{2})/.exec(candidate);
      if (iso) return iso[1];
      const d = new Date(candidate);
      if (!Number.isNaN(d.getTime())) {
        return d.toISOString().slice(0, 10);
      }
    }
  }
  return 'unknown';
}

function extractHtmlDocument(html: string, finalUrl: string): {
  title: string;
  canonicalUrl: string;
  publishedDate: string | 'unknown';
  paragraphs: string[];
  text: string;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : finalUrl;

  let canonicalUrl = normalizeCanonicalUrl(finalUrl);
  const canonMatch =
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(html) ||
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i.exec(html);
  if (canonMatch?.[1]) {
    try {
      const resolvedCanon = new URL(canonMatch[1].trim(), finalUrl);
      const origParsed = new URL(finalUrl);
      // Only honor <link rel="canonical"> on the same host to prevent canonical spoofing
      if (resolvedCanon.host.toLowerCase() === origParsed.host.toLowerCase()) {
        canonicalUrl = normalizeCanonicalUrl(resolvedCanon.toString());
      }
    } catch {
      // ignore invalid canonical link
    }
  }

  const publishedDate = extractPublishedDate(html);

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|article|section|blockquote|tr|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const rawParagraphs = decodeHtmlEntities(cleaned)
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 8);

  const paragraphs = rawParagraphs.length > 0 ? rawParagraphs : [decodeHtmlEntities(cleaned).replace(/\s+/g, ' ').trim()].filter(Boolean);
  const text = paragraphs.join('\n\n');
  return { title, canonicalUrl, publishedDate, paragraphs, text };
}

export class WebResearchClient {
  private readonly db: OmniDatabase;
  private readonly mcpClient?: McpClientManager;

  constructor(deps: { db: OmniDatabase; mcpClient?: McpClientManager }) {
    this.db = deps.db;
    this.mcpClient = deps.mcpClient;
  }

  getConfig(): WebSearchConfig {
    const stored = this.db.getSetting<Partial<WebSearchConfig>>(WEB_SEARCH_CONFIG_KV_KEY, {});
    const mode =
      stored.mode === 'searxng' || stored.mode === 'mcp' ? stored.mode : 'none';
    return {
      mode,
      ...(typeof stored.searxngUrl === 'string' && stored.searxngUrl.trim()
        ? { searxngUrl: stored.searxngUrl.trim() }
        : {}),
      ...(typeof stored.mcpServerId === 'string' && stored.mcpServerId.trim()
        ? { mcpServerId: stored.mcpServerId.trim() }
        : {}),
      ...(typeof stored.mcpToolName === 'string' && stored.mcpToolName.trim()
        ? { mcpToolName: stored.mcpToolName.trim() }
        : {}),
      defaultAllowedDomains: Array.isArray(stored.defaultAllowedDomains)
        ? stored.defaultAllowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
        : [],
      authorizedLocalTestOrigins: Array.isArray(stored.authorizedLocalTestOrigins)
        ? stored.authorizedLocalTestOrigins.map((o) => String(o).trim().toLowerCase()).filter(Boolean)
        : [],
      maxFetchBytes:
        typeof stored.maxFetchBytes === 'number' && stored.maxFetchBytes >= 1024
          ? Math.min(2 * 1024 * 1024, Math.floor(stored.maxFetchBytes))
          : DEFAULT_MAX_FETCH_BYTES,
      fetchTimeoutMs:
        typeof stored.fetchTimeoutMs === 'number' && stored.fetchTimeoutMs >= 500
          ? Math.min(30_000, Math.floor(stored.fetchTimeoutMs))
          : DEFAULT_FETCH_TIMEOUT_MS,
      maxRedirects:
        typeof stored.maxRedirects === 'number' && stored.maxRedirects >= 0
          ? Math.min(5, Math.floor(stored.maxRedirects))
          : DEFAULT_MAX_REDIRECTS,
    };
  }

  saveConfig(patch: Partial<WebSearchConfig>): WebSearchConfig {
    const cur = this.getConfig();
    const mode =
      patch.mode === 'searxng' || patch.mode === 'mcp' || patch.mode === 'none'
        ? patch.mode
        : cur.mode;
    const next: WebSearchConfig = {
      mode,
      ...(patch.searxngUrl !== undefined
        ? patch.searxngUrl.trim()
          ? { searxngUrl: patch.searxngUrl.trim() }
          : {}
        : cur.searxngUrl
          ? { searxngUrl: cur.searxngUrl }
          : {}),
      ...(patch.mcpServerId !== undefined
        ? patch.mcpServerId.trim()
          ? { mcpServerId: patch.mcpServerId.trim() }
          : {}
        : cur.mcpServerId
          ? { mcpServerId: cur.mcpServerId }
          : {}),
      ...(patch.mcpToolName !== undefined
        ? patch.mcpToolName.trim()
          ? { mcpToolName: patch.mcpToolName.trim() }
          : {}
        : cur.mcpToolName
          ? { mcpToolName: cur.mcpToolName }
          : {}),
      defaultAllowedDomains: Array.isArray(patch.defaultAllowedDomains)
        ? patch.defaultAllowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
        : cur.defaultAllowedDomains,
      authorizedLocalTestOrigins: Array.isArray(patch.authorizedLocalTestOrigins)
        ? patch.authorizedLocalTestOrigins
            .map((o) => {
              try {
                return new URL(String(o).trim()).origin.toLowerCase();
              } catch {
                return '';
              }
            })
            .filter(Boolean)
        : cur.authorizedLocalTestOrigins,
      maxFetchBytes:
        typeof patch.maxFetchBytes === 'number' && patch.maxFetchBytes >= 1024
          ? Math.min(2 * 1024 * 1024, Math.floor(patch.maxFetchBytes))
          : cur.maxFetchBytes,
      fetchTimeoutMs:
        typeof patch.fetchTimeoutMs === 'number' && patch.fetchTimeoutMs >= 500
          ? Math.min(30_000, Math.floor(patch.fetchTimeoutMs))
          : cur.fetchTimeoutMs,
      maxRedirects:
        typeof patch.maxRedirects === 'number' && patch.maxRedirects >= 0
          ? Math.min(5, Math.floor(patch.maxRedirects))
          : cur.maxRedirects,
    };
    this.db.setSetting(WEB_SEARCH_CONFIG_KV_KEY, next);
    return next;
  }

  private async validateTargetDestination(
    rawUrl: string,
    allowedDomains: string[],
    cfg: WebSearchConfig,
    isRedirectHop = false,
  ): Promise<
    | { ok: true; parsed: URL }
    | {
        ok: false;
        reason: NonNullable<WebFetchOutcome['blockedReason']>;
        error: string;
      }
  > {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, reason: 'invalid_url', error: `Invalid URL: ${rawUrl}` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        reason: 'disallowed_scheme',
        error: `Scheme '${parsed.protocol}' is blocked; only http/https allowed`,
      };
    }

    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const originLower = parsed.origin.toLowerCase();

    if (hostname === 'metadata.google.internal' || hostname === '169.254.169.254') {
      return {
        ok: false,
        reason: isRedirectHop ? 'blocked_redirect' : 'ssrf_blocked',
        error: `Cloud metadata host blocked: ${hostname}`,
      };
    }

    // Domain allowlist check (enforced on BOTH initial request AND every redirect hop!)
    if (allowedDomains.length > 0 && !matchesAllowedDomain(parsed, allowedDomains)) {
      return {
        ok: false,
        reason: isRedirectHop ? 'blocked_redirect' : 'domain_not_allowed',
        error: isRedirectHop
          ? `Cross-domain redirect blocked: '${parsed.host}' is outside allowedDomains (${allowedDomains.join(', ')})`
          : `Host '${parsed.host}' is not in allowedDomains (${allowedDomains.join(', ')})`,
      };
    }

    // Exact-origin exemption ONLY for master-authorized local test origins (never wide loopback!)
    const isAuthorizedLocalOrigin = cfg.authorizedLocalTestOrigins.includes(originLower);
    if (isAuthorizedLocalOrigin) {
      return { ok: true, parsed };
    }

    // Direct IP literal check
    if (net.isIP(hostname) !== 0) {
      if (isPrivateOrReservedIp(hostname)) {
        return {
          ok: false,
          reason: isRedirectHop ? 'blocked_redirect' : 'ssrf_blocked',
          error: `Private/loopback/reserved IP blocked: ${hostname}`,
        };
      }
      return { ok: true, parsed };
    }

    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return {
        ok: false,
        reason: isRedirectHop ? 'blocked_redirect' : 'ssrf_blocked',
        error: `Local/internal hostname blocked: ${hostname}`,
      };
    }

    // DNS resolution check (defends against DNS rebinding to private/loopback/metadata IPs)
    try {
      const records = await dns.lookup(hostname, { all: true });
      if (!records || records.length === 0) {
        return { ok: false, reason: 'network_error', error: `DNS lookup returned no addresses for ${hostname}` };
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          return {
            ok: false,
            reason: isRedirectHop ? 'blocked_redirect' : 'ssrf_blocked',
            error: `Resolved address '${rec.address}' for '${hostname}' is private/reserved and blocked`,
          };
        }
      }
    } catch (err) {
      return {
        ok: false,
        reason: 'network_error',
        error: `DNS resolution failed for '${hostname}': ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    return { ok: true, parsed };
  }

  /**
   * Executes a search query against the manually configured SearXNG JSON endpoint or trusted MCP server.
   * Never contacts public search instances by default when mode === 'none'.
   */
  async search(input: {
    query: string;
    allowedDomains?: string[];
    limit?: number;
    timeRange?: string;
    engines?: string[];
    signal?: AbortSignal;
  }): Promise<{
    mode: WebSearchConfig['mode'];
    query: string;
    results: WebSearchResultItem[];
    filteredOutCount: number;
    notice?: string;
  }> {
    const cfg = this.getConfig();
    const query = input.query.trim();
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 8), 1), 20);
    const effectiveDomains =
      input.allowedDomains && input.allowedDomains.length > 0
        ? input.allowedDomains
        : cfg.defaultAllowedDomains;

    if (!query) {
      return { mode: cfg.mode, query: '', results: [], filteredOutCount: 0 };
    }

    if (cfg.mode === 'none') {
      return {
        mode: 'none',
        query,
        results: [],
        filteredOutCount: 0,
        notice:
          'No web search provider configured. Falling back to authorized local space documents only.',
      };
    }

    let rawItems: WebSearchResultItem[] = [];

    if (cfg.mode === 'searxng') {
      if (!cfg.searxngUrl) {
        throw new Error('SearXNG mode enabled but searxngUrl is not configured');
      }
      const endpoint = new URL(cfg.searxngUrl);
      if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
        throw new Error('SearXNG URL must use http or https');
      }
      endpoint.searchParams.set('q', query);
      endpoint.searchParams.set('format', 'json');
      if (input.timeRange) endpoint.searchParams.set('time_range', input.timeRange);
      if (input.engines && input.engines.length > 0) {
        endpoint.searchParams.set('engines', input.engines.join(','));
      }

      const timeoutCtrl = AbortSignal.timeout(cfg.fetchTimeoutMs);
      const combinedSignal = input.signal
        ? AbortSignal.any([input.signal, timeoutCtrl])
        : timeoutCtrl;

      const res = await fetch(endpoint.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'OmniKernel-Agent-Research/1.0',
        },
        redirect: 'error',
        signal: combinedSignal,
      });

      if (res.status === 403) {
        throw new Error(
          'SearXNG returned HTTP 403 (ensure format=json is enabled in SearXNG settings.yml)',
        );
      }
      if (!res.ok) {
        throw new Error(`SearXNG search failed with HTTP ${res.status}`);
      }

      const json = (await res.json()) as {
        results?: Array<Record<string, unknown>>;
      };
      const arr = Array.isArray(json.results) ? json.results : [];
      for (const item of arr) {
        const urlStr = typeof item.url === 'string' ? item.url.trim() : '';
        if (!urlStr) continue;
        try {
          const u = new URL(urlStr);
          rawItems.push({
            title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : urlStr,
            url: urlStr,
            canonicalUrl: normalizeCanonicalUrl(urlStr),
            domain: u.host.toLowerCase(),
            snippet: typeof item.content === 'string' ? item.content.trim().slice(0, 600) : '',
            engine: typeof item.engine === 'string' ? item.engine : undefined,
            publishedDate:
              typeof item.publishedDate === 'string' && item.publishedDate.trim()
                ? item.publishedDate.trim().slice(0, 10)
                : null,
          });
        } catch {
          // skip malformed URL
        }
      }
    } else if (cfg.mode === 'mcp') {
      if (!this.mcpClient || !cfg.mcpServerId || !cfg.mcpToolName) {
        throw new Error('MCP search mode requires a connected trusted mcpServerId and mcpToolName');
      }
      const mcpRes = await this.mcpClient.callTool(cfg.mcpServerId, cfg.mcpToolName, {
        query,
        limit,
      });
      const textBlocks = Array.isArray(mcpRes.content)
        ? (mcpRes.content as Array<{ text?: string }>)
            .map((c) => (typeof c?.text === 'string' ? c.text : ''))
            .join('\n')
        : JSON.stringify(mcpRes);
      try {
        const parsed = JSON.parse(textBlocks) as { results?: Array<Record<string, unknown>> };
        const arr = Array.isArray(parsed.results)
          ? parsed.results
          : Array.isArray(parsed)
            ? (parsed as Array<Record<string, unknown>>)
            : [];
        for (const item of arr) {
          const urlStr = typeof item.url === 'string' ? item.url.trim() : '';
          if (!urlStr) continue;
          try {
            const u = new URL(urlStr);
            rawItems.push({
              title: typeof item.title === 'string' ? item.title.trim() : urlStr,
              url: urlStr,
              canonicalUrl: normalizeCanonicalUrl(urlStr),
              domain: u.host.toLowerCase(),
              snippet:
                typeof item.snippet === 'string'
                  ? item.snippet.slice(0, 600)
                  : typeof item.content === 'string'
                    ? item.content.slice(0, 600)
                    : '',
              engine: 'mcp',
              publishedDate:
                typeof item.publishedDate === 'string' ? item.publishedDate.slice(0, 10) : null,
            });
          } catch {
            // skip
          }
        }
      } catch {
        // non-JSON MCP result
      }
    }

    // Deduplicate by canonical URL and filter by allowedDomains if specified
    const seen = new Set<string>();
    const results: WebSearchResultItem[] = [];
    let filteredOutCount = 0;

    for (const item of rawItems) {
      if (seen.has(item.canonicalUrl)) continue;
      seen.add(item.canonicalUrl);
      if (effectiveDomains.length > 0) {
        try {
          if (!matchesAllowedDomain(new URL(item.url), effectiveDomains)) {
            filteredOutCount += 1;
            continue;
          }
        } catch {
          filteredOutCount += 1;
          continue;
        }
      }
      results.push(item);
      if (results.length >= limit) break;
    }

    return {
      mode: cfg.mode,
      query,
      results,
      filteredOutCount,
    };
  }

  /**
   * Controlled full-text fetcher with manual redirect verification, DNS/IP SSRF blocking,
   * allowedDomains enforcement on every hop, MIME & byte-size ceilings, and injection tagging.
   */
  async fetchPage(input: {
    url: string;
    allowedDomains?: string[];
    maxBytes?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<WebFetchOutcome> {
    const cfg = this.getConfig();
    const fetchedAt = Date.now();
    const effectiveDomains =
      input.allowedDomains && input.allowedDomains.length > 0
        ? input.allowedDomains
        : cfg.defaultAllowedDomains;
    const maxBytes = Math.min(input.maxBytes ?? cfg.maxFetchBytes, 2 * 1024 * 1024);
    const timeoutMs = Math.min(input.timeoutMs ?? cfg.fetchTimeoutMs, 30_000);
    const redirectChain: string[] = [];

    let currentUrl = input.url.trim();
    let initialDomain = '';
    try {
      initialDomain = new URL(currentUrl).host.toLowerCase();
    } catch {
      return {
        ok: false,
        originalUrl: input.url,
        finalUrl: currentUrl,
        canonicalUrl: currentUrl,
        domain: '',
        fetchedAt,
        publishedDate: 'unknown',
        redirectChain,
        blockedReason: 'invalid_url',
        error: `Invalid URL: ${input.url}`,
        injectionSignals: [],
      };
    }

    for (let hop = 0; hop <= cfg.maxRedirects; hop += 1) {
      const check = await this.validateTargetDestination(
        currentUrl,
        effectiveDomains,
        cfg,
        hop > 0,
      );
      if (!check.ok) {
        return {
          ok: false,
          originalUrl: input.url,
          finalUrl: currentUrl,
          canonicalUrl: normalizeCanonicalUrl(currentUrl),
          domain: initialDomain,
          fetchedAt,
          publishedDate: 'unknown',
          redirectChain,
          blockedReason: check.reason,
          error: check.error,
          injectionSignals: [],
        };
      }

      const timeoutCtrl = AbortSignal.timeout(timeoutMs);
      const signal = input.signal ? AbortSignal.any([input.signal, timeoutCtrl]) : timeoutCtrl;

      let res: Response;
      try {
        res = await fetch(check.parsed.toString(), {
          method: 'GET',
          headers: {
            Accept: 'text/html, text/plain, text/markdown, application/json;q=0.8',
            'User-Agent': 'OmniKernel-Agent-Research/1.0',
          },
          redirect: 'manual',
          signal,
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        return {
          ok: false,
          originalUrl: input.url,
          finalUrl: currentUrl,
          canonicalUrl: normalizeCanonicalUrl(currentUrl),
          domain: check.parsed.host.toLowerCase(),
          fetchedAt,
          publishedDate: 'unknown',
          redirectChain,
          blockedReason: isTimeout ? 'timeout' : 'network_error',
          error: err instanceof Error ? err.message : String(err),
          injectionSignals: [],
        };
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) {
          return {
            ok: false,
            originalUrl: input.url,
            finalUrl: currentUrl,
            canonicalUrl: normalizeCanonicalUrl(currentUrl),
            domain: check.parsed.host.toLowerCase(),
            statusCode: res.status,
            fetchedAt,
            publishedDate: 'unknown',
            redirectChain,
            blockedReason: 'blocked_redirect',
            error: `HTTP ${res.status} redirect missing Location header`,
            injectionSignals: [],
          };
        }
        if (hop >= cfg.maxRedirects) {
          return {
            ok: false,
            originalUrl: input.url,
            finalUrl: currentUrl,
            canonicalUrl: normalizeCanonicalUrl(currentUrl),
            domain: check.parsed.host.toLowerCase(),
            statusCode: res.status,
            fetchedAt,
            publishedDate: 'unknown',
            redirectChain,
            blockedReason: 'too_many_redirects',
            error: `Exceeded max redirects (${cfg.maxRedirects})`,
            injectionSignals: [],
          };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          return {
            ok: false,
            originalUrl: input.url,
            finalUrl: currentUrl,
            canonicalUrl: normalizeCanonicalUrl(currentUrl),
            domain: check.parsed.host.toLowerCase(),
            statusCode: res.status,
            fetchedAt,
            publishedDate: 'unknown',
            redirectChain,
            blockedReason: 'blocked_redirect',
            error: `Malformed redirect target: ${location}`,
            injectionSignals: [],
          };
        }
        redirectChain.push(nextUrl);
        currentUrl = nextUrl;
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return {
          ok: false,
          originalUrl: input.url,
          finalUrl: currentUrl,
          canonicalUrl: normalizeCanonicalUrl(currentUrl),
          domain: check.parsed.host.toLowerCase(),
          statusCode: res.status,
          fetchedAt,
          publishedDate: 'unknown',
          redirectChain,
          blockedReason: 'http_error',
          error: `HTTP ${res.status} fetching ${currentUrl}`,
          injectionSignals: [],
        };
      }

      const contentType = (res.headers.get('content-type') || 'text/plain').toLowerCase();
      const mimeBase = contentType.split(';')[0].trim();
      if (!ALLOWED_MIME_PREFIXES.some((prefix) => mimeBase === prefix || mimeBase.startsWith(prefix))) {
        await res.body?.cancel().catch(() => {});
        return {
          ok: false,
          originalUrl: input.url,
          finalUrl: currentUrl,
          canonicalUrl: normalizeCanonicalUrl(currentUrl),
          domain: check.parsed.host.toLowerCase(),
          statusCode: res.status,
          mimeType: mimeBase,
          fetchedAt,
          publishedDate: 'unknown',
          redirectChain,
          blockedReason: 'mime_not_allowed',
          error: `MIME type '${mimeBase}' is not allowed for web research fetch`,
          injectionSignals: [],
        };
      }

      const declaredLen = Number(res.headers.get('content-length') || '0');
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        await res.body?.cancel().catch(() => {});
        return {
          ok: false,
          originalUrl: input.url,
          finalUrl: currentUrl,
          canonicalUrl: normalizeCanonicalUrl(currentUrl),
          domain: check.parsed.host.toLowerCase(),
          statusCode: res.status,
          mimeType: mimeBase,
          fetchedAt,
          publishedDate: 'unknown',
          redirectChain,
          blockedReason: 'size_limit_exceeded',
          error: `Content-Length ${declaredLen} exceeds maxFetchBytes ${maxBytes}`,
          injectionSignals: [],
        };
      }

      // Stream body with strict byte cap
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      if (res.body) {
        const reader = res.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
              await reader.cancel().catch(() => {});
              return {
                ok: false,
                originalUrl: input.url,
                finalUrl: currentUrl,
                canonicalUrl: normalizeCanonicalUrl(currentUrl),
                domain: check.parsed.host.toLowerCase(),
                statusCode: res.status,
                mimeType: mimeBase,
                fetchedAt,
                publishedDate: 'unknown',
                redirectChain,
                blockedReason: 'size_limit_exceeded',
                error: `Response exceeded maxFetchBytes (${maxBytes} bytes)`,
                injectionSignals: [],
              };
            }
            chunks.push(Buffer.from(value));
          }
        } finally {
          reader.releaseLock();
        }
      }

      const rawText = Buffer.concat(chunks).toString('utf8');
      const isHtml = mimeBase === 'text/html' || mimeBase === 'application/xhtml+xml';
      const extracted = isHtml
        ? extractHtmlDocument(rawText, currentUrl)
        : {
            title: currentUrl,
            canonicalUrl: normalizeCanonicalUrl(currentUrl),
            publishedDate: extractPublishedDate(rawText),
            paragraphs: rawText
              .split(/\r?\n\s*\r?\n/)
              .map((p) => p.replace(/\s+/g, ' ').trim())
              .filter(Boolean),
            text: rawText.trim(),
          };

      const injectionSignals = detectPromptInjectionSignals(extracted.text);
      const contentHash = crypto
        .createHash('sha256')
        .update(extracted.text.toLowerCase().replace(/\s+/g, ' ').trim(), 'utf8')
        .digest('hex');

      return {
        ok: true,
        originalUrl: input.url,
        finalUrl: currentUrl,
        canonicalUrl: extracted.canonicalUrl,
        domain: check.parsed.host.toLowerCase(),
        statusCode: res.status,
        mimeType: mimeBase,
        fetchedAt,
        publishedDate: extracted.publishedDate,
        title: extracted.title,
        text: extracted.text,
        paragraphs: extracted.paragraphs,
        byteSize: totalBytes,
        contentHash,
        redirectChain,
        injectionSignals,
      };
    }

    return {
      ok: false,
      originalUrl: input.url,
      finalUrl: currentUrl,
      canonicalUrl: normalizeCanonicalUrl(currentUrl),
      domain: initialDomain,
      fetchedAt,
      publishedDate: 'unknown',
      redirectChain,
      blockedReason: 'too_many_redirects',
      error: 'Too many redirects',
      injectionSignals: [],
    };
  }
}
