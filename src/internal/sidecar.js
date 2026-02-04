import { nowMs } from './util.js';

const stripExtension = (filename) => {
  const i = filename.lastIndexOf('.');
  if (i <= 0) return filename;
  return filename.slice(0, i);
};

const isAbortError = (e) => (e && (e.name === 'AbortError' || e.code === 20));

export function makeSidecarCandidates(audioURL, opts) {
  const candidates = [];

  const add = (filename) => {
    const resolved = opts.resolveSidecarURL
      ? opts.resolveSidecarURL(audioURL, filename)
      : new URL(filename, audioURL);
    const u = (resolved instanceof URL) ? resolved : new URL(String(resolved), audioURL);
    candidates.push(u.toString());
  };

  for (const name of opts.sidecarNames || []) {
    for (const ext of opts.sidecarExts || []) add(`${name}.${ext}`);
  }

  if (opts.sidecarIncludeBasename) {
    const leaf = audioURL.pathname.split('/').pop() || '';
    const base = stripExtension(leaf);
    if (base) {
      for (const ext of opts.sidecarExts || []) add(`${base}.${ext}`);
    }
  }

  // De-dupe while keeping order.
  return [...new Set(candidates)];
}

export function makeSidecarCandidateGroups(audioURL, opts) {
  // Group by candidate "stem" (e.g. cover.*), trying extensions sequentially within a stem.
  // This avoids doing extra work like probing both `cover.jpg` and `cover.jpeg` when `.jpg` succeeds.
  const groups = [];

  const resolve = (filename) => {
    const resolved = opts.resolveSidecarURL
      ? opts.resolveSidecarURL(audioURL, filename)
      : new URL(filename, audioURL);
    const u = (resolved instanceof URL) ? resolved : new URL(String(resolved), audioURL);
    return u.toString();
  };

  const stems = [];
  for (const name of opts.sidecarNames || []) stems.push(String(name));

  if (opts.sidecarIncludeBasename) {
    const leaf = audioURL.pathname.split('/').pop() || '';
    const base = stripExtension(leaf);
    if (base) stems.push(base);
  }

  const seenStem = new Set();
  for (const stem of stems) {
    if (!stem) continue;
    if (seenStem.has(stem)) continue;
    seenStem.add(stem);

    const urls = [];
    const seenURL = new Set();
    for (const ext of opts.sidecarExts || []) {
      const u = resolve(`${stem}.${ext}`);
      if (seenURL.has(u)) continue;
      seenURL.add(u);
      urls.push(u);
    }
    if (urls.length) groups.push(urls);
  }

  return groups;
}

const getSessionStorage = () => {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    // Accessing can throw in some privacy modes.
    sessionStorage.length;
    return sessionStorage;
  } catch {
    return null;
  }
};

const cacheKey = (opts, method, url) => {
  const prefix = opts.sidecarCacheKeyPrefix || 'audio-thumbnail.js';
  return `${prefix}:sidecar:${method}:${url}`;
};

// Tri-state cache:
// - '1' => true
// - '0' => false
// - '-1' => skip (inconclusive/unsupported/errored); treat as null in the validator chain
const cacheGet = (opts, method, url) => {
  if (!opts.sidecarCache) return { hit: false };
  const ss = getSessionStorage();
  if (!ss) return { hit: false };
  const v = ss.getItem(cacheKey(opts, method, url));
  if (v === null) return { hit: false };
  if (v === '1') return { hit: true, val: true };
  if (v === '0') return { hit: true, val: false };
  if (v === '-1') return { hit: true, val: null };
  return { hit: false };
};

const cacheSet = (opts, method, url, val) => {
  if (!opts.sidecarCache) return;
  const ss = getSessionStorage();
  if (!ss) return;
  const v = (val === true) ? '1' : (val === false) ? '0' : '-1';
  try { ss.setItem(cacheKey(opts, method, url), v); } catch { /* ignore */ }
};

export function getCachedSidecarVerdict(url, opts, mode = null) {
  // Returns:
  // - true/false if a cached "any" result exists for the mode
  // - null if a cached "inconclusive" exists
  // - undefined if no cache entry exists or cache disabled/unavailable
  const m = mode || opts?.sidecarValidate || 'auto';
  const cached = cacheGet(opts || {}, `any:${m}`, url);
  if (!cached.hit) return undefined;
  return cached.val; // true | false | null
}

const withTimeoutSignal = (parentSignal, timeoutMs) => {
  const controller = new AbortController();
  const onAbort = () => {
    try { controller.abort(parentSignal?.reason || new Error('aborted')); } catch { /* ignore */ }
  };
  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const cleanup = () => {
    clearTimeout(timeoutId);
    if (parentSignal) {
      try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
    }
  };
  return { controller, signal: controller.signal, cleanup };
};

const validateHead = async (url, opts, parentSignal) => {
  const cached = cacheGet(opts, 'head', url);
  if (cached.hit) return cached.val;

  const { signal, cleanup } = withTimeoutSignal(parentSignal, opts.timeoutMs);
  try {
    const res = await opts.fetch(url, { method: 'HEAD', signal });
    if (res.ok) {
      // If we can see content-type and it isn't an image, treat as negative.
      const ct = res.headers?.get?.('content-type') || '';
      if (ct && !ct.toLowerCase().startsWith('image/')) return false;
      return true;
    }

    // Definitive negatives
    if (res.status === 404 || res.status === 410) return false;

    // HEAD is sometimes blocked/unsupported even when GET works.
    return null;
  } catch (e) {
    if (isAbortError(e) || parentSignal?.aborted) throw e;
    return null;
  } finally {
    cleanup();
  }
};

const validateGetRange = async (url, opts, parentSignal) => {
  const cached = cacheGet(opts, 'get-range', url);
  if (cached.hit) return cached.val;

  const { controller, signal, cleanup } = withTimeoutSignal(parentSignal, opts.timeoutMs);
  try {
    const headers = new Headers();
    headers.set('Range', 'bytes=0-0');
    const res = await opts.fetch(url, { method: 'GET', headers, signal });

    // Once headers are available, try to stop transfer as aggressively as possible.
    try { res.body?.cancel?.(); } catch { /* ignore */ }
    try { controller.abort(); } catch { /* ignore */ }

    if (res.status === 206 || res.status === 200) {
      const ct = res.headers?.get?.('content-type') || '';
      if (ct && !ct.toLowerCase().startsWith('image/')) return false;
      return true;
    }

    if (res.status === 404 || res.status === 410) return false;
    return null;
  } catch (e) {
    if (isAbortError(e) || parentSignal?.aborted) throw e;
    return null;
  } finally {
    cleanup();
  }
};

const validateImg = (url, opts, parentSignal) => {
  const cached = cacheGet(opts, 'img', url);
  if (cached.hit) return Promise.resolve(cached.val === true);

  return new Promise((resolve, reject) => {
    const img = new Image();
    let done = false;

    const timeoutId = setTimeout(() => finish(false), opts.timeoutMs);

    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timeoutId);
      img.onload = null;
      img.onerror = null;
      if (parentSignal) {
        try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      }
      cacheSet(opts, 'img', url, ok);
      resolve(ok);
    };

    const onAbort = () => {
      if (done) return;
      try { img.src = ''; } catch { /* ignore */ }
      clearTimeout(timeoutId);
      img.onload = null;
      img.onerror = null;
      try { parentSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      done = true;
      reject(parentSignal?.reason || new DOMException('Aborted', 'AbortError'));
    };

    if (parentSignal) {
      if (parentSignal.aborted) return onAbort();
      parentSignal.addEventListener('abort', onAbort, { once: true });
    }

    img.decoding = 'async';
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });
};

export async function validateSidecarURL(url, opts, onTiming, signal = null) {
  if (signal?.aborted) throw (signal.reason || new DOMException('Aborted', 'AbortError'));

  const mode = opts.sidecarValidate || 'auto';
  const cachedAny = cacheGet(opts, `any:${mode}`, url);
  if (cachedAny.hit && cachedAny.val !== null) return cachedAny.val === true;

  const t0 = nowMs();

  const emit = (when, extra) => {
    if (typeof onTiming === 'function') onTiming({ phase: 'sidecar-validate', when, ts: nowMs(), url, mode, ...extra });
  };

  const cacheMaybeSet = (method, val) => {
    // Do not cache aborted results.
    if (signal?.aborted) return;
    cacheSet(opts, method, url, val);
  };

  emit('start');
  try {
    let result = false;

    if (mode === 'head') {
      const v = await validateHead(url, opts, signal);
      cacheMaybeSet('head', v);
      result = (v === true);
      cacheMaybeSet(`any:${mode}`, result);
      return result;
    }

    if (mode === 'get-range') {
      const v = await validateGetRange(url, opts, signal);
      cacheMaybeSet('get-range', v);
      result = (v === true);
      cacheMaybeSet(`any:${mode}`, result);
      return result;
    }

    if (mode === 'img') {
      result = await validateImg(url, opts, signal);
      cacheMaybeSet(`any:${mode}`, result);
      return result;
    }

    if (mode === 'none') {
      cacheMaybeSet(`any:${mode}`, true);
      return true;
    }

    // auto: head -> get-range -> img
    try {
      const head = await validateHead(url, opts, signal);
      cacheMaybeSet('head', head);
      if (head === true) {
        cacheMaybeSet(`any:${mode}`, true);
        return true;
      }
      if (head === false) {
        cacheMaybeSet(`any:${mode}`, false);
        return false;
      }
    } catch {
      if (signal?.aborted) throw (signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    try {
      const get = await validateGetRange(url, opts, signal);
      cacheMaybeSet('get-range', get);
      if (get === true) {
        cacheMaybeSet(`any:${mode}`, true);
        return true;
      }
      if (get === false) {
        cacheMaybeSet(`any:${mode}`, false);
        return false;
      }
    } catch {
      if (signal?.aborted) throw (signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    result = await validateImg(url, opts, signal);
    cacheMaybeSet(`any:${mode}`, result);
    return result;
  } finally {
    emit('end', { ms: nowMs() - t0 });
  }
}
