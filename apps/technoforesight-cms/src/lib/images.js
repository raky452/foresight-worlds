// Image processing: web-sized variants (same URL scheme as the old site), crops for
// epaper story clips, and PDF-to-JPG conversion for edition uploads.
import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
sharp.cache({ memory: 64 });

export const WIDTHS = [120, 170, 300, 400, 500, 576, 652, 768, 800, 992, 1200, 1600];
export const BOXES = ['300x400', 'c170x100', 'c300x200', 'c400x225', 'c600x315', 'c800x450', 'c876x438', 'c1200x630'];

// Parses an old-style size spec: "652" (width), "300x400" (fit inside), "c170x100" (crop to fill).
export function parseSpec(spec) {
  if (/^\d{2,4}$/.test(spec)) {
    const w = Number(spec);
    const snapped = WIDTHS.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
    return { key: String(snapped), width: snapped, fit: 'inside' };
  }
  if (BOXES.includes(spec)) {
    const crop = spec.startsWith('c');
    const [w, h] = spec.replace(/^c/, '').split('x').map(Number);
    return { key: spec, width: w, height: h, fit: crop ? 'cover' : 'inside' };
  }
  return null;
}

export async function makeVariant(buffer, spec) {
  const s = typeof spec === 'string' ? parseSpec(spec) : spec;
  if (!s) throw new Error('Unsupported size');
  return sharp(buffer, { failOn: 'none' })
    .rotate()
    .resize({ width: s.width, height: s.height, fit: s.fit, position: 'attention', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}

export async function imageInfo(buffer) {
  const m = await sharp(buffer, { failOn: 'none' }).metadata();
  return { width: m.width || 0, height: m.height || 0, format: m.format };
}

// Normalises an uploaded page or photo to a reasonable JPG.
export async function normaliseJpeg(buffer, { maxWidth = 3400, quality = 85 } = {}) {
  return sharp(buffer, { failOn: 'none' }).rotate()
    .resize({ width: maxWidth, withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true }).toBuffer();
}

// Crops a story box from a page. Box coordinates are in the page's stored pixel size
// (refW x refH), which may differ from the actual image (e.g. imported pages).
export async function cropBox(buffer, box, { refW, refH } = {}) {
  const meta = await sharp(buffer, { failOn: 'none' }).metadata();
  const sx = refW ? meta.width / refW : 1;
  const sy = refH ? meta.height / refH : 1;
  const left = Math.max(0, Math.round(box.x * sx));
  const top = Math.max(0, Math.round(box.y * sy));
  const width = Math.max(1, Math.min(meta.width - left, Math.round(box.w * sx)));
  const height = Math.max(1, Math.min(meta.height - top, Math.round(box.h * sy)));
  return sharp(buffer, { failOn: 'none' }).extract({ left, top, width, height });
}

// A story clip with an optional header (logo) and footer (site address), like the old clip template.
export async function clipImage(pageBuffer, box, { refW, refH, logo, footerText, maxWidth = 1400 } = {}) {
  let img = await (await cropBox(pageBuffer, box, { refW, refH })).resize({ width: maxWidth, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
  const meta = await sharp(img).metadata();
  const W = meta.width;
  const parts = [];
  let y = 0;
  const headH = logo ? Math.max(60, Math.round(W * 0.09)) : 0;
  const footH = footerText ? Math.max(36, Math.round(W * 0.045)) : 0;
  if (logo) {
    const l = await sharp(logo).resize({ height: Math.round(headH * 0.75), width: Math.round(W * 0.6), fit: 'inside' }).png().toBuffer();
    const lm = await sharp(l).metadata();
    parts.push({ input: l, top: Math.round((headH - lm.height) / 2), left: Math.round((W - lm.width) / 2) });
    y = headH;
  }
  parts.push({ input: img, top: y, left: 0 });
  if (footerText) {
    const fs = Math.round(footH * 0.5);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${footH}"><rect width="100%" height="100%" fill="#241A10"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="sans-serif" font-size="${fs}" fill="#FFD27A">${String(footerText).replace(/[<&>]/g, '')}</text></svg>`;
    parts.push({ input: Buffer.from(svg), top: y + meta.height, left: 0 });
  }
  return sharp({ create: { width: W, height: headH + meta.height + footH, channels: 3, background: '#FFF8EC' } })
    .composite(parts).jpeg({ quality: 86 }).toBuffer();
}

// Converts a PDF to one JPG per page using Poppler's pdftoppm.
export async function pdfToJpegs(pdfBuffer, { dpi = 200 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-'));
  try {
    const src = path.join(dir, 'in.pdf');
    await fs.writeFile(src, pdfBuffer);
    await run('pdftoppm', ['-jpeg', '-jpegopt', 'quality=88', '-r', String(dpi), src, path.join(dir, 'p')], { maxBuffer: 1 << 26, timeout: 280e3 });
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('p') && f.endsWith('.jpg'))
      .sort((a, b) => Number(a.match(/(\d+)\.jpg$/)[1]) - Number(b.match(/(\d+)\.jpg$/)[1]));
    const out = [];
    for (const f of files) out.push(await fs.readFile(path.join(dir, f)));
    return out;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
