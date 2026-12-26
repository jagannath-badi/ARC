import type { NormalizedProviderError } from '../../../shared/contracts.js';

/**
 * Allocate bounded timeout budget for the next candidate attempt so a single
 * stalled candidate cannot consume 100% of the request deadline when eligible
 * fallback candidates remain.
 */
export function allocateAttemptTimeoutMs(
  remainingMs: number,
  remainingCandidates: number
): number {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return 0;
  }
  if (!Number.isFinite(remainingCandidates) || remainingCandidates <= 1) {
    return Math.max(1, Math.floor(remainingMs));
  }
  return Math.max(1, Math.floor(remainingMs / remainingCandidates));
}

const NON_FALLBACK_ERROR_CODES = new Set([
  'ABORTED',
  'VALIDATION_ERROR',
  'PAYLOAD_TOO_LARGE',
  'CONFIG_MISSING',
  'AUTH_ERROR',
  'BAD_REQUEST',
]);

/**
 * Shared fallback eligibility policy across provider adapters and channel loops.
 * Distinguishes pre-output transient/timeout/rate-limit/model-rejection failures
 * from credential errors, bad requests, cancellations, and post-partial-stream interruptions.
 */
export function isFallbackEligibleError(
  error: NormalizedProviderError,
  hasNextCandidate: boolean,
  remainingMs: number
): boolean {
  if (!hasNextCandidate || remainingMs <= 0 || error.afterPartialStream) {
    return false;
  }
  if (NON_FALLBACK_ERROR_CODES.has(error.code)) {
    return false;
  }
  if (error.code === 'UNSUPPORTED_CAPABILITY') {
    return true;
  }
  return Boolean(error.retryable);
}

/**
 * Normalize total attempt counts and fallback indicator across nested gateway
 * and adapter candidate loops without distorting single-attempt failures.
 */
export function resolveExecutionAttempts(params: {
  readonly outerAttemptIndex: number;
  readonly cumulativeAttempts: number;
  readonly innerAttemptsUsed?: number;
  readonly innerFallbackUsed?: boolean;
}): { readonly totalAttempts: number; readonly fallbackUsed: boolean } {
  const totalAttempts =
    params.innerAttemptsUsed !== undefined
      ? params.cumulativeAttempts - 1 + params.innerAttemptsUsed
      : params.cumulativeAttempts;
  const fallbackUsed =
    params.outerAttemptIndex > 0 ||
    Boolean(params.innerFallbackUsed) ||
    totalAttempts > 1;
  return { totalAttempts, fallbackUsed };
}
