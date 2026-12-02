import { config } from '../../config.js';
import { MemoryStore } from './memory.js';

let store;

export async function getStore() {
  if (store) return store;
  if (config.dataBackend === 'firestore') {
    const { FirestoreStore } = await import('./firestore.js');
    store = new FirestoreStore({ projectId: config.gcpProject || undefined });
  } else {
    store = new MemoryStore({ file: config.dataBackend === 'memory' ? null : config.localDataFile });
  }
  return store;
}

export function setStore(s) { store = s; }
