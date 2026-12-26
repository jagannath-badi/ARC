import type { MemoryContextPayload } from './memory.js';

export type RequestModality = 'text' | 'vision';

export type AutoModelRouting = 'auto';

export type ConversationRole = 'user' | 'assistant';

export interface ConversationTurn {
  readonly role: ConversationRole;
  readonly content: string;
  readonly id?: string;
}

export interface ConversationContext {
  readonly sessionId?: string;
  readonly history: readonly ConversationTurn[];
}

export type AttachmentType = 'image';

export type SupportedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export interface ImageAttachmentPayload {
  readonly id: string;
  readonly name: string;
  readonly dataUrl?: string;
  readonly base64?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly detail?: 'auto' | 'low' | 'high';
  readonly sourceRole?: 'uploaded_image';
  readonly sourceArtifactId?: string;
}

export interface ValidatedImagePayload {
  readonly id: string;
  readonly name: string;
  readonly mimeType: SupportedImageMimeType;
  readonly base64: string;
  readonly sizeBytes: number;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
  readonly detail: 'auto' | 'low' | 'high';
  readonly sourceRole: 'uploaded_image';
  readonly sourceArtifactId?: string;
}

export interface AttachmentReference {
  readonly id: string;
  readonly name: string;
  readonly type: AttachmentType;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly active?: boolean;
  readonly sourceRole?: 'uploaded_image';
}

export interface EvidenceReference {
  readonly artifactId: string;
  readonly artifactName: string;
  readonly excerpt: string;
  readonly extractionMethod?: 'user_excerpt' | 'image_visible_text';
}

export type ArcResponseStyle = 'academic' | 'guided' | 'natural' | 'concise' | 'engineer';

export type ResponseDepth = 'auto' | 'concise' | 'detailed';

export type PresentationPreference = 'auto' | 'text-only' | 'visual';

export interface ResponsePreferences {
  readonly style: ArcResponseStyle;
  readonly depth: ResponseDepth;
  readonly presentation: PresentationPreference;
  readonly delivery?: 'live';
}

export interface ArcRequestEnvelope {
  readonly message: string;
  readonly modality?: RequestModality;
  readonly model?: AutoModelRouting;
  readonly context?: ConversationContext;
  readonly attachments?: readonly AttachmentReference[];
  readonly images?: readonly ImageAttachmentPayload[];
  readonly evidence?: readonly EvidenceReference[];
  readonly preferences?: Partial<ResponsePreferences>;
  readonly memory?: MemoryContextPayload;
  readonly stream?: boolean;
  readonly timeoutMs?: number;
}

export interface ValidatedArcRequest {
  readonly message: string;
  readonly modality: RequestModality;
  readonly model: AutoModelRouting;
  readonly context: ConversationContext;
  readonly attachments: readonly AttachmentReference[];
  readonly images: readonly ValidatedImagePayload[];
  readonly evidence: readonly EvidenceReference[];
  readonly preferences: ResponsePreferences;
  readonly memory?: MemoryContextPayload;
  readonly stream: boolean;
  readonly timeoutMs: number;
}

export type ProviderProtocol = 'openai-compatible';

export type CapabilityChannel = 'text' | 'vision';

export type ConfigValidationStatus =
  | 'configured'
  | 'unconfigured'
  | 'incomplete'
  | 'conflict'
  | 'invalid';

export type ConfigSource = 'canonical' | 'legacy';

export interface ProviderCapability {
  readonly channel: CapabilityChannel;
  readonly protocol: ProviderProtocol;
  readonly configured: boolean;
  readonly status: ConfigValidationStatus;
  readonly source?: ConfigSource;
  readonly supportsText: boolean;
  readonly supportsVision: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsStrictStructuredOutputs?: boolean;
  readonly modelCount: number;
}

export type ProviderErrorCode =
  | 'VALIDATION_ERROR'
  | 'PAYLOAD_TOO_LARGE'
  | 'CONFIG_MISSING'
  | 'AUTH_ERROR'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'BAD_REQUEST'
  | 'EMPTY_RESPONSE'
  | 'STREAM_INTERRUPTED'
  | 'UNSUPPORTED_CAPABILITY'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INVALID_RESPONSE';

export interface NormalizedProviderError {
  readonly code: ProviderErrorCode;
  readonly message: string;
  readonly protocol?: ProviderProtocol;
  readonly channel?: CapabilityChannel;
  readonly httpStatus?: number;
  readonly retryAfterSeconds?: number;
  readonly retryable: boolean;
  readonly afterPartialStream: boolean;
}

export interface TokenUsageSummary {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
}

export type CompletionState = 'completed' | 'truncated' | 'interrupted' | 'unavailable';

export type ResponseStatus = 'success' | 'error';

export type StructuredBlockCategory =
  | 'comparison_card'
  | 'flowchart'
  | 'block_diagram'
  | 'scientific_chart'
  | 'signal_waveform'
  | 'circuit_diagram'
  | 'engineering_calculator'
  | 'educational_demo';

export interface StructuredResponseBlock {
  readonly id: string;
  readonly category: StructuredBlockCategory;
  readonly title?: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly fallbackText: string;
}

export interface ResponseNotice {
  readonly kind: 'limitation' | 'correction' | 'operational';
  readonly message: string;
}

export interface ArcAssistantResponse {
  readonly answer: string;
  readonly blocks?: readonly StructuredResponseBlock[];
  readonly notices?: readonly ResponseNotice[];
  readonly status: ResponseStatus;
  readonly completionState: CompletionState;
  readonly provider: string;
  readonly modelId: string;
  readonly routingMode: AutoModelRouting;
  readonly attempts: number;
  readonly fallbackUsed: boolean;
  readonly usage?: TokenUsageSummary;
  readonly error?: NormalizedProviderError | null;
}

export type ArcStreamEvent =
  | { readonly type: 'progress'; readonly step: string }
  | { readonly type: 'chunk'; readonly delta: string }
  | { readonly type: 'block'; readonly block: StructuredResponseBlock }
  | { readonly type: 'notice'; readonly notice: ResponseNotice }
  | { readonly type: 'done'; readonly response: ArcAssistantResponse }
  | {
      readonly type: 'error';
      readonly error: NormalizedProviderError;
      readonly partialText?: string;
      readonly completionState: CompletionState;
    };

export const HOSTING_LIMITS = {
  VERCEL_MAX_BODY_BYTES: 4_500_000,
  MAX_SERIALIZED_REQUEST_BYTES: 4_000_000,
  CLIENT_MAX_SERIALIZED_REQUEST_BYTES: 3_800_000,
} as const;

export const REQUEST_LIMITS = {
  MAX_MESSAGE_CHARS: 16_000,
  MAX_HISTORY_TURNS: 24,
  MAX_HISTORY_TURN_CHARS: 8_000,
  MAX_HISTORY_TOTAL_CHARS: 36_000,
  MAX_ATTACHMENTS: 8,
  MAX_IMAGE_ATTACHMENTS: 4,
  MAX_TOTAL_IMAGE_BYTES: 2_700_000,
  MAX_EVIDENCE_ITEMS: 12,
  MAX_EVIDENCE_EXCERPT_CHARS: 4_000,
  MAX_EVIDENCE_TOTAL_CHARS: 24_000,
  MIN_TIMEOUT_MS: 1_000,
  DEFAULT_TIMEOUT_MS: 45_000,
  MAX_TIMEOUT_MS: 60_000,
} as const;

export function boundConversationHistory(
  history: readonly ConversationTurn[],
  maxTurns = 12,
  maxChars = Math.min(REQUEST_LIMITS.MAX_HISTORY_TOTAL_CHARS, 16_000)
): ConversationTurn[] {
  const selected: ConversationTurn[] = [];
  let remainingChars = maxChars;

  for (let i = history.length - 1; i >= 0 && selected.length < maxTurns && remainingChars > 0; i--) {
    const turn = history[i]!;
    const content = turn.content.slice(0, REQUEST_LIMITS.MAX_HISTORY_TURN_CHARS);
    if (content.length > remainingChars) {
      if (selected.length === 0) selected.unshift({ ...turn, content: content.slice(0, remainingChars) });
      break;
    }
    selected.unshift({ ...turn, content });
    remainingChars -= content.length;
  }
  return selected;
}
