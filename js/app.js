// Inventory — installable web app (PWA). Everything is stored on this device; backups and
// reports are files you share or save.

import { store, toBuffer } from './db.js';
import { preparePhoto, fmtBytes } from './images.js';
import { normTag, newId, cleanValue, normalizeFields, totalValue, fmtMoney, fmtDate, fileDate, safeFileStem } from './model.js';

export const APP_VERSION = '2.0.0'; // keep in step with VERSION in sw.js

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const daysSince = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 86400000) : Infinity);
const fmtWhen = (iso) => {
  if (!iso) return 'Never';
  const d = daysSince(iso);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  return `${fmtDate(iso)} (${d} days ago)`;
};

const PLACEHOLDER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/></svg>';
const SHARE_GLYPH = '<svg class="share-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5"/><path d="M5 12v6.5A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V12"/></svg>';

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const touchDevice = window.matchMedia('(pointer: coarse)').matches;

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast${isError ? ' error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 2400);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const prefs = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* optional */ } },
};

const state = {
  items: [],          // stored records + _search, _thumbUrl
  loaded: false,
  storageOk: true,
  q: '',
  tags: new Set(),
  sort: prefs.get('inv.sort') || 'new',
  meta: { lastBackupAt: null, changesSinceBackup: 0, reportTitle: 'Home Inventory', reportLayout: 'list', installDismissed: false },
};

let deferredInstall = null; // Android/desktop Chrome install prompt

const byId = (id) => state.items.find((i) => i.id === id);

/** The record as stored (without in-memory helper fields). */
function toStored(item) {
  const out = {};
  for (const [k, v] of Object.entries(item)) if (!k.startsWith('_')) out[k] = v;
  return out;
}

function hydrate(rec) {
  const item = { ...rec };
  item._search = [item.title, item.description, item.tags.join(' ')].join(' \n ').toLowerCase();
  item._thumbUrl = rec.thumb ? URL.createObjectURL(new Blob([rec.thumb], { type: 'image/jpeg' })) : null;
  return item;
}

function dropThumb(item) {
  if (item && item._thumbUrl) URL.revokeObjectURL(item._thumbUrl);
}

async function loadItems() {
  state.items.forEach(dropThumb);
  const recs = await store.allItems();
  state.items = recs.map((r) => hydrate({ ...normalizeFields(r), id: r.id, photoInfo: r.photoInfo || null, thumb: r.thumb || null }));
}

async function setMeta(key, value) {
  state.meta[key] = value;
  await store.setMeta(key, value);
}

async function noteChange(n = 1) {
  await setMeta('changesSinceBackup', (state.meta.changesSinceBackup || 0) + n);
  renderBanners();
}

function allTagCounts() {
  const counts = new Map();
  for (const it of state.items) for (const t of it.tags) counts.set(t, (counts.get(t) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const sorters = {
  new: (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  old: (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0),
  'value-desc': (a, b) => (b.value ?? -1) - (a.value ?? -1),
  'value-asc': (a, b) => (a.value ?? Infinity) - (b.value ?? Infinity),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
};
const sorted = (list) => [...list].sort(sorters[state.sort] || sorters.new);

const isFiltering = () => !!(state.q.trim() || state.tags.size);

function visibleItems() {
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = [...state.tags];
  return sorted(state.items.filter((it) => {
    if (wanted.length && !wanted.every((t) => it.tags.includes(t))) return false;
    return words.every((w) =>
      w.startsWith('#') && w.length > 1
        ? it.tags.some((t) => t.startsWith(w.slice(1)))
        : it._search.includes(w.replace(/^#/, '')));
  }));
}

function filterDescription() {
  const parts = [];
  if (state.tags.size) parts.push(`tagged ${[...state.tags].join(' + ')}`);
  if (state.q.trim()) parts.push(`matching “${state.q.trim()}”`);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
const grid = $('#grid');
const empty = $('#empty');
const tagbar = $('#tagbar');
const summary = $('#summary');
const searchInput = $('#q');
const sortSelect = $('#sort');

function render() {
  const list = visibleItems();
  const filtering = isFiltering();

  if (!state.loaded) summary.textContent = 'Loading…';
  else if (!state.items.length) summary.textContent = 'Nothing catalogued yet';
  else if (filtering) summary.innerHTML = `Showing <strong>${list.length}</strong> of ${state.items.length} · <strong>${esc(fmtMoney(totalValue(list)))}</strong>`;
  else summary.innerHTML = `<strong>${plural(state.items.length, 'item')}</strong> · <strong>${esc(fmtMoney(totalValue(list)))}</strong> total`;

  const counts = allTagCounts();
  const selected = counts.filter(([t]) => state.tags.has(t));
  const rest = counts.filter(([t]) => !state.tags.has(t));
  tagbar.innerHTML =
    (filtering ? '<button type="button" class="chip clear" data-clear>Clear filters</button>' : '') +
    [...selected, ...rest].map(([t, n]) =>
      `<button type="button" class="chip${state.tags.has(t) ? ' on' : ''}" data-tag="${esc(t)}" aria-pressed="${state.tags.has(t)}">${esc(t)} <span class="count">${n}</span></button>`
    ).join('');

  grid.innerHTML = list.map(cardHtml).join('');

  if (!state.loaded) {
    empty.hidden = true;
  } else if (!state.storageOk) {
    empty.className = 'empty error';
    empty.innerHTML = '<h2>Can’t store data here</h2><p>This browser isn’t allowing the app to save anything on this device. If you’re in a private browsing window, open the app in a normal one.</p>';
    empty.hidden = false;
  } else if (!state.items.length) {
    empty.className = 'empty';
    empty.innerHTML = `<h2>Start your inventory</h2>
      <p>Tap <strong>Add item</strong>, take a photo, and fill in the details.</p>
      <p class="small">Moving from another phone or the older version? <button type="button" class="linklike" data-restore>Restore a backup</button></p>`;
    empty.hidden = false;
  } else if (!list.length) {
    empty.className = 'empty';
    empty.innerHTML = '<h2>No matches</h2><p>Nothing matches that search.</p><button type="button" class="btn" data-clear>Clear filters</button>';
    empty.hidden = false;
  } else {
    empty.hidden = true;
  }
}

function cardHtml(it) {
  const shown = it.tags.slice(0, 3);
  return `
    <button type="button" class="card" data-id="${esc(it.id)}">
      <div class="thumb">${it._thumbUrl ? `<img src="${it._thumbUrl}" alt="" loading="lazy" decoding="async">` : PLACEHOLDER_ICON}</div>
      <div class="card-body">
        <div class="card-title">${esc(it.title)}</div>
        ${it.value !== null ? `<div class="price">${esc(fmtMoney(it.value))}</div>` : '<div class="price none">No value</div>'}
        ${it.tags.length ? `<div class="card-tags">${shown.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}${it.tags.length > 3 ? `<span class="tag">+${it.tags.length - 3}</span>` : ''}</div>` : ''}
      </div>
    </button>`;
}

let searchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = searchInput.value; render(); }, 80);
});

sortSelect.value = state.sort;
sortSelect.addEventListener('change', () => {
  state.sort = sortSelect.value;
  prefs.set('inv.sort', state.sort);
  render();
});

function clearFilters() {
  state.q = '';
  searchInput.value = '';
  state.tags.clear();
  render();
}

tagbar.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-tag]');
  if (!chip) return;
  const t = chip.dataset.tag;
  if (state.tags.has(t)) state.tags.delete(t); else state.tags.add(t);
  render();
});

grid.addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (card) showDetail(card.dataset.id);
});

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-clear]')) clearFilters();
  else if (e.target.closest('[data-restore]')) startRestore();
});

// ---------------------------------------------------------------------------
// Banners: install, backup reminder, update
// ---------------------------------------------------------------------------
function backupOverdue() {
  const n = state.items.length;
  const changes = state.meta.changesSinceBackup || 0;
  if (!n || !changes) return false;
  if (!state.meta.lastBackupAt) return n >= 5 || changes >= 5;
  return changes >= 10 || daysSince(state.meta.lastBackupAt) >= 14;
}

function renderBanners() {
  const install = $('#installBanner');
  if (isStandalone() || state.meta.installDismissed) {
    install.hidden = true;
  } else if (isIOS) {
    install.innerHTML = `<span><strong>Install on this iPhone:</strong> tap Share ${SHARE_GLYPH} then <strong>Add to Home Screen</strong>. Do it before adding items: the installed app keeps its own storage, separate from Safari.</span>
      <span class="actions"><button type="button" class="btn small ghost" data-dismiss-install>Not now</button></span>`;
    install.hidden = false;
  } else if (deferredInstall) {
    install.innerHTML = `<span><strong>Install Inventory</strong> as an app: it opens full-screen and works offline.</span>
      <span class="actions"><button type="button" class="btn small primary" data-install>Install</button><button type="button" class="btn small ghost" data-dismiss-install>Not now</button></span>`;
    install.hidden = false;
  } else {
    install.hidden = true;
  }

  const backup = $('#backupBanner');
  const overdue = state.loaded && backupOverdue();
  if (overdue) {
    const c = state.meta.changesSinceBackup || 0;
    backup.innerHTML = `<span>${state.meta.lastBackupAt ? `${plural(c, 'change')} since your last backup.` : 'Your inventory isn’t backed up yet.'} Your data lives only on this device, so keep a backup file somewhere safe.</span>
      <span class="actions"><button type="button" class="btn small primary" data-backup-now>Back up now</button></span>`;
  }
  backup.hidden = !overdue;
  $('#dataDot').hidden = !overdue;
}

$('#banners').addEventListener('click', async (e) => {
  if (e.target.closest('[data-dismiss-install]')) {
    await setMeta('installDismissed', true);
    renderBanners();
  } else if (e.target.closest('[data-install]')) {
    promptInstall();
  } else if (e.target.closest('[data-backup-now]')) {
    openDataSheet();
    makeBackup();
  }
});

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  renderBanners();
  if (sheetOpen('dataSheet')) renderDataSheet();
});

window.addEventListener('appinstalled', () => {
  deferredInstall = null;
  renderBanners();
  toast('Installed. You’ll find Inventory with your other apps.');
});

async function promptInstall() {
  if (!deferredInstall) return;
  const ev = deferredInstall;
  deferredInstall = null;
  ev.prompt();
  try { await ev.userChoice; } catch { /* ignore */ }
  renderBanners();
  if (sheetOpen('dataSheet')) renderDataSheet();
}

// ---------------------------------------------------------------------------
// Sheets (full-screen panels), integrated with the Android back button
// ---------------------------------------------------------------------------
const sheets = [];
const sheetOpen = (id) => sheets.some((s) => s.id === id);

function openSheet(el, { replace = false } = {}) {
  if (replace && sheets.length) {
    const prev = sheets.pop();
    prev.hidden = true;
    onSheetClosed(prev.id);
    history.replaceState({ sheet: el.id }, '');
  } else {
    history.pushState({ sheet: el.id }, '');
  }
  sheets.push(el);
  el.hidden = false;
  document.body.classList.add('locked');
}

function closeSheet() {
  if (sheets.length) history.back();
}

window.addEventListener('popstate', () => {
  const top = sheets[sheets.length - 1];
  if (!top) return;
  if (top.id === 'formSheet' && formDirty && !confirm('Discard this item? Your changes will be lost.')) {
    history.pushState({ sheet: top.id }, '');
    return;
  }
  if (top.id === 'dataSheet' && busy && !confirm('A file is still being prepared. Close anyway?')) {
    history.pushState({ sheet: top.id }, '');
    return;
  }
  sheets.pop();
  top.hidden = true;
  onSheetClosed(top.id);
  if (!sheets.length) document.body.classList.remove('locked');
});

function onSheetClosed(id) {
  if (id === 'formSheet') { formDirty = false; setPreview(null); }
  if (id === 'detail') setDetailPhotoUrl(null);
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeSheet();
  else if (e.target.classList && e.target.classList.contains('sheet')) closeSheet(); // backdrop (desktop)
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheets.length) closeSheet();
});

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
const detailSheet = $('#detail');
const detailBody = $('#detailBody');
let currentId = null;
let detailPhotoUrl = null;

function setDetailPhotoUrl(url) {
  if (detailPhotoUrl) URL.revokeObjectURL(detailPhotoUrl);
  detailPhotoUrl = url;
}

function showDetail(id) {
  const it = byId(id);
  if (!it) return;
  currentId = id;
  const edited = it.updatedAt && fmtDate(it.updatedAt) !== fmtDate(it.createdAt) ? ` · Edited ${esc(fmtDate(it.updatedAt))}` : '';
  const info = it.photoInfo ? ` · Photo ${it.photoInfo.w} × ${it.photoInfo.h}, ${esc(fmtBytes(it.photoInfo.bytes))}` : '';
  detailBody.innerHTML = `
    ${it.photoInfo ? `<div class="detail-photo"><img id="detailImg" alt="${esc(it.title)}" ${it._thumbUrl ? `src="${it._thumbUrl}"` : ''}></div>` : ''}
    <h3 class="detail-title">${esc(it.title)}</h3>
    ${it.value !== null ? `<div class="detail-value">${esc(fmtMoney(it.value))}</div>` : ''}
    ${it.tags.length ? `<div class="detail-tags">${it.tags.map((t) => `<button type="button" class="chip" data-detail-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
    ${it.description ? `<p class="detail-desc">${esc(it.description)}</p>` : ''}
    <p class="detail-meta">Added ${esc(fmtDate(it.createdAt))}${edited}${info}</p>
    <div class="detail-actions"><button type="button" class="btn danger" id="deleteBtn">Delete item</button></div>`;
  detailBody.scrollTop = 0;
  openSheet(detailSheet);
  if (it.photoInfo) {
    store.getPhoto(id).then((blob) => {
      if (!blob || currentId !== id || !sheetOpen('detail')) return;
      const url = URL.createObjectURL(blob);
      setDetailPhotoUrl(url);
      const img = $('#detailImg');
      if (img) img.src = url;
    }).catch((err) => console.warn(err));
  }
}

detailBody.addEventListener('click', async (e) => {
  const tagBtn = e.target.closest('[data-detail-tag]');
  if (tagBtn) {
    state.q = '';
    searchInput.value = '';
    state.tags = new Set([tagBtn.dataset.detailTag]);
    render();
    closeSheet();
    return;
  }
  if (e.target.closest('#deleteBtn')) {
    const it = byId(currentId);
    if (!it || !confirm(`Delete “${it.title}”? This can’t be undone.`)) return;
    try {
      await store.deleteItem(it.id);
      dropThumb(it);
      state.items = state.items.filter((i) => i.id !== it.id);
      render();
      closeSheet();
      toast('Item deleted');
      await noteChange();
    } catch (err) {
      toast(`Couldn’t delete: ${err.message}`, true);
    }
  }
});

$('#editBtn').addEventListener('click', () => {
  const it = byId(currentId);
  if (it) openForm(it, { replace: true });
});

// ---------------------------------------------------------------------------
// Add / edit form
// ---------------------------------------------------------------------------
const form = $('#form');
const formSheet = $('#formSheet');
const fTitle = $('#fTitle');
const fDesc = $('#fDesc');
const fValue = $('#fValue');
const saveBtn = $('#saveBtn');
const photoBox = $('#photoBox');
const photoImg = $('#photoImg');
const photoEmpty = $('#photoEmpty');
const photoBusy = $('#photoBusy');
const photoInfo = $('#photoInfo');
const removePhotoBtn = $('#removePhoto');
const tagChips = $('#tagChips');
const tagEntry = $('#tagEntry');
const tagSuggest = $('#tagSuggest');

// On a computer there's no camera to open, so show a single "Choose photo" button.
if (!touchDevice) {
  $('#camBtn').hidden = true;
  $('#photoActions').classList.add('single');
}

let formDirty = false;
// photo: undefined = unchanged, null = remove, { photo, thumb, w, h, ... } = new (Blobs)
let draft = { id: null, photo: undefined, tags: [] };
let previewUrl = null; // object URL created for the preview (the grid's thumbnail URLs are never revoked here)

function setPreview(src, info = '', owned = false) {
  if (previewUrl && previewUrl !== src) URL.revokeObjectURL(previewUrl);
  previewUrl = owned ? src : null;
  photoImg.hidden = !src;
  photoEmpty.hidden = !!src;
  photoBox.classList.toggle('has-photo', !!src);
  removePhotoBtn.hidden = !src;
  $('#camLabel').textContent = src ? 'Retake photo' : 'Take photo';
  $('#libLabel').textContent = src ? 'Replace photo' : 'Choose photo';
  if (src) photoImg.src = src; else photoImg.removeAttribute('src');
  photoInfo.textContent = info;
  photoInfo.hidden = !info;
}

function openForm(item = null, opts = {}) {
  draft = { id: item ? item.id : null, photo: undefined, tags: item ? [...item.tags] : [] };
  $('#formHeading').textContent = item ? 'Edit item' : 'New item';
  fTitle.value = item ? item.title : '';
  fDesc.value = item ? item.description : '';
  fValue.value = item && item.value !== null ? String(item.value) : '';
  fTitle.classList.remove('invalid');
  fValue.parentElement.classList.remove('invalid');
  $('#titleError').hidden = true;
  $('#valueError').hidden = true;
  tagEntry.value = '';
  setPreview(null);
  if (item && item.photoInfo) {
    setPreview(item._thumbUrl, `${item.photoInfo.w} × ${item.photoInfo.h} · ${fmtBytes(item.photoInfo.bytes)}`);
    store.getPhoto(item.id).then((blob) => {
      if (blob && draft.id === item.id && draft.photo === undefined && sheetOpen('formSheet')) {
        setPreview(URL.createObjectURL(blob), photoInfo.textContent, true);
      }
    }).catch(() => {});
  }
  renderTagChips();
  formDirty = false;
  openSheet(formSheet, opts);
  form.querySelector('.sheet-body').scrollTop = 0;
}

$('#addBtn').addEventListener('click', () => openForm());
form.addEventListener('input', () => { formDirty = true; });

async function onPhotoChosen(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // allow choosing the same file again
  if (!file) return;
  photoBusy.hidden = false;
  saveBtn.disabled = true;
  try {
    const p = await preparePhoto(file);
    draft.photo = p;
    formDirty = true;
    const shrunk = p.srcW !== p.w || p.srcH !== p.h;
    setPreview(URL.createObjectURL(p.photo),
      `${p.w} × ${p.h} · ${fmtBytes(p.photo.size)}${shrunk ? ` (from ${p.srcW} × ${p.srcH}, ${fmtBytes(p.srcBytes)})` : ''}`, true);
  } catch (err) {
    toast(err.message || 'Couldn’t use that photo.', true);
  } finally {
    photoBusy.hidden = true;
    saveBtn.disabled = false;
  }
}

$('#camInput').addEventListener('change', onPhotoChosen);
$('#libInput').addEventListener('change', onPhotoChosen);

removePhotoBtn.addEventListener('click', () => {
  draft.photo = null;
  formDirty = true;
  setPreview(null);
});

// Tags ----------------------------------------------------------------------

function renderTagChips() {
  tagChips.innerHTML = draft.tags.map((t, i) =>
    `<span class="tchip">${esc(t)}<button type="button" data-remove="${i}" aria-label="Remove tag ${esc(t)}">×</button></span>`
  ).join('');
  renderSuggestions();
}

function renderSuggestions() {
  const q = normTag(tagEntry.value);
  const pool = allTagCounts().map(([t]) => t).filter((t) => !draft.tags.includes(t));
  const matches = q ? pool.filter((t) => t.includes(q) && t !== q) : pool;
  tagSuggest.innerHTML = matches.slice(0, 12).map((t) =>
    `<button type="button" class="chip" data-suggest="${esc(t)}">${esc(t)}</button>`
  ).join('');
}

function addTag(raw) {
  const t = normTag(raw);
  if (t && !draft.tags.includes(t)) {
    draft.tags.push(t);
    formDirty = true;
  }
  renderTagChips();
}

function commitTagEntry() {
  if (tagEntry.value.trim()) addTag(tagEntry.value);
  tagEntry.value = '';
  renderSuggestions();
}

tagEntry.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && tagEntry.value.trim())) {
    e.preventDefault();
    commitTagEntry();
  } else if (e.key === 'Backspace' && !tagEntry.value && draft.tags.length) {
    draft.tags.pop();
    formDirty = true;
    renderTagChips();
  }
});

// Some phone keyboards don't report the comma key, so also split on input.
tagEntry.addEventListener('input', () => {
  if (tagEntry.value.includes(',')) {
    const parts = tagEntry.value.split(',');
    tagEntry.value = parts.pop();
    parts.forEach(addTag);
  }
  renderSuggestions();
});

tagChips.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove]');
  if (!btn) return;
  draft.tags.splice(Number(btn.dataset.remove), 1);
  formDirty = true;
  renderTagChips();
});

tagSuggest.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-suggest]');
  if (!btn) return;
  addTag(btn.dataset.suggest);
  tagEntry.value = '';
  renderSuggestions();
});

$('#tagBox').addEventListener('click', (e) => {
  if (e.target.id === 'tagBox') tagEntry.focus();
});

// Save ----------------------------------------------------------------------

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  commitTagEntry();

  const title = fTitle.value.trim();
  const titleBad = !title;
  fTitle.classList.toggle('invalid', titleBad);
  $('#titleError').hidden = !titleBad;

  const rawValue = fValue.value.trim();
  const value = cleanValue(rawValue);
  const valueBad = rawValue !== '' && value === null;
  fValue.parentElement.classList.toggle('invalid', valueBad);
  $('#valueError').hidden = !valueBad;

  if (titleBad) return fTitle.focus();
  if (valueBad) return fValue.focus();

  const now = new Date().toISOString();
  const editing = !!draft.id;
  const old = editing ? byId(draft.id) : null;
  if (editing && !old) return toast('That item no longer exists.', true);

  const base = old ? toStored(old) : { id: newId(new Set(state.items.map((i) => i.id))), createdAt: now, photoInfo: null, thumb: null };
  const rec = {
    ...base,
    ...normalizeFields({ ...base, title, description: fDesc.value, value, tags: draft.tags, updatedAt: now }),
    id: base.id,
    photoInfo: base.photoInfo || null,
    thumb: base.thumb || null,
  };

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';
  try {
    let photoArg;
    if (draft.photo === null) {
      rec.photoInfo = null;
      rec.thumb = null;
      photoArg = null;
    } else if (draft.photo) {
      rec.photoInfo = { w: draft.photo.w, h: draft.photo.h, bytes: draft.photo.photo.size };
      rec.thumb = await toBuffer(draft.photo.thumb);
      photoArg = { type: 'image/jpeg', data: await toBuffer(draft.photo.photo) };
    }
    await store.putItem(rec, photoArg);
    const item = hydrate(rec);
    const idx = state.items.findIndex((i) => i.id === item.id);
    if (idx >= 0) {
      dropThumb(state.items[idx]);
      state.items[idx] = item;
    } else {
      state.items.push(item);
    }
    render();
    formDirty = false;
    closeSheet();
    toast(editing ? 'Changes saved' : 'Item added');
    await noteChange();
    requestPersistence();
  } catch (err) {
    const full = err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''));
    toast(full ? 'This device’s storage for the app is full. Make a backup, then free up some space.' : `Couldn’t save: ${err.message}`, true);
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
  }
});

// ---------------------------------------------------------------------------
// Sharing files: the share sheet where supported (iPhone, Android), else a download
// ---------------------------------------------------------------------------
function canShareFile(file) {
  try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); } catch { return false; }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Show a finished file with Share / Save buttons. Sharing must start from a tap, so it isn't automatic. */
function showOutput(container, { blob, name, type, label, onDelivered }) {
  const file = new File([blob], name, { type });
  const shareable = canShareFile(file);
  container.innerHTML = `
    <div class="result">
      <div>${esc(label)} ready: <strong>${esc(name)}</strong> · ${esc(fmtBytes(blob.size))}</div>
      <div class="btn-row">
        ${shareable ? '<button type="button" class="btn primary" data-out="share">Share or save…</button>' : ''}
        <button type="button" class="btn${shareable ? '' : ' primary'}" data-out="download">Download</button>
      </div>
      ${shareable ? '<p class="note small">Share or save opens your phone’s share sheet: Save to Files, AirDrop, Mail, Google Drive and so on.</p>' : ''}
    </div>`;
  container.onclick = async (e) => {
    const btn = e.target.closest('[data-out]');
    if (!btn) return;
    if (btn.dataset.out === 'share') {
      try {
        await navigator.share({ files: [file], title: name });
        if (onDelivered) onDelivered();
      } catch (err) {
        if (err && err.name === 'AbortError') return; // closed the share sheet
        console.warn('Share failed, downloading instead', err);
        downloadBlob(blob, name);
        if (onDelivered) onDelivered();
      }
    } else {
      downloadBlob(blob, name);
      if (onDelivered) onDelivered();
    }
  };
}

function showProgress(container, text, done = 0, total = 0) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  container.onclick = null;
  container.innerHTML = `<div class="result busy"><div>${esc(text)}${total ? ` ${done} of ${total}…` : '…'}</div><div class="progress"><i style="width:${pct}%"></i></div></div>`;
}

function showError(container, message) {
  container.onclick = null;
  container.innerHTML = `<div class="result error"><div>${esc(message)}</div></div>`;
}

// ---------------------------------------------------------------------------
// Export & backup sheet
// ---------------------------------------------------------------------------
const dataSheet = $('#dataSheet');
const dataBody = $('#dataBody');
let busy = false;
let pendingRestore = null;

function openDataSheet() {
  if (!sheetOpen('dataSheet')) {
    renderDataSheet();
    openSheet(dataSheet);
    dataBody.scrollTop = 0;
  }
}

$('#dataBtn').addEventListener('click', openDataSheet);

function radio(name, value, current, label, hint = '') {
  return `<label><input type="radio" name="${name}" value="${value}"${value === current ? ' checked' : ''}><span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;
}

function installHelpHtml() {
  if (isStandalone()) return '<li><span>App</span><span class="ok-text">Installed</span></li>';
  return '<li><span>App</span><span>Running in the browser</span></li>';
}

function installStepsHtml() {
  if (isStandalone()) return '';
  if (isIOS) {
    return `<div class="opt"><span class="opt-label">Install on iPhone or iPad</span>
      <ol class="steps"><li>Open this page in Safari.</li><li>Tap Share ${SHARE_GLYPH} (in some Safari layouts it’s under the ••• button).</li><li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li></ol>
      <p class="note small">The installed app has its own storage, separate from Safari. If you’ve already added items in Safari, create a backup here first, then restore it in the installed app.</p></div>`;
  }
  if (deferredInstall) return '<button type="button" class="btn primary" data-act="install">Install as an app</button>';
  return '<p class="note small">To install: open your browser’s menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</p>';
}

function renderDataSheet() {
  const n = state.items.length;
  const shown = visibleItems().length;
  const filtering = isFiltering() && shown !== n;
  const photoBytes = state.items.reduce((s, it) => s + (it.photoInfo ? it.photoInfo.bytes : 0), 0);
  const withPhoto = state.items.filter((it) => it.photoInfo).length;
  const changes = state.meta.changesSinceBackup || 0;
  const noItems = n === 0 ? ' disabled' : '';

  dataBody.innerHTML = `
    <section class="panel" aria-labelledby="repH">
      <h3 id="repH">Share a report</h3>
      <p class="lede">A document with photos, values and tags, for insurance, a move, or your records.</p>
      <label class="opt"><span class="opt-label">Report title</span>
        <input id="rTitle" class="text-input" maxlength="80" value="${esc(state.meta.reportTitle || 'Home Inventory')}" autocomplete="off"></label>
      ${filtering ? `<div class="opt"><span class="opt-label">Items</span><div class="seg">
        ${radio('rScope', 'all', 'all', `All ${plural(n, 'item')}`)}
        ${radio('rScope', 'view', 'all', `Current view: ${shown}`, esc(filterDescription()))}</div></div>` : ''}
      <div class="opt"><span class="opt-label">Layout</span><div class="seg">
        ${radio('rLayout', 'list', state.meta.reportLayout, 'List', 'about 4 items per page')}
        ${radio('rLayout', 'page', state.meta.reportLayout, 'One per page', 'large photos')}</div></div>
      <div class="btn-row">
        <button type="button" class="btn primary" data-make="pdf"${noItems}>PDF</button>
        <button type="button" class="btn" data-make="docx"${noItems}>Word</button>
        <button type="button" class="btn" data-make="csv"${noItems}>Spreadsheet</button>
      </div>
      <p class="note small">Items appear in the order chosen on the main screen. Spreadsheet is a CSV file without photos, for Excel, Numbers or Google Sheets.</p>
      <div id="reportOut"></div>
    </section>

    <section class="panel" aria-labelledby="bakH">
      <h3 id="bakH">Back up &amp; move</h3>
      <p class="lede">One .json file with every item and photo. It’s how you keep your inventory safe and move it to another phone or computer.</p>
      <ul class="stat-list">
        <li><span>Last backup</span><span>${esc(fmtWhen(state.meta.lastBackupAt))}</span></li>
        <li><span>Changes since then</span><span class="${changes && backupOverdue() ? 'warn-text' : ''}">${changes}</span></li>
      </ul>
      <div class="btn-col">
        <button type="button" class="btn primary" data-act="backup"${noItems}>Create backup file</button>
        <button type="button" class="btn" data-act="restore">Restore or merge a backup…</button>
      </div>
      <div id="backupOut"></div>
      <p class="note small">Save the backup to iCloud Drive or Google Drive, or email it to yourself. To move to another phone, install the app there and choose Restore. Backups from the earlier single-file version (inventory.json) work too.</p>
    </section>

    <section class="panel" aria-labelledby="devH">
      <h3 id="devH">This device</h3>
      <ul class="stat-list">
        <li><span>Items</span><span>${n} (${withPhoto} with photos)</span></li>
        <li><span>Photos take up</span><span>${esc(fmtBytes(photoBytes))}</span></li>
        <li><span>Storage</span><span id="persistState">Checking…</span></li>
        ${installHelpHtml()}
        <li><span>Version</span><span>${APP_VERSION}</span></li>
      </ul>
      ${installStepsHtml()}
    </section>`;

  if (pendingRestore) renderRestoreChoice();
  updatePersistState();
}

async function updatePersistState() {
  const el = $('#persistState');
  if (!el) return;
  let text = 'Kept on this device';
  try {
    if (navigator.storage && navigator.storage.persisted) {
      text = (await navigator.storage.persisted()) ? 'Protected from automatic clean-up' : 'May be cleared if the device runs low on space. Keep backups.';
    }
  } catch { /* ignore */ }
  el.textContent = text;
}

function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* optional */ }
}

dataBody.addEventListener('change', (e) => {
  if (e.target.name === 'rLayout') setMeta('reportLayout', e.target.value);
});

dataBody.addEventListener('input', (e) => {
  if (e.target.id === 'rTitle') state.meta.reportTitle = e.target.value;
});

dataBody.addEventListener('click', (e) => {
  const make = e.target.closest('[data-make]');
  if (make && !make.disabled) return makeReport(make.dataset.make);
  const act = e.target.closest('[data-act]');
  if (!act || act.disabled) return;
  switch (act.dataset.act) {
    case 'backup': return makeBackup();
    case 'restore': return startRestore();
    case 'install': return promptInstall();
    case 'merge': return runRestore('merge');
    case 'replace': return runRestore('replace');
    case 'cancel-restore':
      pendingRestore = null;
      $('#backupOut').innerHTML = '';
      return undefined;
    default: return undefined;
  }
});

// Reports -------------------------------------------------------------------

async function makeReport(kind) {
  if (busy) return;
  const out = $('#reportOut');
  const title = ($('#rTitle').value || '').trim() || 'Home Inventory';
  await setMeta('reportTitle', title);
  const scope = (dataBody.querySelector('input[name="rScope"]:checked') || {}).value || 'all';
  const layout = (dataBody.querySelector('input[name="rLayout"]:checked') || {}).value || 'list';
  const items = scope === 'view' ? visibleItems() : sorted(state.items);
  const filterNote = scope === 'view' ? filterDescription() : '';
  const stem = `${safeFileStem(title)} ${fileDate()}`;

  busy = true;
  dataBody.querySelectorAll('[data-make]').forEach((b) => { b.disabled = true; });
  try {
    const { makePdf, makeDocx, makeCsv } = await import('./reports.js');
    const getPhoto = (id) => store.getPhoto(id);
    let blob, name, type, label;
    if (kind === 'csv') {
      blob = makeCsv(items);
      name = `${stem}.csv`;
      type = 'text/csv';
      label = 'Spreadsheet';
    } else {
      const label0 = kind === 'pdf' ? 'Preparing PDF' : 'Preparing Word document';
      showProgress(out, label0, 0, items.length);
      const onProgress = (d, t) => showProgress(out, label0, d, t);
      if (kind === 'pdf') {
        blob = await makePdf({ items, title, layout, filterNote, getPhoto, onProgress });
        name = `${stem}.pdf`;
        type = 'application/pdf';
        label = 'PDF';
      } else {
        blob = await makeDocx({ items, title, layout, filterNote, getPhoto, onProgress });
        name = `${stem}.docx`;
        type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        label = 'Word document';
      }
    }
    showOutput(out, { blob, name, type, label });
  } catch (err) {
    console.error(err);
    showError(out, `Couldn’t make the file: ${err.message || err}`);
  } finally {
    busy = false;
    dataBody.querySelectorAll('[data-make]').forEach((b) => { b.disabled = state.items.length === 0; });
  }
}

// Backup --------------------------------------------------------------------

async function makeBackup() {
  if (busy) return;
  const out = $('#backupOut');
  if (!out) return;
  if (!state.items.length) return showError(out, 'There’s nothing to back up yet.');
  busy = true;
  pendingRestore = null;
  try {
    const { buildBackup } = await import('./backup.js');
    showProgress(out, 'Packing photos', 0, state.items.length);
    const blob = await buildBackup(state.items.map(toStored), (d, t) => showProgress(out, 'Packing photos', d, t));
    showOutput(out, {
      blob,
      name: `Inventory backup ${fileDate()}.json`,
      type: 'application/json',
      label: 'Backup',
      onDelivered: async () => {
        await setMeta('lastBackupAt', new Date().toISOString());
        await setMeta('changesSinceBackup', 0);
        renderBanners();
        const lis = dataBody.querySelectorAll('#bakH ~ .stat-list li span:last-child');
        if (lis[0]) lis[0].textContent = 'Today';
        if (lis[1]) { lis[1].textContent = '0'; lis[1].className = ''; }
      },
    });
  } catch (err) {
    console.error(err);
    showError(out, `Couldn’t create the backup: ${err.message || err}`);
  } finally {
    busy = false;
  }
}

// Restore -------------------------------------------------------------------

const restoreInput = $('#restoreInput');

function startRestore() {
  if (busy) return;
  restoreInput.click(); // must run straight from the tap, or iOS ignores it
}

restoreInput.addEventListener('change', async () => {
  const file = restoreInput.files && restoreInput.files[0];
  restoreInput.value = '';
  if (!file) return;
  openDataSheet();
  const out = $('#backupOut');
  try {
    const { readBackupFile } = await import('./backup.js');
    showProgress(out, 'Reading backup');
    pendingRestore = await readBackupFile(file);
    renderRestoreChoice();
    out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (err) {
    pendingRestore = null;
    showError(out, err.message || String(err));
  }
});

function renderRestoreChoice() {
  const out = $('#backupOut');
  const b = pendingRestore;
  if (!out || !b) return;
  const ids = new Set(b.items.map((x) => (x.id !== undefined && x.id !== null ? String(x.id) : '')));
  const wouldRemove = state.items.filter((it) => !ids.has(it.id)).length;
  out.onclick = null;
  out.innerHTML = `
    <div class="result">
      <div><strong>${esc(b.name)}</strong><br>${plural(b.items.length, 'item')}, ${b.withPhoto} with photos${b.exportedAt ? ` · backed up ${esc(fmtDate(b.exportedAt))}` : ''}</div>
      ${b.photoPaths ? `<div class="warn-text">${plural(b.photoPaths, 'item')} in this file ${b.photoPaths === 1 ? 'points' : 'point'} to photos stored by the old server version, so those photos can’t come along. The item details will.</div>` : ''}
      <div class="btn-col">
        <button type="button" class="btn primary" data-act="merge">Merge into this device</button>
        ${state.items.length ? `<button type="button" class="btn danger" data-act="replace" data-remove-count="${wouldRemove}">Replace everything on this device</button>` : ''}
        <button type="button" class="btn ghost" data-act="cancel-restore">Cancel</button>
      </div>
      <p class="note small">${state.items.length
        ? `<strong>Merge</strong> adds items you don’t have here and updates ones that were changed more recently in the backup. <strong>Replace</strong> makes this device match the backup exactly${wouldRemove ? `, deleting ${plural(wouldRemove, 'item')} that aren’t in it` : ''}.`
        : 'This device is empty, so everything in the backup will be added.'}
        Photos larger than 1024 × 768 are shrunk as they come in.</p>
    </div>`;
}

async function runRestore(mode) {
  const b = pendingRestore;
  if (!b || busy) return;
  if (mode === 'replace') {
    const removing = state.items.filter((it) => !new Set(b.items.map((x) => String(x.id))).has(it.id)).length;
    const msg = removing
      ? `Replace everything? ${plural(removing, 'item')} on this device that aren’t in the backup will be deleted. This can’t be undone.`
      : 'Replace everything on this device with the backup? Items here will be overwritten by the backup’s versions.';
    if (!confirm(msg)) return;
  }
  const out = $('#backupOut');
  busy = true;
  try {
    const { importBackup } = await import('./backup.js');
    showProgress(out, 'Restoring', 0, b.items.length);
    const stats = await importBackup(b, mode, state.items.map(toStored), (d, t) => showProgress(out, 'Restoring', d, t));
    pendingRestore = null;
    await loadItems();
    clearFilters();
    if (mode === 'replace') {
      await setMeta('changesSinceBackup', 0);
      if (b.exportedAt) await setMeta('lastBackupAt', b.exportedAt);
    } else if (stats.added + stats.updated) {
      await noteChange(stats.added + stats.updated);
    }
    renderBanners();
    requestPersistence();
    renderDataSheet();
    const parts = [`${stats.added} added`, `${stats.updated} updated`];
    if (stats.unchanged) parts.push(`${stats.unchanged} already up to date`);
    if (stats.removed) parts.push(`${stats.removed} removed`);
    const warn = [];
    if (stats.photosMissing) warn.push(`${plural(stats.photosMissing, 'photo')} couldn’t be brought over (stored by the old server version).`);
    if (stats.photoErrors) warn.push(`${plural(stats.photoErrors, 'photo')} couldn’t be read and ${stats.photoErrors === 1 ? 'was' : 'were'} skipped.`);
    const done = $('#backupOut');
    done.onclick = null;
    done.innerHTML = `<div class="result"><div><strong>Restore finished.</strong> ${esc(parts.join(', '))}.</div>${warn.length ? `<div class="warn-text">${esc(warn.join(' '))}</div>` : ''}</div>`;
    toast('Restore finished');
  } catch (err) {
    console.error(err);
    await loadItems().catch(() => {});
    render();
    showError(out, `Restore stopped: ${err.message || err}. Items restored before the problem were kept.`);
  } finally {
    busy = false;
  }
}

// ---------------------------------------------------------------------------
// Service worker: offline support and updates
// ---------------------------------------------------------------------------
function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  let reloading = false;
  let updateRequested = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested && !reloading) {
      reloading = true;
      location.reload();
    }
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const offer = () => {
      if (!reg.waiting || !navigator.serviceWorker.controller) return;
      $('#updateBanner').hidden = false;
      $('#updateBtn').onclick = () => {
        if (formDirty && !confirm('You have an unsaved item open. Update anyway and lose it?')) return;
        updateRequested = true;
        reg.waiting.postMessage('skipWaiting');
      };
    };
    offer();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(); });
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) reg.update().catch(() => {});
    });
  }).catch((err) => console.warn('Service worker registration failed', err));
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function init() {
  render();
  setupServiceWorker();
  try {
    await store.open();
    for (const k of Object.keys(state.meta)) {
      const v = await store.getMeta(k);
      if (v !== undefined) state.meta[k] = v;
    }
    await loadItems();
    if (state.items.length) requestPersistence();
  } catch (err) {
    console.error(err);
    state.storageOk = false;
    const b = $('#storageBanner');
    b.innerHTML = `<span>${esc(err.message || 'On-device storage is unavailable.')}</span>`;
    b.hidden = false;
  }
  state.loaded = true;
  render();
  renderBanners();
}

init();
