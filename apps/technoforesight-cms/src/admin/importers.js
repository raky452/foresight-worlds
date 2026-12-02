// Turns Word (.docx) files and Google Docs (exported as HTML) into clean article drafts.
// Images inside the document are copied into the site's media library.
import mammoth from 'mammoth';
import * as cheerio from 'cheerio';
import { cleanHtml } from '../lib/sanitize.js';
import { HttpError } from '../lib/util.js';

function splitTitle(html) {
  const $ = cheerio.load(html, null, false);
  let title = '';
  const first = $('h1, h2').first();
  if (first.length && $.root().children().first().is(first)) { title = first.text().trim(); first.remove(); }
  return { title, html: $.html() };
}

export async function importDocx(siteId, buffer, storeImage) {
  let n = 0;
  const result = await mammoth.convertToHtml({ buffer }, {
    convertImage: mammoth.images.imgElement(async (image) => {
      const buf = await image.read();
      const img = await storeImage(siteId, buf, `doc-image-${++n}.${(image.contentType || 'image/jpeg').split('/')[1]}`);
      return { src: `/media/${img.path}` };
    }),
  });
  const { title, html } = splitTitle(result.value);
  const content = cleanHtml(html);
  if (!content && !title) throw new HttpError(400, 'The document looks empty');
  return { title, contentHtml: content, warnings: result.messages.filter((m) => m.type === 'warning').length };
}

// Google Docs' HTML export puts bold/italic in CSS classes; convert them to tags first.
export function docsHtmlToSimple(html) {
  const $ = cheerio.load(html);
  const css = $('style').text();
  const cls = {};
  for (const m of css.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
    const body = m[2];
    cls[m[1]] = {
      bold: /font-weight:\s*(700|bold)/.test(body), italic: /font-style:\s*italic/.test(body), underline: /text-decoration:\s*underline/.test(body),
      center: /text-align:\s*center/.test(body),
    };
  }
  let title = $('p.title').first().text().trim();
  $('p.title').first().remove();
  $('span').each((_, el) => {
    const e = $(el); const st = e.attr('style') || '';
    const f = (e.attr('class') || '').split(/\s+/).reduce((a, c) => ({ bold: a.bold || cls[c]?.bold, italic: a.italic || cls[c]?.italic, underline: a.underline || cls[c]?.underline }), {
      bold: /font-weight:\s*(700|bold)/.test(st), italic: /font-style:\s*italic/.test(st), underline: /text-decoration:\s*underline/.test(st),
    });
    let inner = e.html();
    if (f.underline) inner = `<u>${inner}</u>`;
    if (f.italic) inner = `<em>${inner}</em>`;
    if (f.bold) inner = `<strong>${inner}</strong>`;
    e.replaceWith(inner);
  });
  // Google wraps links as https://www.google.com/url?q=REAL
  $('a[href]').each((_, el) => {
    const h = $(el).attr('href');
    const m = h.match(/^https:\/\/www\.google\.com\/url\?q=([^&]+)/);
    if (m) $(el).attr('href', decodeURIComponent(m[1]));
  });
  $('style, script, meta, title').remove();
  const body = $('body').length ? $('body').html() : $.html();
  if (!title) { const s = splitTitle(body); return { title: s.title, html: s.html }; }
  return { title, html: body };
}

export async function importHtml(siteId, html, storeImage, { title: givenTitle } = {}) {
  if (!html.trim()) throw new HttpError(400, 'The document looks empty');
  const { title, html: simple } = docsHtmlToSimple(html);
  const $ = cheerio.load(cleanHtml(simple), null, false);
  let n = 0;
  for (const el of $('img').toArray()) {
    const src = $(el).attr('src') || '';
    try {
      let buf;
      if (src.startsWith('data:')) buf = Buffer.from(src.split(',')[1], 'base64');
      else if (/^https:\/\/[\w.-]*(googleusercontent|google)\.com\//.test(src)) {
        const r = await fetch(src);
        if (!r.ok) throw new Error('fetch failed');
        buf = Buffer.from(await r.arrayBuffer());
      } else continue;
      const img = await storeImage(siteId, buf, `doc-image-${++n}.jpg`);
      $(el).attr('src', `/media/${img.path}`).removeAttr('width').removeAttr('height');
    } catch { $(el).remove(); }
  }
  return { title: givenTitle || title, contentHtml: $.html() };
}
