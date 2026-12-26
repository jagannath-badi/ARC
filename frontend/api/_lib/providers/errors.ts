import type {
  CapabilityChannel,
  NormalizedProviderError,
  ProviderErrorCode,
  ProviderProtocol,
} from '../../../shared/contracts.js';

const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9_.-]+/gi;
const QUERY_PARAM_SECRET_PATTERN = /(api[_-]?key|apikey|secret|password|key|token|auth)=([^&\s"'`<>]+)/gi;
const SK_KEY_PATTERN = /sk-[a-zA-Z0-9_-]{8,}/g;
const GOOGLE_KEY_PATTERN = /AIza[0-9A-Za-z_-]{20,}/g;
const GENERIC_KEY_PREFIX_PATTERN = /\b(?:gsk|xai|or|pk|rk)_[a-zA-Z0-9_-]{12,}/g;
const WINDOWS_PATH_PATTERN = /[A-Za-z]:\\[^\s\n"'<>]+/g;
const UNIX_PATH_PATTERN = /\/(?:home|Users|root|etc|var)\/[^\s\n"'<>]+/g;
const URL_QUERY_PATTERN = /(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi;

export interface ProviderErrorMetadata {
  readonly code: ProviderErrorCode;
  readonly message: string;
  readonly protocol?: ProviderProtocol;
  readonly channel?: CapabilityChannel;
  readonly httpStatus?: number;
  readonly retryAfterSeconds?: number;
  readonly retryable: boolean;
  readonly afterPartialStream: boolean;
  readonly partialText?: string;
  readonly attemptsUsed?: number;
  readonly fallbackUsed?: boolean;
}

export class ArcProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly protocol?: ProviderProtocol;
  readonly channel?: CapabilityChannel;
  readonly httpStatus?: number;
  readonly retryAfterSeconds?: number;
  readonly retryable: boolean;
  readonly afterPartialStream: boolean;
  readonly partialText?: string;
  readonly attemptsUsed?: number;
  readonly fallbackUsed?: boolean;

  constructor(meta: ProviderErrorMetadata) {
    super(meta.message);
    this.name = 'ArcProviderError';
    this.code = meta.code;
    this.protocol = meta.protocol;
    this.channel = meta.channel;
    this.httpStatus = meta.httpStatus;
    this.retryAfterSeconds = meta.retryAfterSeconds;
    this.retryable = meta.retryable;
    this.afterPartialStream = meta.afterPartialStream;
    this.partialText = meta.partialText;
    this.attemptsUsed = meta.attemptsUsed;
    this.fallbackUsed = meta.fallbackUsed;
  }
}

function redactSensitiveTokens(text: string): string {
  return text
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(QUERY_PARAM_SECRET_PATTERN, '$1=[REDACTED]')
    .replace(SK_KEY_PATTERN, 'sk-[REDACTED]')
    .replace(GOOGLE_KEY_PATTERN, 'AIza[REDACTED]')
    .replace(GENERIC_KEY_PREFIX_PATTERN, '[REDACTED_KEY]')
    .replace(WINDOWS_PATH_PATTERN, '[local path]')
    .replace(UNIX_PATH_PATTERN, '[system path]')
    .replace(URL_QUERY_PATTERN, '$1');
}

function extractEmbeddedJsonErrorMessage(text: string): string {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return text;
  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      error?: { message?: unknown; detail?: unknown };
      detail?: unknown;
      message?: unknown;
    };
    const extracted =
      parsed?.error?.message ??
      parsed?.error?.detail ??
      parsed?.detail ??
      parsed?.message;
    if (typeof extracted === 'string' && extracted.trim()) {
      const prefix = text.slice(0, jsonMatch.index).trim();
      return prefix ? `${prefix}: ${extracted.trim()}` : extracted.trim();
    }
  } catch {
    // Keep original redacted text when embedded JSON cannot be parsed.
  }
  return text;
}

/**
 * Independently sanitizes provider errors without importing legacy backend modules.
 */
export function sanitizeProviderErrorMessage(rawMessage?: string | null): string {
  if (!rawMessage || typeof rawMessage !== 'string') {
    return 'Upstream provider request failed.';
  }

  let text = rawMessage.trim();
  if (!text) return 'Upstream provider request failed.';

  text = redactSensitiveTokens(text);
  text = extractEmbeddedJsonErrorMessage(text);
  text = redactSensitiveTokens(text);

  const lower = text.toLowerCase();
  if (lower.includes('422') || lower.includes('unprocessable') || lower.includes('could not be screened')) {
    return 'Upstream endpoint rejected the request payload as unprocessable (HTTP 422).';
  }
  if (lower.includes('413') || lower.includes('payload too large') || lower.includes('too large')) {
    return 'Request payload exceeded upstream endpoint size limits (HTTP 413).';
  }
  if (lower.includes('http 401') || lower.includes('status: 401') || lower.includes('401 unauthorized')) {
    return 'Authentication failed with the configured upstream endpoint (HTTP 401).';
  }
  if (lower.includes('http 403') || lower.includes('status: 403') || lower.includes('forbidden')) {
    return 'Access forbidden by the configured upstream endpoint (HTTP 403).';
  }
  if (lower.includes('http 429') || lower.includes('status: 429') || lower.includes('rate limit') || lower.includes('rate_limit')) {
    return 'Upstream endpoint rate limit reached (HTTP 429).';
  }
  if (lower.includes('http 503') || lower.includes('status: 503') || lower.includes('overloaded')) {
    return 'Upstream endpoint temporarily unavailable or overloaded (HTTP 503).';
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return 'Upstream endpoint request timed out.';
  }

  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

const UNSUPPORTED_VISION_CAPABILITY_PATTERN =
  /does not support (?:image|images|vision|multimodal)|image_url.*not supported|unsupported.*(?:image|vision|modality|media)|expected.*string|content.*must be.*string/i;

const UNSUPPORTED_STRUCTURED_OUTPUT_PATTERN =
  /response_format|json_schema|structured.?output/i;

const CREDENTIAL_403_PATTERN =
  /(?:invalid|incorrect|expired|revoked|missing|bad|unauthorized)\s+(?:api[\s_-]?key|token|credentials?)|\binvalid_api_key\b|\bauthentication\b|\baccount\s+(?:disabled|suspended|deactivated|terminated)\b|\b(?:billing|insufficient[_\s]+(?:quota|credits?|funds))\b/i;

export function classifyHttpStatusError(
  status: number,
  rawBody: string,
  protocol: ProviderProtocol,
  channel: CapabilityChannel,
  afterPartialStream = false,
  retryAfterSeconds?: number
): ArcProviderError {
  const sanitized = sanitizeProviderErrorMessage(`HTTP ${status}: ${rawBody}`);

  if (status === 401) {
    return new ArcProviderError({
      code: 'AUTH_ERROR',
      message: sanitized,
      protocol,
      channel,
      httpStatus: status,
      retryable: false,
      afterPartialStream,
    });
  }
  if (status === 403) {
    const isCredentialFailure = CREDENTIAL_403_PATTERN.test(rawBody);
    return new ArcProviderError({
      code: 'FORBIDDEN',
      message: sanitized,
      protocol,
      channel,
      httpStatus: status,
      retryable: !afterPartialStream && !isCredentialFailure,
      afterPartialStream,
    });
  }
  if (status === 429) {
    return new ArcProviderError({
      code: 'RATE_LIMITED',
      message: sanitized,
      protocol,
      channel,
      httpStatus: status,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      retryable: !afterPartialStream,
      afterPartialStream,
    });
  }
  if (status === 413) {
    return new ArcProviderError({
      code: 'PAYLOAD_TOO_LARGE',
      message: sanitized,
      protocol,
      channel,
      httpStatus: status,
      retryable: false,
      afterPartialStream,
    });
  }
  if ((status === 400 || status === 422) && channel === 'vision' && UNSUPPORTED_VISION_CAPABILITY_PATTERN.test(rawBody)) {
    return new ArcProviderError({
      code: 'UNSUPPORTED_CAPABILITY',
      message: 'Configured vision endpoint/model rejected multimodal image_url payload.',
      protocol,
      channel,
      httpStatus: status,
      retryable: false,
      afterPartialStream,
    });
  }
  if ((status === 400 || status === 422) && channel === 'text' && UNSUPPORTED_STRUCTURED_OUTPUT_PATTERN.test(rawBody)) {
    return new ArcProviderError({
      code: 'UNSUPPORTED_CAPABILITY',
      message: 'Configured text endpoint/model rejected strict structured output response_format.',
      protocol,
      channel,
      httpStatus: status,
      retryable: false,
      afterPartialStream,
    });
  }
  if (status === 400 || status === 422) {
    return new ArcProviderError({
      code: 'BAD_REQUEST',
      message: sanitized,
      protocol,
      channel,
      httpStatus: status,
      retryable: false,
      afterPartialStream,
    });
  }
  return new ArcProviderError({
    code: 'UPSTREAM_UNAVAILABLE',
    message: sanitized,
    protocol,
    channel,
    httpStatus: status,
    retryable: !afterPartialStream,
    afterPartialStream,
  });
}

export interface NormalizeErrorContext {
  readonly protocol?: ProviderProtocol;
  readonly channel?: CapabilityChannel;
  readonly callerSignal?: AbortSignal;
  readonly timeoutSignal?: AbortSignal;
  readonly afterPartialStream?: boolean;
  readonly partialText?: string;
}

export function normalizeProviderError(
  err: unknown,
  context: NormalizeErrorContext = {}
): {
  readonly normalized: NormalizedProviderError;
  readonly partialText?: string;
  readonly attemptsUsed?: number;
  readonly fallbackUsed?: boolean;
} {
  const partialFlag = Boolean(context.afterPartialStream);
  const callerAborted = Boolean(context.callerSignal?.aborted);
  const timedOut = Boolean(context.timeoutSignal?.aborted) && !callerAborted;
  const attemptsUsed = err instanceof ArcProviderError ? err.attemptsUsed : undefined;
  const fallbackUsed = err instanceof ArcProviderError ? err.fallbackUsed : undefined;

  if (callerAborted) {
    return {
      normalized: {
        code: 'ABORTED',
        message: 'Request was cancelled by the caller.',
        protocol: context.protocol,
        channel: context.channel,
        retryable: false,
        afterPartialStream: partialFlag,
      },
      partialText: context.partialText,
      attemptsUsed,
      fallbackUsed,
    };
  }

  if (err instanceof ArcProviderError) {
    const afterPartial = err.afterPartialStream || partialFlag;
    const code: ProviderErrorCode =
      timedOut ? 'TIMEOUT' : afterPartial && err.code !== 'ABORTED' ? 'STREAM_INTERRUPTED' : err.code;
    return {
      normalized: {
        code,
        message: sanitizeProviderErrorMessage(err.message),
        protocol: err.protocol ?? context.protocol,
        channel: err.channel ?? context.channel,
        ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {}),
        ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
        retryable: afterPartial ? false : err.retryable,
        afterPartialStream: afterPartial,
      },
      partialText: err.partialText ?? context.partialText,
      attemptsUsed,
      fallbackUsed,
    };
  }

  const rawName = err instanceof Error ? err.name : '';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (timedOut || rawName === 'TimeoutError' || lower.includes('timed out') || lower.includes('timeout')) {
    return {
      normalized: {
        code: 'TIMEOUT',
        message: 'Upstream endpoint request timed out.',
        protocol: context.protocol,
        channel: context.channel,
        retryable: !partialFlag,
        afterPartialStream: partialFlag,
      },
      partialText: context.partialText,
    };
  }

  if (rawName === 'AbortError' || lower.includes('aborted')) {
    return {
      normalized: {
        code: 'ABORTED',
        message: 'Upstream request was cancelled.',
        protocol: context.protocol,
        channel: context.channel,
        retryable: false,
        afterPartialStream: partialFlag,
      },
      partialText: context.partialText,
    };
  }

  if (partialFlag) {
    return {
      normalized: {
        code: 'STREAM_INTERRUPTED',
        message: `Stream interrupted before completion: ${sanitizeProviderErrorMessage(rawMessage)}`,
        protocol: context.protocol,
        channel: context.channel,
        retryable: false,
        afterPartialStream: true,
      },
      partialText: context.partialText,
    };
  }

  return {
    normalized: {
      code: 'UPSTREAM_UNAVAILABLE',
      message: sanitizeProviderErrorMessage(rawMessage),
      protocol: context.protocol,
      channel: context.channel,
      retryable: true,
      afterPartialStream: false,
    },
  };
}

export interface LinkedDeadlineSignals {
  readonly signal: AbortSignal;
  readonly timeoutSignal: AbortSignal;
  cleanup(): void;
}

export function createLinkedTimeoutSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal
): LinkedDeadlineSignals {
  const controller = new AbortController();
  const timeoutController = new AbortController();
  const timeoutSignal = timeoutController.signal;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const clearDeadlineTimer = () => {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
  };

  const onTimeout = () => {
    clearDeadlineTimer();
    controller.abort(timeoutSignal.reason);
  };

  const onCallerAbort = () => {
    clearDeadlineTimer();
    timeoutSignal.removeEventListener('abort', onTimeout);
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    timeoutSignal.addEventListener('abort', onTimeout, { once: true });
    // Explicit referenced timer avoids Node 22 AbortSignal.timeout() unref'd early event-loop exit.
    const delayMs = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 0;
    timeoutTimer = setTimeout(() => {
      timeoutTimer = undefined;
      timeoutController.abort(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      );
    }, delayMs);
  }

  return {
    signal: controller.signal,
    timeoutSignal,
    cleanup() {
      clearDeadlineTimer();
      callerSignal?.removeEventListener('abort', onCallerAbort);
      timeoutSignal.removeEventListener('abort', onTimeout);
    },
  };
}

export function raceWithAbortSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason : new Error('Request aborted');
    return Promise.reject(reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}
