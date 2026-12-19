# Inventory (installable web app)

Photograph and catalogue the things you own: title, description, photo, approximate value, and tags. It installs on an iPhone or Android phone like an app, works offline, and keeps everything on the device. You share it two ways:

- **Reports:** a **PDF** or **Word** document with photos, values, tags and a summary by tag, plus a **CSV** spreadsheet. Use these for insurance, a move, or your records.
- **Backup file:** a single `.json` file with every item and photo. Use it to keep your inventory safe and to move it between phones and computers.

Photos are shrunk on the phone as you take them, to fit **1024 × 768** (or 768 × 1024 for portrait shots). Each one is typically 80–180 KB, so 300 items come to about 30–50 MB.

## 1. Put it online (one time)

An installable web app must be served over **HTTPS**. Any static web host works, because there's no server code. The app's code becomes public, but your inventory never leaves your phone.

**GitHub Pages (free):**

1. Create a new **public** repository on GitHub, e.g. `inventory`. On a free GitHub account, Pages needs a public repo.
2. Upload the *contents* of this folder, so `index.html` sits at the top level of the repo.
3. In the repo, go to **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, then select `main` and `/ (root)`, and press **Save**.
4. After a minute or so, the app is live at `https://<your-username>.github.io/inventory/`.

Netlify, Cloudflare Pages and Azure Static Web Apps also work: upload the folder as a static site.

## 2. Install it

**iPhone / iPad:** open the address in **Safari**. Tap **Share** (in some Safari layouts it's under the **•••** button), then **Add to Home Screen**, then **Add**.

> Install first, then add items. On iOS, the Home Screen app has its own storage, separate from Safari's. Items you add in a Safari tab won't appear in the installed app. If that happens, use **Export & backup → Create backup file** in Safari, then **Restore** in the installed app.

**Android:** open the address in Chrome and tap **Install** on the banner, or use **⋮ → Install app**.

### Why the camera didn't work on the iPhone before

The old single-file version opened as a local file. iOS previews local HTML files instead of running them as web pages, so its photo buttons couldn't reach the camera. Served from a real `https://` address, both buttons work:

- **Take photo** opens the rear camera directly.
- **Choose photo** opens the photo library.

## Using it

- **Add item:** take or choose a photo, then fill in the details. Under the photo you'll see what was stored, e.g. `1024 × 768 · 142 KB (from 4032 × 3024, 3.1 MB)`.
- **Search** matches the title, description and tags. Start a word with `#` to search tags only, e.g. `#kitchen`.
- **Tag chips** filter the list. Select several to narrow it further.
- Tap an item to see it, then **Edit** or **Delete**.

## Export & backup (top-right button)

**Share a report**

- **PDF** or **Word**: choose the **List** layout (about 4 items per page) or **One per page** (large photos). Both start with totals by tag.
- **Spreadsheet**: a CSV without photos.
- If a search or tag filter is active, you can export just the current view.
- When the file is ready, **Share or save…** opens the phone's share sheet: Save to Files, AirDrop, Mail, Google Drive, and so on.

**Back up & move**

- **Create backup file** makes `Inventory backup YYYY-MM-DD.json`. Save it somewhere off the phone, such as iCloud Drive, Google Drive or email.
- The app reminds you when a backup is due: after 5 items with no backup yet, or after 10 changes or 14 days since the last one.
- **Restore or merge a backup…** gives you two choices:
  - **Merge** adds items you don't have and updates the ones that were edited more recently in the file.
  - **Replace** makes this device match the file exactly.
- **Moving to a new phone:** install the app there, then **Restore** your latest backup.
- **From the old versions:**
  - The single-file version's `inventory.json` restores directly.
  - For the server version, run `node tools/convert-server-data.mjs path/to/old/data`. It writes a backup file with the photos included, which you then restore.
  - Oversized photos are shrunk as they come in.

### Keep a backup

Your inventory lives only in the app's storage on the device. Deleting the Home Screen app, or clearing Safari's website data, deletes the inventory. Restoring a backup is the only way to get it back.

### Backup file format

The backup is plain, readable JSON. The readable fields come first in each item, and the photo is a long data URL at the end:

```json
{
  "format": "home-inventory-backup",
  "version": 2,
  "exportedAt": "2026-12-19T14:22:49.506Z",
  "currency": "USD",
  "itemCount": 1,
  "totalValue": 420,
  "items": [
    {
      "id": "bdde7d3e",
      "title": "Le Creuset Dutch oven",
      "description": "Flame orange, 5.5 qt.",
      "value": 420,
      "tags": ["kitchen", "cookware"],
      "createdAt": "2026-12-19T14:22:42.252Z",
      "updatedAt": "2026-12-19T14:22:42.252Z",
      "photo": "data:image/jpeg;base64,/9j/4AAQ..."
    }
  ]
}
```

- Items added by hand only need a `"title"`.
- Extra fields, such as `"location": "garage"`, are kept through edits and backups. The app doesn't display them.

## Updating the app

1. Edit the files.
2. Bump `VERSION` in `sw.js` and `APP_VERSION` in `js/app.js`.
3. Upload the changed files.

Installed copies show **"A new version of the app is ready — Update now"** the next time they open. Updates never touch the stored inventory.

## Trying it locally

```bash
python3 -m http.server 8000      # then open http://localhost:8000
```

`localhost` counts as secure, so offline mode works on your computer. A phone on your Wi-Fi visiting `http://192.168.x.x:8000` can use the app, but can't install it or work offline, because that needs HTTPS.

## Settings

| What | Where |
|---|---|
| Stored photo size (1024 × 768) and JPEG quality | `PHOTO_LONG`, `PHOTO_SHORT`, `PHOTO_QUALITY` in `js/images.js` |
| Photo size inside reports | `LIST_PHOTO_PX`, `PAGE_PHOTO_PX` in `js/reports.js` |
| Currency (USD) | `CURRENCY` in `js/model.js` |

## Limits

- **One photo per item.**
- **PDF text uses the PDF format's built-in fonts.** They cover English and Western European characters only. Other scripts, such as Persian or Chinese, appear as `?` in the PDF. Use the **Word** export for those; it handles any language.
- **Very large inventories:** a backup of several hundred items is tens of MB, so restoring one is slower on an older phone. It still works.

## Files

```
index.html              page markup
styles.css              styles (light + dark mode)
manifest.webmanifest    install info: name, icons, colours
sw.js                   service worker: offline support and updates
js/app.js               screens, camera / photo inputs, export & backup sheet
js/db.js                on-device storage (IndexedDB): items, photos, settings
js/images.js            photo shrinking (fits 1024 × 768, fixes rotation) and thumbnails
js/model.js             item fields, tags, money formatting
js/backup.js            backup file: create, read, merge / replace
js/reports.js           PDF (jsPDF), Word (.docx) and CSV reports
js/zip.js               small zip writer used to build .docx files
vendor/jspdf.umd.min.js jsPDF 4.2.1 (MIT licence), bundled so PDFs work offline
icons/                  app icons, including the iPhone Home Screen icon
tools/convert-server-data.mjs  converts the old server version's data folder
```
