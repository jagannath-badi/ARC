export interface RateLimitDecision {
  readonly allowed: true;
  readonly remaining: number;
  readonly release: () => void;
}

export interface RateLimitRejection {
  readonly allowed: false;
  readonly status: 429 | 503;
  readonly retryAfterSeconds: number;
  readonly code: 'RATE_LIMITED' | 'CONCURRENCY_LIMIT_EXCEEDED' | 'RATE_LIMIT_UNAVAILABLE';
  readonly message: string;
}

export type RateLimitCheckResult = RateLimitDecision | RateLimitRejection;

export function isServerlessOrProductionRuntime(): boolean {
  return (
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.VERCEL === '1' ||
    process.env.NODE_ENV === 'production'
  );
}

export const RATE_LIMIT_POLICY = {
  INFERENCE_WINDOW_MS: 60_000,
  INFERENCE_MAX_REQUESTS: 20,
  MAX_CONCURRENT: 2,
} as const;

let requestsInWindow = 0;
let resetAtMs = 0;
let activeRequests = 0;

export function acquireInferenceSlot(localWorkspace: boolean): RateLimitCheckResult {
  if (getRateLimitDeploymentStatus(localWorkspace).inferenceBlockedInCurrentRuntime) {
    return {
      allowed: false,
      status: 503,
      retryAfterSeconds: 60,
      code: 'RATE_LIMIT_UNAVAILABLE',
      message: 'Inference is available only in local ARC development.',
    };
  }

  if (activeRequests >= RATE_LIMIT_POLICY.MAX_CONCURRENT) {
    return {
      allowed: false,
      status: 429,
      retryAfterSeconds: 2,
      code: 'CONCURRENCY_LIMIT_EXCEEDED',
      message: 'Too many concurrent requests. Wait for the active response or stop it first.',
    };
  }

  const now = Date.now();
  if (now >= resetAtMs) {
    requestsInWindow = 0;
    resetAtMs = now + RATE_LIMIT_POLICY.INFERENCE_WINDOW_MS;
  }

  if (requestsInWindow >= RATE_LIMIT_POLICY.INFERENCE_MAX_REQUESTS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
    return {
      allowed: false,
      status: 429,
      retryAfterSeconds,
      code: 'RATE_LIMITED',
      message: `Rate limit reached (${RATE_LIMIT_POLICY.INFERENCE_MAX_REQUESTS} requests/min). Retry in ${retryAfterSeconds}s.`,
    };
  }

  requestsInWindow += 1;
  activeRequests += 1;
  let released = false;
  return {
    allowed: true,
    remaining: RATE_LIMIT_POLICY.INFERENCE_MAX_REQUESTS - requestsInWindow,
    release: () => {
      if (released) return;
      released = true;
      activeRequests -= 1;
    },
  };
}

export function getRateLimitDeploymentStatus(localWorkspace: boolean): {
  readonly mode: 'in-memory-single-process';
  readonly distributedReady: false;
  readonly inferenceBlockedInCurrentRuntime: boolean;
  readonly note: string;
} {
  return {
    mode: 'in-memory-single-process',
    distributedReady: false,
    inferenceBlockedInCurrentRuntime: !localWorkspace || isServerlessOrProductionRuntime(),
    note: 'Hosted inference is disabled. This limiter protects only local development.',
  };
}

export function clearRateLimitStateForTests(): void {
  requestsInWindow = 0;
  resetAtMs = 0;
  activeRequests = 0;
}

