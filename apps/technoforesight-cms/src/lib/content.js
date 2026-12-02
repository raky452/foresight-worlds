// Content service: every read and write of site content goes through here, so the
// multi-tenant rule "all data lives under sites/{siteId}/" is enforced in one place.
//
// To keep public pages to 1-3 Firestore reads, published posts and editions are also
// summarised in two index documents (sites/{id}/meta/postIndex, .../editionIndex) that
// are updated on every save and cached briefly in memory.
import { getStore } from './db/index.js';
import { cached, invalidate, excerpt, slugify, HttpError } from './util.js';
import { config } from '../config.js';

export const ROLES = ['admin', 'editor', 'reporter'];

export function defaultSettings(name = 'New site') {
  return {
    title: name, tagline: '', description: '', siteUrl: '', language: 'te',
    logo: '', favicon: '', email: '',
    social: { facebook: '', twitter: '', youtube: '', instagram: '', linkedin: '', telegram: '' },
    adsenseClient: '', ga4Ids: [], onesignalAppId: '', adsTxt: '', customHead: '',
    ticker: { label: 'తాజా వార్తలు', count: 15 },
    menu: [], footerLinks: [], homeSections: [], footerText: '',
    epaper: { blockRightClick: true, clipHeader: true, clipFooter: true, homeCount: 18 },
    ai: { enabled: true, keyEnc: '', keyMask: '', model: 'gemini-flash-latest', fallbackModel: 'gemini-flash-lite-latest', styleGuide: '' },
    defaultPostStatus: 'public',
  };
}

const P = (site, ...rest) => ['sites', site, ...rest].join('/');

// Keeps a counter at or above an imported id so new items never reuse old numbers.
export async function bumpCounter(site, name, value) {
  if (!Number.isFinite(value)) return;
  const db = await getStore();
  await db.transact(async (t) => {
    const cur = (await t.get(P(site, 'counters', name)))?.value || 0;
    if (value > cur) await t.set(P(site, 'counters', name), { value });
  });
}

// ---------- sites ----------
export async function getSite(id) {
  return cached(`site:${id}`, config.cacheSeconds, async () => {
    const db = await getStore();
    const s = await db.get(`sites/${id}`);
    if (!s) return null;
    const d = defaultSettings(s.name);
    s.settings = { ...d, ...(s.settings || {}) };
    for (const k of ['social', 'ticker', 'epaper', 'ai']) s.settings[k] = { ...d[k], ...(s.settings[k] || {}) };
    return s;
  });
}

export async function listSites() {
  const db = await getStore();
  return db.list('sites');
}

export async function findSiteByHost(host) {
  const h = String(host || '').toLowerCase().split(':')[0];
  const map = await cached('sites:hosts', 60, async () => {
    const out = {};
    for (const s of await listSites()) for (const d of s.domains || []) out[d.toLowerCase()] = s.id;
    return out;
  });
  return map[h] || null;
}

export async function saveSite(id, data) {
  if (!/^[a-z0-9-]{2,40}$/.test(id)) throw new HttpError(400, 'Site id must be 2-40 lowercase letters, digits or dashes');
  const db = await getStore();
  await db.set(`sites/${id}`, { ...data, updatedAt: new Date().toISOString() }, { merge: true });
  invalidate(`site:${id}`); invalidate('sites:hosts');
}

export async function updateSettings(siteId, patch) {
  const site = await getSite(siteId);
  const settings = { ...site.settings, ...patch };
  await saveSite(siteId, { settings });
  return settings;
}

// ---------- taxonomy ----------
// Post categories and epaper categories are separate lists with their own ids
// (the old site numbered them separately, and their URLs use those numbers).
const TERM_COL = { category: 'categories', epcategory: 'epaperCategories', tag: 'tags' };

export async function listCategories(site, type = 'post') {
  const col = type === 'epaper' ? 'epaperCategories' : 'categories';
  return cached(`${col}:${site}`, config.cacheSeconds, async () => {
    const db = await getStore();
    return (await db.list(P(site, col))).map((c) => ({ ...c, type: type === 'epaper' ? 'epaper' : 'post' }))
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || Number(a.id) - Number(b.id));
  });
}

export async function listTags(site) {
  return cached(`tags:${site}`, config.cacheSeconds, async () => {
    const db = await getStore();
    return (await db.list(P(site, 'tags'))).sort((a, b) => a.name.localeCompare(b.name));
  });
}

export async function saveTerm(site, kind, id, data) {
  const col = TERM_COL[kind];
  if (!col) throw new HttpError(400, 'Unknown list');
  const db = await getStore();
  const tid = id || String(await db.nextId(P(site, 'counters', col), 1));
  const name = String(data.name || '').trim();
  if (!name) throw new HttpError(400, 'Name is required');
  await db.set(P(site, col, tid), {
    name, slug: slugify(data.slug || name, `${kind}-${tid}`),
    ...(kind !== 'tag' ? { order: Number(data.order ?? 99), featured: Boolean(data.featured) } : {}),
  }, { merge: true });
  invalidate(`${col}:${site}`);
  return tid;
}

export async function deleteTerm(site, kind, id) {
  const col = TERM_COL[kind];
  if (!col) throw new HttpError(400, 'Unknown list');
  const db = await getStore();
  await db.delete(P(site, col, id));
  invalidate(`${col}:${site}`);
}

// ---------- posts ----------
export function postPath(post, cats) {
  if (post.path) return post.path;
  const cat = cats.find((c) => c.id === post.primaryCategoryId) || cats.find((c) => (post.categoryIds || []).includes(c.id));
  return `${cat ? '/' + cat.slug : ''}/${post.slug || 'post'}/article-${post.id}`;
}

function summarise(post, cats) {
  const cat = cats.find((c) => c.id === post.primaryCategoryId) || cats.find((c) => (post.categoryIds || []).includes(c.id));
  return {
    id: post.id, title: post.title, url: postPath(post, cats), img: post.featuredImage?.path || '',
    imgW: post.featuredImage?.width || 0, imgH: post.featuredImage?.height || 0,
    date: post.publishedAt, catId: cat?.id || '', cat: cat?.name || '', catIds: post.categoryIds || [],
    tagIds: post.tagIds || [], excerpt: post.excerpt || excerpt(post.subtitle || post.contentHtml, 220),
    author: post.authorName || '', status: post.status,
  };
}

async function readIndex(site, name) {
  return cached(`idx:${site}:${name}`, config.cacheSeconds, async () => {
    const db = await getStore();
    return (await db.get(P(site, 'meta', name)))?.items || [];
  });
}

async function writeIndexItem(site, name, id, item) {
  const db = await getStore();
  await db.transact(async (t) => {
    const doc = (await t.get(P(site, 'meta', name))) || { items: [] };
    const items = doc.items.filter((i) => String(i.id) !== String(id));
    if (item) items.push(item);
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    await t.set(P(site, 'meta', name), { items, updatedAt: new Date().toISOString() });
  });
  invalidate(`idx:${site}:${name}`);
}

const visible = (i, now = new Date().toISOString()) => (i.status === 'public' || i.status === 'scheduled') && i.date && i.date <= now;

export async function publicPosts(site, { categoryId, tagId, limit = 20, offset = 0, excludeIds = [] } = {}) {
  let items = (await readIndex(site, 'postIndex')).filter((i) => visible(i));
  if (categoryId) items = items.filter((i) => i.catIds.includes(categoryId));
  if (tagId) items = items.filter((i) => i.tagIds.includes(tagId));
  if (excludeIds.length) items = items.filter((i) => !excludeIds.includes(i.id));
  return { total: items.length, items: items.slice(offset, offset + limit) };
}

export async function getPost(site, id) {
  const db = await getStore();
  return db.get(P(site, 'posts', String(id)));
}

export async function listPostsAdmin(site, { status, limit = 50, offset = 0, authorUid } = {}) {
  const db = await getStore();
  const where = [];
  if (status) where.push(['status', '==', status]);
  if (authorUid) where.push(['authorUid', '==', authorUid]);
  return db.list(P(site, 'posts'), { where, orderBy: ['updatedAt', 'desc'], limit, offset,
    select: ['title', 'status', 'publishedAt', 'updatedAt', 'authorName', 'categoryIds', 'path', 'slug', 'primaryCategoryId'] });
}

export async function savePost(site, id, data, user, { allowCreate = false } = {}) {
  const db = await getStore();
  const now = new Date().toISOString();
  const pid = id ? String(id) : String(await db.nextId(P(site, 'counters', 'posts'), 1));
  const prev = id ? await db.get(P(site, 'posts', pid)) : null;
  if (id && !prev && !allowCreate) throw new HttpError(404, 'Post not found');
  if (id && !prev && allowCreate) await bumpCounter(site, 'posts', Number(pid));
  let status = data.status || prev?.status || 'draft';
  if (user && user.role === 'reporter' && ['public', 'scheduled'].includes(status)) status = 'pending';
  let publishedAt = data.publishedAt || prev?.publishedAt || null;
  if (status === 'public' && (!publishedAt || publishedAt > now) && !data.publishedAt) publishedAt = now;
  if (status === 'scheduled' && !publishedAt) throw new HttpError(400, 'Choose a date and time to schedule the post');
  if (status === 'public' && publishedAt > now) status = 'scheduled';
  const post = {
    ...(prev || {}),
    ...data,
    status, publishedAt,
    slug: slugify(data.slug ?? prev?.slug ?? '', `post-${pid}`),
    updatedAt: now,
    createdAt: prev?.createdAt || now,
    authorUid: prev?.authorUid || user?.uid || '',
    authorName: data.authorName || prev?.authorName || user?.name || '',
    updatedBy: user?.uid || '',
  };
  delete post.id;
  await db.set(P(site, 'posts', pid), post);
  const cats = await listCategories(site);
  post.id = pid;
  await writeIndexItem(site, 'postIndex', pid, ['public', 'scheduled'].includes(status) ? summarise(post, cats) : null);
  return { id: pid, post };
}

export async function deletePost(site, id) {
  const db = await getStore();
  await db.delete(P(site, 'posts', String(id)));
  await writeIndexItem(site, 'postIndex', String(id), null);
}

export async function rebuildPostIndex(site) {
  const db = await getStore();
  const cats = await listCategories(site);
  const posts = await db.list(P(site, 'posts'), { where: [['status', 'in', ['public', 'scheduled']]] });
  const items = posts.map((p) => summarise(p, cats)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  await db.set(P(site, 'meta', 'postIndex'), { items, updatedAt: new Date().toISOString() });
  invalidate(`idx:${site}:postIndex`);
  return items.length;
}

// ---------- editions ----------
// An edition embeds its pages; each page embeds its area maps (story boxes).
// Map ids are global per site so the old /epaper/news/{id}/{alias} URLs keep working.
function editionSummary(e) {
  const p1 = (e.pages || [])[0];
  return {
    id: e.id, title: e.title, alias: e.alias, date: e.publishedAt, edDate: e.date, catIds: e.categoryIds || [],
    cover: p1?.image?.path || '', pages: (e.pages || []).length, status: e.status,
  };
}

export function editionUrl(e, page) {
  const alias = encodeURIComponent(e.alias || 'edition');
  return `/epaper/view/${e.id}/${alias}${page ? '/' + page : ''}`;
}

export async function publicEditions(site, { categoryId, limit = 18, offset = 0, date } = {}) {
  let items = (await readIndex(site, 'editionIndex')).filter((i) => visible(i) && i.pages > 0);
  if (categoryId) items = items.filter((i) => i.catIds.includes(categoryId));
  if (date) items = items.filter((i) => i.edDate === date);
  return { total: items.length, items: items.slice(offset, offset + limit) };
}

export async function getEdition(site, id) {
  const db = await getStore();
  return db.get(P(site, 'editions', String(id)));
}

export async function listEditionsAdmin(site, { limit = 50, offset = 0 } = {}) {
  const db = await getStore();
  return db.list(P(site, 'editions'), { orderBy: ['date', 'desc'], limit, offset });
}

export async function saveEdition(site, id, data, user, { allowCreate = false } = {}) {
  const db = await getStore();
  const now = new Date().toISOString();
  const eid = id ? String(id) : String(await db.nextId(P(site, 'counters', 'editions'), 1));
  const prev = id ? await db.get(P(site, 'editions', eid)) : null;
  if (id && !prev && !allowCreate) throw new HttpError(404, 'Edition not found');
  if (id && !prev && allowCreate) await bumpCounter(site, 'editions', Number(eid));
  let status = data.status || prev?.status || 'public';
  let publishedAt = data.publishedAt || prev?.publishedAt || null;
  if (status === 'public' && !publishedAt) publishedAt = now;
  if (status === 'scheduled' && !publishedAt) throw new HttpError(400, 'Choose a date and time to schedule the edition');
  if (status === 'public' && publishedAt > now) status = 'scheduled';
  const ed = {
    ...(prev || { pages: [] }), ...data, status, publishedAt,
    alias: data.alias || prev?.alias || slugify(data.title || '', `edition-${eid}`),
    updatedAt: now, createdAt: prev?.createdAt || now, updatedBy: user?.uid || '',
  };
  delete ed.id;
  // keep the global map lookup in sync
  const oldMaps = new Set((prev?.pages || []).flatMap((p) => (p.maps || []).map((m) => String(m.id))));
  for (const pg of ed.pages || []) {
    for (const m of pg.maps || []) {
      if (!m.id) m.id = String(await db.nextId(P(site, 'counters', 'maps'), 1));
      else if (allowCreate) await bumpCounter(site, 'maps', Number(m.id));
      if (!m.alias) m.alias = Math.random().toString(16).slice(2, 15);
      oldMaps.delete(String(m.id));
      await db.set(P(site, 'maps', String(m.id)), { editionId: eid, pageId: String(pg.id), alias: m.alias });
    }
  }
  for (const gone of oldMaps) await db.delete(P(site, 'maps', gone));
  await db.set(P(site, 'editions', eid), ed);
  ed.id = eid;
  await writeIndexItem(site, 'editionIndex', eid, ['public', 'scheduled'].includes(status) ? editionSummary(ed) : null);
  return { id: eid, edition: ed };
}

export async function deleteEdition(site, id) {
  const db = await getStore();
  const ed = await getEdition(site, id);
  for (const pg of ed?.pages || []) for (const m of pg.maps || []) await db.delete(P(site, 'maps', String(m.id)));
  await db.delete(P(site, 'editions', String(id)));
  await writeIndexItem(site, 'editionIndex', String(id), null);
}

export async function nextPageId(site) {
  const db = await getStore();
  return String(await db.nextId(P(site, 'counters', 'pages'), 1));
}

export async function findMap(site, mapId) {
  const db = await getStore();
  const ref = await db.get(P(site, 'maps', String(mapId)));
  if (!ref) return null;
  const ed = await getEdition(site, ref.editionId);
  if (!ed) return null;
  const pageIndex = ed.pages.findIndex((p) => String(p.id) === ref.pageId);
  const page = ed.pages[pageIndex];
  const map = page?.maps?.find((m) => String(m.id) === String(mapId));
  return map ? { edition: ed, page, pageNo: pageIndex + 1, map } : null;
}

export async function rebuildEditionIndex(site) {
  const db = await getStore();
  const eds = await db.list(P(site, 'editions'), { where: [['status', 'in', ['public', 'scheduled']]] });
  const items = eds.map(editionSummary).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  await db.set(P(site, 'meta', 'editionIndex'), { items, updatedAt: new Date().toISOString() });
  invalidate(`idx:${site}:editionIndex`);
  return items.length;
}

// ---------- static pages ----------
export async function getPage(site, slug) {
  return cached(`page:${site}:${slug}`, config.cacheSeconds, async () => {
    const db = await getStore();
    return db.get(P(site, 'pages', slug));
  });
}
export async function listPages(site) { const db = await getStore(); return db.list(P(site, 'pages')); }
export async function savePage(site, slug, data) {
  const s = slugify(slug || data.slug || data.title);
  const db = await getStore();
  await db.set(P(site, 'pages', s), { title: data.title, contentHtml: data.contentHtml || '', status: data.status || 'public', updatedAt: new Date().toISOString() });
  invalidate(`page:${site}:${s}`);
  return s;
}
export async function deletePage(site, slug) { const db = await getStore(); await db.delete(P(site, 'pages', slug)); invalidate(`page:${site}:${slug}`); }

// ---------- redirects ----------
export async function listRedirects(site) {
  return cached(`redir:${site}`, 60, async () => {
    const db = await getStore();
    return db.list(P(site, 'redirects'));
  });
}
export async function saveRedirect(site, id, { from, to }) {
  const db = await getStore();
  const rid = id || String(await db.nextId(P(site, 'counters', 'redirects'), 1));
  if (!from?.startsWith('/')) throw new HttpError(400, 'The old address must start with /');
  await db.set(P(site, 'redirects', rid), { from: from.trim(), to: String(to || '/').trim() });
  invalidate(`redir:${site}`);
  return rid;
}
export async function deleteRedirect(site, id) { const db = await getStore(); await db.delete(P(site, 'redirects', id)); invalidate(`redir:${site}`); }

// ---------- media library ----------
export async function addMedia(site, item) {
  const db = await getStore();
  const id = String(await db.nextId(P(site, 'counters', 'media'), 1));
  await db.set(P(site, 'media', id), { ...item, createdAt: new Date().toISOString() });
  return id;
}
export async function listMedia(site, { limit = 60, offset = 0 } = {}) {
  const db = await getStore();
  return db.list(P(site, 'media'), { orderBy: ['createdAt', 'desc'], limit, offset });
}
export async function deleteMedia(site, id) { const db = await getStore(); await db.delete(P(site, 'media', id)); }

// ---------- users ----------
// users/{uid}: { email, name, sites: { [siteId]: role }, disabled }
export async function getUser(uid) { const db = await getStore(); return db.get(`users/${uid}`); }
export async function saveUser(uid, data) { const db = await getStore(); await db.set(`users/${uid}`, data, { merge: true }); }
export async function listSiteUsers(site) {
  const db = await getStore();
  return (await db.list('users')).filter((u) => u.sites && u.sites[site]);
}
export async function findUserByEmail(email) {
  const db = await getStore();
  return (await db.list('users', { where: [['email', '==', String(email).toLowerCase()]], limit: 1 }))[0] || null;
}

// ---------- audit log ----------
export async function audit(site, user, action, detail = {}) {
  try {
    const db = await getStore();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.set(P(site, 'audit', id), { at: new Date().toISOString(), uid: user?.uid || '', email: user?.email || '', action, detail });
  } catch (e) { console.error('audit failed', e.message); }
}
