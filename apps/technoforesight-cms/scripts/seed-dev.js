// Local development data: the aksharadarbar site plus sample posts and one sample edition
// with generated page images. Real content comes from the importer.
import sharp from 'sharp';
import { bootstrap } from './bootstrap-site.js';
import { savePost, saveEdition, nextPageId, savePage } from '../src/lib/content.js';
import { getStorage } from '../src/lib/storage/index.js';
import { getStore } from '../src/lib/db/index.js';

const st = await getStorage();
async function img(path, w, h, color, label) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/><text x="50%" y="50%" font-size="${Math.round(w / 12)}" text-anchor="middle" font-family="sans-serif" fill="#241A10">${label}</text></svg>`;
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
  await st.put(`sites/aksharadarbar/media/${path}`, buf, { contentType: 'image/jpeg' });
  return { path, width: w, height: h };
}

await bootstrap({ admin: 'editor@example.com' });
const now = Date.now();
const titles = ['మంత్రుల సమీక్షలో ప్రోటోకాల్ రగడ', 'జాతీయ జెండా అవమానంపై కమిషనర్‌కు హైకోర్టు విచారణ!', 'హాస్టల్‌లో విద్యార్థిని ప్రసవం', 'ప్రజాసేవ కోసమే రాజకీయాల్లోకి', 'కాంగ్రెస్ కు కౌంట్ డౌన్ షురూ', 'మందుల పేరుతో మృత్యు వ్యాపారం', 'పత్తికి మద్దతు ధర కల్పించాలి', 'వరికి ప్రత్యామ్నాయ పంటలే మేలు', 'నకిలీ విత్తనాలతో నిండా మునిగాం!', 'రైస్ మిల్లర్ల ఎన్నికల్లో హైడ్రామా!', 'తలొంచి బతకడం తెలియదు', 'మల్లక్కపేట ఆలయంలో దొంగల కలకలం!'];
const cats = ['1', '2', '3', '4'];
for (let i = 0; i < titles.length; i++) {
  const fi = await img(`2026-11/sample-${i}.jpg`, 1200, 700, ['#f4d9a0', '#cfe3f0', '#e6d4f0', '#d4f0dc'][i % 4], `Photo ${i + 1}`);
  await savePost('aksharadarbar', String(500 + i), {
    title: titles[i], subtitle: '', slug: `sample-story-${i + 1}`,
    contentHtml: `<p>అక్షరదర్బార్, వరంగల్: ${titles[i]}. ఇది నమూనా వార్త. అసలు వార్తలు పాత సైట్ నుంచి కాపీ అవుతాయి.</p><p>రెండవ పేరా. వరంగల్ జిల్లాలో ఈ రోజు జరిగిన కార్యక్రమం వివరాలు.</p><p>మూడవ పేరా.</p>`,
    categoryIds: [cats[i % 4]], primaryCategoryId: cats[i % 4], tagIds: [], featuredImage: fi,
    status: 'public', publishedAt: new Date(now - i * 36e5 * 20).toISOString(), authorName: 'RV',
  }, { uid: 'seed', name: 'RV', role: 'admin' }, { allowCreate: true });
}
const pages = [];
for (let p = 1; p <= 4; p++) pages.push({ id: await nextPageId('aksharadarbar'), title: `02wgl0${p}`, image: await img(`2026-12/page-${p}.jpg`, 1594, 2067, '#fffaf0', `Page ${p}`), maps: p === 1 ? [{ x: 100, y: 200, w: 600, h: 500, title: 'Lead story' }] : [] });
await saveEdition('aksharadarbar', null, { title: 'aksharadarbar-02-12-2026', alias: 'aksharadarbar-02-12-2026', date: '2026-12-02', status: 'public', categoryIds: [], pages }, null);
for (const [slug, title] of [['about-us', 'మా గురించి'], ['contact-us', 'సంప్రదించండి'], ['editorial-policy', 'సంపాదకీయ విధానం'], ['privacy-policy', 'గోప్యతా విధానం']]) await savePage('aksharadarbar', slug, { title, contentHtml: `<p>${title} (sample)</p>` });
const db = await getStore(); if (db.flush) db.flush();
console.log('Seeded sample content. Sign in at /admin with editor@example.com');
