import { REQUEST_LIMITS } from '../../../shared/contracts.js';
import type {
  AttachmentReference,
  ImageAttachmentPayload,
  SupportedImageMimeType,
  ValidatedImagePayload,
} from '../../../shared/contracts.js';

export const ARTIFACT_VALIDATION_LIMITS = {
  MAX_IMAGE_ATTACHMENTS: REQUEST_LIMITS.MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_BYTES: 2_400_000, // ~2.4 MB decoded (~3.2 MB base64) within 4.5 MB Vercel request body limit
  MAX_TOTAL_IMAGE_BYTES: REQUEST_LIMITS.MAX_TOTAL_IMAGE_BYTES, // ~2.7 MB total decoded (~3.6 MB base64 + JSON/history/evidence < 4.0 MB)
  MAX_BASE64_CHARS: 3_650_000, // bounded before Buffer.from decoding
  MIN_IMAGE_DIMENSION: 1,
  MAX_IMAGE_WIDTH: 4096,
  MAX_IMAGE_HEIGHT: 4096,
  MAX_IMAGE_PIXELS: 16_777_216, // 4096 * 4096
} as const;

export interface ImageValidationSuccess {
  readonly ok: true;
  readonly images: readonly ValidatedImagePayload[];
  readonly totalBytes: number;
}

export interface ImageValidationFailure {
  readonly ok: false;
  readonly code: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE';
  readonly message: string;
}

export type ImageValidationResult = ImageValidationSuccess | ImageValidationFailure;

export type MultimodalArtifactCategory =
  | 'component_photo'
  | 'schematic_diagram'
  | 'breadboard_pcb'
  | 'instrument_waveform'
  | 'datasheet'
  | 'lab_manual_or_exam'
  | 'general_visual';

export interface ArtifactClassification {
  readonly categories: readonly MultimodalArtifactCategory[];
  readonly isComponentRecognition: boolean;
  readonly isSchematicOrCircuit: boolean;
  readonly isBreadboardOrPcb: boolean;
  readonly isInstrumentOrWaveform: boolean;
  readonly isDatasheetQuery: boolean;
  readonly isTroubleshooting: boolean;
  readonly isSafetySensitive: boolean;
}

export interface VisualEvidenceEntry {
  readonly id: string;
  readonly name: string;
  readonly mimeType: SupportedImageMimeType;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
  readonly sourceRole: 'uploaded_image';
  readonly sourceArtifactId?: string;
  readonly detail: 'auto' | 'low' | 'high';
  readonly providerImageIndex: number;
}

export interface VisualEvidenceBundle {
  readonly imagesForProvider: readonly ValidatedImagePayload[];
  readonly entries: readonly VisualEvidenceEntry[];
  readonly duplicateCount: number;
  readonly provenanceSummaryText: string;
  readonly systemProvenanceText?: string;
}

export interface RawImageValidationInput {
  readonly images?: readonly ImageAttachmentPayload[];
  readonly attachments?: readonly AttachmentReference[];
}
