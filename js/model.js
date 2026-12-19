// Item model: field rules shared by the app, backups and reports.

export const CURRENCY = 'USD';

export const normTag = (t) =>
  String(t ?? '').trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 40);

export function newId(taken) {
  const bytes = new Uint8Array(4);
  let id;
  do {
    crypto.getRandomValues(bytes);
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } while (taken && taken.has(id));
  return id;
}

/** '' / null / junk → null; otherwise a non-negative number rounded to cents. */
export function cleanValue(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

export const cleanTags = (tags) => {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[,;]/) : [];
  return [...new Set(list.map(normTag).filter(Boolean))];
};

// Fields that are managed by the app and never treated as "extra" user fields.
const MANAGED = new Set(['id', 'title', 'description', 'value', 'tags', 'createdAt', 'updatedAt',
  'photo', 'thumb', 'photoInfo']);

const isoOr = (v, fallback) => {
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
};

/**
 * Clean a record from any source (the form, a backup file, an old version of the app).
 * Unknown fields (e.g. "location" added by hand) are kept. Photo data is NOT handled here.
 */
export function normalizeFields(raw, now = new Date().toISOString()) {
  const extra = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (!MANAGED.has(k) && !k.startsWith('_')) extra[k] = v;
  }
  const createdAt = isoOr(raw.createdAt, now);
  return {
    id: raw.id !== undefined && raw.id !== null && raw.id !== '' ? String(raw.id) : null,
    title: (String(raw.title ?? '').trim() || 'Untitled').slice(0, 200),
    description: String(raw.description ?? '').trim().slice(0, 10000),
    value: cleanValue(raw.value),
    tags: cleanTags(raw.tags),
    createdAt,
    updatedAt: isoOr(raw.updatedAt, createdAt),
    ...extra,
  };
}

/** The user-facing fields of a stored record, in a readable order, without photo data. */
export function plainFields(rec) {
  const { id, title, description, value, tags, createdAt, updatedAt } = rec;
  const extra = {};
  for (const [k, v] of Object.entries(rec)) {
    if (!MANAGED.has(k) && !k.startsWith('_')) extra[k] = v;
  }
  return { id, title, description, value, tags, createdAt, updatedAt, ...extra };
}

export const totalValue = (list) => list.reduce((sum, it) => sum + (it.value || 0), 0);

export function tagSummary(list) {
  const map = new Map();
  let untagged = { count: 0, value: 0 };
  for (const it of list) {
    if (!it.tags.length) {
      untagged.count++;
      untagged.value += it.value || 0;
    }
    for (const t of it.tags) {
      const row = map.get(t) || { count: 0, value: 0 };
      row.count++;
      row.value += it.value || 0;
      map.set(t, row);
    }
  }
  const rows = [...map.entries()]
    .map(([tag, r]) => ({ tag, ...r }))
    .sort((a, b) => b.value - a.value || b.count - a.count || a.tag.localeCompare(b.tag));
  if (untagged.count) rows.push({ tag: '(no tag)', ...untagged });
  return rows;
}

const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY, maximumFractionDigits: 0 });
const money2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY, minimumFractionDigits: 2 });
export const fmtMoney = (v) => (Number.isInteger(v) ? money0 : money2).format(v);

export const fmtDate = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
};

/** yyyy-mm-dd in local time, for file names. */
export const fileDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Make a safe file name from a user-chosen title. */
export const safeFileStem = (s) =>
  String(s || 'Inventory').normalize('NFKD').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Inventory';
