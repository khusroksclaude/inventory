// Photo handling: decode, shrink to fit 1024 x 768 (or 768 x 1024 for portrait), JPEG-encode.

export const PHOTO_LONG = 1024;      // longest side of a stored photo
export const PHOTO_SHORT = 768;      // shortest side of a stored photo
export const PHOTO_QUALITY = 0.75;   // JPEG quality for stored photos (~80–180 KB each)
export const THUMB_MAX = 360;        // longest side of the grid thumbnail
export const THUMB_QUALITY = 0.7;
// A JPEG already inside the size limits is kept as-is (no second round of compression) unless bigger than this.
const KEEP_IF_UNDER_BYTES = 350 * 1024;

/**
 * Decode a Blob/File into something drawable, honouring the EXIF rotation from phone cameras.
 * <img> comes first: iOS Safari (13.4+) and Chrome both apply EXIF rotation to it reliably,
 * while createImageBitmap's handling of rotation has varied between Safari versions.
 */
export async function decode(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    if (img.naturalWidth && img.naturalHeight) return img;
  } catch { /* try createImageBitmap below */ } finally {
    URL.revokeObjectURL(url);
  }
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch { /* fall through */ }
  }
  throw new Error('Couldn’t read that image. Try a JPEG or PNG photo.');
}

const dims = (src) => ({ w: src.naturalWidth || src.width, h: src.naturalHeight || src.height });

/** Size that fits inside long x short, keeping the orientation of the original. Never enlarges. */
export function fitSize(w, h, long = PHOTO_LONG, short = PHOTO_SHORT) {
  const landscape = w >= h;
  const maxW = landscape ? long : short;
  const maxH = landscape ? short : long;
  const scale = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Draw src at w x h. Large reductions are done in halving steps, which looks much
 * better than one big jump (Safari in particular ignores imageSmoothingQuality).
 */
function drawScaled(src, w, h) {
  let cur = src;
  let { w: cw, h: ch } = dims(src);
  while (cw / 2 >= w && ch / 2 >= h) {
    const nw = Math.round(cw / 2);
    const nh = Math.round(ch / 2);
    const step = canvasOf(nw, nh);
    const sctx = step.getContext('2d');
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(cur, 0, 0, nw, nh);
    if (cur !== src && cur.width) { cur.width = 0; cur.height = 0; } // free the intermediate canvas
    cur = step;
    cw = nw;
    ch = nh;
  }
  const out = canvasOf(w, h);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff'; // flatten transparent PNGs onto white
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, w, h);
  if (cur !== src && cur.width) { cur.width = 0; cur.height = 0; }
  return out;
}

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Couldn’t compress the photo.'))), 'image/jpeg', quality);
  });
}

function release(src) {
  if (src && typeof src.close === 'function') src.close();
}

/**
 * Turn any photo (camera shot, library pick, imported data) into the stored form:
 *   { photo: Blob (JPEG, fits 1024x768), w, h, thumb: Blob (JPEG, <= 360px) }
 * A JPEG that is already small enough is kept byte-for-byte to avoid recompressing it again.
 */
export async function preparePhoto(blob) {
  const src = await decode(blob);
  try {
    const { w: sw, h: sh } = dims(src);
    const target = fitSize(sw, sh);
    let photo;
    const alreadyFine = blob.type === 'image/jpeg' && target.w === sw && target.h === sh && blob.size <= KEEP_IF_UNDER_BYTES;
    if (alreadyFine) {
      photo = blob;
    } else {
      const c = drawScaled(src, target.w, target.h);
      photo = await toJpeg(c, PHOTO_QUALITY);
      c.width = 0;
      c.height = 0;
    }
    const t = fitSize(sw, sh, THUMB_MAX, THUMB_MAX);
    const tc = drawScaled(src, t.w, t.h);
    const thumb = await toJpeg(tc, THUMB_QUALITY);
    tc.width = 0;
    tc.height = 0;
    return { photo, w: target.w, h: target.h, thumb, srcW: sw, srcH: sh, srcBytes: blob.size };
  } finally {
    release(src);
  }
}

/** A smaller JPEG copy for reports (keeps PDF / Word files a sensible size). */
export async function scaledJpeg(blob, maxLong, quality = 0.72) {
  const src = await decode(blob);
  try {
    const { w: sw, h: sh } = dims(src);
    const t = fitSize(sw, sh, maxLong, maxLong);
    if (t.w === sw && t.h === sh && blob.type === 'image/jpeg') return { blob, w: sw, h: sh };
    const c = drawScaled(src, t.w, t.h);
    const out = await toJpeg(c, quality);
    c.width = 0;
    c.height = 0;
    return { blob: out, w: t.w, h: t.h };
  } finally {
    release(src);
  }
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('Couldn’t read the photo.'));
    r.readAsDataURL(blob);
  });
}

/** data:image/...;base64,... → Blob. Returns null for anything that isn't an image data URL. */
export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(dataUrl.slice(0, 80));
  if (!m) return null;
  const bin = atob(dataUrl.slice(m[0].length));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1].toLowerCase() });
}

export const fmtBytes = (n) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
