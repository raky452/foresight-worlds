// End to end tests: the whole app runs in-process on an in-memory store and a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tfcms-'));
Object.assign(process.env, {
  DATA_BACKEND: 'memory', STORAGE_BACKEND: 'local', LOCAL_STORAGE_DIR: tmp, AUTH_MODE: 'dev',
  APP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), CACHE_SECONDS: '0', NODE_ENV: 'test',
});
delete process.env.K_SERVICE;
delete process.env.PLATFORM_GEMINI_KEY;

const { createApp } = await import('../src/app.js');
const { bootstrap } = await import('../scripts/bootstrap-site.js');
const C = await import('../src/lib/content.js');
const ai = await import('../src/lib/ai.js');
const { invalidate } = await import('../src/lib/util.js');
const sharp = (await import('sharp')).default;

let server, base;
const LIVE = 'www.aksharadarbar.com';

async function req(p, { method = 'GET', body, cookie, host, csrf = true, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (host) h['x-forwarded-host'] = host;
  if (csrf && method !== 'GET') h['x-requested-with'] = 'fetch';
  if (body !== undefined && !raw) h['content-type'] = 'application/json';
  const res = await fetch(base + p, { method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined), redirect: 'manual' });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : ct.startsWith('image/') ? Buffer.from(await res.arrayBuffer()) : await res.text();
  return { status: res.status, headers: res.headers, data };
}

async function login(email) {
  const r = await fetch(base + '/admin/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

const jpeg = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#e8d9b0' } }).jpeg().toBuffer();

let admin, reporter;
before(async () => {
  await bootstrap({ admin: 'boss@example.com' });
  await C.saveUser('dev:rep@example.com', { email: 'rep@example.com', name: 'Rep', sites: { aksharadarbar: 'reporter' } });
  await C.saveUser('dev:other@example.com', { email: 'other@example.com', name: 'Other', sites: { othersite: 'admin' } });
  await C.saveSite('othersite', { name: 'Other paper', domains: ['other.example'], settings: C.defaultSettings('Other paper') });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('boss@example.com');
  reporter = await login('rep@example.com');
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('health check and empty home page render', async () => {
  assert.equal((await req('/healthz')).data, 'ok');
  const home = await req('/');
  assert.equal(home.status, 200);
  assert.match(home.data, /<html/);
});

test('staging address is never indexed; the live domain is', async () => {
  const st = await req('/');
  assert.match(st.headers.get('x-robots-tag') || '', /noindex/);
  assert.match((await req('/robots.txt')).data, /Disallow: \/\n/);
  const live = await req('/', { host: LIVE });
  assert.equal(live.headers.get('x-robots-tag'), null);
  const robots = await req('/robots.txt', { host: LIVE });
  assert.match(robots.data, /Sitemap:/);
  assert.doesNotMatch(robots.data, /Disallow: \/\n/);
});

test('admin needs sign in, and the API needs the CSRF header', async () => {
  const r = await req('/admin/posts');
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/admin\/login/);
  assert.equal((await req('/admin/api/posts', { method: 'POST', body: {} })).status, 401);
  assert.equal((await req('/admin/api/posts', { method: 'POST', body: { title: 'x' }, cookie: admin, csrf: false })).status, 403);
  assert.equal((await req('/admin', { cookie: admin })).status, 200);
});

test('dev sign-in is refused on Cloud Run', async () => {
  process.env.K_SERVICE = 'x';
  try {
    const r = await req('/admin/session', { method: 'POST', body: { email: 'a@b.c' } });
    assert.equal(r.status, 403);
  } finally { delete process.env.K_SERVICE; }
});

let postId, postUrl;
test('admin creates, publishes and edits a post; old URL forms redirect', async () => {
  const r = await req('/admin/api/posts', { method: 'POST', cookie: admin, body: {
    title: 'పరీక్ష వార్త', slug: 'test-story', contentHtml: '<p>మొదటి పేరా</p><script>alert(1)</script>', categoryIds: ['4'], primaryCategoryId: '4', status: 'public',
  } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  postId = r.data.id; postUrl = r.data.url;
  assert.match(postUrl, new RegExp(`/warangal/test-story/article-${postId}$`));
  invalidate('');
  const page = await req(postUrl);
  assert.equal(page.status, 200);
  assert.match(page.data, /పరీక్ష వార్త/);
  assert.doesNotMatch(page.data, /alert\(1\)/);
  const short = await req(`/test-story/article-${postId}`);
  assert.equal(short.status, 301);
  assert.equal(new URL(short.headers.get('location'), base).pathname, postUrl);

  const old = await C.getPost('aksharadarbar', postId);
  const stale = await req(`/admin/api/posts/${postId}`, { method: 'PUT', cookie: admin, body: { title: 'x', status: 'public', updatedAt: '2000-01-01T00:00:00.000Z' } });
  assert.equal(stale.status, 409);
  const ok = await req(`/admin/api/posts/${postId}`, { method: 'PUT', cookie: admin, body: { title: 'మార్చిన శీర్షిక', slug: 'test-story', contentHtml: '<p>కొత్త</p>', categoryIds: ['4'], primaryCategoryId: '4', status: 'public', updatedAt: old.updatedAt } });
  assert.equal(ok.status, 200);
  invalidate('');
  assert.match((await req(postUrl)).data, /మార్చిన శీర్షిక/);
  assert.match((await req('/rss')).data, /మార్చిన శీర్షిక/);
  assert.match((await req('/warangal/category-4')).data, /మార్చిన శీర్షిక/);
});

test('a reporter\'s post waits for review and cannot touch others\' posts', async () => {
  const r = await req('/admin/api/posts', { method: 'POST', cookie: reporter, body: { title: 'Reporter story', contentHtml: '<p>a</p>', status: 'public', categoryIds: ['2'] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'pending');
  invalidate('');
  assert.equal((await req(r.data.url)).status, 404);
  assert.equal((await req(`/admin/api/posts/${postId}`, { method: 'PUT', cookie: reporter, body: { title: 'hijack' } })).status, 403);
  assert.equal((await req(`/admin/api/posts/${postId}`, { method: 'DELETE', cookie: reporter })).status, 403);
  assert.equal((await req('/admin/users', { cookie: reporter })).status, 403);
});

test('epaper: create edition, upload a page, draw a box, open the story and clip', async () => {
  const e = await req('/admin/api/editions', { method: 'POST', cookie: admin, body: { title: 'aksharadarbar-02-12-2026', date: '2026-12-02', status: 'public' } });
  assert.equal(e.status, 200);
  const edId = e.data.id;

  const sign = await req('/admin/api/uploads/sign', { method: 'POST', cookie: admin, body: { contentType: 'image/jpeg', filename: '02wgl01.jpg' } });
  assert.equal(sign.status, 200);
  const up = await fetch(new URL(sign.data.url, base), { method: 'PUT', headers: { 'content-type': 'image/jpeg', cookie: admin }, body: await jpeg(1594, 2067) });
  assert.equal(up.status, 200);
  const add = await req(`/admin/api/editions/${edId}/pages`, { method: 'POST', cookie: admin, body: { files: [{ objectPath: sign.data.objectPath, filename: '02wgl01.jpg' }] } });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.pages.length, 1);
  const page = add.data.pages[0];
  assert.equal(page.image.width, 1594);

  const maps = await req(`/admin/api/editions/${edId}/pages/${page.id}/maps`, { method: 'PUT', cookie: admin, body: { maps: [{ x: 100, y: 200, w: 600, h: 400, title: 'Lead story' }] } });
  assert.equal(maps.status, 200, JSON.stringify(maps.data));
  const ed = await C.getEdition('aksharadarbar', edId);
  const map = ed.pages[0].maps[0];
  assert.ok(map.id);

  invalidate('');
  const view = await req(`/epaper/view/${edId}/${ed.alias}/1`);
  assert.equal(view.status, 200);
  assert.match(view.data, new RegExp(`/epaper/news/${map.id}/`));
  const news = await req(`/epaper/news/${map.id}/${map.alias}`);
  assert.equal(news.status, 200);
  const crop = await req(`/map-image/${map.id}.jpg`);
  assert.equal(crop.status, 200);
  const meta = await sharp(crop.data).metadata();
  assert.equal(meta.width, 600);
  const share = await req(`/map-image/${map.id}-600x315.jpg`);
  assert.equal((await sharp(share.data).metadata()).height, 315);
  const clip = await req(`/epaper/clip/${edId}/${page.id}/10-10-300-200.jpg`);
  assert.equal(clip.status, 200);
  const webp = await req(`/media-webp/652/${page.image.path}`);
  assert.equal(webp.headers.get('content-type'), 'image/webp');
  assert.equal((await req(`/media-webp/c9x9/${page.image.path}`)).status, 404); // only listed sizes are generated
  assert.match((await req('/epaper')).data, new RegExp(`/epaper/view/${edId}/`));
  assert.match((await req('/epaper/date/2026-12-02')).data, new RegExp(`/epaper/view/${edId}/`));
});

test('AI correct runs on the site key and falls back to the lite model on quota', async () => {
  const calls = [];
  ai.setClientFactory((key) => ({
    models: {
      generateContent: async ({ model }) => {
        calls.push({ key, model });
        if (model === 'gemini-flash-latest') { const err = new Error('RESOURCE_EXHAUSTED'); err.status = 429; throw err; }
        return { text: JSON.stringify({ corrected: 'సరిచేసిన వాక్యం', notes: ['fixed sandhi'] }) };
      },
      list: async () => [{ name: 'models/gemini-flash-latest', supportedActions: ['generateContent'] }][Symbol.iterator](),
    },
  }));
  assert.equal((await req('/admin/api/ai/correct', { method: 'POST', cookie: admin, body: { text: 'తప్పుల వాక్యం' } })).status, 400); // no key yet

  const save = await req('/admin/api/settings/ai', { method: 'PUT', cookie: admin, body: { apiKey: 'AIzaTESTKEY1234567890', enabled: true } });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  invalidate('');
  const site = await C.getSite('aksharadarbar');
  assert.ok(site.settings.ai.keyEnc);
  assert.doesNotMatch(JSON.stringify(site.settings.ai), /AIzaTESTKEY/);

  const r = await req('/admin/api/ai/correct', { method: 'POST', cookie: admin, body: { text: 'తప్పుల వాక్యం' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.corrected, 'సరిచేసిన వాక్యం');
  assert.equal(r.data.model, 'gemini-flash-lite-latest');
  assert.deepEqual(calls.map((c) => c.model), ['gemini-flash-latest', 'gemini-flash-lite-latest']);
  assert.equal(calls[0].key, 'AIzaTESTKEY1234567890');
  assert.equal((await ai.usage('aksharadarbar')).count, 1);
});

test('sites are isolated from each other', async () => {
  const other = await login('other@example.com');
  assert.equal((await req('/admin', { cookie: other })).status, 403); // no role on aksharadarbar
  assert.equal((await req('/admin', { cookie: other, host: 'other.example' })).status, 200);
  assert.equal((await req('/admin', { cookie: admin, host: 'other.example' })).status, 403);
  invalidate('');
  const home = await req('/', { host: 'other.example' });
  assert.doesNotMatch(home.data, /మార్చిన శీర్షిక/);
  assert.equal((await req(postUrl, { host: 'other.example' })).status, 404);
});

test('sitemaps list published content', async () => {
  invalidate('');
  const idx = await req('/sitemap.xml', { host: LIVE });
  assert.equal(idx.status, 200);
  assert.match(idx.data, /<sitemapindex/);
  const news = await req('/news-sitemap.xml', { host: LIVE });
  assert.match(news.data, /test-story/);
});

test('admins can set a staff password; reporters cannot; short ones are refused', async () => {
  const uid = encodeURIComponent('dev:rep@example.com');
  assert.equal((await req(`/admin/api/users/${uid}/password`, { method: 'PUT', cookie: admin, body: { password: 'abc' } })).status, 400);
  assert.equal((await req(`/admin/api/users/${uid}/password`, { method: 'PUT', cookie: admin, body: { password: 'longenough1' } })).status, 200);
  assert.equal((await req(`/admin/api/users/${uid}/password`, { method: 'PUT', cookie: reporter, body: { password: 'longenough1' } })).status, 403);
  assert.equal((await req(`/admin/api/users/${encodeURIComponent('dev:other@example.com')}/password`, { method: 'PUT', cookie: admin, body: { password: 'longenough1' } })).status, 404);
  assert.match((await req('/admin/users', { cookie: admin })).data, /u-setpass/);
});

test('password reset links open our own page', async () => {
  const r = await req('/admin/auth-action?mode=resetPassword&oobCode=x');
  assert.equal(r.status, 200);
  assert.match(r.data, /reset:true/);
});
