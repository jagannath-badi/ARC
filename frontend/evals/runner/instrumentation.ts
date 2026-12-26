import type { OrchestratorCallbacks } from '../../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../../api/_lib/providers/config.js';
import { ArcProviderError } from '../../api/_lib/providers/errors.js';
import { createProviderGateway } from '../../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../../api/_lib/providers/openaiCompatibleAdapter.js';
import type {
  ServerProviderConfig,
  TextProviderGateway,
} from '../../api/_lib/providers/types.js';
import type { VerificationSummary } from '../../api/_lib/verification/types.js';
import type {
  ArcAssistantResponse,
  ArcStreamEvent,
  ComputationEvidenceTrace,
} from '../schema/evalTypes.js';
import {
  createUpstreamRateLimitStopDecision,
  LiveEvalAuthorizationError,
  type LiveStopDecision,
  type LiveStopLatch,
  type UpstreamRequestBudget,
} from './livePolicy.js';

export interface MockProviderHttpRequest {
  readonly channel: 'text' | 'vision';
  readonly url: string;
  readonly stream: boolean;
  readonly model: string;
  readonly systemPrompt: string;
  readonly messages: readonly unknown[];
}

export interface MockProviderTurnResponse {
  readonly answer: string;
  readonly chunks?: readonly string[];
  readonly finishReason?: 'stop' | 'length';
  readonly modelId?: string;
  readonly usage?: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
  };
  readonly httpStatus?: number;
  readonly headers?: Readonly<Record<string, string>>;
}

export type MockProviderResponder = (
  request: MockProviderHttpRequest
) => Promise<MockProviderTurnResponse> | MockProviderTurnResponse;

export interface InstrumentedTurnHandle {
  readonly gateway: TextProviderGateway;
  readonly callbacks: OrchestratorCallbacks;
  readonly budgetExceeded?: () => boolean;
  readonly rateLimitStop?: () => LiveStopDecision | null;
  readonly providerConfigSummary?: {
    readonly textConfigured: boolean;
    readonly visionConfigured: boolean;
    readonly textModelHint?: string;
    readonly visionModelCount: number;
  };
  finalizeTraceMetrics: (response: ArcAssistantResponse) => {
    readonly firstStreamedTextLatencyMs: number | null;
    readonly firstAvailableAnswerLatencyMs: number | null;
    readonly totalLatencyMs: number;
    readonly providerCalls: number;
    readonly attemptsUsed: number;
    readonly fallbackUsed: boolean;
    readonly usageAvailable: boolean;
    readonly observedStreamEventTypes: readonly ArcStreamEvent['type'][];
    readonly computationEvidence: ComputationEvidenceTrace;
  };
}

function buildOpenAiSseStream(reply: MockProviderTurnResponse, modelId: string): Response {
  const chunks = reply.chunks && reply.chunks.length > 0 ? reply.chunks : [reply.answer];
  const lines: string[] = [];

  for (const part of chunks) {
    lines.push(
      `data: ${JSON.stringify({
        id: 'mock-sse',
        model: modelId,
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
      })}\n\n`
    );
  }

  lines.push(
    `data: ${JSON.stringify({
      id: 'mock-sse',
      model: modelId,
      choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason ?? 'stop' }],
      ...(reply.usage
        ? {
            usage: {
              prompt_tokens: reply.usage.promptTokens,
              completion_tokens: reply.usage.completionTokens,
              total_tokens: reply.usage.totalTokens,
            },
          }
        : {}),
    })}\n\n`
  );
  lines.push('data: [DONE]\n\n');

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of lines) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });

  return new Response(body, {
    status: reply.httpStatus ?? 200,
    headers: {
      'Content-Type': 'text/event-stream',
      ...(reply.headers ?? {}),
    },
  });
}

function buildOpenAiJsonResponse(reply: MockProviderTurnResponse, modelId: string): Response {
  return new Response(
    JSON.stringify({
      id: 'mock-json',
      model: modelId,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: reply.answer },
          finish_reason: reply.finishReason ?? 'stop',
        },
      ],
      ...(reply.usage
        ? {
            usage: {
              prompt_tokens: reply.usage.promptTokens,
              completion_tokens: reply.usage.completionTokens,
              total_tokens: reply.usage.totalTokens,
            },
          }
        : {}),
    }),
    {
      status: reply.httpStatus ?? 200,
      headers: {
        'Content-Type': 'application/json',
        ...(reply.headers ?? {}),
      },
    }
  );
}

function createTurnTelemetryCallbacks() {
  let verificationSummary: VerificationSummary | undefined;
  const observedStreamEventTypes: ArcStreamEvent['type'][] = [];
  const startMs = performance.now();
  let firstStreamedTextLatencyMs: number | null = null;
  let firstAvailableAnswerLatencyMs: number | null = null;

  const callbacks: OrchestratorCallbacks = {
    onEvent(event) {
      observedStreamEventTypes.push(event.type);
      const elapsed = Number((performance.now() - startMs).toFixed(3));
      if (event.type === 'chunk' && event.delta.length > 0) {
        if (firstStreamedTextLatencyMs === null) {
          firstStreamedTextLatencyMs = elapsed;
        }
        if (firstAvailableAnswerLatencyMs === null) {
          firstAvailableAnswerLatencyMs = elapsed;
        }
      } else if (
        event.type === 'done' &&
        event.response.answer.trim().length > 0 &&
        firstAvailableAnswerLatencyMs === null
      ) {
        firstAvailableAnswerLatencyMs = elapsed;
      }
    },
    onVerification(summary) {
      verificationSummary = summary;
    },
  };

  return {
    callbacks,
    finalize(response: ArcAssistantResponse, providerCalls: number) {
      const totalLatencyMs = Number((performance.now() - startMs).toFixed(3));
      if (
        firstAvailableAnswerLatencyMs === null &&
        response.status === 'success' &&
        response.answer.trim().length > 0
      ) {
        firstAvailableAnswerLatencyMs = totalLatencyMs;
      }

      const deterministicRoute =
        providerCalls === 0 &&
        response.status === 'success' &&
        response.modelId === 'deterministic';

      const formulaIds = verificationSummary?.results.map((r) => r.formulaId) ?? [];
      const usageAvailable = Boolean(
        response.usage &&
          (response.usage.totalTokens !== undefined ||
            response.usage.promptTokens !== undefined ||
            response.usage.completionTokens !== undefined)
      );

      return {
        firstStreamedTextLatencyMs,
        firstAvailableAnswerLatencyMs,
        totalLatencyMs,
        providerCalls,
        attemptsUsed: response.attempts,
        fallbackUsed: response.fallbackUsed,
        usageAvailable,
        observedStreamEventTypes,
        computationEvidence: {
          ...(verificationSummary ? { verificationOutcome: verificationSummary.outcome } : {}),
          formulaIds,
          correctionApplied: verificationSummary?.correctionApplied ?? false,
          deterministicRoute,
          ...(verificationSummary?.note ? { summaryNote: verificationSummary.note } : {}),
        },
      };
    },
  };
}

/**
 * Summarize safe non-secret provider configuration metadata for reproducibility reports.
 */
export function summarizeProviderConfigSafe(cfg: ServerProviderConfig) {
  return {
    textConfigured: cfg.text.configured,
    visionConfigured: cfg.vision.configured,
    ...(cfg.text.model ? { textModelHint: cfg.text.model } : {}),
    visionModelCount: cfg.vision.models.length,
  };
}

/**
 * Create an isolated mock-only orchestrator harness that records actual HTTP
 * dispatch count, streaming latency, token availability, and verification output.
 */
export function createInstrumentedMockHarness(params: {
  readonly responder: MockProviderResponder;
  readonly secondaryFailureSimulator?: {
    readonly failFirstAttemptWithStatus?: number;
  };
  readonly visionModels?: string;
}): InstrumentedTurnHandle {
  const cfg = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'eval-mock-text-key',
    ARC_TEXT_BASE_URL: 'https://mock-text.eval.invalid/v1',
    ARC_TEXT_MODEL: 'eval-mock-text-model',
    ARC_VISION_API_KEY: 'eval-mock-vision-key',
    ARC_VISION_BASE_URL: 'https://mock-vision.eval.invalid/v1',
    ARC_VISION_MODELS: params.visionModels ?? 'eval-mock-vision-primary',
  });

  let providerCalls = 0;
  const telemetry = createTurnTelemetryCallbacks();

  const makeMockFetch = (channel: 'text' | 'vision'): typeof fetch => {
    return async (url, init) => {
      providerCalls += 1;

      if (
        params.secondaryFailureSimulator?.failFirstAttemptWithStatus &&
        providerCalls === 1
      ) {
        return new Response(
          JSON.stringify({ error: { message: 'Simulated primary candidate failure' } }),
          {
            status: params.secondaryFailureSimulator.failFirstAttemptWithStatus,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      const rawBody = JSON.parse(String(init?.body ?? '{}')) as {
        stream?: boolean;
        model?: string;
        messages?: Array<{ role: string; content: unknown }>;
      };
      const messages = rawBody.messages ?? [];
      const systemPrompt = String(messages.find((m) => m.role === 'system')?.content ?? '');
      const reply = await params.responder({
        channel,
        url: String(url),
        stream: rawBody.stream === true,
        model: String(rawBody.model ?? ''),
        systemPrompt,
        messages,
      });

      const modelId = reply.modelId ?? String(rawBody.model ?? 'eval-mock-model');
      if (reply.httpStatus && reply.httpStatus >= 400) {
        return new Response(JSON.stringify({ error: { message: reply.answer || 'Mock HTTP error' } }), {
          status: reply.httpStatus,
          headers: { 'Content-Type': 'application/json', ...(reply.headers ?? {}) },
        });
      }

      return rawBody.stream === true
        ? buildOpenAiSseStream(reply, modelId)
        : buildOpenAiJsonResponse(reply, modelId);
    };
  };

  const textAdapter = createOpenAiCompatibleAdapter(cfg.text, {
    fetchImpl: makeMockFetch('text'),
  });
  const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
    fetchImpl: makeMockFetch('vision'),
  });

  const gateway = createProviderGateway({
    config: cfg,
    textAdapters: [textAdapter],
    visionAdapters: [visionAdapter],
  });

  return {
    gateway,
    callbacks: telemetry.callbacks,
    providerConfigSummary: summarizeProviderConfigSafe(cfg),
    finalizeTraceMetrics: (response) => telemetry.finalize(response, providerCalls),
  };
}

/**
 * Wire ARC's production provider configuration and gateway with pre-dispatch
 * upstream request budget enforcement for bounded live evaluation runs.
 */
export function createInstrumentedLiveHarness(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly budget: UpstreamRequestBudget;
  readonly fetchImpl?: typeof fetch;
  readonly stopLatch?: LiveStopLatch;
}): InstrumentedTurnHandle {
  const cfg = readServerProviderConfig(params.env);
  const baseFetch = params.fetchImpl ?? globalThis.fetch;
  const stopLatch: LiveStopLatch = params.stopLatch ?? { decision: null };
  let providerCalls = 0;
  let exceededBudget = false;
  const telemetry = createTurnTelemetryCallbacks();

  const makeBudgetedFetch = (channel: 'text' | 'vision'): typeof fetch => {
    return async (url, init) => {
      if (stopLatch.decision) {
        throw new ArcProviderError({
          code: 'RATE_LIMITED',
          message: stopLatch.decision.reason,
          protocol: 'openai-compatible',
          channel,
          retryable: false,
          afterPartialStream: false,
          httpStatus: 429,
        });
      }

      try {
        params.budget.consumeOrThrow(channel, 'upstream_dispatch');
      } catch (err) {
        exceededBudget = true;
        const message = err instanceof LiveEvalAuthorizationError ? err.message : 'Upstream request budget exceeded.';
        throw new ArcProviderError({
          code: 'RATE_LIMITED',
          message,
          protocol: 'openai-compatible',
          channel,
          retryable: false,
          afterPartialStream: false,
        });
      }
      providerCalls += 1;
      const upstreamResponse = await baseFetch(url, init);
      if (upstreamResponse.status === 429) {
        stopLatch.decision = createUpstreamRateLimitStopDecision(channel);
        void upstreamResponse.body?.cancel().catch(() => undefined);
        throw new ArcProviderError({
          code: 'RATE_LIMITED',
          message: stopLatch.decision.reason,
          protocol: 'openai-compatible',
          channel,
          retryable: false,
          afterPartialStream: false,
          httpStatus: 429,
        });
      }
      return upstreamResponse;
    };
  };

  const textAdapter = createOpenAiCompatibleAdapter(cfg.text, {
    fetchImpl: makeBudgetedFetch('text'),
  });
  const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
    fetchImpl: makeBudgetedFetch('vision'),
  });

  const gateway = createProviderGateway({
    config: cfg,
    textAdapters: [textAdapter],
    visionAdapters: [visionAdapter],
  });

  return {
    gateway,
    callbacks: telemetry.callbacks,
    budgetExceeded: () => exceededBudget,
    rateLimitStop: () => stopLatch.decision,
    providerConfigSummary: summarizeProviderConfigSafe(cfg),
    finalizeTraceMetrics: (response) => telemetry.finalize(response, providerCalls),
  };
}
