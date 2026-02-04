import { fetchBytes } from '../internal/fetch-bytes.js';

const textDecoder = new TextDecoder('utf-8');

const readVint = (b, o, mask) => {
  if (o >= b.length) return null;
  const first = b[o];
  let len = 0;
  for (let i = 0; i < 8; i++) {
    if (first & (1 << (7 - i))) { len = i + 1; break; }
  }
  if (!len || o + len > b.length) return null;

  let val = 0;
  if (mask) {
    val = first & ((1 << (8 - len)) - 1);
  } else {
    val = first;
  }
  for (let i = 1; i < len; i++) val = (val << 8) | b[o + i];

  // Unknown size for masked (size) vints: all 1s after masking
  let unknown = false;
  if (mask) {
    const allOnes = (len === 1)
      ? (val === 0x7f)
      : (val === ((1 << (7 * len)) - 1)); // not perfect for len>1, but good enough for our bounded files
    unknown = allOnes;
  }
  return { len, val, unknown };
};

const ID_ATTACHMENTS = 0x1941A469;
const ID_SEGMENT = 0x18538067;
const ID_ATTACHED_FILE = 0x61A7;
const ID_FILE_NAME = 0x466E;
const ID_FILE_MIME = 0x4660;
const ID_FILE_DATA = 0x465C;

const bytesToString = (b) => {
  try { return textDecoder.decode(b); } catch { return ''; }
};

const hasAscii = (b, s) => {
  const pat = new TextEncoder().encode(s);
  for (let i = 0; i + pat.length <= b.length; i++) {
    let ok = true;
    for (let j = 0; j < pat.length; j++) {
      if (b[i + j] !== pat[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
};

const extractFirstJPEGStream = (b, minBytes = 2048) => {
  for (let i = 0; i + 3 < b.length; i++) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8) continue; // SOI

    for (let j = i + 2; j + 1 < b.length; j++) {
      if (b[j] === 0xff && b[j + 1] === 0xd9) { // EOI
        const end = j + 2;
        const len = end - i;
        if (len >= minBytes) return b.subarray(i, end);
        i = end - 1; // continue scanning after this tiny blob
        break;
      }
    }
  }
  return null;
};

function parseElements(b, start, end, onElement) {
  let p = start;
  while (p < end) {
    const idV = readVint(b, p, false);
    if (!idV) return;
    p += idV.len;

    const sizeV = readVint(b, p, true);
    if (!sizeV) return;
    p += sizeV.len;

    const dataStart = p;
    let dataEnd = sizeV.unknown ? end : (p + sizeV.val);
    if (dataEnd > end) dataEnd = end;

    onElement(idV.val, dataStart, dataEnd);
    p = dataEnd;
  }
}

function looksLikeCoverName(name) {
  const n = (name || '').toLowerCase();
  return n.includes('cover') || n.includes('front') || n.includes('folder') || n.includes('art');
}

export async function extractEmbeddedArtworkMKV(url, opts) {
  const { fetch, timeoutMs, maxBytes, preferPicture, signal } = opts || {};

  const b = await fetchBytes(url, { fetch, timeoutMs, maxBytes, signal });
  if (b.length < 32) throw new Error('MKV too small');

  const out = [];

  const parseAttachedFile = (start, end) => {
    let fileName = '';
    let mime = '';
    let fileData = null;

    parseElements(b, start, end, (id, ds, de) => {
      if (id === ID_FILE_NAME) fileName = bytesToString(b.subarray(ds, de));
      else if (id === ID_FILE_MIME) mime = bytesToString(b.subarray(ds, de));
      else if (id === ID_FILE_DATA) fileData = b.subarray(ds, de);
    });

    if (!fileData || fileData.length === 0) return;
    if (!mime) {
      // sniff
      if (fileData[0] === 0xff && fileData[1] === 0xd8) mime = 'image/jpeg';
      else if (fileData[0] === 0x89 && fileData[1] === 0x50 && fileData[2] === 0x4e && fileData[3] === 0x47) mime = 'image/png';
      else if (fileData[0] === 0x52 && fileData[1] === 0x49 && fileData[2] === 0x46 && fileData[3] === 0x46) mime = 'image/webp';
      else mime = 'application/octet-stream';
    }
    if (!mime.startsWith('image/')) return;

    const kind = looksLikeCoverName(fileName) ? 'front' : 'other';
    out.push({ bytes: fileData, mime, kind, container: 'mka', fileName });
  };

  const parseAttachments = (start, end) => {
    parseElements(b, start, end, (id, ds, de) => {
      if (id === ID_ATTACHED_FILE) parseAttachedFile(ds, de);
    });
  };

  const parseSegment = (start, end) => {
    parseElements(b, start, end, (id, ds, de) => {
      if (id === ID_ATTACHMENTS) parseAttachments(ds, de);
    });
  };

  // Attachments are typically within the Segment.
  parseElements(b, 0, b.length, (id, ds, de) => {
    if (id === ID_SEGMENT) parseSegment(ds, de);
    if (id === ID_ATTACHMENTS) parseAttachments(ds, de); // fallback for unusual layouts
  });

  // Fallback: some MKV files store cover art as a video track (commonly V_MJPEG).
  if (out.length === 0) {
    if (hasAscii(b, 'V_MJPEG')) {
      const jpg = extractFirstJPEGStream(b, 4096);
      if (jpg) out.push({ bytes: jpg, mime: 'image/jpeg', kind: 'front', container: 'mka' });
    }
  }

  if (out.length === 0) throw new Error('No MKV artwork found (no attachments, no detectable cover stream)');

  if (preferPicture === 'front') {
    const front = out.filter((x) => x.kind === 'front');
    return (front.length ? front : out);
  }
  return out;
}
