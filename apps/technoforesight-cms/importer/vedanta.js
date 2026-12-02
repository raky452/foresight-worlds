// Parsers for pages of a site hosted on "Epaper CMS / Newsportal CMS Cloud" (Vedanta Software).
// Pure functions (HTML in, plain objects out) so they can be tested without the network.
import * as cheerio from 'cheerio';

// Turns any old image URL into its storage path "YYYY-MM/file.jpg".
//   https://x/media/2026-12/a.jpg            -> 2026-12/a.jpg
//   https://x/media-webp/652/2026-11/a.jpg   -> 2026-11/a.jpg
//   https://x/media-webp/2024-03/logo.png    -> 2024-03/logo.png
export function mediaPath(url) {
  if (!url) return null;
  let u;
  try { u = new URL(url, 'https://example.invalid'); } catch { return null; }
  const m = decodeURIComponent(u.pathname).match(/^\/(?:media|media-webp)\/(?:(?:c?\d+x\d+|\d+)\/)?(\d{4}-\d{2}\/[^/]+)$/);
  return m ? m[1] : null;
}

export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
}

// The epaper viewer embeds all edition data as `EpaperData = {...};`
export function extractEpaperData(html) {
  const i = html.indexOf('EpaperData = ');
  if (i < 0) return null;
  const s = html.slice(i + 13);
  let depth = 0, inStr = false, esc = false;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return JSON.parse(s.slice(0, k + 1)); }
  }
  return null;
}

const istToIso = (s) => (s ? new Date(String(s).replace(' ', 'T') + '+05:30').toISOString() : null);

function catOf(c) {
  if (!c || typeof c !== 'object') return null;
  const id = c.cat_id ?? c.ec_id ?? c.id ?? c.category_id;
  const name = c.cat_title ?? c.ec_title ?? c.title ?? c.name ?? c.cat_name;
  return id != null ? { id: String(id), name: name ? String(name) : '' } : null;
}

export function parseEdition(data) {
  const ed = data.edModel;
  const pages = Object.keys(data.pgModels || {}).sort((a, b) => Number(a) - Number(b)).map((k) => data.pgModels[k])
    .sort((a, b) => (a.sp_id - b.sp_id) || (a.pg_order - b.pg_order));
  const cats = (Array.isArray(ed.categories) ? ed.categories : Object.values(ed.categories || {})).map(catOf).filter(Boolean);
  return {
    id: String(ed.ed_id),
    title: ed.ed_title || '',
    alias: ed.ed_alias || '',
    date: ed.ed_date,
    status: String(ed.ed_status || 'Public').toLowerCase() === 'public' ? 'public' : String(ed.ed_status).toLowerCase() === 'scheduled' ? 'scheduled' : 'private',
    publishedAt: istToIso(ed.ed_published_on || ed.ed_created_on),
    createdAt: istToIso(ed.ed_created_on),
    categories: cats,
    pages: pages.filter((p) => p.attachment).map((p) => ({
      id: String(p.pg_id),
      title: p.pg_title || '',
      order: p.pg_order,
      image: { path: `${p.attachment.f_folder}/${p.attachment.f_filename}`, width: Number(p.attachment.f_width) || 0, height: Number(p.attachment.f_height) || 0 },
      maps: (p.maps || []).map((m) => ({
        id: String(m.mp_id), alias: m.mp_alias, title: m.mp_title || '', url: m.mp_url || '',
        x: Number(m.mp_x), y: Number(m.mp_y), w: Number(m.mp_w), h: Number(m.mp_h),
      })),
    })),
  };
}

export function parseArticle(html, url) {
  const $ = cheerio.load(html);
  const u = new URL(url);
  const id = (u.pathname.match(/article-(\d+)/) || [])[1];
  const meta = (p) => $(`meta[property="${p}"]`).attr('content') || $(`meta[name="${p}"]`).attr('content') || '';
  const catLinks = $('.postdisplay_categories a').map((_, a) => {
    const m = String($(a).attr('href') || '').match(/\/([^/]+)\/category-(\d+)/);
    return m ? { id: m[2], slug: m[1], name: $(a).text().trim() } : null;
  }).get();
  const tagLinks = $('.postdisplay_tags a').map((_, a) => {
    const m = String($(a).attr('href') || '').match(/\/([^/]+)\/tag-(\d+)/);
    return m ? { id: m[2], slug: m[1], name: $(a).text().trim() } : null;
  }).get();
  const content = $('.postdisplay_content_inner').first().clone();
  content.find('.pagination-outer, script, style, .bg-light').remove();
  const desc = $('.postdisplay_description .pbwidget-body').first().clone();
  desc.find('.node_description:empty').remove();
  const descHtml = desc.html()?.trim() || '';
  const featured = $('.postdisplay_image img').attr('src') || $('.postdisplay_image img').attr('data-url') || meta('og:image');
  const yt = $('.postdisplay_youtube iframe, .postdisplay_video iframe').attr('src') || '';
  return {
    id,
    path: decodeURI(u.pathname),
    title: $('h1.node_title').first().text().trim() || meta('og:title'),
    subtitle: $('.node_subtitle').first().text().trim(),
    descriptionHtml: /\S/.test(cheerio.load(descHtml).text()) ? descHtml : '',
    contentHtml: content.html()?.trim() || '',
    categories: catLinks,
    tags: tagLinks,
    authorName: $('.postdisplay_author a').first().text().trim() || meta('twitter:data2') || '',
    publishedAt: meta('article:published_time') ? new Date(meta('article:published_time')).toISOString() : null,
    updatedAt: meta('article:modified_time') ? new Date(meta('article:modified_time')).toISOString() : null,
    featuredImage: mediaPath(featured),
    youtube: yt,
    seoDescription: meta('description'),
  };
}

export function parseTitle(html) {
  const $ = cheerio.load(html);
  const h = $('h1.node_title, .pbwidget-title span, h1').first().text().trim();
  const t = $('title').text().split(' - ')[0].trim();
  return h || t;
}

// Static pages: take the content block with the most text inside <main>.
export function parseStaticPage(html, url) {
  const $ = cheerio.load(html);
  const title = $('h1.node_title, h1').first().text().trim() || $('title').text().split(' - ')[0].trim();
  let best = null; let bestLen = 0;
  $('main .pbwidget-body, .site-content .pbwidget-body').each((_, el) => {
    const e = $(el);
    if (e.find('.pbwidget-body').length) return;
    const len = e.text().trim().length;
    if (len > bestLen && !e.closest('.categorypost, .sharewidget, .ad-slot, .tickerbar').length) { best = e; bestLen = len; }
  });
  const body = best ? best.clone() : $('<div/>');
  body.find('script, style, h1.node_title').remove();
  return { slug: new URL(url).pathname.replace(/^\/|\/$/g, ''), title, contentHtml: body.html()?.trim() || '' };
}

// Site-wide settings visible on the home page.
export function parseHome(html) {
  const $ = cheerio.load(html);
  const logo = $('.navbar-brand img').attr('src');
  const favicon = $('link[rel="icon"], link[rel="shortcut icon"]').attr('href');
  const menu = $('.main-navigation .nav-link').map((_, a) => ({ label: $(a).text().trim(), url: $(a).attr('href') })).get().filter((m) => m.label && m.url && m.url !== '/');
  const footerLinks = $('.footer-links a').map((_, a) => ({ label: $(a).text().trim(), url: new URL($(a).attr('href'), 'https://x').pathname })).get();
  const ga4Ids = [...new Set([...html.matchAll(/gtag\/js\?id=(G-[A-Z0-9]+)/g)].map((m) => m[1]))];
  const adsense = (html.match(/ca-pub-\d{10,20}/) || [])[0] || '';
  const onesignal = (html.match(/appId:\s*["']([0-9a-f-]{36})["']/) || [])[1] || '';
  const social = {};
  $('.socialwidget a').each((_, a) => { const c = ($(a).attr('class') || '').split(/\s+/).find((x) => ['facebook', 'twitter', 'youtube', 'instagram', 'linkedin', 'telegram'].includes(x)); const h = $(a).attr('href'); if (c && h && h !== '#') social[c] = h; });
  const epaperCats = [...html.matchAll(/\/epaper\/category\/(\d+)\/([^"'<>\s]+)/g)].map((m) => ({ id: m[1], name: decodeURIComponent(m[2]) }));
  return { logo: mediaPath(logo), logoUrl: logo, favicon: mediaPath(favicon), faviconUrl: favicon, menu, footerLinks, ga4Ids, adsense, onesignal, social, epaperCats };
}

// Rewrites image links inside article HTML to the new /media/... paths; returns the list to copy.
export function localiseImages(html, base) {
  const $ = cheerio.load(html || '', null, false);
  const toCopy = [];
  $('img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || '';
    const abs = new URL(src, base).toString();
    const p = mediaPath(abs);
    if (p && new URL(abs).host === new URL(base).host) { toCopy.push(p); $(el).attr('src', `/media/${p}`).removeAttr('srcset').removeAttr('data-src'); }
  });
  $('a[href]').each((_, el) => {
    const h = $(el).attr('href');
    try { const u = new URL(h, base); if (u.host === new URL(base).host) $(el).attr('href', u.pathname + u.search); } catch {}
  });
  return { html: $.html(), images: toCopy };
}
