export async function fetchBytes(url, opts) {
  const {
    fetch,
    timeoutMs = 15000,
    maxBytes = 8_000_000,
    allowTruncate = false,
    signal = null,
    range = null // { start: number, end: number } inclusive
  } = opts || {};

  if (typeof fetch !== 'function') throw new Error('fetchBytes: fetch is required');

  const controller = new AbortController();
  const onAbort = () => {
    try { controller.abort(signal?.reason || new Error('aborted')); } catch { /* ignore */ }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);

  try {
    const headers = new Headers();
    if (range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0 && range.end >= range.start) {
      headers.set('Range', `bytes=${range.start}-${range.end}`);
    }

    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok && res.status !== 206) {
      throw new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim());
    }

    // Stream, enforcing maxBytes.
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            // Keep only up to maxBytes; cancel ASAP to avoid downloading the rest.
            if (!allowTruncate) {
              try { controller.abort(new Error('maxBytes')); } catch { /* ignore */ }
              try { reader.cancel(); } catch { /* ignore */ }
              throw new Error(`Response exceeded maxBytes (${maxBytes})`);
            }

            const over = total - maxBytes;
            const keepLen = value.byteLength - over;
            if (keepLen > 0) chunks.push(value.subarray(0, keepLen));
            total = maxBytes;
            try { reader.cancel(); } catch { /* ignore */ }
            break;
          }
          chunks.push(value);
        }
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    }

    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new Error(`Response exceeded maxBytes (${maxBytes})`);
    return new Uint8Array(ab);
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      try { signal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
    }
  }
}
