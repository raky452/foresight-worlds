// Public website and epaper. URLs match the old site so links and Google rankings carry over.
import express from 'express';
import {
  publicPosts, getPost, listCategories, listTags, postPath, getPage, listRedirects,
  publicEditions, getEdition, editionUrl, findMap,
} from '../lib/content.js';
import { youtubeEmbed } from '../lib/sanitize.js';
import { todayLocal, isoLocal, HttpError } from '../lib/util.js';
import { feedRoutes } from './feeds.js';

const PER_PAGE = 20;

function isPrimaryHost(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
  return (req.site.domains || []).map((d) => d.toLowerCase()).includes(host);
}

async function ticker(site) {
  return (await publicPosts(site.id, { limit: site.settings.ticker?.count || 15 })).items;
}

function catNamesFor(items, cats) {
  return items.map((e) => ({ ...e, catNames: cats.filter((c) => e.catIds.includes(c.id)).map((c) => ({ id: c.id, name: c.name })) }));
}

function pageNum(req) { return Math.max(1, parseInt(req.query.page, 10) || 1); }

// Splits an article body after the first paragraph, to place the in-article ad like today.
function splitBody(html) {
  const i = html.indexOf('</p>');
  if (i < 0 || i > html.length - 200) return [html, ''];
  return [html.slice(0, i + 4), html.slice(i + 4)];
}

export function publicRoutes() {
  const r = express.Router();

  // Shared locals for every public page
  r.use(async (req, res, next) => {
    try {
      res.locals.path = req.path;
      res.locals.staging = !isPrimaryHost(req);
      // The staging address must never be indexed by Google (duplicate of the live site).
      res.locals.noindex = res.locals.staging;
      if (res.locals.staging) res.set('X-Robots-Tag', 'noindex, nofollow');
      next();
    } catch (e) { next(e); }
  });

  // Admin-managed 301 redirects
  r.use(async (req, res, next) => {
    try {
      const list = await listRedirects(req.site.id);
      const hit = list.find((x) => x.from === req.path || x.from === decodeURI(req.path));
      if (hit) return res.redirect(301, hit.to);
      next();
    } catch (e) { next(e); }
  });

  r.use(feedRoutes());

  r.get('/', async (req, res, next) => {
    try {
      const site = req.site;
      const s = site.settings;
      const cats = await listCategories(site.id, 'post');
      const all = (await publicPosts(site.id, { limit: 60 })).items;
      const used = new Set();
      const take = (list, n) => { const o = []; for (const it of list) { if (o.length >= n) break; if (!used.has(it.id)) { used.add(it.id); o.push(it); } } return o; };
      const lead = take(all.filter((i) => i.img), 1)[0] || take(all, 1)[0];
      const latest = take(all, 6);
      const row = take(all.filter((i) => i.img), 4);
      const sectionCats = (s.homeSections?.length ? s.homeSections.map((id) => cats.find((c) => c.id === id)).filter(Boolean) : cats.slice(0, 3));
      const sections = [];
      for (const c of sectionCats) {
        const items = (await publicPosts(site.id, { categoryId: c.id, limit: 8 })).items.filter((i) => !used.has(i.id)).slice(0, 4);
        items.forEach((i) => used.add(i.id));
        sections.push({ name: c.name, url: `/${c.slug}/category-${c.id}`, items });
      }
      const epCats = await listCategories(site.id, 'epaper');
      const editions = catNamesFor((await publicEditions(site.id, { limit: s.epaper.homeCount || 18 })).items, epCats);
      const more = all.slice(0, 10);
      res.render('classic/home.njk', {
        lead, latest, row, sections, editions, more, ticker: await ticker(site),
        epaperTitle: epCats.find((c) => c.featured)?.name || 'ఈ-పేపర్‌', canonical: '/',
      });
    } catch (e) { next(e); }
  });

  // ---------- epaper ----------
  r.get('/epaper', async (req, res, next) => {
    try {
      const page = pageNum(req);
      const cats = await listCategories(req.site.id, 'epaper');
      const { total, items } = await publicEditions(req.site.id, { limit: 18, offset: (page - 1) * 18 });
      res.render('classic/epaper-home.njk', {
        pageTitle: 'ఈ-పేపర్‌', heading: cats.find((c) => c.featured)?.name || 'ఈ-పేపర్‌', items: catNamesFor(items, cats),
        page, pages: Math.ceil(total / 18), activeMenu: '/epaper', ticker: await ticker(req.site),
        ogImage: items[0] ? `/media-webp/c600x315/${items[0].cover}` : null,
      });
    } catch (e) { next(e); }
  });

  r.get('/epaper/category/:id/:name?', async (req, res, next) => {
    try {
      const cats = await listCategories(req.site.id, 'epaper');
      const cat = cats.find((c) => c.id === req.params.id);
      if (!cat) throw new HttpError(404, 'Category not found');
      const page = pageNum(req);
      const { total, items } = await publicEditions(req.site.id, { categoryId: cat.id, limit: 18, offset: (page - 1) * 18 });
      res.render('classic/epaper-home.njk', { pageTitle: cat.name, heading: cat.name, items: catNamesFor(items, cats), page, pages: Math.ceil(total / 18), activeMenu: '/epaper', ticker: await ticker(req.site) });
    } catch (e) { next(e); }
  });

  r.get('/epaper/date/:date', async (req, res, next) => {
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) throw new HttpError(404, 'Not found');
      const { items } = await publicEditions(req.site.id, { date: req.params.date, limit: 18 });
      if (items.length === 1) return res.redirect(editionUrl(items[0]));
      const cats = await listCategories(req.site.id, 'epaper');
      res.render('classic/epaper-home.njk', { pageTitle: req.params.date, heading: 'ఈ-పేపర్‌', dateFilter: req.params.date, items: catNamesFor(items, cats), page: 1, pages: 1, activeMenu: '/epaper', noindex: true });
    } catch (e) { next(e); }
  });

  async function viewEdition(req, res, next) {
    try {
      const ed = await getEdition(req.site.id, req.params.id);
      const now = new Date().toISOString();
      if (!ed || !['public', 'scheduled'].includes(ed.status) || !ed.publishedAt || ed.publishedAt > now || !ed.pages?.length) throw new HttpError(404, 'Edition not found');
      ed.id = req.params.id;
      const pageCount = ed.pages.length;
      const pageNo = Math.min(Math.max(1, parseInt(req.params.page, 10) || 1), pageCount);
      const page = ed.pages[pageNo - 1];
      const edUrl = editionUrl(ed);
      const start = Math.max(1, Math.min(pageNo - 2, pageCount - 4));
      const pageWindow = []; for (let n = start; n <= Math.min(pageCount, start + 4); n++) pageWindow.push(n);
      const latest = (await publicPosts(req.site.id, { limit: 6 })).items;
      res.render('classic/epaper-view.njk', {
        ed, page, pageNo, pageCount, pageWindow, edUrl, latest, today: todayLocal(),
        pageTitle: `${ed.title}${page.title ? ' - ' + page.title : ''}`,
        canonical: pageNo > 1 ? `${edUrl}/${pageNo}` : edUrl,
        ogImage: `/media-webp/c600x315/${page.image.path}`, activeMenu: '/epaper', epaperPage: true,
        bodyClass: 'pg-view', ticker: await ticker(req.site),
      });
    } catch (e) { next(e); }
  }
  r.get('/epaper/view/:id/:alias', viewEdition);
  r.get('/epaper/view/:id/:alias/:page', viewEdition);
  r.get('/epaper/view/:id', viewEdition);

  r.get('/epaper/news/:id/:alias?', async (req, res, next) => {
    try {
      const found = await findMap(req.site.id, req.params.id);
      const now = new Date().toISOString();
      if (!found || !['public', 'scheduled'].includes(found.edition.status) || found.edition.publishedAt > now) throw new HttpError(404, 'Story not found');
      const edId = found.edition.id;
      const edUrl = editionUrl({ id: edId, alias: found.edition.alias });
      res.render('classic/epaper-news.njk', {
        ed: found.edition, pageNo: found.pageNo, edUrl, imgUrl: `/map-image/${req.params.id}.jpg`,
        pageTitle: `${found.map.title || 'Page ' + found.pageNo} - ${found.edition.title}`,
        ogImage: `/map-image/${req.params.id}-600x315.jpg`, epaperPage: true, embedded: req.query.embed === '1',
        bodyClass: req.query.embed === '1' ? 'embedded-story' : '', activeMenu: '/epaper',
      });
    } catch (e) { next(e); }
  });

  r.get(/^\/epaper\/c\/(\d+)\/(\d+)\/(\d+-\d+-\d+-\d+)$/, async (req, res, next) => {
    try {
      const [ed, pg, box] = [req.params[0], req.params[1], req.params[2]];
      const edition = await getEdition(req.site.id, ed);
      const idx = edition?.pages?.findIndex((p) => String(p.id) === pg) ?? -1;
      if (!edition || idx < 0 || edition.publishedAt > new Date().toISOString()) throw new HttpError(404, 'Clip not found');
      const edUrl = editionUrl({ id: ed, alias: edition.alias });
      res.render('classic/clip.njk', { ed: edition, pageNo: idx + 1, edUrl, imgUrl: `/epaper/clip/${ed}/${pg}/${box}.jpg`, pageTitle: edition.title, ogImage: `/epaper/clip/${ed}/${pg}/${box}.jpg`, epaperPage: true, noindex: true });
    } catch (e) { next(e); }
  });

  // ---------- news site ----------
  r.get('/:slug/category-:id', async (req, res, next) => {
    try {
      const cats = await listCategories(req.site.id);
      const cat = cats.find((c) => c.id === req.params.id);
      if (!cat) throw new HttpError(404, 'Category not found');
      const page = pageNum(req);
      const { total, items } = await publicPosts(req.site.id, { categoryId: cat.id, limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
      res.render('classic/listing.njk', { pageTitle: cat.name, heading: cat.name, items, page, pages: Math.ceil(total / PER_PAGE), activeMenu: `/${cat.slug}/category-${cat.id}`, ticker: await ticker(req.site) });
    } catch (e) { next(e); }
  });

  r.get('/:slug/tag-:id', async (req, res, next) => {
    try {
      const tag = (await listTags(req.site.id)).find((t) => t.id === req.params.id);
      if (!tag) throw new HttpError(404, 'Tag not found');
      const page = pageNum(req);
      const { total, items } = await publicPosts(req.site.id, { tagId: tag.id, limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
      res.render('classic/listing.njk', { pageTitle: tag.name, heading: tag.name, items, page, pages: Math.ceil(total / PER_PAGE), ticker: await ticker(req.site) });
    } catch (e) { next(e); }
  });

  r.get('/:a/author-:id', (req, res) => res.redirect(302, '/'));

  async function article(req, res, next) {
    try {
      const post = await getPost(req.site.id, req.params.id);
      const now = new Date().toISOString();
      const preview = req.query.preview && req.query.preview === post?.previewToken;
      if (!post || (!preview && (!['public', 'scheduled'].includes(post.status) || !post.publishedAt || post.publishedAt > now))) throw new HttpError(404, 'Article not found');
      post.id = req.params.id;
      const cats = await listCategories(req.site.id);
      const canonical = postPath(post, cats);
      if (!preview && decodeURI(req.path) !== decodeURI(canonical)) return res.redirect(301, canonical);
      const tags = (await listTags(req.site.id)).filter((t) => (post.tagIds || []).includes(t.id));
      const postCats = cats.filter((c) => (post.categoryIds || []).includes(c.id));
      const related = (await publicPosts(req.site.id, { categoryId: post.primaryCategoryId || postCats[0]?.id, limit: 8, excludeIds: [post.id] })).items;
      const [bodyTop, bodyRest] = splitBody(post.contentHtml || '');
      const s = req.site.settings;
      const img = post.featuredImage?.path ? `/media-webp/c600x315/${post.featuredImage.path}` : null;
      const url = res.locals.base + canonical;
      const jsonld = {
        '@context': 'https://schema.org', '@type': 'NewsArticle', headline: post.title, inLanguage: s.language || 'te',
        datePublished: isoLocal(post.publishedAt), dateModified: isoLocal(post.updatedAt || post.publishedAt),
        mainEntityOfPage: url, url, image: img ? [res.locals.base + img] : undefined,
        author: post.authorName ? { '@type': 'Person', name: post.authorName } : undefined,
        publisher: { '@type': 'NewsMediaOrganization', name: s.title, logo: s.logo ? { '@type': 'ImageObject', url: `${res.locals.base}/media/${s.logo}` } : undefined },
      };
      res.render('classic/article.njk', {
        post, cats: postCats, tags, related, bodyTop, bodyRest, youtube: youtubeEmbed(post.youtube), jsonld,
        pageTitle: post.seo?.title || post.title, metaDescription: post.seo?.description || post.excerpt || '',
        ogImage: img, ogType: 'article', canonical, noindex: res.locals.noindex || preview || post.seo?.noindex,
        activeMenu: postCats[0] ? `/${postCats[0].slug}/category-${postCats[0].id}` : '', ticker: await ticker(req.site),
      });
    } catch (e) { next(e); }
  }
  r.get('/:cat/:slug/article-:id', article);
  r.get('/:slug/article-:id', article);

  // Static pages (About, Contact, policies)
  r.get('/:slug', async (req, res, next) => {
    try {
      const page = await getPage(req.site.id, req.params.slug);
      if (!page || page.status === 'draft') return next();
      res.render('classic/page.njk', { page, pageTitle: page.title, ticker: await ticker(req.site) });
    } catch (e) { next(e); }
  });

  return r;
}
