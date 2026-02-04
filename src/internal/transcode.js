const canvasPool = new Map();

const getCanvas = (width, height) => {
  const key = `${width}x${height}`;
  if (canvasPool.has(key)) {
    const canvas = canvasPool.get(key);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvasPool.set(key, canvas);
  const ctx = canvas.getContext('2d');
  return { canvas, ctx };
};

export const clearCanvasPool = () => {
  const n = canvasPool.size;
  canvasPool.clear();
  return n > 0;
};

export const getCanvasPoolEntries = () => canvasPool.size;

const decodeToBitmap = async (bytes, mime) => {
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
  if (typeof createImageBitmap === 'function') {
    return await createImageBitmap(blob);
  }
  const uri = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = uri;
    });
    return img;
  } finally {
    try { URL.revokeObjectURL(uri); } catch { /* ignore */ }
  }
};

const canvasToBlob = (canvas, mime, quality) => {
  if (canvas && typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: mime, quality });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error('toBlob returned null'));
      else resolve(blob);
    }, mime, quality);
  });
};

export async function transcodeImageBytesToOutput(bytes, inputMime, output) {
  const outMime = output?.mime?.type || inputMime || 'image/jpeg';
  const quality = output?.mime?.quality;
  const size = output?.size;
  const type = output?.type || 'objectURL';

  const bitmap = await decodeToBitmap(bytes, inputMime);
  const srcW = bitmap.width || bitmap.naturalWidth;
  const srcH = bitmap.height || bitmap.naturalHeight;
  if (!srcW || !srcH) throw new Error('Unable to determine image dimensions');

  const dstW = size ? Math.max(1, Math.round(size)) : srcW;
  const dstH = size ? Math.max(1, Math.round((srcH * dstW) / srcW)) : srcH;

  const { canvas, ctx } = getCanvas(dstW, dstH);
  ctx.drawImage(bitmap, 0, 0, dstW, dstH);

  // createImageBitmap bitmaps should be closed when possible
  try { bitmap.close?.(); } catch { /* ignore */ }

  if (type === 'dataURI') {
    // Note: toDataURL ignores quality for PNG.
    const uri = canvas.toDataURL(outMime, quality);
    return { URI: uri, type: 'dataURI', mime: { type: outMime, quality }, width: dstW, height: dstH };
  }

  const blob = await canvasToBlob(canvas, outMime, quality);
  const uri = URL.createObjectURL(blob);
  return { URI: uri, type: 'objectURL', mime: { type: outMime, quality }, width: dstW, height: dstH };
}
