import type { ExtendedRequest, ExtendedResponse } from './_lib/http.js';
import { isSameOriginRequest, parseBoundedJsonBody, sendJson, setSecurityHeaders } from './_lib/http.js';
import { createProviderGateway } from './_lib/providers/gateway.js';
import type { TextProviderGateway } from './_lib/providers/types.js';
import { acquireInferenceSlot } from './_lib/security/rateLimit.js';
import {
  createStreamResponseState,
  executeHttpTurnResponse,
  handleStreamOrJsonCatchError,
  wantsStreamingResponse,
} from './_lib/streaming.js';

export interface ChatHandlerDeps {
  readonly localWorkspace?: boolean;
  readonly gateway?: TextProviderGateway;
}

function mapErrorStatusCode(code?: string): number {
  switch (code) {
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'RATE_LIMITED':
      return 429;
    case 'UNSUPPORTED_CAPABILITY':
      return 501;
    case 'CONFIG_MISSING':
    case 'UPSTREAM_UNAVAILABLE':
    case 'TIMEOUT':
      return 503;
    case 'AUTH_ERROR':
    case 'FORBIDDEN':
      return 502;
    default:
      return 400;
  }
}

export default async function handler(
  req: ExtendedRequest,
  res: ExtendedResponse,
  deps: ChatHandlerDeps = {}
) {
  setSecurityHeaders(res);

  if (req.method !== 'POST') {
    sendJson(res, 405, {
      status: 'error',
      error_type: 'METHOD_NOT_ALLOWED',
      answer: 'Method Not Allowed. Use POST for chat.',
    });
    return;
  }

  if (!isSameOriginRequest(req)) {
    sendJson(res, 403, {
      status: 'error',
      error_type: 'CROSS_ORIGIN_REQUEST',
      answer: 'Use the ARC workbench from its own origin.',
    });
    return;
  }

  const parsed = await parseBoundedJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, {
      status: 'error',
      error_type: parsed.code,
      answer: parsed.message,
      fallback_used: false,
      attempts: 0,
    });
    return;
  }

  const slot = acquireInferenceSlot(deps.localWorkspace === true);
  if (!slot.allowed) {
    if (slot.status === 429) {
      res.setHeader('Retry-After', String(slot.retryAfterSeconds));
    }
    sendJson(res, slot.status, {
      status: 'error',
      error_type: slot.code,
      answer: slot.message,
      ...(slot.status === 429 ? { retry_after: slot.retryAfterSeconds } : {}),
      fallback_used: false,
      attempts: 0,
    });
    return;
  }

  const abortController = new AbortController();
  const handleClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
    slot.release();
  };
  res.on?.('close', handleClose);

  let wantsStream = false;
  const streamState = createStreamResponseState();
  try {
    const body = parsed.data;
    wantsStream = wantsStreamingResponse(req, body);

    const envelope = {
      ...body,
      stream: wantsStream,
    };

    const gateway = deps.gateway ?? createProviderGateway();
    await executeHttpTurnResponse({
      res,
      envelope,
      wantsStream,
      gateway,
      abortController,
      mapErrorStatusCode,
      streamState,
    });
  } catch (err: unknown) {
    handleStreamOrJsonCatchError({
      res,
      wantsStream,
      err,
      errorType: 'SERVER_ERROR',
      providerName: 'ARC Gateway',
      messagePrefix: 'ARC Intelligence Gateway Error',
      streamState,
    });
  } finally {
    res.off?.('close', handleClose);
    slot.release();
  }
}
