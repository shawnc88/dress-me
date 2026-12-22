/**
 * Phones write where and when a photo was taken into the file itself. These
 * helpers drop that before a picture is stored or served, and keep only what
 * is needed to draw it: the pixels, the colour profile, and which way is up.
 * A file we cannot read is returned untouched (browsers cannot draw it either).
 */

/** The EXIF orientation (1-8) inside a TIFF block, or 1. */
function orientationOf(tiff: Buffer): number {
  if (tiff.length < 14) return 1;
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (u16(at) === 0x0112) {
      const v = u16(at + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** An EXIF block that says which way is up and nothing else. */
function orientationExif(orientation: number): Buffer {
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010000000000000000', 'hex');
  tiff.writeUInt16BE(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

function cleanJpeg(src: Buffer): Buffer {
  const kept: Buffer[] = [];
  let orientation = 1;
  let at = 2;
  while (at + 4 <= src.length) {
    if (src[at] !== 0xff) return src;
    const marker = src[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    const end = at + 2 + src.readUInt16BE(at + 2);
    if (end > src.length) return src;
    if (marker === 0xda) {
      // Pixels run to the end-of-image marker. Phones append further pictures
      // after it, each with its own location block, so nothing past it is kept.
      const eoi = src.indexOf(Buffer.from([0xff, 0xd9]), end);
      kept.push(src.subarray(at, eoi < 0 ? src.length : eoi + 2));
      const up = orientation === 1 ? [] : [orientationExif(orientation)];
      return Buffer.concat([src.subarray(0, 2), ...up, ...kept]);
    }
    const body = src.subarray(at + 4, end);
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xe1 && body.toString('latin1', 0, 6) === 'Exif\0\0') orientation = orientationOf(body.subarray(6));
    const isColour = marker === 0xe2 && body.toString('latin1', 0, 11) === 'ICC_PROFILE';
    if ((!isApp && marker !== 0xfe) || marker === 0xe0 || marker === 0xee || isColour) kept.push(src.subarray(at, end));
    at = end;
  }
  return src;
}

function cleanPng(src: Buffer): Buffer {
  const drop = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const kept: Buffer[] = [src.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= src.length) {
    const end = at + 12 + src.readUInt32BE(at);
    if (end > src.length) return src;
    const type = src.toString('latin1', at + 4, at + 8);
    if (!drop.has(type)) kept.push(src.subarray(at, end));
    if (type === 'IEND') return Buffer.concat(kept);
    at = end;
  }
  return src;
}

function cleanWebp(src: Buffer): Buffer {
  const kept: Buffer[] = [];
  let at = 12;
  while (at + 8 <= src.length) {
    const size = src.readUInt32LE(at + 4);
    const end = Math.min(src.length, at + 8 + size + (size % 2));
    const type = src.toString('latin1', at, at + 4);
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(src.subarray(at, end));
      if (type === 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0c; // "has EXIF / has XMP"
      kept.push(chunk);
    }
    at = end;
  }
  const body = Buffer.concat(kept);
  const head = Buffer.from(src.subarray(0, 12));
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}

export function stripPhotoMetadata(src: Buffer): Buffer {
  try {
    if (src.length > 4 && src[0] === 0xff && src[1] === 0xd8) return cleanJpeg(src);
    if (src.length > 8 && src.toString('latin1', 1, 4) === 'PNG') return cleanPng(src);
    if (src.length > 12 && src.toString('latin1', 0, 4) === 'RIFF' && src.toString('latin1', 8, 12) === 'WEBP') return cleanWebp(src);
  } catch {
    // Unreadable structure: leave the bytes alone.
  }
  return src;
}

/** The same, for the `data:image/...;base64,...` form pictures are stored in. */
export function stripDataUrlMetadata(value: string): string {
  const comma = value.indexOf(',');
  if (!value.startsWith('data:image/') || comma < 0 || !value.slice(0, comma).endsWith(';base64')) return value;
  const src = Buffer.from(value.slice(comma + 1), 'base64');
  const out = stripPhotoMetadata(src);
  return out === src ? value : value.slice(0, comma + 1) + out.toString('base64');
}
