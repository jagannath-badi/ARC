import { executeComputation } from '../computation/engine.js';
import type { ComputationRawInput, ComputationResult, ScientificQuantity } from '../computation/types.js';
import {
  detectExtraUnverifiedClaims,
  extractClaimsForComputation,
  findInconsistentArithmeticSubstitutions,
} from './claimExtractor.js';
import type {
  DiscrepancyReason,
  ExtractedClaim,
  ParsedClaimValue,
  VerificationFormulaResult,
  VerificationInput,
  VerificationInputOrigin,
  VerificationOutcome,
  VerificationSummary,
} from './types.js';

/**
 * Heuristic default relative tolerance (0.5%) for comparing formatted natural-language claims.
 *
 * Limitations:
 * - Accommodates standard textbook 3-significant-digit rounding (e.g., 1.59 kHz vs. 1591.55 Hz).
 * - Does not catch sub-0.5% truncation/precision drift or perform significant-figure interval arithmetic.
 */
const DEFAULT_RELATIVE_TOLERANCE = 5e-3;
const ZERO_ABSOLUTE_TOLERANCE = 1e-18;

const ALLOWED_SOURCE_KINDS = new Set(['user_input', 'derived_internal', 'reference_assumption']);

function formatTrustedInputsSummary(computation: ComputationResult): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(computation.inputs)) {
    if (Array.isArray(val)) {
      const list = val as readonly ScientificQuantity[];
      const rendered = list.map((q) => `${q.value}${q.unit ? ` ${q.unit}` : ''}`).join(', ');
      parts.push(`${key} = [${rendered}]`);
    } else {
      const q = val as ScientificQuantity;
      parts.push(`${key} = ${q.value}${q.unit ? ` ${q.unit}` : ''}`);
    }
  }
  return parts.join(', ');
}

function verifySingleFormulaIntegrity(
  originalMessage: string,
  computation: ComputationResult,
  inputOrigin: VerificationInputOrigin = 'natural_language'
): { readonly ok: true } | { readonly ok: false; readonly reason: 'tampered_provenance' | 'untrusted_evidence'; readonly message: string } {
  if (computation.outcome !== 'success' || !computation.result) {
    return {
      ok: false,
      reason: 'untrusted_evidence',
      message: 'Deterministic computation did not produce a valid server result.',
    };
  }

  const rawInputs: Record<string, ComputationRawInput> = {};
  for (const [key, val] of Object.entries(computation.inputs)) {
    const items = Array.isArray(val) ? (val as readonly ScientificQuantity[]) : [val as ScientificQuantity];
    for (const item of items) {
      if (!item.provenance || !ALLOWED_SOURCE_KINDS.has(item.provenance.kind)) {
        return {
          ok: false,
          reason: 'tampered_provenance',
          message: `Input "${key}" lacks trusted non-AI provenance.`,
        };
      }

      if (inputOrigin === 'natural_language') {
        if (item.provenance.kind !== 'user_input' || !item.provenance.sourceSpan || item.provenance.rawInput === undefined) {
          return {
            ok: false,
            reason: 'tampered_provenance',
            message: `Input "${key}" lacks a verified source span binding it to the original user message.`,
          };
        }
      }

      if (item.provenance.sourceSpan) {
        const { start, end } = item.provenance.sourceSpan;
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end <= start ||
          end > originalMessage.length
        ) {
          return {
            ok: false,
            reason: 'tampered_provenance',
            message: `Input "${key}" source span does not fall within the original user message.`,
          };
        }
        const slice = originalMessage.slice(start, end);
        if (item.provenance.rawInput !== undefined && slice !== item.provenance.rawInput) {
          return {
            ok: false,
            reason: 'tampered_provenance',
            message: `Input "${key}" recorded rawInput does not match original message span "${slice}".`,
          };
        }
      }
    }
    rawInputs[key] = val;
  }

  const recomputed = executeComputation({
    formulaId: computation.formulaId,
    inputs: rawInputs,
    preferredOutputUnit: computation.result.unit || undefined,
    ...(inputOrigin === 'natural_language' ? { sourceText: originalMessage } : {}),
  });

  if (recomputed.outcome !== 'success' || !recomputed.result) {
    return {
      ok: false,
      reason: 'tampered_provenance',
      message:
        recomputed.failure?.message ??
        'Computation failed independent evidence integrity re-evaluation.',
    };
  }

  const expected = computation.result.siValue;
  const actual = recomputed.result.siValue;
  const tol = Math.max(ZERO_ABSOLUTE_TOLERANCE, Math.abs(actual) * 1e-9);
  if (Math.abs(expected - actual) > tol || computation.result.dimension !== recomputed.result.dimension) {
    return {
      ok: false,
      reason: 'untrusted_evidence',
      message: 'Computation result disagrees with independent re-evaluation from original inputs.',
    };
  }

  return { ok: true };
}

function compareClaimToExpected(
  claim: ExtractedClaim,
  expected: ScientificQuantity
): { readonly matches: true } | { readonly matches: false; readonly reason: DiscrepancyReason } {
  if (claim.ambiguousUnitless) {
    return { matches: false, reason: 'dimension_mismatch' };
  }

  const c: ParsedClaimValue = claim.quantity;
  if (c.dimension !== expected.dimension) {
    return { matches: false, reason: 'dimension_mismatch' };
  }

  const expectedRep = expected.metadata?.representation ?? 'dc_or_instantaneous';
  if (claim.representation && claim.representation !== expectedRep) {
    return { matches: false, reason: 'representation_mismatch' };
  }

  if (Math.abs(expected.siValue) <= ZERO_ABSOLUTE_TOLERANCE) {
    if (Math.abs(c.siValue) <= ZERO_ABSOLUTE_TOLERANCE) {
      return { matches: true };
    }
    return { matches: false, reason: 'numerical_mismatch' };
  }

  if (c.siValue === 0 && Math.abs(expected.siValue) > ZERO_ABSOLUTE_TOLERANCE) {
    return { matches: false, reason: 'numerical_mismatch' };
  }

  // Opposite sign mismatch (e.g. +10 vs -10)
  if ((expected.siValue < 0 && c.siValue > 0) || (expected.siValue > 0 && c.siValue < 0)) {
    return { matches: false, reason: 'sign_mismatch' };
  }

  const relDiff = Math.abs(c.siValue - expected.siValue) / Math.abs(expected.siValue);
  if (relDiff <= DEFAULT_RELATIVE_TOLERANCE) {
    return { matches: true };
  }

  // Detect power-of-10 / SI-prefix scale mismatch (e.g. 3 mA vs 3 A, 10 mΩ vs 10 MΩ, 1.59 kHz vs 15.9 kHz)
  const ratio = Math.abs(c.siValue / expected.siValue);
  const logRatio = Math.log10(ratio);
  const nearestPow10 = Math.round(logRatio);
  if (nearestPow10 !== 0 && Math.abs(logRatio - nearestPow10) < 0.02) {
    return { matches: false, reason: 'scale_mismatch' };
  }

  return { matches: false, reason: 'numerical_mismatch' };
}

function formatExpectedForCorrection(res: ComputationResult): string {
  const base = res.formattedResult ?? `${res.result?.value ?? ''} ${res.result?.unit ?? ''}`.trim();
  if (res.formulaId === 'elec_rc_cutoff_frequency' && res.result && res.result.unit !== 'Hz') {
    const hz = Number(res.result.siValue.toPrecision(6));
    return `${base} (${hz} Hz)`;
  }
  return base;
}

function verifySingleFormulaAgainstAnswer(
  originalMessage: string,
  answerText: string,
  computation: ComputationResult,
  inputOrigin: VerificationInputOrigin = 'natural_language'
): VerificationFormulaResult {
  const formulaName = computation.formulaName ?? computation.formulaId;
  const expectedDisplay = formatExpectedForCorrection(computation);
  const trustedInputs = formatTrustedInputsSummary(computation);

  const integrity = verifySingleFormulaIntegrity(originalMessage, computation, inputOrigin);
  if (!integrity.ok || !computation.result) {
    return {
      formulaId: computation.formulaId,
      formulaName,
      outcome: 'failed',
      expectedFormatted: expectedDisplay,
      matchedClaims: [],
      discrepancy: {
        formulaId: computation.formulaId,
        formulaName,
        expectedFormatted: expectedDisplay,
        reason: integrity.ok ? 'untrusted_evidence' : integrity.reason,
        message: integrity.ok ? 'Missing trusted result.' : integrity.message,
      },
    };
  }

  const allClaims = extractClaimsForComputation(answerText, computation);
  const anchoredClaims = allClaims.filter((c) => c.kind !== 'standalone_quantity' || Boolean(c.targetFormulaHint));
  const claims = anchoredClaims.length > 0 ? anchoredClaims : allClaims;
  const nonAmbiguousClaims = claims.filter((c) => !c.ambiguousUnitless);
  const unitlessAmbiguous = claims.filter((c) => c.ambiguousUnitless);
  const badArithmeticSubstitutions = findInconsistentArithmeticSubstitutions(answerText);

  if (nonAmbiguousClaims.length === 0) {
    if (unitlessAmbiguous.length > 0) {
      return {
        formulaId: computation.formulaId,
        formulaName,
        outcome: 'inconclusive',
        expectedFormatted: expectedDisplay,
        matchedClaims: claims,
      };
    }
    return {
      formulaId: computation.formulaId,
      formulaName,
      outcome: 'inconclusive',
      expectedFormatted: expectedDisplay,
      matchedClaims: [],
    };
  }

  const expected = computation.result;
  const failingClaims: Array<{ readonly claim: ExtractedClaim; readonly reason: DiscrepancyReason }> = [];

  for (const claim of nonAmbiguousClaims) {
    const cmp = compareClaimToExpected(claim, expected);
    if (!cmp.matches) {
      failingClaims.push({ claim, reason: cmp.reason });
    }
  }

  if (failingClaims.length === 0) {
    if (badArithmeticSubstitutions.length > 0) {
      const inputPhrase = trustedInputs ? ` (${trustedInputs})` : '';
      return {
        formulaId: computation.formulaId,
        formulaName,
        outcome: 'failed',
        expectedFormatted: expectedDisplay,
        matchedClaims: claims,
        discrepancy: {
          formulaId: computation.formulaId,
          formulaName,
          expectedFormatted: expectedDisplay,
          expectedQuantity: computation.result,
          claimedText: badArithmeticSubstitutions[0],
          reason: 'numerical_mismatch',
          message: `For ${formulaName}${inputPhrase}, the intermediate arithmetic (${badArithmeticSubstitutions[0]}) is inconsistent; the computed result is ${expectedDisplay}.`,
        },
      };
    }
    // Do not report unqualified success if unresolved/ambiguous claims remain (e.g., "I = 3 mA. I = 7.")
    if (unitlessAmbiguous.length > 0) {
      return {
        formulaId: computation.formulaId,
        formulaName,
        outcome: 'inconclusive',
        expectedFormatted: expectedDisplay,
        matchedClaims: claims,
      };
    }
    return {
      formulaId: computation.formulaId,
      formulaName,
      outcome: 'passed',
      expectedFormatted: expectedDisplay,
      matchedClaims: claims,
    };
  }

  // Deduplicate physically equivalent claims (e.g. 4.82 kHz and 4823 Hz) before classifying conflicts
  const firstFail = failingClaims[0]!;
  const distinctRepresentatives: ExtractedClaim[] = [];
  for (const claim of nonAmbiguousClaims) {
    const matchesExisting = distinctRepresentatives.some((rep) => {
      if (claim.quantity.dimension !== rep.quantity.dimension) return false;
      if ((claim.representation ?? 'dc_or_instantaneous') !== (rep.representation ?? 'dc_or_instantaneous')) {
        return false;
      }
      if (Math.abs(rep.quantity.siValue) <= ZERO_ABSOLUTE_TOLERANCE) {
        return Math.abs(claim.quantity.siValue) <= ZERO_ABSOLUTE_TOLERANCE;
      }
      return (
        Math.abs(claim.quantity.siValue - rep.quantity.siValue) / Math.abs(rep.quantity.siValue) <=
        DEFAULT_RELATIVE_TOLERANCE
      );
    });
    if (!matchesExisting) {
      distinctRepresentatives.push(claim);
    }
  }

  const reason: DiscrepancyReason =
    distinctRepresentatives.length > 1 || unitlessAmbiguous.length > 0
      ? 'conflicting_claims'
      : firstFail.reason;

  const inputPhrase = trustedInputs ? ` (${trustedInputs})` : '';
  let detailMessage: string;
  if (reason === 'conflicting_claims') {
    const conflictTokens = Array.from(
      new Set([
        ...distinctRepresentatives.map((c) => c.normalizedText),
        ...unitlessAmbiguous.map((c) => c.normalizedText),
      ])
    );
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay}, rather than the conflicting values stated (${conflictTokens.join(' vs. ')}).`;
  } else if (reason === 'dimension_mismatch') {
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay} (${expected.dimension}), rather than ${firstFail.claim.normalizedText} (${firstFail.claim.quantity.dimension}).`;
  } else if (reason === 'representation_mismatch') {
    const repLabel = expected.metadata?.representation ?? 'dc_or_instantaneous';
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay} (${repLabel}), rather than ${firstFail.claim.representation ?? 'alternate'} ${firstFail.claim.normalizedText}.`;
  } else if (reason === 'sign_mismatch') {
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay}, rather than ${firstFail.claim.normalizedText} (opposite sign).`;
  } else if (reason === 'scale_mismatch') {
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay}, rather than ${firstFail.claim.normalizedText} (unit-prefix mismatch).`;
  } else {
    detailMessage = `For ${formulaName}${inputPhrase}, the computed result is ${expectedDisplay}, rather than ${firstFail.claim.normalizedText}.`;
  }

  return {
    formulaId: computation.formulaId,
    formulaName,
    outcome: 'failed',
    expectedFormatted: expectedDisplay,
    matchedClaims: claims,
    discrepancy: {
      formulaId: computation.formulaId,
      formulaName,
      expectedFormatted: expectedDisplay,
      expectedQuantity: expected,
      claimedText: firstFail.claim.rawText,
      claimedQuantity: firstFail.claim.quantity,
      reason,
      message: detailMessage,
    },
  };
}

function buildCombinedCorrectionMessage(results: readonly VerificationFormulaResult[]): string {
  const failed = results.filter((r) => r.outcome === 'failed' && r.discrepancy);
  const passed = results.filter((r) => r.outcome === 'passed');
  const failedParts = failed.map((r) => r.discrepancy!.message);

  if (passed.length > 0) {
    const unchangedParts = passed.map(
      (p) => `${p.formulaName} remains ${p.expectedFormatted ?? 'verified'}`
    );
    return `${failedParts.join(' ')} (${unchangedParts.join('; ')}.)`;
  }

  return failedParts.join(' ');
}

/**
 * Performs independent, provider-neutral verification of completed AI answers against
 * trusted user inputs and server-side deterministic computation results.
 * Never alters prose numbers blindly, never runs extra LLM calls, and never produces confidence badges.
 */
export function verifyAssistantCalculationResponse(input: VerificationInput): VerificationSummary {
  if (!input.isSupportedCalculation || input.computationResults.length === 0) {
    return {
      outcome: 'out_of_scope',
      results: [],
      correctionApplied: false,
      note: 'No supported deterministic calculation applies to this turn.',
    };
  }

  if (
    input.responseStatus !== 'success' ||
    input.completionState !== 'completed' ||
    !input.answerText.trim()
  ) {
    return {
      outcome: 'skipped',
      results: [],
      correctionApplied: false,
      note: `Verification skipped because response state is "${input.completionState}" (status: ${input.responseStatus}).`,
    };
  }

  const inputOrigin: VerificationInputOrigin = input.inputOrigin ?? 'natural_language';
  const formulaResults = input.computationResults.map((res) =>
    verifySingleFormulaAgainstAnswer(input.originalMessage, input.answerText, res, inputOrigin)
  );

  const failed = formulaResults.filter((r) => r.outcome === 'failed');
  const inconclusive = formulaResults.filter((r) => r.outcome === 'inconclusive');

  if (failed.length > 0) {
    const correctionMessage = buildCombinedCorrectionMessage(formulaResults);
    return {
      outcome: 'failed',
      results: formulaResults,
      correctionApplied: true,
      correctionNotice: {
        kind: 'correction',
        message: correctionMessage,
      },
    };
  }

  let overallOutcome: VerificationOutcome = inconclusive.length > 0 ? 'inconclusive' : 'passed';
  let note: string | undefined;
  if (overallOutcome === 'passed') {
    const extraClaims = detectExtraUnverifiedClaims(input.answerText, input.computationResults);
    if (extraClaims.length > 0) {
      overallOutcome = 'inconclusive';
      note = `Additional unverified engineering claim(s) present (${extraClaims.slice(0, 3).join(', ')}).`;
    }
  }

  return {
    outcome: overallOutcome,
    results: formulaResults,
    correctionApplied: false,
    ...(note ? { note } : {}),
  };
}

/**
 * Verifies deterministic computation provenance and input integrity against the original
 * user message without running AI text claim extraction (used on direct zero-LLM turns).
 */
export function verifyComputationEvidenceIntegrity(
  originalMessage: string,
  computationResults: readonly ComputationResult[],
  inputOrigin: VerificationInputOrigin = 'natural_language'
): VerificationSummary {
  if (computationResults.length === 0) {
    return {
      outcome: 'out_of_scope',
      results: [],
      correctionApplied: false,
    };
  }

  const results: VerificationFormulaResult[] = computationResults.map((computation) => {
    const formulaName = computation.formulaName ?? computation.formulaId;
    const expectedDisplay = formatExpectedForCorrection(computation);
    const check = verifySingleFormulaIntegrity(originalMessage, computation, inputOrigin);
    if (!check.ok) {
      return {
        formulaId: computation.formulaId,
        formulaName,
        outcome: 'failed',
        expectedFormatted: expectedDisplay,
        matchedClaims: [],
        discrepancy: {
          formulaId: computation.formulaId,
          formulaName,
          expectedFormatted: expectedDisplay,
          reason: check.reason,
          message: check.message,
        },
      };
    }
    return {
      formulaId: computation.formulaId,
      formulaName,
      outcome: 'passed',
      expectedFormatted: expectedDisplay,
      matchedClaims: [],
    };
  });

  const failed = results.filter((r) => r.outcome === 'failed');
  return {
    outcome: failed.length > 0 ? 'failed' : 'passed',
    results,
    correctionApplied: false,
    ...(failed.length > 0
      ? {
          correctionNotice: {
            kind: 'correction' as const,
            message: failed.map((f) => f.discrepancy!.message).join(' '),
          },
        }
      : {}),
  };
}
