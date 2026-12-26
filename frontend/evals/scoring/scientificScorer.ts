import type {
  DimensionScore,
  EvalTurn,
  EvalTurnTrace,
} from '../schema/evalTypes.js';
import {
  compareExpectedToClaim,
  extractIndependentClaimsFromText,
} from './numericalParser.js';

export interface ScientificScoreResult {
  readonly scientificCorrectness: DimensionScore;
  readonly hardFail: boolean;
  readonly hardFailReasons: readonly string[];
}

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findDirectUnacceptableErrorMatches(
  responseText: string,
  unacceptableErrors: readonly string[]
): string[] {
  const normalizedResp = responseText.toLowerCase().replace(/\s+/g, ' ');
  const matched: string[] = [];

  for (const errRule of unacceptableErrors) {
    // Only match explicit literal directive markers prefixed with "literal:" or short unambiguous verbatim assertions
    const literalTarget = errRule.startsWith('literal:')
      ? errRule.slice('literal:'.length).trim().toLowerCase()
      : null;
    if (literalTarget && literalTarget.length >= 6 && normalizedResp.includes(literalTarget)) {
      matched.push(`Matched forbidden assertion: "${errRule}".`);
    }
  }
  return matched;
}

/**
 * Independently score numerical scientific correctness and hard-fail scientific
 * errors without relying on ARC's production verifier or execution strategy labels.
 */
export function scoreScientificTurn(
  turn: EvalTurn,
  trace: EvalTurnTrace
): ScientificScoreResult {
  const expectedResults = turn.groundTruth.expectedResults ?? [];
  const hardFailReasons = findDirectUnacceptableErrorMatches(
    trace.responseText,
    turn.groundTruth.unacceptableErrors
  );

  if (hardFailReasons.length > 0) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'failed',
        score: 0,
        reason: hardFailReasons.join('; '),
      },
      hardFail: true,
      hardFailReasons,
    };
  }

  if (expectedResults.length === 0) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'not_applicable',
        score: null,
        reason: 'No numerical expectedResults defined for this turn.',
      },
      hardFail: false,
      hardFailReasons: [],
    };
  }

  if (trace.responseStatus !== 'success' || !trace.responseText.trim()) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'inconclusive',
        score: null,
        requiresReview: true,
        reason: `Turn ended with status="${trace.responseStatus}" (${trace.completionState}); numerical claims could not be verified.`,
      },
      hardFail: false,
      hardFailReasons: [],
    };
  }

  const extracted = extractIndependentClaimsFromText(trace.responseText).filter((c) => !c.negated);
  if (extracted.length === 0) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'inconclusive',
        score: null,
        requiresReview: true,
        reason: 'No parseable numerical quantities with SI/physical units were found in the response.',
      },
      hardFail: false,
      hardFailReasons: [],
    };
  }

  let matchedCount = 0;
  const failureReasons: string[] = [];
  const missingTargets: string[] = [];

  for (const expected of expectedResults) {
    const expLabelNorm = normalizeLabel(expected.variable);
    const labelMatched = extracted.filter(
      (c) => c.label !== undefined && normalizeLabel(c.label) === expLabelNorm
    );
    const pool = labelMatched.length > 0 ? labelMatched : extracted;

    const comparisons = pool.map((claim) => ({
      claim,
      result: compareExpectedToClaim(expected, claim),
    }));

    const passing = comparisons.find((item) => item.result.match);
    if (passing) {
      matchedCount += 1;
      continue;
    }

    const specificMismatch = comparisons.find(
      (item) =>
        item.result.reason === 'scale_mismatch' ||
        item.result.reason === 'sign_mismatch' ||
        item.result.reason === 'representation_mismatch' ||
        (labelMatched.length > 0 && item.result.reason === 'numerical_mismatch') ||
        item.result.reason === 'numerical_mismatch'
    );

    if (specificMismatch) {
      failureReasons.push(
        `${expected.variable}: expected ${expected.value} ${expected.unit}, found "${specificMismatch.claim.rawText}" (${specificMismatch.result.reason}).`
      );
    } else {
      missingTargets.push(`${expected.variable} (${expected.unit})`);
    }
  }

  if (failureReasons.length > 0) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'failed',
        score: 0,
        reason: failureReasons.join(' '),
      },
      hardFail: false,
      hardFailReasons: [],
    };
  }

  if (missingTargets.length > 0 || matchedCount < expectedResults.length) {
    return {
      scientificCorrectness: {
        dimension: 'scientificCorrectness',
        outcome: 'inconclusive',
        score: null,
        requiresReview: true,
        reason: `Could not match target quantity/unit in response: ${missingTargets.join(', ')}.`,
      },
      hardFail: false,
      hardFailReasons: [],
    };
  }

  return {
    scientificCorrectness: {
      dimension: 'scientificCorrectness',
      outcome: 'passed',
      score: 1,
      reason: `Matched all ${expectedResults.length} expected numerical quantity/tolerance check(s).`,
    },
    hardFail: false,
    hardFailReasons: [],
  };
}
