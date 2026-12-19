// Backup file: one self-contained .json with every item and its photo (as a data URL).
// It is the portable form of the inventory: save it to Files / iCloud Drive / Google Drive,
// email it, or restore it on another phone or computer.

import { store, toBuffer } from './db.js';
import { preparePhoto, blobToDataUrl, dataUrlToBlob } from './images.js';
import { CURRENCY, newId, normalizeFields, plainFields, totalValue } from './model.js';

export const BACKUP_FORMAT = 'home-inventory-backup';
export const BACKUP_VERSION = 2;

const indent = (s, n) => s.replace(/\n/g, '\n' + ' '.repeat(n));

/**
 * Build the backup as a Blob. Items are written one at a time so that a large inventory
 * never has to exist as one giant string in memory (matters on phones).
 */
export async function buildBackup(records, onProgress = () => {}) {
  const sorted = [...records].sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  const header = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    currency: CURRENCY,
    itemCount: sorted.length,
    totalValue: Math.round(totalValue(sorted) * 100) / 100,
  };
  const headJson = JSON.stringify(header, null, 2);
  const parts = [headJson.slice(0, -2) + ',\n  "items": ['];

  for (let i = 0; i < sorted.length; i++) {
    const rec = sorted[i];
    const out = plainFields(rec);
    const blob = rec.photoInfo ? await store.getPhoto(rec.id) : null;
    out.photo = blob ? await blobToDataUrl(blob) : null; // photo last, so the readable fields come first
    parts.push((i ? ',\n    ' : '\n    ') + indent(JSON.stringify(out, null, 2), 4));
    onProgress(i + 1, sorted.length);
  }
  parts.push(sorted.length ? '\n  ]\n}\n' : ']\n}\n');
  return new Blob(parts, { type: 'application/json' });
}

export class BackupError extends Error {}

/**
 * Read a backup file. Accepts:
 *   - this app's backup ({ format, items: [...] })
 *   - the earlier single-file version's inventory.json (a bare array, photos as data URLs)
 *   - the earlier server version's data/items.json (photos were separate files, so they can't come along)
 */
export async function readBackupFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    throw new BackupError(`That file isn’t a valid backup (it isn’t readable JSON: ${e.message}).`);
  }
  const list = Array.isArray(data) ? data : data && Array.isArray(data.items) ? data.items : null;
  if (!list) throw new BackupError('That file doesn’t look like an inventory backup.');
  const items = list.filter((x) => x && typeof x === 'object');
  const withPhoto = items.filter((x) => typeof x.photo === 'string' && x.photo.startsWith('data:image/')).length;
  const photoPaths = items.filter((x) => typeof x.photo === 'string' && x.photo && !x.photo.startsWith('data:')).length;
  return {
    name: file.name,
    items,
    withPhoto,
    photoPaths,
    exportedAt: !Array.isArray(data) && data.exportedAt ? data.exportedAt : null,
    legacy: Array.isArray(data),
  };
}

/**
 * Bring backup items onto this device.
 *   mode 'merge'   : add items that aren't here; update ones whose copy in the file is newer.
 *   mode 'replace' : make this device match the file exactly. Items are written first and the
 *                    leftovers removed last, so an interrupted restore never leaves you with nothing.
 * Photos are re-compressed if they're bigger than 1024 x 768.
 */
export async function importBackup(backup, mode, existingRecords, onProgress = () => {}) {
  const existing = new Map(existingRecords.map((r) => [r.id, r]));
  const seen = new Set();
  const stats = { added: 0, updated: 0, unchanged: 0, removed: 0, photoErrors: 0, photosMissing: 0 };
  const total = backup.items.length;

  for (let i = 0; i < total; i++) {
    const raw = backup.items[i];
    const fields = normalizeFields(raw);
    if (!fields.id || seen.has(fields.id)) fields.id = newId(new Set([...existing.keys(), ...seen]));
    seen.add(fields.id);

    const here = existing.get(fields.id);
    if (here && mode === 'merge') {
      const newer = (Date.parse(fields.updatedAt) || 0) > (Date.parse(here.updatedAt) || 0);
      if (!newer) {
        stats.unchanged++;
        onProgress(i + 1, total);
        continue;
      }
    }

    // Photo: data URL → compress; path from the old server version → can't be brought over.
    let photo;          // undefined = keep what's stored, null = no photo, object = new photo
    let photoInfo = null;
    let thumb = null;
    const p = raw.photo;
    if (typeof p === 'string' && p.startsWith('data:')) {
      try {
        const blob = dataUrlToBlob(p);
        if (!blob) throw new Error('Not an image');
        const prepared = await preparePhoto(blob);
        photo = { type: 'image/jpeg', data: await toBuffer(prepared.photo) };
        photoInfo = { w: prepared.w, h: prepared.h, bytes: prepared.photo.size };
        thumb = await toBuffer(prepared.thumb);
      } catch (err) {
        console.warn('Photo import failed for', fields.title, err);
        stats.photoErrors++;
        photo = here ? undefined : null;
      }
    } else if (typeof p === 'string' && p) {
      stats.photosMissing++;
      photo = here ? undefined : null; // keep any photo this device already has
    } else {
      photo = null;
    }

    if (photo === undefined && here) {
      photoInfo = here.photoInfo || null;
      thumb = here.thumb || null;
    }

    const record = { ...fields, photoInfo, thumb };
    await store.putItem(record, photo);
    if (here) stats.updated++;
    else stats.added++;
    onProgress(i + 1, total);
  }

  if (mode === 'replace') {
    for (const id of existing.keys()) {
      if (!seen.has(id)) {
        await store.deleteItem(id);
        stats.removed++;
      }
    }
  }
  return stats;
}
