const _activeObjectURLs = new Set();

export const nowMs = () => {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
};

export const defineHidden = (obj, key, value) => {
  Object.defineProperty(obj, key, {
    value,
    enumerable: false,
    configurable: true,
    writable: true
  });
};

export const pickBestArtwork = (results) => {
  if (!results || results.length === 0) return null;
  // Prefer explicit 'front', otherwise first result.
  const front = results.find((r) => r && r.kind === 'front');
  return front || results[0];
};

export const summarizeAttempts = (attempts) => {
  if (!attempts || attempts.length === 0) return '';
  const max = 8;
  const head = attempts.slice(0, max).join(' | ');
  const more = attempts.length > max ? ` | (+${attempts.length - max} more)` : '';
  return `Attempts: ${head}${more}`;
};

export const bytesToObjectURL = (bytes, mime) => {
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
  return URL.createObjectURL(blob);
};

export const bytesToDataURI = (bytes, mime) => {
  const bin = [];
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
  }
  const b64 = btoa(bin.join(''));
  return `data:${mime || 'application/octet-stream'};base64,${b64}`;
};

export const trackObjectURL = (uri) => {
  if (typeof uri === 'string' && uri.startsWith('blob:')) _activeObjectURLs.add(uri);
};

export const cleanupObjectURLs = () => {
  let n = 0;
  for (const uri of _activeObjectURLs) {
    try {
      URL.revokeObjectURL(uri);
      n++;
    } catch {
      // ignore
    }
  }
  _activeObjectURLs.clear();
  return n;
};

export const getActiveObjectURLCount = () => _activeObjectURLs.size;

