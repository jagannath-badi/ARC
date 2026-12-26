import { readServerProviderConfig } from './config.js';
import type { CapabilityChannel, ProviderCapability } from '../../../shared/contracts.js';
import { normalizeProviderError } from './errors.js';
import {
  allocateAttemptTimeoutMs,
  isFallbackEligibleError,
  resolveExecutionAttempts,
} from './executionPolicy.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from './openaiCompatibleAdapter.js';
import type {
  GatewayExecutionResult,
  ProviderGenerationRequest,
  ProviderGenerationResult,
  ProviderStreamCallbacks,
  ServerProviderConfig,
  TextProviderAdapter,
  TextProviderGateway,
  VisionGenerationRequest,
  VisionProviderAdapter,
} from './types.js';

export interface ProviderGatewayOptions {
  readonly config: ServerProviderConfig;
  readonly textAdapters?: readonly TextProviderAdapter[];
  readonly visionAdapters?: readonly VisionProviderAdapter[];
}

async function executeChannelAdapters<TAdapter extends TextProviderAdapter | VisionProviderAdapter>(params: {
  readonly channel: CapabilityChannel;
  readonly configuredAdapters: readonly TAdapter[];
  readonly missingConfigMessage: string;
  readonly timeoutMs: number;
  readonly callbacks: ProviderStreamCallbacks;
  readonly callerSignal?: AbortSignal;
  readonly invokeAdapter: (
    adapter: TAdapter,
    remainingMs: number,
    wrappedCallbacks: ProviderStreamCallbacks,
    candidateAttemptIndex: number
  ) => Promise<ProviderGenerationResult>;
}): Promise<GatewayExecutionResult> {
  const { channel, configuredAdapters, callbacks, callerSignal } = params;

  if (callerSignal?.aborted) {
    return {
      status: 'error',
      answer: '',
      provider: 'ARC Inference Gateway',
      modelId: 'auto',
      completionState: 'interrupted',
      attempts: 0,
      fallbackUsed: false,
      error: {
        code: 'ABORTED',
        message: 'Request was cancelled before provider execution.',
        channel,
        retryable: false,
        afterPartialStream: false,
      },
    };
  }

  if (configuredAdapters.length === 0) {
    return {
      status: 'error',
      answer: '',
      provider: 'ARC Inference Gateway',
      modelId: 'auto',
      completionState: 'unavailable',
      attempts: 0,
      fallbackUsed: false,
      error: {
        code: 'CONFIG_MISSING',
        message: params.missingConfigMessage,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      },
    };
  }

  if (!Number.isFinite(params.timeoutMs) || params.timeoutMs <= 0) {
    return {
      status: 'error',
      answer: '',
      provider: 'ARC Inference Gateway',
      modelId: 'auto',
      completionState: 'unavailable',
      attempts: 0,
      fallbackUsed: false,
      error: {
        code: 'TIMEOUT',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} generation received an exhausted or invalid timeout budget (${String(params.timeoutMs)}ms).`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      },
    };
  }

  let lastError: ReturnType<typeof normalizeProviderError>['normalized'] | undefined;
  let attempts = 0;
  const totalBudgetMs = params.timeoutMs;
  const deadlineMs = Date.now() + totalBudgetMs;

  for (let i = 0; i < configuredAdapters.length; i++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      lastError = lastError ?? {
        code: 'TIMEOUT',
        message: `${channel === 'vision' ? 'Vision' : 'Text'} generation exhausted total timeout budget (${totalBudgetMs}ms).`,
        protocol: 'openai-compatible',
        channel,
        retryable: false,
        afterPartialStream: false,
      };
      break;
    }

    const adapter = configuredAdapters[i]!;
    const attemptTimeoutMs = allocateAttemptTimeoutMs(remainingMs, configuredAdapters.length - i);
    attempts += 1;

    let attemptStreamedChunks = false;
    let attemptPartialText = '';

    const wrappedCallbacks: ProviderStreamCallbacks = {
      onStep: callbacks.onStep,
      onChunk: (delta: string) => {
        if (delta.length > 0) {
          attemptStreamedChunks = true;
          attemptPartialText += delta;
          callbacks.onChunk?.(delta);
        }
      },
    };

    try {
      const result = await params.invokeAdapter(adapter, attemptTimeoutMs, wrappedCallbacks, i);
      const { totalAttempts, fallbackUsed } = resolveExecutionAttempts({
        outerAttemptIndex: i,
        cumulativeAttempts: attempts,
        innerAttemptsUsed: result.attemptsUsed,
        innerFallbackUsed: result.fallbackUsed,
      });
      return {
        status: 'success',
        answer: result.answer,
        provider: result.providerDisplayName,
        modelId: result.modelId,
        completionState: result.completionState,
        attempts: totalAttempts,
        fallbackUsed,
        ...(result.usage ? { usage: result.usage } : {}),
      };
    } catch (err: unknown) {
      const { normalized, partialText, attemptsUsed, fallbackUsed: innerFallbackUsed } = normalizeProviderError(err, {
        protocol: adapter.protocol,
        channel: adapter.channel,
        callerSignal,
        afterPartialStream: attemptStreamedChunks,
        partialText: attemptPartialText,
      });
      lastError = normalized;
      const { totalAttempts, fallbackUsed } = resolveExecutionAttempts({
        outerAttemptIndex: i,
        cumulativeAttempts: attempts,
        innerAttemptsUsed: attemptsUsed,
        innerFallbackUsed,
      });

      if (
        normalized.afterPartialStream ||
        attemptStreamedChunks ||
        callerSignal?.aborted ||
        normalized.code === 'ABORTED'
      ) {
        return {
          status: 'error',
          answer: partialText ?? attemptPartialText,
          provider: adapter.displayName,
          modelId: 'auto',
          completionState: 'interrupted',
          attempts: totalAttempts,
          fallbackUsed,
          error: normalized,
        };
      }

      const hasNext = i + 1 < configuredAdapters.length;
      const postRemainingMs = deadlineMs - Date.now();
      if (!isFallbackEligibleError(normalized, hasNext, postRemainingMs)) {
        return {
          status: 'error',
          answer: '',
          provider: adapter.displayName,
          modelId: 'auto',
          completionState: 'unavailable',
          attempts: totalAttempts,
          fallbackUsed,
          error: normalized,
        };
      }
      attempts = totalAttempts;

      const nextAdapter = configuredAdapters[i + 1]!;
      callbacks.onStep?.(
        `Configured endpoint failed before output; trying next compatible ${nextAdapter.channel} endpoint...`
      );
    }
  }

  return {
    status: 'error',
    answer: '',
    provider: 'ARC Inference Gateway',
    modelId: 'auto',
    completionState: 'unavailable',
    attempts,
    fallbackUsed: attempts > 1,
    error: lastError ?? {
      code: 'UPSTREAM_UNAVAILABLE',
      message: `Configured ${channel} inference endpoint failed.`,
      channel,
      retryable: false,
      afterPartialStream: false,
    },
  };
}

/**
 * Provider-neutral automatic inference gateway organized by protocol and capability.
 * Strictly isolates text and vision channels, never fabricates unconfigured fallback providers,
 * and never retries after partial output.
 */
export function createProviderGateway(
  options: ProviderGatewayOptions = { config: readServerProviderConfig(process.env) }
): TextProviderGateway {
  const defaultTextAdapter = createOpenAiCompatibleAdapter(options.config.text);
  const configuredTextAdapters = (options.textAdapters ?? [defaultTextAdapter]).filter((adapter) =>
    adapter.isConfigured()
  );

  const defaultVisionAdapter = createOpenAiCompatibleVisionAdapter(options.config.vision);
  const configuredVisionAdapters = (options.visionAdapters ?? [defaultVisionAdapter]).filter(
    (adapter) => adapter.isConfigured()
  );

  return {
    getCapabilities(): readonly ProviderCapability[] {
      const textCaps =
        options.textAdapters && options.textAdapters.length > 0
          ? options.textAdapters.map((a) => a.capabilities)
          : [defaultTextAdapter.capabilities];
      const visionCaps =
        options.visionAdapters && options.visionAdapters.length > 0
          ? options.visionAdapters.map((a) => a.capabilities)
          : [defaultVisionAdapter.capabilities];
      return [...textCaps, ...visionCaps];
    },

    executeText(
      request: ProviderGenerationRequest,
      callbacks: ProviderStreamCallbacks,
      callerSignal?: AbortSignal
    ): Promise<GatewayExecutionResult> {
      return executeChannelAdapters({
        channel: 'text',
        configuredAdapters: configuredTextAdapters,
        missingConfigMessage:
          options.config.text.issue ??
          'No text inference endpoint is configured. Set ARC_TEXT_API_KEY, ARC_TEXT_BASE_URL, and ARC_TEXT_MODEL.',
        timeoutMs: request.timeoutMs,
        callbacks,
        callerSignal,
        invokeAdapter: (adapter, remainingMs, wrappedCallbacks, candidateAttemptIndex) =>
          adapter.generateText(
            { ...request, timeoutMs: remainingMs, candidateAttemptIndex },
            wrappedCallbacks,
            callerSignal
          ),
      });
    },

    executeVision(
      request: VisionGenerationRequest,
      callbacks: ProviderStreamCallbacks,
      callerSignal?: AbortSignal
    ): Promise<GatewayExecutionResult> {
      return executeChannelAdapters({
        channel: 'vision',
        configuredAdapters: configuredVisionAdapters,
        missingConfigMessage:
          options.config.vision.issue ??
          'No vision inference endpoint is configured. Set ARC_VISION_API_KEY, ARC_VISION_BASE_URL, and ARC_VISION_MODELS.',
        timeoutMs: request.timeoutMs,
        callbacks,
        callerSignal,
        invokeAdapter: (adapter, remainingMs, wrappedCallbacks, candidateAttemptIndex) =>
          adapter.generateVision(
            { ...request, timeoutMs: remainingMs, candidateAttemptIndex },
            wrappedCallbacks,
            callerSignal
          ),
      });
    },
  };
}
