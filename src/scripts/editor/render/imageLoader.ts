import type { ImageAssetMeta } from '../model/types';

export const MAX_IMAGE_EDGE_PX = 3000;
export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB input guard

const SUPPORTED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

export interface NormalizedImageResult {
  meta: ImageAssetMeta;
  bytes: ArrayBuffer;
  objectUrl: string;
}

export async function normalizeImageFile(file: File): Promise<NormalizedImageResult> {
  const mime = file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const isSvg = mime === 'image/svg+xml' || ext === 'svg';
  const isSupported =
    SUPPORTED_IMAGE_TYPES.has(mime) || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext);

  if (!isSupported) {
    throw new Error(
      `Unsupported image format "${file.name}". Use PNG, JPEG, WebP, GIF, or SVG.`
    );
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error(`Image "${file.name}" exceeds the 25 MB limit.`);
  }

  const rawBuf = await file.arrayBuffer();
  const assetId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const tempBlob = new Blob([rawBuf], {
    type: isSvg ? 'image/svg+xml' : mime || 'image/png',
  });
  const tempUrl = URL.createObjectURL(tempBlob);

  let naturalW = 0;
  let naturalH = 0;
  let imgEl: HTMLImageElement;

  try {
    imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Could not decode image "${file.name}".`));
      img.src = tempUrl;
    });
    naturalW = imgEl.naturalWidth || 600;
    naturalH = imgEl.naturalHeight || 400;
  } catch (err) {
    URL.revokeObjectURL(tempUrl);
    throw err;
  }

  const needsRasterize = isSvg || mime === 'image/webp' || mime === 'image/gif' || ext === 'webp' || ext === 'gif';
  const longestEdge = Math.max(naturalW, naturalH);
  const needsDownscale = longestEdge > MAX_IMAGE_EDGE_PX;

  // Rasterize SVG at 2x (clamped to MAX_IMAGE_EDGE_PX), or downscale huge photos
  let outW = naturalW;
  let outH = naturalH;
  if (isSvg) {
    const scaleFactor = Math.min(2, MAX_IMAGE_EDGE_PX / Math.max(1, longestEdge));
    outW = Math.max(1, Math.round(naturalW * scaleFactor));
    outH = Math.max(1, Math.round(naturalH * scaleFactor));
  } else if (needsDownscale) {
    const ratio = MAX_IMAGE_EDGE_PX / longestEdge;
    outW = Math.max(1, Math.round(naturalW * ratio));
    outH = Math.max(1, Math.round(naturalH * ratio));
  }

  if (!needsRasterize && !needsDownscale && (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg')) {
    const finalMime: 'image/png' | 'image/jpeg' = mime === 'image/png' ? 'image/png' : 'image/jpeg';
    return {
      meta: {
        id: assetId,
        name: file.name,
        mimeType: finalMime,
        width: naturalW,
        height: naturalH,
        sizeBytes: rawBuf.byteLength,
      },
      bytes: rawBuf,
      objectUrl: tempUrl,
    };
  }

  // Draw to offscreen canvas and export PNG (or JPEG if original was JPEG)
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    URL.revokeObjectURL(tempUrl);
    throw new Error('Canvas 2D context unavailable for image processing.');
  }
  ctx.drawImage(imgEl, 0, 0, outW, outH);
  URL.revokeObjectURL(tempUrl);

  const targetMime: 'image/png' | 'image/jpeg' =
    mime === 'image/jpeg' || mime === 'image/jpg' ? 'image/jpeg' : 'image/png';

  const outBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode processed image.'))),
      targetMime,
      0.92
    );
  });

  const outBytes = await outBlob.arrayBuffer();
  const outUrl = URL.createObjectURL(outBlob);

  return {
    meta: {
      id: assetId,
      name: file.name,
      mimeType: targetMime,
      width: outW,
      height: outH,
      sizeBytes: outBytes.byteLength,
      ...(needsDownscale ? { downscaledFrom: { width: naturalW, height: naturalH } } : {}),
    },
    bytes: outBytes,
    objectUrl: outUrl,
  };
}
