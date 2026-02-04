import { fetchBytes } from '../internal/fetch-bytes.js';

const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const synchsafe32 = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

const bytesToAscii = (b, o, n) => String.fromCharCode.apply(null, b.subarray(o, o + n));

const findTerminator = (b, start, encoding) => {
  if (encoding === 0 || encoding === 3) {
    for (let i = start; i < b.length; i++) if (b[i] === 0x00) return i;
    return -1;
  }
  // UTF-16/UTF-16BE: 0x00 0x00
  for (let i = start; i + 1 < b.length; i++) if (b[i] === 0x00 && b[i + 1] === 0x00) return i;
  return -1;
};

const mimeFromPICFormat = (fmt3) => {
  const f = (fmt3 || '').toUpperCase();
  if (f === 'JPG' || f === 'JPEG') return 'image/jpeg';
  if (f === 'PNG') return 'image/png';
  if (f === 'WEB') return 'image/webp';
  return 'application/octet-stream';
};

const kindFromPictureType = (pt) => (pt === 3 ? 'front' : 'other');

function parseAPIC(frameBytes) {
  // [enc][mime\0][picType][desc\0][data...]
  if (frameBytes.length < 4) return null;
  const enc = frameBytes[0];
  let p = 1;
  const mimeEnd = frameBytes.indexOf(0x00, p);
  if (mimeEnd < 0) return null;
  const mime = bytesToAscii(frameBytes, p, mimeEnd - p);
  p = mimeEnd + 1;
  if (p >= frameBytes.length) return null;
  const picType = frameBytes[p++];

  const descEnd = findTerminator(frameBytes, p, enc);
  if (descEnd < 0) return null;
  p = (enc === 0 || enc === 3) ? (descEnd + 1) : (descEnd + 2);
  if (p >= frameBytes.length) return null;

  if (mime === '-->') return null; // URL-based APIC, not embedded data
  const bytes = frameBytes.subarray(p);
  return { bytes, mime, kind: kindFromPictureType(picType) };
}

function parsePIC(frameBytes) {
  // [enc][fmt3][picType][desc\0][data...]
  if (frameBytes.length < 6) return null;
  const enc = frameBytes[0];
  const fmt3 = bytesToAscii(frameBytes, 1, 3);
  let p = 4;
  const picType = frameBytes[p++];
  const descEnd = findTerminator(frameBytes, p, enc);
  if (descEnd < 0) return null;
  p = (enc === 0 || enc === 3) ? (descEnd + 1) : (descEnd + 2);
  if (p >= frameBytes.length) return null;
  const mime = mimeFromPICFormat(fmt3);
  const bytes = frameBytes.subarray(p);
  return { bytes, mime, kind: kindFromPictureType(picType) };
}

export async function extractEmbeddedArtworkMP3(url, opts) {
  const { fetch, timeoutMs, maxBytes, preferPicture, signal } = opts || {};

  // Some servers ignore Range and return 200 with the full file; allow truncation for our header reads.
  const head = await fetchBytes(url, { fetch, timeoutMs, maxBytes: 64, allowTruncate: true, signal, range: { start: 0, end: 9 } });
  if (head.length < 10) throw new Error('MP3 too small');
  if (bytesToAscii(head, 0, 3) !== 'ID3') throw new Error('No ID3v2 tag found');

  const verMajor = head[3];
  const flags = head[5];
  const tagSize = synchsafe32(head, 6);
  const total = 10 + tagSize;
  if (total > maxBytes) throw new Error(`ID3 tag size (${total}) exceeds maxBytes (${maxBytes})`);

  const tag = await fetchBytes(url, { fetch, timeoutMs, maxBytes: total, allowTruncate: true, signal, range: { start: 0, end: total - 1 } });
  if (tag.length < total) throw new Error(`Unable to fetch full ID3 tag (${tag.length}/${total} bytes)`);
  let p = 10;

  // Extended header (best-effort skip)
  if (flags & 0x40) {
    if (verMajor === 3) {
      const extSize = u32be(tag, p);
      p += 4 + extSize;
    } else if (verMajor === 4) {
      const extSize = synchsafe32(tag, p);
      p += extSize;
    } else {
      throw new Error(`Unsupported ID3 version: 2.${verMajor}`);
    }
  }

  const out = [];
  while (p + 6 < tag.length) {
    // Padding
    if (tag[p] === 0x00) break;

    if (verMajor === 2) {
      const id = bytesToAscii(tag, p, 3);
      const size = ((tag[p + 3] << 16) | (tag[p + 4] << 8) | tag[p + 5]) >>> 0;
      p += 6;
      if (!id.trim() || size === 0 || p + size > tag.length) break;
      const frame = tag.subarray(p, p + size);
      p += size;
      if (id === 'PIC') {
        const pic = parsePIC(frame);
        if (pic) out.push({ ...pic, container: 'mp3' });
      }
      continue;
    }

    // v2.3/v2.4: 10-byte frame header
    if (p + 10 > tag.length) break;
    const id = bytesToAscii(tag, p, 4);
    const size = (verMajor === 4) ? synchsafe32(tag, p + 4) : u32be(tag, p + 4);
    p += 10;
    if (!id.trim() || size === 0 || p + size > tag.length) break;
    const frame = tag.subarray(p, p + size);
    p += size;

    if (id === 'APIC') {
      const pic = parseAPIC(frame);
      if (pic) out.push({ ...pic, container: 'mp3' });
    }
  }

  if (out.length === 0) throw new Error('No embedded pictures found in ID3 tag');

  if (preferPicture === 'front') {
    const front = out.filter((x) => x.kind === 'front');
    return (front.length ? front : out);
  }
  return out;
}
