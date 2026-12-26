import type { PresentationPreference, ResponseDepth } from '../../../shared/contracts.js';
import { executeComputation } from './engine.js';
import {
  extractNaturalLanguageInputs,
  requestsInvertingVoltageGain,
  type CanonicalVarLabel,
  type ExtractedQuantityEntry,
} from './nlExtractor.js';
import type { ComputationResult, PhysicalDimension, ScientificQuantity } from './types.js';
import {
  areQuantitiesEquivalent,
  convertQuantity,
  formatQuantity,
  normalizeScientificUnitGlyphs,
  parseQuantity,
} from './units.js';

export type CalculationRouteDecision =
  | {
      readonly kind: 'none';
      readonly reason: 'not_a_calculation' | 'unsupported_engineering_problem';
    }
  | {
      readonly kind: 'clarification';
      readonly reason:
        | 'missing_input'
        | 'ambiguous_unit'
        | 'invalid_quantity'
        | 'ambiguous_topology'
        | 'conflicting_inputs'
        | 'inapplicable_domain'
        | 'label_dimension_mismatch';
      readonly message: string;
      readonly formulaId?: string;
    }
  | {
      readonly kind: 'direct_answer';
      readonly results: readonly ComputationResult[];
      readonly answer: string;
    }
  | {
      readonly kind: 'ai_assisted';
      readonly results: readonly ComputationResult[];
      readonly serverEvidenceText: string;
    };

export interface RouteCalculationOptions {
  readonly depth?: ResponseDepth;
  readonly presentation?: PresentationPreference;
}

type TargetUnknown =
  | 'current'
  | 'voltage'
  | 'resistance'
  | 'power'
  | 'series_resistance'
  | 'parallel_resistance'
  | 'equivalent_resistance'
  | 'divider_vout'
  | 'rc_time_constant'
  | 'rc_cutoff'
  | 'inverting_gain';

const GREETING_PATTERN =
  /^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|yo|hola)[!.,\s]*$/i;

const EXPLICIT_CALC_VERB_PATTERN =
  /\b(?:calculate|compute|find|determine|solve(?:\s+for)?|evaluate|dissipates?|produces?)\b/i;

const INTERROGATIVE_CALC_PATTERN = /\b(?:what\s+is\s+the|what's\s+the|how\s+much|how\s+many)\b/i;

const LOADED_DIVIDER_PATTERN =
  /\bloaded\b|\bload\s+resistor\b|\br_?load\b|\bwith\s+(?:a\s+)?[\d.]+\s*[A-Za-zΩµμ]*\s*load\b|\bdriving\s+(?:a\s+)?[\d.]+\s*[A-Za-zΩµμ]*\s*load\b|\bload\s+(?:of|connected|attached)\b/i;

const NONIDEAL_OPAMP_PATTERN =
  /\bnon[-\s]?ideal\b|\bfinite\s+(?:open[-\s]?loop\s+)?gain\b|\ba_?ol\b|\bsaturat(?:ed|ion|es|ing)\b|\bsupply\s+rails?\b|\brails?\s*(?:are|=|of|±|\+-)\b|\bslew[-\s]?rate\b|\binput\s+offset\b|\bgain[-\s]?bandwidth\b|\bgbw\b|\bnon[-\s]?inverting\b/i;

const UNSUPPORTED_DOMAIN_PATTERN =
  /\b(?:rlc|r-l-c|rl\s+circuit|lc\s+circuit|inductor|inductance|impedance|reactance|phasor|resonant|resonance|thevenin|norton|bjt|mosfet|diode|transistor|transformer|complex\s+power|reactive\s+power|apparent\s+power|power\s+factor|color\s+code|temperature\s+coefficient|thermal\s+drift)\b/i;

const SWITCH_OPEN_OR_OFF_PATTERN =
  /\b(?:open[-\s]+switch(?:es)?|switch(?:es)?\s+(?:(?:is|are|was|were|remains?|stays?|kept|held|still|left|turned|switched)\s+)*(?:open|off|disconnected)|switch(?:es)?\s+(?:(?:is|are|was|were|remains?|stays?|still)\s+)?not\s+(?:closed|connected|on)|disconnected\s+switch(?:es)?|open[-\s]+circuit(?:s|ed)?)\b/gi;

const SHORTED_TOPOLOGY_PATTERN =
  /\b(?:shorted|short[-\s]+circuit(?:ed|s)?|short\s+to\s+(?:ground|gnd|rail|supply)|bypassed)\b/gi;

const NEGATION_BEFORE_CONDITION_PATTERN =
  /(?:\b(?:not|no|without|never|isn't|aren't|is\s+not|are\s+not|neither)|[(,\s]\s*not)\s*$/i;

function hasUnnegatedPatternMatch(text: string, regex: RegExp): boolean {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    const prefix = text.slice(Math.max(0, start - 28), start);
    if (!NEGATION_BEFORE_CONDITION_PATTERN.test(prefix)) {
      return true;
    }
  }
  return false;
}

function hasUnsupportedCircuitTopologyCondition(text: string): boolean {
  return (
    hasUnnegatedPatternMatch(text, SWITCH_OPEN_OR_OFF_PATTERN) ||
    hasUnnegatedPatternMatch(text, SHORTED_TOPOLOGY_PATTERN)
  );
}

const UNSUPPORTED_RELATIONSHIP_PATTERN =
  /\b(?:twice|double|triple|three\s+times|ratio\s+of\s+\d+\s*:\s*\d+|\d+\s*:\s*\d+\s*ratio)\b|\b[RrCcVv][a-z0-9_]*\s*(?:=|is)\s*(?:\d+(?:\.\d+)?\s*\*\s*[RrCcVv][a-z0-9_]*|(?:twice|double|half)\s+(?:of\s+)?[RrCcVv][a-z0-9_]*)\b/i;

const BROAD_EXPLANATION_PATTERN =
  /\b(?:why\b|how\s+(?:does|do|it\s+works?|this\s+works?)|explain\b|describe\b|define\b|physical\s+mechanism|physically|intuition|compare\b|difference\s+between|trade[-\s]?off|advantages?|disadvantages?|loading\s+effect|bandwidth\s+limitation|thermal\s+effect|temperature\s+drift|derive\b|in\s+detail|discuss\b|real[-\s]?world|and\s+what\s+(?:is|are)\b)\b/i;

const SECONDARY_QUESTION_INTENT_PATTERN =
  /\b(?:safe(?:ty)?|hazard(?:ous)?|shock|touch(?:ing)?|dangerous|lethal|wattage\s+rating|power\s+rating|should\s+i\s+(?:use|pick|choose)|recommend(?:ed|ation)?|suitable|adequate|overheat(?:ing)?|burn\s+out|compare\b|comparison|versus|\bvs\.?\b|what\s+happens\b|can\s+(?:it|this)\s+(?:drive|handle|power|safely)|is\s+(?:the|it|this)\s+(?:circuit|resistor|voltage|current|power)\s+(?:safe|enough|too\s+high|too\s+low|excessive|normal|acceptable))\b/i;

const EXPLICIT_CODE_REQUEST_PATTERN =
  /\b(?:write|generate|create|provide|implement|give\s+me)\s+(?:a\s+|an\s+|the\s+)?(?:python|matplotlib|numpy|scipy|matlab|octave|javascript|typescript|html|css|c\+\+|c#|rust|go|java|verilog|vhdl|spice|ltspice|ngspice)\b|\b(?:python|matplotlib|matlab|javascript|html|verilog|vhdl|spice)\s+(?:code|script|program|function|netlist|snippet)\b/i;

const GENERIC_CODE_REQUEST_PATTERN =
  /\b(?:write|generate|create|provide|implement|give\s+me)\s+(?:(?:a|an|the|some)\s+)?(?:source\s+code|code|script|program|netlist|code\s+snippet)\b/i;

type RequestedOutputUnit =
  | { readonly kind: 'canonical_unit'; readonly canonicalSymbol: string }
  | { readonly kind: 'unsupported_representation' };

const REQUESTED_UNIT_PATTERNS: readonly RegExp[] = [
  /\b(?:express(?:\s+(?:it|the\s+(?:result|answer|current|voltage|resistance|power|frequency|time\s+constant|gain)))?|convert(?:\s+(?:it|the\s+result))?|give(?:\s+(?:the\s+)?answer)?|report(?:\s+it)?)\s+(?:in|to|as)\s+([A-Za-zΩΩµμ°%]+(?:\s*-\s*[A-Za-z]+)?)(?=\s*(?:[,.;?!)]|$|\band\b|\bfor\b))/i,
  /\bin\s+(microamps?|milliamps?|nanoamps?|picoamps?|amps?|amperes?|millivolts?|microvolts?|kilovolts?|volts?|kilohms?|kilo-?ohms?|megohms?|mega-?ohms?|milliohms?|ohms?|milliwatts?|microwatts?|kilowatts?|watts?|kilohertz|megahertz|gigahertz|hertz|milliseconds?|microseconds?|nanoseconds?|picoseconds?|µ[AVWΩFs]|μ[AVWΩFs]|m[AVWΩFs]|k[VΩΩWHz]|M[ΩΩHz]|GHz|[TGMkmuµμnpf]?(?:Hz|Ω|Ω|V|A|F|W|s)|dB[mWV]?|decibels?|rms|peak|percent)\b(?=\s*(?:[,.;?!)]|$|\band\b|\bfor\b|\bwhen\b))/i,
];

function extractRequestedOutputUnit(message: string): RequestedOutputUnit | undefined {
  for (const pattern of REQUESTED_UNIT_PATTERNS) {
    const match = message.match(pattern);
    if (!match?.[1]) continue;
    const rawUnit = normalizeScientificUnitGlyphs(match[1].trim());
    if (/^(?:rms|peak|p-p|pp|dB[mWV]?|decibels?|percent|%)$/i.test(rawUnit)) {
      return { kind: 'unsupported_representation' };
    }
    const parsed = parseQuantity(`1 ${rawUnit}`);
    if (!parsed.ok) {
      return { kind: 'unsupported_representation' };
    }
    if (parsed.quantity.dimension === 'dimensionless') {
      continue;
    }
    return {
      kind: 'canonical_unit',
      canonicalSymbol: `${parsed.quantity.prefix}${parsed.quantity.baseUnit}`,
    };
  }
  return undefined;
}

const PASSIVE_DISSIPATION_PATTERN = /\b(?:resistor\s+dissipat|dissipat(?:e|ed|es|ing)\s+(?:by|in)\s+(?:a\s+|the\s+)?resistor|power\s+dissipat)\b/i;

const FORMULA_LATEX: Readonly<Record<string, string>> = {
  elec_ohms_law_current: 'I = \\frac{V}{R}',
  elec_ohms_law_voltage: 'V = I \\cdot R',
  elec_ohms_law_resistance: 'R = \\frac{V}{I}',
  elec_power_resistive_vr: 'P = \\frac{V^2}{R}',
  elec_power_resistive_ir: 'P = I^2 R',
  elec_power_resistive_vi: 'P = V \\cdot I',
  elec_series_resistance: 'R_{eq} = \\sum_{i=1}^{n} R_i',
  elec_parallel_resistance: 'R_{eq} = \\left(\\sum_{i=1}^{n} \\frac{1}{R_i}\\right)^{-1}',
  elec_voltage_divider_unloaded: 'V_{out} = V_{in} \\cdot \\frac{R_2}{R_1 + R_2}',
  elec_rc_time_constant: '\\tau = R \\cdot C',
  elec_rc_cutoff_frequency: 'f_c = \\frac{1}{2\\pi R C}',
  elec_inverting_opamp_gain: 'A_v = -\\frac{R_f}{R_{in}}',
};

function expandRepeatedQuantities(entries: readonly ExtractedQuantityEntry[]): readonly ScientificQuantity[] {
  const expanded: ScientificQuantity[] = [];
  for (const entry of entries) {
    for (let i = 0; i < entry.repeatCount; i++) {
      expanded.push(entry.quantity);
    }
  }
  return expanded;
}

function detectRequestedUnknowns(message: string): Set<TargetUnknown> {
  const unknowns = new Set<TargetUnknown>();
  const lower = message.toLowerCase();

  if (/\b(?:voltage\s+divider|potential\s+divider)\b|\bv_?out\b/.test(lower)) {
    unknowns.add('divider_vout');
  }
  if (requestsInvertingVoltageGain(message)) {
    unknowns.add('inverting_gain');
  }
  if (/\b(?:time\s+constant|tau)\b/.test(lower) || /τ/.test(message)) {
    unknowns.add('rc_time_constant');
  }
  if (/\b(?:cutoff|cut-off|corner|break|-3\s*db|half[-\s]?power)\s+frequency\b|\bf_?c\b/.test(lower)) {
    unknowns.add('rc_cutoff');
  }
  if (/\b(?:equivalent|total|combined)\s+resistance\b|\br_?eq\b/.test(lower)) {
    if (/\bseries\b/.test(lower)) unknowns.add('series_resistance');
    if (/\bparallel\b/.test(lower)) unknowns.add('parallel_resistance');
    if (!/\bseries\b|\bparallel\b/.test(lower)) unknowns.add('equivalent_resistance');
  } else {
    if (/\bseries\b/.test(lower) && /\bresist(?:or|ance)s?\b/.test(lower)) unknowns.add('series_resistance');
    if (/\bparallel\b/.test(lower) && /\bresist(?:or|ance)s?\b/.test(lower)) unknowns.add('parallel_resistance');
  }
  if (
    /\b(?:dissipat(?:e|ed|es|ing|ion)|watt(?:age|s)?)\b/.test(lower) ||
    /\b(?:calculate|compute|find|determine|what\s+is|what's|how\s+much|solve(?:\s+for)?)\b[^.;?\n]*\bpower\b(?!\s+(?:supply|rail|rails|source|rating|factor))\b|\bpower\s+(?:is\s+)?dissipat|\bp\s*=\s*\?/i.test(
      lower
    )
  ) {
    unknowns.add('power');
  }
  if (
    /\b(?:calculate|compute|find|determine|what\s+is|what's|solve(?:\s+for)?)\s+(?:the\s+|an\s+|and\s+)*(?:branch\s+|total\s+|dc\s+)?current\b|\bi\s*=\s*\?/i.test(
      lower
    )
  ) {
    unknowns.add('current');
  }
  if (
    (/\b(?:voltage|voltage\s+drop|potential\s+difference)\b|\bv\s*=\s*\?/i.test(lower)) &&
    !unknowns.has('divider_vout') &&
    !unknowns.has('inverting_gain')
  ) {
    if (
      /\b(?:calculate|compute|find|determine|what\s+is|solve(?:\s+for)?)\s+(?:the\s+)?(?:output\s+)?voltage\b|\bvoltage\s+across\b|\bv\s*=\s*\?/i.test(
        lower
      )
    ) {
      unknowns.add('voltage');
    }
  }
  if (
    /\b(?:calculate|compute|find|determine|what\s+is|solve(?:\s+for)?)\s+(?:the\s+)?resistance\b|\br\s*=\s*\?/i.test(
      lower
    ) &&
    !unknowns.has('series_resistance') &&
    !unknowns.has('parallel_resistance') &&
    !unknowns.has('equivalent_resistance')
  ) {
    unknowns.add('resistance');
  }

  return unknowns;
}

function getByDimension(
  entries: readonly ExtractedQuantityEntry[],
  dimension: PhysicalDimension
): ExtractedQuantityEntry[] {
  return entries.filter((e) => e.quantity.dimension === dimension);
}

function getByLabel(
  entries: readonly ExtractedQuantityEntry[],
  label: CanonicalVarLabel
): ExtractedQuantityEntry | undefined {
  return entries.find((e) => e.label === label);
}

function hasDistinctValues(items: readonly ScientificQuantity[]): boolean {
  if (items.length < 2) return false;
  const first = items[0]!;
  return items.slice(1).some((item) => !areQuantitiesEquivalent(first, item).equivalent);
}

function formatQuantityCompact(q: ScientificQuantity): string {
  return `${q.value}${q.unit ? ` ${q.unit}` : ''}`;
}

function formatSubstitution(result: ComputationResult): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(result.inputs)) {
    if (Array.isArray(val)) {
      const list = val as readonly ScientificQuantity[];
      parts.push(`${key} = [${list.map(formatQuantityCompact).join(', ')}]`);
    } else {
      const q = val as ScientificQuantity;
      parts.push(`${key} = ${formatQuantityCompact(q)}`);
    }
  }
  return parts.join(', ');
}

function buildFormulaSubstitutionStep(
  result: ComputationResult,
  extraEquivalent: string
): string | undefined {
  if (!result.formattedResult) return undefined;
  const scalars = result.inputs;
  const getScalar = (name: string): ScientificQuantity | undefined => {
    const val = scalars[name];
    return val && !Array.isArray(val) ? (val as ScientificQuantity) : undefined;
  };
  const getList = (name: string): readonly ScientificQuantity[] | undefined => {
    const val = scalars[name];
    return Array.isArray(val) ? (val as readonly ScientificQuantity[]) : undefined;
  };

  switch (result.formulaId) {
    case 'elec_ohms_law_current': {
      const v = getScalar('V');
      const r = getScalar('R');
      return v && r
        ? `I = ${formatQuantityCompact(v)} / ${formatQuantityCompact(r)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_ohms_law_voltage': {
      const i = getScalar('I');
      const r = getScalar('R');
      return i && r
        ? `V = ${formatQuantityCompact(i)} · ${formatQuantityCompact(r)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_ohms_law_resistance': {
      const v = getScalar('V');
      const i = getScalar('I');
      return v && i
        ? `R = ${formatQuantityCompact(v)} / ${formatQuantityCompact(i)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_power_resistive_vr': {
      const v = getScalar('V');
      const r = getScalar('R');
      return v && r
        ? `P = (${formatQuantityCompact(v)})² / ${formatQuantityCompact(r)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_power_resistive_ir': {
      const i = getScalar('I');
      const r = getScalar('R');
      return i && r
        ? `P = (${formatQuantityCompact(i)})² · ${formatQuantityCompact(r)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_power_resistive_vi': {
      const v = getScalar('V');
      const i = getScalar('I');
      return v && i
        ? `P = ${formatQuantityCompact(v)} · ${formatQuantityCompact(i)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_series_resistance': {
      const list = getList('resistors');
      return list && list.length >= 2
        ? `R_eq = ${list.map(formatQuantityCompact).join(' + ')} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_parallel_resistance': {
      const list = getList('resistors');
      return list && list.length >= 2
        ? `R_eq = (${list.map((q) => `1 / ${formatQuantityCompact(q)}`).join(' + ')})⁻¹ = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_voltage_divider_unloaded': {
      const vin = getScalar('Vin');
      const r1 = getScalar('R1');
      const r2 = getScalar('R2');
      return vin && r1 && r2
        ? `V_out = ${formatQuantityCompact(vin)} · (${formatQuantityCompact(r2)} / (${formatQuantityCompact(r1)} + ${formatQuantityCompact(r2)})) = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_rc_time_constant': {
      const r = getScalar('R');
      const c = getScalar('C');
      return r && c
        ? `τ = ${formatQuantityCompact(r)} · ${formatQuantityCompact(c)} = ${result.formattedResult}`
        : undefined;
    }
    case 'elec_rc_cutoff_frequency': {
      const r = getScalar('R');
      const c = getScalar('C');
      return r && c
        ? `f_c = 1 / (2π · ${formatQuantityCompact(r)} · ${formatQuantityCompact(c)}) = ${result.formattedResult}${extraEquivalent}`
        : undefined;
    }
    case 'elec_inverting_opamp_gain': {
      const rf = getScalar('Rf');
      const rin = getScalar('Rin');
      return rf && rin
        ? `A_v = -(${formatQuantityCompact(rf)} / ${formatQuantityCompact(rin)}) = ${result.formattedResult}`
        : undefined;
    }
    default:
      return undefined;
  }
}

function formatSingleWorkedCalculation(result: ComputationResult, concise: boolean): string {
  const latex = Object.hasOwn(FORMULA_LATEX, result.formulaId) ? (FORMULA_LATEX[result.formulaId] ?? '') : '';
  const substitution = formatSubstitution(result);

  let extraEquivalent = '';
  if (result.formulaId === 'elec_rc_cutoff_frequency' && result.result) {
    const inHz = convertQuantity(result.result, 'Hz');
    if (inHz.ok && result.result.unit !== 'Hz') {
      const hzRounded = Number(inHz.quantity.value.toPrecision(6));
      extraEquivalent = ` (${hzRounded} Hz)`;
    }
  }

  const substitutionStep = buildFormulaSubstitutionStep(result, extraEquivalent);
  const topologyNote = 'R and C alone define the -3 dB corner frequency; whether frequencies above or below f_c are attenuated depends on low-pass vs. high-pass circuit topology.';
  const assumption = result.appliedAssumptions[0];

  if (concise) {
    return [
      substitutionStep ?? `${result.formulaName ?? result.formulaId}: ${result.formattedResult}${extraEquivalent}`,
      assumption,
      result.formulaId === 'elec_rc_cutoff_frequency' ? topologyNote : undefined,
    ].filter(Boolean).join('\n\n');
  }

  const lines: string[] = [
    `**${result.formulaName ?? result.formulaId}**`,
    ...(latex ? ['', `$$${latex}$$`, ''] : []),
    `- **Given:** ${substitution}`,
    ...(substitutionStep ? [`- **Substitution:** ${substitutionStep}`] : []),
    `- **Result:** **${result.formattedResult}**${extraEquivalent}`,
  ];

  if (assumption) {
    lines.push(`- **Assumptions:** ${assumption}`);
  }
  if (result.formulaId === 'elec_rc_cutoff_frequency') {
    lines.push(`- **Note:** ${topologyNote}`);
  }

  return lines.join('\n');
}

function buildDirectAnswer(results: readonly ComputationResult[], concise: boolean): string {
  return results.map((result) => formatSingleWorkedCalculation(result, concise)).join('\n\n');
}

function buildServerEvidenceText(results: readonly ComputationResult[]): string {
  return results
    .map((res, index) => {
      const inputsSummary = formatSubstitution(res);
      let extraSi = '';
      if (res.result && res.result.unit !== res.result.siUnit && res.result.siUnit) {
        extraSi = ` (${res.result.siValue} ${res.result.siUnit})`;
      }
      return [
        `[Computation ${index + 1}: ${res.formulaName ?? res.formulaId}]`,
        `Inputs (user-supplied): ${inputsSummary}`,
        `Deterministic result: ${res.formattedResult}${extraSi}`,
        `Assumptions: ${res.appliedAssumptions.join(' ')}`,
        `Limitations: ${res.limitations.join(' ')}`,
      ].join('\n');
    })
    .join('\n\n');
}

function finalizeComputationOutcome(
  results: readonly ComputationResult[],
  message: string,
  options: RouteCalculationOptions
): CalculationRouteDecision {
  for (const res of results) {
    if (res.outcome !== 'success') {
      const reason =
        res.outcome === 'ambiguous'
          ? 'ambiguous_unit'
          : res.outcome === 'inapplicable'
            ? 'inapplicable_domain'
            : 'missing_input';
      return {
        kind: 'clarification',
        reason,
        message: res.failure?.message ?? 'Could not evaluate calculation under its domain restrictions.',
        formulaId: res.formulaId,
      };
    }
  }

  let effectiveResults = results;
  let incompatibleOrUnsupportedTargetUnit = false;
  const requestedOutputUnit = extractRequestedOutputUnit(message);

  if (requestedOutputUnit) {
    if (requestedOutputUnit.kind === 'unsupported_representation') {
      incompatibleOrUnsupportedTargetUnit = true;
    } else if (results.length === 1 && results[0]?.result) {
      const converted = convertQuantity(results[0].result, requestedOutputUnit.canonicalSymbol);
      if (converted.ok) {
        effectiveResults = [
          {
            ...results[0],
            result: converted.quantity,
            formattedResult: formatQuantity(converted.quantity),
          },
        ];
      } else {
        incompatibleOrUnsupportedTargetUnit = true;
      }
    }
  }

  const wantsAiExplanation =
    BROAD_EXPLANATION_PATTERN.test(message) ||
    SECONDARY_QUESTION_INTENT_PATTERN.test(message) ||
    incompatibleOrUnsupportedTargetUnit;

  if (wantsAiExplanation) {
    return {
      kind: 'ai_assisted',
      results: effectiveResults,
      serverEvidenceText: buildServerEvidenceText(effectiveResults),
    };
  }

  return {
    kind: 'direct_answer',
    results: effectiveResults,
    answer: buildDirectAnswer(effectiveResults, options.depth === 'concise'),
  };
}

/**
 * Deterministically routes supported natural-language ETC calculation questions
 * while keeping ambiguous, inapplicable, unsupported, and conceptual queries strictly separated.
 */
export function routeScientificCalculation(
  message: string,
  options: RouteCalculationOptions = {}
): CalculationRouteDecision {
  const trimmed = message.trim();
  if (!trimmed || GREETING_PATTERN.test(trimmed)) {
    return { kind: 'none', reason: 'not_a_calculation' };
  }

  const extracted = extractNaturalLanguageInputs(message);
  const unknowns = detectRequestedUnknowns(trimmed);
  const hasExplicitCalcVerb = EXPLICIT_CALC_VERB_PATTERN.test(trimmed);
  const hasCalcVerb = hasExplicitCalcVerb || INTERROGATIVE_CALC_PATTERN.test(trimmed);
  const hasAnyNumericOrVar =
    extracted.quantities.length > 0 ||
    extracted.unitlessParams.length > 0 ||
    extracted.quantityIssues.length > 0 ||
    extracted.unsupportedQuantities.length > 0 ||
    extracted.labelDimensionMismatches.length > 0;
  const hasLabeledVars =
    extracted.quantities.some((q) => q.label !== undefined) ||
    extracted.unitlessParams.length > 0 ||
    extracted.labelDimensionMismatches.length > 0;

  // Conceptual/definition questions without numeric parameters (e.g. "What is the voltage divider?")
  if (!hasAnyNumericOrVar && !hasExplicitCalcVerb) {
    return { kind: 'none', reason: 'not_a_calculation' };
  }

  // Conceptual/general questions without explicit calculation request or parameter assignments
  if (!hasCalcVerb && !hasLabeledVars && unknowns.size === 0) {
    return { kind: 'none', reason: 'not_a_calculation' };
  }

  // If only incidental numbers exist without a calculation verb or target unknown, stay conversational
  if (!hasCalcVerb && unknowns.size === 0 && extracted.quantities.length < 2 && extracted.unitlessParams.length === 0) {
    return { kind: 'none', reason: 'not_a_calculation' };
  }

  // Unsupported circuit conditions, multiplicities, relationships, explicit code requests, or units defer safely
  if (
    EXPLICIT_CODE_REQUEST_PATTERN.test(trimmed) ||
    GENERIC_CODE_REQUEST_PATTERN.test(trimmed) ||
    LOADED_DIVIDER_PATTERN.test(trimmed) ||
    NONIDEAL_OPAMP_PATTERN.test(trimmed) ||
    UNSUPPORTED_DOMAIN_PATTERN.test(trimmed) ||
    hasUnsupportedCircuitTopologyCondition(trimmed) ||
    UNSUPPORTED_RELATIONSHIP_PATTERN.test(trimmed) ||
    extracted.hasUnsupportedMultiplicity ||
    extracted.unsupportedQuantities.length > 0
  ) {
    return { kind: 'none', reason: 'unsupported_engineering_problem' };
  }

  if (extracted.quantityIssues.length > 0) {
    const issue = extracted.quantityIssues[0]!;
    return { kind: 'clarification', reason: 'invalid_quantity', message: issue.reason };
  }

  // Variable label dimension mismatch (e.g. "V = 4 kΩ, R = 12 V") must NEVER rearrange silently
  if (extracted.labelDimensionMismatches.length > 0) {
    const details = extracted.labelDimensionMismatches
      .map((m) => `${m.label} expects ${m.expectedDimension} but received ${m.rawMatch} (${m.actualDimension})`)
      .join('; ');
    return {
      kind: 'clarification',
      reason: 'label_dimension_mismatch',
      message: `Variable label dimension mismatch: ${details}. Provide each labeled parameter with matching physical units.`,
    };
  }

  // Explicit label conflict (e.g. "V = 12 V ... V = 24 V")
  if (extracted.conflictingInputs.length > 0) {
    const first = extracted.conflictingInputs[0]!;
    return {
      kind: 'clarification',
      reason: 'conflicting_inputs',
      message: `Conflicting values provided for ${first.key} (${first.values.join(' vs. ')}). Specify which single value should be used.`,
    };
  }

  // Ambiguous unitless parameters (never guess kΩ/V/A/F)
  if (extracted.unitlessParams.length > 0) {
    const first = extracted.unitlessParams[0]!;
    const labelStr = first.label ? `${first.label} = ${first.rawValue}` : `"${first.rawValue}"`;
    return {
      kind: 'clarification',
      reason: 'ambiguous_unit',
      message: `The ${first.dimensionHint} value ${labelStr} is missing a physical unit. Specify an explicit unit (such as Ω, kΩ, mΩ, V, mA, nF, or µF).`,
    };
  }

  // Multiple independent/chained calculations (other than the paired RC {tau, fc}) defer to contextual AI
  const isDualRcOnly =
    unknowns.size === 2 && unknowns.has('rc_time_constant') && unknowns.has('rc_cutoff');
  if (unknowns.size > 1 && !isDualRcOnly) {
    return { kind: 'none', reason: 'unsupported_engineering_problem' };
  }

  // Resistor roles alone establish neither an amplifier topology nor its output quantity.
  if (!unknowns.has('inverting_gain') && (
    extracted.quantities.some(({ label }) => label === 'Rf' || label === 'Rin') ||
    /\b(?:op[-\s]?amp|amplifier|gain|a_?v)\b/i.test(trimmed)
  )) {
    return { kind: 'none', reason: 'unsupported_engineering_problem' };
  }

  const voltages = getByDimension(extracted.quantities, 'voltage');
  const currents = getByDimension(extracted.quantities, 'current');
  const resistances = getByDimension(extracted.quantities, 'resistance');
  const expandedResistors = expandRepeatedQuantities(resistances);
  const capacitances = getByDimension(extracted.quantities, 'capacitance');
  const hasOtherDimensions = extracted.quantities.length !== voltages.length + currents.length + resistances.length;

  // 1. Unloaded resistive voltage divider
  if (unknowns.has('divider_vout') || (getByLabel(extracted.quantities, 'Vin') && getByLabel(extracted.quantities, 'R1'))) {
    if (currents.length > 0 || capacitances.length > 0) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (/\b(?:across|over)\s+(?:the\s+)?(?:upper|top|r_?1)\b/i.test(trimmed)) {
      return {
        kind: 'clarification',
        reason: 'inapplicable_domain',
        formulaId: 'elec_voltage_divider_unloaded',
        message:
          'The unloaded voltage divider formula computes output voltage V_out across the lower resistor R2 (V_out = V_in · R2 / (R1 + R2)), not across the upper resistor R1.',
      };
    }
    const unexpectedRLabel = resistances.find(
      (entry) => entry.label !== undefined && entry.label !== 'R1' && entry.label !== 'R2'
    );
    if (unexpectedRLabel) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        formulaId: 'elec_voltage_divider_unloaded',
        message: `Unexpected resistor "${unexpectedRLabel.label} = ${unexpectedRLabel.rawMatch}" supplied for a two-resistor unloaded voltage divider; specify only R1 and R2.`,
      };
    }

    const vin = getByLabel(extracted.quantities, 'Vin')?.quantity ?? voltages[0]?.quantity;
    if (!vin) {
      return {
        kind: 'clarification',
        reason: 'missing_input',
        formulaId: 'elec_voltage_divider_unloaded',
        message: 'Provide the input voltage Vin (with units such as V or mV) for the unloaded voltage divider.',
      };
    }
    if (voltages.length > 1 && hasDistinctValues(voltages.map((v) => v.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        formulaId: 'elec_voltage_divider_unloaded',
        message: 'Conflicting input voltage values provided for the voltage divider. Specify a single Vin.',
      };
    }

    const r1Entry = getByLabel(extracted.quantities, 'R1');
    const r2Entry = getByLabel(extracted.quantities, 'R2');

    if (expandedResistors.length > 2 || (r1Entry && r1Entry.repeatCount > 1) || (r2Entry && r2Entry.repeatCount > 1)) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        formulaId: 'elec_voltage_divider_unloaded',
        message: 'Too many resistor values were supplied for a two-resistor unloaded voltage divider; specify only R1 and R2.',
      };
    }

    let r1 = r1Entry?.quantity;
    let r2 = r2Entry?.quantity;
    const remainingUnassignedR = expandRepeatedQuantities(
      resistances.filter((entry) => entry !== r1Entry && entry !== r2Entry)
    );

    if (r1 && !r2) {
      if (remainingUnassignedR.length === 1) {
        r2 = remainingUnassignedR[0];
      } else {
        return {
          kind: 'clarification',
          reason: remainingUnassignedR.length === 0 ? 'missing_input' : 'ambiguous_topology',
          formulaId: 'elec_voltage_divider_unloaded',
          message: 'Specify the lower resistor R2 (with units such as Ω or kΩ) for the unloaded voltage divider.',
        };
      }
    } else if (!r1 && r2) {
      if (remainingUnassignedR.length === 1) {
        r1 = remainingUnassignedR[0];
      } else {
        return {
          kind: 'clarification',
          reason: remainingUnassignedR.length === 0 ? 'missing_input' : 'ambiguous_topology',
          formulaId: 'elec_voltage_divider_unloaded',
          message: 'Specify the upper resistor R1 (with units such as Ω or kΩ) for the unloaded voltage divider.',
        };
      }
    } else if (!r1 && !r2) {
      if (expandedResistors.length === 1 && extracted.hasEqualResistorsHint) {
        r1 = expandedResistors[0];
        r2 = expandedResistors[0];
      } else if (remainingUnassignedR.length === 2) {
        if (!areQuantitiesEquivalent(remainingUnassignedR[0]!, remainingUnassignedR[1]!).equivalent) {
          return {
            kind: 'clarification',
            reason: 'ambiguous_topology',
            formulaId: 'elec_voltage_divider_unloaded',
            message:
              'Specify which resistance is the upper resistor R1 (between Vin and Vout) and which is the lower resistor R2 (between Vout and ground).',
          };
        }
        r1 = remainingUnassignedR[0];
        r2 = remainingUnassignedR[1];
      } else {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_voltage_divider_unloaded',
          message: 'Provide both divider resistances R1 (upper) and R2 (lower) with units (such as Ω or kΩ).',
        };
      }
    }

    const res = executeComputation({
      formulaId: 'elec_voltage_divider_unloaded',
      inputs: { Vin: vin, R1: r1!, R2: r2! },
      sourceText: message,
    });
    return finalizeComputationOutcome([res], trimmed, options);
  }

  // 2. Ideal inverting op-amp voltage gain
  if (unknowns.has('inverting_gain')) {
    if (extracted.quantities.length !== resistances.length) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    const unexpectedRLabel = resistances.find(
      (entry) => entry.label !== undefined && entry.label !== 'Rf' && entry.label !== 'Rin'
    );
    if (unexpectedRLabel || expandedResistors.length > 2) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        formulaId: 'elec_inverting_opamp_gain',
        message: 'Provide only Rf and Rin (two resistors) for the ideal inverting op-amp stage.',
      };
    }

    const rfEntry = getByLabel(extracted.quantities, 'Rf');
    const rinEntry = getByLabel(extracted.quantities, 'Rin');
    let rf = rfEntry?.quantity;
    let rin = rinEntry?.quantity;
    const remainingUnassignedR = expandRepeatedQuantities(
      resistances.filter((entry) => entry !== rfEntry && entry !== rinEntry)
    );

    if (rf && !rin) {
      if (remainingUnassignedR.length === 1) {
        rin = remainingUnassignedR[0];
      } else {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_inverting_opamp_gain',
          message: 'Provide the input resistance Rin (with units) for the inverting op-amp.',
        };
      }
    } else if (!rf && rin) {
      if (remainingUnassignedR.length === 1) {
        rf = remainingUnassignedR[0];
      } else {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_inverting_opamp_gain',
          message: 'Provide the feedback resistance Rf (with units) for the inverting op-amp.',
        };
      }
    } else if (!rf || !rin) {
      if (remainingUnassignedR.length === 2 && areQuantitiesEquivalent(remainingUnassignedR[0]!, remainingUnassignedR[1]!).equivalent) {
        rf = remainingUnassignedR[0];
        rin = remainingUnassignedR[1];
      } else if (remainingUnassignedR.length >= 2) {
        return {
          kind: 'clarification',
          reason: 'ambiguous_topology',
          formulaId: 'elec_inverting_opamp_gain',
          message: 'Specify which resistance is the feedback resistor Rf and which is the input resistor Rin.',
        };
      } else {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_inverting_opamp_gain',
          message: 'Provide both feedback resistance Rf and input resistance Rin (with units) for the inverting op-amp.',
        };
      }
    }

    const res = executeComputation({
      formulaId: 'elec_inverting_opamp_gain',
      inputs: { Rf: rf!, Rin: rin! },
      sourceText: message,
    });
    return finalizeComputationOutcome([res], trimmed, options);
  }

  // 3. First-order RC time constant and/or cutoff frequency
  const wantsRc =
    unknowns.has('rc_time_constant') ||
    unknowns.has('rc_cutoff') ||
    /\brc\b/i.test(trimmed) ||
    (resistances.length > 0 && capacitances.length > 0);

  if (wantsRc) {
    if (voltages.length > 0 || currents.length > 0) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (resistances.length === 0) {
      return {
        kind: 'clarification',
        reason: 'missing_input',
        formulaId: unknowns.has('rc_time_constant') ? 'elec_rc_time_constant' : 'elec_rc_cutoff_frequency',
        message: 'Provide the RC resistance R (with units such as Ω, kΩ, or MΩ).',
      };
    }
    if (capacitances.length === 0) {
      return {
        kind: 'clarification',
        reason: 'missing_input',
        formulaId: unknowns.has('rc_time_constant') ? 'elec_rc_time_constant' : 'elec_rc_cutoff_frequency',
        message: 'Provide the capacitance C (with units such as pF, nF, or µF) to complete the RC calculation.',
      };
    }
    if (expandedResistors.length > 1) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Multiple resistance values provided for the RC network; specify a single R.',
      };
    }
    if (hasDistinctValues(capacitances.map((c) => c.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Conflicting capacitance values provided for the RC network; specify a single C.',
      };
    }

    const r = resistances[0]!.quantity;
    const c = capacitances[0]!.quantity;
    const runs: ComputationResult[] = [];

    if (unknowns.has('rc_time_constant') && unknowns.has('rc_cutoff')) {
      runs.push(
        executeComputation({ formulaId: 'elec_rc_time_constant', inputs: { R: r, C: c }, sourceText: message })
      );
      runs.push(
        executeComputation({ formulaId: 'elec_rc_cutoff_frequency', inputs: { R: r, C: c }, sourceText: message })
      );
    } else if (unknowns.has('rc_time_constant')) {
      runs.push(
        executeComputation({ formulaId: 'elec_rc_time_constant', inputs: { R: r, C: c }, sourceText: message })
      );
    } else if (unknowns.has('rc_cutoff')) {
      runs.push(
        executeComputation({ formulaId: 'elec_rc_cutoff_frequency', inputs: { R: r, C: c }, sourceText: message })
      );
    } else {
      return {
        kind: 'clarification',
        reason: 'ambiguous_topology',
        message:
          'Specify whether you want the RC time constant (τ = R·C), the -3 dB cutoff frequency (f_c = 1 / 2πRC), or both.',
      };
    }

    return finalizeComputationOutcome(runs, trimmed, options);
  }

  // 4. Series and parallel equivalent resistance
  const hasPlusOp = /\d+(?:\.\d+)?\s*[TGMkmuµμnpf]?(?:Ω|ohms?)\s*\+\s*\d+/i.test(trimmed);
  const hasParallelOp = /\|\|/.test(trimmed);

  const wantsSeriesOrParallel =
    unknowns.has('series_resistance') ||
    unknowns.has('parallel_resistance') ||
    unknowns.has('equivalent_resistance') ||
    ((hasPlusOp || hasParallelOp) && voltages.length === 0 && currents.length === 0) ||
    (expandedResistors.length >= 2 && voltages.length === 0 && currents.length === 0);

  if (wantsSeriesOrParallel) {
    if (voltages.length > 0 || currents.length > 0 || capacitances.length > 0) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (expandedResistors.length < 2) {
      return {
        kind: 'clarification',
        reason: 'missing_input',
        message: 'Provide at least two resistance values (with units) to compute equivalent resistance.',
      };
    }

    const isSeries = unknowns.has('series_resistance') || (hasPlusOp && !/\bparallel\b/i.test(trimmed));
    const isParallel = unknowns.has('parallel_resistance') || (hasParallelOp && !/\bseries\b/i.test(trimmed));

    if (isSeries && isParallel) {
      // Mixed series-parallel networks are not in the Phase 2A single-family registry.
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (!isSeries && !isParallel) {
      return {
        kind: 'clarification',
        reason: 'ambiguous_topology',
        message: 'Specify whether the resistors are connected in series or in parallel.',
      };
    }

    const formulaId = isSeries ? 'elec_series_resistance' : 'elec_parallel_resistance';
    const res = executeComputation({
      formulaId,
      inputs: { resistors: expandedResistors },
      sourceText: message,
    });
    return finalizeComputationOutcome([res], trimmed, options);
  }

  const singleResistance = resistances.length === 1 ? resistances[0] : undefined;
  if (singleResistance?.repeatCount === 1 && /^\s+(?:(?:identical|equal|parallel|series)\s+){0,2}resistors\b/i.test(message.slice(singleResistance.span.end))) {
    return {
      kind: 'clarification',
      reason: 'ambiguous_topology',
      message: 'Specify the resistor count and whether the resistors are connected in series or in parallel.',
    };
  }

  // 5. Resistive / electrical power
  if (unknowns.has('power')) {
    if (hasOtherDimensions) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (hasDistinctValues(voltages.map((v) => v.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Conflicting voltage values supplied for power calculation; specify a single voltage.',
      };
    }
    if (hasDistinctValues(currents.map((i) => i.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Conflicting current values supplied for power calculation; specify a single current.',
      };
    }
    if (expandedResistors.length > 1) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Multiple resistance values supplied for power calculation; specify a single R or combine them first.',
      };
    }

    // Overdetermined linear resistive triple (V, I, R): verify mutual Ohm's-law consistency rather than silently dropping I
    if (voltages.length >= 1 && currents.length >= 1 && resistances.length >= 1) {
      const v = voltages[0]!.quantity;
      const i = currents[0]!.quantity;
      const r = resistances[0]!.quantity;
      const expectedVoltage = executeComputation({
        formulaId: 'elec_ohms_law_voltage',
        inputs: { I: i, R: r },
        sourceText: message,
      });
      if (
        expectedVoltage.outcome === 'success' &&
        expectedVoltage.result &&
        !areQuantitiesEquivalent(v, expectedVoltage.result, 1e-3, 1e-18).equivalent
      ) {
        const expectedI = executeComputation({
          formulaId: 'elec_ohms_law_current',
          inputs: { V: v, R: r },
          sourceText: message,
        });
        const pVr = executeComputation({
          formulaId: 'elec_power_resistive_vr',
          inputs: { V: v, R: r },
          sourceText: message,
        });
        const pVi = executeComputation({
          formulaId: 'elec_power_resistive_vi',
          inputs: { V: v, I: i },
          sourceText: message,
        });
        const pIr = executeComputation({
          formulaId: 'elec_power_resistive_ir',
          inputs: { I: i, R: r },
          sourceText: message,
        });
        const impliedCurrentText = expectedI.result ? formatQuantity(expectedI.result) : 'different current';
        return {
          kind: 'clarification',
          reason: 'conflicting_inputs',
          formulaId: 'elec_power_resistive_vr',
          message: `Inconsistent redundant inputs for a linear resistor under Ohm's law: ${formatQuantityCompact(v)} across ${formatQuantityCompact(r)} implies I = ${impliedCurrentText} (V²/R = ${pVr.formattedResult ?? 'N/A'}), which contradicts supplied I = ${formatQuantityCompact(i)} (which yields V·I = ${pVi.formattedResult ?? 'N/A'} and I²·R = ${pIr.formattedResult ?? 'N/A'}). Specify which two consistent quantities apply.`,
        };
      }
    }

    if (voltages.length >= 1 && resistances.length >= 1) {
      const res = executeComputation({
        formulaId: 'elec_power_resistive_vr',
        inputs: { V: voltages[0]!.quantity, R: resistances[0]!.quantity },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }
    if (currents.length >= 1 && resistances.length >= 1) {
      const res = executeComputation({
        formulaId: 'elec_power_resistive_ir',
        inputs: { I: currents[0]!.quantity, R: resistances[0]!.quantity },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }
    if (voltages.length >= 1 && currents.length >= 1) {
      const v = voltages[0]!.quantity;
      const i = currents[0]!.quantity;
      if (PASSIVE_DISSIPATION_PATTERN.test(trimmed) && v.siValue * i.siValue < 0) {
        return {
          kind: 'clarification',
          reason: 'inapplicable_domain',
          formulaId: 'elec_power_resistive_vi',
          message:
            'Opposite voltage and current polarities yield negative terminal power (P = V·I < 0), indicating power delivery rather than passive resistor dissipation.',
        };
      }
      const res = executeComputation({
        formulaId: 'elec_power_resistive_vi',
        inputs: { V: v, I: i },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }

    return {
      kind: 'clarification',
      reason: 'missing_input',
      message: 'Provide two compatible quantities ((V, R), (I, R), or (V, I)) with units to calculate power.',
    };
  }

  // 6. Ohm's law (current, voltage, or resistance)
  // A symbol immediately following the calculation verb can name the unknown.
  // Do not infer a target from two known values or from the pronoun "I".
  const verb = trimmed.match(EXPLICIT_CALC_VERB_PATTERN);
  const symbol = verb && trimmed.slice(verb.index! + verb[0].length).match(/^\s+([IVR])\b/)?.[1];
  const requestedTarget =
    unknowns.has('current') || (!currents.length && (symbol === 'I' || /\bcurrent\b/i.test(trimmed))) ? 'current' :
    unknowns.has('voltage') || (!voltages.length && (symbol === 'V' || /\bvoltage\b/i.test(trimmed))) ? 'voltage' :
    unknowns.has('resistance') || (!resistances.length && (symbol === 'R' || /\bresistance\b/i.test(trimmed))) ? 'resistance' :
    undefined;
  if (requestedTarget) {
    if (hasOtherDimensions) {
      return { kind: 'none', reason: 'unsupported_engineering_problem' };
    }
    if (hasDistinctValues(voltages.map((v) => v.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Conflicting voltage values supplied; specify a single voltage.',
      };
    }
    if (hasDistinctValues(currents.map((i) => i.quantity))) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Conflicting current values supplied; specify a single current.',
      };
    }
    if (expandedResistors.length > 1) {
      return {
        kind: 'clarification',
        reason: 'conflicting_inputs',
        message: 'Multiple resistance values supplied; specify whether they are in series/parallel or specify a single R.',
      };
    }

    // Guard against silently discarding an already-supplied target parameter when contradictory or redundant
    if (voltages.length >= 1 && currents.length >= 1 && resistances.length >= 1) {
      const ohmCheck = executeComputation({
        formulaId: 'elec_ohms_law_voltage',
        inputs: { I: currents[0]!.quantity, R: resistances[0]!.quantity },
        sourceText: message,
      });
      if (
        ohmCheck.outcome === 'success' &&
        ohmCheck.result &&
        !areQuantitiesEquivalent(voltages[0]!.quantity, ohmCheck.result, 1e-3, 1e-18).equivalent
      ) {
        return {
          kind: 'clarification',
          reason: 'conflicting_inputs',
          message: `Supplied values V = ${formatQuantityCompact(voltages[0]!.quantity)}, I = ${formatQuantityCompact(currents[0]!.quantity)}, and R = ${formatQuantityCompact(resistances[0]!.quantity)} contradict Ohm's law (I·R = ${ohmCheck.formattedResult}). Clarify which quantities are known vs. unknown.`,
        };
      }
    }

    if (requestedTarget === 'current') {
      if (voltages.length === 0 || resistances.length === 0) {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_ohms_law_current',
          message: 'Provide both voltage V and resistance R (with units) to calculate current.',
        };
      }
      const res = executeComputation({
        formulaId: 'elec_ohms_law_current',
        inputs: { V: voltages[0]!.quantity, R: resistances[0]!.quantity },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }

    if (requestedTarget === 'voltage') {
      if (currents.length === 0 || resistances.length === 0) {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_ohms_law_voltage',
          message: 'Provide both current I and resistance R (with units) to calculate voltage.',
        };
      }
      const res = executeComputation({
        formulaId: 'elec_ohms_law_voltage',
        inputs: { I: currents[0]!.quantity, R: resistances[0]!.quantity },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }

    if (requestedTarget === 'resistance') {
      if (voltages.length === 0 || currents.length === 0) {
        return {
          kind: 'clarification',
          reason: 'missing_input',
          formulaId: 'elec_ohms_law_resistance',
          message: 'Provide both voltage V and current I (with units) to calculate resistance.',
        };
      }
      const res = executeComputation({
        formulaId: 'elec_ohms_law_resistance',
        inputs: { V: voltages[0]!.quantity, I: currents[0]!.quantity },
        sourceText: message,
      });
      return finalizeComputationOutcome([res], trimmed, options);
    }
  }

  return { kind: 'none', reason: 'not_a_calculation' };
}
