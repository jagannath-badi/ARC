import type { ArcAssistantResponse, ArcStreamEvent } from '../../shared/contracts.js';
import type { ExtendedRequest, ExtendedResponse } from './http.js';
import { sendJson } from './http.js';
import { executeOrchestratedTurn } from './orchestration/orchestrator.js';
import type { TextProviderGateway } from './providers/types.js';

export interface StreamResponseState {
  terminated: boolean;
  hasEmittedChunks: boolean;
  partialText: string;
}

export function createStreamResponseState(): StreamResponseState {
  return {
    terminated: false,
    hasEmittedChunks: false,
    partialText: '',
  };
}

function writeSseEvent(res: ExtendedResponse, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function wantsStreamingResponse(
  req: ExtendedRequest,
  body: Record<string, unknown>
): boolean {
  return (
    body.stream === true ||
    Boolean(req.headers?.accept?.includes('text/event-stream')) ||
    Boolean(req.url?.includes('/stream'))
  );
}

/**
 * Execute an orchestrated turn over either SSE streaming or buffered JSON,
 * enforcing exactly-once terminal events and preserving partial responses.
 */
export async function executeHttpTurnResponse(params: {
  readonly res: ExtendedResponse;
  readonly envelope: Record<string, unknown>;
  readonly wantsStream: boolean;
  readonly gateway: TextProviderGateway;
  readonly abortController: AbortController;
  readonly mapErrorStatusCode: (code?: string) => number;
  readonly streamState?: StreamResponseState;
}): Promise<StreamResponseState> {
  const { res, envelope, wantsStream, gateway, abortController, mapErrorStatusCode } = params;
  const state = params.streamState ?? createStreamResponseState();

  if (wantsStream) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const emitStreamEvent = (event: ArcStreamEvent) => {
      if (state.terminated || res.writableEnded || abortController.signal.aborted) return;
      switch (event.type) {
        case 'progress':
          writeSseEvent(res, 'progress', { step: event.step });
          break;
        case 'chunk':
          if (event.delta.length > 0) {
            state.hasEmittedChunks = true;
            state.partialText += event.delta;
          }
          writeSseEvent(res, 'chunk', { delta: event.delta });
          break;
        case 'block':
          writeSseEvent(res, 'block', { block: event.block });
          break;
        case 'notice':
          writeSseEvent(res, 'notice', { notice: event.notice });
          break;
        case 'done':
          state.terminated = true;
          writeSseEvent(res, 'done', { response: event.response });
          break;
        case 'error':
          state.terminated = true;
          writeSseEvent(res, 'error', {
            error: event.error,
            ...(event.partialText ? { partialText: event.partialText } : {}),
            completionState: event.completionState,
          });
          break;
      }
    };

    const finalResponse: ArcAssistantResponse = await executeOrchestratedTurn(
      envelope,
      { gateway },
      { signal: abortController.signal, onEvent: emitStreamEvent }
    );

    if (!state.terminated && !res.writableEnded && !abortController.signal.aborted) {
      state.terminated = true;
      if (finalResponse.status === 'error') {
        const partial = finalResponse.answer || (state.hasEmittedChunks ? state.partialText : '');
        writeSseEvent(res, 'error', {
          error: finalResponse.error ?? {
            code: 'UPSTREAM_UNAVAILABLE',
            message: 'Request failed before completion.',
            retryable: false,
            afterPartialStream: state.hasEmittedChunks,
          },
          ...(partial ? { partialText: partial } : {}),
          completionState: finalResponse.completionState,
        });
      } else {
        writeSseEvent(res, 'done', { response: finalResponse });
      }
    }
    if (!res.writableEnded) {
      res.end();
    }
    return state;
  }

  const result = await executeOrchestratedTurn(
    envelope,
    { gateway },
    { signal: abortController.signal }
  );
  const statusCode =
    result.status === 'error' ? mapErrorStatusCode(result.error?.code) : 200;
  if (statusCode === 429 && result.error?.retryAfterSeconds) {
    res.setHeader('Retry-After', String(result.error.retryAfterSeconds));
  }
  sendJson(res, statusCode, result);
  return state;
}

/**
 * Emit a consistent terminal SSE error or HTTP 500 JSON error depending on
 * whether SSE response headers were already initiated, never emitting after
 * a terminal event was already sent.
 */
export function handleStreamOrJsonCatchError(params: {
  readonly res: ExtendedResponse;
  readonly wantsStream: boolean;
  readonly err: unknown;
  readonly errorType: string;
  readonly providerName: string;
  readonly messagePrefix: string;
  readonly streamState?: StreamResponseState;
}): void {
  const { res, wantsStream, err, errorType, providerName, messagePrefix, streamState } = params;
  const errMsg = err instanceof Error ? err.message : 'Internal Server Error';
  if (res.writableEnded) return;

  if (wantsStream) {
    if (streamState?.terminated) {
      res.end();
      return;
    }
    if (streamState) {
      streamState.terminated = true;
    }
    const afterPartial = Boolean(streamState?.hasEmittedChunks);
    const partialText = streamState?.partialText ?? '';
    writeSseEvent(res, 'error', {
      error: {
        code: afterPartial ? 'STREAM_INTERRUPTED' : 'UPSTREAM_UNAVAILABLE',
        message: `${messagePrefix}: ${errMsg}`,
        retryable: false,
        afterPartialStream: afterPartial,
      },
      ...(partialText ? { partialText } : {}),
      completionState: afterPartial ? 'interrupted' : 'unavailable',
    });
    res.end();
    return;
  }

  sendJson(res, 500, {
    status: 'error',
    error_type: errorType,
    answer: `${messagePrefix}: ${errMsg}`,
    provider: providerName,
    modelId: 'auto',
    routingMode: 'auto',
    completionState: 'unavailable',
    fallbackUsed: false,
    attempts: 0,
  });
}
