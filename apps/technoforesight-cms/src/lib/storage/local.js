// Local-disk object storage for development and tests.
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class LocalStorage {
  constructor({ dir }) {
    this.dir = dir;
    this.uploadTokens = new Map();
  }

  file(p) {
    const full = path.resolve(this.dir, p);
    if (!full.startsWith(path.resolve(this.dir))) throw new Error('Bad path');
    return full;
  }

  async put(p, buffer, { contentType } = {}) {
    const f = this.file(p);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, buffer);
    if (contentType) await fs.writeFile(f + '.meta', JSON.stringify({ contentType }));
  }

  async get(p) {
    try {
      const f = this.file(p);
      const buffer = await fs.readFile(f);
      let contentType = 'application/octet-stream';
      try { contentType = JSON.parse(await fs.readFile(f + '.meta', 'utf8')).contentType; } catch {}
      return { buffer, contentType };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  async exists(p) { return fss.existsSync(this.file(p)); }

  async delete(p) {
    await fs.rm(this.file(p), { force: true });
    await fs.rm(this.file(p) + '.meta', { force: true });
  }

  async deletePrefix(prefix) { await fs.rm(this.file(prefix), { recursive: true, force: true }); }

  async list(prefix) {
    const base = this.file(prefix);
    const out = [];
    const walk = async (d) => {
      let entries = [];
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) await walk(f);
        else if (!e.name.endsWith('.meta')) {
          const st = await fs.stat(f);
          out.push({ name: path.relative(this.dir, f).split(path.sep).join('/'), size: st.size });
        }
      }
    };
    await walk(base);
    return out;
  }

  // Direct browser upload: in local mode the browser PUTs to our own endpoint.
  async signedUploadUrl(p, contentType) {
    const token = crypto.randomBytes(16).toString('hex');
    this.uploadTokens.set(token, { path: p, contentType, expires: Date.now() + 3600e3 });
    return { url: `/admin/api/uploads/local/${token}`, method: 'PUT', headers: { 'Content-Type': contentType } };
  }

  consumeUploadToken(token) {
    const t = this.uploadTokens.get(token);
    if (!t || t.expires < Date.now()) return null;
    this.uploadTokens.delete(token);
    return t;
  }
}
