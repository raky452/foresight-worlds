// Firestore implementation of the document store.
import { Firestore, FieldPath } from '@google-cloud/firestore';

export class FirestoreStore {
  constructor({ projectId } = {}) {
    this.db = new Firestore(projectId ? { projectId, ignoreUndefinedProperties: true } : { ignoreUndefinedProperties: true });
  }

  async get(p) {
    const s = await this.db.doc(p).get();
    return s.exists ? { id: s.id, ...s.data() } : null;
  }

  async set(p, data, { merge = false } = {}) {
    const clean = { ...data };
    delete clean.id;
    await this.db.doc(p).set(clean, { merge });
  }

  async update(p, data) {
    const clean = { ...data };
    delete clean.id;
    await this.db.doc(p).update(clean);
  }

  async delete(p) {
    await this.db.doc(p).delete();
  }

  query(collection, { where = [], orderBy = null, limit = 0, offset = 0, select = null } = {}) {
    let q = this.db.collection(collection);
    for (const [f, op, v] of where) q = q.where(f === 'id' ? FieldPath.documentId() : f, op, v);
    if (orderBy) q = q.orderBy(orderBy[0], orderBy[1] || 'asc');
    if (offset) q = q.offset(offset);
    if (limit) q = q.limit(limit);
    if (select) q = q.select(...select);
    return q;
  }

  async list(collection, opts = {}) {
    const s = await this.query(collection, opts).get();
    return s.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async count(collection, opts = {}) {
    const s = await this.query(collection, { where: opts.where }).count().get();
    return s.data().count;
  }

  async nextId(counterPath, start = 1) {
    const ref = this.db.doc(counterPath);
    return this.db.runTransaction(async (t) => {
      const s = await t.get(ref);
      const cur = s.exists ? s.data().value : null;
      const value = cur == null ? start : Math.max(cur + 1, start);
      t.set(ref, { value });
      return value;
    });
  }

  async transact(fn) {
    return this.db.runTransaction(async (t) => fn({
      get: async (p) => { const s = await t.get(this.db.doc(p)); return s.exists ? { id: s.id, ...s.data() } : null; },
      set: async (p, d, o = {}) => { const c = { ...d }; delete c.id; t.set(this.db.doc(p), c, o); },
    }));
  }
}
