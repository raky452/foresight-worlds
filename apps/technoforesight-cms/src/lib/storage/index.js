import { config } from '../../config.js';
import { LocalStorage } from './local.js';

let storage;

export async function getStorage() {
  if (storage) return storage;
  if (config.storageBackend === 'gcs') {
    const { GcsStorage } = await import('./gcs.js');
    storage = new GcsStorage({ bucket: config.bucket, projectId: config.gcpProject || undefined });
  } else {
    storage = new LocalStorage({ dir: config.localStorageDir });
  }
  return storage;
}

export function setStorage(s) { storage = s; }
