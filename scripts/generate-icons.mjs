#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const ICONS_DIR = path.join(REPO_ROOT, 'src-tauri', 'icons');

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="bgGrad" x1="64" y1="32" x2="448" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#141821"/>
      <stop offset="100%" stop-color="#0d0f14"/>
    </linearGradient>
    <linearGradient id="hexGrad" x1="128" y1="88" x2="384" y2="424" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#79c0ff"/>
      <stop offset="55%" stop-color="#58a6ff"/>
      <stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
    <radialGradient id="coreGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#79c0ff" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#58a6ff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="24" y="24" width="464" height="464" rx="108" fill="url(#bgGrad)" stroke="#1b2130" stroke-width="10"/>
  <circle cx="256" cy="256" r="144" fill="url(#coreGlow)"/>
  <polygon points="256,88 401.5,172 401.5,340 256,424 110.5,340 110.5,172" stroke="url(#hexGrad)" stroke-width="24" stroke-linejoin="round" fill="none"/>
  <polygon points="256,154 344.3,205 344.3,307 256,358 167.7,307 167.7,205" stroke="#58a6ff" stroke-opacity="0.45" stroke-width="8" stroke-linejoin="round" fill="none"/>
  <line x1="256" y1="88" x2="256" y2="196" stroke="#58a6ff" stroke-opacity="0.55" stroke-width="8" stroke-linecap="round"/>
  <line x1="401.5" y1="340" x2="308" y2="286" stroke="#58a6ff" stroke-opacity="0.55" stroke-width="8" stroke-linecap="round"/>
  <line x1="110.5" y1="340" x2="204" y2="286" stroke="#58a6ff" stroke-opacity="0.55" stroke-width="8" stroke-linecap="round"/>
  <circle cx="256" cy="256" r="48" fill="url(#hexGrad)"/>
  <circle cx="256" cy="256" r="20" fill="#0d0f14"/>
  <circle cx="256" cy="88" r="14" fill="#79c0ff"/>
  <circle cx="401.5" cy="340" r="14" fill="#58a6ff"/>
  <circle cx="110.5" cy="340" r="14" fill="#58a6ff"/>
</svg>
`;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// Pointy-top hexagon SDF centered at origin with circumradius `r`
function sdHexagon(px, py, r) {
  const kx = -0.866025404; // -sqrt(3)/2
  const ky = 0.5;
  const kz = 0.577350269; // 1/sqrt(3)
  const inradius = r * 0.866025404;
  // Swap x/y to orient vertices at top & bottom (pointy-top)
  let x = Math.abs(py);
  let y = Math.abs(px);
  const dot = 2 * Math.min(kx * x + ky * y, 0);
  x -= dot * kx;
  y -= dot * ky;
  x -= Math.max(-kz * inradius, Math.min(kz * inradius, x));
  y -= inradius;
  return Math.hypot(x, y) * Math.sign(y);
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendOver(dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) {
  const a = clamp01(srcA);
  const outA = a + dstA * (1 - a);
  if (outA <= 1e-6) return [0, 0, 0, 0];
  const r = (srcR * a + dstR * dstA * (1 - a)) / outA;
  const g = (srcG * a + dstG * dstA * (1 - a)) / outA;
  const b = (srcB * a + dstB * dstA * (1 - a)) / outA;
  return [r, g, b, outA];
}

function samplePixel(nx, ny, pxSize) {
  // Normalized coords in [-1, 1]
  const aa = Math.max(0.004, 2.2 / pxSize);

  const bgDist = sdRoundedBox(nx, ny, 0.906, 0.906, 0.42);
  const bgCov = clamp01(0.5 - bgDist / aa);
  if (bgCov <= 0.001) {
    return [0, 0, 0, 0];
  }

  // Background gradient (#141821 top-left -> #0d0f14 bottom-right)
  const bgT = clamp01((nx + ny + 1.8) / 3.6);
  let r = lerp(20, 13, bgT);
  let g = lerp(24, 15, bgT);
  let b = lerp(33, 20, bgT);
  let a = bgCov;

  // Subtle rim border (#1b2130 / #2b354b)
  const borderCov = clamp01(0.5 - (Math.abs(bgDist + 0.014) - 0.014) / aa);
  if (borderCov > 0) {
    [r, g, b, a] = blendOver(r, g, b, a, 38, 48, 70, borderCov * 0.9 * bgCov);
  }

  // Soft ambient core glow
  const distCenter = Math.hypot(nx, ny);
  const glow = Math.pow(clamp01(1 - distCenter / 0.68), 2.2) * 0.28;
  if (glow > 0.002) {
    [r, g, b, a] = blendOver(r, g, b, a, 88, 166, 255, glow * bgCov);
  }

  // Inner hexagon guide ring
  const innerHexDist = Math.abs(sdHexagon(nx, ny, 0.40));
  const innerCov = clamp01(0.5 - (innerHexDist - 0.015) / aa);
  if (innerCov > 0) {
    [r, g, b, a] = blendOver(r, g, b, a, 88, 166, 255, innerCov * 0.42);
  }

  // 3 radial circuit spokes (top, bottom-right, bottom-left)
  const spokeA = sdSegment(nx, ny, 0, -0.656, 0, -0.22);
  const spokeB = sdSegment(nx, ny, 0.568, 0.328, 0.19, 0.11);
  const spokeC = sdSegment(nx, ny, -0.568, 0.328, -0.19, 0.11);
  const spokeDist = Math.min(spokeA, spokeB, spokeC);
  const spokeCov = clamp01(0.5 - (spokeDist - 0.017) / aa);
  if (spokeCov > 0) {
    [r, g, b, a] = blendOver(r, g, b, a, 88, 166, 255, spokeCov * 0.58);
  }

  // Outer primary hexagon stroke (#79c0ff -> #58a6ff -> #2563eb)
  const outerHexDist = Math.abs(sdHexagon(nx, ny, 0.656));
  const strokeHalf = pxSize <= 32 ? 0.064 : 0.048;
  const outerCov = clamp01(0.5 - (outerHexDist - strokeHalf) / aa);
  if (outerCov > 0) {
    const gradT = clamp01((nx + ny + 1.2) / 2.4);
    const hr = lerp(121, 37, gradT);
    const hg = lerp(192, 99, gradT);
    const hb = lerp(255, 235, gradT);
    [r, g, b, a] = blendOver(r, g, b, a, hr, hg, hb, outerCov);
  }

  // Central kernel ring
  const coreCov = clamp01(0.5 - (distCenter - 0.195) / aa);
  if (coreCov > 0) {
    const gradT = clamp01((nx + ny + 0.4) / 0.8);
    [r, g, b, a] = blendOver(
      r,
      g,
      b,
      a,
      lerp(121, 59, gradT),
      lerp(192, 130, gradT),
      255,
      coreCov,
    );
  }

  const coreHoleCov = clamp01(0.5 - (distCenter - 0.082) / aa);
  if (coreHoleCov > 0) {
    [r, g, b, a] = blendOver(r, g, b, a, 13, 15, 20, coreHoleCov);
  }

  // 3 vertex nodes
  const n1 = Math.hypot(nx - 0, ny + 0.656);
  const n2 = Math.hypot(nx - 0.568, ny - 0.328);
  const n3 = Math.hypot(nx + 0.568, ny - 0.328);
  const nodeDist = Math.min(n1, n2, n3);
  const nodeR = pxSize <= 32 ? 0.072 : 0.056;
  const nodeCov = clamp01(0.5 - (nodeDist - nodeR) / aa);
  if (nodeCov > 0) {
    [r, g, b, a] = blendOver(r, g, b, a, 147, 210, 255, nodeCov);
  }

  return [r, g, b, a];
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const sub = size >= 256 ? 2 : 4;
  const invSub = 1 / (sub * sub);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const px = x + (sx + 0.5) / sub;
          const py = y + (sy + 0.5) / sub;
          const nx = (px / size) * 2 - 1;
          const ny = (py / size) * 2 - 1;
          const [sr, sg, sb, sa] = samplePixel(nx, ny, size);
          accR += sr * sa;
          accG += sg * sa;
          accB += sb * sa;
          accA += sa;
        }
      }

      const avgA = accA * invSub;
      const idx = (y * size + x) * 4;
      if (avgA <= 1e-6) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
      } else {
        buf[idx] = Math.min(255, Math.round(accR / accA));
        buf[idx + 1] = Math.min(255, Math.round(accG / accA));
        buf[idx + 2] = Math.min(255, Math.round(accB / accA));
        buf[idx + 3] = Math.min(255, Math.round(avgA * 255));
      }
    }
  }

  return buf;
}

function buildIco(entries) {
  // ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes * N) + PNG image payloads
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(entries.length * 16);
  let offset = 6 + dir.length;

  for (let i = 0; i < entries.length; i += 1) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0; // palette colors
    dir[base + 3] = 0; // reserved
    dir.writeUInt16LE(1, base + 4); // color planes
    dir.writeUInt16LE(32, base + 6); // bits per pixel
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function buildIcns(entries) {
  // Each entry: { type: 'ic07' | 'ic08' | 'ic09', png: Buffer }
  const blocks = entries.map(({ type, png }) => {
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.write(type, 0, 4, 'ascii');
    chunkHeader.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([chunkHeader, png]);
  });

  const totalLen = 8 + blocks.reduce((sum, b) => sum + b.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLen, 4);

  return Buffer.concat([fileHeader, ...blocks]);
}

function main() {
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  fs.writeFileSync(path.join(ICONS_DIR, 'icon.svg'), ICON_SVG, 'utf8');

  const sizes = [16, 32, 48, 64, 128, 256, 512];
  const pngBySize = new Map();
  for (const size of sizes) {
    const rgba = renderIconRgba(size);
    pngBySize.set(size, encodePngRgba(size, size, rgba));
  }

  fs.writeFileSync(path.join(ICONS_DIR, '32x32.png'), pngBySize.get(32));
  fs.writeFileSync(path.join(ICONS_DIR, '128x128.png'), pngBySize.get(128));
  fs.writeFileSync(path.join(ICONS_DIR, '128x128@2x.png'), pngBySize.get(256));
  fs.writeFileSync(path.join(ICONS_DIR, 'icon.png'), pngBySize.get(512));

  const icoBuf = buildIco(
    [16, 32, 48, 64, 128, 256].map((size) => ({
      size,
      png: pngBySize.get(size),
    })),
  );
  fs.writeFileSync(path.join(ICONS_DIR, 'icon.ico'), icoBuf);

  const icnsBuf = buildIcns([
    { type: 'ic07', png: pngBySize.get(128) },
    { type: 'ic08', png: pngBySize.get(256) },
    { type: 'ic09', png: pngBySize.get(512) },
  ]);
  fs.writeFileSync(path.join(ICONS_DIR, 'icon.icns'), icnsBuf);

  const outputFiles = [
    'icon.svg',
    '32x32.png',
    '128x128.png',
    '128x128@2x.png',
    'icon.png',
    'icon.ico',
    'icon.icns',
  ];

  for (const file of outputFiles) {
    const full = path.join(ICONS_DIR, file);
    const stat = fs.statSync(full);
    console.log(`[generate-icons] ${file}: ${stat.size} bytes`);
  }
}

main();
