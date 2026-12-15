import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpAppInstanceView } from '../../types.js';
import { type DaemonRouteContext, decodeSegment, sendJson } from './context.js';

export class McpAppSandboxError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'McpAppSandboxError';
    this.status = status;
    this.code = code;
  }
}

interface StoredMcpAppInstance {
  view: McpAppInstanceView;
  renderTicket: string | null;
  sanitizedHtml: string | null;
  expiresAt: number;
}

const ALLOWED_MCP_APP_MSG_TYPES = new Set([
  'mcp_app:ready',
  'mcp_app:filter',
  'mcp_app:action_request',
  'mcp_app:resize',
]);

function stripHtmlForFallback(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeMcpAppHtml(rawHtml: string, instanceId: string, nonce: string): string {
  // Strip any external scripts, external stylesheets/links, nested frames, base tags, objects, or inline event handlers
  let cleaned = rawHtml
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:|\/\/)[^>]*>/gi, '')
    .replace(/<(?:iframe|object|embed|applet|base|meta[^>]+http-equiv\s*=\s*["']?refresh)[^>]*>(?:[\s\S]*?<\/(?:iframe|object|embed|applet)>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*["']\s*(?:https?:|javascript:)[^"']*["']/gi, 'href="#blocked-external"')
    .replace(/action\s*=\s*["']\s*(?:https?:|\/\/)[^"']*["']/gi, 'action="#blocked-external"');

  // Attach strict per-render nonce to remaining inline <script> tags, stripping any foreign nonce
  cleaned = cleaned.replace(/<script\b([^>]*)>/gi, (_m, attrs: string) => {
    const safeAttrs = attrs.replace(/\bnonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').trim();
    return `<script nonce="${nonce}"${safeAttrs ? ` ${safeAttrs}` : ''}>`;
  });

  // Strict isolated bridge script: NO daemon token, NO Tauri IPC, NO direct MCP tool calls
  const bridgeScript = `<script nonce="${nonce}">
(function(){
  try { delete window.__OMNIKERNEL_DAEMON__; } catch (_) {}
  try { delete window.__TAURI__; } catch (_) {}
  try { delete window.__TAURI_INTERNALS__; } catch (_) {}
  var INSTANCE_ID = ${JSON.stringify(instanceId)};
  var NONCE = ${JSON.stringify(nonce)};
  var ALLOWED = { 'mcp_app:ready': 1, 'mcp_app:filter': 1, 'mcp_app:action_request': 1, 'mcp_app:resize': 1 };
  window.__MCP_APP_HOST__ = Object.freeze({
    instanceId: INSTANCE_ID,
    post: function(type, payload) {
      if (!ALLOWED[type]) throw new Error('Disallowed MCP App message type: ' + type);
      window.parent.postMessage({
        type: type,
        sourceInstanceId: INSTANCE_ID,
        nonce: NONCE,
        payload: payload || {}
      }, '*');
    }
  });
  window.parent.postMessage({
    type: 'mcp_app:ready',
    sourceInstanceId: INSTANCE_ID,
    nonce: NONCE,
    payload: { readOnly: true }
  }, '*');
})();
</script>`;

  if (/<\/head>/i.test(cleaned)) {
    return cleaned.replace(/<\/head>/i, `${bridgeScript}\n</head>`);
  }
  if (/<body[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<body[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${bridgeScript}</head><body>${cleaned}</body></html>`;
}

export class McpAppSandboxManager {
  private readonly instances = new Map<string, StoredMcpAppInstance>();

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, rec] of this.instances.entries()) {
      if (rec.expiresAt <= now) {
        this.instances.delete(id);
      }
    }
    while (this.instances.size > 128) {
      const oldest = this.instances.keys().next().value;
      if (!oldest) break;
      this.instances.delete(oldest);
    }
  }

  createRenderInstance(input: {
    serverId: string;
    resourceUri: string;
    sessionId: string;
    html: string;
    textFallback?: string;
    clientSupportsIsolation?: boolean;
    isolationAvailable?: boolean;
  }): McpAppInstanceView {
    this.pruneExpired();
    const now = Date.now();
    const instanceId = `mcpa_${crypto.randomBytes(8).toString('hex')}`;
    const textContent = (input.textFallback && input.textFallback.trim()) || stripHtmlForFallback(input.html);

    const canIsolate =
      input.clientSupportsIsolation !== false && input.isolationAvailable !== false;

    if (!canIsolate) {
      const view: McpAppInstanceView = {
        instanceId,
        serverId: input.serverId,
        resourceUri: input.resourceUri,
        sessionId: input.sessionId,
        renderMode: 'text_fallback',
        fallbackReason:
          input.clientSupportsIsolation === false
            ? 'CLIENT_UNSUPPORTED_TEXT_FALLBACK'
            : 'ISOLATION_UNAVAILABLE_TEXT_FALLBACK',
        iframeUrl: null,
        textContent,
        nonce: null,
        csp: null,
        filterState: {},
        createdAt: now,
      };
      this.instances.set(instanceId, {
        view,
        renderTicket: null,
        sanitizedHtml: null,
        expiresAt: now + 30 * 60_000,
      });
      return { ...view };
    }

    const nonce = crypto.randomBytes(16).toString('hex');
    const renderTicket = `rtk_${crypto.randomBytes(24).toString('hex')}`;
    const csp = [
      'sandbox allow-scripts',
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      'img-src data:',
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
    ].join('; ');
    const sanitizedHtml = sanitizeMcpAppHtml(input.html, instanceId, nonce);
    const view: McpAppInstanceView = {
      instanceId,
      serverId: input.serverId,
      resourceUri: input.resourceUri,
      sessionId: input.sessionId,
      renderMode: 'sandboxed_iframe',
      iframeUrl: `/sandbox/mcp-app/${encodeURIComponent(instanceId)}?ticket=${encodeURIComponent(renderTicket)}`,
      textContent,
      nonce,
      csp,
      filterState: {},
      createdAt: now,
    };
    this.instances.set(instanceId, {
      view,
      renderTicket,
      sanitizedHtml,
      expiresAt: now + 30 * 60_000,
    });
    return { ...view };
  }

  getInstance(instanceId: string): McpAppInstanceView | undefined {
    this.pruneExpired();
    const rec = this.instances.get(instanceId);
    return rec ? { ...rec.view, filterState: { ...rec.view.filterState } } : undefined;
  }

  listInstances(sessionId?: string): McpAppInstanceView[] {
    this.pruneExpired();
    const out: McpAppInstanceView[] = [];
    for (const rec of this.instances.values()) {
      if (!sessionId || rec.view.sessionId === sessionId) {
        out.push({ ...rec.view, filterState: { ...rec.view.filterState } });
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  validateRenderTicket(instanceId: string, ticket: string): boolean {
    this.pruneExpired();
    const rec = this.instances.get(instanceId);
    if (!rec || !rec.renderTicket || !ticket) return false;
    const a = Buffer.from(rec.renderTicket, 'utf8');
    const b = Buffer.from(ticket, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  serveSandboxedHtml(instanceId: string, ticket: string, res: ServerResponse): boolean {
    this.pruneExpired();
    const rec = this.instances.get(instanceId);
    if (!rec || rec.view.renderMode !== 'sandboxed_iframe' || !rec.sanitizedHtml || !rec.view.csp) {
      sendJson(res, 404, { error: 'MCP App sandbox instance not found' });
      return true;
    }
    if (!this.validateRenderTicket(instanceId, ticket)) {
      sendJson(res, 401, { error: 'Invalid MCP App render ticket' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': rec.view.csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    res.end(rec.sanitizedHtml);
    return true;
  }

  async handleMessage(
    ctx: DaemonRouteContext,
    instanceId: string,
    input: {
      type: string;
      sourceInstanceId?: string;
      nonce?: string;
      payload?: Record<string, unknown>;
      directToolCall?: boolean;
      waitForApprovalDecision?: boolean;
    },
  ): Promise<{
    ok: boolean;
    type: string;
    readOnly?: boolean;
    filterState?: Record<string, unknown>;
    approvalId?: string;
    status?: string;
    toolExecuted?: boolean;
    toolOutput?: unknown;
  }> {
    this.pruneExpired();
    const rec = this.instances.get(instanceId);
    if (!rec) {
      throw new McpAppSandboxError(404, 'INSTANCE_NOT_FOUND', `MCP App instance not found: ${instanceId}`);
    }
    if (input.directToolCall) {
      throw new McpAppSandboxError(
        403,
        'DIRECT_TOOL_CALL_FORBIDDEN',
        'MCP App sandbox views cannot directly invoke tools; actions must be forwarded to host SafetyGuard',
      );
    }
    if (!ALLOWED_MCP_APP_MSG_TYPES.has(input.type)) {
      throw new McpAppSandboxError(400, 'DISALLOWED_MESSAGE_TYPE', `Message type not allowed: ${input.type}`);
    }
    // Cross-instance isolation & cryptographic nonce check
    if (
      rec.view.renderMode === 'sandboxed_iframe' &&
      (input.sourceInstanceId !== instanceId || !input.nonce || input.nonce !== rec.view.nonce)
    ) {
      throw new McpAppSandboxError(
        403,
        'CROSS_INSTANCE_MESSAGE_REJECTED',
        'Rejected cross-instance or mismatched-nonce MCP App message',
      );
    }

    if (input.type === 'mcp_app:ready' || input.type === 'mcp_app:resize') {
      return { ok: true, type: input.type, readOnly: true };
    }

    if (input.type === 'mcp_app:filter') {
      const nextFilter =
        input.payload && typeof input.payload === 'object' ? { ...rec.view.filterState, ...input.payload } : {};
      rec.view.filterState = nextFilter;
      return {
        ok: true,
        type: 'mcp_app:filter',
        readOnly: true,
        filterState: { ...rec.view.filterState },
        toolExecuted: false,
      };
    }

    // mcp_app:action_request -> MUST ALWAYS pass through host SafetyGuard approval!
    const payload = input.payload ?? {};
    const toolName = typeof payload.toolName === 'string' ? payload.toolName.trim() : '';
    const toolArgs =
      payload.arguments && typeof payload.arguments === 'object' && !Array.isArray(payload.arguments)
        ? (payload.arguments as Record<string, unknown>)
        : {};
    if (!toolName) {
      throw new McpAppSandboxError(400, 'MISSING_TOOL_NAME', 'action_request requires payload.toolName');
    }

    const actionName = `mcp_app:${rec.view.serverId}:${toolName}`;
    const target = `${rec.view.serverId}/${toolName}`;
    const riskReason = `MCP App (${rec.view.resourceUri}) requested host action "${toolName}". Explicit SafetyGuard approval is required.`;
    const { approval, decisionPromise } = ctx.safetyGuard.requestApproval(
      rec.view.sessionId,
      actionName,
      toolArgs,
      riskReason,
      {
        actorId: 'local-master',
        spaceId: 'default-space',
        action: actionName,
        target,
      },
    );

    if (input.waitForApprovalDecision === false) {
      return {
        ok: false,
        type: 'mcp_app:action_request',
        approvalId: approval.id,
        status: 'pending_approval',
        toolExecuted: false,
      };
    }

    const decision = await decisionPromise;
    if (!decision.approved) {
      return {
        ok: false,
        type: 'mcp_app:action_request',
        approvalId: approval.id,
        status: 'rejected',
        toolExecuted: false,
      };
    }

    const verified = ctx.safetyGuard.verifyAndConsumeApproval(approval.id, {
      actorId: 'local-master',
      spaceId: 'default-space',
      sessionId: rec.view.sessionId,
      action: actionName,
      target,
      args: toolArgs,
      policyVersion: approval.policy_version ?? undefined,
    });
    if (!verified.valid) {
      throw new McpAppSandboxError(403, 'APPROVAL_INVALID', verified.reason || 'Approval invalid');
    }

    const toolOutput = await ctx.mcpClient.callTool(rec.view.serverId, toolName, toolArgs, {
      sessionId: rec.view.sessionId,
      spaceId: 'default-space',
      actorId: 'local-master',
      workspaceDir: ctx.resolveWorkspaceDir(rec.view.sessionId),
      permissionMode: 'workspace',
      approvalId: approval.id,
      policyVersion: approval.policy_version ?? undefined,
    });
    return {
      ok: true,
      type: 'mcp_app:action_request',
      approvalId: approval.id,
      status: 'approved_and_executed',
      toolExecuted: true,
      toolOutput,
    };
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

const DEFAULT_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#0d0f14"/>
  <polygon points="32,10 52,21 52,43 32,54 12,43 12,21" stroke="#58a6ff" stroke-width="3.5" fill="none"/>
  <circle cx="32" cy="32" r="7" fill="#58a6ff"/>
</svg>
`;

const FALLBACK_WEB_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>OmniKernel Agent</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; background: #0d0f14; color: #e6edf3; display: grid; place-items: center; min-height: 100vh; }
      main { max-width: 560px; padding: 24px; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; background: #141821; }
      code { background: #1b2130; padding: 2px 6px; border-radius: 4px; color: #58a6ff; }
    </style>
  </head>
  <body>
    <main>
      <h1>OmniKernel Agent</h1>
      <p>The local daemon is running, but the frontend bundle (<code>web/dist</code>) has not been built yet.</p>
      <p>Run <code>npm run build:web</code> and refresh this page.</p>
    </main>
  </body>
</html>
`;

function resolveWebDistDir(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const envDir = process.env.OMNIKERNEL_WEB_DIST_DIR?.trim();
  const candidates = [
    ...(envDir ? [path.resolve(envDir)] : []),
    path.resolve(moduleDir, 'web-dist'),
    path.resolve(moduleDir, '..', 'web-dist'),
    path.resolve(moduleDir, '..', 'web', 'dist'),
    path.resolve(moduleDir, '..', '..', 'web', 'dist'),
    path.resolve(moduleDir, '../../..', 'web', 'dist'),
    path.resolve(process.cwd(), 'web', 'dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

function resolveWebPublicFavicon(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const envDir = process.env.OMNIKERNEL_WEB_DIST_DIR?.trim();
  const candidates = [
    ...(envDir ? [path.resolve(envDir, 'favicon.svg')] : []),
    path.resolve(moduleDir, 'web-dist', 'favicon.svg'),
    path.resolve(moduleDir, '..', 'web-dist', 'favicon.svg'),
    path.resolve(moduleDir, '..', 'web', 'public', 'favicon.svg'),
    path.resolve(moduleDir, '..', '..', 'web', 'public', 'favicon.svg'),
    path.resolve(moduleDir, '../../..', 'web', 'public', 'favicon.svg'),
    path.resolve(process.cwd(), 'web', 'public', 'favicon.svg'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return file;
    }
  }
  return null;
}

function injectSandboxErrorHook(rawHtml: string, artifactId: string): string {
  const hookScript = `<script>
(function(){
  var aid = ${JSON.stringify(artifactId)};
  function formatArg(val) {
    if (typeof val === 'string') return val;
    if (val instanceof Error) return val.message || String(val);
    try { return JSON.stringify(val); } catch (_) { return String(val); }
  }
  ['log', 'warn', 'error'].forEach(function(lvl) {
    try {
      var orig = console && typeof console[lvl] === 'function' ? console[lvl].bind(console) : null;
      if (!orig) return;
      console[lvl] = function() {
        try {
          var parts = [];
          for (var i = 0; i < arguments.length; i++) parts.push(formatArg(arguments[i]));
          window.parent.postMessage({
            type: 'omnikernel:sandbox-console',
            artifactId: aid,
            level: lvl,
            message: parts.join(' ').slice(0, 1200),
            ts: Date.now()
          }, '*');
        } catch (_) {}
        return orig.apply(console, arguments);
      };
    } catch (_) {}
  });
  function postErr(msg, line, col, stack) {
    try {
      window.parent.postMessage({
        type: 'omnikernel:sandbox-error',
        artifactId: aid,
        message: String(msg || 'Runtime error'),
        line: Number(line) || 0,
        col: Number(col) || 0,
        stack: String(stack || '').slice(0, 1500)
      }, '*');
    } catch (_) {}
  }
  window.addEventListener('error', function(ev) {
    var msg = ev.message || (ev.error && ev.error.message) || 'Uncaught runtime error';
    var stack = ev.error && ev.error.stack ? ev.error.stack : '';
    postErr(msg, ev.lineno, ev.colno, stack);
  });
  window.addEventListener('unhandledrejection', function(ev) {
    var reason = ev.reason;
    var msg = reason && reason.message ? reason.message : String(reason || 'Unhandled rejection');
    var stack = reason && reason.stack ? reason.stack : '';
    postErr(msg, 0, 0, stack);
  });
})();
</script>`;

  if (/<\/head>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/head>/i, `${hookScript}\n</head>`);
  }
  if (/<body[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<body[^>]*>/i, (match) => `${match}\n${hookScript}`);
  }
  return `${hookScript}\n${rawHtml}`;
}

export function handleSandboxRoute(
  ctx: DaemonRouteContext,
  pathname: string,
  res: ServerResponse,
  url?: URL,
): void {
  if (pathname.startsWith('/sandbox/mcp-app/')) {
    const rawId = pathname.slice('/sandbox/mcp-app/'.length);
    const instanceId = decodeSegment(rawId.split('/')[0] || '');
    const ticket = url?.searchParams.get('ticket')?.trim() || '';
    ctx.mcpAppSandbox.serveSandboxedHtml(instanceId, ticket, res);
    return;
  }

  const rawId = pathname.slice('/sandbox/'.length);
  const artifactId = decodeSegment(rawId.split('/')[0] || '');
  const artifact = artifactId ? ctx.db.getArtifact(artifactId) : undefined;
  if (!artifact) {
    sendJson(res, 404, { error: 'Artifact not found' });
    return;
  }
  const entryPath = path.resolve(artifact.entry_file);
  if (!fs.existsSync(entryPath)) {
    sendJson(res, 404, { error: 'Artifact HTML file missing' });
    return;
  }
  const rawHtml = fs.readFileSync(entryPath, 'utf8');
  const html = injectSandboxErrorHook(rawHtml, artifact.id);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

export function handleSnapshotRoute(
  ctx: DaemonRouteContext,
  pathname: string,
  res: ServerResponse,
): void {
  const rawName = decodeSegment(pathname.slice('/snapshots/'.length));
  if (
    !rawName ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    rawName.includes('..') ||
    rawName !== path.basename(rawName)
  ) {
    sendJson(res, 400, { error: 'Invalid snapshot filename' });
    return;
  }

  const snapshotsDir = path.resolve(ctx.config.dataDir, 'snapshots');
  const resolvedFile = path.resolve(snapshotsDir, rawName);
  const rel = path.relative(snapshotsDir, resolvedFile);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    sendJson(res, 403, { error: 'Forbidden snapshot path' });
    return;
  }

  if (!fs.existsSync(resolvedFile) || !fs.statSync(resolvedFile).isFile()) {
    sendJson(res, 404, { error: 'Snapshot not found' });
    return;
  }

  const ext = path.extname(resolvedFile).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const data = fs.readFileSync(resolvedFile);
  res.writeHead(200, {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

export function handleStaticUi(pathname: string, res: ServerResponse): void {
  const webDistDir = resolveWebDistDir();

  if (pathname === '/favicon.svg') {
    const distIcon = webDistDir ? path.join(webDistDir, 'favicon.svg') : null;
    const publicIcon = resolveWebPublicFavicon();
    const iconPath =
      distIcon && fs.existsSync(distIcon)
        ? distIcon
        : publicIcon && fs.existsSync(publicIcon)
          ? publicIcon
          : null;
    if (iconPath) {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(fs.readFileSync(iconPath));
    } else {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(DEFAULT_FAVICON_SVG);
    }
    return;
  }

  if (webDistDir) {
    const cleanRel = pathname.replace(/^\/+/, '');
    if (cleanRel) {
      const candidate = path.resolve(webDistDir, cleanRel);
      const rel = path.relative(webDistDir, candidate);
      if (
        !rel.startsWith('..') &&
        !path.isAbsolute(rel) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        const ext = path.extname(candidate).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        });
        res.end(fs.readFileSync(candidate));
        return;
      }
    }

    if (pathname.startsWith('/assets/') || path.extname(pathname)) {
      sendJson(res, 404, { error: 'Asset not found' });
      return;
    }

    const indexHtmlPath = path.join(webDistDir, 'index.html');
    if (fs.existsSync(indexHtmlPath)) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(fs.readFileSync(indexHtmlPath));
      return;
    }
  }

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(FALLBACK_WEB_HTML);
}
