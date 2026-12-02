// In-memory document store with optional JSON-file persistence.
// Mirrors the small subset of Firestore that the app uses, so development and tests
// run without Google Cloud. Paths look like "sites/aksharadarbar/posts/12".
import fs from 'node:fs';
import path from 'node:path';

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function getField(obj, field) {
  return field.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function matches(doc, [field, op, value]) {
  const v = getField(doc, field);
  switch (op) {
    case '==': return v === value;
    case '!=': return v !== value;
    case '<': return v < value;
    case '<=': return v <= value;
    case '>': return v > value;
    case '>=': return v >= value;
    case 'in': return Array.isArray(value) && value.includes(v);
    case 'array-contains': return Array.isArray(v) && v.includes(value);
    case 'array-contains-any': return Array.isArray(v) && value.some((x) => v.includes(x));
    default: throw new Error(`Unsupported operator ${op}`);
  }
}

export class MemoryStore {
  constructor({ file } = {}) {
    this.file = file || null;
    this.docs = new Map();
    this.timer = null;
    if (this.file && fs.existsSync(this.file)) {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [k, v] of Object.entries(raw)) this.docs.set(k, v);
    }
  }

  persist() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 50);
  }

  flush() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.docs)));
  }

  async get(p) {
    const d = this.docs.get(p);
    return d ? { id: p.split('/').pop(), ...clone(d) } : null;
  }

  async set(p, data, { merge = false } = {}) {
    const prev = merge ? this.docs.get(p) || {} : {};
    const clean = clone(data);
    delete clean.id;
    this.docs.set(p, { ...prev, ...clean });
    this.persist();
  }

  async update(p, data) {
    if (!this.docs.has(p)) throw new Error(`Document not found: ${p}`);
    return this.set(p, data, { merge: true });
  }

  async delete(p) {
    this.docs.delete(p);
    this.persist();
  }

  async list(collection, { where = [], orderBy = null, limit = 0, offset = 0, select = null } = {}) {
    const depth = collection.split('/').length + 1;
    let out = [];
    for (const [k, v] of this.docs) {
      if (!k.startsWith(collection + '/') || k.split('/').length !== depth) continue;
      if (where.every((w) => matches(v, w))) out.push({ id: k.split('/').pop(), ...clone(v) });
    }
    if (orderBy) {
      const [field, dir = 'asc'] = orderBy;
      out.sort((a, b) => {
        const x = getField(a, field); const y = getField(b, field);
        if (x === y) return 0;
        const r = x === undefined ? -1 : y === undefined ? 1 : x < y ? -1 : 1;
        return dir === 'desc' ? -r : r;
      });
    }
    if (offset) out = out.slice(offset);
    if (limit) out = out.slice(0, limit);
    if (select) out = out.map((d) => Object.fromEntries(['id', ...select].map((f) => [f, d[f]])));
    return out;
  }

  async count(collection, opts = {}) {
    return (await this.list(collection, opts)).length;
  }

  // Atomically returns the next integer for a named counter.
  async nextId(counterPath, start = 1) {
    const cur = this.docs.get(counterPath)?.value;
    const value = cur == null ? start : Math.max(cur + 1, start);
    this.docs.set(counterPath, { value });
    this.persist();
    return value;
  }

  // Runs fn(read, write) with read-modify-write semantics (single process, so trivially atomic).
  async transact(fn) {
    return fn({ get: (p) => this.get(p), set: (p, d, o) => this.set(p, d, o) });
  }
}
