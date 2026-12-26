import type { ResponseDepth } from './contracts.js';

const GREETING = /^(?:hi|hello|hey|good (?:morning|afternoon|evening)|yo|hola)(?:[ ,]+arc)?$/i;
const ACKNOWLEDGMENT = /^(?:(?:ok(?:ay)?|yes|yeah|yep|sure|right|cool|great|nice|perfect|got it|i (?:get it|understand)|(?:that )?makes sense|understood)(?:[ ,.!]+(?:thanks|thank you))?|(?:thanks|thank you)(?: (?:arc|a lot|so much|for (?:that|the explanation|your help))|[ ,.!]+(?:got it|(?:that )?makes sense))?)$/i;
const CASUAL = /^(?:(?:hi|hello|hey)(?:[ ,]+arc)?[ ,.!]+)?(?:how(?:'s| is) it going|how are you(?: doing)?(?: today)?|how(?:'s| is) your day(?: going)?|what(?:'s| is) up|good to (?:see|hear from) you|nice to meet you|i(?:'m| am) (?:doing (?:well|fine|okay|great)|having a (?:good|great|rough|busy) day|tired)|i had a (?:good|great|rough|busy) day|see you(?: later)?|good ?bye|bye|good night|have a (?:nice|good|great) day)$/i;

function normalizeApostrophes(text: string): string {
  return text.replace(/[’‘]/g, "'");
}

export function socialTurnKind(message: string): 'greeting' | 'acknowledgment' | 'casual' | undefined {
  const text = normalizeApostrophes(message.trim().replace(/[.!?,]+$/, '').replace(/\s+/g, ' '));
  if (GREETING.test(text)) return 'greeting';
  if (ACKNOWLEDGMENT.test(text)) return 'acknowledgment';
  if (CASUAL.test(text)) return 'casual';
}

export function isExplicitTopicSwitch(message: string): boolean {
  const text = message.trim();
  const aside = text.match(/^by the way[,:\s]+(.+)/i)?.[1];
  return Boolean(aside && !isDependentFollowup(aside)) ||
    /^(?:unrelated(?: question)?|different (?:topic|question)|new topic|switching topics|changing subject|on another note|separate question)(?:\s*[:,.!]|\s+\S)/i.test(text) ||
    /^(?:what is the capital of|who (?:was|is|wrote|invented|discovered)|translate|write a (?:python|javascript|typescript|c\+\+|java|rust|go|sql) (?:script|program|function|class|query)|solve the integral of|calculate the derivative of|what is the limit of|explain the causes of|what caused the|summary of the book|synopsis of)\b/i.test(text);
}

export function sliceHistoryAtTopicBoundary<T extends { readonly role: string; readonly content: string }>(
  history: readonly T[]
): T[] {
  const boundary = history.findLastIndex(
    (turn) => turn.role === 'user' && isExplicitTopicSwitch(turn.content)
  );
  return history.slice(Math.max(0, boundary));
}

export function isRecheck(message: string): boolean {
  return /\b(?:recheck|double[-\s]*check|verify\s+again|doesn['’]t\s+look\s+right|wrong\s+step|check\s+step|are\s+you\s+sure|(?:is|was)\s+(?:that|this|it)\s+(?:right|correct))\b/i.test(message);
}

export function isUserCorrection(message: string): boolean {
  const text = normalizeApostrophes(message.trim());
  return /^(?:(?:actually|sorry|wait|my bad|oops|no)[,.:!\s]+(?:i\s+(?:meant|said|used|wrote)|it\s+(?:is|was|should\s+be)|that(?:'s| is)\s+(?:wrong|incorrect)|[a-z0-9_]+\s+(?:is|was|=))|actually\b|i\s+(?:meant|said|used|wrote)\b|correction\s*[:,]|no\s*[,.:]|not\s+\d+(?:\.\d+)?\s*[a-zA-ZΩΩµμ]*\s*[,;]\s*(?:use|it(?:'s| is)|make it)\b|you\s+used\b.*\bshould\s+be\b|that(?:'s| is)\s+(?:wrong|incorrect))/i.test(
    text
  );
}

export function hasCircuitContextReference(message: string): boolean {
  return /\b(?:(?:that|this|the\s+same)\s+(?:filter|circuit|resistor|capacitor|inductor|diode|transistor|op-?amp|amplifier|divider|supply|source|setup|example|step|value|result)|(?:above|from\s+earlier|from\s+before)|same\s+(?:circuit|supply|source|resistor|divider|setup))\b/i.test(
    message
  );
}

const SHORT_FOLLOWUP_REQUEST = /^(?:why|how so|continue|go on|(?:can you )?elaborate|(?:tell|explain) (?:me )?more)[?!.\s]*$/i;
const PLURAL_FOLLOWUP_QUESTION = /^(?:what\s+(?:is|are)\s+the\s+differences?\s+between\s+(?:them|the two)|how\s+(?:do|did)\s+(?:they|the two)\s+(?:work|operate|differ|compare))[?!.\s]*$/i;
const EXPLICIT_REFERENT = /\b(?:why (?:is|does|did) (?:that|it)|how (?:does|did) (?:that|this|it) (?:happen|work)|(?:calculate|compute|evaluate)\s+it\b|(?:its|their)\s+(?:cutoff|value|gain|current|voltage|resistance|impedance|phase|frequency|power|role|purpose|limit)\b|the (?:previous|earlier|same) (?:step|example|result|circuit|setup)|step\s*\d+|(?:you|we) (?:said|used|assumed|calculated))\b/i;
const REVISION_REQUEST = /\b(?:(?:explain|show|say|repeat|rephrase|summari[sz]e|clarify|compare|make|simplify|break) (?:it|that|this|them|the (?:answer|explanation))\b(?!\s+(?:circuit|filter|topic|concept)\b)|(?:explain|say) again\b|(?:in|using) simpler (?:terms|words)\b|^(?:explain|say|rephrase|simplify)\s+(?:in|using|like|for)\b)/i;

const TEACHING_CONTINUATION_REQUEST =
  /^(?:what(?:'s| is)\s+(?:the\s+)?next(?:\s+step)?|next\s+step|what\s+should\s+(?:i|we)\s+do\s+next)[?.!\s]*$|\b(?:lost\s+me|don['’]t\s+(?:get|understand)\s+(?:that|this|it))\b/i;

export function hasUnresolvedReferent(message: string): boolean {
  const text = normalizeApostrophes(message.trim()).replace(/^(?:and|also|so|now|then)[,\s]+/i, '');
  return SHORT_FOLLOWUP_REQUEST.test(text) || PLURAL_FOLLOWUP_QUESTION.test(text) ||
    EXPLICIT_REFERENT.test(text) || REVISION_REQUEST.test(text) || hasCircuitContextReference(text) ||
    TEACHING_CONTINUATION_REQUEST.test(text);
}

export function isDependentFollowup(message: string): boolean {
  const text = normalizeApostrophes(message.trim()).replace(/^(?:and|also|so|now|then)[,\s]+/i, '');
  const conditionalFollowup = /\b(?:what (?:about|if)|how about\b)/i;
  const extension = /\b(?:give (?:me )?(?:another |an )example|(?:explain|show|give(?: me)?) (?:the |a )?practical application)[?.!\s]*$/i;
  return hasUnresolvedReferent(text) || conditionalFollowup.test(text) ||
    extension.test(text) || isUserCorrection(text) || isRecheck(text);
}

const NON_SUBJECT_WORDS = new Set(
  (
    'a about actually again also amplifier an analogy and answer are as at be beginner beginners break brief briefly but by calculate calculation can clarify clear clearly compare concept concise concisely could current define describe design detail detailed details determine difference do does don down t each easier easy elaborate eli5 english equation explain explanation find for formula from gain give go happen help high how i ideal in input intuition intuitive is it its just keep know language like long low make mean me method methods more my new no not now of on or output parallel plain please power put real rephrase repeat restate rigorous say series short shorter show signal simple simpler simplify slowly so some source step steps summarize summary system tell terms than that the them then there these they thing this those through to total understand unit units use using value values very voltage walk want was way we were what when where which while who why will with without word words work works would you your'
  ).split(' ')
);

export function extractSubjectTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 2 && !NON_SUBJECT_WORDS.has(token))
  );
}

export function requestedResponseDepth(message: string): Exclude<ResponseDepth, 'auto'> | undefined {
  const normalized = normalizeApostrophes(message);
  // Treat “not a short answer” and similar direct negations as excluded cues.
  const depthCue = /\b(?:(?<negated>not|no|don't|do not|never)\s+(?:(?:a|an|the)\s+)?)?(?:(?<concise>briefly|concisely|(?:one|1)[ -]sentence|short (?:answer|version|explanation)|keep it (?:short|brief)|make it shorter|just the (?:answer|result))|deriv(?:e|ation)|exam[- ]ready|step by step|step-by-step|in (?:more )?detail|detailed (?:answer|explanation|walkthrough)|full (?:explanation|derivation)|elaborate|(?:explain|tell me) more|go deeper|take your time)\b/gi;
  let wantsDetail = false;
  for (const { groups } of normalized.matchAll(depthCue)) {
    if (groups?.negated) continue;
    if (groups?.concise) return 'concise';
    wantsDetail = true;
  }
  return wantsDetail ? 'detailed' : undefined;
}

export function hasClauseNegationBefore(text: string, matchIndex: number): boolean {
  const prefix = text.slice(0, matchIndex);
  const lastBoundary = Math.max(
    prefix.lastIndexOf('.'),
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('!'),
    prefix.lastIndexOf('?'),
    prefix.lastIndexOf(','),
    prefix.lastIndexOf('\n')
  );
  const clausePrefix = prefix.slice(lastBoundary + 1);
  return /\b(?:not|no|never|don't|do not|cannot|can't|avoid|stop|without)\b/i.test(clausePrefix);
}

export function requestsPlainLanguage(message: string): boolean {
  const normalized = normalizeApostrophes(message);
  const plainCue =
    /\b(?:make (?:it|this|that) simpler|simplif(?:y|ied)(?:\s+(?:it|this|that|(?:the|your)\s+(?:answer|explanation)))?(?=\s*(?:please|for\s+(?:me|a\s+beginner)|[,.;!?]|$))|(?:in|using)\s+simple(?:r)?\s+(?:words|terms|language)|use\s+simple(?:r)?\s+(?:words|terms|language)|plain\s+(?:english|language)|explain\s+like\s+(?:i(?:'m| am)\s+)?(?:a\s+)?(?:beginner|5|five)|eli5|for\s+(?:a\s+)?beginner)\b/gi;
  let matched = false;
  for (const match of normalized.matchAll(plainCue)) {
    if (hasClauseNegationBefore(normalized, match.index ?? 0)) return false;
    matched = true;
  }
  return matched;
}

