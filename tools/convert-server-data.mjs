#!/usr/bin/env node
// Turn the earlier server version's data folder (items.json + photos/) into a backup file
// that the app can restore, photos included.
//
//   node tools/convert-server-data.mjs <path to old data folder> [output file]
//   node tools/convert-server-data.mjs ../inventory-app/data
//
// Then open the app on your phone → Export & backup → Restore, and pick the file this writes.
// Photos are shrunk to 1024 x 768 by the app as they come in.

import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || 'data');
const outFile = path.resolve(process.argv[3] || 'inventory-backup-from-server.json');
const itemsFile = path.join(dir, 'items.json');

if (!fs.existsSync(itemsFile)) {
  console.error(`No items.json in ${dir}. Pass the old app's data folder, e.g. ../inventory-app/data`);
  process.exit(1);
}

const items = JSON.parse(fs.readFileSync(itemsFile, 'utf8'));
if (!Array.isArray(items)) {
  console.error('items.json should contain a JSON array.');
  process.exit(1);
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
let withPhoto = 0;
let missing = 0;

const out = items.filter((it) => it && typeof it === 'object').map((it) => {
  const { thumb, photo, ...rest } = it; // the app makes its own thumbnails
  let data = null;
  if (typeof photo === 'string' && photo) {
    const file = path.join(dir, photo);
    const mime = MIME[path.extname(file).toLowerCase()];
    if (mime && fs.existsSync(file)) {
      data = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      withPhoto++;
    } else {
      missing++;
    }
  }
  return { ...rest, photo: data };
});

const backup = {
  format: 'home-inventory-backup',
  version: 2,
  exportedAt: new Date().toISOString(),
  currency: 'USD',
  itemCount: out.length,
  items: out,
};

fs.writeFileSync(outFile, JSON.stringify(backup, null, 2) + '\n');
const mb = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1);
console.log(`Wrote ${outFile}`);
console.log(`  ${out.length} items, ${withPhoto} with photos (${mb} MB)${missing ? `, ${missing} photo file(s) not found` : ''}`);
