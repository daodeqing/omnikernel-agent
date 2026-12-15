import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DaemonRouteContext, decodeSegment, sendJson } from './context.js';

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
): void {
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
