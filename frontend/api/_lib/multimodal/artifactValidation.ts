import { createHash } from 'node:crypto';
import type {
  ImageAttachmentPayload,
  SupportedImageMimeType,
  ValidatedImagePayload,
} from '../../../shared/contracts.js';
import { ARTIFACT_VALIDATION_LIMITS, type ImageValidationResult } from './types.js';

const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<SupportedImageMimeType> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const REMOTE_OR_LOCAL_URI_PATTERN = /^(?:https?|ftp|file|blob):\/\//i;
const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failValidation(
  message: string,
  code: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE' = 'VALIDATION_ERROR'
): ImageValidationResult {
  return { ok: false, code, message };
}

function normalizeDeclaredMime(rawMime: string): SupportedImageMimeType | null {
  const lower = rawMime.trim().toLowerCase();
  const normalized = lower === 'image/jpg' ? 'image/jpeg' : lower;
  return SUPPORTED_IMAGE_MIME_TYPES.has(normalized as SupportedImageMimeType)
    ? (normalized as SupportedImageMimeType)
    : null;
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUInt16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

const MAX_CONTAINER_CHUNKS = 4096;

type ContainerInspectResult =
  | { readonly ok: true; readonly mimeType: SupportedImageMimeType; readonly width: number; readonly height: number }
  | { readonly ok: false; readonly reason: 'invalid' | 'animated_unsupported'; readonly format?: string };

function parsePngContainer(bytes: Uint8Array): ContainerInspectResult | null {
  if (bytes.length < 8) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig[i]) return null;
  }

  if (bytes.length < 33) return { ok: false, reason: 'invalid' };
  const ihdrLen = readUInt32BE(bytes, 8);
  const ihdrType = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (ihdrType !== 'IHDR' || ihdrLen !== 13) return { ok: false, reason: 'invalid' };

  const width = readUInt32BE(bytes, 16);
  const height = readUInt32BE(bytes, 20);

  let offset = 8;
  let chunks = 0;
  let sawIdat = false;
  let sawIend = false;

  while (offset + 12 <= bytes.length && chunks < MAX_CONTAINER_CHUNKS) {
    chunks += 1;
    const chunkLen = readUInt32BE(bytes, offset);
    if (chunkLen > 0x7fffffff || offset + 12 + chunkLen > bytes.length) {
      return { ok: false, reason: 'invalid' };
    }
    const chunkType = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    );
    if (chunkType === 'IDAT' && chunkLen > 0) {
      sawIdat = true;
    }
    offset += 12 + chunkLen;
    if (chunkType === 'IEND') {
      if (chunkLen !== 0 || offset !== bytes.length) {
        return { ok: false, reason: 'invalid' };
      }
      sawIend = true;
      break;
    }
  }

  if (!sawIdat || !sawIend) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, mimeType: 'image/png', width, height };
}

function skipGifSubBlocks(bytes: Uint8Array, startOffset: number): number | null {
  let offset = startOffset;
  let blocks = 0;
  while (offset < bytes.length && blocks < MAX_CONTAINER_CHUNKS) {
    blocks += 1;
    const subLen = bytes[offset++]!;
    if (subLen === 0) {
      return offset;
    }
    if (offset + subLen > bytes.length) {
      return null;
    }
    offset += subLen;
  }
  return null;
}

function parseGifContainer(bytes: Uint8Array): ContainerInspectResult | null {
  if (bytes.length < 6) return null;
  const header = String.fromCharCode(
    bytes[0] ?? 0,
    bytes[1] ?? 0,
    bytes[2] ?? 0,
    bytes[3] ?? 0,
    bytes[4] ?? 0,
    bytes[5] ?? 0
  );
  if (header !== 'GIF87a' && header !== 'GIF89a') return null;
  if (bytes.length < 14) return { ok: false, reason: 'invalid' };

  const width = readUInt16LE(bytes, 6);
  const height = readUInt16LE(bytes, 8);
  const packed = bytes[10]!;
  let offset = 13;

  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    if (offset + gctSize > bytes.length) return { ok: false, reason: 'invalid' };
    offset += gctSize;
  }

  let imageCount = 0;
  let sawTrailer = false;
  let blocks = 0;

  while (offset < bytes.length && blocks < MAX_CONTAINER_CHUNKS) {
    blocks += 1;
    const introducer = bytes[offset++]!;
    if (introducer === 0x3b) {
      sawTrailer = true;
      break;
    }
    if (introducer === 0x2c) {
      if (offset + 9 > bytes.length) return { ok: false, reason: 'invalid' };
      const imgPacked = bytes[offset + 8]!;
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (offset + lctSize > bytes.length) return { ok: false, reason: 'invalid' };
        offset += lctSize;
      }
      if (offset + 1 > bytes.length) return { ok: false, reason: 'invalid' };
      const lzwMinCodeSize = bytes[offset++]!;
      if (lzwMinCodeSize < 2 || lzwMinCodeSize > 12) return { ok: false, reason: 'invalid' };
      const nextOffset = skipGifSubBlocks(bytes, offset);
      if (nextOffset === null) return { ok: false, reason: 'invalid' };
      offset = nextOffset;
      imageCount += 1;
      if (imageCount > 1) {
        return { ok: false, reason: 'animated_unsupported', format: 'GIF' };
      }
      continue;
    }
    if (introducer === 0x21) {
      if (offset + 1 > bytes.length) return { ok: false, reason: 'invalid' };
      offset += 1; // extension label
      const nextOffset = skipGifSubBlocks(bytes, offset);
      if (nextOffset === null) return { ok: false, reason: 'invalid' };
      offset = nextOffset;
      continue;
    }
    return { ok: false, reason: 'invalid' };
  }

  if (!sawTrailer || imageCount !== 1) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, mimeType: 'image/gif', width, height };
}

function parseWebpContainer(bytes: Uint8Array): ContainerInspectResult | null {
  if (bytes.length < 12) return null;
  const riff = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  const webp = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
  if (riff !== 'RIFF' || webp !== 'WEBP') return null;

  const riffSize = readUInt32LE(bytes, 4);
  if (riffSize < 12 || 8 + riffSize !== bytes.length) {
    return { ok: false, reason: 'invalid' };
  }

  let offset = 12;
  let chunks = 0;
  let width = 0;
  let height = 0;
  let hasImageData = false;

  while (offset + 8 <= bytes.length && chunks < MAX_CONTAINER_CHUNKS) {
    chunks += 1;
    const fourcc = String.fromCharCode(
      bytes[offset]!,
      bytes[offset + 1]!,
      bytes[offset + 2]!,
      bytes[offset + 3]!
    );
    const chunkSize = readUInt32LE(bytes, offset + 4);
    const dataOffset = offset + 8;
    if (dataOffset + chunkSize > bytes.length) {
      return { ok: false, reason: 'invalid' };
    }

    if (fourcc === 'ANIM' || fourcc === 'ANMF') {
      return { ok: false, reason: 'animated_unsupported', format: 'WebP' };
    }

    if (fourcc === 'VP8X') {
      if (chunkSize < 10) return { ok: false, reason: 'invalid' };
      const flags = bytes[dataOffset]!;
      if ((flags & 0x02) !== 0) {
        return { ok: false, reason: 'animated_unsupported', format: 'WebP' };
      }
      width = 1 + ((bytes[dataOffset + 4] ?? 0) | ((bytes[dataOffset + 5] ?? 0) << 8) | ((bytes[dataOffset + 6] ?? 0) << 16));
      height = 1 + ((bytes[dataOffset + 7] ?? 0) | ((bytes[dataOffset + 8] ?? 0) << 8) | ((bytes[dataOffset + 9] ?? 0) << 16));
    } else if (fourcc === 'VP8 ') {
      if (chunkSize < 10) return { ok: false, reason: 'invalid' };
      if (bytes[dataOffset + 3] !== 0x9d || bytes[dataOffset + 4] !== 0x01 || bytes[dataOffset + 5] !== 0x2a) {
        return { ok: false, reason: 'invalid' };
      }
      if (!width || !height) {
        width = readUInt16LE(bytes, dataOffset + 6) & 0x3fff;
        height = readUInt16LE(bytes, dataOffset + 8) & 0x3fff;
      }
      hasImageData = true;
    } else if (fourcc === 'VP8L') {
      if (chunkSize < 5 || bytes[dataOffset] !== 0x2f) {
        return { ok: false, reason: 'invalid' };
      }
      const b0 = bytes[dataOffset + 1] ?? 0;
      const b1 = bytes[dataOffset + 2] ?? 0;
      const b2 = bytes[dataOffset + 3] ?? 0;
      const b3 = bytes[dataOffset + 4] ?? 0;
      if (!width || !height) {
        width = 1 + (((b1 & 0x3f) << 8) | b0);
        height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      }
      hasImageData = true;
    }

    offset = dataOffset + chunkSize + (chunkSize % 2);
  }

  if (!hasImageData || width < 1 || height < 1 || offset !== bytes.length) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, mimeType: 'image/webp', width, height };
}

function parseJpegContainer(bytes: Uint8Array): ContainerInspectResult | null {
  if (bytes.length < 3) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  if (bytes.length < 16) return { ok: false, reason: 'invalid' };
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return { ok: false, reason: 'invalid' };
  }

  let offset = 2;
  let segments = 0;
  let sofWidth = 0;
  let sofHeight = 0;
  let foundSof = false;
  let foundSos = false;

  while (offset < bytes.length && segments < MAX_CONTAINER_CHUNKS) {
    segments += 1;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset++]!;
    if (marker === 0xd9) {
      break;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (offset + 2 > bytes.length) return { ok: false, reason: 'invalid' };
    const segLen = readUInt16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) {
      return { ok: false, reason: 'invalid' };
    }
    if (marker === 0xda) {
      if (!foundSof || segLen < 6) return { ok: false, reason: 'invalid' };
      const scanStart = offset + segLen;
      if (bytes.length - scanStart <= 2) return { ok: false, reason: 'invalid' };
      foundSos = true;
      break;
    }
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 8 || offset + 8 > bytes.length) return { ok: false, reason: 'invalid' };
      sofHeight = readUInt16BE(bytes, offset + 3);
      sofWidth = readUInt16BE(bytes, offset + 5);
      const components = bytes[offset + 7]!;
      if (components < 1) return { ok: false, reason: 'invalid' };
      foundSof = true;
    }
    offset += segLen;
  }

  if (!foundSof || !foundSos) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, mimeType: 'image/jpeg', width: sofWidth, height: sofHeight };
}

function inspectImageContainer(bytes: Uint8Array): ContainerInspectResult {
  return (
    parsePngContainer(bytes) ??
    parseJpegContainer(bytes) ??
    parseWebpContainer(bytes) ??
    parseGifContainer(bytes) ?? { ok: false, reason: 'invalid' }
  );
}

/**
 * Validates untrusted image payloads before expensive processing or external provider calls.
 * Checks MIME type, remote-URL rejection, strict base64 syntax, declared vs. decoded byte size,
 * actual container magic bytes, and decoded image dimensions/pixel limits.
 */
export function validateImagePayloads(rawImages: unknown): ImageValidationResult {
  if (rawImages === undefined) {
    return { ok: true, images: [], totalBytes: 0 };
  }
  if (!Array.isArray(rawImages)) {
    return failValidation('Image payloads must be provided as an array.');
  }
  if (rawImages.length > ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_ATTACHMENTS) {
    return failValidation(
      `Image attachments exceed the maximum of ${ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_ATTACHMENTS} images per request.`,
      'PAYLOAD_TOO_LARGE'
    );
  }

  const validated: ValidatedImagePayload[] = [];
  let totalBytes = 0;

  for (let i = 0; i < rawImages.length; i++) {
    const rawItem = rawImages[i];
    if (!isRecord(rawItem)) {
      return failValidation(`Image payload at index ${i} must be an object.`);
    }

    const item = rawItem as Partial<ImageAttachmentPayload>;
    if (typeof item.id !== 'string' || !item.id.trim()) {
      return failValidation(`Image payload at index ${i} requires a non-empty id.`);
    }
    if (typeof item.name !== 'string' || !item.name.trim()) {
      return failValidation(`Image payload at index ${i} requires a non-empty name.`);
    }

    const detail = item.detail ?? 'auto';
    if (detail !== 'auto' && detail !== 'low' && detail !== 'high') {
      return failValidation(`Image payload "${item.name}" has invalid detail mode.`);
    }

    const sourceRole = item.sourceRole ?? 'uploaded_image';
    if (sourceRole !== 'uploaded_image' || 'pageNumber' in item) {
      return failValidation(`Image payload "${item.name}" has invalid sourceRole.`);
    }

    let rawDeclaredMime: string | undefined =
      typeof item.mimeType === 'string' && item.mimeType.trim() ? item.mimeType.trim() : undefined;
    let rawBase64 = '';

    if (typeof item.dataUrl === 'string' && item.dataUrl.trim()) {
      const trimmedUrl = item.dataUrl.trim();
      if (REMOTE_OR_LOCAL_URI_PATTERN.test(trimmedUrl)) {
        return failValidation(
          `Image payload "${item.name}" cannot reference external or local file URLs; provide validated inline base64 data.`
        );
      }
      if (!trimmedUrl.startsWith('data:')) {
        return failValidation(`Image payload "${item.name}" dataUrl must be a valid base64 data URI.`);
      }
      const commaIdx = trimmedUrl.indexOf(',');
      if (commaIdx === -1) {
        return failValidation(`Image payload "${item.name}" dataUrl is malformed.`);
      }
      const header = trimmedUrl.slice(5, commaIdx);
      const headerParts = header.split(';').map((p) => p.trim().toLowerCase());
      const headerMime = headerParts[0];
      if (!headerMime || !headerParts.includes('base64')) {
        return failValidation(
          `Image payload "${item.name}" dataUrl must explicitly declare an image MIME type and base64 encoding.`
        );
      }
      if (rawDeclaredMime && normalizeDeclaredMime(rawDeclaredMime) !== normalizeDeclaredMime(headerMime)) {
        return failValidation(
          `Image payload "${item.name}" declared MIME type "${rawDeclaredMime}" conflicts with data URI MIME "${headerMime}".`
        );
      }
      rawDeclaredMime = headerMime;
      rawBase64 = trimmedUrl.slice(commaIdx + 1);
    } else if (typeof item.base64 === 'string') {
      rawBase64 = item.base64;
      if (!rawDeclaredMime) {
        return failValidation(
          `Image payload "${item.name}" must specify mimeType when providing raw base64.`
        );
      }
    } else {
      return failValidation(`Image payload "${item.name}" requires non-empty dataUrl or base64 data.`);
    }

    if (!rawDeclaredMime) {
      return failValidation(`Image payload "${item.name}" is missing a supported image MIME type.`);
    }

    const declaredMime = normalizeDeclaredMime(rawDeclaredMime);
    if (!declaredMime) {
      return failValidation(
        `Unsupported image format "${rawDeclaredMime}". Supported formats: JPEG, PNG, WebP, GIF.`
      );
    }

    const compactBase64 = rawBase64.replace(/\s+/g, '');
    if (!compactBase64) {
      return failValidation(`Image payload "${item.name}" cannot be empty.`);
    }
    if (compactBase64.length > ARTIFACT_VALIDATION_LIMITS.MAX_BASE64_CHARS) {
      return failValidation(
        `Image payload "${item.name}" exceeds maximum allowed encoded size.`,
        'PAYLOAD_TOO_LARGE'
      );
    }
    if (compactBase64.length % 4 !== 0 || !STRICT_BASE64_PATTERN.test(compactBase64)) {
      return failValidation(`Image payload "${item.name}" contains malformed base64 data.`);
    }

    const decoded = Buffer.from(compactBase64, 'base64');
    if (decoded.byteLength === 0) {
      return failValidation(`Image payload "${item.name}" decoded to 0 bytes.`);
    }
    if (decoded.byteLength > ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_BYTES) {
      return failValidation(
        `Image "${item.name}" exceeds the maximum decoded size of ${ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_BYTES} bytes.`,
        'PAYLOAD_TOO_LARGE'
      );
    }

    if (item.sizeBytes !== undefined) {
      if (
        typeof item.sizeBytes !== 'number' ||
        !Number.isInteger(item.sizeBytes) ||
        item.sizeBytes < 0 ||
        item.sizeBytes !== decoded.byteLength
      ) {
        return failValidation(
          `Image "${item.name}" declared sizeBytes (${String(item.sizeBytes)}) does not match actual decoded byte length (${decoded.byteLength}).`
        );
      }
    }

    totalBytes += decoded.byteLength;
    if (totalBytes > ARTIFACT_VALIDATION_LIMITS.MAX_TOTAL_IMAGE_BYTES) {
      return failValidation(
        `Combined image payloads exceed the maximum total limit of ${ARTIFACT_VALIDATION_LIMITS.MAX_TOTAL_IMAGE_BYTES} bytes.`,
        'PAYLOAD_TOO_LARGE'
      );
    }

    const container = inspectImageContainer(decoded);
    if (!container.ok) {
      if (container.reason === 'animated_unsupported') {
        return failValidation(
          `Animated ${container.format ?? 'image'} files are not supported; provide a static single-frame image.`
        );
      }
      return failValidation(
        `Image "${item.name}" bytes do not match a valid static JPEG, PNG, WebP, or GIF image container.`
      );
    }
    if (container.mimeType !== declaredMime) {
      return failValidation(
        `Image "${item.name}" declared MIME type (${declaredMime}) does not match actual file signature (${container.mimeType}).`
      );
    }

    if (
      container.width < ARTIFACT_VALIDATION_LIMITS.MIN_IMAGE_DIMENSION ||
      container.height < ARTIFACT_VALIDATION_LIMITS.MIN_IMAGE_DIMENSION
    ) {
      return failValidation(
        `Image "${item.name}" has invalid zero or negative dimensions (${container.width}×${container.height}).`
      );
    }

    if (
      container.width > ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_WIDTH ||
      container.height > ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_HEIGHT ||
      container.width * container.height > ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_PIXELS
    ) {
      return failValidation(
        `Image "${item.name}" dimensions (${container.width}×${container.height}) exceed maximum allowed ${ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_WIDTH}×${ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_HEIGHT} (${ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_PIXELS} pixels).`,
        'PAYLOAD_TOO_LARGE'
      );
    }

    const sha256 = createHash('sha256').update(decoded).digest('hex');

    validated.push({
      id: item.id.trim().slice(0, 128),
      name: item.name.trim().slice(0, 256),
      mimeType: container.mimeType,
      base64: compactBase64,
      sizeBytes: decoded.byteLength,
      width: container.width,
      height: container.height,
      sha256,
      detail,
      sourceRole,
      ...(typeof item.sourceArtifactId === 'string' && item.sourceArtifactId.trim()
        ? { sourceArtifactId: item.sourceArtifactId.trim().slice(0, 128) }
        : {}),
    });
  }

  return {
    ok: true,
    images: validated,
    totalBytes,
  };
}
