import type { SupportedImageMimeType } from '../../shared/contracts.ts';

export interface ImageDraft {
  readonly file: File;
  readonly previewUrl: string;
}

export interface SessionArtifact {
  id: string;
  name: string;
  type: 'image';
  mimeType: string;
  size: number;
  availability: 'accessible' | 'ejected' | 'missing';
  createdAt: number;
  file?: File;
  previewUrl?: string;
  dataUrl?: string | null;
}

export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

export function isSupportedImageMimeType(mimeType: string): mimeType is SupportedImageMimeType {
  return IMAGE_ACCEPT.split(',').includes(mimeType);
}

export function isSupportedImageDataUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' &&
    /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(value);
}

export function isImageFile(file: File): boolean {
  return isSupportedImageMimeType(file.type) && file.size > 0;
}
