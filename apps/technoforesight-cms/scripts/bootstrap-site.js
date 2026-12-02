// Creates (or updates) the aksharadarbar site record with its current settings.
// Usage: node scripts/bootstrap-site.js [--admin you@example.com]
// Content (posts, editions, images) is copied separately by the importer.
import { saveSite, getSite, defaultSettings, saveTerm, saveUser } from '../src/lib/content.js';
import { getStore } from '../src/lib/db/index.js';

export const AKSHARADARBAR = {
  name: 'అక్షర దర్బార్',
  // Live domains. While these point at the old host nothing reaches this app through them;
  // the app is reached on its Google Cloud address and shows a "preview" bar there.
  domains: ['www.aksharadarbar.com', 'aksharadarbar.com'],
  status: 'active',
  theme: 'classic',
  settings: {
    ...defaultSettings('అక్షర దర్బార్'),
    title: 'అక్షర దర్బార్',
    description: 'తాజా వార్తలు, మీ కోసం! వరంగల్ మరియు తెలంగాణ వార్తలు, రాజకీయాలు, క్రైమ్ మరియు ఈ-పేపర్.',
    email: 'ceo@aksharadarbar.com',
    social: { facebook: '', twitter: 'https://twitter.com/TweetDarbar', youtube: '', instagram: 'https://www.instagram.com/aksharadarbar/', linkedin: 'https://www.linkedin.com/in/akshara-darbar-64013b2b3/', telegram: '' },
    adsenseClient: 'ca-pub-5096677549477441',
    ga4Ids: ['G-SF4PSN7L2P', 'G-2LXNSGHZ2E'],
    adsTxt: 'google.com, pub-5096677549477441, DIRECT, f08c47fec0942fa0',
    footerText: 'aksharadarbar.com',
    menu: [
      { label: 'వార్తలు', url: '/global/category-1' },
      { label: 'క్రైమ్', url: '/crime/category-2' },
      { label: 'రాజకీయం', url: '/politics/category-3' },
      { label: 'వరంగల్', url: '/warangal/category-4' },
      { label: 'ఈ-పేపర్‌', url: '/epaper' },
    ],
    footerLinks: [
      { label: 'మా గురించి', url: '/about-us' },
      { label: 'సంప్రదించండి', url: '/contact-us' },
      { label: 'సంపాదకీయ విధానం', url: '/editorial-policy' },
      { label: 'గోప్యతా విధానం', url: '/privacy-policy' },
    ],
    homeSections: ['4', '3', '2'],
  },
};

export const CATEGORIES = [
  ['1', 'వార్తలు', 'global'], ['2', 'క్రైమ్', 'crime'], ['3', 'రాజకీయం', 'politics'], ['4', 'వరంగల్', 'warangal'], ['8', 'ఈ-పేపర్', 'epaper'],
];

export async function bootstrap({ admin } = {}) {
  const existing = await getSite('aksharadarbar');
  await saveSite('aksharadarbar', existing ? { name: AKSHARADARBAR.name, domains: AKSHARADARBAR.domains } : { ...AKSHARADARBAR, createdAt: new Date().toISOString() });
  for (const [id, name, slug] of CATEGORIES) await saveTerm('aksharadarbar', 'category', id, { name, slug, order: Number(id) });
  const db = await getStore();
  await db.set('sites/aksharadarbar/counters/categories', { value: 8 }, { merge: true });
  if (admin) {
    const { createAuthUser } = await import('../src/lib/auth.js');
    const uid = await createAuthUser(admin.toLowerCase(), '');
    await saveUser(uid, { email: admin.toLowerCase(), name: admin.split('@')[0], sites: { aksharadarbar: 'admin' } });
    console.log(`Admin ${admin} added (uid ${uid})`);
  }
  if (db.flush) db.flush();
  console.log('Site aksharadarbar ready');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--admin');
  bootstrap({ admin: i > 0 ? process.argv[i + 1] : null }).catch((e) => { console.error(e); process.exit(1); });
}
