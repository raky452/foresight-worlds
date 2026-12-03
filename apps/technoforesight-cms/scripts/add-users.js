// Adds staff to a site without anyone sharing passwords. Each person later sets their own
// password from the "set or reset password" link on the login page.
// Usage: node scripts/add-users.js --site aksharadarbar --users "email|name|role|phone;email|name|role|phone"
// Names of up to four letters are upper-cased (initials). Roles: admin, editor, reporter.
import { createAuthUser } from '../src/lib/auth.js';
import { getUser, saveUser, ROLES } from '../src/lib/content.js';

const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
const site = arg('site');
const list = arg('users').split(';').map((s) => s.trim()).filter(Boolean);
if (!site || !list.length) { console.error('Usage: --site <id> --users "email|name|role|phone;..."'); process.exit(1); }
for (const row of list) {
  const [rawEmail, rawName = '', rawRole = 'editor', phone = ''] = row.split('|').map((s) => s.trim());
  const email = rawEmail.toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) { console.error(`Skipped (bad email): ${row}`); continue; }
  const name = rawName.length <= 4 ? rawName.toUpperCase() : rawName;
  const role = ROLES.includes(rawRole) ? rawRole : 'editor';
  const uid = await createAuthUser(email, name);
  const prev = await getUser(uid);
  await saveUser(uid, { email, name: name || prev?.name || '', ...(phone ? { phone } : {}), sites: { ...(prev?.sites || {}), [site]: role } });
  console.log(`Added ${email} as ${role}`);
}
