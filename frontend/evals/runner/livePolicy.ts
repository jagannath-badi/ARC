import type { CapabilityChannel } from '../../shared/contracts.js';
import type { ArcAssistantResponse, EvalExecutionMode } from '../schema/evalTypes.js';

export class LiveEvalAuthorizationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'LiveEvalAuthorizationError';
    this.code = code;
  }
}

export interface LiveAuthorizationInput {
  readonly mode: EvalExecutionMode;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cliConfirmLive?: boolean;
  readonly maxUpstreamRequests?: number;
  readonly estimatedMaxTokens?: number;
}

/**
 * Enforce mock-by-default execution and dual opt-in (environment + CLI confirmation)
 * plus valid integer upstream request budgets before live inference is permitted.
 */
export function assertLiveEvaluationAuthorized(input: LiveAuthorizationInput): void {
  if (input.mode === 'mock') {
    return;
  }

  const envOptIn = input.env.ARC_EVAL_LIVE?.trim().toLowerCase();
  if (envOptIn !== '1' && envOptIn !== 'true') {
    throw new LiveEvalAuthorizationError(
      'LIVE_ENV_OPT_IN_REQUIRED',
      'Live evaluation requires explicit environment opt-in ARC_EVAL_LIVE=1.'
    );
  }

  if (input.cliConfirmLive !== true) {
    throw new LiveEvalAuthorizationError(
      'LIVE_CLI_CONFIRMATION_REQUIRED',
      'Live evaluation requires explicit CLI/runner confirmation (--confirm-live).'
    );
  }

  if (
    typeof input.maxUpstreamRequests !== 'number' ||
    !Number.isInteger(input.maxUpstreamRequests) ||
    input.maxUpstreamRequests <= 0
  ) {
    throw new LiveEvalAuthorizationError(
      'INVALID_UPSTREAM_BUDGET',
      'Live evaluation requires a positive integer maxUpstreamRequests ceiling.'
    );
  }

  if (
    input.estimatedMaxTokens !== undefined &&
    (!Number.isInteger(input.estimatedMaxTokens) || input.estimatedMaxTokens <= 0)
  ) {
    throw new LiveEvalAuthorizationError(
      'INVALID_TOKEN_ESTIMATE',
      'estimatedMaxTokens must be a positive integer when provided.'
    );
  }
}

/**
 * Pre-dispatch upstream HTTP request budget enforced before every provider request,
 * including automatic retries and model/provider fallbacks.
 */
export class UpstreamRequestBudget {
  readonly limit: number;
  private _used = 0;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new LiveEvalAuthorizationError(
        'INVALID_UPSTREAM_BUDGET',
        `UpstreamRequestBudget requires a positive integer limit (got ${String(limit)}).`
      );
    }
    this.limit = limit;
  }

  get used(): number {
    return this._used;
  }

  get remaining(): number {
    return Math.max(0, this.limit - this._used);
  }

  isExhausted(): boolean {
    return this._used >= this.limit;
  }

  consumeOrThrow(channel: CapabilityChannel, contextLabel = 'upstream_request'): void {
    if (this._used + 1 > this.limit) {
      throw new LiveEvalAuthorizationError(
        'UPSTREAM_BUDGET_EXCEEDED',
        `Upstream request budget exhausted (${this._used}/${this.limit} used) before ${channel} ${contextLabel}.`
      );
    }
    this._used += 1;
  }
}

export interface LiveStopDecision {
  readonly code: string;
  readonly reason: string;
}

export interface LiveStopLatch {
  decision: LiveStopDecision | null;
}

export function createUpstreamRateLimitStopDecision(
  channel: CapabilityChannel
): LiveStopDecision {
  return {
    code: 'RATE_LIMITED',
    reason: `Stopped live evaluation on upstream HTTP 429 rate limit (${channel} channel).`,
  };
}

/**
 * Classify upstream responses (including latched intermediate HTTP 429s) that
 * must terminate the live evaluation run immediately while preserving
 * previously completed traces.
 */
export function shouldStopLiveRunOnResponse(
  response: ArcAssistantResponse,
  latchedStopDecision?: LiveStopDecision | null
): LiveStopDecision | null {
  if (latchedStopDecision) {
    return latchedStopDecision;
  }

  if (response.status !== 'error' || !response.error) {
    return null;
  }

  const err = response.error;
  if (err.httpStatus === 429 || err.code === 'RATE_LIMITED') {
    return {
      code: 'RATE_LIMITED',
      reason: `Stopped live evaluation on rate limit / quota exhaustion (${err.message}).`,
    };
  }

  if (
    err.code === 'AUTH_ERROR' ||
    err.code === 'FORBIDDEN' ||
    err.code === 'CONFIG_MISSING' ||
    err.httpStatus === 401 ||
    err.httpStatus === 403
  ) {
    return {
      code: err.code,
      reason: `Stopped live evaluation on authentication/configuration failure (${err.code}).`,
    };
  }

  return null;
}
