import type {
  CompletionState,
  ResponseNotice,
  ResponseStatus,
} from '../../../shared/contracts.js';
import type {
  ComputationResult,
  PhysicalDimension,
  ScientificQuantity,
} from '../computation/types.js';

export type VerificationOutcome =
  | 'passed'
  | 'failed'
  | 'inconclusive'
  | 'skipped'
  | 'out_of_scope';

export interface ParsedClaimValue {
  readonly value: number;
  readonly unit: string;
  readonly prefix: string;
  readonly baseUnit: string;
  readonly siValue: number;
  readonly siUnit: string;
  readonly dimension: PhysicalDimension;
}

export interface ExtractedClaim {
  readonly rawText: string;
  readonly normalizedText: string;
  readonly quantity: ParsedClaimValue;
  readonly span: { readonly start: number; readonly end: number };
  readonly label?: string;
  readonly kind: 'boxed_result' | 'explicit_result' | 'assignment' | 'standalone_quantity';
  readonly isApproximate: boolean;
  readonly representation?: 'dc_or_instantaneous' | 'rms' | 'peak' | 'peak_to_peak' | 'ac';
  readonly targetFormulaHint?: string;
  readonly ambiguousUnitless?: boolean;
}

export type DiscrepancyReason =
  | 'numerical_mismatch'
  | 'scale_mismatch'
  | 'sign_mismatch'
  | 'dimension_mismatch'
  | 'representation_mismatch'
  | 'conflicting_claims'
  | 'missing_claim'
  | 'untrusted_evidence'
  | 'tampered_provenance';

export interface DiscrepancyDetail {
  readonly formulaId: string;
  readonly formulaName: string;
  readonly expectedFormatted: string;
  readonly expectedQuantity?: ScientificQuantity;
  readonly claimedText?: string;
  readonly claimedQuantity?: ParsedClaimValue;
  readonly reason: DiscrepancyReason;
  readonly message: string;
}

export interface VerificationFormulaResult {
  readonly formulaId: string;
  readonly formulaName: string;
  readonly outcome: VerificationOutcome;
  readonly expectedFormatted?: string;
  readonly matchedClaims: readonly ExtractedClaim[];
  readonly discrepancy?: DiscrepancyDetail;
}

export interface VerificationSummary {
  readonly outcome: VerificationOutcome;
  readonly results: readonly VerificationFormulaResult[];
  readonly correctionApplied: boolean;
  readonly correctionNotice?: ResponseNotice;
  readonly note?: string;
}

export type VerificationInputOrigin = 'natural_language' | 'structured_inputs';

export interface VerificationInput {
  readonly originalMessage: string;
  readonly answerText: string;
  readonly computationResults: readonly ComputationResult[];
  readonly responseStatus: ResponseStatus;
  readonly completionState: CompletionState;
  readonly streamed: boolean;
  readonly isSupportedCalculation: boolean;
  readonly inputOrigin?: VerificationInputOrigin;
}
