// Small helpers shared across the app.
import crypto from 'node:crypto';
import { config } from '../config.js';

export const TE_MONTHS = ['జన', 'ఫిబ్ర', 'మార్చి', 'ఏప్రి', 'మే', 'జూన్', 'జులై', 'ఆగ', 'సెప్టెం', 'అక్టో', 'నవం', 'డిసెం'];
export const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TZ_OFFSET_MIN = 330; // India (Asia/Kolkata); per-site timezone can come later

// Returns a Date shifted so getUTC* gives local (IST) wall-clock parts.
function local(d) {
  const t = d instanceof Date ? d.getTime() : new Date(d).getTime();
  return new Date(t + TZ_OFFSET_MIN * 60e3);
}

export function teDate(d) { // "30 నవం 2026"
  if (!d) return '';
  const l = local(d);
  return `${l.getUTCDate()} ${TE_MONTHS[l.getUTCMonth()]} ${l.getUTCFullYear()}`;
}

export function enDate(d) { // "02 Dec 2026"
  if (!d) return '';
  const l = local(d);
  return `${String(l.getUTCDate()).padStart(2, '0')} ${EN_MONTHS[l.getUTCMonth()]} ${l.getUTCFullYear()}`;
}

export function enDateTime(d) { // "30 Nov 2026 15:49:36"
  if (!d) return '';
  const l = local(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${enDate(d)} ${p(l.getUTCHours())}:${p(l.getUTCMinutes())}:${p(l.getUTCSeconds())}`;
}

export function teAgo(d, now = Date.now()) {
  const t = new Date(d).getTime();
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return 'ఇప్పుడే';
  if (m < 60) return `${m} నిమిషాల క్రితం`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} గంటల క్రితం`;
  return teDate(d);
}

export function isoLocal(d) { // ISO string with +05:30 offset, for meta tags
  const l = local(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${l.getUTCFullYear()}-${p(l.getUTCMonth() + 1)}-${p(l.getUTCDate())}T${p(l.getUTCHours())}:${p(l.getUTCMinutes())}:${p(l.getUTCSeconds())}+05:30`;
}

export function todayLocal() { // YYYY-MM-DD in IST
  return local(new Date()).toISOString().slice(0, 10);
}

export function monthFolder(d = new Date()) { // "2026-12"
  return local(d).toISOString().slice(0, 7);
}

// URL slug: keeps ASCII words; Telugu titles get an English slug from AI in the editor,
// falling back to a short random id so URLs stay valid.
export function slugify(s, fallback = '') {
  const out = String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).replace(/-+$/, '');
  return out || fallback || crypto.randomBytes(4).toString('hex');
}

export function safeFilename(name) {
  const ext = (name.match(/\.([a-z0-9]{2,5})$/i) || [, ''])[1].toLowerCase();
  const base = slugify(name.replace(/\.[^.]+$/, ''), 'file');
  return ext ? `${base}.${ext}` : base;
}

export function stripHtml(html) {
  return String(html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}

export function excerpt(html, n = 220) {
  const s = stripHtml(html);
  return s.length > n ? s.slice(0, n).replace(/\s\S*$/, '') + '…' : s;
}

export function escapeXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// AES-256-GCM for storing each site's Gemini key at rest.
function key() {
  if (!config.encryptionKey) throw new Error('APP_ENCRYPTION_KEY is not configured');
  const k = Buffer.from(config.encryptionKey, 'base64');
  if (k.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  return k;
}

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export function maskKey(k) { return k ? `${k.slice(0, 4)}…${k.slice(-4)}` : ''; }

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Tiny TTL cache (per Cloud Run instance) to keep Firestore reads inside the free tier.
const cache = new Map();
export async function cached(key, seconds, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, exp: Date.now() + seconds * 1000 });
  return value;
}
export function invalidate(prefix) {
  for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
}
