import type {
  ArcResponseStyle,
  PresentationPreference,
  ResponseDepth,
  ResponsePreferences,
} from '../../../shared/contracts.js';
import {
  hasClauseNegationBefore,
  requestedResponseDepth,
  requestsPlainLanguage,
} from '../../../shared/conversation.js';
import type { RequestIntent } from './etcPrompts.js';

export type CommunicationMode =
  | 'social'
  | 'definition'
  | 'conceptual'
  | 'derivation'
  | 'calculation'
  | 'troubleshooting'
  | 'followup'
  | 'recheck';

export type AssumedKnowledgeLevel = 'unspecified';

export type ConversationalRelationship = 'standalone' | 'followup' | 'recheck';

export interface CommunicationPolicyInput {
  readonly message?: string;
  readonly intent: RequestIntent;
  readonly preferences: {
    readonly style: ArcResponseStyle;
    readonly depth: ResponseDepth;
    readonly presentation: PresentationPreference;
    readonly delivery?: ResponsePreferences['delivery'];
  };
  readonly plainLanguage?: boolean;
  readonly hasMemory?: boolean;
}

export interface ResolvedCommunicationPolicy {
  readonly mode: CommunicationMode;
  readonly relationship: ConversationalRelationship;
  readonly style: ArcResponseStyle;
  readonly depth: ResponseDepth;
  readonly effectiveCalculationDepth: ResponseDepth;
  readonly plainLanguage: boolean;
  readonly presentation: PresentationPreference;
  readonly delivery: 'standard' | 'live';
  readonly assumedLevel: AssumedKnowledgeLevel;
  readonly explicitOverrideApplied: boolean;
  readonly needsConfusionClarification: boolean;
  readonly requestsNextStep: boolean;
  readonly hasMemory: boolean;
}

const CONFUSION_PATTERN =
  /\b(?:confus(?:ed|ing)|don['’]t\s+(?:get|understand)|lost\s+me|doesn['’]t\s+make\s+sense|unclear)\b/gi;

const THEORETICAL_CONFUSION_TERM = /\b(?:confusion\s+matrix|circle\s+of\s+confusion)\b/i;

const CALCULATION_TASK_PATTERN =
  /\b(?:calculate|compute|evaluate|solve\s+for|find\s+(?:the\s+)?(?:value|current|voltage|resistance|power|gain|frequency|impedance))\b/i;

const DEFINITION_TASK_PATTERN = /^(?:what\s+is|define)\b/i;

function hasExpressedConfusion(message: string): boolean {
  if (!message || THEORETICAL_CONFUSION_TERM.test(message)) return false;
  for (const match of message.matchAll(CONFUSION_PATTERN)) {
    if (!hasClauseNegationBefore(message, match.index ?? 0)) {
      return true;
    }
  }
  return false;
}

const NEXT_STEP_PATTERN =
  /\b(?:what(?:'s| is)\s+(?:the\s+)?next(?:\s+step)?|next\s+step|what\s+should\s+(?:i|we)\s+do\s+next)\b/i;

const DERIVATION_PATTERN =
  /\b(?:deriv(?:e|ation)|prove|proof|show\s+(?:that|how)\s+(?:to\s+)?(?:derive|obtain|get)|step[- ]by[- ]step\s+(?:derivation|proof|math))\b/i;

const STYLE_GUIDANCE: Record<ArcResponseStyle, string> = {
  academic:
    'Style guidance: Use clear academic precision with terminology suited to the user.',
  guided:
    'Style guidance: Foster step-by-step conceptual understanding, explain why each step holds, and build intuition progressively.',
  natural:
    'Style guidance: Write as an articulate engineering mentor in fluid, conversational prose without rigid formatting boilerplate.',
  concise:
    'Style guidance: By default, give the shortest complete, technically accurate answer without sacrificing scientific correctness.',
  engineer:
    'Style guidance: Prioritize physical mechanisms, practical trade-offs, component limits, tolerances, and standard SI engineering conventions.',
};

const DEPTH_GUIDANCE: Record<ResponseDepth, string | null> = {
  auto: null,
  concise:
    'Depth guidance: Keep it brief while retaining essential qualifications, units, assumptions, and uncertainty without sacrificing scientific correctness.',
  detailed:
    'Depth guidance: For a substantive request, include relevant intermediate steps, governing conditions and caveats.',
};

const PRESENTATION_GUIDANCE: Record<PresentationPreference, string | null> = {
  auto: null,
  'text-only':
    'Presentation constraint: Use prose, equations and Markdown. Do not include diagrams or visual block markup.',
  visual:
    'Presentation note: Include clear explanations alongside relevant tables, equations, or structured engineering summaries when helpful; ARC composes validated visual blocks separately when supported.',
};

function resolveMode(intent: RequestIntent, message: string): CommunicationMode {
  if (intent === 'greeting' || intent === 'acknowledgment' || intent === 'casual') {
    return 'social';
  }
  if (DERIVATION_PATTERN.test(message)) return 'derivation';
  if (intent === 'recheck') return 'recheck';
  if (intent === 'troubleshooting') return 'troubleshooting';
  if (intent === 'calculation' || CALCULATION_TASK_PATTERN.test(message)) return 'calculation';
  if (intent === 'beginner_definition' || DEFINITION_TASK_PATTERN.test(message)) return 'definition';
  if (intent === 'followup') return 'followup';
  return 'conceptual';
}

/**
 * Resolves the effective communication policy for the current turn.
 * Precedence: explicit user instructions in the current message > request preferences > advisory memory.
 */
export function resolveCommunicationPolicy(
  input: CommunicationPolicyInput
): ResolvedCommunicationPolicy {
  const message = input.message?.trim() ?? '';
  const explicitDepth = message ? requestedResponseDepth(message) : undefined;
  const explicitPlain = message ? requestsPlainLanguage(message) : false;

  const depth: ResponseDepth = explicitDepth ?? input.preferences.depth;
  const delivery = input.preferences.delivery ?? 'standard';
  const effectiveCalculationDepth: ResponseDepth =
    depth === 'auto' && delivery === 'live' ? 'concise' : depth;
  const plainLanguage = Boolean(input.plainLanguage || explicitPlain);
  const explicitOverrideApplied = Boolean(explicitDepth || explicitPlain);
  const mode = resolveMode(input.intent, message);
  const relationship: ConversationalRelationship =
    input.intent === 'followup' ? 'followup' : input.intent === 'recheck' ? 'recheck' : 'standalone';

  const assumedLevel: AssumedKnowledgeLevel = 'unspecified';
  const needsConfusionClarification = hasExpressedConfusion(message);
  const requestsNextStep = Boolean(message && NEXT_STEP_PATTERN.test(message));

  return {
    mode,
    relationship,
    style: input.preferences.style,
    depth,
    effectiveCalculationDepth,
    plainLanguage,
    presentation: input.preferences.presentation,
    delivery,
    assumedLevel,
    explicitOverrideApplied,
    needsConfusionClarification,
    requestsNextStep,
    hasMemory: Boolean(input.hasMemory),
  };
}

/**
 * Formats the consolidated communication policy guidance for the runtime system prompt.
 */
export function formatCommunicationPolicyGuidance(
  policy: ResolvedCommunicationPolicy
): string {
  const lines: string[] = [STYLE_GUIDANCE[policy.style]];

  if (policy.explicitOverrideApplied || policy.hasMemory) {
    lines.push(
      'Precedence: Explicit user instructions in the current request override default style, depth preferences, and advisory memory.'
    );
  }

  if (policy.assumedLevel === 'unspecified') {
    lines.push(
      "Knowledge level: Do not assume the user's knowledge level without evidence; match terminology to the request."
    );
  }

  const depthLine = DEPTH_GUIDANCE[policy.depth];
  if (depthLine) lines.push(depthLine);

  if (policy.plainLanguage) {
    if (policy.depth === 'detailed') {
      lines.push(
        'Language register: Use simple, everyday words and clear physical intuition with minimal jargon, while still providing the requested detailed explanation.'
      );
    } else if (policy.depth === 'concise') {
      lines.push(
        'Language register: Use simple, everyday words and minimal jargon in a brief reply without sacrificing scientific correctness.'
      );
    } else {
      lines.push(
        'Language register: Use simple, everyday words and clear physical intuition with minimal jargon. Keep an ordinary simplification brief (around 20–50 words where sufficient) while preserving technical accuracy.'
      );
    }
  }

  const presentationLine = PRESENTATION_GUIDANCE[policy.presentation];
  if (presentationLine) lines.push(presentationLine);

  if (policy.delivery === 'live') {
    lines.push(
      'Live delivery: This reply will be heard. Use natural sentences and transitions, and keep the spoken flow clear with few headings or long lists. Default to a brief reply when depth is automatic. Honor requested detail in the same answer, preserving quantities, units, assumptions and uncertainty.'
    );
  }

  switch (policy.mode) {
    case 'social':
      lines.push(
        'Intent guidance: For an ordinary greeting, acknowledgment or casual exchange, reply briefly in the same conversational register. Address supplied material if the turn actually calls for it.'
      );
      break;
    case 'definition':
      lines.push(
        'Intent guidance: Explain with clear physical intuition first, minimizing unexplained jargon. Prioritize roughly 50–100 words when that answers the definition cleanly, unless the user asks for more detail.'
      );
      break;
    case 'conceptual':
      if (policy.depth === 'auto' && !policy.plainLanguage) {
        lines.push(
          'Intent guidance: For ordinary conceptual questions, roughly 60–120 words is generally sufficient when the subject permits; treat this as a flexible guide and expand when complexity, accuracy, or user instructions require it.'
        );
      }
      break;
    case 'derivation':
      lines.push(
        'Intent guidance: Present the derivation with clear governing assumptions, consistent variable definitions and input/output conventions, step-by-step mathematical transitions cross-checked against the stated model and final result, dimensional consistency, and domain of validity.'
      );
      break;
    case 'calculation':
      lines.push(
        'Intent guidance: State the governing relation, preserve exact SI prefixes and units, report deterministic results or uncertainty clearly, and keep the explanation proportional to the requested depth.'
      );
      break;
    case 'troubleshooting':
      lines.push(
        'Intent guidance: Separate observed symptoms from candidate fault hypotheses, state what discriminating measurements are needed before confirming a fault, prioritize safe targeted checks, and include mains or high-voltage precautions when relevant.'
      );
      break;
    case 'followup':
      lines.push(
        'Intent guidance: Address only the requested clarification, simplification, correction, comparison, or example rather than repeating earlier explanations; treat roughly 30–80 words as a flexible guide for short causal follow-ups unless complexity or detail is requested.'
      );
      break;
    case 'recheck':
      lines.push(
        'Intent guidance: Recheck from the original facts and applicable principles. State what can be substantiated and correct any error you find.'
      );
      break;
  }

  if (policy.relationship === 'followup' && policy.mode !== 'followup') {
    lines.push(
      'Relationship guidance: Continue from the active context and address only the requested follow-up without restarting earlier explanations.'
    );
  }

  if (policy.needsConfusionClarification) {
    lines.push(
      'Teaching adaptation: Identify and clarify the sticking point directly with physical intuition and a brief bridge from the prior step.'
    );
  }

  if (policy.requestsNextStep) {
    lines.push(
      'Teaching adaptation: Provide the next step directly from the current state without repeating completed steps.'
    );
  }

  return lines.join('\n\n');
}
