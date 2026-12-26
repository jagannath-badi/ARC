import { IMAGE_ACCEPT, MAX_FILE_SIZE_BYTES } from './utils/imageAttachments.ts';
export type { SessionArtifact } from './utils/imageAttachments.ts';
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

import {
  HOSTING_LIMITS,
  boundConversationHistory,
  type ArcRequestEnvelope,
  type ArcResponseStyle,
  type AttachmentReference,
  type EvidenceReference,
  type ImageAttachmentPayload,
  type PresentationPreference,
  type ResponseDepth,
  type ResponseNotice,
  type ResponsePreferences,
  type StructuredResponseBlock,
  type TokenUsageSummary,
} from '../shared/contracts.ts';
import { sliceHistoryAtTopicBoundary } from '../shared/conversation.ts';
import {
  deriveConversationalFocus,
  isExplicitVisualInspection,
  isGenericVerification,
  isImplicitVisualFollowup,
  isReferencingDifferentArtifact,
  isTopicSwitch,
  isUsableConversationMessage,
  isVisualGenerationRequest,
  isVisualInspectionIntent,
  resolveRoutingDecision,
  type ConversationalFocus,
  type RoutingContextOptions,
  type RoutingDecision,
  type RoutingMessageLike,
  type RoutingModality,
  type RoutingRelationship,
} from '../shared/attachmentRouting.ts';
import {
  validateClientPayloadBudget,
} from './utils/transportBudget.ts';
import { combineEvidenceWithBudget } from './utils/multimodalEnvelope.ts';

export {
  normalizeProseContent,
  normalizeLatexDelimiters,
  sanitizeMathBoldMarkers,
  protectTechnicalSubscripts,
  type MathNormalizerOptions,
} from './utils/mathNormalizer.ts';

export type CompletionState = 'completed' | 'truncated' | 'interrupted' | 'unavailable';

export interface ChatResponse {
  answer: string;
  blocks?: readonly StructuredResponseBlock[];
  notices?: readonly ResponseNotice[];
  provider: string;
  model_id: string;
  status: 'success' | 'error';
  completion_state?: CompletionState;
  error_type?: string | null;
  fallback_used: boolean;
  attempts: number;
  original_model?: string | null;
  usage?: TokenUsageSummary;
}

function mapStreamErrorStatus(code?: string): number {
  switch (code) {
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'RATE_LIMITED':
      return 429;
    case 'UNSUPPORTED_CAPABILITY':
      return 501;
    case 'CONFIG_MISSING':
    case 'UPSTREAM_UNAVAILABLE':
    case 'TIMEOUT':
      return 503;
    case 'INVALID_REQUEST':
      return 400;
    case 'AUTH_ERROR':
    case 'FORBIDDEN':
    default:
      return 502;
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  readonly completionState?: CompletionState;
  readonly partialText?: string;

  constructor(
    message: string,
    status: number,
    options: {
      readonly code?: string;
      readonly retryAfterSeconds?: number;
      readonly completionState?: CompletionState;
      readonly partialText?: string;
    } = {}
  ) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.completionState = options.completionState;
    this.partialText = options.partialText;
  }
}

function normalizeUsageSummary(rawUsage: unknown): TokenUsageSummary | undefined {
  if (!rawUsage || typeof rawUsage !== 'object') return undefined;
  const candidate = rawUsage as Record<string, unknown>;
  const promptTokens = typeof candidate.promptTokens === 'number' && Number.isFinite(candidate.promptTokens)
    ? candidate.promptTokens
    : undefined;
  const completionTokens = typeof candidate.completionTokens === 'number' && Number.isFinite(candidate.completionTokens)
    ? candidate.completionTokens
    : undefined;
  const totalTokens = typeof candidate.totalTokens === 'number' && Number.isFinite(candidate.totalTokens)
    ? candidate.totalTokens
    : undefined;
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

export function normalizeAssistantResponse(raw: Record<string, unknown>): ChatResponse {
  const errObj =
    raw.error && typeof raw.error === 'object' ? (raw.error as Record<string, unknown>) : null;
  const status = raw.status === 'error' ? 'error' : 'success';
  const completionState =
    (typeof raw.completionState === 'string'
      ? raw.completionState
      : typeof raw.completion_state === 'string'
      ? raw.completion_state
      : undefined) as CompletionState | undefined;
  const usage = normalizeUsageSummary(raw.usage);

  return {
    answer: typeof raw.answer === 'string' ? raw.answer : '',
    ...(Array.isArray(raw.blocks)
      ? { blocks: raw.blocks as readonly StructuredResponseBlock[] }
      : {}),
    ...(Array.isArray(raw.notices)
      ? { notices: raw.notices as readonly ResponseNotice[] }
      : {}),
    provider: typeof raw.provider === 'string' ? raw.provider : 'ARC Core',
    model_id:
      typeof raw.modelId === 'string'
        ? raw.modelId
        : typeof raw.model_id === 'string'
        ? raw.model_id
        : 'auto',
    status,
    ...(completionState ? { completion_state: completionState } : {}),
    error_type:
      typeof raw.error_type === 'string'
        ? raw.error_type
        : typeof errObj?.code === 'string'
        ? errObj.code
        : null,
    fallback_used:
      typeof raw.fallbackUsed === 'boolean'
        ? raw.fallbackUsed
        : Boolean(raw.fallback_used),
    attempts: typeof raw.attempts === 'number' ? raw.attempts : 0,
    original_model:
      typeof raw.original_model === 'string' ? raw.original_model : null,
    ...(usage ? { usage } : {}),
  };
}

export interface SessionMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  blocks?: readonly StructuredResponseBlock[];
  notices?: readonly ResponseNotice[];
  metadata?: {
    provider?: string;
    model_id?: string;
    attempts?: number;
    fallback_used?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export const ALLOWED_IMAGE_TYPES = IMAGE_ACCEPT.split(',');
export { MAX_FILE_SIZE_BYTES };

export async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export type { ArcResponseStyle } from '../shared/contracts.ts';

export {
  deriveConversationalFocus,
  isExplicitVisualInspection,
  isGenericVerification,
  isImplicitVisualFollowup,
  isReferencingDifferentArtifact,
  isTopicSwitch,
  isVisualGenerationRequest,
  isVisualInspectionIntent,
  resolveRoutingDecision,
  type ConversationalFocus,
  type RoutingContextOptions,
  type RoutingDecision,
  type RoutingMessageLike,
  type RoutingModality,
  type RoutingRelationship,
};

/**
 * Builds a sanitized conversational history for API consumption:
 * - Excludes operational failure messages and empty bubbles.
 * - Isolates scope on explicit topic switch (returns empty array).
 * - Prunes to the recent valid conversational window.
 */
export function buildCleanHistory(
  messages: readonly RoutingMessageLike[],
  isTopicSwitch = false,
  maxTurns = 12
): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (isTopicSwitch) return [];

  const turns = sliceHistoryAtTopicBoundary(
    messages.filter(isUsableConversationMessage).map((message): ChatMessage => ({
      role: message.role === 'user' ? 'user' : 'assistant',
      content: message.content.trim(),
    }))
  );
  return boundConversationHistory(turns, maxTurns);
}

/**
 * Returns non-overlapping background context for messages older than historyPayload.
 * Guarantees zero duplication between history array and retrieved context block.
 */
export function getNonOverlappingContext(
  messages: readonly RoutingMessageLike[],
  historyPayload: Array<{ role: string; content: string }>,
  maxChars = 2500
): string | undefined {
  const valid = sliceHistoryAtTopicBoundary(messages.filter(isUsableConversationMessage));

  const olderCount = valid.length - historyPayload.length;
  if (olderCount <= 0) return undefined;

  const olderMsgs = valid.slice(0, olderCount);
  let totalChars = 0;
  const lines: string[] = [];

  for (let i = olderMsgs.length - 1; i >= 0; i--) {
    const m = olderMsgs[i]!;
    const snippet = m.content.substring(0, 200).replace(/\n+/g, ' ');
    const line = `[Older conversation ${m.role}]: ${snippet}`;
    if (totalChars + line.length > maxChars) break;
    lines.unshift(line);
    totalChars += line.length + 2;
  }

  return lines.length > 0 ? lines.join('\n\n') : undefined;
}

async function parseApiErrorResponse(response: Response, fallbackPrefix: string): Promise<ApiHttpError> {
  let message = `${fallbackPrefix} (${response.status})`;
  let code: string | undefined;
  let retryAfterSeconds: number | undefined;
  const retryHeader = response.headers.get('Retry-After');
  if (retryHeader) {
    const parsedRetry = Number.parseInt(retryHeader, 10);
    if (Number.isFinite(parsedRetry) && parsedRetry > 0) {
      retryAfterSeconds = parsedRetry;
    }
  }
  try {
    const errJson = (await response.json()) as Record<string, unknown> | null;
    if (errJson) {
      const nestedErr =
        errJson.error && typeof errJson.error === 'object'
          ? (errJson.error as Record<string, unknown>)
          : null;
      code =
        typeof errJson.error_type === 'string'
          ? errJson.error_type
          : typeof nestedErr?.code === 'string'
          ? nestedErr.code
          : undefined;
      message =
        (typeof nestedErr?.message === 'string' && nestedErr.message) ||
        (typeof errJson.answer === 'string' && errJson.answer) ||
        (typeof errJson.detail === 'string' && errJson.detail) ||
        (typeof errJson.error === 'string' && errJson.error) ||
        (typeof errJson.message === 'string' && errJson.message) ||
        message;
    }
  } catch {
    // ignore JSON parse error
  }
  return new ApiHttpError(message, response.status, { code, retryAfterSeconds });
}

import {
  isNonStrictPrivacyMode,
  validateMemoryContextPayload,
  type MemoryContextPayload,
  type PrivacyMode,
} from '../shared/memory.ts';

export const CLIENT_MEMORY_TRANSMISSION_ENABLED = false;

function buildReplacementEnvelope(params: {
  readonly message: string;
  readonly modality: 'text' | 'vision';
  readonly history: ChatMessage[];
  readonly sessionId?: string;
  readonly style: ArcResponseStyle;
  readonly depth?: ResponseDepth;
  readonly presentation?: PresentationPreference;
  readonly delivery?: ResponsePreferences['delivery'];
  readonly attachments?: readonly AttachmentReference[];
  readonly images?: readonly ImageAttachmentPayload[];
  readonly evidence?: readonly EvidenceReference[];
  readonly vaultContext?: string;
  readonly memory?: MemoryContextPayload;
  readonly privacyMode?: PrivacyMode;
  readonly allowMemoryTransmission?: boolean;
  readonly stream: boolean;
}): ArcRequestEnvelope {
  const primaryEvidence: EvidenceReference[] = [...(params.evidence ?? [])];
  const { evidence: combinedEvidence } = combineEvidenceWithBudget(primaryEvidence, params.vaultContext);

  const allowMemory = params.allowMemoryTransmission ?? CLIENT_MEMORY_TRANSMISSION_ENABLED;
  const validatedMemory =
    allowMemory && params.memory ? validateMemoryContextPayload(params.memory) : null;
  const outerPrivacyAllowed =
    params.privacyMode === undefined ||
    (isNonStrictPrivacyMode(params.privacyMode) &&
      validatedMemory?.ok === true &&
      params.privacyMode === validatedMemory.payload.privacyMode);

  return {
    message: params.message,
    modality: params.modality,
    model: 'auto',
    context: {
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      history: params.history,
    },
    ...(params.attachments && params.attachments.length > 0
      ? { attachments: params.attachments }
      : {}),
    ...(params.images && params.images.length > 0 ? { images: params.images } : {}),
    ...(combinedEvidence.length > 0 ? { evidence: combinedEvidence } : {}),
    preferences: {
      style: params.style || 'academic',
      depth: params.depth ?? 'auto',
      presentation: params.presentation ?? 'auto',
      ...(params.delivery ? { delivery: params.delivery } : {}),
    },
    ...(validatedMemory && validatedMemory.ok && outerPrivacyAllowed
      ? { memory: validatedMemory.payload }
      : {}),
    stream: params.stream,
  };
}

export interface StreamCallbacks {
  readonly onStep?: (step: string) => void;
  readonly onChunk?: (chunk: string) => void;
  readonly onBlock?: (block: StructuredResponseBlock) => void;
  readonly onNotice?: (notice: ResponseNotice) => void;
  readonly onDone?: (res: ChatResponse) => void;
  readonly onError?: (err: Error) => void;
}

export interface AnalyzeVisualOptions extends StreamCallbacks {
  readonly message: string;
  readonly images: readonly ImageAttachmentPayload[];
  readonly attachments?: readonly AttachmentReference[];
  readonly evidence?: readonly EvidenceReference[];
  readonly history?: ChatMessage[];
  readonly sessionId?: string;
  readonly style?: ArcResponseStyle;
  readonly depth?: ResponseDepth;
  readonly presentation?: PresentationPreference;
  readonly delivery?: ResponsePreferences['delivery'];
  readonly privacyMode?: PrivacyMode;
  readonly memory?: MemoryContextPayload;
  readonly allowMemoryTransmission?: boolean;
  readonly stream?: boolean;
  readonly signal?: AbortSignal;
}

const RECOGNIZED_SSE_EVENTS = new Set([
  'progress',
  'step',
  'chunk',
  'block',
  'notice',
  'error',
  'done',
]);

function createAbortError(): Error {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  return err;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidTerminalResponsePayload(raw: unknown): raw is Record<string, unknown> {
  if (!isPlainRecord(raw)) return false;
  if (typeof raw.answer !== 'string') return false;
  if (raw.status !== undefined && raw.status !== 'success' && raw.status !== 'error') {
    return false;
  }
  return raw.status === 'success' || raw.status === 'error' || raw.answer.trim().length > 0;
}

async function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!signal) {
    return reader.read();
  }
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function consumeSseOrJsonResponse(params: {
  readonly response: Response;
  readonly signal?: AbortSignal;
  readonly callbacks: StreamCallbacks;
  readonly expectStream?: boolean;
}): Promise<ChatResponse> {
  const { response, signal, callbacks, expectStream = true } = params;
  const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? '';
  const isExplicitJson = contentType.includes('application/json');
  const isExplicitSse = contentType.includes('text/event-stream');
  let callbacksTerminated = false;

  if (isExplicitJson || (!isExplicitSse && !expectStream)) {
    const raw = (await response.json()) as unknown;
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (!isValidTerminalResponsePayload(raw)) {
      throw new ApiHttpError('Malformed JSON response payload.', 502, {
        code: 'INVALID_RESPONSE',
        completionState: 'unavailable',
      });
    }
    const normalized = normalizeAssistantResponse(raw);
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (!callbacksTerminated) {
      callbacksTerminated = true;
      callbacks.onDone?.(normalized);
    }
    return normalized;
  }

  if (!response.body) {
    throw new Error('Stream ended unexpectedly before completion.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let receivedDoneOrError = false;
  let finalResponse: ChatResponse | undefined;

  const processSseBlock = (block: string) => {
    if (!block.trim() || receivedDoneOrError || signal?.aborted) return;

    let eventType = 'message';
    let dataStr = '';

    const subLines = block.split('\n');
    for (const sub of subLines) {
      if (sub.startsWith('event:')) {
        eventType = sub.slice(6).trim();
      } else if (sub.startsWith('data:')) {
        const lineData = sub.slice(5).trim();
        dataStr = dataStr ? `${dataStr}\n${lineData}` : lineData;
      }
    }

    if (!dataStr) {
      if (RECOGNIZED_SSE_EVENTS.has(eventType)) {
        receivedDoneOrError = true;
        throw new ApiHttpError(`Malformed SSE ${eventType} event: missing data payload.`, 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      if (RECOGNIZED_SSE_EVENTS.has(eventType)) {
        receivedDoneOrError = true;
        throw new ApiHttpError(`Malformed SSE ${eventType} event payload.`, 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      return;
    }

    if (!isPlainRecord(parsed)) {
      if (RECOGNIZED_SSE_EVENTS.has(eventType)) {
        receivedDoneOrError = true;
        throw new ApiHttpError(`Malformed SSE ${eventType} event payload.`, 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      return;
    }

    if (eventType === 'progress' || eventType === 'step') {
      if (typeof parsed.step !== 'string') {
        receivedDoneOrError = true;
        throw new ApiHttpError(`Malformed SSE ${eventType} event payload.`, 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      callbacks.onStep?.(parsed.step);
    } else if (eventType === 'chunk') {
      if (typeof parsed.delta !== 'string' && typeof parsed.chunk !== 'string') {
        receivedDoneOrError = true;
        throw new ApiHttpError('Malformed SSE chunk event payload.', 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      const delta = typeof parsed.delta === 'string' ? parsed.delta : (parsed.chunk as string);
      if (delta) callbacks.onChunk?.(delta);
    } else if (eventType === 'block') {
      if (!isPlainRecord(parsed.block)) {
        receivedDoneOrError = true;
        throw new ApiHttpError('Malformed SSE block event payload.', 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      callbacks.onBlock?.(parsed.block as unknown as StructuredResponseBlock);
    } else if (eventType === 'notice') {
      if (!isPlainRecord(parsed.notice)) {
        receivedDoneOrError = true;
        throw new ApiHttpError('Malformed SSE notice event payload.', 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      callbacks.onNotice?.(parsed.notice as unknown as ResponseNotice);
    } else if (eventType === 'error') {
      receivedDoneOrError = true;
      const errObj = isPlainRecord(parsed.error) ? parsed.error : null;
      const errCode =
        typeof errObj?.code === 'string'
          ? errObj.code
          : typeof parsed.code === 'string'
          ? parsed.code
          : undefined;
      const retryAfterRaw =
        typeof errObj?.retryAfterSeconds === 'number'
          ? errObj.retryAfterSeconds
          : typeof parsed.retryAfterSeconds === 'number'
          ? parsed.retryAfterSeconds
          : undefined;
      const partialText =
        typeof parsed.partialText === 'string' && parsed.partialText.length > 0
          ? parsed.partialText
          : undefined;
      const errMsg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof parsed.message === 'string' && parsed.message) ||
        (typeof parsed.answer === 'string' && parsed.answer) ||
        'Stream error';
      const status = mapStreamErrorStatus(errCode);
      const completionState =
        parsed.completionState === 'interrupted' ||
        parsed.completionState === 'unavailable' ||
        parsed.completionState === 'truncated' ||
        parsed.completionState === 'completed'
          ? (parsed.completionState as CompletionState)
          : undefined;
      throw new ApiHttpError(errMsg, status, {
        code: errCode,
        ...(retryAfterRaw !== undefined ? { retryAfterSeconds: retryAfterRaw } : {}),
        ...(completionState ? { completionState } : {}),
        ...(partialText !== undefined ? { partialText } : {}),
      });
    } else if (eventType === 'done') {
      receivedDoneOrError = true;
      if (signal?.aborted) {
        throw createAbortError();
      }
      const rawResponse = isPlainRecord(parsed.response) ? parsed.response : parsed;
      if (!isValidTerminalResponsePayload(rawResponse)) {
        throw new ApiHttpError('Malformed terminal SSE done payload.', 502, {
          code: 'INVALID_STREAM_EVENT',
          completionState: 'unavailable',
        });
      }
      finalResponse = normalizeAssistantResponse(rawResponse);
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (!callbacksTerminated) {
        callbacksTerminated = true;
        callbacks.onDone?.(finalResponse);
      }
    }
  };

  try {
    while (!receivedDoneOrError && !signal?.aborted) {
      const { done, value } = await readChunkWithAbort(reader, signal);
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : frames.pop() || '';

      for (const frame of frames) {
        processSseBlock(frame);
        if (receivedDoneOrError || signal?.aborted) break;
      }
      if (done) break;
    }

    if (!receivedDoneOrError && !signal?.aborted) {
      throw new Error('Stream ended unexpectedly before completion.');
    }
    if (signal?.aborted && !receivedDoneOrError) {
      throw createAbortError();
    }
    if (!finalResponse) {
      throw new Error('Stream ended without a final response.');
    }
    return finalResponse;
  } finally {
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        reader.cancel().catch(() => undefined),
        new Promise<void>((resolve) => {
          cancelTimer = setTimeout(resolve, 50);
        }),
      ]);
    } finally {
      if (cancelTimer !== undefined) clearTimeout(cancelTimer);
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released.
      }
    }
  }
}

/**
 * Sends validated multimodal image payloads to POST /api/analyze, consuming SSE
 * streams progressively when enabled while preserving buffered JSON compatibility.
 */
export async function analyzeVisualRequest(options: AnalyzeVisualOptions): Promise<ChatResponse> {
  const wantsStream =
    options.stream ??
    Boolean(
      options.onStep ||
        options.onChunk ||
        options.onBlock ||
        options.onNotice ||
        options.onDone ||
        options.onError
    );

  const envelope = buildReplacementEnvelope({
    message: options.message,
    modality: 'vision',
    history: options.history ?? [],
    sessionId: options.sessionId,
    style: options.style ?? 'academic',
    depth: options.depth,
    presentation: options.presentation,
    delivery: options.delivery,
    attachments: options.attachments,
    images: options.images,
    evidence: options.evidence,
    privacyMode: options.privacyMode,
    memory: options.memory,
    allowMemoryTransmission: options.allowMemoryTransmission,
    stream: wantsStream,
  });

  const budgetCheck = validateClientPayloadBudget(envelope, HOSTING_LIMITS.CLIENT_MAX_SERIALIZED_REQUEST_BYTES);
  if (!budgetCheck.ok) {
    throw new ApiHttpError(budgetCheck.message ?? 'Visual payload exceeds hosting size limit.', 413, {
      code: 'PAYLOAD_TOO_LARGE',
    });
  }

  const response = await fetch('/api/analyze', {
    method: 'POST',
    credentials: 'omit',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: wantsStream ? 'text/event-stream, application/json' : 'application/json',
    },
    body: JSON.stringify(envelope),
  });

  if (!response.ok) {
    throw await parseApiErrorResponse(response, 'Image analysis failed');
  }

  return consumeSseOrJsonResponse({
    response,
    signal: options.signal,
    expectStream: wantsStream,
    callbacks: {
      onStep: options.onStep,
      onChunk: options.onChunk,
      onBlock: options.onBlock,
      onNotice: options.onNotice,
      onDone: options.onDone,
      onError: options.onError,
    },
  });
}

export interface StreamChatOptions extends StreamCallbacks {
  model?: string;
  provider?: string;
  modelId?: string;
  responseStyle?: string;
  style?: ArcResponseStyle;
  depth?: ResponseDepth;
  presentation?: PresentationPreference;
  delivery?: ResponsePreferences['delivery'];
  privacyMode?: 'strict' | 'guarded' | 'relaxed';
  sessionId?: string;
  attachments?: readonly AttachmentReference[];
  evidence?: readonly EvidenceReference[];
  vaultContext?: string;
  memory?: MemoryContextPayload;
  allowMemoryTransmission?: boolean;
  signal?: AbortSignal;
}

/**
 * Streams a chat query via Server-Sent Events (SSE) using the replacement ArcStreamEvent contract.
 * Never retries after user-visible content has streamed.
 */
export async function streamChatMessage(
  message: string,
  history: ChatMessage[] = [],
  options: StreamChatOptions = {}
): Promise<void> {
  const {
    responseStyle,
    style,
    depth,
    presentation,
    delivery,
    sessionId,
    attachments,
    evidence,
    vaultContext,
    signal,
    onStep,
    onChunk,
    onBlock,
    onNotice,
    onDone,
    onError,
  } = options;
  const resolvedStyle: ArcResponseStyle =
    style ||
    (responseStyle === 'guided' ||
    responseStyle === 'natural' ||
    responseStyle === 'concise' ||
    responseStyle === 'engineer' ||
    responseStyle === 'academic'
      ? (responseStyle as ArcResponseStyle)
      : 'academic');

  const envelope = buildReplacementEnvelope({
    message,
    modality: 'text',
    history,
    sessionId,
    style: resolvedStyle,
    depth,
    presentation,
    delivery,
    attachments,
    evidence,
    vaultContext,
    privacyMode: options.privacyMode,
    memory: options.memory,
    allowMemoryTransmission: options.allowMemoryTransmission,
    stream: true,
  });

  const budgetCheck = validateClientPayloadBudget(envelope);
  if (!budgetCheck.ok) {
    const err = new ApiHttpError(budgetCheck.message ?? 'Request exceeds hosting size limit.', 413, {
      code: 'PAYLOAD_TOO_LARGE',
    });
    if (onError) {
      onError(err);
      return;
    }
    throw err;
  }

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      credentials: 'omit',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(envelope),
    });

    if (!response.ok || !response.body) {
      if (signal?.aborted) return;
      throw await parseApiErrorResponse(response, 'Request failed');
    }

    await consumeSseOrJsonResponse({
      response,
      signal,
      callbacks: { onStep, onChunk, onBlock, onNotice, onDone, onError },
    });
  } catch (err: unknown) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
      return;
    }
    if (onError) {
      onError(err instanceof Error ? err : new Error(String(err)));
    } else {
      throw err;
    }
  }
}
