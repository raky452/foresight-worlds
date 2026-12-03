// Admin sign-in. Production uses Firebase Authentication session cookies; local
// development uses a passwordless dev login that is refused when running on Cloud Run.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getUser, saveUser, findUserByEmail, ROLES } from './content.js';
import { cached, HttpError } from './util.js';

export const COOKIE = '__session'; // the only cookie name Firebase Hosting forwards
const devSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

let adminApp;
async function firebaseAuth() {
  if (!adminApp) {
    const { initializeApp, getApps } = await import('firebase-admin/app');
    adminApp = getApps()[0] || initializeApp({ projectId: config.firebaseWeb.projectId || undefined });
  }
  const { getAuth } = await import('firebase-admin/auth');
  return getAuth(adminApp);
}

function sign(v) { return v + '.' + crypto.createHmac('sha256', devSecret).update(v).digest('base64url'); }
function unsign(s) {
  const i = String(s || '').lastIndexOf('.');
  if (i < 0) return null;
  const v = s.slice(0, i);
  return sign(v) === s ? v : null;
}

const cookieOpts = () => ({ httpOnly: true, secure: process.env.K_SERVICE ? true : false, sameSite: 'lax', maxAge: config.sessionDays * 864e5, path: '/' });

export async function createSession(res, { idToken, devEmail }) {
  if (config.authMode === 'dev') {
    if (process.env.K_SERVICE) throw new HttpError(403, 'Dev login is disabled in the cloud');
    const email = String(devEmail || '').trim().toLowerCase();
    if (!/^\S+@\S+$/.test(email)) throw new HttpError(400, 'Enter an email address');
    res.cookie(COOKIE, sign(`dev:${email}|${email}`), cookieOpts());
    return { uid: `dev:${email}`, email };
  }
  const auth = await firebaseAuth();
  const decoded = await auth.verifyIdToken(idToken);
  if (Date.now() / 1000 - decoded.auth_time > 5 * 60) throw new HttpError(401, 'Please sign in again');
  const cookie = await auth.createSessionCookie(idToken, { expiresIn: config.sessionDays * 864e5 });
  res.cookie(COOKIE, cookie, cookieOpts());
  return { uid: decoded.uid, email: decoded.email };
}

export function clearSession(res) { res.clearCookie(COOKIE, { path: '/' }); }

async function identify(req) {
  const raw = req.cookies?.[COOKIE];
  if (!raw) return null;
  if (config.authMode === 'dev') {
    const v = unsign(raw);
    if (!v) return null;
    const [uid, email] = v.split('|');
    return { uid, email };
  }
  try {
    const auth = await firebaseAuth();
    const d = await auth.verifySessionCookie(raw, true);
    return { uid: d.uid, email: (d.email || '').toLowerCase(), name: d.name };
  } catch { return null; }
}

// Resolves the signed-in person and their role on the current site.
export async function loadUser(req) {
  const who = await identify(req);
  if (!who) return null;
  const rec = await cached(`user:${who.uid}`, 20, () => getUser(who.uid));
  const isSuper = config.superAdmins.includes(who.email) || rec?.platformRole === 'super';
  let role = rec?.sites?.[req.site.id] || null;
  if (rec?.disabled) return null;
  if (!role && !rec) {
    // First sign-in of someone an admin invited by email (before their uid was known).
    const invited = await findUserByEmail(who.email);
    if (invited && invited.id !== who.uid) {
      await saveUser(who.uid, { ...invited, id: undefined, email: who.email });
      const { getStore } = await import('./db/index.js');
      await (await getStore()).delete(`users/${invited.id}`);
      role = invited.sites?.[req.site.id] || null;
    }
  }
  if (isSuper) role = 'admin';
  if (!role || !ROLES.includes(role)) return { ...who, role: null, isSuper };
  return { ...who, name: rec?.name || who.name || who.email.split('@')[0], role, isSuper };
}

export function requireRole(...roles) {
  return async (req, res, next) => {
    try {
      const user = req.user || await loadUser(req);
      if (!user) {
        if (req.path.startsWith('/api/') || req.xhr) return res.status(401).json({ error: 'Please sign in' });
        return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
      }
      req.user = user; res.locals.user = user;
      if (!user.role) return res.status(403).render('admin/denied.njk', { email: user.email });
      if (roles.length && !roles.includes(user.role)) {
        if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'Your role cannot do this' });
        return res.status(403).render('admin/denied.njk', { email: user.email, role: user.role });
      }
      next();
    } catch (e) { next(e); }
  };
}

export async function createAuthUser(email, name) {
  if (config.authMode === 'dev') return `dev:${email}`;
  const auth = await firebaseAuth();
  try { return (await auth.getUserByEmail(email)).uid; } catch {}
  return (await auth.createUser({ email, displayName: name || undefined, emailVerified: false })).uid;
}

// Admin sets a person's password (typed by the admin in the Users screen; never logged or stored by us).
export async function setAuthPassword(uid, password) {
  if (config.authMode === 'dev') return;
  const auth = await firebaseAuth();
  await auth.updateUser(uid, { password });
}

export async function setAuthDisabled(uid, disabled) {
  if (config.authMode === 'dev') return;
  const auth = await firebaseAuth();
  await auth.updateUser(uid, { disabled });
  if (disabled) await auth.revokeRefreshTokens(uid);
}
