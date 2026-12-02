// RSS, sitemaps (same file names as the old site), Google News sitemap, robots.txt, ads.txt.
import express from 'express';
import { publicPosts, publicEditions, listCategories, listTags, listPages, editionUrl } from '../lib/content.js';
import { escapeXml, isoLocal } from '../lib/util.js';

const PER_MAP = 1000;

function urlset(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${escapeXml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>`;
}

export function feedRoutes() {
  const r = express.Router();

  r.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    if (res.locals.staging) return res.send('User-agent: *\nDisallow: /\n');
    const custom = req.site.settings.robotsTxt;
    res.send(custom || `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /login\n\nSitemap: ${res.locals.base}/sitemap.xml\nSitemap: ${res.locals.base}/news-sitemap.xml\n`);
  });

  r.get('/ads.txt', (req, res) => {
    const t = req.site.settings.adsTxt;
    if (!t) return res.status(404).end();
    res.type('text/plain').send(t);
  });

  r.get(['/rss', '/feed', '/rss.xml'], async (req, res, next) => {
    try {
      const base = res.locals.base; const s = req.site.settings;
      const posts = (await publicPosts(req.site.id, { limit: 30 })).items.map((p) => ({ ...p, kind: 'post' }));
      const eds = (await publicEditions(req.site.id, { limit: 10 })).items.map((e) => ({ ...e, kind: 'ed', url: editionUrl(e) }));
      const items = [...posts, ...eds].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 40);
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<atom:link href="${escapeXml(base)}/rss" rel="self" type="application/rss+xml"/>
<title>${escapeXml(s.title)}</title><link>${escapeXml(base)}/</link><description>${escapeXml(s.description || 'RSS Feed of ' + s.title)}</description><language>${s.language || 'te'}</language>
${items.map((i) => {
    const img = i.kind === 'ed' ? i.cover : i.img;
    const imgUrl = img ? `${base}/media/500/${img}` : '';
    return `<item><title>${escapeXml(i.title)}</title><link>${escapeXml(base + i.url)}</link><guid>${escapeXml(base + i.url)}</guid><pubDate>${new Date(i.date).toUTCString()}</pubDate>${i.cat ? `<category>${escapeXml(i.cat)}</category>` : ''}<description><![CDATA[${i.excerpt || ''}]]></description>${imgUrl ? `<content:encoded><![CDATA[<img src="${imgUrl}" alt=""/>${i.excerpt || ''}]]></content:encoded><enclosure url="${escapeXml(imgUrl)}" type="image/jpeg" length="0"/>` : ''}</item>`;
  }).join('\n')}
</channel></rss>`;
      res.set('Cache-Control', 'public, max-age=300').type('application/rss+xml').send(xml);
    } catch (e) { next(e); }
  });

  r.get('/sitemap.xml', async (req, res, next) => {
    try {
      const base = res.locals.base;
      const eds = (await publicEditions(req.site.id, { limit: 100000 })).total;
      const posts = (await publicPosts(req.site.id, { limit: 1 })).total;
      const maps = [`${base}/sitemaps/pages_1.xml`];
      for (let i = 1; i <= Math.max(1, Math.ceil(eds / PER_MAP)); i++) maps.push(`${base}/sitemaps/epaper-edition_${i}.xml`);
      for (let i = 1; i <= Math.max(1, Math.ceil(posts / PER_MAP)); i++) maps.push(`${base}/sitemaps/post-display_${i}.xml`);
      maps.push(`${base}/sitemaps/post-category_1.xml`, `${base}/sitemaps/post-tag_1.xml`);
      res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${maps.map((m) => `<sitemap><loc>${escapeXml(m)}</loc></sitemap>`).join('\n')}\n</sitemapindex>`);
    } catch (e) { next(e); }
  });

  r.get(/^\/sitemaps\/([a-z-]+)_(\d+)\.xml$/, async (req, res, next) => {
    try {
      const base = res.locals.base; const site = req.site.id; const n = Number(req.params[1]);
      let urls = [];
      switch (req.params[0]) {
        case 'pages': urls = [{ loc: `${base}/` }, { loc: `${base}/epaper` }, ...(await listPages(site)).filter((p) => p.status !== 'draft').map((p) => ({ loc: `${base}/${p.id}` }))]; break;
        case 'epaper-edition': urls = (await publicEditions(site, { limit: PER_MAP, offset: (n - 1) * PER_MAP })).items.map((e) => ({ loc: base + editionUrl(e), lastmod: isoLocal(e.date) })); break;
        case 'post-display': urls = (await publicPosts(site, { limit: PER_MAP, offset: (n - 1) * PER_MAP })).items.map((p) => ({ loc: base + p.url, lastmod: isoLocal(p.date) })); break;
        case 'post-category': urls = (await listCategories(site, 'post')).map((c) => ({ loc: `${base}/${c.slug}/category-${c.id}` })); break;
        case 'post-tag': urls = (await listTags(site)).map((t) => ({ loc: `${base}/${t.slug}/tag-${t.id}` })); break;
        default: return res.status(404).end();
      }
      res.type('application/xml').send(urlset(urls));
    } catch (e) { next(e); }
  });

  r.get('/news-sitemap.xml', async (req, res, next) => {
    try {
      const base = res.locals.base; const s = req.site.settings;
      const since = new Date(Date.now() - 2 * 864e5).toISOString();
      const items = (await publicPosts(req.site.id, { limit: 1000 })).items.filter((p) => p.date >= since);
      res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${items.map((p) => `<url><loc>${escapeXml(base + p.url)}</loc><news:news><news:publication><news:name>${escapeXml(s.title)}</news:name><news:language>${s.language || 'te'}</news:language></news:publication><news:publication_date>${isoLocal(p.date)}</news:publication_date><news:title>${escapeXml(p.title)}</news:title></news:news></url>`).join('\n')}
</urlset>`);
    } catch (e) { next(e); }
  });

  return r;
}
