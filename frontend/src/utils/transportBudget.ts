import { isSupportedImageDataUrl, isSupportedImageMimeType } from './imageAttachments.ts';
import { HOSTING_LIMITS } from '../../shared/contracts.ts';

export interface PayloadBudgetCheck {
  readonly ok: boolean;
  readonly byteLength: number;
  readonly limitBytes: number;
  readonly message?: string;
}

export interface PreparedImageTransport {
  readonly dataUrl: string;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  readonly sizeBytes: number;
  readonly wasResized: boolean;
  readonly transformationNote?: string;
}

export function estimateDecodedBase64Bytes(dataUrlOrBase64: string): number {
  const comma = dataUrlOrBase64.indexOf(',');
  const b64 = (comma !== -1 ? dataUrlOrBase64.slice(comma + 1) : dataUrlOrBase64).replace(/\s+/g, '');
  if (!b64) return 0;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/**
 * Computes exact UTF-8 serialized JSON byte length for pre-submission hosting checks.
 */
export function measureSerializedPayloadBytes(payload: unknown): number {
  const json = JSON.stringify(payload);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length;
  }
  // Safe Node.js fallback: each char is at most 4 bytes in UTF-8
  // Use length * 4 as an upper bound to avoid Buffer dependency in browser builds
  return json.length * 4;
}

/**
 * Validates final serialized JSON request size against conservative Vercel-compatible budget
 * before attempting network submission.
 */
export function validateClientPayloadBudget(
  payload: unknown,
  limitBytes: number = HOSTING_LIMITS.CLIENT_MAX_SERIALIZED_REQUEST_BYTES
): PayloadBudgetCheck {
  const byteLength = measureSerializedPayloadBytes(payload);
  if (byteLength > limitBytes) {
    const mb = (byteLength / (1024 * 1024)).toFixed(2);
    const maxMb = (limitBytes / (1024 * 1024)).toFixed(2);
    return {
      ok: false,
      byteLength,
      limitBytes,
      message: `Request payload (${mb} MB) exceeds the ${maxMb} MB hosting upload limit. Reduce image size or number of attachments before sending.`,
    };
  }
  return {
    ok: true,
    byteLength,
    limitBytes,
  };
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image bytes.'));
    reader.readAsDataURL(blob);
  });
}

async function downscaleImageDataUrlInBrowser(
  dataUrl: string,
  maxBytes: number
): Promise<PreparedImageTransport | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const origW = img.naturalWidth || img.width;
        const origH = img.naturalHeight || img.height;
        if (!origW || !origH) {
          resolve(null);
          return;
        }
        // Step down gently to preserve schematic text and component markings
        const targets: Array<{ maxEdge: number; quality: number }> = [
          { maxEdge: 2048, quality: 0.9 },
          { maxEdge: 1600, quality: 0.86 },
          { maxEdge: 1280, quality: 0.82 },
        ];
        for (const t of targets) {
          const scale = Math.min(1, t.maxEdge / Math.max(origW, origH));
          const w = Math.max(1, Math.round(origW * scale));
          const h = Math.max(1, Math.round(origH * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          const candidateUrl = canvas.toDataURL('image/jpeg', t.quality);
          const sizeBytes = estimateDecodedBase64Bytes(candidateUrl);
          if (sizeBytes <= maxBytes) {
            resolve({
              dataUrl: candidateUrl,
              mimeType: 'image/jpeg',
              sizeBytes,
              wasResized: true,
              transformationNote: `Image resized to ${w}×${h} JPEG to fit hosting upload limits; fine component markings from original resolution may be softened.`,
            });
            return;
          }
        }
        resolve(null);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * Prepares an image File, Blob, or data URL for hosting-compatible JSON transport,
 * resizing in-browser only if needed and never silently dropping evidence.
 */
export async function prepareImagePayloadForTransport(
  input: File | Blob | string,
  options: { readonly maxImageBytes?: number } = {}
): Promise<PreparedImageTransport> {
  const maxImageBytes = options.maxImageBytes ?? 2_200_000;
  let dataUrl: string;
  let mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

  if (typeof input === 'string' && !input.startsWith('blob:')) {
    if (!isSupportedImageDataUrl(input)) throw new Error('Use a JPG, PNG, WebP, or GIF image.');
    const declaredMime = input.slice(5, input.indexOf(';'));
    if (!isSupportedImageMimeType(declaredMime)) throw new Error('Unsupported image format.');
    mimeType = declaredMime;
    dataUrl = input;
  } else {
    const blob = typeof input === 'string' ? await (await fetch(input)).blob() : input;
    if (!isSupportedImageMimeType(blob.type) || blob.size === 0) {
      throw new Error('Use a JPG, PNG, WebP, or GIF image.');
    }
    mimeType = blob.type;
    dataUrl = await readBlobAsDataUrl(blob);
  }

  const sizeBytes = estimateDecodedBase64Bytes(dataUrl);
  if (sizeBytes <= maxImageBytes) {
    return {
      dataUrl,
      mimeType,
      sizeBytes,
      wasResized: false,
    };
  }

  const resized = await downscaleImageDataUrlInBrowser(dataUrl, maxImageBytes);
  if (resized) {
    return resized;
  }

  throw new Error(
    `Image payload (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB) exceeds the ${(maxImageBytes / (1024 * 1024)).toFixed(2)} MB per-image hosting limit.`
  );
}
