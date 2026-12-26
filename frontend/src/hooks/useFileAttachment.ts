import { useState, useCallback, useRef } from 'react';
import { REQUEST_LIMITS } from '../../shared/contracts';
import { isImageFile, MAX_FILE_SIZE_BYTES, type ImageDraft } from '../utils/imageAttachments';

export function useFileAttachment({
  onFileSelect,
  onError,
}: {
  onFileSelect: (file: File, previewUrl: string) => void;
  onError: (message: string) => void;
}) {
  const [attachments, setAttachments] = useState<readonly ImageDraft[]>([]);
  const draftRef = useRef(attachments);

  const updateDraft = useCallback((next: readonly ImageDraft[]) => {
    draftRef.current = next;
    setAttachments(next);
  }, []);

  const attachFiles = useCallback((files: readonly File[]) => {
    const next = [...draftRef.current];
    let error = '';
    for (const file of files) {
      if (!isImageFile(file)) {
        error = 'Unsupported attachment. Use a JPG, PNG, WebP, or GIF image.';
        continue;
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        error = 'Images must be 10 MB or smaller.';
        continue;
      }
      if (next.length >= REQUEST_LIMITS.MAX_IMAGE_ATTACHMENTS) {
        error = `Attach up to ${REQUEST_LIMITS.MAX_IMAGE_ATTACHMENTS} images per message.`;
        break;
      }
      const previewUrl = URL.createObjectURL(file);
      next.push({ file, previewUrl });
      onFileSelect(file, previewUrl);
    }
    updateDraft(next);
    if (error) onError(error);
  }, [onError, onFileSelect, updateDraft]);

  const removeAttachment = useCallback((previewUrl: string) => {
    updateDraft(draftRef.current.filter((draft) => draft.previewUrl !== previewUrl));
  }, [updateDraft]);

  const clearAttachments = useCallback(() => updateDraft([]), [updateDraft]);

  const restoreAttachments = useCallback((drafts: readonly ImageDraft[]) => {
    if (draftRef.current.length > 0) return false;
    updateDraft(drafts);
    return true;
  }, [updateDraft]);

  const replaceAttachments = useCallback((drafts: readonly ImageDraft[]) => {
    updateDraft(drafts);
  }, [updateDraft]);

  return { attachments, attachFiles, removeAttachment, clearAttachments, restoreAttachments, replaceAttachments };
}
