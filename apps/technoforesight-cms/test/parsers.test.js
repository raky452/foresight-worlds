import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as V from '../importer/vedanta.js';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('mediaPath handles all old image URL shapes', () => {
  assert.equal(V.mediaPath('https://www.aksharadarbar.com/media/2026-12/6b0f7baa06cda-02wgl01.jpg'), '2026-12/6b0f7baa06cda-02wgl01.jpg');
  assert.equal(V.mediaPath('https://www.aksharadarbar.com/media-webp/652/2026-11/a.jpg'), '2026-11/a.jpg');
  assert.equal(V.mediaPath('https://www.aksharadarbar.com/media-webp/c600x315/2026-11/a.jpg'), '2026-11/a.jpg');
  assert.equal(V.mediaPath('https://www.aksharadarbar.com/media-webp/300x400/2026-11/a.jpg'), '2026-11/a.jpg');
  assert.equal(V.mediaPath('https://www.aksharadarbar.com/media-webp/2024-03/img_7318.png'), '2024-03/img_7318.png');
  assert.equal(V.mediaPath('https://example.com/other.jpg'), null);
});

test('parseArticle reads every field the new site needs', () => {
  const a = V.parseArticle(fx('article.html'), 'https://www.aksharadarbar.com/global/drafting-of-protocol-under-ministerial-review/article-561');
  assert.equal(a.id, '561');
  assert.equal(a.path, '/global/drafting-of-protocol-under-ministerial-review/article-561');
  assert.equal(a.title, 'మంత్రుల సమీక్షలో ప్రోటోకాల్ రగడ');
  assert.deepEqual(a.categories.map((c) => c.id), ['1']);
  assert.deepEqual(a.tags.map((t) => [t.id, t.slug]), [['12', 'warangal'], ['11', 'congress']]);
  assert.equal(a.authorName, 'RV');
  assert.equal(a.publishedAt, '2026-11-30T10:19:36.000Z');
  assert.equal(a.featuredImage, '2026-11/img-20261130-wa0024.jpg');
  assert.match(a.descriptionHtml, /సారయ్య వర్సెస్/);
  assert.match(a.contentHtml, /నలుగురు మంత్రుల/);
  assert.doesNotMatch(a.contentHtml, /pagination-outer|btn-success/);
});

test('localiseImages rewrites old image and link URLs', () => {
  const a = V.parseArticle(fx('article.html'), 'https://www.aksharadarbar.com/global/x/article-561');
  const { html, images } = V.localiseImages(a.contentHtml, 'https://www.aksharadarbar.com');
  assert.deepEqual(images, ['2026-11/inline-photo.jpg']);
  assert.match(html, /src="\/media\/2026-11\/inline-photo.jpg"/);
  assert.match(html, /href="\/crime\/x\/article-559"/);
});

test('extractEpaperData and parseEdition recover pages and area maps', () => {
  const data = V.extractEpaperData(fx('edition.html'));
  const ed = V.parseEdition(data);
  assert.equal(ed.id, '890');
  assert.equal(ed.status, 'public');
  assert.equal(ed.publishedAt, '2026-10-31T00:42:42.000Z');
  assert.deepEqual(ed.categories, [{ id: '9', name: 'వరంగల్' }]);
  assert.equal(ed.pages.length, 2);
  assert.deepEqual(ed.pages[0].image, { path: '2026-10/30wgl01.jpg', width: 3189, height: 4134 });
  assert.deepEqual(ed.pages[0].maps[0], { id: '420', alias: '6ae5c66a9bcf0', title: '', url: '', x: 670, y: 60, w: 860, h: 330 });
  assert.equal(ed.pages[1].title, '30WGL02 "quoted" {brace}');
});

test('sitemapLocs', () => {
  assert.deepEqual(V.sitemapLocs('<urlset><url><loc>https://a/x?y=1&amp;z=2</loc></url><url><loc> https://a/b </loc></url></urlset>'), ['https://a/x?y=1&z=2', 'https://a/b']);
});

test('parseHome picks up logo, menu, analytics and ads ids', () => {
  const html = `<nav class="main-navigation"><a class="navbar-brand" href="/"><img src="https://www.aksharadarbar.com/media-webp/2024-03/img_7318.png"></a><a class="nav-link" href="/"><i></i></a><a class="nav-link" href="/global/category-1">వార్తలు</a></nav>
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-SF4PSN7L2P"></script><script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-5096677549477441"></script>
  <nav class="footer-links"><a class="text-white" href="https://www.aksharadarbar.com/about-us">మా గురించి</a></nav>
  <a href="/epaper/category/9/%E0%B0%B5%E0%B0%B0%E0%B0%82%E0%B0%97%E0%B0%B2%E0%B1%8D">వరంగల్</a>`;
  const h = V.parseHome(html);
  assert.equal(h.logo, '2024-03/img_7318.png');
  assert.deepEqual(h.menu, [{ label: 'వార్తలు', url: '/global/category-1' }]);
  assert.deepEqual(h.ga4Ids, ['G-SF4PSN7L2P']);
  assert.equal(h.adsense, 'ca-pub-5096677549477441');
  assert.deepEqual(h.footerLinks, [{ label: 'మా గురించి', url: '/about-us' }]);
  assert.deepEqual(h.epaperCats, [{ id: '9', name: 'వరంగల్' }]);
});
