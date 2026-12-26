import {
  REQUEST_LIMITS,
  type AttachmentReference,
  type EvidenceReference,
  type ImageAttachmentPayload,
  type ResponseNotice,
} from '../../shared/contracts.ts';
import type { SessionArtifact } from './imageAttachments.ts';
import type { PreparedImageTransport } from './transportBudget.ts';

export function buildAttachmentReferences(
  artifacts: readonly SessionArtifact[],
  images: readonly VisionImageInput[],
  activeArtifactId: string | null,
  options: { readonly includeActiveArtifact?: boolean } = {}
): AttachmentReference[] {
  const imageIds = new Set(
    images.map((image) => image.sourceArtifactId).filter((id): id is string => Boolean(id))
  );
  const useActiveArtifactFallback =
    options.includeActiveArtifact !== false && images.length === 0;
  const referenced = artifacts.filter((artifact) => imageIds.has(artifact.id));
  const remaining = artifacts.filter((artifact) => !imageIds.has(artifact.id));
  return [...referenced, ...remaining].slice(0, REQUEST_LIMITS.MAX_ATTACHMENTS).map((artifact) => ({
    id: artifact.id,
    name: artifact.name,
    type: 'image',
    mimeType: artifact.mimeType,
    active:
      artifact.availability === 'accessible' &&
      (imageIds.has(artifact.id) || (useActiveArtifactFallback && artifact.id === activeArtifactId)),
    sourceRole: 'uploaded_image',
  }));
}

export interface CombineEvidenceResult {
  readonly evidence: EvidenceReference[];
  readonly notices: ResponseNotice[];
  readonly omittedSupplementalContext: boolean;
  readonly truncatedCount: number;
}

/**
 * Combines user-supplied excerpts with optional supplemental session context
 * while strictly enforcing MAX_EVIDENCE_ITEMS, MAX_EVIDENCE_EXCERPT_CHARS, and
 * MAX_EVIDENCE_TOTAL_CHARS. Prioritizes user-supplied excerpts and truthfully
 * reports when supplemental context or excess excerpts are bounded/omitted.
 */
export function combineEvidenceWithBudget(
  primaryEvidence: readonly EvidenceReference[],
  supplementalContextText?: string,
  options: {
    readonly maxItems?: number;
    readonly maxExcerptChars?: number;
    readonly maxTotalChars?: number;
  } = {}
): CombineEvidenceResult {
  const maxItems = Math.min(options.maxItems ?? REQUEST_LIMITS.MAX_EVIDENCE_ITEMS, REQUEST_LIMITS.MAX_EVIDENCE_ITEMS);
  const maxExcerptChars = Math.min(
    options.maxExcerptChars ?? REQUEST_LIMITS.MAX_EVIDENCE_EXCERPT_CHARS,
    REQUEST_LIMITS.MAX_EVIDENCE_EXCERPT_CHARS
  );
  const maxTotalChars = Math.min(
    options.maxTotalChars ?? REQUEST_LIMITS.MAX_EVIDENCE_TOTAL_CHARS,
    REQUEST_LIMITS.MAX_EVIDENCE_TOTAL_CHARS
  );

  const evidence: EvidenceReference[] = [];
  let totalChars = 0;
  let truncatedCount = 0;

  for (let idx = 0; idx < primaryEvidence.length; idx++) {
    const item = primaryEvidence[idx]!;
    if (evidence.length >= maxItems) {
      truncatedCount += primaryEvidence.length - idx;
      break;
    }
    const rawExcerpt = (item.excerpt || '').trim();
    if (!rawExcerpt) continue;

    const remainingBudget = maxTotalChars - totalChars;
    if (remainingBudget <= 0) {
      truncatedCount += primaryEvidence.length - idx;
      break;
    }

    const excerptLimit = Math.min(maxExcerptChars, remainingBudget);
    const excerpt = rawExcerpt.slice(0, excerptLimit);
    if (excerpt.length < rawExcerpt.length) {
      truncatedCount += 1;
    }

    evidence.push({ ...item, excerpt });
    totalChars += excerpt.length;
  }

  const notices: ResponseNotice[] = [];
  if (truncatedCount > 0) {
    notices.push({
      kind: 'limitation',
      message: `${truncatedCount} evidence excerpt(s) were bounded to fit request evidence limits.`,
    });
  }

  let omittedSupplementalContext = false;
  const trimmedContext = supplementalContextText?.trim();
  if (trimmedContext) {
    const remainingBudget = maxTotalChars - totalChars;
    if (evidence.length >= maxItems || remainingBudget <= 0) {
      omittedSupplementalContext = true;
      notices.push({
        kind: 'limitation',
        message: 'Supplemental session context was omitted to stay within evidence request limits.',
      });
    } else {
      const allowedLen = Math.min(maxExcerptChars, remainingBudget);
      const bounded = trimmedContext.slice(0, allowedLen);
      evidence.push({
        artifactId: 'session-context-note',
        artifactName: 'session_context',
        excerpt: bounded,
        extractionMethod: 'user_excerpt',
      });
      if (bounded.length < trimmedContext.length) {
        notices.push({
          kind: 'limitation',
          message: 'Supplemental session context was truncated to fit evidence request limits.',
        });
      }
    }
  }

  return {
    evidence,
    notices,
    omittedSupplementalContext,
    truncatedCount,
  };
}

export interface VisionImageInput {
  readonly source: File | Blob | string;
  readonly sourceArtifactId?: string;
  readonly name: string;
}

export interface BuildVisionPayloadsResult {
  readonly images: ImageAttachmentPayload[];
  readonly notices: ResponseNotice[];
}

/**
 * Prepares image payloads with source associations and a bounded share of the request budget.
 */
export async function buildVisionImagePayloads(
  inputs: readonly VisionImageInput[],
  prepareImage: (source: File | Blob | string, options?: { readonly maxImageBytes?: number }) => Promise<PreparedImageTransport>,
  signal?: AbortSignal
): Promise<BuildVisionPayloadsResult> {
  const images: ImageAttachmentPayload[] = [];
  const notices: ResponseNotice[] = [];

  for (let idx = 0; idx < inputs.length; idx++) {
    signal?.throwIfAborted();
    const item = inputs[idx]!;
    const prepared = await prepareImage(item.source, {
      maxImageBytes: Math.min(2_200_000, Math.floor(REQUEST_LIMITS.MAX_TOTAL_IMAGE_BYTES / inputs.length)),
    });
    signal?.throwIfAborted();
    images.push({
      id: item.sourceArtifactId ? `img-${item.sourceArtifactId}-${idx}` : `img-primary-${idx}`,
      name: item.name,
      dataUrl: prepared.dataUrl,
      mimeType: prepared.mimeType,
      sizeBytes: prepared.sizeBytes,
      sourceRole: 'uploaded_image',
      ...(item.sourceArtifactId ? { sourceArtifactId: item.sourceArtifactId } : {}),
    });

    if (prepared.transformationNote) {
      notices.push({ kind: 'operational', message: prepared.transformationNote });
    }
  }

  return { images, notices };
}
