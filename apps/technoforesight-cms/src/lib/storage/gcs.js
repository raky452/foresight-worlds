// Google Cloud Storage implementation.
import { Storage } from '@google-cloud/storage';

export class GcsStorage {
  constructor({ bucket, projectId }) {
    if (!bucket) throw new Error('GCS_BUCKET is not set');
    this.storage = new Storage(projectId ? { projectId } : {});
    this.bucket = this.storage.bucket(bucket);
  }

  async put(p, buffer, { contentType, cacheControl } = {}) {
    await this.bucket.file(p).save(buffer, {
      resumable: false,
      contentType,
      metadata: cacheControl ? { cacheControl } : undefined,
    });
  }

  async get(p) {
    const f = this.bucket.file(p);
    try {
      const [buffer] = await f.download();
      const [meta] = await f.getMetadata();
      return { buffer, contentType: meta.contentType || 'application/octet-stream' };
    } catch (e) {
      if (e.code === 404) return null;
      throw e;
    }
  }

  async exists(p) { const [e] = await this.bucket.file(p).exists(); return e; }

  async delete(p) { await this.bucket.file(p).delete({ ignoreNotFound: true }); }

  async deletePrefix(prefix) { await this.bucket.deleteFiles({ prefix }); }

  async list(prefix) {
    const [files] = await this.bucket.getFiles({ prefix });
    return files.map((f) => ({ name: f.name, size: Number(f.metadata.size || 0) }));
  }

  // V4 signed URL so large PDFs go straight from the browser to the bucket
  // (Cloud Run caps request bodies at 32 MB).
  async signedUploadUrl(p, contentType) {
    const [url] = await this.bucket.file(p).getSignedUrl({
      version: 'v4', action: 'write', expires: Date.now() + 30 * 60e3, contentType,
    });
    return { url, method: 'PUT', headers: { 'Content-Type': contentType } };
  }
}
