import { extractEmbeddedArtworkMKV } from './mkv.js';

// Matroska audio (.mka) shares the same container format as .mkv; we reuse the extractor.
export async function extractEmbeddedArtworkMKA(url, opts) {
  const out = await extractEmbeddedArtworkMKV(url, opts);
  // Normalize container label for callers.
  return out.map((x) => ({ ...x, container: 'mka' }));
}

