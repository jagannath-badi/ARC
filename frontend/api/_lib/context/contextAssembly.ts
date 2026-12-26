import {
  boundConversationHistory,
  type AttachmentReference,
  type ConversationTurn,
  type EvidenceReference,
  type ValidatedArcRequest,
} from '../../../shared/contracts.js';
import type { MemoryContextItem } from '../../../shared/memory.js';
import {
  extractSubjectTokens,
  hasCircuitContextReference,
  hasUnresolvedReferent,
  isDependentFollowup,
  isExplicitTopicSwitch,
  isRecheck,
  isUserCorrection,
  sliceHistoryAtTopicBoundary,
  socialTurnKind,
} from '../../../shared/conversation.js';
import { extractNaturalLanguageInputs } from '../computation/nlExtractor.js';
import type { RequestIntent } from '../prompts/etcPrompts.js';

export type ClassificationConfidence = 'none' | 'advisory' | 'explicit';

export interface AssembledRequestContext {
  readonly intent: RequestIntent;
  readonly history: readonly ConversationTurn[];
  readonly attachments: readonly AttachmentReference[];
  readonly evidence: readonly EvidenceReference[];
  readonly memory: readonly MemoryContextItem[];
  readonly isSocial: boolean;
  readonly topicShifted: boolean;
  readonly topicShiftConfidence: ClassificationConfidence;
  readonly hasCorrection: boolean;
  readonly missingContext: boolean;
  readonly missingContextConfidence: ClassificationConfidence;
}

const TROUBLESHOOT_PATTERN =
  /\b(?:not\s+working|debug|troubleshoot|overheat(?:ing)?|is\s+oscillat(?:ing|ion)|multimeter|oscilloscope|smoke|burnt|burned)\b/i;

const BEGINNER_PATTERN =
  /\b(?:what\s+is|explain\s+like|beginner|rookie|intuition|basic\s+idea|in\s+simple\s+(?:terms|words|language)|meaning\s+of)\b/i;

const CALCULATION_PATTERN =
  /\b(?:calculate|compute|evaluate|solve for|find (?:the )?(?:value|current|voltage|resistance|power|gain|frequency|impedance))\b/i;

const INDEPENDENT_QUESTION = /^(?:(?:now|also|then|so)[,\s]+)?(?:what (?:is|are)|define|explain|how (?:does|do)|why (?:does|do|is|are)|compare|describe|tell me about)\b/i;
const MANNER_MODIFIER_DIRECTIVE = /^(?:(?:now|also|then|so)[,\s]+)?(?:explain|describe|define|clarify|elaborate)\s+(?:more|less|again|differently|simply|intuitively|in|with|without|using|via|like|as|to|for|from|by|at)\b/i;
const DISTINCT_TOPOLOGY_OR_DEVICE_PATTERN =
  /\b(?:rc|rl|rlc|filter|diode|zener|led|bjt|mosfet|jfet|transistor|op-?amp|amplifier|rectifier|oscillator|comparator|transformer|inductor|capacitor|divider)\b/i;

/**
 * Deterministic intent classification that avoids extra classifier model calls.
 */
export function classifyRequestIntent(message: string, hasPriorHistory: boolean): RequestIntent {
  const trimmed = message.trim();

  const social = socialTurnKind(trimmed);
  if (social) return social;
  if (isRecheck(trimmed)) {
    return 'recheck';
  }
  if (hasPriorHistory && !isExplicitTopicSwitch(trimmed) &&
      (isDependentFollowup(trimmed) || hasCircuitContextReference(trimmed))) return 'followup';
  if (TROUBLESHOOT_PATTERN.test(trimmed)) {
    return 'troubleshooting';
  }
  if (CALCULATION_PATTERN.test(trimmed)) {
    return 'calculation';
  }
  if (BEGINNER_PATTERN.test(trimmed)) {
    return 'beginner_definition';
  }
  return 'concept_or_theory';
}

function detectImplicitTopicShift(message: string, history: readonly ConversationTurn[], intent: RequestIntent): boolean {
  if (
    history.length === 0 ||
    intent === 'followup' ||
    intent === 'recheck' ||
    intent === 'greeting' ||
    intent === 'acknowledgment' ||
    intent === 'casual' ||
    MANNER_MODIFIER_DIRECTIVE.test(message) ||
    hasCircuitContextReference(message) ||
    isUserCorrection(message)
  ) {
    return false;
  }

  const currentTokens = extractSubjectTokens(message);
  const recentWindow = history.slice(-6).map((t) => t.content).join(' ');
  const recentTokens = extractSubjectTokens(recentWindow);
  if (currentTokens.size === 0 || recentTokens.size === 0) return false;

  for (const token of currentTokens) {
    if (recentTokens.has(token)) return false;
  }

  if (!INDEPENDENT_QUESTION.test(message)) {
    const recentLower = recentWindow.toLowerCase();
    const sharesQuantity = extractNaturalLanguageInputs(message).quantities.some((q) =>
      recentLower.includes(q.rawMatch.toLowerCase())
    );
    const introducesDistinctTopology =
      DISTINCT_TOPOLOGY_OR_DEVICE_PATTERN.test(message) &&
      !DISTINCT_TOPOLOGY_OR_DEVICE_PATTERN.test(recentWindow);
    if (sharesQuantity && !introducesDistinctTopology) {
      return false;
    }
  }

  return true;
}

/**
 * Selects the bounded history and evidence that apply to the current turn.
 */
export function assembleRequestContext(request: ValidatedArcRequest): AssembledRequestContext {
  const topicBounded = sliceHistoryAtTopicBoundary(request.context.history);
  const hasExplicitBoundary = topicBounded.length < request.context.history.length;
  const recentHistory = boundConversationHistory(topicBounded);
  const intent = classifyRequestIntent(request.message, recentHistory.length > 0);
  const explicitShift = isExplicitTopicSwitch(request.message);
  const implicitShift = !explicitShift && detectImplicitTopicShift(request.message, recentHistory, intent);
  const topicShifted = explicitShift || implicitShift;
  const topicShiftConfidence: ClassificationConfidence = explicitShift
    ? 'explicit'
    : implicitShift
    ? 'advisory'
    : 'none';
  const isSocial = (intent === 'greeting' || intent === 'acknowledgment' || intent === 'casual') && request.images.length === 0 &&
    request.evidence.every((item) => item.artifactId === 'session-context-note' && !item.excerpt.includes('[ARTIFACT STATUS: UNAVAILABLE]'));
  const hasCorrection = recentHistory.length > 0 && isUserCorrection(request.message);
  const hasSufficientContext = recentHistory.length > 0 && !topicShifted;
  const missingContext =
    !isSocial &&
    !hasSufficientContext &&
    request.images.length === 0 &&
    request.evidence.length === 0 &&
    hasUnresolvedReferent(request.message);
  const missingContextConfidence: ClassificationConfidence = !missingContext
    ? 'none'
    : recentHistory.length > 0 || request.attachments.length > 0
    ? 'advisory'
    : 'explicit';

  let boundedHistory = recentHistory;
  if (explicitShift || (isSocial && intent === 'greeting')) {
    boundedHistory = [];
  } else if (isSocial) {
    boundedHistory = boundConversationHistory(recentHistory, 2, 2_000);
  }

  const evidence = request.evidence.filter((item) =>
    (!isSocial && !explicitShift && !hasExplicitBoundary) || item.artifactId !== 'session-context-note' ||
    item.excerpt.includes('[ARTIFACT STATUS: UNAVAILABLE]'));
  const memory: readonly MemoryContextItem[] =
    request.memory?.sessionAuthorized === true &&
    (request.memory.privacyMode === 'guarded' || request.memory.privacyMode === 'relaxed')
      ? request.memory.items
      : [];

  return {
    intent,
    history: boundedHistory,
    attachments: request.attachments,
    evidence,
    memory,
    isSocial,
    topicShifted,
    topicShiftConfidence,
    hasCorrection,
    missingContext,
    missingContextConfidence,
  };
}
