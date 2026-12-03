// Admin portal: pages (server-rendered shells) and the JSON API they call.
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { createSession, clearSession, loadUser, requireRole, createAuthUser, setAuthDisabled, setAuthPassword } from '../lib/auth.js';
import * as C from '../lib/content.js';
import { getStorage } from '../lib/storage/index.js';
import { mediaKey } from '../public-site/media.js';
import { imageInfo, normaliseJpeg, pdfToJpegs } from '../lib/images.js';
import { cleanHtml, cleanText } from '../lib/sanitize.js';
import { runAction, ACTIONS, testKey, usage, resolveKey } from '../lib/ai.js';
import { encrypt, maskKey, monthFolder, safeFilename, slugify, HttpError, excerpt, invalidate } from '../lib/util.js';
import { importDocx, importHtml } from './importers.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });
const ALL = ['admin', 'editor', 'reporter'];
const EDITORS = ['admin', 'editor'];
const ADMINS = ['admin'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function storeImage(site, buffer, originalName, { folder = monthFolder(), keepFormat = false } = {}) {
  const st = await getStorage();
  const info = await imageInfo(buffer);
  if (!info.width) throw new HttpError(400, 'That file is not an image we can read');
  let buf = buffer; let name = safeFilename(originalName || 'image.jpg');
  if (!keepFormat || !['jpeg', 'png', 'webp', 'gif'].includes(info.format)) {
    buf = await normaliseJpeg(buffer, { maxWidth: 2400 });
    name = name.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
  }
  const unique = `${crypto.randomBytes(5).toString('hex')}-${name}`;
  const p = `${folder}/${unique}`;
  const fin = await imageInfo(buf);
  await st.put(mediaKey(site, p), buf, { contentType: buf === buffer ? `image/${info.format === 'jpeg' ? 'jpeg' : info.format}` : 'image/jpeg', cacheControl: 'public, max-age=2592000' });
  return { path: p, width: fin.width, height: fin.height, size: buf.length };
}

function postInput(b) {
  const out = {
    title: cleanText(b.title, 300),
    subtitle: cleanText(b.subtitle, 600),
    contentHtml: cleanHtml(b.contentHtml),
    descriptionHtml: cleanHtml(b.descriptionHtml),
    youtube: cleanText(b.youtube, 300),
    categoryIds: Array.isArray(b.categoryIds) ? b.categoryIds.map(String) : [],
    primaryCategoryId: b.primaryCategoryId ? String(b.primaryCategoryId) : '',
    tagIds: Array.isArray(b.tagIds) ? b.tagIds.map(String) : [],
    featuredImage: b.featuredImage?.path ? { path: String(b.featuredImage.path), width: Number(b.featuredImage.width) || 0, height: Number(b.featuredImage.height) || 0 } : null,
    seo: { title: cleanText(b.seo?.title, 200), description: cleanText(b.seo?.description, 320), keywords: cleanText(b.seo?.keywords, 300), noindex: Boolean(b.seo?.noindex) },
    editorNotes: cleanText(b.editorNotes, 2000),
    excerpt: cleanText(b.excerpt, 400),
  };
  if (!out.primaryCategoryId && out.categoryIds.length) out.primaryCategoryId = out.categoryIds[0];
  if (b.slug !== undefined) out.slug = slugify(b.slug);
  if (b.status) out.status = ['public', 'private', 'draft', 'scheduled', 'pending'].includes(b.status) ? b.status : 'draft';
  if (b.publishedAt) out.publishedAt = new Date(b.publishedAt).toISOString();
  if (b.authorName) out.authorName = cleanText(b.authorName, 80);
  return out;
}

// "Label | /url" lines <-> [{label,url}]
const parseLinks = (t) => String(t || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0] && x[1]).map(([label, url]) => ({ label, url }));

export function adminRoutes() {
  const r = express.Router();
  r.use(express.json({ limit: '6mb' }));
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('X-Robots-Tag', 'noindex'); res.locals.path = req.path; next(); });

  // CSRF protection for the JSON API: browsers cannot add this header cross-site.
  r.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'fetch' && !req.path.startsWith('/uploads/local/')) return res.status(403).json({ error: 'Bad request' });
    next();
  });

  // ---------- sign in ----------
  r.get('/login', wrap(async (req, res) => {
    const u = await loadUser(req);
    if (u?.role) return res.redirect(req.query.next?.startsWith('/admin') ? req.query.next : '/admin');
    res.render('admin/login.njk', { authMode: config.authMode, firebaseWeb: config.firebaseWeb, next: req.query.next || '/admin' });
  }));
  // Password reset / set links from the sign-in email land here (instead of Firebase's default page).
  r.get('/auth-action', (req, res) => {
    res.render('admin/login.njk', { authMode: config.authMode, firebaseWeb: config.firebaseWeb, next: '/admin', resetMode: true });
  });
  r.post('/session', wrap(async (req, res) => {
    const who = await createSession(res, { idToken: req.body.idToken, devEmail: req.body.email });
    res.json({ ok: true, email: who.email });
  }));
  r.post('/logout', (req, res) => { clearSession(res); res.json({ ok: true }); });
  r.get('/logout', (req, res) => { clearSession(res); res.redirect('/admin/login'); });

  // Everything below needs a signed-in member of this site.
  r.use(requireRole());
  r.use((req, res, next) => {
    res.locals.can = { edit: EDITORS.includes(req.user.role), admin: req.user.role === 'admin', super: req.user.isSuper };
    res.locals.aiReady = resolveKey(req.site).source !== 'none';
    next();
  });

  const sid = (req) => req.site.id;

  // ---------- pages ----------
  r.get('/', wrap(async (req, res) => {
    const st = await getStorage();
    const [posts, eds, u] = await Promise.all([C.listPostsAdmin(sid(req), { limit: 8 }), C.listEditionsAdmin(sid(req), { limit: 5 }), usage(sid(req))]);
    const pending = await C.listPostsAdmin(sid(req), { status: 'pending', limit: 20 });
    const drafts = await C.listPostsAdmin(sid(req), { status: 'draft', limit: 20 });
    let storageBytes = null;
    if (req.user.role === 'admin' && req.query.storage) storageBytes = (await st.list(`sites/${sid(req)}/media/`)).reduce((a, f) => a + f.size, 0);
    res.render('admin/dashboard.njk', { posts, eds, usage: u, pending, drafts, storageBytes, keySource: resolveKey(req.site).source, trialLimit: config.platformTrialPerDay, title: 'Dashboard' });
  }));

  r.get('/posts', wrap(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const status = req.query.status || '';
    const posts = await C.listPostsAdmin(sid(req), { status: status || undefined, limit: 50, offset: (page - 1) * 50, authorUid: req.user.role === 'reporter' ? req.user.uid : undefined });
    const cats = await C.listCategories(sid(req));
    res.render('admin/posts.njk', { posts: posts.map((p) => ({ ...p, url: C.postPath(p, cats) })), cats, status, page, title: 'Posts' });
  }));

  async function editorPage(req, res, post) {
    res.render('admin/post-edit.njk', {
      post: post || { status: req.site.settings.defaultPostStatus === 'draft' ? 'draft' : 'draft', categoryIds: [], tagIds: [] },
      cats: await C.listCategories(sid(req), 'post'), tags: await C.listTags(sid(req)),
      actions: Object.entries(ACTIONS).map(([k, v]) => ({ key: k, label: v.label })),
      google: config.google, title: post ? 'Edit post' : 'New post',
    });
  }
  r.get('/posts/new', wrap(async (req, res) => editorPage(req, res, null)));
  r.get('/posts/:id', wrap(async (req, res) => {
    const post = await C.getPost(sid(req), req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    if (req.user.role === 'reporter' && post.authorUid !== req.user.uid) throw new HttpError(403, 'Reporters can only edit their own posts');
    post.id = req.params.id;
    post.url = C.postPath(post, await C.listCategories(sid(req)));
    await editorPage(req, res, post);
  }));

  r.get('/editions', requireRole(...EDITORS), wrap(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const eds = await C.listEditionsAdmin(sid(req), { limit: 40, offset: (page - 1) * 40 });
    res.render('admin/editions.njk', { eds, page, title: 'Editions' });
  }));
  r.get('/editions/new', requireRole(...EDITORS), wrap(async (req, res) => {
    res.render('admin/edition-edit.njk', { ed: { status: 'public', pages: [], categoryIds: [], date: new Date().toISOString().slice(0, 10) }, cats: await C.listCategories(sid(req), 'epaper'), title: 'New edition' });
  }));
  r.get('/editions/:id', requireRole(...EDITORS), wrap(async (req, res) => {
    const ed = await C.getEdition(sid(req), req.params.id);
    if (!ed) throw new HttpError(404, 'Edition not found');
    ed.id = req.params.id;
    res.render('admin/edition-edit.njk', { ed, cats: await C.listCategories(sid(req), 'epaper'), url: C.editionUrl(ed), title: ed.title });
  }));
  r.get('/editions/:id/maps/:pageId', requireRole(...EDITORS), wrap(async (req, res) => {
    const ed = await C.getEdition(sid(req), req.params.id);
    const idx = ed?.pages?.findIndex((p) => String(p.id) === req.params.pageId) ?? -1;
    if (idx < 0) throw new HttpError(404, 'Page not found');
    ed.id = req.params.id;
    res.render('admin/areamap.njk', { ed, page: ed.pages[idx], pageNo: idx + 1, title: `Area maps · page ${idx + 1}` });
  }));

  r.get('/categories', requireRole(...EDITORS), wrap(async (req, res) => res.render('admin/terms.njk', { kind: 'category', items: await C.listCategories(sid(req)), title: 'Post categories' })));
  r.get('/epaper-categories', requireRole(...EDITORS), wrap(async (req, res) => res.render('admin/terms.njk', { kind: 'epcategory', items: await C.listCategories(sid(req), 'epaper'), title: 'Epaper categories' })));
  r.get('/tags', requireRole(...EDITORS), wrap(async (req, res) => res.render('admin/terms.njk', { kind: 'tag', items: await C.listTags(sid(req)), title: 'Tags' })));
  r.get('/pages', requireRole(...EDITORS), wrap(async (req, res) => res.render('admin/pages.njk', { pages: await C.listPages(sid(req)), title: 'Static pages' })));
  r.get('/pages/:slug', requireRole(...EDITORS), wrap(async (req, res) => {
    const page = req.params.slug === 'new' ? { title: '', contentHtml: '', status: 'public' } : await C.getPage(sid(req), req.params.slug);
    if (!page) throw new HttpError(404, 'Page not found');
    res.render('admin/page-edit.njk', { page, slug: req.params.slug === 'new' ? '' : req.params.slug, title: page.title || 'New page' });
  }));
  r.get('/media', wrap(async (req, res) => res.render('admin/media.njk', { items: await C.listMedia(sid(req), { limit: 120 }), title: 'Media' })));
  r.get('/redirects', requireRole(...ADMINS), wrap(async (req, res) => res.render('admin/redirects.njk', { items: await C.listRedirects(sid(req)), title: '301 redirects' })));
  r.get('/users', requireRole(...ADMINS), wrap(async (req, res) => res.render('admin/users.njk', { users: await C.listSiteUsers(sid(req)), title: 'Users' })));
  r.get('/settings', requireRole(...ADMINS), wrap(async (req, res) => res.render('admin/settings.njk', {
    st: req.site.settings, cats: await C.listCategories(sid(req), 'post'), domains: req.site.domains || [], title: 'Settings',
    menuText: (req.site.settings.menu || []).map((m) => `${m.label} | ${m.url}`).join('\n'),
    footerText: (req.site.settings.footerLinks || []).map((m) => `${m.label} | ${m.url}`).join('\n'),
  })));
  r.get('/settings/ai', requireRole(...ADMINS), wrap(async (req, res) => res.render('admin/ai-settings.njk', { ai: req.site.settings.ai, usage: await usage(sid(req)), keySource: resolveKey(req.site).source, title: 'AI settings' })));
  r.get('/platform', wrap(async (req, res) => {
    if (!req.user.isSuper) throw new HttpError(403, 'Platform admins only');
    res.render('admin/platform.njk', { sites: await C.listSites(), title: 'Platform: sites' });
  }));

  // ---------- API: posts ----------
  const api = express.Router();
  r.use('/api', api);

  api.post('/posts', wrap(async (req, res) => {
    const { id, post } = await C.savePost(sid(req), null, postInput(req.body), req.user);
    await C.audit(sid(req), req.user, 'post.create', { id, status: post.status });
    res.json({ id, status: post.status, url: C.postPath({ ...post, id }, await C.listCategories(sid(req))) });
  }));
  api.put('/posts/:id', wrap(async (req, res) => {
    const prev = await C.getPost(sid(req), req.params.id);
    if (!prev) throw new HttpError(404, 'Post not found');
    if (req.user.role === 'reporter' && prev.authorUid !== req.user.uid) throw new HttpError(403, 'Reporters can only edit their own posts');
    if (req.body.updatedAt && prev.updatedAt && req.body.updatedAt < prev.updatedAt && !req.body.force) {
      throw new HttpError(409, `This post was changed by ${prev.authorName || 'someone else'} at ${new Date(prev.updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}. Reload to see their version, or save again to overwrite it.`);
    }
    const { post } = await C.savePost(sid(req), req.params.id, postInput(req.body), req.user);
    if (!req.body.autosave) await C.audit(sid(req), req.user, 'post.update', { id: req.params.id, status: post.status });
    res.json({ id: req.params.id, status: post.status, updatedAt: post.updatedAt, url: C.postPath({ ...post, id: req.params.id }, await C.listCategories(sid(req))) });
  }));
  api.delete('/posts/:id', requireRole(...EDITORS), wrap(async (req, res) => {
    await C.deletePost(sid(req), req.params.id);
    await C.audit(sid(req), req.user, 'post.delete', { id: req.params.id });
    res.json({ ok: true });
  }));
  api.post('/posts/:id/preview', wrap(async (req, res) => {
    const token = crypto.randomBytes(12).toString('hex');
    const prev = await C.getPost(sid(req), req.params.id);
    if (!prev) throw new HttpError(404, 'Post not found');
    const db = await (await import('../lib/db/index.js')).getStore();
    await db.update(`sites/${sid(req)}/posts/${req.params.id}`, { previewToken: token });
    res.json({ url: `${C.postPath({ ...prev, id: req.params.id }, await C.listCategories(sid(req)))}?preview=${token}` });
  }));

  // ---------- API: AI ----------
  api.post('/ai/:action', wrap(async (req, res) => {
    const out = await runAction(req.site, req.params.action, req.body || {});
    res.json(out);
  }));

  // ---------- API: imports ----------
  api.post('/import/docx', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Choose a .docx file');
    res.json(await importDocx(req.site.id, req.file.buffer, storeImage));
  }));
  api.post('/import/html', wrap(async (req, res) => {
    res.json(await importHtml(req.site.id, String(req.body.html || ''), storeImage, { title: req.body.title }));
  }));

  // ---------- API: media ----------
  api.post('/media', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Choose an image');
    const img = await storeImage(sid(req), req.file.buffer, req.file.originalname, { keepFormat: req.file.mimetype === 'image/png' || req.file.mimetype === 'image/svg+xml' });
    const id = await C.addMedia(sid(req), { ...img, name: req.file.originalname, uid: req.user.uid, tags: cleanText(req.body.tags, 200) });
    res.json({ id, ...img, url: `/media/${img.path}` });
  }));
  api.get('/media', wrap(async (req, res) => res.json(await C.listMedia(sid(req), { limit: 60, offset: Number(req.query.offset) || 0 }))));
  api.delete('/media/:id', requireRole(...EDITORS), wrap(async (req, res) => { await C.deleteMedia(sid(req), req.params.id); res.json({ ok: true }); }));

  // ---------- API: direct uploads (large PDFs) ----------
  api.post('/uploads/sign', requireRole(...EDITORS), wrap(async (req, res) => {
    const type = String(req.body.contentType || '');
    if (!/^(application\/pdf|image\/(jpeg|png|webp))$/.test(type)) throw new HttpError(400, 'Upload a PDF or JPG/PNG pages');
    const objectPath = `sites/${sid(req)}/uploads/${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeFilename(req.body.filename || 'file')}`;
    const st = await getStorage();
    res.json({ objectPath, ...(await st.signedUploadUrl(objectPath, type)) });
  }));
  api.put('/uploads/local/:token', express.raw({ type: '*/*', limit: '200mb' }), wrap(async (req, res) => {
    const st = await getStorage();
    if (!st.consumeUploadToken) throw new HttpError(404, 'Not found');
    const t = st.consumeUploadToken(req.params.token);
    if (!t) throw new HttpError(403, 'Upload link expired');
    await st.put(t.path, req.body, { contentType: t.contentType });
    res.json({ ok: true });
  }));

  // ---------- API: editions ----------
  function edInput(b) {
    return {
      title: cleanText(b.title, 200), date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : new Date().toISOString().slice(0, 10),
      categoryIds: Array.isArray(b.categoryIds) ? b.categoryIds.map(String) : [],
      status: ['public', 'private', 'draft', 'scheduled'].includes(b.status) ? b.status : 'public',
      ...(b.publishedAt ? { publishedAt: new Date(b.publishedAt).toISOString() } : {}),
      ...(b.alias ? { alias: slugify(b.alias) } : {}),
    };
  }
  api.post('/editions', requireRole(...EDITORS), wrap(async (req, res) => {
    const input = edInput(req.body);
    if (!input.title) input.title = `${req.site.id}-${input.date.split('-').reverse().join('-')}`;
    const { id } = await C.saveEdition(sid(req), null, input, req.user);
    await C.audit(sid(req), req.user, 'edition.create', { id });
    res.json({ id });
  }));
  api.put('/editions/:id', requireRole(...EDITORS), wrap(async (req, res) => {
    const { edition } = await C.saveEdition(sid(req), req.params.id, edInput(req.body), req.user);
    res.json({ id: req.params.id, status: edition.status });
  }));
  api.delete('/editions/:id', requireRole(...EDITORS), wrap(async (req, res) => {
    await C.deleteEdition(sid(req), req.params.id);
    await C.audit(sid(req), req.user, 'edition.delete', { id: req.params.id });
    res.json({ ok: true });
  }));
  api.post('/editions/:id/duplicate', requireRole(...EDITORS), wrap(async (req, res) => {
    const ed = await C.getEdition(sid(req), req.params.id);
    if (!ed) throw new HttpError(404, 'Edition not found');
    const pages = [];
    for (const p of ed.pages || []) pages.push({ ...p, id: await C.nextPageId(sid(req)), maps: (p.maps || []).map((m) => ({ ...m, id: undefined, alias: undefined })) });
    const { id } = await C.saveEdition(sid(req), null, { title: `${ed.title} (copy)`, date: ed.date, categoryIds: ed.categoryIds, status: 'draft', pages }, req.user);
    res.json({ id });
  }));
  // Adds pages from files already uploaded to storage (PDF is split into JPG pages).
  api.post('/editions/:id/pages', requireRole(...EDITORS), wrap(async (req, res) => {
    const site = sid(req);
    const ed = await C.getEdition(site, req.params.id);
    if (!ed) throw new HttpError(404, 'Edition not found');
    const st = await getStorage();
    const files = Array.isArray(req.body.files) ? req.body.files : [];
    const folder = monthFolder();
    const added = [];
    for (const f of files) {
      if (!String(f.objectPath || '').startsWith(`sites/${site}/uploads/`)) throw new HttpError(400, 'Bad upload');
      const obj = await st.get(f.objectPath);
      if (!obj) throw new HttpError(400, 'Upload not found; please try again');
      const base = safeFilename(f.filename || 'page').replace(/\.[a-z0-9]+$/i, '');
      const buffers = obj.contentType === 'application/pdf' || /\.pdf$/i.test(f.objectPath) ? await pdfToJpegs(obj.buffer) : [obj.buffer];
      for (let i = 0; i < buffers.length; i++) {
        const jpg = await normaliseJpeg(buffers[i], { maxWidth: 3400, quality: 86 });
        const info = await imageInfo(jpg);
        const name = `${crypto.randomBytes(5).toString('hex')}-${base}${buffers.length > 1 ? '-' + (i + 1) : ''}.jpg`;
        const p = `${folder}/${name}`;
        await st.put(mediaKey(site, p), jpg, { contentType: 'image/jpeg', cacheControl: 'public, max-age=2592000' });
        added.push({ id: await C.nextPageId(site), title: buffers.length > 1 ? `${base}-${i + 1}` : base, image: { path: p, width: info.width, height: info.height }, maps: [] });
      }
      await st.delete(f.objectPath);
    }
    const pages = [...(ed.pages || [])];
    if (req.body.replacePageId) {
      const i = pages.findIndex((p) => String(p.id) === String(req.body.replacePageId));
      if (i >= 0 && added[0]) pages[i] = { ...pages[i], image: added[0].image };
    } else pages.push(...added);
    await C.saveEdition(site, req.params.id, { pages }, req.user);
    res.json({ added: added.length, pages });
  }));
  // Reorder / rename / remove pages.
  api.put('/editions/:id/pages', requireRole(...EDITORS), wrap(async (req, res) => {
    const ed = await C.getEdition(sid(req), req.params.id);
    if (!ed) throw new HttpError(404, 'Edition not found');
    const byId = Object.fromEntries((ed.pages || []).map((p) => [String(p.id), p]));
    const pages = (req.body.pages || []).filter((p) => byId[String(p.id)]).map((p) => ({ ...byId[String(p.id)], title: cleanText(p.title ?? byId[String(p.id)].title, 100) }));
    await C.saveEdition(sid(req), req.params.id, { pages }, req.user);
    res.json({ pages });
  }));
  api.put('/editions/:id/pages/:pageId/maps', requireRole(...EDITORS), wrap(async (req, res) => {
    const ed = await C.getEdition(sid(req), req.params.id);
    const page = ed?.pages?.find((p) => String(p.id) === req.params.pageId);
    if (!page) throw new HttpError(404, 'Page not found');
    page.maps = (req.body.maps || []).map((m) => ({
      ...(m.id ? { id: String(m.id) } : {}), ...(m.alias ? { alias: String(m.alias) } : {}),
      x: Math.max(0, Math.round(m.x)), y: Math.max(0, Math.round(m.y)), w: Math.max(5, Math.round(m.w)), h: Math.max(5, Math.round(m.h)),
      title: cleanText(m.title, 200), url: /^https?:\/\//.test(m.url || '') ? String(m.url) : '',
    }));
    const { edition } = await C.saveEdition(sid(req), req.params.id, { pages: ed.pages }, req.user);
    // Drop cached crops for this page's boxes
    const st = await getStorage();
    for (const m of page.maps) for (const s of ['', '-600x315', '-876x438', '-1200x630']) if (m.id) await st.delete(`sites/${sid(req)}/cache/map/${m.id}${s}.jpg`);
    res.json({ maps: edition.pages.find((p) => String(p.id) === req.params.pageId).maps });
  }));

  // ---------- API: taxonomy, pages, redirects ----------
  api.post('/terms/:kind', requireRole(...EDITORS), wrap(async (req, res) => res.json({ id: await C.saveTerm(sid(req), req.params.kind, null, req.body) })));
  api.put('/terms/:kind/:id', requireRole(...EDITORS), wrap(async (req, res) => res.json({ id: await C.saveTerm(sid(req), req.params.kind, req.params.id, req.body) })));
  api.delete('/terms/:kind/:id', requireRole(...EDITORS), wrap(async (req, res) => { await C.deleteTerm(sid(req), req.params.kind, req.params.id); res.json({ ok: true }); }));
  api.put('/pages/:slug', requireRole(...EDITORS), wrap(async (req, res) => {
    const slug = await C.savePage(sid(req), req.params.slug === 'new' ? req.body.slug || req.body.title : req.params.slug, { title: cleanText(req.body.title, 200), contentHtml: cleanHtml(req.body.contentHtml), status: req.body.status });
    res.json({ slug });
  }));
  api.delete('/pages/:slug', requireRole(...EDITORS), wrap(async (req, res) => { await C.deletePage(sid(req), req.params.slug); res.json({ ok: true }); }));
  api.post('/redirects', requireRole(...ADMINS), wrap(async (req, res) => res.json({ id: await C.saveRedirect(sid(req), null, req.body) })));
  api.delete('/redirects/:id', requireRole(...ADMINS), wrap(async (req, res) => { await C.deleteRedirect(sid(req), req.params.id); res.json({ ok: true }); }));

  // ---------- API: users ----------
  api.post('/users', requireRole(...ADMINS), wrap(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const role = C.ROLES.includes(req.body.role) ? req.body.role : 'editor';
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
    const name = cleanText(req.body.name, 80);
    const uid = await createAuthUser(email, name);
    const prev = await C.getUser(uid);
    await C.saveUser(uid, { email, name: name || prev?.name || '', sites: { ...(prev?.sites || {}), [sid(req)]: role } });
    invalidate(`user:${uid}`);
    await C.audit(sid(req), req.user, 'user.invite', { email, role });
    res.json({ uid, email });
  }));
  api.put('/users/:uid', requireRole(...ADMINS), wrap(async (req, res) => {
    const u = await C.getUser(req.params.uid);
    if (!u?.sites?.[sid(req)]) throw new HttpError(404, 'User not found');
    if (req.params.uid === req.user.uid && req.body.role && req.body.role !== 'admin') throw new HttpError(400, 'You cannot remove your own admin role');
    const sites = { ...u.sites };
    if (req.body.role && C.ROLES.includes(req.body.role)) sites[sid(req)] = req.body.role;
    if (req.body.remove) delete sites[sid(req)];
    await C.saveUser(req.params.uid, { sites, ...(req.body.name ? { name: cleanText(req.body.name, 80) } : {}) });
    if (req.body.disabled !== undefined) { await C.saveUser(req.params.uid, { disabled: Boolean(req.body.disabled) }); await setAuthDisabled(req.params.uid, Boolean(req.body.disabled)); }
    invalidate(`user:${req.params.uid}`);
    await C.audit(sid(req), req.user, 'user.update', { uid: req.params.uid, role: req.body.role, remove: req.body.remove, disabled: req.body.disabled });
    res.json({ ok: true });
  }));

  api.put('/users/:uid/password', requireRole(...ADMINS), wrap(async (req, res) => {
    const u = await C.getUser(req.params.uid);
    if (!u?.sites?.[sid(req)]) throw new HttpError(404, 'User not found');
    const otherSites = Object.keys(u.sites).filter((s) => s !== sid(req));
    const targetSuper = config.superAdmins.includes(String(u.email || '').toLowerCase()) || u.platformRole === 'super';
    if ((otherSites.length || targetSuper) && !req.user.isSuper && req.params.uid !== req.user.uid) throw new HttpError(403, 'Only a platform admin can set this person\'s password');
    const password = String(req.body.password || '');
    if (password.length < 6 || password.length > 128) throw new HttpError(400, 'Password must be at least 6 characters');
    await setAuthPassword(req.params.uid, password);
    await C.audit(sid(req), req.user, 'user.password', { uid: req.params.uid });
    res.json({ ok: true });
  }));

  // ---------- API: settings ----------
  api.put('/settings', requireRole(...ADMINS), wrap(async (req, res) => {
    const b = req.body; const cur = req.site.settings;
    const patch = {
      title: cleanText(b.title ?? cur.title, 120), tagline: cleanText(b.tagline ?? cur.tagline, 200), description: cleanText(b.description ?? cur.description, 320),
      email: cleanText(b.email ?? cur.email, 120), footerText: cleanText(b.footerText ?? cur.footerText, 200),
      logo: b.logo ?? cur.logo, favicon: b.favicon ?? cur.favicon,
      social: { ...cur.social, ...(b.social || {}) },
      adsenseClient: cleanText(b.adsenseClient ?? cur.adsenseClient, 60),
      ga4Ids: b.ga4Ids !== undefined ? String(b.ga4Ids).split(/[\s,]+/).filter((x) => /^G-[A-Z0-9]+$/.test(x)) : cur.ga4Ids,
      onesignalAppId: cleanText(b.onesignalAppId ?? cur.onesignalAppId, 60),
      adsTxt: b.adsTxt !== undefined ? String(b.adsTxt).slice(0, 20000) : cur.adsTxt,
      robotsTxt: b.robotsTxt !== undefined ? String(b.robotsTxt).slice(0, 5000) : cur.robotsTxt,
      customHead: b.customHead !== undefined ? String(b.customHead).slice(0, 20000) : cur.customHead,
      menu: b.menuText !== undefined ? parseLinks(b.menuText) : cur.menu,
      footerLinks: b.footerLinksText !== undefined ? parseLinks(b.footerLinksText) : cur.footerLinks,
      homeSections: Array.isArray(b.homeSections) ? b.homeSections.map(String) : cur.homeSections,
      ticker: { ...cur.ticker, ...(b.ticker ? { label: cleanText(b.ticker.label, 40), count: Math.min(40, Math.max(3, Number(b.ticker.count) || 15)) } : {}) },
      epaper: { ...cur.epaper, ...(b.epaper ? { blockRightClick: Boolean(b.epaper.blockRightClick), clipHeader: Boolean(b.epaper.clipHeader), clipFooter: Boolean(b.epaper.clipFooter), homeCount: Math.min(60, Math.max(3, Number(b.epaper.homeCount) || 18)) } : {}) },
      defaultPostStatus: b.defaultPostStatus === 'public' ? 'public' : (b.defaultPostStatus === 'draft' ? 'draft' : cur.defaultPostStatus),
    };
    await C.updateSettings(sid(req), patch);
    if (Array.isArray(b.domains) && req.user.isSuper) await C.saveSite(sid(req), { domains: b.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean) });
    await C.audit(sid(req), req.user, 'settings.update', {});
    res.json({ ok: true });
  }));
  api.put('/settings/ai', requireRole(...ADMINS), wrap(async (req, res) => {
    const cur = req.site.settings.ai;
    const ai = {
      ...cur,
      enabled: req.body.enabled !== undefined ? Boolean(req.body.enabled) : cur.enabled,
      model: cleanText(req.body.model || cur.model, 80), fallbackModel: cleanText(req.body.fallbackModel || cur.fallbackModel, 80),
      styleGuide: req.body.styleGuide !== undefined ? String(req.body.styleGuide).slice(0, 6000) : cur.styleGuide,
    };
    if (req.body.apiKey) {
      const key = String(req.body.apiKey).trim();
      await testKey(key).catch(() => { throw new HttpError(400, 'Google rejected this key. Copy it again from Google AI Studio.'); });
      ai.keyEnc = encrypt(key); ai.keyMask = maskKey(key);
    }
    if (req.body.removeKey) { ai.keyEnc = ''; ai.keyMask = ''; }
    await C.updateSettings(sid(req), { ai });
    await C.audit(sid(req), req.user, 'ai.settings', { keyChanged: Boolean(req.body.apiKey || req.body.removeKey) });
    res.json({ ok: true, keyMask: ai.keyMask });
  }));
  api.post('/settings/ai/models', requireRole(...ADMINS), wrap(async (req, res) => {
    const { key } = resolveKey(req.site);
    if (!key) throw new HttpError(400, 'Add a key first');
    res.json({ models: await testKey(key) });
  }));
  api.post('/maintenance/rebuild', requireRole(...ADMINS), wrap(async (req, res) => {
    res.json({ posts: await C.rebuildPostIndex(sid(req)), editions: await C.rebuildEditionIndex(sid(req)) });
  }));

  // ---------- API: platform (super admins) ----------
  api.post('/platform/sites', wrap(async (req, res) => {
    if (!req.user.isSuper) throw new HttpError(403, 'Platform admins only');
    const id = String(req.body.id || '').trim().toLowerCase();
    const name = cleanText(req.body.name, 120);
    const existing = await C.getSite(id).catch(() => null);
    if (existing) throw new HttpError(400, 'That site id is taken');
    await C.saveSite(id, { name, domains: String(req.body.domains || '').split(/[\s,]+/).filter(Boolean).map((d) => d.toLowerCase()), status: 'active', theme: 'classic', settings: C.defaultSettings(name), createdAt: new Date().toISOString() });
    res.json({ id });
  }));
  api.put('/platform/sites/:id', wrap(async (req, res) => {
    if (!req.user.isSuper) throw new HttpError(403, 'Platform admins only');
    const patch = {};
    if (req.body.status) patch.status = req.body.status === 'suspended' ? 'suspended' : 'active';
    if (req.body.domains !== undefined) patch.domains = String(req.body.domains).split(/[\s,]+/).filter(Boolean).map((d) => d.toLowerCase());
    await C.saveSite(req.params.id, patch);
    res.json({ ok: true });
  }));

  return r;
}

export { excerpt };
