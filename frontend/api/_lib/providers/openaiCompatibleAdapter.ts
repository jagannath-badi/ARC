import type { CapabilityChannel, TokenUsageSummary } from '../../../shared/contracts.js';
import { injectCandidateRuntimeIdentity } from '../identity/arcIdentity.js';
import {
  ArcProviderError,
  classifyHttpStatusError,
  createLinkedTimeoutSignal,
  normalizeProviderError,
  raceWithAbortSignal,
} from './errors.js';
import {
  allocateAttemptTimeoutMs,
  isFallbackEligibleError,
} from './executionPolicy.js';
import type {
  JsonSchemaResponseFormat,
  ProviderGenerationRequest,
  ProviderGenerationResult,
  ProviderStreamCallbacks,
  TextEndpointConfig,
  TextProviderAdapter,
  VisionEndpointConfig,
  VisionGenerationRequest,
  VisionProviderAdapter,
} from './types.js';

const GROQ_STRICT_STRUCTURED_MODEL = 'openai/gpt-oss-120b';

export function supportsStrictStructuredOutputs(config: TextEndpointConfig): boolean {
  if (!config.configured || !config.baseUrl || !config.model) return false;
  if (config.model.trim() !== GROQ_STRICT_STRUCTURED_MODEL) return false;
  try {
    const host = new URL(config.baseUrl).hostname.toLowerCase();
    return host === 'api.groq.com' || host.endsWith('.groq.com');
  } catch {
    return false;
  }
}

const MAX_RESPONSE_CHARS = 128_000;
const MAX_SSE_BUFFER_CHARS = 256_000;
const MAX_ERROR_BODY_CHARS = 4_096;
const SUPPORTED_FINISH_REASONS = new Set(['stop', 'length']);

export interface OpenAiCompatibleAdapterDeps {
  readonly fetchImpl?: typeof fetch;
}

interface RawUsagePayload {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
}

type OpenAiChatMessage =
  | { readonly role: 'system' | 'user' | 'assistant'; readonly content: string }
  | {
      readonly role: 'user';
      readonly content: readonly (
        | { readonly type: 'text'; readonly text: string }
        | {
            readonly type: 'image_url';
            readonly image_url: {
              readonly url: string;
              readonly detail: 'auto' | 'low' | 'high';
            };
          }
      )[];
    };

function extractMessageTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (
      typeof part === 'object' &&
      part !== null &&
      (part as { type?: unknown }).type === 'text' &&
      typeof (part as { text?: unknown }).text === 'string'
    ) {
      out += (part as { text: string }).text;
    }
  }
  return out;
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const parsed = Number.parseInt(headerValue.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseUsageSummary(raw: unknown): TokenUsageSummary | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const usage = raw as RawUsagePayload;
  const isValidCount = (val: unknown): val is number =>
    typeof val === 'number' && Number.isFinite(val) && val >= 0;

  const promptTokens = isValidCount(usage.prompt_tokens) ? usage.prompt_tokens : undefined;
  const completionTokens = isValidCount(usage.completion_tokens)
    ? usage.completion_tokens
    : undefined;
  const totalTokens = isValidCount(usage.total_tokens) ? usage.total_tokens : undefined;

  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }

  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

async function safelyCancelAndReleaseReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  finished: boolean,
  cancelTimeoutMs = 50
): Promise<void> {
  try {
    if (!finished) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        reader.cancel().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, cancelTimeoutMs);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader lock may already be released or stream errored.
    }
  }
}

async function readBoundedText(
  response: Response,
  maxChars: number,
  signal: AbortSignal,
  truncateOnLimit: boolean
): Promise<{ readonly text: string; readonly exceeded: boolean }> {
  if (!response.body) {
    const raw = await raceWithAbortSignal(response.text(), signal);
    if (raw.length > maxChars) {
      return { text: raw.slice(0, maxChars), exceeded: true };
    }
    return { text: raw, exceeded: false };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let finished = false;

  try {
    while (true) {
      const { done, value } = await raceWithAbortSignal(reader.read(), signal);
      if (done) {
        text += decoder.decode();
        finished = true;
        break;
      }
      text += decoder.decode(value, { stream: true });
      if (text.length > maxChars) {
        return {
          text: truncateOnLimit ? text.slice(0, maxChars) : '',
          exceeded: true,
        };
      }
    }
  } finally {
    await safelyCancelAndReleaseReader(reader, finished);
  }

  if (text.length > maxChars) {
    return {
      text: truncateOnLimit ? text.slice(0, maxChars) : '',
      exceeded: true,
    };
  }
  return { text, exceeded: false };
}

function assertActiveBeforeDispatch(
  channel: CapabilityChannel,
  callerSignal: AbortSignal | undefined,
  linkedSignal: AbortSignal,
  deadlineMs: number
): void {
  if (callerSignal?.aborted) {
    throw new ArcProviderError({
      code: 'ABORTED',
      message: 'Request was cancelled by the caller before upstream dispatch.',
      protocol: 'openai-compatible',
      channel,
      retryable: false,
      afterPartialStream: false,
    });
  }
  if (linkedSignal.aborted || Date.now() >= deadlineMs) {
    throw new ArcProviderError({
      code: 'TIMEOUT',
      message: `${channel === 'vision' ? 'Vision' : 'Text'} attempt timed out before upstream dispatch.`,
      protocol: 'openai-compatible',
      channel,
      retryable: true,
      afterPartialStream: false,
    });
  }
}

async function executeOpenAiCompatibleCompletion(params: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly channel: CapabilityChannel;
  readonly providerDisplayName: string;
  readonly messages: readonly OpenAiChatMessage[];
  readonly stream: boolean;
  readonly timeoutMs: number;
  readonly maxOutputTokens?: number;
  readonly responseFormat?: JsonSchemaResponseFormat;
  readonly fetchImpl: typeof fetch;
  readonly callbacks: ProviderStreamCallbacks;
  readonly callerSignal?: AbortSignal;
}): Promise<ProviderGenerationResult> {
  const { channel } = params;
  if (params.callerSignal?.aborted) {
    throw new ArcProviderError({
      code: 'ABORTED',
      message: 'Request was cancelled by the caller before upstream dispatch.',
      protocol: 'openai-compatible',
      channel,
      retryable: false,
      afterPartialStream: false,
    });
  }
  if (!Number.isFinite(params.timeoutMs) || params.timeoutMs <= 0) {
    throw new ArcProviderError({
      code: 'TIMEOUT',
      message: `${channel === 'vision' ? 'Vision' : 'Text'} attempt exhausted timeout budget before upstream dispatch.`,
      protocol: 'openai-compatible',
      channel,
      retryable: false,
      afterPartialStream: false,
    });
  }

  const attemptDeadlineMs = Date.now() + params.timeoutMs;
  const linked = createLinkedTimeoutSignal(params.timeoutMs, params.callerSignal);
  let fullText = '';
  let emittedChunks = false;

  try {
    assertActiveBeforeDispatch(channel, params.callerSignal, linked.signal, attemptDeadlineMs);
    params.callbacks.onStep?.(`Connecting to configured ${channel} endpoint (${params.model})...`);

    const effectiveStream = params.responseFormat ? false : params.stream;
    const requestBody: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      stream: effectiveStream,
    };
    if (params.maxOutputTokens !== undefined) {
      requestBody.max_tokens = params.maxOutputTokens;
    }
    if (params.responseFormat !== undefined) {
      requestBody.response_format = params.responseFormat;
    }

    const serializedBody = JSON.stringify(requestBody);
    assertActiveBeforeDispatch(channel, params.callerSignal, linked.signal, attemptDeadlineMs);

    const response = await params.fetchImpl(`${params.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      signal: linked.signal,
      body: serializedBody,
    });

    if (!response.ok) {
      const errBody = await readBoundedText(response, MAX_ERROR_BODY_CHARS, linked.signal, true).catch(() => ({
        text: '',
        exceeded: false,
      }));
      const retryAfterSeconds =
        response.status === 429
          ? parseRetryAfterSeconds(response.headers?.get?.('retry-after') ?? null)
          : undefined;
      throw classifyHttpStatusError(
        response.status,
        errBody.text,
        'openai-compatible',
        channel,
        false,
        retryAfterSeconds
      );
    }

    if (effectiveStream) {
      if (!response.body) {
        throw new ArcProviderError({
          code: 'INVALID_RESPONSE',
          message: `${channel === 'vision' ? 'Vision' : 'Text'} endpoint streaming response contained no body.`,
          protocol: 'openai-compatible',
          channel,
          retryable: true,
          afterPartialStream: false,
        });
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let truncated = false;
      let sawDone = false;
      let finishReason: string | undefined;
      let hitOutputCap = false;
      let usage: TokenUsageSummary | undefined;

      const processLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed.startsWith('data:')) return;
        const payload = trimmed.slice(5).trim();
        if (!payload) return;
        if (payload === '[DONE]') {
          sawDone = true;
          return;
        }

        let parsed: {
          error?: { message?: unknown };
          choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
          usage?: unknown;
        };
        try {
          parsed = JSON.parse(payload) as typeof parsed;
        } catch {
          throw new ArcProviderError({
            code: emittedChunks ? 'STREAM_INTERRUPTED' : 'INVALID_RESPONSE',
            message: 'Upstream SSE stream emitted a malformed JSON data frame.',
            protocol: 'openai-compatible',
            channel,
            retryable: !emittedChunks,
            afterPartialStream: emittedChunks,
            ...(emittedChunks ? { partialText: fullText } : {}),
          });
        }

        if (parsed.error !== undefined) {
          const errMsg =
            typeof parsed.error === 'object' &&
            parsed.error !== null &&
            typeof parsed.error.message === 'string' &&
            parsed.error.message.trim()
              ? parsed.error.message
              : 'Upstream stream reported an error frame.';
          throw new ArcProviderError({
            code: emittedChunks ? 'STREAM_INTERRUPTED' : 'UPSTREAM_UNAVAILABLE',
            message: errMsg,
            protocol: 'openai-compatible',
            channel,
            retryable: !emittedChunks,
            afterPartialStream: emittedChunks,
            ...(emittedChunks ? { partialText: fullText } : {}),
          });
        }

        const choice = parsed.choices?.[0];
        if (typeof choice?.delta?.content === 'string' && choice.delta.content.length > 0 && !hitOutputCap) {
          const remainingBudget = MAX_RESPONSE_CHARS - fullText.length;
          if (remainingBudget > 0) {
            const chunkToEmit =
              choice.delta.content.length > remainingBudget
                ? choice.delta.content.slice(0, remainingBudget)
                : choice.delta.content;
            fullText += chunkToEmit;
            emittedChunks = true;
            params.callbacks.onChunk?.(chunkToEmit);
            if (choice.delta.content.length > remainingBudget) {
              hitOutputCap = true;
              truncated = true;
            }
          } else {
            hitOutputCap = true;
            truncated = true;
          }
        }
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason.length > 0) {
          finishReason = choice.finish_reason;
          if (finishReason === 'length') {
            truncated = true;
          } else if (!SUPPORTED_FINISH_REASONS.has(finishReason)) {
            throw new ArcProviderError({
              code: emittedChunks
                ? 'STREAM_INTERRUPTED'
                : finishReason === 'content_filter'
                  ? 'UPSTREAM_UNAVAILABLE'
                  : 'UNSUPPORTED_CAPABILITY',
              message: `Upstream ${channel} generation terminated with unsupported finish_reason "${finishReason}".`,
              protocol: 'openai-compatible',
              channel,
              retryable: false,
              afterPartialStream: emittedChunks,
              ...(emittedChunks ? { partialText: fullText } : {}),
            });
          }
        }
        const parsedUsage = parseUsageSummary(parsed.usage);
        if (parsedUsage) {
          usage = parsedUsage;
        }
      };

      let streamFinished = false;
      try {
        while (true) {
          const { done, value } = await raceWithAbortSignal(reader.read(), linked.signal);
          if (done) {
            buffer += decoder.decode();
            streamFinished = true;
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > MAX_SSE_BUFFER_CHARS) {
            throw new ArcProviderError({
              code: emittedChunks ? 'STREAM_INTERRUPTED' : 'INVALID_RESPONSE',
              message: 'Streaming SSE frame exceeded safety buffer limit.',
              protocol: 'openai-compatible',
              channel,
              retryable: false,
              afterPartialStream: emittedChunks,
              ...(emittedChunks ? { partialText: fullText } : {}),
            });
          }
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (params.callerSignal?.aborted) {
              throw new ArcProviderError({
                code: 'ABORTED',
                message: 'Request was cancelled by the caller.',
                protocol: 'openai-compatible',
                channel,
                retryable: false,
                afterPartialStream: emittedChunks,
                ...(emittedChunks ? { partialText: fullText } : {}),
              });
            }
            if (linked.signal.aborted || Date.now() >= attemptDeadlineMs) {
              throw new ArcProviderError({
                code: emittedChunks ? 'STREAM_INTERRUPTED' : 'TIMEOUT',
                message: 'Upstream endpoint request timed out.',
                protocol: 'openai-compatible',
                channel,
                retryable: !emittedChunks,
                afterPartialStream: emittedChunks,
                ...(emittedChunks ? { partialText: fullText } : {}),
              });
            }
            processLine(line);
            if (sawDone || hitOutputCap) break;
          }
          if (sawDone || hitOutputCap) {
            break;
          }
        }
      } finally {
        await safelyCancelAndReleaseReader(reader, streamFinished);
      }

      if (buffer.trim() && !sawDone && !hitOutputCap) {
        for (const line of buffer.split('\n')) {
          if (params.callerSignal?.aborted) {
            throw new ArcProviderError({
              code: 'ABORTED',
              message: 'Request was cancelled by the caller.',
              protocol: 'openai-compatible',
              channel,
              retryable: false,
              afterPartialStream: emittedChunks,
              ...(emittedChunks ? { partialText: fullText } : {}),
            });
          }
          if (linked.signal.aborted || Date.now() >= attemptDeadlineMs) {
            throw new ArcProviderError({
              code: emittedChunks ? 'STREAM_INTERRUPTED' : 'TIMEOUT',
              message: 'Upstream endpoint request timed out.',
              protocol: 'openai-compatible',
              channel,
              retryable: !emittedChunks,
              afterPartialStream: emittedChunks,
              ...(emittedChunks ? { partialText: fullText } : {}),
            });
          }
          processLine(line);
          if (sawDone || hitOutputCap) break;
        }
      }

      if (params.callerSignal?.aborted) {
        throw new ArcProviderError({
          code: 'ABORTED',
          message: 'Request was cancelled by the caller.',
          protocol: 'openai-compatible',
          channel,
          retryable: false,
          afterPartialStream: emittedChunks,
          ...(emittedChunks ? { partialText: fullText } : {}),
        });
      }

      if (!fullText.trim()) {
        throw new ArcProviderError({
          code: 'EMPTY_RESPONSE',
          message: `${channel === 'vision' ? 'Vision' : 'Text'} inference endpoint returned an empty streaming response.`,
          protocol: 'openai-compatible',
          channel,
          retryable: !emittedChunks,
          afterPartialStream: emittedChunks,
        });
      }

      if (!hitOutputCap && !sawDone && !finishReason) {
        throw new ArcProviderError({
          code: 'STREAM_INTERRUPTED',
          message: 'Streaming response terminated prematurely before completion marker.',
          protocol: 'openai-compatible',
          channel,
          retryable: false,
          afterPartialStream: emittedChunks,
          ...(emittedChunks ? { partialText: fullText } : {}),
        });
      }

      return {
        answer: fullText,
        protocol: 'openai-compatible',
        channel,
        providerDisplayName: params.providerDisplayName,
        modelId: params.model,
        completionState: truncated ? 'truncated' : 'completed',
        ...(usage ? { usage } : {}),
      };
    }

    const boundedJson = await readBoundedText(response, MAX_SSE_BUFFER_CHARS * 2, linked.signal, false);
    if (boundedJson.exceeded) {
      throw new ArcProviderError({
        code: 'INVALID_RESPONSE',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} inference JSON response exceeded safety size limit.`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      });
    }
    const rawJsonText = boundedJson.text;

    let json: {
      error?: { message?: unknown };
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>;
      usage?: unknown;
    };
    try {
      json = JSON.parse(rawJsonText) as typeof json;
    } catch {
      throw new ArcProviderError({
        code: 'INVALID_RESPONSE',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} inference endpoint returned malformed JSON.`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      });
    }

    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
      throw new ArcProviderError({
        code: 'INVALID_RESPONSE',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} inference endpoint returned an invalid response structure.`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      });
    }

    if (json.error !== undefined) {
      const errMsg =
        typeof json.error === 'object' &&
        json.error !== null &&
        typeof json.error.message === 'string' &&
        json.error.message.trim()
          ? json.error.message
          : 'Upstream endpoint reported an error payload.';
      throw new ArcProviderError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: errMsg,
        protocol: 'openai-compatible',
        channel,
        retryable: true,
        afterPartialStream: false,
      });
    }

    const rawFinishReason = json.choices?.[0]?.finish_reason;
    if (
      typeof rawFinishReason === 'string' &&
      rawFinishReason.length > 0 &&
      !SUPPORTED_FINISH_REASONS.has(rawFinishReason)
    ) {
      throw new ArcProviderError({
        code: rawFinishReason === 'content_filter' ? 'UPSTREAM_UNAVAILABLE' : 'UNSUPPORTED_CAPABILITY',
        message: `Upstream ${channel} generation terminated with unsupported finish_reason "${rawFinishReason}".`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      });
    }
    const content = json.choices?.[0]?.message?.content;
    const rawAnswer = extractMessageTextContent(content);
    const exceedsCap = rawAnswer.length > MAX_RESPONSE_CHARS;
    const answer = exceedsCap ? rawAnswer.slice(0, MAX_RESPONSE_CHARS) : rawAnswer;
    const truncated = rawFinishReason === 'length' || exceedsCap;
    const usage = parseUsageSummary(json.usage);

    if (!answer.trim()) {
      throw new ArcProviderError({
        code: 'EMPTY_RESPONSE',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} inference endpoint returned an empty response.`,
        protocol: 'openai-compatible',
        channel,
        retryable: true,
        afterPartialStream: false,
      });
    }

    return {
      answer,
      protocol: 'openai-compatible',
      channel,
      providerDisplayName: params.providerDisplayName,
      modelId: params.model,
      completionState: truncated ? 'truncated' : 'completed',
      ...(usage ? { usage } : {}),
    };
  } catch (err: unknown) {
    if (emittedChunks) {
      const isTimeout = linked.timeoutSignal.aborted && !params.callerSignal?.aborted;
      const isAbort = Boolean(params.callerSignal?.aborted);
      throw new ArcProviderError({
        code: isAbort ? 'ABORTED' : isTimeout ? 'TIMEOUT' : 'STREAM_INTERRUPTED',
        message: err instanceof Error ? err.message : String(err),
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: true,
        partialText: fullText,
      });
    }
    throw err;
  } finally {
    linked.cleanup();
  }
}

/**
 * Protocol-based OpenAI-compatible text inference adapter.
 * Operates strictly from operator-configured endpoint, key, and model ID.
 */
export function createOpenAiCompatibleAdapter(
  config: TextEndpointConfig,
  deps: OpenAiCompatibleAdapterDeps = {}
): TextProviderAdapter {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const configured = Boolean(config.configured && config.apiKey && config.baseUrl && config.model);
  const strictStructuredSupported = configured && supportsStrictStructuredOutputs(config);

  return {
    protocol: 'openai-compatible',
    channel: 'text',
    displayName: 'OpenAI-Compatible Text Gateway',
    capabilities: {
      channel: 'text',
      protocol: 'openai-compatible',
      configured,
      status: config.status,
      ...(config.source ? { source: config.source } : {}),
      supportsText: true,
      supportsVision: false,
      supportsStreaming: true,
      supportsStrictStructuredOutputs: strictStructuredSupported,
      modelCount: configured ? 1 : 0,
    },

    isConfigured() {
      return configured;
    },

    async generateText(
      request: ProviderGenerationRequest,
      callbacks: ProviderStreamCallbacks,
      callerSignal?: AbortSignal
    ): Promise<ProviderGenerationResult> {
      if (!configured || !config.apiKey || !config.baseUrl || !config.model) {
        throw new ArcProviderError({
          code: 'CONFIG_MISSING',
          message: config.issue ?? 'Text inference endpoint is not configured.',
          protocol: 'openai-compatible',
          channel: 'text',
          retryable: false,
          afterPartialStream: false,
        });
      }

      if (request.responseFormat && !strictStructuredSupported) {
        throw new ArcProviderError({
          code: 'UNSUPPORTED_CAPABILITY',
          message: 'Configured text provider/model does not support strict structured visual outputs.',
          protocol: 'openai-compatible',
          channel: 'text',
          retryable: false,
          afterPartialStream: false,
        });
      }

      const deadlineMs = Date.now() + request.timeoutMs;
      const effectiveStream = request.responseFormat ? false : request.stream;
      const candidateSystemPrompt = injectCandidateRuntimeIdentity(request.systemPrompt, {
        channel: 'text',
        protocol: 'openai-compatible',
        configuredModelId: config.model,
        isFallbackCandidate: (request.candidateAttemptIndex ?? 0) > 0,
        strictStructuredOutput: Boolean(request.responseFormat),
        streaming: effectiveStream,
      });
      const messages: OpenAiChatMessage[] = [
        { role: 'system', content: candidateSystemPrompt },
        ...request.history.map((turn) => ({ role: turn.role, content: turn.content })),
        { role: 'user', content: request.userPrompt },
      ];
      const remainingMs = Number.isFinite(request.timeoutMs) ? deadlineMs - Date.now() : request.timeoutMs;

      return executeOpenAiCompatibleCompletion({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
        channel: 'text',
        providerDisplayName: 'OpenAI-Compatible Text Gateway',
        messages,
        stream: effectiveStream,
        timeoutMs: remainingMs,
        maxOutputTokens: request.maxOutputTokens,
        ...(request.responseFormat ? { responseFormat: request.responseFormat } : {}),
        fetchImpl,
        callbacks,
        callerSignal,
      });
    },
  };
}

/**
 * Protocol-based OpenAI-compatible vision inference adapter.
 * Preserves ordered configured vision model candidates, shared timeout budget,
 * and strict zero-fallback guarantees after partial streamed output.
 */
export function createOpenAiCompatibleVisionAdapter(
  config: VisionEndpointConfig,
  deps: OpenAiCompatibleAdapterDeps = {}
): VisionProviderAdapter {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const configured = Boolean(
    config.configured && config.apiKey && config.baseUrl && config.models.length > 0
  );

  return {
    protocol: 'openai-compatible',
    channel: 'vision',
    displayName: 'OpenAI-Compatible Vision Gateway',
    capabilities: {
      channel: 'vision',
      protocol: 'openai-compatible',
      configured,
      status: config.status,
      ...(config.source ? { source: config.source } : {}),
      supportsText: false,
      supportsVision: configured,
      supportsStreaming: configured,
      modelCount: configured ? config.models.length : 0,
    },

    isConfigured() {
      return configured;
    },

    async generateVision(
      request: VisionGenerationRequest,
      callbacks: ProviderStreamCallbacks,
      callerSignal?: AbortSignal
    ): Promise<ProviderGenerationResult> {
      if (!configured || !config.apiKey || !config.baseUrl || config.models.length === 0) {
        throw new ArcProviderError({
          code: 'CONFIG_MISSING',
          message: config.issue ?? 'Vision inference endpoint is not configured.',
          protocol: 'openai-compatible',
          channel: 'vision',
          retryable: false,
          afterPartialStream: false,
        });
      }

      if (request.images.length === 0) {
        throw new ArcProviderError({
          code: 'VALIDATION_ERROR',
          message: 'Vision execution requires at least one validated image payload.',
          protocol: 'openai-compatible',
          channel: 'vision',
          retryable: false,
          afterPartialStream: false,
        });
      }

      if (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0) {
        throw new ArcProviderError({
          code: 'TIMEOUT',
          message: 'Vision generation exhausted timeout budget before upstream dispatch.',
          protocol: 'openai-compatible',
          channel: 'vision',
          retryable: false,
          afterPartialStream: false,
          attemptsUsed: 0,
          fallbackUsed: false,
        });
      }

      const totalBudgetMs = request.timeoutMs;
      const deadlineMs = Date.now() + totalBudgetMs;

      if (deadlineMs - Date.now() <= 0) {
        throw new ArcProviderError({
          code: 'TIMEOUT',
          message: `Vision generation exhausted total timeout budget (${totalBudgetMs}ms) during request assembly.`,
          protocol: 'openai-compatible',
          channel: 'vision',
          retryable: false,
          afterPartialStream: false,
          attemptsUsed: 0,
          fallbackUsed: false,
        });
      }

      let attemptsMade = 0;

      for (let i = 0; i < config.models.length; i++) {
        if (callerSignal?.aborted) {
          throw new ArcProviderError({
            code: 'ABORTED',
            message: 'Request was cancelled by the caller.',
            protocol: 'openai-compatible',
            channel: 'vision',
            retryable: false,
            afterPartialStream: false,
            attemptsUsed: attemptsMade,
            fallbackUsed: attemptsMade > 1,
          });
        }

        const model = config.models[i]!;
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          throw new ArcProviderError({
            code: 'TIMEOUT',
            message: `Vision generation exhausted total timeout budget (${totalBudgetMs}ms).`,
            protocol: 'openai-compatible',
            channel: 'vision',
            retryable: false,
            afterPartialStream: false,
            attemptsUsed: attemptsMade,
            fallbackUsed: attemptsMade > 1,
          });
        }

        const remainingCandidates = config.models.length - i;
        attemptsMade += 1;

        let modelEmittedChunks = false;
        let modelPartialText = '';
        const modelCallbacks: ProviderStreamCallbacks = {
          onStep: callbacks.onStep,
          onChunk: (delta: string) => {
            if (delta.length > 0) {
              modelEmittedChunks = true;
              modelPartialText += delta;
              callbacks.onChunk?.(delta);
            }
          },
        };

        try {
          const candidateSystemPrompt = injectCandidateRuntimeIdentity(request.systemPrompt, {
            channel: 'vision',
            protocol: 'openai-compatible',
            configuredModelId: model,
            isFallbackCandidate: (request.candidateAttemptIndex ?? 0) > 0 || i > 0,
            strictStructuredOutput: false,
            streaming: request.stream,
          });
          const messages: OpenAiChatMessage[] = [
            { role: 'system', content: candidateSystemPrompt },
            ...request.history.map((turn) => ({ role: turn.role, content: turn.content })),
            {
              role: 'user',
              content: [
                { type: 'text', text: request.userPrompt },
                ...request.images.map((img) => ({
                  type: 'image_url' as const,
                  image_url: {
                    url: `data:${img.mimeType};base64,${img.base64}`,
                    detail: img.detail ?? 'auto',
                  },
                })),
              ],
            },
          ];

          const postAssemblyRemainingMs = deadlineMs - Date.now();
          if (postAssemblyRemainingMs <= 0) {
            throw new ArcProviderError({
              code: 'TIMEOUT',
              message: `Vision generation exhausted total timeout budget (${totalBudgetMs}ms) during request assembly.`,
              protocol: 'openai-compatible',
              channel: 'vision',
              retryable: false,
              afterPartialStream: false,
              attemptsUsed: attemptsMade - 1,
              fallbackUsed: attemptsMade > 1,
            });
          }

          const attemptTimeoutMs = allocateAttemptTimeoutMs(postAssemblyRemainingMs, remainingCandidates);

          const result = await executeOpenAiCompatibleCompletion({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model,
            channel: 'vision',
            providerDisplayName: 'OpenAI-Compatible Vision Gateway',
            messages,
            stream: request.stream,
            timeoutMs: attemptTimeoutMs,
            maxOutputTokens: request.maxOutputTokens,
            fetchImpl,
            callbacks: modelCallbacks,
            callerSignal,
          });

          return {
            ...result,
            attemptsUsed: attemptsMade,
            fallbackUsed: attemptsMade > 1,
          };
        } catch (err: unknown) {
          const { normalized, partialText } = normalizeProviderError(err, {
            protocol: 'openai-compatible',
            channel: 'vision',
            callerSignal,
            afterPartialStream: modelEmittedChunks,
            partialText: modelPartialText,
          });

          const hasNextModel = i + 1 < config.models.length;
          const postRemainingMs = deadlineMs - Date.now();
          const canTryNextModel =
            !callerSignal?.aborted &&
            !modelEmittedChunks &&
            isFallbackEligibleError(normalized, hasNextModel, postRemainingMs);

          if (!canTryNextModel) {
            throw new ArcProviderError({
              code: normalized.code,
              message: normalized.message,
              protocol: 'openai-compatible',
              channel: 'vision',
              ...(normalized.httpStatus !== undefined ? { httpStatus: normalized.httpStatus } : {}),
              ...(normalized.retryAfterSeconds !== undefined
                ? { retryAfterSeconds: normalized.retryAfterSeconds }
                : {}),
              retryable: normalized.retryable,
              afterPartialStream: normalized.afterPartialStream,
              ...(partialText ? { partialText } : {}),
              attemptsUsed: attemptsMade,
              fallbackUsed: attemptsMade > 1,
            });
          }

          callbacks.onStep?.(
            `Configured vision model (${model}) unavailable before output; trying next candidate (${config.models[i + 1]})...`
          );
        }
      }

      throw new ArcProviderError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'All configured vision model candidates failed.',
        protocol: 'openai-compatible',
        channel: 'vision',
        retryable: false,
        afterPartialStream: false,
        attemptsUsed: config.models.length,
        fallbackUsed: config.models.length > 1,
      });
    },
  };
}
