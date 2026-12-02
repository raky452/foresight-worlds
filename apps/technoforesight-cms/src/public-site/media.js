// Serves images under the same URLs as the old site:
//   /media/2026-12/page.jpg              original
//   /media-webp/652/2026-12/page.jpg     web-sized WebP, made on first request then cached in storage
//   /media/500/2026-12/page.jpg          (used in the old RSS feed) same, as JPEG
//   /map-image/424.jpg, /map-image/424-600x315.jpg   epaper story crops
import express from 'express';
import sharp from 'sharp';
import { getStorage } from '../lib/storage/index.js';
import { parseSpec, makeVariant, cropBox, clipImage } from '../lib/images.js';
import { findMap, getEdition } from '../lib/content.js';

const LONG = 'public, max-age=2592000, s-maxage=31536000';
const okPath = (s) => /^[\w.\-]+$/.test(s) && !s.includes('..');

export const mediaKey = (site, p) => `sites/${site}/media/${p}`;
const cacheKey = (site, spec, p, ext) => `sites/${site}/cache/${spec}/${p}.${ext}`;

async function original(site, p) {
  const st = await getStorage();
  return st.get(mediaKey(site, p));
}

async function variant(res, site, spec, p, format = 'webp') {
  const s = parseSpec(spec);
  if (!s) return res.status(404).end();
  const st = await getStorage();
  const ck = cacheKey(site, s.key, p, format);
  let hit = await st.get(ck);
  if (!hit) {
    const orig = await original(site, p);
    if (!orig) return res.status(404).end();
    let buf = await makeVariant(orig.buffer, s);
    if (format === 'jpg') buf = await sharp(buf).jpeg({ quality: 82 }).toBuffer();
    const contentType = format === 'jpg' ? 'image/jpeg' : 'image/webp';
    await st.put(ck, buf, { contentType, cacheControl: LONG });
    hit = { buffer: buf, contentType };
  }
  res.set('Cache-Control', LONG).type(hit.contentType).send(hit.buffer);
}

export async function mapImage(site, mapId, size) {
  const st = await getStorage();
  const ck = `sites/${site}/cache/map/${mapId}${size ? '-' + size : ''}.jpg`;
  const hit = await st.get(ck);
  if (hit) return hit.buffer;
  const found = await findMap(site, mapId);
  if (!found) return null;
  const orig = await original(site, found.page.image.path);
  if (!orig) return null;
  let img = (await cropBox(orig.buffer, found.map, { refW: found.page.image.width, refH: found.page.image.height }));
  if (size) {
    const [w, h] = size.split('x').map(Number);
    img = img.resize({ width: w, height: h, fit: 'contain', background: '#FFF8EC' });
  } else {
    img = img.resize({ width: 1400, withoutEnlargement: true });
  }
  const buf = await img.jpeg({ quality: 86 }).toBuffer();
  await st.put(ck, buf, { contentType: 'image/jpeg', cacheControl: LONG });
  return buf;
}

export function mediaRoutes() {
  const r = express.Router();

  r.get('/media/:folder/:file', async (req, res, next) => {
    try {
      const { folder, file } = req.params;
      if (!okPath(folder) || !okPath(file)) return res.status(404).end();
      const o = await original(req.site.id, `${folder}/${file}`);
      if (!o) return res.status(404).end();
      res.set('Cache-Control', LONG).type(o.contentType).send(o.buffer);
    } catch (e) { next(e); }
  });

  r.get('/media/:spec/:folder/:file', async (req, res, next) => {
    try {
      const { spec, folder, file } = req.params;
      if (!okPath(folder) || !okPath(file)) return res.status(404).end();
      await variant(res, req.site.id, spec, `${folder}/${file}`, 'jpg');
    } catch (e) { next(e); }
  });

  r.get('/media-webp/:spec/:folder/:file', async (req, res, next) => {
    try {
      const { spec, folder, file } = req.params;
      if (!okPath(folder) || !okPath(file)) return res.status(404).end();
      await variant(res, req.site.id, spec, `${folder}/${file}`, 'webp');
    } catch (e) { next(e); }
  });

  // Old non-dated media paths (e.g. /media-webp/2024-03/logo.png = original as-is)
  r.get('/media-webp/:folder/:file', async (req, res, next) => {
    try {
      const { folder, file } = req.params;
      if (!okPath(folder) || !okPath(file)) return res.status(404).end();
      const o = await original(req.site.id, `${folder}/${file}`);
      if (!o) return res.status(404).end();
      res.set('Cache-Control', LONG).type(o.contentType).send(o.buffer);
    } catch (e) { next(e); }
  });

  r.get(/^\/map-image\/(\d+)(?:-(\d{2,4}x\d{2,4}))?\.jpg$/, async (req, res, next) => {
    try {
      const [id, size] = [req.params[0], req.params[1]];
      if (size && !['600x315', '876x438', '1200x630'].includes(size)) return res.status(404).end();
      const buf = await mapImage(req.site.id, id, size);
      if (!buf) return res.status(404).end();
      if (req.query.download) res.attachment(`clip-${id}.jpg`);
      res.set('Cache-Control', LONG).type('image/jpeg').send(buf);
    } catch (e) { next(e); }
  });

  // Reader clips: /epaper/clip/{edition}/{page}/{x}-{y}-{w}-{h}.jpg
  r.get(/^\/epaper\/clip\/(\d+)\/(\d+)\/(\d+)-(\d+)-(\d+)-(\d+)\.jpg$/, async (req, res, next) => {
    try {
      const [ed, pg, x, y, w, h] = [0, 1, 2, 3, 4, 5].map((i) => req.params[i]);
      const box = { x: +x, y: +y, w: +w, h: +h };
      if (box.w < 10 || box.h < 10 || box.w > 6000 || box.h > 8000) return res.status(400).end();
      const site = req.site;
      const st = await getStorage();
      const ck = `sites/${site.id}/cache/clip/${ed}-${pg}-${x}-${y}-${w}-${h}.jpg`;
      let buf = (await st.get(ck))?.buffer;
      if (!buf) {
        const edition = await getEdition(site.id, ed);
        const page = edition?.pages?.find((p) => String(p.id) === String(pg));
        if (!edition || !page || !['public', 'scheduled'].includes(edition.status) || edition.publishedAt > new Date().toISOString()) return res.status(404).end();
        const orig = await original(site.id, page.image.path);
        if (!orig) return res.status(404).end();
        const logo = site.settings.epaper.clipHeader && site.settings.logo ? (await original(site.id, site.settings.logo))?.buffer : null;
        const host = (site.domains || [])[0] || req.hostname;
        buf = await clipImage(orig.buffer, box, { refW: page.image.width, refH: page.image.height, logo, footerText: site.settings.epaper.clipFooter ? host : '' });
        await st.put(ck, buf, { contentType: 'image/jpeg', cacheControl: LONG });
      }
      if (req.query.download) res.attachment(`clip-${ed}-${pg}.jpg`);
      res.set('Cache-Control', LONG).type('image/jpeg').send(buf);
    } catch (e) { next(e); }
  });

  return r;
}
