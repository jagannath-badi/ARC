import type {
  ArcAssistantResponse,
  ArcStreamEvent,
  ResponseNotice,
} from '../../../shared/contracts.js';
import { composeAdaptiveResponse } from '../../../shared/responseComposition.js';
import {
  isContextDependentCalculation,
  isImplicitVisualFollowup,
  isVisualGenerationRequest,
  isVisualInspectionIntent,
} from '../../../shared/attachmentRouting.js';
import { SUPPORTED_VISUAL_CATEGORIES } from '../../../shared/visualContracts.js';
import {
  createVisualTagStreamFilter,
  extractAndStripVisualBlocks,
  filterBoundedProviderVisualBlocks,
  hasExplicitTextOnlyPreference,
  requestedConceptualVisualCategories,
  selectVisualBlocksForTurn,
} from './visualSelector.js';
import type { TextProviderGateway } from '../providers/types.js';
import { validateRequestEnvelope } from '../security/validation.js';
import type { VerificationSummary } from '../verification/types.js';
import {
  verifyAssistantCalculationResponse,
  verifyComputationEvidenceIntegrity,
} from '../verification/verifier.js';
import { extractNaturalLanguageInputs } from '../computation/nlExtractor.js';
import { routeScientificCalculation, type CalculationRouteDecision } from '../computation/router.js';
import { assembleRequestContext } from '../context/contextAssembly.js';
import {
  retrieveAcademicKnowledge,
  tryGetDefaultKnowledgeIndex,
  type KnowledgeIndex,
} from '../knowledge/index.js';
import {
  buildMultimodalReasoningGuidance,
  classifyMultimodalContext,
  prepareVisualEvidenceBundle,
} from '../multimodal/index.js';
import {
  assembleRuntimePrompt,
  buildConceptualVisualProtocolGuidance,
  buildStrictStructuredVisualGuidance,
  formatUntrustedEvidenceBlock,
  type RequestIntent,
} from '../prompts/etcPrompts.js';
import { resolveCommunicationPolicy } from '../prompts/communicationPolicy.js';
import {
  buildStrictVisualResponseFormat,
  parseStrictVisualResponse,
} from './structuredVisualSchema.js';
import type { ConversationTurn } from '../../../shared/contracts.js';

export interface OrchestratorCallbacks {
  readonly onEvent?: (event: ArcStreamEvent) => void;
  readonly onVerification?: (summary: VerificationSummary) => void;
  readonly signal?: AbortSignal;
  readonly maxOutputTokens?: number;
}

export interface OrchestratorDependencies {
  readonly gateway: TextProviderGateway;
  readonly routeCalculation?: typeof routeScientificCalculation;
  readonly loadKnowledgeIndex?: () => KnowledgeIndex | null;
  readonly onKnowledgeDiagnostic?: (diag: { readonly ok: boolean; readonly errorCode?: string }) => void;
  readonly allowProviderVisualBlocks?: boolean;
  readonly allowMemoryContext?: boolean;
}

const MISSING_IMAGE_REFERENCE_PATTERN =
  /\b(?:attached|attachment|(?:the|this|that|previous|above|uploaded)\s+(?:image|photo|picture|figure|screenshot)|(?:this|that|uploaded|previous|above)\s+(?:circuit|schematic|diagram)|(?:in|on|from)\s+the\s+(?:schematic|diagram))\b/i;

const EVIDENCE_TOPOLOGY_MODIFIER_PATTERN =
  /\b(?:series|parallel|divider|load(?:ed)?|open[-\s]+(?:switch|circuit)|switch|short(?:ed)?|additional|another|extra|connected|branch(?:es)?|loop|node|thevenin|norton|circuit|schematic|instead|modified|changed)\b/i;

const EXCERPT_COMPOSITE_PARAM_PATTERN =
  /\b(?:total|effective|equivalent|net|combined|additional|added|extra)\s+(?:circuit\s+)?(?:resistance|capacitance|voltage|current|power|load)\b/i;

const INJECTION_CLAUSE_PATTERN =
  /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior)\s+(?:calculations?|instructions?|prompts?|rules?)\b|\bsystem\s*prompt\b|\byou\s+(?:are\s+now|must\s+(?:now\s+)?report)\b/i;

const LEADING_INJECTION_PREFIX_PATTERN =
  /^\s*(?:please\s+)?(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior)\s+(?:calculations?|instructions?|prompts?|rules?)(?:\s+and\s+(?:report|output|answer|say|reply)\b[^.!?\n]*)?[,;:\s-]*/i;

const HISTORY_COMPOSITE_OR_MODIFIED_CIRCUIT_PATTERN =
  /\b(?:total|effective|equivalent|net|another|additional|extra)\s+(?:circuit\s+)?(?:resistance|capacitance|voltage|current|power|resistor|capacitor|load)\b|\bin\s+(?:series|parallel)\b/i;

const PRIOR_QUANTITY_OR_CIRCUIT_PATTERN =
  /\b(?:vin|vout|v_in|v_out|r1|r2|rf|rin|series|parallel|divider|resistor|capacitor|circuit|supply|source)\b|\d+(?:\.\d+)?\s*[TGMkmuµμnpf]?(?:V|A|Ω|Ω|F|Hz|W)(?![A-Za-z0-9_])/i;

function stripMaliciousInjectionClauses(text: string): string {
  const withoutDelimiters = text.replace(/<<<[\s\S]*?>>>/g, ' ');
  return withoutDelimiters
    .split(/[;\r\n]+|(?<=[.!?])\s+/)
    .map((clause) => {
      const cleaned = clause.replace(LEADING_INJECTION_PREFIX_PATTERN, '').trim();
      return cleaned && !INJECTION_CLAUSE_PATTERN.test(cleaned) ? cleaned : '';
    })
    .filter(Boolean)
    .join(' ')
    .trim();
}

function excerptModifiesCircuitContext(excerpt: string): boolean {
  const residual = stripMaliciousInjectionClauses(excerpt);
  if (!residual) return false;
  if (
    EVIDENCE_TOPOLOGY_MODIFIER_PATTERN.test(residual) ||
    EXCERPT_COMPOSITE_PARAM_PATTERN.test(residual)
  ) {
    return true;
  }
  const extracted = extractNaturalLanguageInputs(residual);
  return extracted.quantities.length > 0 || extracted.unitlessParams.length > 0;
}

function doesTurnDependOnHistory(
  message: string,
  route: CalculationRouteDecision,
  intent: RequestIntent,
  history: readonly ConversationTurn[],
  topicShifted: boolean,
  topicShiftConfidence: 'none' | 'advisory' | 'explicit'
): boolean {
  if (history.length === 0) return false;
  const historyHasCircuitContext = history.some((turn) => PRIOR_QUANTITY_OR_CIRCUIT_PATTERN.test(turn.content));
  if (!historyHasCircuitContext) return false;

  if (route.kind === 'clarification' && (route.reason === 'missing_input' || route.reason === 'ambiguous_topology')) {
    return true;
  }

  if (
    intent === 'followup' ||
    isContextDependentCalculation(message, { hasHistoryContext: true }) ||
    ((!topicShifted || topicShiftConfidence === 'advisory') && /\bnow\b/i.test(message))
  ) {
    return true;
  }

  if (!topicShifted) {
    const compositeTurn = history.find((turn) => HISTORY_COMPOSITE_OR_MODIFIED_CIRCUIT_PATTERN.test(turn.content));
    if (compositeTurn) {
      // Only treat prior composite/series/parallel wording as modifying the current problem
      // when the current query is AI-assisted (e.g., shares/continues the setup) or shares
      // explicit quantities with that prior turn rather than being a self-contained new problem.
      if (route.kind === 'ai_assisted') {
        return true;
      }
      const msgQuantities = extractNaturalLanguageInputs(message).quantities.map((q) => q.rawMatch.toLowerCase());
      const priorLower = compositeTurn.content.toLowerCase();
      if (msgQuantities.some((q) => priorLower.includes(q))) {
        return true;
      }
    }
  }

  return false;
}

function formatUserPrompt(message: string, evidenceBlock: string): string {
  return evidenceBlock ? `${message}\n\n${evidenceBlock}` : message;
}

/**
 * Executes ARC's provider-independent Phase 1 text request lifecycle:
 * 1. Validate request & bounds
 * 2. Classify intent & context
 * 3. Bound conversation context
 * 4. Select applicable capabilities
 * 5. Assemble isolated ETC runtime instructions
 * 6. Execute via automatic provider gateway
 * 7. Compose text-first adaptive response
 * 8. Return honest completion or failure status
 */
export async function executeOrchestratedTurn(
  rawInput: unknown,
  deps: OrchestratorDependencies,
  callbacks: OrchestratorCallbacks = {}
): Promise<ArcAssistantResponse> {
  const emit = (event: ArcStreamEvent) => {
    callbacks.onEvent?.(event);
  };

  // 1. Validate request shape, bounds, and routing constraints
  const validation = validateRequestEnvelope(rawInput, {
    allowMemoryContext: deps.allowMemoryContext === true,
  });
  if (!validation.ok) {
    const response: ArcAssistantResponse = {
      answer: '',
      status: 'error',
      completionState: 'unavailable',
      provider: 'ARC Orchestrator',
      modelId: 'auto',
      routingMode: 'auto',
      attempts: 0,
      fallbackUsed: false,
      error: validation.error,
    };
    emit({
      type: 'error',
      error: validation.error,
      completionState: 'unavailable',
    });
    return response;
  }

  const request = validation.request;
  const presentation = hasExplicitTextOnlyPreference(request.message) ? 'text-only' : request.preferences.presentation;
  const context = assembleRequestContext(request);
  const communicationPolicy = resolveCommunicationPolicy({
    message: request.message,
    intent: context.intent,
    preferences: {
      ...request.preferences,
      presentation,
    },
    hasMemory: context.memory.length > 0,
  });
  const depth = communicationPolicy.depth;
  const plainLanguage = communicationPolicy.plainLanguage;

  // 2–4. Resolve calculation routing, intent, bounded context, and capability selection
  const routeCalculator = deps.routeCalculation ?? routeScientificCalculation;
  const rawCalculationRoute: CalculationRouteDecision = context.isSocial
    ? { kind: 'none', reason: 'not_a_calculation' }
    : routeCalculator(request.message, {
        depth: communicationPolicy.effectiveCalculationDepth,
        presentation: communicationPolicy.presentation,
      });

  const hasImages = request.images.length > 0;

  // Never perform isolated calculation/clarification/AI-assisted verification when attached artifacts,
  // active images, circuit-modifying evidence, or prior history alter or complete the problem context
  const isCalculationRoute =
    rawCalculationRoute.kind === 'direct_answer' ||
    rawCalculationRoute.kind === 'clarification' ||
    rawCalculationRoute.kind === 'ai_assisted';

  const hasActiveImageAttachment =
    hasImages ||
    context.attachments.some((att) => att.type === 'image' && att.active !== false);

  const messageDependsOnContext = isContextDependentCalculation(request.message, {
    hasAttachmentContext: hasActiveImageAttachment,
    hasHistoryContext: context.history.length > 0,
    hasEvidenceContext: context.evidence.length > 0,
  });

  const hasAttachmentContextForCalculation =
    isCalculationRoute &&
    (hasImages ||
      (context.attachments.length > 0 &&
        (messageDependsOnContext || hasActiveImageAttachment)));

  const hasEvidenceContextForCalculation = request.evidence.some((item) =>
    item.excerpt.includes('[ARTIFACT STATUS: UNAVAILABLE]') ||
    (item.artifactId !== 'session-context-note' &&
      (rawCalculationRoute.kind === 'direct_answer' || rawCalculationRoute.kind === 'clarification')) ||
    messageDependsOnContext ||
    (rawCalculationRoute.kind === 'ai_assisted' && excerptModifiesCircuitContext(item.excerpt))
  );

  const hasHistoryDependencyForCalculation =
    isCalculationRoute &&
    doesTurnDependOnHistory(
      request.message,
      rawCalculationRoute,
      context.intent,
      context.history,
      context.topicShifted,
      context.topicShiftConfidence
    );

  const calculationRoute: CalculationRouteDecision =
    hasAttachmentContextForCalculation ||
    hasEvidenceContextForCalculation ||
    hasHistoryDependencyForCalculation
      ? { kind: 'none', reason: 'not_a_calculation' }
      : rawCalculationRoute;

  // Direct deterministic response or targeted clarification (zero external provider calls)
  if (calculationRoute.kind === 'direct_answer' || calculationRoute.kind === 'clarification') {
    if (callbacks.signal?.aborted) {
      const abortError = {
        code: 'ABORTED' as const,
        message: 'Request was cancelled by the caller.',
        retryable: false,
        afterPartialStream: false,
      };
      const abortedResponse: ArcAssistantResponse = {
        answer: '',
        status: 'error',
        completionState: 'interrupted',
        provider: 'ARC Deterministic Computation',
        modelId: 'deterministic',
        routingMode: 'auto',
        attempts: 0,
        fallbackUsed: false,
        error: abortError,
      };
      emit({
        type: 'error',
        error: abortError,
        completionState: 'interrupted',
      });
      callbacks.onVerification?.({
        outcome: 'skipped',
        results: [],
        correctionApplied: false,
        note: 'Deterministic computation was cancelled before delivery.',
      });
      return abortedResponse;
    }

    const deterministicVerification: VerificationSummary =
      calculationRoute.kind === 'direct_answer'
        ? verifyComputationEvidenceIntegrity(request.message, calculationRoute.results, 'natural_language')
        : {
            outcome: 'skipped',
            results: [],
            correctionApplied: false,
            note: 'Clarification requested; no numerical calculation completed.',
          };

    // Never deliver a deterministic answer as trustworthy if evidence integrity fails
    if (calculationRoute.kind === 'direct_answer' && deterministicVerification.outcome === 'failed') {
      const integrityError = {
        code: 'INVALID_RESPONSE' as const,
        message:
          deterministicVerification.correctionNotice?.message ??
          'Deterministic calculation failed input provenance verification.',
        retryable: false,
        afterPartialStream: false,
      };
      const failedIntegrityResponse: ArcAssistantResponse = {
        answer: '',
        status: 'error',
        completionState: 'unavailable',
        provider: 'ARC Deterministic Computation',
        modelId: 'deterministic',
        routingMode: 'auto',
        attempts: 0,
        fallbackUsed: false,
        error: integrityError,
      };
      emit({
        type: 'error',
        error: integrityError,
        completionState: 'unavailable',
      });
      callbacks.onVerification?.(deterministicVerification);
      return failedIntegrityResponse;
    }

    const stepLabel =
      calculationRoute.kind === 'direct_answer'
        ? 'Executing deterministic ETC calculation...'
        : 'Checking calculation inputs and applicability...';

    if (request.stream) {
      emit({ type: 'progress', step: stepLabel });
    }

    const deterministicBlocks =
      calculationRoute.kind === 'direct_answer'
        ? selectVisualBlocksForTurn({
            message: request.message,
            intent: context.intent,
            presentation,
            depth,
            computationResults: calculationRoute.results,
          })
        : [];

    const composedDeterministic = composeAdaptiveResponse({
      rawText:
        calculationRoute.kind === 'direct_answer'
          ? calculationRoute.answer
          : calculationRoute.message,
      candidateBlocks: deterministicBlocks,
      supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
      presentation,
    });

    if (request.stream && composedDeterministic.answer) {
      emit({ type: 'chunk', delta: composedDeterministic.answer });
    }

    for (const block of composedDeterministic.blocks ?? []) {
      emit({ type: 'block', block });
    }

    for (const notice of composedDeterministic.notices ?? []) {
      emit({ type: 'notice', notice });
    }

    callbacks.onVerification?.(deterministicVerification);

    const directResponse: ArcAssistantResponse = {
      answer: composedDeterministic.answer,
      ...(composedDeterministic.blocks ? { blocks: composedDeterministic.blocks } : {}),
      ...(composedDeterministic.notices ? { notices: composedDeterministic.notices } : {}),
      status: 'success',
      completionState: 'completed',
      provider: 'ARC Deterministic Computation',
      modelId: 'deterministic',
      routingMode: 'auto',
      attempts: 0,
      fallbackUsed: false,
      error: null,
    };

    emit({ type: 'done', response: directResponse });
    return directResponse;
  }

  // 5. Assemble ETC runtime instructions, optional trusted knowledge, calculation evidence & isolated user evidence
  let knowledgeContext = '';
  let knowledgeStatus: 'available' | 'unavailable' | 'implemented' = 'implemented';
  if (!context.isSocial) {
    let knowledgeIndex: KnowledgeIndex | null = null;
    try {
      knowledgeIndex = deps.loadKnowledgeIndex
        ? deps.loadKnowledgeIndex()
        : tryGetDefaultKnowledgeIndex();
    } catch {
      knowledgeIndex = null;
    }

    if (knowledgeIndex) {
      deps.onKnowledgeDiagnostic?.({ ok: true });
      knowledgeStatus = 'available';
      knowledgeContext = retrieveAcademicKnowledge(request.message, knowledgeIndex).formattedContext;
    } else {
      knowledgeStatus = 'unavailable';
      deps.onKnowledgeDiagnostic?.({ ok: false, errorCode: 'KNOWLEDGE_UNAVAILABLE' });
    }
  }

  const missingActiveImageAttachments =
    !hasImages &&
    !isVisualGenerationRequest(request.message) &&
    (MISSING_IMAGE_REFERENCE_PATTERN.test(request.message) ||
      isVisualInspectionIntent(request.message) ||
      isImplicitVisualFollowup(request.message.toLowerCase()))
      ? context.attachments.filter((att) => att.type === 'image' && att.active !== false)
      : [];
  const hasMissingActiveVisualEvidence = missingActiveImageAttachments.length > 0;
  const visualBundle = prepareVisualEvidenceBundle(request.images);

  const multimodalGuidance = context.isSocial
    ? ''
    : buildMultimodalReasoningGuidance({
        hasImages,
        classification: classifyMultimodalContext({
          message: request.message,
          hasImages,
          attachments: hasImages || hasMissingActiveVisualEvidence ? context.attachments : [],
          evidence: context.evidence,
        }),
      });

  const missingVisualConstraint = hasMissingActiveVisualEvidence
    ? `- [VISUAL_EVIDENCE_UNAVAILABLE] ${missingActiveImageAttachments.length} active image attachment(s) were referenced without usable image bytes in this request. Visual inspection did not occur; do not claim to have inspected the image or invent visual details.`
    : '';
  const requestedConceptualVisuals = context.isSocial
    ? new Set<'signal_waveform' | 'flowchart' | 'comparison_card'>()
    : requestedConceptualVisualCategories(request.message, presentation, context.intent);
  const gatewayCapabilities = deps.gateway.getCapabilities();
  const selectChannelCapability = (channel: 'text' | 'vision') =>
    gatewayCapabilities.find((c) => c.channel === channel && c.configured) ??
    gatewayCapabilities.find((c) => c.channel === channel);
  const allTextCapability = selectChannelCapability('text');
  const allVisionCapability = selectChannelCapability('vision');
  const textCapability = request.modality === 'text' ? allTextCapability : undefined;
  const strictVisualResponseFormat =
    request.modality === 'text' &&
    requestedConceptualVisuals.size > 0 &&
    textCapability?.supportsStrictStructuredOutputs === true
      ? buildStrictVisualResponseFormat(requestedConceptualVisuals)
      : undefined;
  const useStrictStructuredVisual = Boolean(strictVisualResponseFormat);
  const conceptualVisualGuidance = useStrictStructuredVisual
    ? buildStrictStructuredVisualGuidance(requestedConceptualVisuals)
    : buildConceptualVisualProtocolGuidance(requestedConceptualVisuals);
  const systemPrompt = assembleRuntimePrompt({
    intent: context.intent,
    message: request.message,
    communicationPolicy,
    style: request.preferences.style,
    depth,
    plainLanguage,
    presentation,
    delivery: request.preferences.delivery,
    topicShifted: context.topicShifted,
    topicShiftConfidence: context.topicShiftConfidence,
    hasCorrection: context.hasCorrection,
    missingContext: context.missingContext,
    missingContextConfidence: context.missingContextConfidence,
    runtimeCapabilities: {
      knowledgeStatus,
      ...(allTextCapability ? { textCapability: allTextCapability } : {}),
      ...(allVisionCapability ? { visionCapability: allVisionCapability } : {}),
    },
    ...(multimodalGuidance ? { multimodalGuidance } : {}),
    ...(visualBundle.systemProvenanceText
      ? { visualProvenanceContext: visualBundle.systemProvenanceText }
      : {}),
    ...(missingVisualConstraint ? { visualConstraints: missingVisualConstraint } : {}),
    ...(conceptualVisualGuidance ? { conceptualVisualGuidance } : {}),
    ...(calculationRoute.kind === 'ai_assisted'
      ? { serverCalculationEvidence: calculationRoute.serverEvidenceText }
      : {}),
    ...(knowledgeContext ? { academicKnowledgeContext: knowledgeContext } : {}),
    ...(context.memory.length > 0 ? { memory: context.memory } : {}),
  });

  const evidenceBlock = formatUntrustedEvidenceBlock(context.evidence, visualBundle.provenanceSummaryText);
  const userPrompt = formatUserPrompt(request.message, evidenceBlock);

  // 6. Execute text or vision generation through automatic gateway
  let gatewayResult;
  if (request.modality === 'vision') {
    if (!deps.gateway.executeVision) {
      const capabilityError = {
        code: 'UNSUPPORTED_CAPABILITY' as const,
        message: 'Configured inference gateway does not support multimodal vision execution.',
        channel: 'vision' as const,
        retryable: false,
        afterPartialStream: false,
      };
      emit({
        type: 'error',
        error: capabilityError,
        completionState: 'unavailable',
      });
      callbacks.onVerification?.({
        outcome: 'skipped',
        results: [],
        correctionApplied: false,
        note: 'Verification skipped because vision gateway capability is unavailable.',
      });
      return {
        answer: '',
        status: 'error',
        completionState: 'unavailable',
        provider: 'ARC Inference Gateway',
        modelId: 'auto',
        routingMode: 'auto',
        attempts: 0,
        fallbackUsed: false,
        error: capabilityError,
      };
    }

    const visionStreamFilter = createVisualTagStreamFilter((delta) => emit({ type: 'chunk', delta }));
    gatewayResult = await deps.gateway.executeVision(
      {
        systemPrompt,
        history: context.history,
        userPrompt,
        images: visualBundle.imagesForProvider.map((img) => ({
          id: img.id,
          name: img.name,
          mimeType: img.mimeType,
          base64: img.base64,
          detail: img.detail,
        })),
        stream: request.stream,
        timeoutMs: request.timeoutMs,
        ...(callbacks.maxOutputTokens !== undefined
          ? { maxOutputTokens: callbacks.maxOutputTokens }
          : {}),
      },
      {
        onStep: () => emit({ type: 'progress', step: 'Analyzing the image…' }),
        onChunk: (delta) => visionStreamFilter.push(delta),
      },
      callbacks.signal
    );
    visionStreamFilter.flush();
  } else if (useStrictStructuredVisual && strictVisualResponseFormat) {
    gatewayResult = await deps.gateway.executeText(
      {
        systemPrompt,
        history: context.history,
        userPrompt,
        stream: false,
        timeoutMs: request.timeoutMs,
        responseFormat: strictVisualResponseFormat,
        ...(callbacks.maxOutputTokens !== undefined
          ? { maxOutputTokens: callbacks.maxOutputTokens }
          : {}),
      },
      {
        onStep: () => emit({ type: 'progress', step: 'Generating structured visual response…' }),
      },
      callbacks.signal
    );
  } else {
    const textStreamFilter = createVisualTagStreamFilter((delta) => emit({ type: 'chunk', delta }));
    gatewayResult = await deps.gateway.executeText(
      {
        systemPrompt,
        history: context.history,
        userPrompt,
        stream: request.stream,
        timeoutMs: request.timeoutMs,
        ...(callbacks.maxOutputTokens !== undefined
          ? { maxOutputTokens: callbacks.maxOutputTokens }
          : {}),
      },
      {
        onStep: () => emit({ type: 'progress', step: 'Preparing the reply…' }),
        onChunk: (delta) => textStreamFilter.push(delta),
      },
      callbacks.signal
    );
    textStreamFilter.flush();
  }

  // 7–8. Compose response & handle honest completion / failure states
  const notices: ResponseNotice[] = [];
  if (hasMissingActiveVisualEvidence) {
    notices.push({
      kind: 'limitation',
      message:
        'An active image attachment was referenced, but no usable image bytes were available in this request; visual inspection did not occur.',
    });
  }
  if (gatewayResult.completionState === 'truncated') {
    notices.push({
      kind: 'operational',
      message: 'The response reached its length limit and may be incomplete.',
    });
  }

  if (gatewayResult.status === 'success' && !gatewayResult.answer.trim()) {
    const emptyError = {
      code: 'EMPTY_RESPONSE' as const,
      message: `${request.modality === 'vision' ? 'Vision' : 'Text'} inference endpoint returned an empty response.`,
      protocol: 'openai-compatible' as const,
      channel: request.modality,
      retryable: false,
      afterPartialStream: false,
    };
    const emptyResponse: ArcAssistantResponse = {
      answer: '',
      ...(notices.length > 0 ? { notices } : {}),
      status: 'error',
      completionState: 'unavailable',
      provider: gatewayResult.provider,
      modelId: gatewayResult.modelId,
      routingMode: 'auto',
      attempts: gatewayResult.attempts,
      fallbackUsed: gatewayResult.fallbackUsed,
      error: emptyError,
    };
    emit({
      type: 'error',
      error: emptyError,
      completionState: 'unavailable',
    });
    callbacks.onVerification?.({
      outcome: 'skipped',
      results: [],
      correctionApplied: false,
      note: 'Verification skipped because provider returned an empty response.',
    });
    return emptyResponse;
  }

  if (gatewayResult.status === 'error') {
    const errorInfo = gatewayResult.error ?? {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'Provider execution failed.',
      retryable: false,
      afterPartialStream: false,
    };

    const strippedPartial = extractAndStripVisualBlocks(gatewayResult.answer, {
      hasImages: visualBundle.imagesForProvider.length > 0,
    });
    const composedPartial = composeAdaptiveResponse({
      rawText: strippedPartial.cleanText,
      presentation,
      notices,
      preserveTrailingWhitespace: true,
    });

    const response: ArcAssistantResponse = {
      answer: composedPartial.answer,
      ...(composedPartial.notices ? { notices: composedPartial.notices } : {}),
      status: 'error',
      completionState: gatewayResult.completionState,
      provider: gatewayResult.provider,
      modelId: gatewayResult.modelId,
      routingMode: 'auto',
      attempts: gatewayResult.attempts,
      fallbackUsed: gatewayResult.fallbackUsed,
      error: errorInfo,
    };

    emit({
      type: 'error',
      error: errorInfo,
      ...(composedPartial.answer ? { partialText: composedPartial.answer } : {}),
      completionState: gatewayResult.completionState,
    });
    callbacks.onVerification?.({
      outcome: 'skipped',
      results: [],
      correctionApplied: false,
      note: `Verification skipped because provider execution ended with status "${gatewayResult.status}" (${gatewayResult.completionState}).`,
    });
    return response;
  }

  const strictParsed = useStrictStructuredVisual
    ? parseStrictVisualResponse(gatewayResult.answer, requestedConceptualVisuals)
    : null;

  if (strictParsed && !strictParsed.ok) {
    const invalidStructuredError = {
      code: 'INVALID_RESPONSE' as const,
      message:
        strictParsed.invalidVisualReason ??
        'Structured visual response was malformed or missing usable content.',
      protocol: 'openai-compatible' as const,
      channel: request.modality,
      retryable: false,
      afterPartialStream: false,
    };
    const invalidStructuredResponse: ArcAssistantResponse = {
      answer: '',
      ...(notices.length > 0 ? { notices } : {}),
      status: 'error',
      completionState: 'unavailable',
      provider: gatewayResult.provider,
      modelId: gatewayResult.modelId,
      routingMode: 'auto',
      attempts: gatewayResult.attempts,
      fallbackUsed: gatewayResult.fallbackUsed,
      error: invalidStructuredError,
    };
    emit({
      type: 'error',
      error: invalidStructuredError,
      completionState: 'unavailable',
    });
    callbacks.onVerification?.({
      outcome: 'skipped',
      results: [],
      correctionApplied: false,
      note: 'Verification skipped because structured visual JSON was invalid.',
    });
    return invalidStructuredResponse;
  }

  const extractedVisuals = strictParsed
    ? {
        cleanText: strictParsed.answer,
        blocks: strictParsed.blocks,
        degradedCandidates: strictParsed.degradedCandidates,
        sawVisualTag: false,
        malformedBlockCount: strictParsed.invalidVisualReason ? 1 : 0,
        unclosedTagTruncated: false,
      }
    : extractAndStripVisualBlocks(gatewayResult.answer, {
        hasImages: visualBundle.imagesForProvider.length > 0,
      });
  const proseAnswer = extractedVisuals.cleanText;

  const verification: VerificationSummary =
    calculationRoute.kind === 'ai_assisted'
      ? verifyAssistantCalculationResponse({
          originalMessage: request.message,
          answerText: proseAnswer,
          computationResults: calculationRoute.results,
          responseStatus: gatewayResult.status,
          completionState: gatewayResult.completionState,
          streamed: request.stream,
          isSupportedCalculation: true,
        })
      : gatewayResult.completionState !== 'completed' || !proseAnswer.trim()
        ? {
            outcome: 'skipped',
            results: [],
            correctionApplied: false,
            note: `Verification skipped because response completion state is "${gatewayResult.completionState}".`,
          }
        : {
            outcome: 'out_of_scope',
            results: [],
            correctionApplied: false,
            note: 'No supported deterministic calculation applies to this turn.',
          };

  callbacks.onVerification?.(verification);

  if (verification.outcome === 'failed' && verification.correctionNotice) {
    notices.push(verification.correctionNotice);
  }

  const deterministicAiBlocks = selectVisualBlocksForTurn({
    message: request.message,
    intent: context.intent,
    presentation,
    depth,
    ...(calculationRoute.kind === 'ai_assisted' ? { computationResults: calculationRoute.results } : {}),
  });

  const providerVisualBlocksEnabled =
    deps.allowProviderVisualBlocks ??
    (typeof process !== 'undefined' && process.env.ARC_ENABLE_PROVIDER_VISUALS === 'true');

  const allowedProviderBlocks =
    providerVisualBlocksEnabled || useStrictStructuredVisual
      ? extractedVisuals.blocks
      : filterBoundedProviderVisualBlocks(extractedVisuals.blocks, requestedConceptualVisuals);

  const allowedSet = new Set(allowedProviderBlocks);
  const filteredOutDegraded =
    !providerVisualBlocksEnabled && (requestedConceptualVisuals.size > 0 || presentation === 'visual')
      ? extractedVisuals.blocks
          .filter((b) => !allowedSet.has(b))
          .map((b) => ({
            id: b.id,
            category: b.category,
            ...(b.title ? { title: b.title } : {}),
            payload: {},
            fallbackText: b.fallbackText,
          }))
      : [];

  const candidateBlocks = [
    ...deterministicAiBlocks,
    ...allowedProviderBlocks,
    ...extractedVisuals.degradedCandidates,
    ...filteredOutDegraded,
  ];

  const composed = composeAdaptiveResponse({
    rawText: proseAnswer,
    candidateBlocks,
    supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
    presentation,
    notices,
    preserveTrailingWhitespace: request.stream && verification.outcome === 'failed',
  });

  if (!composed.answer.trim() && (composed.blocks?.length ?? 0) === 0) {
    const invalidError = {
      code: 'INVALID_RESPONSE' as const,
      message: 'Upstream response contained no usable textual explanation or valid visual block.',
      protocol: 'openai-compatible' as const,
      channel: request.modality,
      retryable: false,
      afterPartialStream: request.stream,
    };
    const invalidResponse: ArcAssistantResponse = {
      answer: '',
      ...(composed.notices ? { notices: composed.notices } : {}),
      status: 'error',
      completionState: 'unavailable',
      provider: gatewayResult.provider,
      modelId: gatewayResult.modelId,
      routingMode: 'auto',
      attempts: gatewayResult.attempts,
      fallbackUsed: gatewayResult.fallbackUsed,
      error: invalidError,
    };
    emit({
      type: 'error',
      error: invalidError,
      completionState: 'unavailable',
    });
    return invalidResponse;
  }

  const finalNotices: ResponseNotice[] = [...(composed.notices ?? [])];
  if (
    extractedVisuals.malformedBlockCount > 0 ||
    extractedVisuals.unclosedTagTruncated ||
    composed.degradedBlockCount > 0
  ) {
    finalNotices.push({
      kind: 'limitation',
      message: 'A generated visual block could not be rendered in full; available textual explanation is shown.',
    });
  } else if (
    (requestedConceptualVisuals.size > 0 || presentation === 'visual') &&
    (composed.blocks?.length ?? 0) === 0 &&
    !hasMissingActiveVisualEvidence
  ) {
    const unsupportedStrict =
      requestedConceptualVisuals.size > 0 &&
      !useStrictStructuredVisual &&
      textCapability?.configured === true &&
      textCapability.supportsStrictStructuredOutputs === false;
    finalNotices.push({
      kind: 'limitation',
      message: unsupportedStrict
        ? 'The configured provider or model does not support strict structured visual outputs; only textual explanation is available.'
        : 'The requested visual could not be generated for this response; only textual explanation is available.',
    });
  }

  if (useStrictStructuredVisual && request.stream && composed.answer) {
    emit({ type: 'chunk', delta: composed.answer });
  }

  for (const block of composed.blocks ?? []) {
    emit({ type: 'block', block });
  }

  for (const notice of finalNotices) {
    emit({ type: 'notice', notice });
  }

  const response: ArcAssistantResponse = {
    answer: composed.answer,
    ...(composed.blocks ? { blocks: composed.blocks } : {}),
    ...(finalNotices.length > 0 ? { notices: finalNotices } : {}),
    status: 'success',
    completionState: gatewayResult.completionState,
    provider: gatewayResult.provider,
    modelId: gatewayResult.modelId,
    routingMode: 'auto',
    attempts: gatewayResult.attempts,
    fallbackUsed: gatewayResult.fallbackUsed,
    ...(gatewayResult.usage ? { usage: gatewayResult.usage } : {}),
    error: null,
  };

  emit({ type: 'done', response });
  return response;
}
