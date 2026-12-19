// On-device data store (IndexedDB).
//
//   items  : one record per item: the text fields, a small thumbnail, and photo size info
//   photos : the full photo for each item (JPEG bytes), keyed by item id, loaded only when needed
//   meta   : app bookkeeping (last backup time, changes since backup, report title, ...)
//
// Photos are stored as ArrayBuffers rather than Blobs: it is the most reliable form across
// iOS Safari versions, including Home Screen apps.

const DB_NAME = 'home-inventory';
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in self)) return reject(new Error('This browser has no on-device storage (IndexedDB).'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Couldn’t open on-device storage.'));
    req.onblocked = () => reject(new Error('Storage is in use by another tab. Close other copies of the app and reload.'));
  });
  return dbPromise;
}

/** Run fn(stores) in one transaction; resolves with fn's return value once the transaction commits. */
async function run(storeNames, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    const stores = Object.fromEntries([].concat(storeNames).map((n) => [n, tx.objectStore(n)]));
    let result;
    try {
      result = fn(stores);
    } catch (err) {
      try { tx.abort(); } catch { /* already finished */ }
      return reject(err);
    }
    tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
    tx.onerror = () => reject(tx.error || new Error('Storage error'));
    tx.onabort = () => reject(tx.error || new Error('Storage write was cancelled'));
  });
}

const req2promise = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

export async function toBuffer(blob) {
  if (!blob) return null;
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Response(blob).arrayBuffer();
}

export const store = {
  open,

  async allItems() {
    const db = await open();
    return req2promise(db.transaction('items').objectStore('items').getAll());
  },

  /** Full photo for an item as a Blob, or null. */
  async getPhoto(id) {
    const db = await open();
    const rec = await req2promise(db.transaction('photos').objectStore('photos').get(id));
    return rec && rec.data ? new Blob([rec.data], { type: rec.type || 'image/jpeg' }) : null;
  },

  /**
   * Save an item record. photo: undefined = leave the stored photo alone,
   * null = delete it, { type, data: ArrayBuffer } = replace it.
   */
  async putItem(record, photo) {
    await run(['items', 'photos'], 'readwrite', ({ items, photos }) => {
      items.put(record);
      if (photo === null) photos.delete(record.id);
      else if (photo) photos.put(photo, record.id);
    });
  },

  async deleteItem(id) {
    await run(['items', 'photos'], 'readwrite', ({ items, photos }) => {
      items.delete(id);
      photos.delete(id);
    });
  },

  async clearItems() {
    await run(['items', 'photos'], 'readwrite', ({ items, photos }) => {
      items.clear();
      photos.clear();
    });
  },

  async getMeta(key) {
    try {
      const db = await open();
      return await req2promise(db.transaction('meta').objectStore('meta').get(key));
    } catch {
      return undefined;
    }
  },

  async setMeta(key, value) {
    try {
      await run('meta', 'readwrite', ({ meta }) => { meta.put(value, key); });
    } catch (err) {
      console.warn('meta', key, err);
    }
  },
};
