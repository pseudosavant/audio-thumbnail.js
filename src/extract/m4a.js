import { fetchBytes } from '../internal/fetch-bytes.js';

const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const u64be = (b, o) => {
  const hi = u32be(b, o);
  const lo = u32be(b, o + 4);
  // up to ~9PB safely in Number; plenty for our use.
  return hi * 2 ** 32 + lo;
};

const bytesToAscii = (b, o, n) => String.fromCharCode.apply(null, b.subarray(o, o + n));

function *iterBoxes(b, start, end) {
  let p = start;
  while (p + 8 <= end) {
    let size = u32be(b, p);
    const type = bytesToAscii(b, p + 4, 4);
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = u64be(b, p + 8);
      header = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (!size || size < header) break;
    const boxStart = p;
    const boxEnd = Math.min(end, p + size);
    const dataStart = p + header;
    yield { type, start: boxStart, end: boxEnd, header, dataStart };
    p = boxEnd;
  }
}

function findChildBox(b, parent, type) {
  for (const box of iterBoxes(b, parent.dataStart, parent.end)) {
    if (box.type === type) return box;
  }
  return null;
}

function findPath(b, root, types) {
  let cur = root;
  for (const t of types) {
    const next = findChildBox(b, cur, t);
    if (!next) return null;
    cur = next;
  }
  return cur;
}

function extractCovrFromIlst(b, ilstBox) {
  // ilst children are item boxes keyed by fourcc (e.g. 'covr').
  for (const item of iterBoxes(b, ilstBox.dataStart, ilstBox.end)) {
    if (item.type !== 'covr') continue;

    // covr contains one or more 'data' full boxes with payload.
    for (const child of iterBoxes(b, item.dataStart, item.end)) {
      if (child.type !== 'data') continue;

      // iTunes-style 'data' box layout in practice varies. Commonly:
      // - version/flags (4)
      // - reserved or type indicator (4)
      // - payload (starts here) OR an additional 4 bytes before payload
      const p = child.dataStart;
      if (p + 8 > child.end) continue;

      const sniffMimeAt = (off) => {
        if (off + 12 > child.end) return null;
        const x = b.subarray(off, off + 12);
        if (x[0] === 0xff && x[1] === 0xd8) return 'image/jpeg';
        if (x[0] === 0x89 && x[1] === 0x50 && x[2] === 0x4e && x[3] === 0x47) return 'image/png';
        if (x[0] === 0x52 && x[1] === 0x49 && x[2] === 0x46 && x[3] === 0x46 && x[8] === 0x57 && x[9] === 0x45 && x[10] === 0x42 && x[11] === 0x50) return 'image/webp'; // RIFF....WEBP
        return null;
      };

      // Try likely offsets (some files put the payload immediately at +8).
      const starts = [p + 8, p + 12, p + 16].filter((s) => s < child.end);
      let payloadStart = starts[0];
      let mime = null;
      for (const s of starts) {
        const m = sniffMimeAt(s);
        if (m) {
          payloadStart = s;
          mime = m;
          break;
        }
      }
      const payload = b.subarray(payloadStart, child.end);
      if (!mime) mime = sniffMimeAt(payloadStart) || 'application/octet-stream';

      return { bytes: payload, mime, kind: 'front', container: 'm4a' };
    }
  }
  return null;
}

export async function extractEmbeddedArtworkM4A(url, opts) {
  const { fetch, timeoutMs, maxBytes, signal } = opts || {};

  // v0: fetch the file bounded by maxBytes. (We can optimize with Range later.)
  const b = await fetchBytes(url, { fetch, timeoutMs, maxBytes, signal });
  if (b.length < 16) throw new Error('M4A too small');

  const root = { type: 'root', dataStart: 0, end: b.length };

  const moov = findChildBox(b, root, 'moov');
  if (!moov) throw new Error('No moov box found');

  // Common path: moov/udta/meta/ilst
  const udta = findChildBox(b, moov, 'udta');
  if (!udta) throw new Error('No udta box found');
  const meta = findChildBox(b, udta, 'meta');
  if (!meta) throw new Error('No meta box found');

  // meta is a FullBox: skip version/flags (4) before child boxes.
  const metaAsContainer = { ...meta, dataStart: meta.dataStart + 4 };
  const ilst = findChildBox(b, metaAsContainer, 'ilst');
  if (!ilst) throw new Error('No ilst box found');

  const covr = extractCovrFromIlst(b, ilst);
  if (!covr) throw new Error('No covr artwork found');

  return [covr];
}
