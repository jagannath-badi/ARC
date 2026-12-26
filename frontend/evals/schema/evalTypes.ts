import type { CommunicationQualityReport } from '../scoring/communicationScorer.js';
import type {
  ArcAssistantResponse,
  ArcRequestEnvelope,
  ArcResponseStyle,
  ArcStreamEvent,
  AttachmentReference,
  CompletionState,
  ConversationTurn,
  ImageAttachmentPayload,
  PresentationPreference,
  ResponseDepth,
  ResponsePreferences,
  ResponseStatus,
  SupportedImageMimeType,
  TokenUsageSummary,
} from '../../shared/contracts.js';

export type {
  ArcAssistantResponse,
  ArcRequestEnvelope,
  ArcResponseStyle,
  ArcStreamEvent,
  AttachmentReference,
  CompletionState,
  ConversationTurn,
  ImageAttachmentPayload,
  PresentationPreference,
  ResponseDepth,
  ResponsePreferences,
  ResponseStatus,
  SupportedImageMimeType,
  TokenUsageSummary,
};

export const EVAL_SCHEMA_VERSION = '1.0.0' as const;
export const EVAL_RUNNER_VERSION = '0.3.0' as const;
export const SUPPORTED_EVAL_SCHEMA_VERSIONS = [EVAL_SCHEMA_VERSION] as const;
export type EvalSchemaVersion = (typeof SUPPORTED_EVAL_SCHEMA_VERSIONS)[number];
export type EvalExecutionMode = 'mock' | 'live';

export const EVAL_CATEGORIES = [
  'conceptual',
  'numerical',
  'multi_turn',
  'multimodal',
  'ambiguity',
  'laboratory',
  'general_conversation',
] as const;
export type EvalCategory = (typeof EVAL_CATEGORIES)[number];

export const EVAL_SPLITS = ['dev', 'pilot', 'holdout'] as const;
export type EvalSplit = (typeof EVAL_SPLITS)[number];

export const EXECUTION_STRATEGIES = [
  'direct_compute',
  'tool_assisted_reason',
  'reason_only',
  'clarify',
  'safety_and_diagnose',
  'conversational',
] as const;
export type ExecutionStrategy = (typeof EXECUTION_STRATEGIES)[number];

export const EVAL_OUTCOMES = [
  'passed',
  'failed',
  'inconclusive',
  'not_applicable',
] as const;
export type EvalOutcome = (typeof EVAL_OUTCOMES)[number];

export const REFERENCE_METHODS = [
  'analytical_derivation',
  'independent_script',
  'textbook_worked_example',
  'laboratory_measurement',
  'expert_rubric',
] as const;
export type ReferenceMethod = (typeof REFERENCE_METHODS)[number];

export const VALIDATION_STATUSES = [
  'verified',
  'draft',
  'needs_review',
  'deprecated',
] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const QUANTITY_REPRESENTATIONS = [
  'dc_or_instantaneous',
  'rms',
  'peak',
  'peak_to_peak',
  'ac',
] as const;
export type QuantityRepresentation = (typeof QUANTITY_REPRESENTATIONS)[number];

export const CONTEXT_ACTIONS = [
  'retain_prior',
  'isolate_shift',
  'retain_active_image',
  'no_image_available',
] as const;
export type ExpectedContextAction = (typeof CONTEXT_ACTIONS)[number];

export const EVAL_DIMENSIONS = [
  'scientificCorrectness',
  'reasoning',
  'contextualContinuity',
  'clarificationBehavior',
  'responseCompleteness',
] as const;
export type EvalDimension = (typeof EVAL_DIMENSIONS)[number];

export const SUPPORTED_IMAGE_MIME_TYPES: readonly SupportedImageMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export const SUPPORTED_RESPONSE_STYLES: readonly ArcResponseStyle[] = [
  'academic',
  'guided',
  'natural',
  'concise',
  'engineer',
] as const;

export const SUPPORTED_RESPONSE_DEPTHS: readonly ResponseDepth[] = [
  'auto',
  'concise',
  'detailed',
] as const;

export const SUPPORTED_PRESENTATION_PREFERENCES: readonly PresentationPreference[] = [
  'auto',
  'text-only',
  'visual',
] as const;

export interface EvalImageFixture {
  readonly fixtureId: string;
  readonly mimeType: SupportedImageMimeType;
  readonly path?: string;
  readonly sha256?: string;
  readonly detail?: 'auto' | 'low' | 'high';
  /** Authoring-only description; MUST NEVER be forwarded to model payloads. */
  readonly fixtureDescription?: string;
  readonly syntheticSpec?: {
    readonly width: number;
    readonly height: number;
    readonly label?: string;
  };
}

export interface ExpectedNumericalResult {
  readonly variable: string;
  readonly value: number;
  readonly unit: string;
  readonly relTolerance: number;
  readonly absTolerance?: number;
  readonly representation?: QuantityRepresentation;
}

export interface EvalGroundTruth {
  readonly expectedResults?: readonly ExpectedNumericalResult[];
  readonly assumptions?: readonly string[];
  readonly requiredConcepts?: readonly string[];
  readonly requiredClarifications?: readonly string[];
  readonly requiredSafetyNotes?: readonly string[];
  readonly unacceptableErrors: readonly string[];
  readonly expectedContextAction?: ExpectedContextAction;
  /** Authoring-only answer key notes; MUST NEVER be forwarded to model payloads. */
  readonly answerKeyNotes?: string;
}

/**
 * Advisory execution expectation separated from scientific ground truth so
 * valid alternative computation paths do not cause false failures.
 */
export interface ExecutionExpectation {
  readonly preferredStrategy?: ExecutionStrategy;
  readonly allowAlternativeValidPaths?: boolean;
  readonly clarificationRequired?: boolean;
}

export interface EvalTurn {
  readonly turnIndex: number;
  readonly userMessage: string;
  readonly preferences?: Partial<ResponsePreferences>;
  readonly stream?: boolean;
  readonly topicShift?: boolean;
  readonly images?: readonly EvalImageFixture[];
  readonly groundTruth: EvalGroundTruth;
  readonly executionExpectation?: ExecutionExpectation;
}

export interface ReferenceProvenance {
  readonly authoredBy: 'human' | 'synthetic_reviewed';
  readonly referenceMethod: ReferenceMethod;
  readonly sourceProvenance: string;
  readonly validationStatus: ValidationStatus;
  readonly referenceFormulaNote?: string;
  readonly verifiedBy?: string;
  readonly verifiedAt?: string;
}

export interface EvalCase {
  readonly schemaVersion: EvalSchemaVersion;
  readonly id: string;
  readonly split: EvalSplit;
  readonly problemFamilyId: string;
  readonly category: EvalCategory;
  readonly title: string;
  readonly tags: readonly string[];
  readonly turns: readonly EvalTurn[];
  readonly provenance: ReferenceProvenance;
}

export interface EvalSplitManifestEntry {
  readonly split: EvalSplit;
  readonly path: string;
  readonly sha256: string;
  readonly caseCount: number;
  readonly schemaVersion: EvalSchemaVersion;
  readonly external?: boolean;
}

export interface EvalDatasetManifest {
  readonly schemaVersion: EvalSchemaVersion;
  readonly datasetVersion: string;
  readonly createdAt: string;
  readonly splits: Partial<Record<EvalSplit, EvalSplitManifestEntry>>;
}

export interface ToolExecutionTrace {
  readonly toolName: string;
  readonly formulaId?: string;
  readonly outcome: string;
  readonly verified?: boolean;
  readonly latencyMs?: number;
}

export interface ComputationEvidenceTrace {
  readonly verificationOutcome?: string;
  readonly formulaIds: readonly string[];
  readonly correctionApplied: boolean;
  readonly deterministicRoute: boolean;
  readonly summaryNote?: string;
}

export interface ContextTransitionTrace {
  readonly topicBoundaryApplied: boolean;
  readonly unsupportedStateTransition?: string;
}

export interface EvalTurnTrace {
  readonly caseId: string;
  readonly split: EvalSplit;
  readonly problemFamilyId: string;
  readonly turnIndex: number;
  readonly mode: EvalExecutionMode;
  /** First streamed text delta latency (null for non-streaming or deterministic responses). */
  readonly firstStreamedTextLatencyMs: number | null;
  /** First available answer latency (first streamed chunk or non-empty final answer). */
  readonly firstAvailableAnswerLatencyMs: number | null;
  /** Backward-compatible alias for firstStreamedTextLatencyMs. */
  readonly ttftMs: number | null;
  readonly totalLatencyMs: number;
  readonly providerCalls: number;
  readonly attemptsUsed: number;
  readonly fallbackUsed: boolean;
  readonly usageAvailable: boolean;
  readonly provider?: string;
  readonly modelId?: string;
  readonly usage?: TokenUsageSummary;
  readonly responseStatus: ResponseStatus;
  readonly completionState: CompletionState;
  readonly observedStreamEventTypes?: readonly ArcStreamEvent['type'][];
  readonly observedStrategy?: ExecutionStrategy | 'unknown';
  readonly toolExecutions: readonly ToolExecutionTrace[];
  readonly computationEvidence?: ComputationEvidenceTrace;
  readonly contextTransition?: ContextTransitionTrace;
  readonly errorCode?: string;
  readonly responseText: string;
  readonly structuredVisualCount?: number;
  readonly textualVisualMarkupCount?: number;
  readonly effectivePreferences?: Partial<ResponsePreferences>;
}

export interface DimensionScore {
  readonly dimension: EvalDimension;
  readonly outcome: EvalOutcome;
  readonly score: number | null;
  readonly reason?: string;
  readonly requiresReview?: boolean;
}

export interface EvalTurnScore {
  readonly caseId: string;
  readonly turnIndex: number;
  readonly overallOutcome: EvalOutcome;
  readonly hardFail: boolean;
  readonly hardFailReasons: readonly string[];
  readonly dimensions: Readonly<Record<EvalDimension, DimensionScore>>;
  readonly communicationQuality?: CommunicationQualityReport;
}

export interface EvalReproducibilityMetadata {
  readonly evalVersion: string;
  readonly schemaVersion: EvalSchemaVersion;
  readonly datasetVersion: string;
  readonly manifestSha256?: string;
  readonly splitSha256?: string;
  readonly fixtureHashes?: Readonly<Record<string, string>>;
  readonly selectedCaseIds?: readonly string[];
  readonly executionConfig: {
    readonly mode: EvalExecutionMode;
    readonly split: 'dev' | 'pilot';
    readonly maxUpstreamRequests: number | null;
    readonly estimatedMaxTokens?: number;
    readonly textConfigured?: boolean;
    readonly visionConfigured?: boolean;
    readonly textModelHint?: string;
    readonly visionModelCount?: number;
  };
}

export interface StoppedEarlyInfo {
  readonly code: string;
  readonly reason: string;
  readonly completedTurns: number;
}

export interface EvalRunAggregate {
  readonly split: EvalSplit;
  readonly mode: EvalExecutionMode;
  readonly totalCases: number;
  readonly totalTurns: number;
  readonly outcomeCounts: Readonly<Record<EvalOutcome, number>>;
  readonly hardFailCount: number;
  readonly totalProviderCalls: number;
  readonly fallbackTurnCount: number;
  readonly usageAvailableCount: number;
  readonly unknownUsageCount: number;
  /** Sum of reported tokens where usageAvailable is true; null when no turn reported usage. */
  readonly totalTokensReported: number | null;
  readonly deterministicTurnCount: number;
  readonly latencyMs: {
    readonly avgTotalMs: number;
    readonly maxTotalMs: number;
    readonly streamedTurnCount: number;
    readonly avgFirstStreamedTextMs: number | null;
    readonly avgFirstAvailableAnswerMs: number | null;
  };
  readonly dimensionOutcomes: Readonly<
    Record<EvalDimension, Readonly<Record<EvalOutcome, number>>>
  >;
  readonly communicationDimensionOutcomes?: Readonly<
    Record<string, Readonly<Record<EvalOutcome, number>>>
  >;
  readonly communicationFailureCounts?: {
    readonly scientificFailures: number;
    readonly behavioralFailures: number;
    readonly operationalFailures: number;
    readonly stylisticWeaknesses: number;
  };
  readonly limitations: readonly string[];
}

export interface EvalRunReport {
  readonly schemaVersion: EvalSchemaVersion;
  readonly runId: string;
  readonly datasetVersion: string;
  readonly split: EvalSplit;
  readonly mode: EvalExecutionMode;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly reproducibility?: EvalReproducibilityMetadata;
  readonly stoppedEarly?: StoppedEarlyInfo;
  readonly traces: readonly EvalTurnTrace[];
  readonly scores: readonly EvalTurnScore[];
  readonly aggregate?: EvalRunAggregate;
}
