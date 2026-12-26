import {
  hasCircuitContextReference,
  isExplicitTopicSwitch,
  socialTurnKind,
} from './conversation.js';

export type RoutingModality = 'vision' | 'text';

export type RoutingRelationship =
  | 'new_attachment'
  | 'explicit_visual'
  | 'contextual_visual_followup'
  | 'conceptual_text'
  | 'topic_switch'
  | 'standalone_text'
  | 'unavailable_artifact';

export type ConversationalFocus = 'vision' | 'text' | 'none';

export interface RoutingDecision {
  modality: RoutingModality;
  relationship: RoutingRelationship;
  requiresArtifact: boolean;
  reason: string;
}

export interface RoutingMessageLike {
  role: string;
  content: string;
  metadata?: {
    status?: string;
    completion_state?: string;
    routing?: {
      modality?: 'vision' | 'text';
      relationship?: string;
      requires_artifact?: boolean;
      artifact_ids?: readonly string[];
    };
  };
}

export interface SessionArtifactSummary {
  readonly id: string;
  readonly name: string;
  readonly availability: 'accessible' | 'ejected' | 'missing';
}

export interface RoutingContextOptions {
  hasNewAttachment?: boolean;
  preferActiveArtifact?: boolean;
  hasActiveArtifact?: boolean;
  activeArtifactName?: string | null;
  activeArtifact?: SessionArtifactSummary | null;
  sessionArtifacts?: readonly SessionArtifactSummary[];
  hasUnavailableArtifacts?: boolean;
  recentMessages?: RoutingMessageLike[];
}

export const ATTACHMENT_REFERENCE_PATTERN =
  /\b(?:image|photo|picture|figure|screenshot|attachment|attached|schematic|diagram|file)\b/i;

const COMPONENT_DESIGNATOR_PATTERN = /\b(?:r|c|l|d|q|u|ic)\d+\b/i;

export function isUsableConversationMessage(message: RoutingMessageLike): boolean {
  return (
    Boolean(message.content?.trim()) &&
    (message.role === 'user' || message.role === 'assistant') &&
    message.metadata?.status !== 'error' &&
    (!message.metadata?.completion_state || message.metadata.completion_state === 'completed')
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getArtifactNameTokens(name: string): string[] {
  const baseName = name.replace(/\.[^.]+$/, '').toLowerCase();
  return baseName.split(/[-_.\s]+/).filter((t) => t.length > 3);
}

function hasExactFilenameMatch(lowerPrompt: string, name: string): boolean {
  const lowerName = name.toLowerCase();
  if (!lowerName) return false;
  return new RegExp(`(?<![a-z0-9_-])${escapeRegex(lowerName)}(?![a-z0-9_-])`, 'i').test(lowerPrompt);
}

function hasTokenMatch(lowerPrompt: string, name: string): boolean {
  const tokens = getArtifactNameTokens(name);
  return tokens.some((token) =>
    new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`, 'i').test(lowerPrompt)
  );
}

function matchesArtifactName(lowerPrompt: string, name: string): boolean {
  return hasExactFilenameMatch(lowerPrompt, name) || hasTokenMatch(lowerPrompt, name);
}

/**
 * Derives the artifact IDs inspected in the most recent usable visual turn
 * before any explicit topic switch.
 */
export function deriveLastInspectedArtifactIds(recentMessages?: readonly RoutingMessageLike[]): string[] {
  if (!recentMessages || recentMessages.length === 0) return [];

  for (let i = recentMessages.length - 1; i >= 0; i--) {
    const msg = recentMessages[i]!;
    if (!isUsableConversationMessage(msg)) continue;
    if (msg.role === 'user' && isExplicitTopicSwitch(msg.content)) {
      return [];
    }
    if (msg.role === 'assistant' && msg.metadata?.routing) {
      if (
        (msg.metadata.routing.modality === 'vision' || msg.metadata.routing.requires_artifact === true) &&
        Array.isArray(msg.metadata.routing.artifact_ids) &&
        msg.metadata.routing.artifact_ids.length > 0
      ) {
        return [...msg.metadata.routing.artifact_ids];
      }
      if (msg.metadata.routing.modality === 'vision') {
        return [];
      }
    }
  }

  return [];
}

/**
 * Derives the conversational focus from the most recent valid conversation turn.
 * Skips operational errors and empty messages.
 */
export function deriveConversationalFocus(recentMessages?: RoutingMessageLike[]): ConversationalFocus {
  if (!recentMessages || recentMessages.length === 0) return 'none';

  for (let i = recentMessages.length - 1; i >= 0; i--) {
    const msg = recentMessages[i]!;
    if (!isUsableConversationMessage(msg)) continue;
    const previous = recentMessages[i - 1];
    if (
      msg.role === 'assistant' &&
      msg.metadata?.routing?.modality !== 'vision' &&
      previous?.role === 'user' &&
      socialTurnKind(previous.content)
    ) {
      i -= 1;
      continue;
    }
    if (msg.role === 'user' && socialTurnKind(msg.content)) continue;

    if (msg.role === 'assistant' && msg.metadata?.routing) {
      if (
        msg.metadata.routing.modality === 'vision' ||
        msg.metadata.routing.requires_artifact === true
      ) {
        return 'vision';
      }
      return 'text';
    }

    if (msg.role === 'assistant') {
      const isVisualAnswer =
        /\b(in the (schematic|diagram|image|photo)|connected to pin|terminal|resistor R\d|capacitor C\d|opamp|IC\d|color band)\b/i.test(
          msg.content
        );
      const isMathOrText =
        /\b(equals?|=|\d+\s*[+×*/x-]\s*\d+|\bformula\b|\bdefinition\b|\bderivation\b)\b/i.test(
          msg.content
        );
      if (isVisualAnswer && !isMathOrText) return 'vision';
      if (isMathOrText) return 'text';
    }

    if (msg.role === 'user') {
      if (isVisualInspectionIntent(msg.content)) return 'vision';
      return 'text';
    }
  }

  return 'none';
}

/**
 * Detects whether a prompt is a generic verification request (e.g. "Are you sure? Check again.",
 * "Double-check that.", "Is that correct?") without specific artifact or component entities.
 */
export function isGenericVerification(prompt: string): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  const p = prompt.trim().toLowerCase();

  const genericPatterns = [
    /^(are you sure|are you certain|is that correct|is that right|is that accurate)\??$/i,
    /^(check (it )?again|look (at it )?again|double[- ]check (that|this|it)?|verify (that|this)?|re-?check (that|this|it)?|look closer|check once more)[.?!]?$/i,
    /^(are you sure\??\s*(check (it )?again|double[- ]check|look again)[.?!]?)$/i,
    /^(please )?(check (it )?again|double[- ]check that|verify this|re-?examine that)[.?!]?$/i,
  ];

  if (genericPatterns.some((pattern) => pattern.test(p))) {
    const containsSpecificEntity =
      /\b(r\d+|c\d+|q\d+|u\d+|d\d+|l\d+|schematic|diagram|image|photo|drawing|pcb|waveform)\b/i.test(p);
    return !containsSpecificEntity;
  }

  return false;
}

/**
 * Detects explicit requests to inspect, look at, or examine an artifact, schematic,
 * spatial region, or specific named component.
 */
export function isExplicitVisualInspection(
  lower: string,
  activeArtifactName?: string | null
): boolean {
  const explicitReturnRegex =
    /\b(now look at .+ again|go back to the (schematic|diagram|image)|look at .+ again|check (r\d+|c\d+|q\d+|u\d+|d\d+|the schematic|the diagram|the image|the pcb) again)\b/i;
  const explicitIdentificationRegex =
    /\b(?<!what did you\s+)(?:identify (?:only )?(?:the )?(?:component|part|r\d+|c\d+|q\d+|u\d+|d\d+)|what component is (?:marked|labeled)|find (?:r\d+|c\d+|q\d+|u\d+|d\d+)|where is (?:r\d+|c\d+|q\d+|u\d+|d\d+)|inspect (?:r\d+|c\d+|q\d+|u\d+|d\d+))\b/i;
  const explicitSpatialRegex =
    /\b(top[- ]left|top[- ]right|bottom[- ]left|bottom[- ]right|upper[- ]left|upper[- ]right|lower[- ]left|lower[- ]right|upper\s+(?:half|part|corner|side|section)|lower\s+(?:half|part|corner|side|section)|middle|center|left[- ]hand|right[- ]hand|corner)\b.*\b(part|component|resistor|capacitor|transistor|ic|chip|diode|trace|r\d+|c\d+|q\d+|u\d+|d\d+)\b/i;
  const explicitVisualMediaRegex =
    /\b(?:(?:in|on) (?:this|that) (?:image|schematic|diagram|drawing|photo|pcb|board)|(?:look(?: closer| closely)? at|zoom in on|inspect|examine|check|read) (?:this|that|the(?: attached| uploaded| active)?) (?:image|photo|picture|schematic|diagram|board|pcb))\b/i;

  const matchesFilename = activeArtifactName ? matchesArtifactName(lower, activeArtifactName) : false;

  return (
    explicitReturnRegex.test(lower) ||
    explicitIdentificationRegex.test(lower) ||
    explicitSpatialRegex.test(lower) ||
    explicitVisualMediaRegex.test(lower) ||
    matchesFilename
  );
}

/**
 * Detects implicit visual follow-ups that use pronouns or connectivity references
 * targeting an active component or artifact.
 */
export function isImplicitVisualFollowup(lower: string): boolean {
  const pronounDetailRegex =
    /\b(its|it|that|this|the other)\b[\w\s]{0,25}\b(value|rating|tolerance|terminal|terminals|pin|pins|lead|leads|connection|connected|marking|label|text|color|colour|band|bands|package|footprint|polarity)\b/i;
  const locationConnectivityRegex =
    /\b(where does (it|that|the other|pin \d+|terminal \d+) (go|connect|lead)|where is (it|that|the other (end|terminal|pin)) connected|what is connected to (it|that|the other terminal|pin \d+))\b/i;
  const componentAttributeFollowupRegex =
    /\bwhat about (the other terminal|the other pin|the other side|pin \d+|terminal \d+|r\d+|c\d+|l\d+|d\d+|q\d+|u\d+|ic\d+)\b/i;

  return (
    pronounDetailRegex.test(lower) ||
    locationConnectivityRegex.test(lower) ||
    componentAttributeFollowupRegex.test(lower)
  );
}

/**
 * Checks whether a user prompt explicitly names a different unavailable artifact from earlier in the session
 * that does not match the currently active artifact.
 */
export function isReferencingDifferentArtifact(
  lower: string,
  activeArtifactName: string,
  recentMessages?: readonly RoutingMessageLike[],
  sessionArtifacts?: readonly SessionArtifactSummary[]
): boolean {
  if (!activeArtifactName) return false;
  const currentBase = activeArtifactName.replace(/\.[^.]+$/, '').toLowerCase();

  if (sessionArtifacts && sessionArtifacts.length > 0) {
    const exactMatches = sessionArtifacts.filter((a) => hasExactFilenameMatch(lower, a.name));
    if (exactMatches.length > 0) {
      return exactMatches.some((a) => a.availability !== 'accessible');
    }
    const tokenMatches = sessionArtifacts.filter((a) => hasTokenMatch(lower, a.name));
    if (tokenMatches.length === 1) {
      const matched = tokenMatches[0]!;
      if (matched.name.toLowerCase() !== activeArtifactName.toLowerCase()) {
        return matched.availability !== 'accessible';
      }
    }
  }

  if (recentMessages) {
    for (const msg of recentMessages) {
      const match = msg.content.match(/\b([a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp|gif))\b/i);
      if (match && match[1]) {
        const priorFile = match[1].toLowerCase();
        if (priorFile !== activeArtifactName.toLowerCase()) {
          const accessibleMatch = sessionArtifacts?.some(
            (a) => a.name.toLowerCase() === priorFile && a.availability === 'accessible'
          );
          if (accessibleMatch) continue;
          const priorTokens = getArtifactNameTokens(priorFile);
          for (const token of priorTokens) {
            if (lower.includes(token) && !currentBase.includes(token)) {
              return true;
            }
          }
        }
      }
    }
  }

  return false;
}

export interface ResolvedArtifactSelection {
  readonly accessibleArtifactIds: string[];
  readonly unavailableArtifactNames: string[];
  readonly ambiguous: boolean;
  readonly matchSource: 'exact' | 'token' | 'continuity' | 'active' | 'none';
}

const EXPLICIT_ACTIVE_IMAGE_PATTERN =
  /\b(?:the|this|that)\s+(?:active|current)\s+(?:image|photo|picture|schematic|diagram|board|pcb|artifact)\b/i;

/**
 * Resolves which session artifacts are referenced by exact filename, unambiguous token,
 * prior inspected continuity, or active artifact fallback.
 */
export function resolveReferencedArtifacts(
  prompt: string,
  sessionArtifacts: readonly SessionArtifactSummary[],
  activeArtifactId: string | null,
  recentMessages?: readonly RoutingMessageLike[]
): ResolvedArtifactSelection {
  const lower = prompt.trim().toLowerCase();

  // 1. Exact filename matches always take precedence over shared-token matches
  const exactMatches = sessionArtifacts.filter((artifact) => hasExactFilenameMatch(lower, artifact.name));
  if (exactMatches.length > 0) {
    const countsByName = new Map<string, number>();
    for (const artifact of exactMatches) {
      const key = artifact.name.toLowerCase();
      countsByName.set(key, (countsByName.get(key) ?? 0) + 1);
    }
    const hasDuplicateExactFilename = [...countsByName.values()].some((count) => count > 1);
    if (hasDuplicateExactFilename) {
      return {
        accessibleArtifactIds: [],
        unavailableArtifactNames: [],
        ambiguous: true,
        matchSource: 'none',
      };
    }
    return {
      accessibleArtifactIds: exactMatches
        .filter((a) => a.availability === 'accessible')
        .map((a) => a.id),
      unavailableArtifactNames: exactMatches
        .filter((a) => a.availability !== 'accessible')
        .map((a) => a.name),
      ambiguous: false,
      matchSource: 'exact',
    };
  }

  // 2. Token matches (when no exact filename matched); multiple token matches are ambiguous
  const tokenMatches = sessionArtifacts.filter((artifact) => hasTokenMatch(lower, artifact.name));
  if (tokenMatches.length > 1) {
    return {
      accessibleArtifactIds: [],
      unavailableArtifactNames: [],
      ambiguous: true,
      matchSource: 'none',
    };
  }
  if (tokenMatches.length === 1) {
    const matched = tokenMatches[0]!;
    return {
      accessibleArtifactIds: matched.availability === 'accessible' ? [matched.id] : [],
      unavailableArtifactNames: matched.availability !== 'accessible' ? [matched.name] : [],
      ambiguous: false,
      matchSource: 'token',
    };
  }

  // 3. Preserve actual inspected artifact IDs for subsequent visual follow-ups
  // unless the user explicitly asks for the active/current image.
  if (!EXPLICIT_ACTIVE_IMAGE_PATTERN.test(prompt)) {
    const lastInspectedIds = deriveLastInspectedArtifactIds(recentMessages);
    if (lastInspectedIds.length > 0) {
      const missingIds = lastInspectedIds.filter(
        (id) => !sessionArtifacts.some((a) => a.id === id)
      );
      if (missingIds.length > 0) {
        return {
          accessibleArtifactIds: [],
          unavailableArtifactNames: missingIds,
          ambiguous: false,
          matchSource: 'continuity',
        };
      }
      const matchedFromHistory = lastInspectedIds
        .map((id) => sessionArtifacts.find((a) => a.id === id))
        .filter((a): a is SessionArtifactSummary => Boolean(a));
      if (matchedFromHistory.length > 0) {
        return {
          accessibleArtifactIds: matchedFromHistory
            .filter((a) => a.availability === 'accessible')
            .map((a) => a.id),
          unavailableArtifactNames: matchedFromHistory
            .filter((a) => a.availability !== 'accessible')
            .map((a) => a.name),
          ambiguous: false,
          matchSource: 'continuity',
        };
      }
    }
  }

  // 4. Active artifact fallback
  if (activeArtifactId) {
    const active = sessionArtifacts.find((a) => a.id === activeArtifactId);
    if (active) {
      return {
        accessibleArtifactIds: active.availability === 'accessible' ? [active.id] : [],
        unavailableArtifactNames: active.availability !== 'accessible' ? [active.name] : [],
        ambiguous: false,
        matchSource: 'active',
      };
    }
  }

  return {
    accessibleArtifactIds: [],
    unavailableArtifactNames: [],
    ambiguous: false,
    matchSource: 'none',
  };
}

/**
 * Detects prompts requesting generation/rendering of a new theoretical visual
 * (schematic, chart, waveform, flowchart, calculator) rather than inspection of an existing artifact.
 */
export function isVisualGenerationRequest(prompt: string, activeDutName?: string | null): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  const p = prompt.trim().toLowerCase();
  if (!p) return false;

  const genVerbRegex =
    /\b(show|draw|plot|graph|chart|sketch|render|generate|create|build|make|display|illustrate|visualize|visualise|give\s+me)\b/i;
  const genTargetRegex =
    /\b(circuit\s+diagram|schematic|diagram|graph|plot|chart|frequency\s+response|bode|waveform|block\s+diagram|flowchart|interactive\s+calculator|calculator)\b/i;

  if (!genVerbRegex.test(p) || !genTargetRegex.test(p)) {
    return false;
  }

  const existingArtifactCueRegex =
    /\b(in\s+this\s+(?:image|photo|picture|schematic|diagram|drawing|pcb|figure|file)|on\s+this\s+(?:board|pcb|schematic|diagram|image)|from\s+the\s+(?:attached|uploaded|image|photo)|attached|uploaded|look\s+at|look\s+closer|zoom\s+in|inspect|examine|read\s+the|what\s+does\s+it\s+say|again)\b/i;
  if (existingArtifactCueRegex.test(p)) {
    return false;
  }

  if (activeDutName && matchesArtifactName(p, activeDutName)) {
    return false;
  }

  return true;
}

/**
 * Detects whether a user prompt intends to visually inspect, examine, verify,
 * or ask about physical/visual details, markings, labels, or layout of an active visual artifact.
 */
export function isVisualInspectionIntent(prompt: string, activeDutName?: string | null): boolean {
  if (!prompt || typeof prompt !== 'string') return false;
  const p = prompt.trim().toLowerCase();
  if (!p) return false;

  if (isVisualGenerationRequest(p, activeDutName)) {
    return false;
  }

  const visualArtifactRegex =
    /\b(image|picture|photo|photograph|diagram|schematic|circuit diagram|circuit schematic|circuit drawing|drawing|figure|plot|chart|graph|scope|waveform|pcb|layout|artifact|illustration|snapshot|screenshot|scan)\b/i;
  const spatialRegex =
    /\b(top[- ]left|top[- ]right|bottom[- ]left|bottom[- ]right|upper[- ]left|upper[- ]right|lower[- ]left|lower[- ]right|upper\s+(?:half|part|corner|side|section)|lower\s+(?:half|part|corner|side|section)|middle|center|left[- ]hand|right[- ]hand|corner|at the top|at the bottom|on the left|on the right|in the center|in the middle)\b/i;
  const inspectionVerbRegex =
    /\b(look at|look closer|look closely|zoom in|can you see|do you see|what does it say|read the|read that|inspect|examine|spot|notice|visible|shown in|find the label|find the text|check the image|check the schematic|check the diagram|check the photo|see on|visible in)\b/i;
  const componentDetailRegex =
    /\b(label|labels|labeled|labelled|designation|marking|markings|text|pin|pins|pinout|lead|leads|terminal|terminals|trace|traces|color|colors|colour|colours|band|bands|footprint|package|orientation|arrow|symbol)\b/i;
  const componentNounRegex =
    /\b(part|parts|component|components|resistor|resistors|capacitor|capacitors|inductor|inductors|diode|diodes|transistor|transistors|ic|ics|chip|chips|opamp|op-amp|led|leds|trace|traces|[rcudqj]\d+)\b/i;
  const deicticRefRegex =
    /\b(this|that|these|those|here|there)\b.*\b(part|component|symbol|number|value|connection|wire|junction|element|section|area|detail|ic|chip|resistor|capacitor|inductor|diode|transistor)\b/i;
  const visualIdentificationRegex =
    /\b(what is (this|that|it) (called|labeled|numbered)|which component is|where is the|is that a|is this a|is there a)\b/i;
  const pronounDetailRegex =
    /\b(its|it|that|this|the other)\b[\w\s]{0,25}\b(value|rating|tolerance|terminal|terminals|pin|pins|lead|leads|connection|connected|marking|label|text|color|colour|band|bands|package|footprint|polarity)\b/i;
  const locationConnectivityRegex =
    /\b(where does (it|that|the other|pin \d+|terminal \d+) (go|connect|lead)|where is (it|that|the other (end|terminal|pin)) connected|what is connected to (it|that|the other terminal|pin \d+))\b/i;
  const visualVerificationRegex =
    /\b(check (the )?(image|schematic|diagram|pcb|r\d+|c\d+|q\d+|u\d+|d\d+) again|look closer at (the |it\b|this\b|that\b)|re-?examine (the |it\b|this\b|that\b))\b/i;
  const componentFollowupRegex =
    /\bwhat about (the other terminal|the other pin|the other side|pin \d+|terminal \d+|r\d+|c\d+|l\d+|d\d+|q\d+|u\d+|ic\d+)\b/i;

  const colorBandRegex = /\b(?:color|colour)\b.*\b(?:band|bands)\b/i;

  if (
    visualArtifactRegex.test(p) ||
    inspectionVerbRegex.test(p) ||
    (spatialRegex.test(p) && componentDetailRegex.test(p)) ||
    (componentDetailRegex.test(p) && componentNounRegex.test(p)) ||
    colorBandRegex.test(p) ||
    deicticRefRegex.test(p) ||
    visualIdentificationRegex.test(p) ||
    pronounDetailRegex.test(p) ||
    locationConnectivityRegex.test(p) ||
    visualVerificationRegex.test(p) ||
    componentFollowupRegex.test(p)
  ) {
    return true;
  }

  if (activeDutName && matchesArtifactName(p, activeDutName)) {
    return true;
  }

  return false;
}

/**
 * Detects whether a prompt clearly signals a standalone topic switch or unrelated subject.
 */
export function isTopicSwitch(prompt: string): boolean {
  return typeof prompt === 'string' && isExplicitTopicSwitch(prompt);
}

/**
 * Detects queries asking about previously established conversational findings
 * rather than fresh visual inspection.
 */
export function isHistoricalRecallQuery(lower: string): boolean {
  const recallPattern =
    /\b(what (value|component|part|number|reading|result) did you (identify|find|calculate|say|mention|state)|what did you (identify|find|say|state|conclude|calculate|determine)|what was the (value|result|conclusion|reading|answer) you (found|identified|gave|calculated)|(summarize|recap|repeat|list) what you (found|identified|calculated|said)|what did you previously (find|identify|say|state|conclude)|earlier you (?:said|found|identified|mentioned)|in your (?:previous|earlier) (?:answer|reply|response)|remind me what you (?:found|saw|identified|said))\b/i;
  return recallPattern.test(lower);
}

/**
 * Determines whether a calculation query depends on supplied attachment, circuit, or component context
 * rather than being a self-contained calculation.
 */
export function isContextDependentCalculation(
  message: string,
  options: {
    readonly hasAttachmentContext?: boolean;
    readonly hasHistoryContext?: boolean;
    readonly hasEvidenceContext?: boolean;
  } = {}
): boolean {
  if (hasCircuitContextReference(message)) {
    return true;
  }
  if (!isVisualGenerationRequest(message) && ATTACHMENT_REFERENCE_PATTERN.test(message)) {
    return true;
  }
  if (
    (options.hasAttachmentContext || options.hasHistoryContext || options.hasEvidenceContext) &&
    COMPONENT_DESIGNATOR_PATTERN.test(message)
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministically resolves the routing decision (modality, relationship, artifact requirement, reason)
 * following ARC's strict precedence ladder.
 */
export function resolveRoutingDecision(
  prompt: string,
  options: RoutingContextOptions = {}
): RoutingDecision {
  const p = (prompt || '').trim();
  const lower = p.toLowerCase();
  const {
    hasNewAttachment = false,
    hasActiveArtifact = false,
    activeArtifactName = null,
    activeArtifact = null,
    sessionArtifacts = [],
    recentMessages = [],
  } = options;

  // 1. New Attachment (highest precedence)
  if (hasNewAttachment) {
    return {
      modality: 'vision',
      relationship: 'new_attachment',
      requiresArtifact: true,
      reason: p
        ? 'New image attachment provided with prompt'
        : 'New image attachment provided (default visual inspection)',
    };
  }

  const focus = deriveConversationalFocus(recentMessages);
  const referenced = resolveReferencedArtifacts(
    p, sessionArtifacts, activeArtifact?.id ?? null, options.preferActiveArtifact ? undefined : recentMessages
  );

  // 2. Ambiguous attachment reference must not trigger unintended image transmission
  if (referenced.ambiguous) {
    return {
      modality: 'text',
      relationship: 'standalone_text',
      requiresArtifact: false,
      reason: 'Ambiguous attachment reference; clarification needed before selecting an image',
    };
  }

  // 3. Explicit unavailable/mismatched artifact checks
  const explicitlyNamedUnavailable =
    (referenced.matchSource === 'exact' || referenced.matchSource === 'token') &&
    referenced.unavailableArtifactNames.length > 0;
  if (
    explicitlyNamedUnavailable ||
    (activeArtifactName &&
      isReferencingDifferentArtifact(lower, activeArtifactName, recentMessages, sessionArtifacts))
  ) {
    return {
      modality: 'text',
      relationship: 'unavailable_artifact',
      requiresArtifact: false,
      reason: 'Referenced artifact is unavailable or not accessible in the workbench',
    };
  }

  const exactNamedAccessible =
    referenced.matchSource === 'exact' && referenced.accessibleArtifactIds.length > 0;
  const tokenNamedAccessible =
    referenced.matchSource === 'token' && referenced.accessibleArtifactIds.length > 0;
  const continuityAccessible =
    referenced.matchSource === 'continuity' && referenced.accessibleArtifactIds.length > 0;
  const effectiveActiveArtifact =
    hasActiveArtifact || exactNamedAccessible || tokenNamedAccessible || continuityAccessible;

  const isExplicitVisual =
    isExplicitVisualInspection(lower, null) ||
    exactNamedAccessible ||
    (effectiveActiveArtifact &&
      !isHistoricalRecallQuery(lower) &&
      isContextDependentCalculation(p, { hasAttachmentContext: true }));
  const isTokenVisual =
    tokenNamedAccessible ||
    (Boolean(activeArtifactName) && hasTokenMatch(lower, activeArtifactName!));
  const isImplicitVisual =
    isImplicitVisualFollowup(lower) ||
    (focus === 'vision' && /^what about the other one[?!.]*$/i.test(p));
  const hasPriorArtifactInSession =
    focus === 'vision' ||
    Boolean(options.hasUnavailableArtifacts) ||
    (activeArtifact !== null && activeArtifact !== undefined && activeArtifact.availability !== 'accessible') ||
    referenced.unavailableArtifactNames.length > 0 ||
    recentMessages.some(
      (m) =>
        m.metadata?.routing?.modality === 'vision' ||
        m.metadata?.routing?.requires_artifact === true ||
        /\b[a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp|gif)\b/i.test(m.content) ||
        /^\((?:Attached|Analysis artifact)/i.test(m.content.trim())
    );

  // 4. Explicit fresh inspection takes precedence over topic-switch, historical recall, and generic theory cues
  if (isExplicitVisual && !isVisualGenerationRequest(p, activeArtifactName)) {
    if (effectiveActiveArtifact) {
      return {
        modality: 'vision',
        relationship: 'explicit_visual',
        requiresArtifact: true,
        reason: 'Explicit visual artifact reference or spatial query',
      };
    }
    if (hasPriorArtifactInSession) {
      return {
        modality: 'text',
        relationship: 'unavailable_artifact',
        requiresArtifact: false,
        reason: 'Fresh visual inspection requested but artifact is not active or available',
      };
    }
  }

  // 5. Explicit Topic Switch
  if (isTopicSwitch(p)) {
    return {
      modality: 'text',
      relationship: 'topic_switch',
      requiresArtifact: false,
      reason: 'Explicit topic switch detected; isolating from prior visual context',
    };
  }

  // 6. Conversational Memory / Established-Information Recall
  if (isHistoricalRecallQuery(lower)) {
    return {
      modality: 'text',
      relationship: 'conceptual_text',
      requiresArtifact: false,
      reason: 'Query asks about previously established conversational findings rather than fresh artifact inspection',
    };
  }

  // 7. Standalone pure mathematical calculations
  if (/^(?:calculate|compute|solve|what is|evaluate)?\s*[\d\s+\-*/×÷()=.,^%]+$/i.test(p)) {
    return {
      modality: 'text',
      relationship: 'standalone_text',
      requiresArtifact: false,
      reason: 'Standalone mathematical calculation answered via direct reasoning',
    };
  }

  // 8. Artifact Availability Gate
  if (!effectiveActiveArtifact) {
    if (
      hasPriorArtifactInSession &&
      !isVisualGenerationRequest(p, activeArtifactName) &&
      ((isImplicitVisual && focus === 'vision') || isVisualInspectionIntent(p, activeArtifactName))
    ) {
      return {
        modality: 'text',
        relationship: 'unavailable_artifact',
        requiresArtifact: false,
        reason: 'Fresh visual inspection requested but artifact is not active or available',
      };
    }

    return {
      modality: 'text',
      relationship: 'standalone_text',
      requiresArtifact: false,
      reason: 'No active visual artifact available for inspection',
    };
  }

  // 9. Conceptual, Theoretical, or General Definition Text Query
  const generalDefinitionRegex =
    /^(what is|what are|define|explain the concept of)\s+(a|an|the)?\s*(?!it\b|its\b|this\b|that\b)[a-z0-9-\s]+(?<!value|rating|pin|terminal|connection|label)\??$/i;
  if (generalDefinitionRegex.test(lower) && !COMPONENT_DESIGNATOR_PATTERN.test(lower)) {
    return {
      modality: 'text',
      relationship: 'standalone_text',
      requiresArtifact: false,
      reason: 'General definition query answered via academic knowledge',
    };
  }

  const theoreticalExplanationRegex =
    /\b(why is|why do|why does|how does .+ work|working principle|operating principle|formula for|derive the|derivation of|explain the theory|theoretical background|purpose of|function of|advantages of|disadvantages of|physics behind)\b/i;
  const inspectionVerbCheck =
    /\b(look at|look closer|zoom in|read the label|check the (schematic|diagram|image|photo)|what is its value|where does it connect|what does the label say)\b/i;
  if (theoreticalExplanationRegex.test(lower) && !inspectionVerbCheck.test(lower)) {
    return {
      modality: 'text',
      relationship: 'conceptual_text',
      requiresArtifact: false,
      reason: 'Conceptual or theoretical explanation answered via academic reasoning',
    };
  }

  // 10. Filename token match (after general theory/definition checks)
  if (isTokenVisual) {
    return {
      modality: 'vision',
      relationship: 'explicit_visual',
      requiresArtifact: true,
      reason: 'Prompt references active artifact by name token',
    };
  }

  // 11. Generic Re-Verification & Disambiguation
  if (isGenericVerification(lower)) {
    if (focus === 'text') {
      return {
        modality: 'text',
        relationship: 'conceptual_text',
        requiresArtifact: false,
        reason: 'Generic verification refers to immediately preceding text reasoning claim',
      };
    }
    if (focus === 'vision') {
      if (referenced.unavailableArtifactNames.length > 0 && referenced.accessibleArtifactIds.length === 0) {
        return {
          modality: 'text',
          relationship: 'unavailable_artifact',
          requiresArtifact: false,
          reason: 'Previously inspected artifact is no longer available',
        };
      }
      return {
        modality: 'vision',
        relationship: 'contextual_visual_followup',
        requiresArtifact: true,
        reason: 'Generic verification refers to immediately preceding visual inspection claim',
      };
    }
    return {
      modality: 'text',
      relationship: 'conceptual_text',
      requiresArtifact: false,
      reason: 'Generic verification handled via text reasoning',
    };
  }

  // 11. Implicit Contextual Visual Follow-Up
  if (isImplicitVisual) {
    const physicalVisualDetailRegex = /\b(terminal|terminals|pin|pins|lead|leads|color band|colour band|trace|traces|marking|label)\b/i;
    if (focus === 'text' && !physicalVisualDetailRegex.test(lower)) {
      return {
        modality: 'text',
        relationship: 'conceptual_text',
        requiresArtifact: false,
        reason: 'Contextual follow-up relates to preceding text reasoning focus',
      };
    }
    if (referenced.unavailableArtifactNames.length > 0 && referenced.accessibleArtifactIds.length === 0) {
      return {
        modality: 'text',
        relationship: 'unavailable_artifact',
        requiresArtifact: false,
        reason: 'Previously inspected artifact is no longer available',
      };
    }
    if (
      focus === 'vision' ||
      physicalVisualDetailRegex.test(lower) ||
      /\b(resistor|capacitor|diode|transistor)\b/i.test(lower)
    ) {
      return {
        modality: 'vision',
        relationship: 'contextual_visual_followup',
        requiresArtifact: true,
        reason: 'Contextual follow-up requires visual inspection of active artifact',
      };
    }

    return {
      modality: 'vision',
      relationship: 'contextual_visual_followup',
      requiresArtifact: true,
      reason: 'Contextual follow-up requires visual inspection of active artifact',
    };
  }

  // 12. Standalone Text / Independent Question or Calculation
  return {
    modality: 'text',
    relationship: 'standalone_text',
    requiresArtifact: false,
    reason: 'Standalone text query with no artifact inspection required',
  };
}
