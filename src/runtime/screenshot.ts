import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ScreenshotRequest {
  url: string;
  outputDir: string;
  filename?: string;
  title?: string;
  width?: number;
  height?: number;
  timeoutMs?: number;
}

export interface ScreenshotResult {
  filename: string;
  filePath: string;
  mimeType: 'image/png' | 'image/svg+xml';
  fallback: boolean;
  browserPath?: string;
  width: number;
  height: number;
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function getPlatformBrowserCandidates(): string[] {
  const platform = process.platform;

  if (platform === 'win32') {
    const bases = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
      'C:\\Program Files',
      'C:\\Program Files (x86)',
    ].filter((item): item is string => Boolean(item && item.trim()));

    const relPaths = [
      path.join('Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join('Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join('Chromium', 'Application', 'chrome.exe'),
    ];

    const candidates: string[] = [];
    for (const base of bases) {
      for (const rel of relPaths) {
        candidates.push(path.join(base, rel));
      }
    }
    return candidates;
  }

  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/opt/homebrew/bin/chromium',
      '/usr/local/bin/chromium',
    ];
  }

  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/usr/bin/brave',
    '/usr/bin/brave-browser',
    '/snap/bin/chromium',
    '/opt/google/chrome/chrome',
    '/opt/microsoft/msedge/msedge',
    '/opt/brave.com/brave/brave',
  ];
}

function findInPath(binaryNames: string[]): string | null {
  const rawPath = process.env.PATH || '';
  if (!rawPath) {
    return null;
  }

  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of binaryNames) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function detectBrowserBinary(): string | null {
  const knownCandidates = getPlatformBrowserCandidates();
  for (const candidate of knownCandidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  const pathNames =
    process.platform === 'win32'
      ? ['chrome.exe', 'msedge.exe', 'brave.exe', 'chromium.exe']
      : [
          'google-chrome',
          'google-chrome-stable',
          'chromium',
          'chromium-browser',
          'msedge',
          'microsoft-edge',
          'brave',
          'brave-browser',
        ];

  return findInPath(pathNames);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeBaseName(filename?: string): string {
  if (!filename || !filename.trim()) {
    return `shot-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  }
  const base = path.basename(filename.trim()).replace(/\.(png|svg|jpe?g|webp)$/i, '');
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned || `shot-${Date.now()}`;
}

function buildFallbackSvg(options: {
  title: string;
  url: string;
  width: number;
  height: number;
  timestampIso: string;
}): string {
  const { title, url, width, height, timestampIso } = options;
  const escapedTitle = escapeXml(title.slice(0, 80));
  const escapedUrl = escapeXml(url.slice(0, 120));
  const escapedTime = escapeXml(timestampIso);
  const cardWidth = Math.max(320, width - 96);
  const cardHeight = Math.max(220, height - 120);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#0d0f14"/>
  <rect x="24" y="24" width="${width - 48}" height="${height - 48}" rx="12" fill="#141821" stroke="#2a3245" stroke-width="1.5"/>
  <circle cx="52" cy="54" r="6" fill="#f85149"/>
  <circle cx="72" cy="54" r="6" fill="#d29922"/>
  <circle cx="92" cy="54" r="6" fill="#3fb950"/>
  <rect x="116" y="40" width="${Math.max(180, width - 164)}" height="28" rx="6" fill="#1b2130" stroke="#2a3245"/>
  <text x="130" y="59" fill="#8b949e" font-family="monospace" font-size="13">${escapedUrl}</text>
  <rect x="48" y="88" width="${cardWidth}" height="${cardHeight}" rx="8" fill="#0d0f14" stroke="#242c3d" stroke-dasharray="6 4"/>
  <rect x="72" y="114" width="230" height="26" rx="13" fill="rgba(88,166,255,0.14)" stroke="#58a6ff"/>
  <text x="86" y="132" fill="#58a6ff" font-family="sans-serif" font-size="12" font-weight="600">OMNIKERNEL SVG FALLBACK</text>
  <text x="72" y="182" fill="#e6edf3" font-family="sans-serif" font-size="26" font-weight="700">${escapedTitle}</text>
  <text x="72" y="216" fill="#8b949e" font-family="monospace" font-size="14">URL: ${escapedUrl}</text>
  <text x="72" y="244" fill="#8b949e" font-family="monospace" font-size="14">Viewport: ${width}x${height} | Captured: ${escapedTime}</text>
  <text x="72" y="276" fill="#3fb950" font-family="monospace" font-size="13">Mode: Deterministic Headless Fallback (0-Token Snapshot)</text>
</svg>
`;
}

export async function captureScreenshot(req: ScreenshotRequest): Promise<ScreenshotResult> {
  const width = req.width && req.width > 0 ? Math.round(req.width) : 1280;
  const height = req.height && req.height > 0 ? Math.round(req.height) : 800;
  const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.round(req.timeoutMs) : 15000;
  const resolvedOutputDir = path.resolve(req.outputDir);
  const baseName = sanitizeBaseName(req.filename);
  const title = req.title?.trim() || 'Visual Sandbox Snapshot';

  fs.mkdirSync(resolvedOutputDir, { recursive: true });

  const browserDisabled = process.env.OMNIKERNEL_DISABLE_BROWSER === '1';
  const browserPath = browserDisabled ? null : detectBrowserBinary();

  if (browserPath && !browserDisabled) {
    const pngFilename = `${baseName}.png`;
    const pngPath = path.join(resolvedOutputDir, pngFilename);

    try {
      await execFileAsync(
        browserPath,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--hide-scrollbars',
          `--window-size=${width},${height}`,
          `--screenshot=${pngPath}`,
          req.url,
        ],
        {
          timeout: timeoutMs,
          windowsHide: true,
        },
      );

      if (fs.existsSync(pngPath)) {
        const stat = fs.statSync(pngPath);
        if (stat.isFile() && stat.size > 0) {
          return {
            filename: pngFilename,
            filePath: pngPath,
            mimeType: 'image/png',
            fallback: false,
            browserPath,
            width,
            height,
          };
        }
        try {
          fs.unlinkSync(pngPath);
        } catch {
          // Ignore cleanup failure
        }
      }
    } catch {
      if (fs.existsSync(pngPath)) {
        try {
          fs.unlinkSync(pngPath);
        } catch {
          // Ignore cleanup failure
        }
      }
    }
  }

  const svgFilename = `${baseName}.svg`;
  const svgPath = path.join(resolvedOutputDir, svgFilename);
  const svgContent = buildFallbackSvg({
    title,
    url: req.url,
    width,
    height,
    timestampIso: new Date().toISOString(),
  });
  fs.writeFileSync(svgPath, svgContent, 'utf8');

  return {
    filename: svgFilename,
    filePath: svgPath,
    mimeType: 'image/svg+xml',
    fallback: true,
    ...(browserPath ? { browserPath } : {}),
    width,
    height,
  };
}
