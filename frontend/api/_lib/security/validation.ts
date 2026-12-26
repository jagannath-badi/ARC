import {
  REQUEST_LIMITS,
  type ArcRequestEnvelope,
  type ArcResponseStyle,
  type AttachmentReference,
  type ConversationTurn,
  type EvidenceReference,
  type NormalizedProviderError,
  type PresentationPreference,
  type RequestModality,
  type ResponseDepth,
  type ResponsePreferences,
  type ValidatedArcRequest,
} from '../../../shared/contracts.js';
import { ARTIFACT_VALIDATION_LIMITS, validateImagePayloads } from '../multimodal/index.js';
import {
  isNonStrictPrivacyMode,
  validateMemoryContextPayload,
  type MemoryContextPayload,
  type PrivacyMode,
} from '../../../shared/memory.js';

export const SERVER_MEMORY_CONTEXT_ENABLED = false;

export interface ValidateRequestEnvelopeOptions {
  readonly allowMemoryContext?: boolean;
  readonly privacyMode?: PrivacyMode;
}

const ALLOWED_STYLES: ReadonlySet<ArcResponseStyle> = new Set([
  'academic',
  'guided',
  'natural',
  'concise',
  'engineer',
]);

const ALLOWED_DEPTHS: ReadonlySet<ResponseDepth> = new Set(['auto', 'concise', 'detailed']);

const ALLOWED_PRESENTATIONS: ReadonlySet<PresentationPreference> = new Set([
  'auto',
  'text-only',
  'visual',
]);



const SPOOFABLE_IDENTITY_KEYS = new Set(['userId', 'ownerId', 'tenantId', 'user_id', 'owner_id']);

const FORBIDDEN_ENDPOINT_OVERRIDE_KEYS = new Set([
  'provider',
  'model_id',
  'modelId',
  'baseUrl',
  'base_url',
  'endpoint',
  'apiUrl',
  'api_url',
  'apiKey',
  'api_key',
]);

export type ValidationResult =
  | { readonly ok: true; readonly request: ValidatedArcRequest }
  | { readonly ok: false; readonly error: NormalizedProviderError };

function validationFailure(
  message: string,
  code: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_CAPABILITY' = 'VALIDATION_ERROR'
): ValidationResult {
  return {
    ok: false,
    error: {
      code,
      message,
      httpStatus: code === 'PAYLOAD_TOO_LARGE' ? 413 : code === 'UNSUPPORTED_CAPABILITY' ? 501 : 400,
      retryable: false,
      afterPartialStream: false,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePreferences(raw: unknown): ResponsePreferences | null {
  if (raw === undefined) {
    return { style: 'natural', depth: 'auto', presentation: 'auto' };
  }
  if (!isRecord(raw)) return null;

  const rawStyle = typeof raw.style === 'string' ? raw.style.trim().toLowerCase() : 'natural';
  const style = ALLOWED_STYLES.has(rawStyle as ArcResponseStyle)
    ? (rawStyle as ArcResponseStyle)
    : null;
  if (!style) return null;

  const rawDepth = typeof raw.depth === 'string' ? raw.depth.trim().toLowerCase() : 'auto';
  const depth = ALLOWED_DEPTHS.has(rawDepth as ResponseDepth)
    ? (rawDepth as ResponseDepth)
    : null;
  if (!depth) return null;

  const rawPresentation =
    typeof raw.presentation === 'string' ? raw.presentation.trim().toLowerCase() : 'auto';
  const presentation = ALLOWED_PRESENTATIONS.has(rawPresentation as PresentationPreference)
    ? (rawPresentation as PresentationPreference)
    : null;
  if (!presentation) return null;

  if (raw.delivery !== undefined && raw.delivery !== 'live') return null;
  return { style, depth, presentation, ...(raw.delivery === 'live' ? { delivery: raw.delivery } : {}) };
}

function validateHistory(rawContext: unknown):
  | { readonly ok: true; readonly sessionId?: string; readonly history: ConversationTurn[] }
  | { readonly ok: false; readonly result: ValidationResult } {
  if (rawContext === undefined) {
    return { ok: true, history: [] };
  }
  if (!isRecord(rawContext)) {
    return { ok: false, result: validationFailure('Request context must be an object.') };
  }

  const sessionId =
    typeof rawContext.sessionId === 'string' && rawContext.sessionId.trim()
      ? rawContext.sessionId.trim().slice(0, 128)
      : undefined;

  if (rawContext.history === undefined) {
    return { ok: true, sessionId, history: [] };
  }
  if (!Array.isArray(rawContext.history)) {
    return { ok: false, result: validationFailure('Conversation history must be an array.') };
  }
  if (rawContext.history.length > REQUEST_LIMITS.MAX_HISTORY_TURNS) {
    return {
      ok: false,
      result: validationFailure(
        `Conversation history exceeds the maximum of ${REQUEST_LIMITS.MAX_HISTORY_TURNS} turns.`,
        'PAYLOAD_TOO_LARGE'
      ),
    };
  }

  const history: ConversationTurn[] = [];
  let totalChars = 0;

  for (let i = 0; i < rawContext.history.length; i++) {
    const turn = rawContext.history[i];
    if (!isRecord(turn)) {
      return { ok: false, result: validationFailure(`History entry at index ${i} must be an object.`) };
    }
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      return {
        ok: false,
        result: validationFailure(`History entry at index ${i} has invalid role.`),
      };
    }
    if (typeof turn.content !== 'string' || !turn.content.trim()) {
      return {
        ok: false,
        result: validationFailure(`History entry at index ${i} must contain non-empty text content.`),
      };
    }
    if (turn.content.length > REQUEST_LIMITS.MAX_HISTORY_TURN_CHARS) {
      return {
        ok: false,
        result: validationFailure(
          `History entry at index ${i} exceeds ${REQUEST_LIMITS.MAX_HISTORY_TURN_CHARS} characters.`,
          'PAYLOAD_TOO_LARGE'
        ),
      };
    }

    totalChars += turn.content.length;
    if (totalChars > REQUEST_LIMITS.MAX_HISTORY_TOTAL_CHARS) {
      return {
        ok: false,
        result: validationFailure(
          `Total conversation history exceeds ${REQUEST_LIMITS.MAX_HISTORY_TOTAL_CHARS} characters.`,
          'PAYLOAD_TOO_LARGE'
        ),
      };
    }

    history.push({
      role: turn.role,
      content: turn.content.trim(),
      ...(typeof turn.id === 'string' && turn.id.trim() ? { id: turn.id.trim().slice(0, 128) } : {}),
    });
  }

  return { ok: true, sessionId, history };
}

function validateAttachments(raw: unknown):
  | { readonly ok: true; readonly attachments: AttachmentReference[] }
  | { readonly ok: false; readonly result: ValidationResult } {
  if (raw === undefined) return { ok: true, attachments: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, result: validationFailure('Attachments must be an array.') };
  }
  if (raw.length > REQUEST_LIMITS.MAX_ATTACHMENTS) {
    return {
      ok: false,
      result: validationFailure(
        `Attachments exceed the maximum of ${REQUEST_LIMITS.MAX_ATTACHMENTS} items.`,
        'PAYLOAD_TOO_LARGE'
      ),
    };
  }

  const attachments: AttachmentReference[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) {
      return { ok: false, result: validationFailure(`Attachment at index ${i} must be an object.`) };
    }
    if (typeof item.id !== 'string' || !item.id.trim()) {
      return { ok: false, result: validationFailure(`Attachment at index ${i} requires a valid id.`) };
    }
    const normalizedId = item.id.trim().slice(0, 128);
    if (seenIds.has(normalizedId)) {
      return {
        ok: false,
        result: validationFailure(`Duplicate attachment id "${normalizedId}" is not permitted.`),
      };
    }
    seenIds.add(normalizedId);
    if (typeof item.name !== 'string' || !item.name.trim()) {
      return { ok: false, result: validationFailure(`Attachment at index ${i} requires a valid name.`) };
    }
    if (item.type !== 'image') {
      return { ok: false, result: validationFailure(`Attachment at index ${i} has unsupported type. Only image attachments are accepted.`) };
    }

    if (item.mimeType !== undefined &&
        (typeof item.mimeType !== 'string' || !/^image\/(?:jpeg|png|webp|gif)$/i.test(item.mimeType))) {
      return { ok: false, result: validationFailure(`Attachment at index ${i} has an unsupported image MIME type.`) };
    }
    if ((item.sourceRole !== undefined && item.sourceRole !== 'uploaded_image') ||
        ['pageCount', 'pageNumber', 'isScanned', 'extractedTextAvailable'].some((key) => key in item)) {
      return { ok: false, result: validationFailure(`Attachment at index ${i} has unsupported image metadata.`) };
    }

    const maxDeclaredBytes = ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_BYTES;
    if (
      item.sizeBytes !== undefined &&
      (typeof item.sizeBytes !== 'number' ||
        !Number.isFinite(item.sizeBytes) ||
        item.sizeBytes < 0 ||
        item.sizeBytes > maxDeclaredBytes)
    ) {
      return {
        ok: false,
        result: validationFailure(
          `Attachment at index ${i} sizeBytes exceeds allowed limit (${maxDeclaredBytes} bytes).`,
          'PAYLOAD_TOO_LARGE'
        ),
      };
    }

    attachments.push({
      id: item.id.trim().slice(0, 128),
      name: item.name.trim().slice(0, 256),
      type: item.type,
      ...(typeof item.mimeType === 'string' && item.mimeType.trim()
        ? { mimeType: item.mimeType.trim().slice(0, 128) }
        : {}),
      ...(typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0
        ? { sizeBytes: item.sizeBytes }
        : {}),
      ...(typeof item.active === 'boolean' ? { active: item.active } : {}),
      ...(item.sourceRole === 'uploaded_image' ? { sourceRole: item.sourceRole } : {}),
    });
  }

  return { ok: true, attachments };
}

function validateEvidence(raw: unknown):
  | { readonly ok: true; readonly evidence: EvidenceReference[] }
  | { readonly ok: false; readonly result: ValidationResult } {
  if (raw === undefined) return { ok: true, evidence: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, result: validationFailure('Evidence references must be an array.') };
  }
  if (raw.length > REQUEST_LIMITS.MAX_EVIDENCE_ITEMS) {
    return {
      ok: false,
      result: validationFailure(
        `Evidence references exceed the maximum of ${REQUEST_LIMITS.MAX_EVIDENCE_ITEMS} items.`,
        'PAYLOAD_TOO_LARGE'
      ),
    };
  }

  const evidence: EvidenceReference[] = [];
  let totalChars = 0;

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) {
      return { ok: false, result: validationFailure(`Evidence entry at index ${i} must be an object.`) };
    }
    if (typeof item.artifactId !== 'string' || !item.artifactId.trim()) {
      return { ok: false, result: validationFailure(`Evidence entry at index ${i} requires artifactId.`) };
    }
    if (typeof item.artifactName !== 'string' || !item.artifactName.trim()) {
      return { ok: false, result: validationFailure(`Evidence entry at index ${i} requires artifactName.`) };
    }
    if (typeof item.excerpt !== 'string' || !item.excerpt.trim()) {
      return { ok: false, result: validationFailure(`Evidence entry at index ${i} requires non-empty excerpt.`) };
    }
    if (item.excerpt.length > REQUEST_LIMITS.MAX_EVIDENCE_EXCERPT_CHARS) {
      return {
        ok: false,
        result: validationFailure(
          `Evidence excerpt at index ${i} exceeds ${REQUEST_LIMITS.MAX_EVIDENCE_EXCERPT_CHARS} characters.`,
          'PAYLOAD_TOO_LARGE'
        ),
      };
    }

    totalChars += item.excerpt.length;
    if (totalChars > REQUEST_LIMITS.MAX_EVIDENCE_TOTAL_CHARS) {
      return {
        ok: false,
        result: validationFailure(
          `Total evidence payload exceeds ${REQUEST_LIMITS.MAX_EVIDENCE_TOTAL_CHARS} characters.`,
          'PAYLOAD_TOO_LARGE'
        ),
      };
    }

    if (['page', 'chunkIndex', 'sectionHeading', 'tableId', 'equationRef', 'sourceKind'].some((key) => key in item) ||
        (item.extractionMethod !== undefined &&
          item.extractionMethod !== 'user_excerpt' && item.extractionMethod !== 'image_visible_text')) {
      return { ok: false, result: validationFailure('Only user excerpts and visible image text are supported as supplemental evidence.') };
    }

    evidence.push({
      artifactId: item.artifactId.trim().slice(0, 128),
      artifactName: item.artifactName.trim().slice(0, 256),
      excerpt: item.excerpt.trim(),
      ...(item.extractionMethod ? { extractionMethod: item.extractionMethod } : {}),
    });
  }

  return { ok: true, evidence };
}

/**
 * Validates and bounds untrusted request envelopes at the orchestrator trust boundary.
 */
export function validateRequestEnvelope(
  raw: unknown,
  options: ValidateRequestEnvelopeOptions = {}
): ValidationResult {
  if (!isRecord(raw)) {
    return validationFailure('Request payload must be a JSON object.');
  }

  for (const key of Object.keys(raw)) {
    if (SPOOFABLE_IDENTITY_KEYS.has(key)) {
      return validationFailure(
        `Client-supplied identity field "${key}" is not accepted.`
      );
    }
    if (FORBIDDEN_ENDPOINT_OVERRIDE_KEYS.has(key)) {
      return validationFailure(
        `Client-supplied routing or endpoint field "${key}" is not permitted; endpoints and routing are operator-controlled.`
      );
    }
  }

  const envelope = raw as Partial<ArcRequestEnvelope> & Record<string, unknown>;

  if (envelope.model !== undefined && envelope.model !== 'auto') {
    return validationFailure(
      'Manual model selection is not supported; model must be omitted or set to "auto".'
    );
  }

  const requestedModality = envelope.modality;
  if (requestedModality !== undefined && requestedModality !== 'text' && requestedModality !== 'vision') {
    return validationFailure(`Unsupported request modality "${String(requestedModality)}".`);
  }

  if (typeof envelope.message !== 'string' || !envelope.message.trim()) {
    return validationFailure('"message" is required and must be a non-empty string.');
  }
  const message = envelope.message.trim();
  if (message.length > REQUEST_LIMITS.MAX_MESSAGE_CHARS) {
    return validationFailure(
      `"message" exceeds the maximum length of ${REQUEST_LIMITS.MAX_MESSAGE_CHARS} characters.`,
      'PAYLOAD_TOO_LARGE'
    );
  }

  const historyResult = validateHistory(envelope.context);
  if (!historyResult.ok) return historyResult.result;

  if ('document_evidence' in envelope || 'documentEvidence' in envelope) {
    return validationFailure('Document attachments are unavailable. Paste text or attach an image.');
  }

  const attachmentsResult = validateAttachments(envelope.attachments);
  if (!attachmentsResult.ok) return attachmentsResult.result;

  const imagesResult = validateImagePayloads(envelope.images);
  if (!imagesResult.ok) {
    return validationFailure(imagesResult.message, imagesResult.code);
  }

  if (requestedModality === 'vision' && imagesResult.images.length === 0) {
    return validationFailure(
      'Vision requests require at least one validated image payload; text-only vision requests are not supported.',
      'UNSUPPORTED_CAPABILITY'
    );
  }

  if (requestedModality === 'text' && imagesResult.images.length > 0) {
    return validationFailure(
      'Image payloads cannot be sent with explicit text-only modality.',
      'VALIDATION_ERROR'
    );
  }

  const resolvedModality: RequestModality = imagesResult.images.length > 0 ? 'vision' : 'text';

  const evidenceResult = validateEvidence(envelope.evidence);
  if (!evidenceResult.ok) return evidenceResult.result;

  const attachmentById = new Map<string, AttachmentReference>();
  for (const att of attachmentsResult.attachments) {
    attachmentById.set(att.id, att);
  }

  for (const image of imagesResult.images) {
    if (!image.sourceArtifactId) continue;
    const attachment = attachmentById.get(image.sourceArtifactId);
    if (!attachment || attachment.active === false) {
      return validationFailure('Image sourceArtifactId must reference an active image attachment.');
    }
  }

  for (const ev of evidenceResult.evidence) {
    const att = attachmentById.get(ev.artifactId);
    if (!att) {
      const claimsAttachmentExtraction =
        ev.extractionMethod === 'image_visible_text';
      const isExplicitStandaloneExcerpt = ev.extractionMethod === 'user_excerpt';
      if (claimsAttachmentExtraction || (attachmentsResult.attachments.length > 0 && !isExplicitStandaloneExcerpt)) {
        return validationFailure(
          `Evidence "${ev.artifactName}" references nonexistent attachment "${ev.artifactId}".`
        );
      }
      continue;
    }

    if (att.active === false) {
      return validationFailure(
        `Evidence "${ev.artifactName}" references inactive attachment "${att.name}".`
      );
    }
    if (ev.artifactName.trim() !== att.name.trim()) {
      return validationFailure(
        `Evidence artifactName "${ev.artifactName}" does not match attachment "${att.name}".`
      );
    }
  }

  const preferences = normalizePreferences(envelope.preferences);
  if (!preferences) {
    return validationFailure('Invalid response preferences.');
  }

  if (envelope.stream !== undefined && typeof envelope.stream !== 'boolean') {
    return validationFailure('"stream" must be a boolean.');
  }

  let timeoutMs: number = REQUEST_LIMITS.DEFAULT_TIMEOUT_MS;
  if (envelope.timeoutMs !== undefined) {
    if (
      typeof envelope.timeoutMs !== 'number' ||
      !Number.isFinite(envelope.timeoutMs) ||
      envelope.timeoutMs < REQUEST_LIMITS.MIN_TIMEOUT_MS ||
      envelope.timeoutMs > REQUEST_LIMITS.MAX_TIMEOUT_MS
    ) {
      return validationFailure(
        `"timeoutMs" must be between ${REQUEST_LIMITS.MIN_TIMEOUT_MS} and ${REQUEST_LIMITS.MAX_TIMEOUT_MS} ms.`
      );
    }
    timeoutMs = Math.floor(envelope.timeoutMs);
  }

  let validatedMemory: MemoryContextPayload | undefined;
  if (envelope.memory !== undefined) {
    const allowMemoryContext = options.allowMemoryContext ?? SERVER_MEMORY_CONTEXT_ENABLED;
    if (!allowMemoryContext) {
      return validationFailure('Memory context is disabled in production.');
    }
    const memoryValidation = validateMemoryContextPayload(envelope.memory);
    if (!memoryValidation.ok) {
      return validationFailure(memoryValidation.message, memoryValidation.code);
    }
    const hasRawOuterPrivacy =
      isRecord(raw) && 'privacyMode' in raw && raw.privacyMode !== undefined;
    const outerPrivacy =
      options.privacyMode !== undefined
        ? options.privacyMode
        : hasRawOuterPrivacy
          ? raw.privacyMode
          : undefined;
    if (outerPrivacy !== undefined) {
      if (!isNonStrictPrivacyMode(outerPrivacy) || outerPrivacy !== memoryValidation.payload.privacyMode) {
        return validationFailure('Outer request privacy mode overrides or conflicts with memory payload privacy.');
      }
    }
    validatedMemory = memoryValidation.payload;
  }

  return {
    ok: true,
    request: {
      message,
      modality: resolvedModality,
      model: 'auto',
      context: {
        ...(historyResult.sessionId ? { sessionId: historyResult.sessionId } : {}),
        history: historyResult.history,
      },
      attachments: attachmentsResult.attachments,
      images: imagesResult.images,
      evidence: evidenceResult.evidence,
      preferences,
      ...(validatedMemory ? { memory: validatedMemory } : {}),
      stream: envelope.stream ?? false,
      timeoutMs,
    },
  };
}
