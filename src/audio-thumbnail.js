// audio-thumbnail.js v1.0.1
// Browser-only, ESM-only

import { getCachedSidecarVerdict, makeSidecarCandidateGroups, validateSidecarURL } from './internal/sidecar.js';
import { defineHidden, nowMs, pickBestArtwork, summarizeAttempts } from './internal/util.js';
import { bytesToDataURI, bytesToObjectURL, cleanupObjectURLs as _cleanupObjectURLs, getActiveObjectURLCount, trackObjectURL } from './internal/util.js';
import { transcodeImageBytesToOutput } from './internal/transcode.js';
import { extractEmbeddedArtworkMP3 } from './extract/mp3.js';
import { extractEmbeddedArtworkM4A } from './extract/m4a.js';
import { extractEmbeddedArtworkMKA } from './extract/mka.js';
import { clearCanvasPool as _clearCanvasPool, getCanvasPoolEntries } from './internal/transcode.js';

const isAbortError = (e) => (e && (e.name === 'AbortError' || e.code === 20));

const defaults = {
  sources: ['sidecar', 'embedded'],
  sourceStrategy: 'race', // 'prefer-sidecar' | 'race' | 'all'

  // Ordered by how commonly these are used/created by popular media tooling.
  // (See spec/SPEC.md for rationale.)
  sidecarNames: ['folder', 'cover', 'albumart', 'front', 'album', 'default', 'thumb', 'artwork', 'thumbnail'],
  sidecarExts: ['jpg', 'jpeg'],
  sidecarIncludeBasename: true,
  sidecarValidate: 'auto', // 'none' | 'head' | 'get-range' | 'img' | 'auto'
  sidecarConcurrency: 6,
  sidecarMaxResults: 1,
  sidecarCache: true,
  sidecarCacheKeyPrefix: 'audio-thumbnail.js',

  embedded: {
    maxBytes: 1_000_000,
    preferPicture: 'front' // 'front' | 'any'
  },

  output: {
    type: 'objectURL', // 'objectURL' | 'dataURI'
    mime: undefined,
    size: undefined
  },

  timeoutMs: 15000,
  fetch: (typeof fetch === 'function' ? fetch.bind(globalThis) : null),
  debug: false,
  onTiming: null,
  signal: null
};

const normalizeOptions = (options = {}) => {
  const out = {
    ...defaults,
    ...options,
    embedded: { ...defaults.embedded, ...(options.embedded || {}) },
    output: { ...defaults.output, ...(options.output || {}) }
  };
  if (!Array.isArray(out.sources)) out.sources = defaults.sources.slice();
  return out;
};

const extractEmbedded = async (url, opts) => {
  const u = new URL(url, location.href);
  const ext = (u.pathname.split('/').pop() || '').split('.').pop()?.toLowerCase() || '';

  // Route by extension. If unknown, try a pragmatic order.
  const tryOrder = [];
  if (ext === 'mp3') tryOrder.push('mp3');
  if (ext === 'm4a' || ext === 'mp4') tryOrder.push('m4a');
  if (ext === 'mka' || ext === 'mkv') tryOrder.push('mka');
  if (tryOrder.length === 0) tryOrder.push('mp3', 'm4a', 'mka');

  const attempts = [];
  for (const kind of tryOrder) {
    try {
      if (kind === 'mp3') return await extractEmbeddedArtworkMP3(url, opts);
      if (kind === 'm4a') return await extractEmbeddedArtworkM4A(url, opts);
      if (kind === 'mka') return await extractEmbeddedArtworkMKA(url, opts);
    } catch (e) {
      attempts.push(`${kind}: ${e?.message || String(e)}`);
    }
  }
  const err = new Error(`Embedded artwork extraction failed. ${attempts.join(' | ')}`);
  err.attempts = attempts;
  throw err;
};

const materializeEmbeddedArtwork = async (embedded, options) => {
  const { output } = options;

  const wantsResize = !!(output && Number.isFinite(output.size));
  const wantsMime = !!(output && output.mime && output.mime.type);
  const wantsMimeChange = wantsMime && output.mime.type !== embedded.mime;
  const wantsQuality = wantsMime && typeof output.mime.quality === 'number';
  const wantsTranscode = wantsResize || wantsMimeChange || wantsQuality;

  if (!wantsTranscode) {
    if (output.type === 'dataURI') {
      const uri = bytesToDataURI(embedded.bytes, embedded.mime);
      return { URI: uri, outputMime: { type: embedded.mime } };
    }
    const uri = bytesToObjectURL(embedded.bytes, embedded.mime);
    trackObjectURL(uri);
    return { URI: uri, outputMime: { type: embedded.mime } };
  }

  const t0 = nowMs();
  const out = await transcodeImageBytesToOutput(embedded.bytes, embedded.mime, output);
  out.encodeMs = nowMs() - t0;
  if (out.type === 'objectURL') trackObjectURL(out.URI);
  return { URI: out.URI, outputMime: out.mime, width: out.width, height: out.height, encodeMs: out.encodeMs };
};

export default async function audioThumbnail(url, options = {}) {
  const opts = normalizeOptions(options);
  if (!opts.fetch) throw new Error('fetch() is not available in this environment.');
  const parentSignal = opts.signal || null;
  if (parentSignal?.aborted) throw (parentSignal.reason || new Error('aborted'));

  const tStart = nowMs();
  const timing = { totalMs: 0, fetchMsTotal: 0, decodeMsTotal: 0, encodeMsTotal: 0 };
  const results = [];
  const attempts = [];

  const onTiming = (e) => {
    if (typeof opts.onTiming === 'function') opts.onTiming(e);
  };

  const audioURL = new URL(url, location.href);

  // Optional: race sidecar vs embedded and return the first successful result.
  // NOTE: we abort the losing strategy, but some in-flight work (especially <img> probes) may still complete.
  if (opts.sourceStrategy === 'race' && opts.sources.includes('sidecar') && opts.sources.includes('embedded')) {
    // Fast path: if sidecar validation results are already cached, return immediately without touching the network
    // (and avoid starting embedded extraction).
    if (opts.sidecarCache) {
      const groups = makeSidecarCandidateGroups(audioURL, opts);
      const mode = opts.sidecarValidate || 'auto';
      for (const urls of groups) {
        for (const u of urls) {
          const v = getCachedSidecarVerdict(u, opts, mode);
          if (v === true) {
            results.push({ URI: u, source: 'sidecar', kind: 'front' });
            timing.totalMs = nowMs() - tStart;
            const best = pickBestArtwork(results);
            defineHidden(results, 'best', best);
            defineHidden(results, 'timing', timing);
            return results;
          }
        }
      }
    }

    const sidecarController = new AbortController();
    const embeddedController = new AbortController();
    const onAbort = () => {
      try { sidecarController.abort(parentSignal?.reason || new Error('aborted')); } catch { /* ignore */ }
      try { embeddedController.abort(parentSignal?.reason || new Error('aborted')); } catch { /* ignore */ }
    };
    if (parentSignal) parentSignal.addEventListener('abort', onAbort, { once: true });

    const runSidecarR = async () => {
      const groups = makeSidecarCandidateGroups(audioURL, opts);
      if (opts.sidecarValidate === 'none') {
        const c = groups[0]?.[0];
        if (!c) throw new Error('No sidecar candidates generated');
        return { URI: c, source: 'sidecar', kind: 'front' };
      }

      const maxResults = 1;
      const concurrency = Math.max(1, opts.sidecarConcurrency | 0);

      const foundURLs = [];
      let i = 0;
      let active = 0;
      let stop = false;

      await new Promise((resolve) => {
        const pump = () => {
          while (!stop && active < concurrency && i < groups.length) {
            const urls = groups[i++];
            active++;
            (async () => {
              let hit = null;
              for (const c of urls) {
                const ok = await validateSidecarURL(c, opts, onTiming, sidecarController.signal).catch(() => false);
                if (ok) { hit = c; break; }
              }

              if (hit && !stop) {
                foundURLs.push(hit);
                if (foundURLs.length >= maxResults) {
                  stop = true;
                  try { sidecarController.abort(new Error('sidecar-found')); } catch { /* ignore */ }
                  active--;
                  resolve();
                  return;
                }
              }
              active--;
              if (!stop && active === 0 && i >= groups.length) resolve();
              else pump();
            })();
          }
        };
        pump();
      });

      if (foundURLs.length === 0) throw new Error('No valid sidecar URL found');
      return { URI: foundURLs[0], source: 'sidecar', kind: 'front' };
    };

    const runEmbeddedR = async () => {
      const embeddedList = await extractEmbedded(url, {
        fetch: opts.fetch,
        timeoutMs: opts.timeoutMs,
        maxBytes: opts.embedded.maxBytes,
        preferPicture: opts.embedded.preferPicture,
        onTiming,
        signal: embeddedController.signal
      });
      const first = embeddedList && embeddedList[0];
      if (!first) throw new Error('No embedded artwork extracted');
      return first;
    };

    let winner;
    try {
      winner = await Promise.any([
        runSidecarR().then((r) => ({ type: 'sidecar', r })),
        runEmbeddedR().then((e) => ({ type: 'embedded', e }))
      ]).catch((e) => {
        // Promise.any rejects with an AggregateError if all fail
        const msg = e?.errors?.map?.((x) => x?.message || String(x)).join(' | ') || (e?.message || String(e));
        throw new Error(`No artwork found. ${msg}`);
      });
    } finally {
      if (parentSignal) {
        try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      }
    }

    if (winner.type === 'sidecar') {
      try { embeddedController.abort(new Error('race-lost')); } catch { /* ignore */ }
      results.push(winner.r);
    } else {
      try { sidecarController.abort(new Error('race-lost')); } catch { /* ignore */ }
      const emb = winner.e;
      const t0 = nowMs();
      const materialized = await materializeEmbeddedArtwork(emb, opts);
      timing.encodeMsTotal += (nowMs() - t0);
      results.push({
        URI: materialized.URI,
        source: 'embedded',
        container: emb.container,
        kind: emb.kind || 'other',
        inputMime: emb.mime,
        outputMime: materialized.outputMime,
        width: materialized.width,
        height: materialized.height
      });
    }

    timing.totalMs = nowMs() - tStart;
    const best = pickBestArtwork(results);
    defineHidden(results, 'best', best);
    defineHidden(results, 'timing', timing);
    return results;
  }

  // Optional: check sidecars and embedded, return everything found.
  // This mode can be network-heavy; callers should tune sidecarExts, sidecarValidate, sidecarMaxResults, and embedded.maxBytes.
  if (opts.sourceStrategy === 'all') {
    const sidecarTask = async () => {
      if (!opts.sources.includes('sidecar')) return;

      const groups = makeSidecarCandidateGroups(audioURL, opts);
      if (opts.sidecarValidate === 'none') {
        const flat = groups.flat();
        for (const c of flat.slice(0, Math.max(1, opts.sidecarMaxResults | 0))) {
          results.push({ URI: c, source: 'sidecar', kind: 'front' });
        }
        return;
      }

      const maxResults = Math.max(1, opts.sidecarMaxResults | 0);
      const concurrency = Math.max(1, opts.sidecarConcurrency | 0);
      const controller = new AbortController();
      const onAbort = () => {
        try { controller.abort(parentSignal?.reason || new Error('aborted')); } catch { /* ignore */ }
      };
      if (parentSignal) parentSignal.addEventListener('abort', onAbort, { once: true });

      const foundURLs = [];
      let i = 0;
      let active = 0;
      let stop = false;

      try {
        await new Promise((resolve) => {
          const pump = () => {
            while (!stop && active < concurrency && i < groups.length) {
              const urls = groups[i++];
              active++;
              (async () => {
                let hit = null;
                for (const c of urls) {
                  const t0 = nowMs();
                  const ok = await validateSidecarURL(c, opts, onTiming, controller.signal).catch((e) => {
                    if (!isAbortError(e)) attempts.push(`sidecar:${opts.sidecarValidate}:${c}: ${e?.message || String(e)}`);
                    return false;
                  });
                  timing.fetchMsTotal += (nowMs() - t0);
                  if (ok) { hit = c; break; }
                }

                if (hit && !stop) {
                  foundURLs.push(hit);
                  if (foundURLs.length >= maxResults) {
                    stop = true;
                    try { controller.abort(new Error('sidecar-found')); } catch { /* ignore */ }
                    active--;
                    resolve();
                    return;
                  }
                }

                active--;
                if (!stop && active === 0 && i >= groups.length) resolve();
                else pump();
              })();
            }
          };
          pump();
        });
      } finally {
        if (parentSignal) {
          try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
        }
      }

      for (const c of foundURLs) results.push({ URI: c, source: 'sidecar', kind: 'front' });
    };

    const embeddedTask = async () => {
      if (!opts.sources.includes('embedded')) return;
      try {
        const embeddedList = await extractEmbedded(url, {
          fetch: opts.fetch,
          timeoutMs: opts.timeoutMs,
          maxBytes: opts.embedded.maxBytes,
          preferPicture: opts.embedded.preferPicture,
          onTiming,
          signal: parentSignal
        });

        for (const emb of embeddedList) {
          const t0 = nowMs();
          const materialized = await materializeEmbeddedArtwork(emb, opts);
          timing.encodeMsTotal += (nowMs() - t0);
          results.push({
            URI: materialized.URI,
            source: 'embedded',
            container: emb.container,
            kind: emb.kind || 'other',
            inputMime: emb.mime,
            outputMime: materialized.outputMime,
            width: materialized.width,
            height: materialized.height
          });
        }
      } catch (e) {
        attempts.push(`embedded:${e?.message || String(e)}`);
      }
    };

    await Promise.allSettled([sidecarTask(), embeddedTask()]);

    timing.totalMs = nowMs() - tStart;
    const best = pickBestArtwork(results);
    defineHidden(results, 'best', best);
    defineHidden(results, 'timing', timing);

    if (!best) throw new Error(`No artwork found. ${summarizeAttempts(attempts)}`);
    return results;
  }

  // 1) Sidecar
  if (opts.sources.includes('sidecar')) {
    const groups = makeSidecarCandidateGroups(audioURL, opts);
    if (opts.sidecarValidate === 'none') {
      const flat = groups.flat();
      for (const c of flat.slice(0, opts.sidecarMaxResults)) {
        results.push({ URI: c, source: 'sidecar', kind: 'front' });
      }
    } else {
      const maxResults = Math.max(1, opts.sidecarMaxResults | 0);
      const concurrency = Math.max(1, opts.sidecarConcurrency | 0);
      const controller = new AbortController();
      const onAbort = () => {
        try { controller.abort(parentSignal?.reason || new Error('aborted')); } catch { /* ignore */ }
      };
      if (parentSignal) parentSignal.addEventListener('abort', onAbort, { once: true });

      const foundURLs = [];
      let i = 0;
      let active = 0;
      let stop = false;

      try {
        await new Promise((resolve) => {
          const pump = () => {
            while (!stop && active < concurrency && i < groups.length) {
              const urls = groups[i++];
              active++;
              (async () => {
                let hit = null;
                for (const c of urls) {
                  const t0 = nowMs();
                  const ok = await validateSidecarURL(c, opts, onTiming, controller.signal).catch((e) => {
                    if (!isAbortError(e)) attempts.push(`sidecar:${opts.sidecarValidate}:${c}: ${e?.message || String(e)}`);
                    return false;
                  });
                  timing.fetchMsTotal += (nowMs() - t0);
                  if (ok) { hit = c; break; }
                }

                if (hit && !stop) {
                  foundURLs.push(hit);
                  if (foundURLs.length >= maxResults) {
                    stop = true;
                    try { controller.abort(new Error('sidecar-found')); } catch { /* ignore */ }
                    active--;
                    resolve();
                    return;
                  }
                }

                active--;
                if (!stop && active === 0 && i >= groups.length) {
                  resolve();
                  return;
                }
                pump();
              })();
            }
          };
          pump();
        });

        for (const c of foundURLs) results.push({ URI: c, source: 'sidecar', kind: 'front' });
      } finally {
        if (parentSignal) {
          try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
        }
      }
    }
  }

  // 2) Embedded
  if (results.length === 0 && opts.sources.includes('embedded')) {
    try {
      const embeddedList = await extractEmbedded(url, {
        fetch: opts.fetch,
        timeoutMs: opts.timeoutMs,
        maxBytes: opts.embedded.maxBytes,
        preferPicture: opts.embedded.preferPicture,
        onTiming,
        signal: parentSignal
      });

      for (const emb of embeddedList) {
        const t0 = nowMs();
        const materialized = await materializeEmbeddedArtwork(emb, opts);
        timing.encodeMsTotal += (nowMs() - t0);
        results.push({
          URI: materialized.URI,
          source: 'embedded',
          container: emb.container,
          kind: emb.kind || 'other',
          inputMime: emb.mime,
          outputMime: materialized.outputMime,
          width: materialized.width,
          height: materialized.height
        });
      }
    } catch (e) {
      attempts.push(`embedded:${e?.message || String(e)}`);
    }
  }

  timing.totalMs = nowMs() - tStart;
  const best = pickBestArtwork(results);

  defineHidden(results, 'best', best);
  defineHidden(results, 'timing', timing);

  if (!best) {
    throw new Error(`No artwork found. ${summarizeAttempts(attempts)}`);
  }
  return results;
}

export function cleanupObjectURLs() {
  return _cleanupObjectURLs();
}

export function clearCanvasPool() {
  return _clearCanvasPool();
}

export function getMemoryUsage() {
  return {
    canvasPoolEntries: getCanvasPoolEntries(),
    activeObjectURLs: getActiveObjectURLCount()
  };
}
