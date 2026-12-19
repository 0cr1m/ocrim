/**
 * 功能：使用解析距离场（SDF）+ 8×8 超采样在本地预渲染实时列车“圆点指向”PNG 图标，避免浏览器运行时反复光栅化 SVG。
 * 副作用：写入 `src/assets/img/train-markers/beacon-*.png`。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

type Point2D = readonly [number, number];
type Rgba = readonly [number, number, number, number];

interface LayerSample {
  color: Rgba;
}

const OUTPUT_DIR = path.resolve(import.meta.dirname, '../src/assets/img/train-markers');
const SUPERSAMPLE = 8;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  Buffer.from(data).copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgba(hex: string, alpha = 1): Rgba {
  const clean = hex.replace(/^#/, '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b, alpha];
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/** 简单多边形有符号距离（内部为负，外部为正）。 */
function sdPolygon(px: number, py: number, vertices: readonly Point2D[]): number {
  let minDistSq = Infinity;
  let inside = false;
  const count = vertices.length;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const [xi, yi] = vertices[i]!;
    const [xj, yj] = vertices[j]!;
    const d = distToSegment(px, py, xi, yi, xj, yj);
    const dSq = d * d;
    if (dSq < minDistSq) minDistSq = dSq;
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  const dist = Math.sqrt(minDistSq);
  return inside ? -dist : dist;
}

function sdCircle(px: number, py: number, cx: number, cy: number, r: number): number {
  return Math.hypot(px - cx, py - cy) - r;
}

/** 圆点 + 相切前向尖嘴的有符号距离场。 */
function createBeaconSdf(cx: number, cy: number, radius: number, apexY: number) {
  const distCenterToApex = cy - apexY;
  const sinAlpha = radius / distCenterToApex;
  const cosAlpha = Math.sqrt(Math.max(0, 1 - sinAlpha * sinAlpha));
  const dx = radius * cosAlpha;
  const dy = radius * sinAlpha;
  const triangle: readonly Point2D[] = [
    [cx, apexY],
    [cx + dx, cy - dy],
    [cx, cy],
    [cx - dx, cy - dy],
  ];
  return (px: number, py: number): number => Math.min(
    sdCircle(px, py, cx, cy, radius),
    sdPolygon(px, py, triangle),
  );
}

/** 使用 8×8 超采样与预乘 Alpha 混合渲染一张 PNG。 */
function renderPng(
  width: number,
  height: number,
  sampleLayers: (px: number, py: number) => readonly LayerSample[],
): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  const invN = 1 / SUPERSAMPLE;
  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        const py = y + (sy + 0.5) * invN;
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const px = x + (sx + 0.5) * invN;
          let outR = 0;
          let outG = 0;
          let outB = 0;
          let outA = 0;
          const layers = sampleLayers(px, py);
          for (let i = 0; i < layers.length; i += 1) {
            const [sr, sg, sb, sa] = layers[i]!.color;
            if (sa <= 0) continue;
            const invSa = 1 - sa;
            outR = sr * sa + outR * invSa;
            outG = sg * sa + outG * invSa;
            outB = sb * sa + outB * invSa;
            outA = sa + outA * invSa;
          }
          sumR += outR;
          sumG += outG;
          sumB += outB;
          sumA += outA;
        }
      }

      const avgA = sumA * invSamples;
      const offset = (y * width + x) * 4;
      if (avgA > 1e-6) {
        rgba[offset] = Math.min(255, Math.round((sumR * invSamples) / avgA));
        rgba[offset + 1] = Math.min(255, Math.round((sumG * invSamples) / avgA));
        rgba[offset + 2] = Math.min(255, Math.round((sumB * invSamples) / avgA));
        rgba[offset + 3] = Math.min(255, Math.round(avgA * 255));
      }
    }
  }

  return encodeRgbaPng(width, height, rgba);
}

const WHITE: Rgba = [255, 255, 255, 1];
const HS_BLUE = hexToRgba('#2563eb', 1);
const LOCAL_SLATE = hexToRgba('#334155', 1);

function filledWithHalo(
  sdf: (px: number, py: number) => number,
  haloWidth: number,
  fill: Rgba,
): (px: number, py: number) => readonly LayerSample[] {
  const haloLayer: LayerSample = { color: WHITE };
  const fillLayer: LayerSample = { color: fill };
  const both: readonly LayerSample[] = [haloLayer, fillLayer];
  const haloOnly: readonly LayerSample[] = [haloLayer];
  const empty: readonly LayerSample[] = [];
  return (px, py) => {
    const d = sdf(px, py);
    if (d <= 0) return both;
    if (d <= haloWidth) return haloOnly;
    return empty;
  };
}

function hollowBeaconWithHalo(
  sdf: (px: number, py: number) => number,
  haloWidth: number,
  holeCx: number,
  holeCy: number,
  holeRadius: number,
  fill: Rgba,
): (px: number, py: number) => readonly LayerSample[] {
  const whiteOnly: readonly LayerSample[] = [{ color: WHITE }];
  const filled: readonly LayerSample[] = [{ color: WHITE }, { color: fill }];
  const empty: readonly LayerSample[] = [];
  return (px, py) => {
    const d = sdf(px, py);
    if (d > haloWidth) return empty;
    if (d <= 0 && sdCircle(px, py, holeCx, holeCy, holeRadius) > 0) return filled;
    return whiteOnly;
  };
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const beaconSdf = createBeaconSdf(26.5, 58, 17, 17);

const assets: Array<{ filename: string; width: number; height: number; sampler: (px: number, py: number) => readonly LayerSample[] }> = [
  {
    filename: 'beacon-hs-run.png',
    width: 96,
    height: 96,
    sampler: filledWithHalo(beaconSdf, 4.5, HS_BLUE),
  },
  {
    filename: 'beacon-local-run.png',
    width: 96,
    height: 96,
    sampler: filledWithHalo(beaconSdf, 4.5, LOCAL_SLATE),
  },
  {
    filename: 'beacon-hs-stop.png',
    width: 96,
    height: 96,
    sampler: hollowBeaconWithHalo(beaconSdf, 4.5, 26.5, 58, 8.5, HS_BLUE),
  },
  {
    filename: 'beacon-local-stop.png',
    width: 96,
    height: 96,
    sampler: hollowBeaconWithHalo(beaconSdf, 4.5, 26.5, 58, 8.5, LOCAL_SLATE),
  },
];

for (const asset of assets) {
  const png = renderPng(asset.width, asset.height, asset.sampler);
  const fullPath = path.join(OUTPUT_DIR, asset.filename);
  fs.writeFileSync(fullPath, png);
  console.log(`Generated ${asset.filename} (${asset.width}x${asset.height}, ${png.length} bytes)`);
}
