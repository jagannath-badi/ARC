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

export interface AnalyzeHandlerDeps {
  readonly localWorkspace?: boolean;
  readonly gateway?: TextProviderGateway;
}

const FORBIDDEN_KEYS = new Set([
  'provider',
  'model_id',
  'modelId',
  'userId',
  'ownerId',
  'tenantId',
  'user_id',
  'owner_id',
  'baseUrl',
  'base_url',
  'endpoint',
  'apiUrl',
  'api_url',
  'apiKey',
  'api_key',
]);

const DEFAULT_VISION_PROMPT =
  'Identify the main subject of this artifact and explain its relevant visible features. State any important uncertainty.';

function normalizeAnalyzePayload(
  body: Record<string, unknown>,
  wantsStream: boolean
): Record<string, unknown> {
  if (Array.isArray(body.images)) {
    return {
      ...body,
      modality: 'vision',
      stream: wantsStream,
    };
  }

  const rawPrompt =
    typeof body.prompt === 'string' && body.prompt.trim()
      ? body.prompt.trim()
      : typeof body.message === 'string' && body.message.trim()
      ? body.message.trim()
      : DEFAULT_VISION_PROMPT;

  const images: Array<Record<string, unknown>> = [];
  if (typeof body.image === 'string' && body.image.trim()) {
    const rawImg = body.image.trim();
    images.push({
      id: 'img-primary',
      name: typeof body.image_name === 'string' && body.image_name.trim() ? body.image_name.trim() : 'uploaded_artifact',
      ...(rawImg.startsWith('data:')
        ? { dataUrl: rawImg }
        : {
            base64: rawImg,
            mimeType: typeof body.mime_type === 'string' ? body.mime_type : 'image/jpeg',
          }),
      sourceRole: 'uploaded_image',
    });
  } else if (body.fileData && typeof body.fileData === 'object') {
    const fd = body.fileData as Record<string, unknown>;
    images.push({
      id: 'img-primary',
      name: 'uploaded_artifact',
      base64: fd.base64,
      mimeType: typeof fd.mimeType === 'string' ? fd.mimeType : 'image/jpeg',
      sourceRole: 'uploaded_image',
    });
  }

  const history = Array.isArray(body.history) ? body.history : [];
  const style =
    typeof body.style === 'string'
      ? body.style
      : typeof body.response_style === 'string'
      ? body.response_style
      : 'academic';

  return {
    ...body,
    message: rawPrompt,
    modality: 'vision',
    model: body.model ?? 'auto',
    context: { history },
    images: body.images ?? images,
    preferences: { style },
    stream: wantsStream,
  };
}

function mapVisionErrorStatusCode(code?: string): number {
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
  deps: AnalyzeHandlerDeps = {}
) {
  setSecurityHeaders(res);

  if (req.method !== 'POST') {
    sendJson(res, 405, {
      status: 'error',
      error_type: 'METHOD_NOT_ALLOWED',
      answer: 'Method Not Allowed. Use POST for artifact analysis.',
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
      provider: 'ARC Vision Engine',
      modelId: 'auto',
      fallbackUsed: false,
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
      fallbackUsed: false,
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
    for (const key of Object.keys(body)) {
      if (FORBIDDEN_KEYS.has(key)) {
        sendJson(res, 400, {
          status: 'error',
          error_type: 'VALIDATION_ERROR',
          answer: `Client-supplied routing or identity field "${key}" is not permitted.`,
          fallbackUsed: false,
          attempts: 0,
        });
        return;
      }
    }

    const envelope = normalizeAnalyzePayload(body, wantsStream);
    const gateway = deps.gateway ?? createProviderGateway();
    await executeHttpTurnResponse({
      res,
      envelope,
      wantsStream,
      gateway,
      abortController,
      mapErrorStatusCode: mapVisionErrorStatusCode,
      streamState,
    });
  } catch (err: unknown) {
    handleStreamOrJsonCatchError({
      res,
      wantsStream,
      err,
      errorType: 'ANALYSIS_ERROR',
      providerName: 'ARC Vision Engine',
      messagePrefix: 'Visual Analysis Error',
      streamState,
    });
  } finally {
    res.off?.('close', handleClose);
    slot.release();
  }
}
