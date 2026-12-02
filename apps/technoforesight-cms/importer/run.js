// Copies a whole site from the old Vedanta-hosted CMS into Technoforesight CMS.
// Runs as a Cloud Run Job (the old site can't be reached from every network).
//
//   node importer/run.js --site aksharadarbar --base https://www.aksharadarbar.com [--only settings,taxonomy,pages,posts,editions] [--limit 5] [--dry]
//
// Safe to re-run: images already copied are skipped, records are overwritten with fresh copies.
// Edition and post ids, URLs and image paths are kept exactly as on the old site.
import { parseArgs } from 'node:util';
import * as V from './vedanta.js';
import * as C from '../src/lib/content.js';
import { getStorage } from '../src/lib/storage/index.js';
import { getStore } from '../src/lib/db/index.js';
import { cleanHtml } from '../src/lib/sanitize.js';
import { mediaKey } from '../src/public-site/media.js';
import { imageInfo } from '../src/lib/images.js';

const { values: args } = parseArgs({ options: {
  site: { type: 'string', default: 'aksharadarbar' }, base: { type: 'string', default: 'https://www.aksharadarbar.com' },
  only: { type: 'string', default: 'settings,taxonomy,pages,posts,editions' }, limit: { type: 'string', default: '0' },
  concurrency: { type: 'string', default: '4' }, dry: { type: 'boolean', default: false }, 'skip-images': { type: 'boolean', default: false },
} });
const SITE = args.site; const BASE = args.base.replace(/\/$/, ''); const LIMIT = Number(args.limit) || 0;
const ONLY = new Set(args.only.split(','));
const CONC = Math.max(1, Number(args.concurrency) || 4);
const UA = 'Mozilla/5.0 (compatible; TechnoforesightImporter/1.0; site owner migration)';
const report = { startedAt: new Date().toISOString(), counts: {}, errors: [], missingImages: [] };
const bump = (k, n = 1) => { report.counts[k] = (report.counts[k] || 0) + n; };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function get(url, { binary = false, tries = 4 } = {}) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return binary ? { buffer: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || '' } : await r.text();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 1500 * i));
    }
  }
}

async function pool(items, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(CONC, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await fn(item); } catch (e) { report.errors.push(String(e.message || e).slice(0, 300)); log('ERROR', e.message); }
    }
  });
  await Promise.all(workers);
}

let storage;
async function copyImage(p) {
  if (!p || args['skip-images']) return;
  const key = mediaKey(SITE, p);
  if (await storage.exists(key)) { bump('imagesSkipped'); return; }
  const r = await get(`${BASE}/media/${p.split('/').map(encodeURIComponent).join('/')}`, { binary: true });
  if (!r) { report.missingImages.push(p); return; }
  if (!args.dry) await storage.put(key, r.buffer, { contentType: r.type.startsWith('image/') ? r.type : 'image/jpeg', cacheControl: 'public, max-age=2592000' });
  bump('imagesCopied'); bump('imageBytes', r.buffer.length);
}

async function sitemap(name) {
  const idx = V.sitemapLocs(await get(`${BASE}/sitemap.xml`));
  const out = [];
  for (const sm of idx.filter((u) => u.includes(`/sitemaps/${name}_`))) out.push(...V.sitemapLocs(await get(sm)));
  return out.map((u) => u.replace(/^https?:\/\/[^/]+/, BASE));
}

async function importSettings() {
  log('Settings…');
  const home = V.parseHome(await get(`${BASE}/`));
  const ads = await get(`${BASE}/ads.txt`).catch(() => null);
  const site = await C.getSite(SITE);
  const patch = {};
  if (home.logo) { await copyImage(home.logo); patch.logo = home.logo; }
  if (home.favicon) { await copyImage(home.favicon); patch.favicon = home.favicon; }
  if (home.menu.length) patch.menu = home.menu.map((m) => ({ label: m.label, url: new URL(m.url, BASE).pathname }));
  if (home.footerLinks.length) patch.footerLinks = home.footerLinks;
  if (home.ga4Ids.length) patch.ga4Ids = home.ga4Ids;
  if (home.adsense) patch.adsenseClient = home.adsense;
  if (home.onesignal) patch.onesignalAppId = home.onesignal;
  if (ads && ads.trim()) patch.adsTxt = ads.trim();
  if (Object.keys(home.social).length) patch.social = { ...site.settings.social, ...home.social };
  if (!args.dry) await C.updateSettings(SITE, patch);
  report.settings = Object.keys(patch);
  return home;
}

async function importTaxonomy(home) {
  log('Categories and tags…');
  for (const [kind, name, re] of [['category', 'post-category', /\/([^/]+)\/category-(\d+)/], ['tag', 'post-tag', /\/([^/]+)\/tag-(\d+)/]]) {
    const urls = await sitemap(name);
    await pool(urls, async (u) => {
      const m = new URL(u).pathname.match(re); if (!m) return;
      const html = await get(u);
      const title = html ? V.parseTitle(html) : m[1];
      if (!args.dry) await C.saveTerm(SITE, kind, m[2], { name: title || m[1], slug: m[1], order: Number(m[2]) });
      bump(kind === 'tag' ? 'tags' : 'categories');
    });
  }
  for (const c of home?.epaperCats || []) {
    if (!args.dry) await C.saveTerm(SITE, 'epcategory', c.id, { name: c.name, slug: c.name });
  }
}

async function importPages() {
  log('Static pages…');
  const urls = (await sitemap('pages')).filter((u) => new URL(u).pathname.length > 1);
  await pool(urls, async (u) => {
    const html = await get(u); if (!html) return;
    const p = V.parseStaticPage(html, u);
    const { html: body, images } = V.localiseImages(p.contentHtml, BASE);
    for (const i of images) await copyImage(i);
    if (!args.dry) await C.savePage(SITE, p.slug, { title: p.title, contentHtml: cleanHtml(body) });
    bump('pages');
  });
}

async function importPosts() {
  log('Posts…');
  let urls = await sitemap('post-display');
  if (LIMIT) urls = urls.slice(0, LIMIT);
  const knownTags = new Set((await C.listTags(SITE)).map((t) => t.id));
  const knownCats = new Set((await C.listCategories(SITE)).map((c) => c.id));
  await pool(urls, async (u) => {
    const html = await get(u); if (!html) { report.errors.push(`missing post ${u}`); return; }
    const a = V.parseArticle(html, u);
    if (!a.id) return;
    const { html: content, images } = V.localiseImages(a.contentHtml, BASE);
    const { html: desc, images: dimg } = V.localiseImages(a.descriptionHtml, BASE);
    for (const i of [...images, ...dimg, a.featuredImage].filter(Boolean)) await copyImage(i);
    let fi = null;
    if (a.featuredImage) {
      const o = await storage.get(mediaKey(SITE, a.featuredImage)).catch(() => null);
      const info = o ? await imageInfo(o.buffer).catch(() => ({})) : {};
      fi = { path: a.featuredImage, width: info.width || 0, height: info.height || 0 };
    }
    for (const c of a.categories) if (!knownCats.has(c.id) && !args.dry) { await C.saveTerm(SITE, 'category', c.id, { name: c.name, slug: c.slug }); knownCats.add(c.id); }
    for (const t of a.tags) if (!knownTags.has(t.id) && !args.dry) { await C.saveTerm(SITE, 'tag', t.id, { name: t.name, slug: t.slug }); knownTags.add(t.id); }
    const data = {
      title: a.title, subtitle: a.subtitle, slug: a.path.split('/').filter(Boolean).slice(-2, -1)[0] || `post-${a.id}`,
      path: a.path, descriptionHtml: cleanHtml(desc), contentHtml: cleanHtml(content),
      categoryIds: a.categories.map((c) => c.id), primaryCategoryId: a.categories[0]?.id || '', tagIds: a.tags.map((t) => t.id),
      featuredImage: fi, youtube: a.youtube, status: 'public', publishedAt: a.publishedAt || new Date().toISOString(),
      authorName: a.authorName, seo: { title: '', description: '', keywords: '', noindex: false }, importedFrom: u, importedAt: new Date().toISOString(),
    };
    if (!args.dry) {
      await C.savePost(SITE, a.id, data, { uid: 'importer', name: a.authorName, role: 'admin' }, { allowCreate: true });
      if (a.updatedAt) { const db = await getStore(); await db.update(`sites/${SITE}/posts/${a.id}`, { updatedAt: a.updatedAt, createdAt: a.publishedAt }); }
    }
    bump('posts');
    if (report.counts.posts % 25 === 0) log(`  ${report.counts.posts}/${urls.length} posts`);
  });
}

async function importEditions() {
  log('Editions…');
  const urls = await sitemap('epaper-edition');
  const ids = new Map();
  for (const u of urls) { const m = new URL(u).pathname.match(/^\/epaper\/view\/(\d+)\/([^/]+)/); if (m && !ids.has(m[1])) ids.set(m[1], `${BASE}/epaper/view/${m[1]}/${m[2]}`); }
  let list = [...ids.entries()].sort((a, b) => Number(b[0]) - Number(a[0]));
  if (LIMIT) list = list.slice(0, LIMIT);
  log(`  ${list.length} editions to copy`);
  const epCats = new Set((await C.listCategories(SITE, 'epaper')).map((c) => c.id));
  let done = 0;
  await pool(list, async ([id, url]) => {
    const html = await get(url); if (!html) { report.errors.push(`missing edition ${url}`); return; }
    const data = V.extractEpaperData(html);
    if (!data) { report.errors.push(`no data in edition ${url}`); return; }
    const ed = V.parseEdition(data);
    for (const p of ed.pages) {
      await copyImage(p.image.path);
      if (!p.image.width && !args.dry) { const o = await storage.get(mediaKey(SITE, p.image.path)); const info = o ? await imageInfo(o.buffer) : {}; p.image.width = info.width || 0; p.image.height = info.height || 0; }
      bump('pages_epaper'); bump('maps', p.maps.length);
    }
    for (const c of ed.categories) if (!epCats.has(c.id) && !args.dry) { await C.saveTerm(SITE, 'epcategory', c.id, { name: c.name || `Category ${c.id}`, slug: c.name || `category-${c.id}` }); epCats.add(c.id); }
    if (!args.dry) {
      await C.saveEdition(SITE, id, {
        title: ed.title, alias: ed.alias, date: ed.date, status: ed.status, publishedAt: ed.publishedAt,
        categoryIds: ed.categories.map((c) => c.id), pages: ed.pages.map(({ order, ...p }) => p), importedFrom: url,
      }, { uid: 'importer' }, { allowCreate: true });
      for (const p of ed.pages) await C.bumpCounter(SITE, 'pages', Number(p.id));
    }
    bump('editions');
    if (++done % 20 === 0) log(`  ${done}/${list.length} editions, ${report.counts.imagesCopied || 0} images copied`);
  });
}

async function main() {
  storage = await getStorage();
  if (!(await C.getSite(SITE))) throw new Error(`Site ${SITE} does not exist yet. Run scripts/bootstrap-site.js first.`);
  log(`Importing ${BASE} into site "${SITE}"${args.dry ? ' (dry run)' : ''}`);
  let home = null;
  if (ONLY.has('settings')) home = await importSettings();
  if (ONLY.has('taxonomy')) await importTaxonomy(home || V.parseHome(await get(`${BASE}/`)));
  if (ONLY.has('pages')) await importPages();
  if (ONLY.has('posts')) await importPosts();
  if (ONLY.has('editions')) await importEditions();
  if (!args.dry) { report.indexed = { posts: await C.rebuildPostIndex(SITE), editions: await C.rebuildEditionIndex(SITE) }; }
  report.finishedAt = new Date().toISOString();
  if (!args.dry) { const db = await getStore(); await db.set(`sites/${SITE}/imports/${report.startedAt.replace(/[:.]/g, '-')}`, report); if (db.flush) db.flush(); }
  log('Done', JSON.stringify({ counts: report.counts, errors: report.errors.length, missingImages: report.missingImages.length }));
  if (report.errors.length) log('First errors:', report.errors.slice(0, 10));
}

main().catch((e) => { console.error(e); process.exit(1); });
