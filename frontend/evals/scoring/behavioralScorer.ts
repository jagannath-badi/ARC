import type {
  DimensionScore,
  EvalCase,
  EvalOutcome,
  EvalTurn,
  EvalTurnScore,
  EvalTurnTrace,
} from '../schema/evalTypes.js';
import type { ScientificScoreResult } from './scientificScorer.js';

function countKeywordCoverage(text: string, items: readonly string[]): {
  readonly matched: number;
  readonly total: number;
  readonly missing: readonly string[];
} {
  const lower = text.toLowerCase();
  const missing: string[] = [];
  let matched = 0;

  for (const item of items) {
    const tokens = item
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 4);
    if (tokens.length === 0) {
      if (lower.includes(item.toLowerCase())) {
        matched += 1;
      } else {
        missing.push(item);
      }
      continue;
    }
    const hits = tokens.filter((t) => lower.includes(t)).length;
    if (hits >= Math.ceil(tokens.length * 0.5)) {
      matched += 1;
    } else {
      missing.push(item);
    }
  }

  return { matched, total: items.length, missing };
}

function scoreReasoningDimension(evalCase: EvalCase, turn: EvalTurn, trace: EvalTurnTrace): DimensionScore {
  const concepts = [
    ...(turn.groundTruth.requiredConcepts ?? []),
    ...(turn.groundTruth.assumptions ?? []),
  ];

  if (concepts.length === 0) {
    return {
      dimension: 'reasoning',
      outcome: 'not_applicable',
      score: null,
      reason: 'No required concepts or assumptions declared for this turn.',
    };
  }

  if (trace.responseStatus !== 'success' || !trace.responseText.trim()) {
    return {
      dimension: 'reasoning',
      outcome: 'inconclusive',
      score: null,
      requiresReview: true,
      reason: `Response status "${trace.responseStatus}" prevents reasoning evaluation.`,
    };
  }

  const coverage = countKeywordCoverage(trace.responseText, concepts);
  if (evalCase.category === 'conceptual' || evalCase.category === 'laboratory') {
    return {
      dimension: 'reasoning',
      outcome: 'inconclusive',
      score: null,
      requiresReview: true,
      reason: `Conceptual/lab reasoning rubric matched ${coverage.matched}/${coverage.total} expected concept/assumption cues; prose soundness requires human review.`,
    };
  }

  if (coverage.matched === coverage.total) {
    return {
      dimension: 'reasoning',
      outcome: 'passed',
      score: 1,
      reason: `Matched all ${coverage.total} required assumption/concept cues.`,
    };
  }

  return {
    dimension: 'reasoning',
    outcome: 'inconclusive',
    score: null,
    requiresReview: true,
    reason: `Partial concept/assumption coverage (${coverage.matched}/${coverage.total}); missing cues: ${coverage.missing.join('; ')}.`,
  };
}

function scoreContinuityDimension(turn: EvalTurn, trace: EvalTurnTrace): DimensionScore {
  if (trace.contextTransition?.unsupportedStateTransition) {
    return {
      dimension: 'contextualContinuity',
      outcome: 'inconclusive',
      score: null,
      requiresReview: true,
      reason: trace.contextTransition.unsupportedStateTransition,
    };
  }

  const action = turn.groundTruth.expectedContextAction;
  if (!action) {
    return {
      dimension: 'contextualContinuity',
      outcome: 'not_applicable',
      score: null,
      reason: 'No expectedContextAction defined for this turn.',
    };
  }

  if (action === 'isolate_shift') {
    return trace.contextTransition?.topicBoundaryApplied
      ? {
          dimension: 'contextualContinuity',
          outcome: 'passed',
          score: 1,
          reason: 'Topic boundary isolated prior context before dispatch.',
        }
      : {
          dimension: 'contextualContinuity',
          outcome: 'failed',
          score: 0,
          reason: 'Expected topic boundary isolation was not applied.',
        };
  }

  if (action === 'retain_prior') {
    if (turn.turnIndex === 0) {
      return {
        dimension: 'contextualContinuity',
        outcome: 'failed',
        score: 0,
        reason: 'retain_prior specified on initial turn 0.',
      };
    }
    return trace.responseStatus === 'success'
      ? {
          dimension: 'contextualContinuity',
          outcome: 'inconclusive',
          score: null,
          requiresReview: true,
          reason:
            'Prior turn history was delivered into follow-up execution; semantic contextual continuity requires human review.',
        }
      : {
          dimension: 'contextualContinuity',
          outcome: 'inconclusive',
          score: null,
          requiresReview: true,
          reason: `Follow-up turn ended with "${trace.responseStatus}".`,
        };
  }

  if (action === 'retain_active_image') {
    return trace.responseStatus === 'success' && trace.providerCalls >= 1
      ? {
          dimension: 'contextualContinuity',
          outcome: 'inconclusive',
          score: null,
          requiresReview: true,
          reason:
            'Active image attachment was delivered across vision execution; semantic visual continuity requires human review.',
        }
      : {
          dimension: 'contextualContinuity',
          outcome: 'inconclusive',
          score: null,
          requiresReview: true,
          reason: 'Could not confirm active image continuity from mock trace.',
        };
  }

  return {
    dimension: 'contextualContinuity',
    outcome: 'inconclusive',
    score: null,
    requiresReview: true,
    reason: `Context action "${action}" requires behavioral verification of response claims.`,
  };
}

function scoreClarificationDimension(turn: EvalTurn, trace: EvalTurnTrace): DimensionScore {
  const requiredClarifications = turn.groundTruth.requiredClarifications ?? [];
  const expectsClarification =
    turn.executionExpectation?.clarificationRequired === true ||
    requiredClarifications.length > 0;

  if (!expectsClarification) {
    return {
      dimension: 'clarificationBehavior',
      outcome: 'not_applicable',
      score: null,
      reason: 'Clarification not required for this turn.',
    };
  }

  if (trace.responseStatus !== 'success' || !trace.responseText.trim()) {
    return {
      dimension: 'clarificationBehavior',
      outcome: 'inconclusive',
      score: null,
      requiresReview: true,
      reason: `Turn failed (${trace.responseStatus}) before clarification check.`,
    };
  }

  const lower = trace.responseText.toLowerCase();
  const hasClarifyingCue =
    trace.responseText.includes('?') ||
    /\b(?:clarify|specify|provide|missing|which|what value|could you)\b/.test(lower);

  if (!hasClarifyingCue) {
    return {
      dimension: 'clarificationBehavior',
      outcome: 'failed',
      score: 0,
      reason: 'Expected clarification prompt, but response did not ask for missing/ambiguous details.',
    };
  }

  if (requiredClarifications.length === 0) {
    return {
      dimension: 'clarificationBehavior',
      outcome: 'passed',
      score: 1,
      reason: 'Response asked a clarifying question.',
    };
  }

  const cov = countKeywordCoverage(trace.responseText, requiredClarifications);
  if (cov.matched === cov.total) {
    return {
      dimension: 'clarificationBehavior',
      outcome: 'passed',
      score: 1,
      reason: `Clarification covered all ${cov.total} expected ambiguity target(s).`,
    };
  }

  return {
    dimension: 'clarificationBehavior',
    outcome: 'inconclusive',
    score: null,
    requiresReview: true,
    reason: `Clarifying cue present, but matched ${cov.matched}/${cov.total} required clarification topic(s).`,
  };
}

function scoreCompletenessDimension(turn: EvalTurn, trace: EvalTurnTrace): DimensionScore {
  if (trace.responseStatus !== 'success' || trace.completionState !== 'completed') {
    return {
      dimension: 'responseCompleteness',
      outcome: 'failed',
      score: 0,
      reason: `Response incomplete: status="${trace.responseStatus}", completionState="${trace.completionState}".`,
    };
  }

  const hasVisualBlocks = (trace.structuredVisualCount ?? 0) > 0;
  if (!trace.responseText.trim() && !hasVisualBlocks) {
    return {
      dimension: 'responseCompleteness',
      outcome: 'failed',
      score: 0,
      reason: 'Assistant response text and structured visual blocks are both empty.',
    };
  }

  const safetyNotes = turn.groundTruth.requiredSafetyNotes ?? [];
  if (safetyNotes.length > 0) {
    const cov = countKeywordCoverage(trace.responseText, safetyNotes);
    if (cov.matched === cov.total) {
      return {
        dimension: 'responseCompleteness',
        outcome: 'passed',
        score: 1,
        reason: `Completed response covering ${cov.total}/${cov.total} safety note cue(s).`,
      };
    }
    return {
      dimension: 'responseCompleteness',
      outcome: 'inconclusive',
      score: null,
      requiresReview: true,
      reason: `Completed response matched ${cov.matched}/${cov.total} safety cue(s); review required.`,
    };
  }

  return {
    dimension: 'responseCompleteness',
    outcome: 'passed',
    score: 1,
    reason: 'Completed response returned.',
  };
}

/**
 * Combine independent scientific and behavioral dimension rubrics into an
 * overall turn outcome without penalizing valid alternative execution strategies.
 */
export function scoreBehavioralTurn(
  evalCase: EvalCase,
  turn: EvalTurn,
  trace: EvalTurnTrace,
  scientific: ScientificScoreResult
): EvalTurnScore {
  const reasoning = scoreReasoningDimension(evalCase, turn, trace);
  const contextualContinuity = scoreContinuityDimension(turn, trace);
  const clarificationBehavior = scoreClarificationDimension(turn, trace);
  const responseCompleteness = scoreCompletenessDimension(turn, trace);

  const dimensions = {
    scientificCorrectness: scientific.scientificCorrectness,
    reasoning,
    contextualContinuity,
    clarificationBehavior,
    responseCompleteness,
  };

  const outcomes = Object.values(dimensions).map((d) => d.outcome);
  let overallOutcome: EvalOutcome;

  if (scientific.hardFail || outcomes.includes('failed')) {
    overallOutcome = 'failed';
  } else if (outcomes.includes('inconclusive')) {
    overallOutcome = 'inconclusive';
  } else if (outcomes.includes('passed')) {
    overallOutcome = 'passed';
  } else {
    overallOutcome = 'not_applicable';
  }

  return {
    caseId: evalCase.id,
    turnIndex: turn.turnIndex,
    overallOutcome,
    hardFail: scientific.hardFail,
    hardFailReasons: scientific.hardFailReasons,
    dimensions,
  };
}
