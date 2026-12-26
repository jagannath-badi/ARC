import type {
  CapabilityChannel,
  CompletionState,
  ConfigSource,
  ConfigValidationStatus,
  ConversationTurn,
  NormalizedProviderError,
  ProviderCapability,
  ProviderProtocol,
  SupportedImageMimeType,
  TokenUsageSummary,
} from '../../../shared/contracts.js';

export interface TextEndpointConfig {
  readonly channel: 'text';
  readonly protocol: ProviderProtocol;
  readonly configured: boolean;
  readonly status: ConfigValidationStatus;
  readonly source?: ConfigSource;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly issue?: string;
}

export interface VisionEndpointConfig {
  readonly channel: 'vision';
  readonly protocol: ProviderProtocol;
  readonly configured: boolean;
  readonly status: ConfigValidationStatus;
  readonly source?: ConfigSource;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly models: readonly string[];
  readonly issue?: string;
}

export interface ServerProviderConfig {
  readonly text: TextEndpointConfig;
  readonly vision: VisionEndpointConfig;
  readonly warnings: readonly string[];
}

export interface JsonSchemaResponseFormat {
  readonly type: 'json_schema';
  readonly json_schema: {
    readonly name: string;
    readonly strict: true;
    readonly schema: Readonly<Record<string, unknown>>;
  };
}

export interface ProviderGenerationRequest {
  readonly systemPrompt: string;
  readonly history: readonly ConversationTurn[];
  readonly userPrompt: string;
  readonly stream: boolean;
  readonly timeoutMs: number;
  readonly maxOutputTokens?: number;
  readonly responseFormat?: JsonSchemaResponseFormat;
  readonly candidateAttemptIndex?: number;
}

export interface VisionImageInput {
  readonly id: string;
  readonly name: string;
  readonly mimeType: SupportedImageMimeType;
  readonly base64: string;
  readonly detail?: 'auto' | 'low' | 'high';
}

export interface VisionGenerationRequest extends ProviderGenerationRequest {
  readonly images: readonly VisionImageInput[];
}

export interface ProviderStreamCallbacks {
  readonly onStep?: (step: string) => void;
  readonly onChunk?: (delta: string) => void;
}

export interface ProviderGenerationResult {
  readonly answer: string;
  readonly protocol: ProviderProtocol;
  readonly channel: CapabilityChannel;
  readonly providerDisplayName: string;
  readonly modelId: string;
  readonly completionState: Extract<CompletionState, 'completed' | 'truncated'>;
  readonly usage?: TokenUsageSummary;
  readonly attemptsUsed?: number;
  readonly fallbackUsed?: boolean;
}

export interface TextProviderAdapter {
  readonly protocol: ProviderProtocol;
  readonly channel: 'text';
  readonly displayName: string;
  readonly capabilities: ProviderCapability;
  isConfigured(): boolean;
  generateText(
    request: ProviderGenerationRequest,
    callbacks: ProviderStreamCallbacks,
    signal?: AbortSignal
  ): Promise<ProviderGenerationResult>;
}

export interface VisionProviderAdapter {
  readonly protocol: ProviderProtocol;
  readonly channel: 'vision';
  readonly displayName: string;
  readonly capabilities: ProviderCapability;
  isConfigured(): boolean;
  generateVision(
    request: VisionGenerationRequest,
    callbacks: ProviderStreamCallbacks,
    signal?: AbortSignal
  ): Promise<ProviderGenerationResult>;
}

export interface GatewayExecutionResult {
  readonly status: 'success' | 'error';
  readonly answer: string;
  readonly provider: string;
  readonly modelId: string;
  readonly completionState: CompletionState;
  readonly attempts: number;
  readonly fallbackUsed: boolean;
  readonly usage?: TokenUsageSummary;
  readonly error?: NormalizedProviderError;
}

export interface TextProviderGateway {
  getCapabilities(): readonly ProviderCapability[];
  executeText(
    request: ProviderGenerationRequest,
    callbacks: ProviderStreamCallbacks,
    signal?: AbortSignal
  ): Promise<GatewayExecutionResult>;
  executeVision?(
    request: VisionGenerationRequest,
    callbacks: ProviderStreamCallbacks,
    signal?: AbortSignal
  ): Promise<GatewayExecutionResult>;
}
