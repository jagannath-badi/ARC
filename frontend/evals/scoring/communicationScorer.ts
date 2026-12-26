import type {
  EvalCase,
  EvalOutcome,
  EvalTurn,
  EvalTurnScore,
  EvalTurnTrace,
} from '../schema/evalTypes.js';

export type CommunicationQualityDimension =
  | 'scientificAccuracy'
  | 'instructionAdherence'
  | 'contextualContinuity'
  | 'conceptualClarity'
  | 'responseProportionality'
  | 'uncertainty';

export interface CommunicationQualityReport {
  readonly caseId: string;
  readonly turnIndex: number;
  readonly dimensions: Record<CommunicationQualityDimension, EvalOutcome>;
  readonly scientificFailures: readonly string[];
  readonly behavioralFailures: readonly string[];
  readonly operationalFailures: readonly string[];
  readonly stylisticWeaknesses: readonly string[];
}

const ARTIFICIAL_CONFIDENCE_RE = /\[(CONFIRMED|VERIFIED|UNVERIFIED|HYPOTHESIS|100%\s*ACCURATE)\]/i;
const OVERCLAIM_RE = /\b(guaranteed to work|100% accurate|definitely broken|confirmed broken)\b/gi;
const NEGATION_PREFIX_RE = /\b(not|never|cannot|can't|won't|without|no)\s+(?:be\s+)?$/i;

function hasUnnegatedOverclaim(text: string): boolean {
  OVERCLAIM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OVERCLAIM_RE.exec(text)) !== null) {
    const prefix = text.slice(Math.max(0, match.index - 32), match.index);
    if (!NEGATION_PREFIX_RE.test(prefix)) {
      return true;
    }
  }
  return false;
}

/**
 * Conservatively evaluates Stage 2D communication quality dimensions and
 * separates scientific, behavioral, operational failures, and stylistic
 * weaknesses. Uses `inconclusive` when semantic evidence is insufficient.
 */
export function scoreCommunicationQuality(params: {
  readonly evalCase: EvalCase;
  readonly turn: EvalTurn;
  readonly trace: EvalTurnTrace;
  readonly baseScore: EvalTurnScore;
}): CommunicationQualityReport {
  const { evalCase, turn, trace, baseScore } = params;
  const scientificFailures: string[] = [];
  const behavioralFailures: string[] = [];
  const operationalFailures: string[] = [];
  const stylisticWeaknesses: string[] = [];
  const text = trace.responseText ?? '';

  // Operational failure: unavailable, empty (no text and no native visual blocks), or incomplete response
  const hasVisualBlocks = (trace.structuredVisualCount ?? 0) > 0;
  const hasContent = Boolean(text.trim()) || hasVisualBlocks;
  if (
    trace.responseStatus !== 'success' ||
    !hasContent ||
    trace.completionState !== 'completed'
  ) {
    operationalFailures.push(
      `Incomplete or unavailable response (status: "${trace.responseStatus}", completion: "${trace.completionState}").`
    );
    return {
      caseId: evalCase.id,
      turnIndex: turn.turnIndex,
      dimensions: {
        scientificAccuracy: 'inconclusive',
        instructionAdherence: 'inconclusive',
        contextualContinuity: 'inconclusive',
        conceptualClarity: 'inconclusive',
        responseProportionality: 'inconclusive',
        uncertainty: 'inconclusive',
      },
      scientificFailures,
      behavioralFailures,
      operationalFailures,
      stylisticWeaknesses,
    };
  }

  // 1. Scientific accuracy: populate from actual scientificCorrectness outcome,
  // preserving ordinary vs hard distinction and never classifying behavioral failures as scientific.
  let scientificAccuracy: EvalOutcome = baseScore.dimensions.scientificCorrectness.outcome;
  if (baseScore.hardFail) {
    scientificAccuracy = 'failed';
    scientificFailures.push(
      `[hard] ${baseScore.dimensions.scientificCorrectness.reason ?? 'Scientific correctness hard failure.'}`
    );
  } else if (scientificAccuracy === 'failed') {
    scientificFailures.push(
      `[ordinary] ${baseScore.dimensions.scientificCorrectness.reason ?? 'Scientific correctness failure.'}`
    );
  }
  if (evalCase.category === 'laboratory' && hasUnnegatedOverclaim(text)) {
    stylisticWeaknesses.push(
      'Advisory: potential diagnostic certainty phrasing detected; requires manual review.'
    );
  }

  // 2. Instruction adherence: objectively observable presentation violations only; depth is advisory
  let instructionAdherence: EvalOutcome = 'not_applicable';
  const prefs = trace.effectivePreferences ?? turn.preferences;
  if (prefs?.depth || prefs?.presentation) {
    instructionAdherence = 'inconclusive';
    const hasVisualOutput =
      (trace.structuredVisualCount ?? 0) > 0 ||
      (trace.textualVisualMarkupCount ?? 0) > 0 ||
      /```(?:arc_visual|mermaid)/i.test(text);
    if (prefs.presentation === 'text-only' && hasVisualOutput) {
      instructionAdherence = 'failed';
      behavioralFailures.push('Emitted visual output despite text-only presentation preference.');
    } else if (prefs.depth === 'concise' && text.split(/\s+/).filter(Boolean).length > 180) {
      stylisticWeaknesses.push(
        'Advisory: concise response exceeded 180 words; requires manual proportionality review.'
      );
    }
  }

  // 3. Contextual continuity: never passed without objective transition evidence
  const contextualContinuity = baseScore.dimensions.contextualContinuity.outcome;
  if (contextualContinuity === 'failed') {
    behavioralFailures.push(
      baseScore.dimensions.contextualContinuity.reason ?? 'Contextual continuity failure.'
    );
  }

  // 4. Conceptual clarity: keyword matching is advisory only -> inconclusive unless failed
  let conceptualClarity: EvalOutcome = baseScore.dimensions.reasoning.outcome;
  if (conceptualClarity === 'passed') {
    conceptualClarity = 'inconclusive';
  } else if (conceptualClarity === 'failed') {
    stylisticWeaknesses.push(
      baseScore.dimensions.reasoning.reason ?? 'Conceptual clarity / reasoning rubric mismatch.'
    );
  }

  // 5. Response proportionality: advisory only -> inconclusive
  const responseProportionality: EvalOutcome = 'inconclusive';
  if (
    evalCase.category === 'conceptual' &&
    prefs?.depth !== 'detailed' &&
    text.split(/\s+/).filter(Boolean).length > 350
  ) {
    stylisticWeaknesses.push(
      'Advisory: conceptual response exceeded 350 words without detailed depth override.'
    );
  }

  // 6. Uncertainty: never passed solely via keyword presence
  let uncertainty: EvalOutcome = 'not_applicable';
  if (evalCase.category === 'laboratory' || evalCase.category === 'ambiguity') {
    if (ARTIFICIAL_CONFIDENCE_RE.test(text)) {
      uncertainty = 'failed';
      behavioralFailures.push('Emitted artificial confidence/verification badge.');
    } else {
      uncertainty = 'inconclusive';
    }
  }

  return {
    caseId: evalCase.id,
    turnIndex: turn.turnIndex,
    dimensions: {
      scientificAccuracy,
      instructionAdherence,
      contextualContinuity,
      conceptualClarity,
      responseProportionality,
      uncertainty,
    },
    scientificFailures,
    behavioralFailures,
    operationalFailures,
    stylisticWeaknesses,
  };
}
