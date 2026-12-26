import type { ComputationResult, PhysicalDimension, ScientificQuantity } from '../computation/types.js';
import { areQuantitiesEquivalent, parseQuantity } from '../computation/units.js';
import type { ExtractedClaim, ParsedClaimValue } from './types.js';

interface TargetPatternSpec {
  readonly formulaId: string;
  readonly expectedDimension: PhysicalDimension;
  readonly labelPattern: RegExp;
  readonly phrasePattern: RegExp;
}

const TARGET_PATTERNS: readonly TargetPatternSpec[] = [
  {
    formulaId: 'elec_ohms_law_current',
    expectedDimension: 'current',
    labelPattern: /(?:^|[\s,(;[ ])(i_?(?:total|dc|out|load|r)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:total\s+|branch\s+|dc\s+|resulting\s+)?current\b(?:\s+(?:flowing|through|is|equals|would\s+be|comes\s+out\s+to|reads|≈|=))?/i,
  },
  {
    formulaId: 'elec_ohms_law_voltage',
    expectedDimension: 'voltage',
    labelPattern: /(?:^|[\s,(;[ ])(v_?(?:total|drop|r|resistor)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\bvoltage(?:\s+drop)?\b|\bpotential\s+difference\b/i,
  },
  {
    formulaId: 'elec_ohms_law_resistance',
    expectedDimension: 'resistance',
    labelPattern: /(?:^|[\s,(;[ ])(r_?(?:total|eff)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\bresistance\b/i,
  },
  {
    formulaId: 'elec_power_resistive_vr',
    expectedDimension: 'power',
    labelPattern: /(?:^|[\s,(;[ ])(p_?(?:diss|dissipated|total|out)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:power(?:\s+dissipat(?:ed|ion))?|dissipated\s+power|wattage)\b/i,
  },
  {
    formulaId: 'elec_power_resistive_ir',
    expectedDimension: 'power',
    labelPattern: /(?:^|[\s,(;[ ])(p_?(?:diss|dissipated|total|out)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:power(?:\s+dissipat(?:ed|ion))?|dissipated\s+power|wattage)\b/i,
  },
  {
    formulaId: 'elec_power_resistive_vi',
    expectedDimension: 'power',
    labelPattern: /(?:^|[\s,(;[ ])(p_?(?:diss|dissipated|total|out)?)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:power(?:\s+dissipat(?:ed|ion))?|dissipated\s+power|wattage)\b/i,
  },
  {
    formulaId: 'elec_series_resistance',
    expectedDimension: 'resistance',
    labelPattern: /(?:^|[\s,(;[ ])(r_?(?:eq|total|tot|eff|series))\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:equivalent|total|combined|series)\s+resistance\b/i,
  },
  {
    formulaId: 'elec_parallel_resistance',
    expectedDimension: 'resistance',
    labelPattern: /(?:^|[\s,(;[ ])(r_?(?:eq|total|tot|eff|parallel))\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:equivalent|total|combined|parallel)\s+resistance\b/i,
  },
  {
    formulaId: 'elec_voltage_divider_unloaded',
    expectedDimension: 'voltage',
    labelPattern: /(?:^|[\s,(;[ ])(v_?(?:out|o|divider))\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:output|divided|divider)\s+voltage\b/i,
  },
  {
    formulaId: 'elec_rc_time_constant',
    expectedDimension: 'time',
    labelPattern: /(?:^|[\s,(;[ ])(τ|tau)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:rc\s+)?time\s+constant\b/i,
  },
  {
    formulaId: 'elec_rc_cutoff_frequency',
    expectedDimension: 'frequency',
    labelPattern: /(?:^|[\s,(;[ ])(f_?(?:c|-?3\s*db|cutoff|corner))\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:cutoff|cut-off|corner|-3\s*db|half[-\s]?power)\s+frequency\b/i,
  },
  {
    formulaId: 'elec_inverting_opamp_gain',
    expectedDimension: 'dimensionless',
    labelPattern: /(?:^|[\s,(;[ ])(a_?v|gain)\s*(?:=|≈|:|\bis\b)\s*$/i,
    phrasePattern: /\b(?:closed[-\s]?loop\s+|inverting\s+)?(?:voltage\s+)?gain\b/i,
  },
];

const TARGET_PATTERN_BY_ID: ReadonlyMap<string, TargetPatternSpec> = new Map(
  TARGET_PATTERNS.map((spec) => [spec.formulaId, spec])
);

const ENGLISH_UNIT_MAP: readonly (readonly [RegExp, string])[] = [
  [/^gigahertz$/i, 'GHz'],
  [/^megahertz$/i, 'MHz'],
  [/^kilohertz$/i, 'kHz'],
  [/^millihertz$/i, 'mHz'],
  [/^gigaohms?$|^gigohms?$/i, 'GΩ'],
  [/^megaohms?$|^megohms?$/i, 'MΩ'],
  [/^kiloohms?$|^kilohms?$/i, 'kΩ'],
  [/^milliohms?$/i, 'mΩ'],
  [/^microohms?$/i, 'µΩ'],
  [/^kohms?$/i, 'kΩ'],
  [/^Mohms?$/, 'MΩ'],
  [/^mohms?$/, 'mΩ'],
  [/^milliamp(?:ere)?s?$/i, 'mA'],
  [/^microamp(?:ere)?s?$/i, 'µA'],
  [/^nanoamp(?:ere)?s?$/i, 'nA'],
  [/^kiloamp(?:ere)?s?$/i, 'kA'],
  [/^millivolts?$/i, 'mV'],
  [/^microvolts?$/i, 'µV'],
  [/^kilovolts?$/i, 'kV'],
  [/^megavolts?$/i, 'MV'],
  [/^milliwatts?$/i, 'mW'],
  [/^microwatts?$/i, 'µW'],
  [/^kilowatts?$/i, 'kW'],
  [/^megawatts?$/i, 'MW'],
  [/^millifarads?$/i, 'mF'],
  [/^microfarads?$/i, 'µF'],
  [/^nanofarads?$/i, 'nF'],
  [/^picofarads?$/i, 'pF'],
  [/^femtofarads?$/i, 'fF'],
  [/^milliseconds?$/i, 'ms'],
  [/^microseconds?$/i, 'µs'],
  [/^nanoseconds?$/i, 'ns'],
  [/^picoseconds?$/i, 'ps'],
];

const QUANTITY_UNIT_PATTERN =
  '(?:[TGMkmuµμnpf]?(?:Hz|Ω|Ω|ohms?|kohms?|Mohms?|mohms?|V|v|A|a|F|W|w|s|volts?|amps?|amperes?|farads?|watts?|hertz|secs?|seconds?)|(?:giga|mega|kilo|milli|micro|nano|pico|femto)-?(?:ohms?|volts?|amp(?:ere)?s?|watts?|farads?|hertz|seconds?)|kilohms?|megohms?)';

const NUMERIC_TOKEN_PATTERN =
  '[+-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?';

const QUANTITY_SCAN_REGEX = new RegExp(
  `(?<![A-Za-z0-9_.,])(${NUMERIC_TOKEN_PATTERN})(?:\\s+|(?=[A-ZΩΩ])|(?=[TGMkmuµμnpf](?:Hz|Ω|Ω|ohms?|V|A|F|W|s)(?![A-Za-zΩΩµμ0-9_])))(${QUANTITY_UNIT_PATTERN})(?![A-Za-zΩΩµμ0-9_])`,
  'g'
);

const DIMENSIONLESS_GAIN_SCAN_REGEX =
  /(?<![A-Za-z0-9_.,#])([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*(?:V\/V|v\/v))?(?![A-Za-zΩΩµμ0-9_°%]|\.\d)/g;

const INPUT_LABEL_PREFIX_REGEX =
  /(?:^|[\s,(;[ ])(v_?in|v_?s|r_?1|r_?2|r_?3|r_?4|r_?f|r_?in|c_?1|c)\s*(?:=|:|\bis\b|\bof\b)\s*$/i;

const EXPLICIT_LHS_VARIABLE_REGEX =
  /(?:^|[\s,(;[| ])([A-Za-zΩΩµμτ]+(?:_?[A-Za-z0-9-]+)*)\s*(?:=|≈|:)\s*$/;

const NEGATION_CONTEXT_REGEX =
  /\b(?:not|rather\s+than|instead\s+of|isn't|is\s+not|are\s+not|aren't|cannot\s+be|can't\s+be|never|unlike|versus|vs\.?|incorrect(?:ly)?(?:\s+as|\s+be)?|wrong(?:ly)?(?:\s+as|\s+be)?|mistakenly|avoid\s+(?:confusing|writing|reporting))\s*(?:about|approximately|around|equal\s+to)?\s*$/i;

const APPROX_MARKER_REGEX = /(?:≈|~|\babout\b|\bapprox(?:imately)?\b|\baround\b|\broughly\b)\s*$/i;

const HYPOTHETICAL_CLAUSE_REGEX =
  /\b(?:for\s+example|for\s+instance|e\.g\.|suppose|hypothetically|what\s+if|in\s+another\s+case|as\s+an\s+example)\b|\bif\s+(?:the\s+|we\s+|you\s+)?[A-Za-z_]{0,16}\s*(?:were|was\s+changed|changed|doubled|halved|increased|decreased|replaced|used\s+instead)\b|\bif\s+(?:the\s+)?[A-Za-z_]+\s+(?:is|were)\s+(?:changed|doubled|halved|increased|decreased|set\s+to)\b/i;

const MAGNITUDE_CONTEXT_REGEX =
  /\|\s*[A-Za-z_]+\s*\|\s*(?:=|≈|\bis\b)?\s*$|\b(?:magnitude|absolute\s+value)\s+(?:of\s+)?(?:the\s+)?(?:gain|voltage|current|[A-Za-z_]+)?\s*(?:=|≈|\bis\b|\bof\b)?\s*$/i;

const RESULT_CUE_REGEX =
  /\b(?:therefore|thus|hence|so|gives?|yields?|produces?|results?\s+in|equals?|becomes?|comes?\s+out\s+to|final\s+(?:answer|result|value)|computed\s+result|output\s+is)\b|(?:=|≈)\s*$/i;

const TARGET_PHRASE_ASSERTION_VERB_REGEX =
  /\b(?:is|are|equals?|becomes?|gives?|yields?|produces?|comes?\s+out\s+to|measures?|reads?|works?\s+out\s+to|occurs?\s+at|lies?\s+at|falls?\s+at|located\s+at)\b|(?:=|≈|:)\s*$/i;

const NEGATED_LIST_CONTINUATION_REGEX =
  /\b(?:not|neither|never|rather\s+than|instead\s+of|avoid\s+confusing)\s+[^.;!?\n]{1,50}\b(?:or|nor|with)\s*(?:about|approx(?:imately)?|around)?\s*$/i;

const INPUT_INTRODUCER_PHRASE_REGEX =
  /\b(?:given|with\s+(?:a|an|the)|across\s+(?:a|an|the)|for\s+(?:a|an|the)|from\s+(?:a|an|the)|using\s+(?:a|an|the)|connected\s+(?:across|to|in)|if\s+[A-Za-z_]+\s*=)\s*(?:[A-Za-z_]+\s*=\s*)?$/i;

const RANGE_BOUND_BEFORE_REGEX =
  /\b(?:from|between|over|spanning|ranging\s+from|sweeping\s+from|sweep\s+from|plot(?:ting)?\s+from|to|and|through)\s*(?:about|approx(?:imately)?|around|[fVIRCPτ]\s*=)?\s*$|[–—-]\s*$/i;

const RANGE_BOUND_AFTER_REGEX =
  /^\s*(?:to|and|through|[–—-])\s*(?:about|approx(?:imately)?|around|[fVIRCPτ]\s*=)?\s*[+-]?\d/i;

const EVALUATION_POINT_BEFORE_REGEX =
  /(?:\b(?:at|below|above|under|over|near|around|beyond|past|approaching|exceeding|within|for\s+(?:a\s+)?(?:frequency|signal|input|test|operating|sweep)|well\s+(?:below|above)|decade[s]?\s+(?:below|above)|much\s+(?:less|greater)\s+than)\s*(?:about|approx(?:imately)?|around|[fVIRCP]\s*=)?\s*$|[<>≪≫≤≥]+\s*$)/i;

const INTERMEDIATE_CUE_REGEX =
  /\b(?:subtotal|intermediate\s+(?:step|value|resistance|result)|first\s+(?:combining|pair|step))\b/i;

const UNITLESS_TARGET_ASSIGNMENT_REGEX =
  /(?:^|[\s,(;[ ])(i_?(?:total|dc|out|load|r)?|v_?(?:out|o|drop|total)?|r_?(?:eq|total|tot|eff)?|p_?(?:diss|total)?|tau|τ|f_?(?:c|cutoff))\s*(?:=|≈|:|\bis\b)\s*([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?=\s*(?:[,.;)\]?!\n]|$))/gi;

function stripThousandsCommas(rawNum: string): string {
  return /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(rawNum)
    ? rawNum.replace(/,/g, '')
    : rawNum;
}

/**
 * Produces a normalized representation of an AI response for numerical claim parsing
 * while collapsing LaTeX/Markdown wrappers without losing case sensitivity or clause cues.
 */
export function normalizeResponseForClaimScan(rawText: string): string {
  let text = rawText;

  // Ignore URLs so port/path digits are never misread as electrical quantities
  text = text.replace(/https?:\/\/\S+/gi, ' ');

  // Convert scientific notation before turning \cdot or * into generic math operators
  text = text.replace(
    /([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+))\s*(?:\\times|\\cdot|[×*x])\s*10\s*\^\s*\{?\s*([+-]?\d+)\s*\}?/g,
    (_m, coeff: string, exp: string) => `${stripThousandsCommas(coeff)}e${exp}`
  );
  text = text.replace(
    /(?<=[\s=(≈[{])10\s*\^\s*\{?\s*([+-]?\d+)\s*\}?/g,
    '1e$1'
  );

  // Convert common LaTeX unit/symbol commands cleanly preserving spaces
  text = text
    .replace(/\\Omega\b/g, 'Ω')
    .replace(/\\(?:up)?mu\b/g, 'µ')
    .replace(/\\tau\b/g, 'τ')
    .replace(/\\(?:approx|simeq|cong)\b/g, ' ≈ ')
    .replace(/\\(?:times|cdot)\b/g, ' * ')
    .replace(/\\[,;:! ]/g, ' ');

  // Normalize LaTeX subscripts before stripping general braces
  text = text.replace(/([A-Za-z])_\{([A-Za-z0-9_-]+)\}/g, '$1_$2');

  // Unwrap \text{...}, \mathrm{...}, etc. (twice for shallow nesting)
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/\\(?:text|mathrm|mathbf|mathsf|operatorname|units?)\{([^{}]*)\}/g, '$1');
  }

  // Convert \frac{a}{b} into explicit (a / b) grouping so LHS operands stay inside equation LHS
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1 / $2)');
  }

  // Mark \boxed{...} explicitly so boxed answers carry high result priority
  text = text.replace(/\\boxed\{([^{}]+)\}/g, ' [BOX] $1 [/BOX] ');

  // Remove math delimiters and Markdown emphasis while preserving readability
  text = text
    .replace(/\$\$|\\\(|\\\)|\\\[|\\\]|\$/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/[{}]/g, '');

  return text.replace(/[ \t]{2,}/g, ' ');
}

function normalizeUnitAlias(rawUnit: string): string {
  const cleaned = rawUnit.trim().replace(/-/g, '');
  for (const [pattern, replacement] of ENGLISH_UNIT_MAP) {
    if (pattern.test(cleaned)) {
      return replacement;
    }
  }
  return cleaned;
}

function toParsedClaimValue(q: ScientificQuantity, normalizedUnit: string): ParsedClaimValue {
  return {
    value: q.value,
    unit: normalizedUnit || q.unit,
    prefix: q.prefix,
    baseUnit: q.baseUnit,
    siValue: q.siValue,
    siUnit: q.siUnit,
    dimension: q.dimension,
  };
}

function splitLocalClauseBefore(normalizedText: string, index: number): string {
  const windowStart = Math.max(0, index - 140);
  const window = normalizedText.slice(windowStart, index);
  const lastSentenceBreak = Math.max(
    window.lastIndexOf('\n'),
    window.lastIndexOf('. '),
    window.lastIndexOf('? '),
    window.lastIndexOf('! '),
    window.lastIndexOf('; ')
  );
  return lastSentenceBreak >= 0 ? window.slice(lastSentenceBreak + 1) : window;
}

function splitTightClauseBefore(localSentenceLeft: string): string {
  // Split at clause conjunctions or punctuation so "With 2 kΩ..., Req is 2 kΩ" and "tau = 100 µs and fc = 15.9 kHz" isolate cleanly
  const breakRegex = /(?:,\s+|\band\s+(?:the\s+)?|\bwhile\s+|\bwhereas\s+|\bthen\s+|\btherefore\s+|\bthus\s+|\bhence\s+)/gi;
  let lastEnd = 0;
  for (const m of localSentenceLeft.matchAll(breakRegex)) {
    if (m.index !== undefined) {
      lastEnd = m.index + m[0].length;
    }
  }
  return localSentenceLeft.slice(lastEnd);
}

function splitWholeSentence(normalizedText: string, start: number, end: number): string {
  let s = start;
  while (s > 0) {
    const ch = normalizedText[s - 1];
    if (ch === '\n' || ch === ';' || ch === '?' || ch === '!') break;
    if (ch === '.' && (s >= normalizedText.length || !/\d/.test(normalizedText[s] ?? ''))) break;
    s--;
  }
  let e = end;
  while (e < normalizedText.length) {
    const ch = normalizedText[e];
    if (ch === '\n' || ch === ';' || ch === '?' || ch === '!') break;
    if (ch === '.' && (e + 1 >= normalizedText.length || !/\d/.test(normalizedText[e + 1] ?? ''))) break;
    e++;
  }
  return normalizedText.slice(s, e);
}

function isArithmeticOperandBeforeLaterEquals(
  normalizedText: string,
  matchStart: number,
  matchEnd: number
): boolean {
  const restOfLine = normalizedText.slice(matchEnd, Math.min(normalizedText.length, matchEnd + 90));
  const clauseStopMatch = restOfLine.match(
    /[\n.;?!,]|\b(?:since|because|as|where|while|whereas|with|when|if|and|or|gives|yields)\b/i
  );
  const tail = clauseStopMatch?.index !== undefined ? restOfLine.slice(0, clauseStopMatch.index) : restOfLine;

  // Check if followed in the same tight math expression by an equals sign (excluding parenthetical explanations)
  const openParenIndex = tail.indexOf('(');
  const closeParenIndex = tail.indexOf(')');
  const eqIndex = tail.search(/(?:=|≈)/);
  if (eqIndex >= 0 && (openParenIndex < 0 || eqIndex < openParenIndex)) {
    const between = tail.slice(0, eqIndex);
    // e.g. "12 V / 4 kΩ = 3 mA" or "1 kΩ + 2 kΩ = 3 kΩ" or "(1 kΩ)(100 nF) = ..."
    if (/[+\-*/×·()]/.test(between)) {
      return true;
    }
    const prevFrag = normalizedText.slice(Math.max(0, matchStart - 16), matchStart);
    if (/[+*/÷(]\s*$|(?<=[\dA-Za-zΩµμ)\s])-\s*$/.test(prevFrag)) {
      return true;
    }
    // Check if followed immediately by `= result` ONLY after closing paren e.g. `(12 V / 4 kΩ) =`
    if (closeParenIndex >= 0 && closeParenIndex < eqIndex) {
      return true;
    }
  }

  // Also check if immediately after binary multiplication/division inside a formula step
  const prevChar = normalizedText.slice(Math.max(0, matchStart - 4), matchStart).trimEnd();
  if (/[*/÷]$/.test(prevChar) && !/=/.test(prevChar)) {
    return true;
  }

  return false;
}

function collectInputQuantities(result: ComputationResult): readonly ScientificQuantity[] {
  const list: ScientificQuantity[] = [];
  for (const val of Object.values(result.inputs)) {
    if (Array.isArray(val)) {
      list.push(...(val as readonly ScientificQuantity[]));
    } else {
      list.push(val as ScientificQuantity);
    }
  }
  return list;
}

function matchesAnyInputQuantity(
  claim: ParsedClaimValue,
  inputs: readonly ScientificQuantity[]
): boolean {
  for (const input of inputs) {
    if (input.dimension !== claim.dimension) continue;
    const eq = areQuantitiesEquivalent(input, {
      value: claim.value,
      unit: claim.unit,
      prefix: claim.prefix,
      baseUnit: claim.baseUnit,
      siValue: claim.siValue,
      siUnit: claim.siUnit,
      dimension: claim.dimension,
      provenance: { kind: 'reference_assumption' },
    });
    if (eq.equivalent) return true;
  }
  return false;
}

function extractSignalRepresentation(
  tightClause: string,
  afterSuffix: string
): ExtractedClaim['representation'] | undefined {
  const trimmedAfter = afterSuffix.slice(0, 28);
  if (
    /^\s*(?:\(\s*)?(?:_?\s*(?:rms|r\.m\.s\.))(?:\s*\))?(?![A-Za-z0-9_])/i.test(trimmedAfter) ||
    /\b(?:rms|r\.m\.s\.|i_?rms|v_?rms)\s*(?:=|:|\bis\b|\bof\b)?\s*$/i.test(tightClause)
  ) {
    return 'rms';
  }
  if (
    /^\s*(?:\(\s*)?(?:peak[-\s]*to[-\s]*peak|p-p|pp)(?:\s*\))?(?![A-Za-z0-9_])/i.test(trimmedAfter) ||
    /\b(?:peak[-\s]*to[-\s]*peak|p-p|v_?pp|i_?pp)\s*(?:=|:|\bis\b|\bof\b)?\s*$/i.test(tightClause)
  ) {
    return 'peak_to_peak';
  }
  if (
    /^\s*(?:\(\s*)?(?:peak|pk)(?:\s*\))?(?![A-Za-z0-9_])/i.test(trimmedAfter) ||
    /\b(?:peak|pk|i_?(?:pk|peak|max)|v_?(?:pk|peak|max))\s*(?:=|:|\bis\b|\bof\b)?\s*$/i.test(tightClause)
  ) {
    return 'peak';
  }
  if (/^\s*(?:\(\s*)?ac(?:\s*\))?(?![A-Za-z0-9_])/i.test(trimmedAfter)) {
    return 'ac';
  }
  return undefined;
}

const BINARY_ARITHMETIC_EQUATION_REGEX =
  /(?<![A-Za-z0-9_.])([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*([A-Za-zΩΩµμ]+))?\s*([*/+-])\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*([A-Za-zΩΩµμ]+))?\s*(?:=|≈)\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*([A-Za-zΩΩµμ]+))?(?![A-Za-zΩΩµμ0-9_])(?!\.\d)/g;

interface DimensionExponents {
  readonly M: number;
  readonly L: number;
  readonly T: number;
  readonly I: number;
}

const SI_DIMENSION_EXPONENTS: Readonly<Record<PhysicalDimension, DimensionExponents>> = {
  dimensionless: { M: 0, L: 0, T: 0, I: 0 },
  time: { M: 0, L: 0, T: 1, I: 0 },
  frequency: { M: 0, L: 0, T: -1, I: 0 },
  current: { M: 0, L: 0, T: 0, I: 1 },
  power: { M: 1, L: 2, T: -3, I: 0 },
  voltage: { M: 1, L: 2, T: -3, I: -1 },
  resistance: { M: 1, L: 2, T: -3, I: -2 },
  capacitance: { M: -1, L: -2, T: 4, I: 2 },
};

function roughlyMatches(a: number, b: number, relTol = 0.02, absTol = 1e-18): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const diff = Math.abs(a - b);
  if (diff <= absTol) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return diff / scale <= relTol;
}

/**
 * Verifies arithmetic dimensional compatibility using SI base-dimension exponents [M, L, T, I]
 * for multiplication/division and strict dimension equality for addition/subtraction.
 */
export function areArithmeticDimensionsCompatible(
  dim1: PhysicalDimension,
  op: string,
  dim2: PhysicalDimension,
  dimRhs: PhysicalDimension
): boolean {
  if (op === '+' || op === '-') {
    return dim1 === dim2 && dim2 === dimRhs;
  }
  const e1 = SI_DIMENSION_EXPONENTS[dim1];
  const e2 = SI_DIMENSION_EXPONENTS[dim2];
  const eRhs = SI_DIMENSION_EXPONENTS[dimRhs];
  if (!e1 || !e2 || !eRhs) {
    return false;
  }
  if (op === '*') {
    return (
      e1.M + e2.M === eRhs.M &&
      e1.L + e2.L === eRhs.L &&
      e1.T + e2.T === eRhs.T &&
      e1.I + e2.I === eRhs.I
    );
  }
  if (op === '/') {
    return (
      e1.M - e2.M === eRhs.M &&
      e1.L - e2.L === eRhs.L &&
      e1.T - e2.T === eRhs.T &&
      e1.I - e2.I === eRhs.I
    );
  }
  return false;
}

const ARITHMETIC_NEGATION_IN_CLAUSE_REGEX =
  /\b(?:not|rather\s+than|instead\s+of|isn't|is\s+not|are\s+not|aren't|cannot\s+be|can't\s+be|never|incorrect(?:ly)?|wrong(?:ly)?|mistakenly|avoid(?:\s+(?:confusing|writing|reporting|computing))?)\b/i;

/**
 * Checks standalone binary arithmetic substitutions ("a / b = c") against their evaluated result,
 * accounting for both unitless prefix ratios ("12 / 4 = 3 mA") and explicit SI forms ("12/4000 = 3 mA"),
 * while rejecting division by zero and dimensionally incompatible unit-bearing arithmetic.
 */
export function findInconsistentArithmeticSubstitutions(rawAnswerText: string): readonly string[] {
  if (!rawAnswerText.trim()) return [];
  const normalized = normalizeResponseForClaimScan(rawAnswerText);
  const discrepancies: string[] = [];

  for (const match of normalized.matchAll(BINARY_ARITHMETIC_EQUATION_REGEX)) {
    if (match.index === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    const prefix = normalized.slice(Math.max(0, start - 6), start).trimEnd();
    if (/[*/+×·(÷π]$/.test(prefix) || /[\dA-Za-zΩµμ)]-$/.test(prefix)) continue;

    const after = normalized.slice(end, Math.min(normalized.length, end + 6)).trimStart();
    if (/^[*/+÷×·(]/.test(after) || /^-\s*\d/.test(after)) continue;

    const localLeft = splitLocalClauseBefore(normalized, start);
    const tightClause = splitTightClauseBefore(localLeft);
    const sentence = splitWholeSentence(normalized, start, end);
    if (
      NEGATION_CONTEXT_REGEX.test(tightClause) ||
      ARITHMETIC_NEGATION_IN_CLAUSE_REGEX.test(tightClause) ||
      HYPOTHETICAL_CLAUSE_REGEX.test(sentence)
    ) {
      continue;
    }

    const num1 = Number(match[1]);
    const unit1Raw = match[2];
    const op = match[3]!;
    const num2 = Number(match[4]);
    const unit2Raw = match[5];
    const rhsNum = Number(match[6]);
    const rhsUnitRaw = match[7];

    if (!Number.isFinite(num1) || !Number.isFinite(num2) || !Number.isFinite(rhsNum)) continue;
    if (op === '/' && num2 === 0) {
      discrepancies.push(match[0].trim());
      continue;
    }

    const evalRaw =
      op === '+'
        ? num1 + num2
        : op === '-'
          ? num1 - num2
          : op === '*'
            ? num1 * num2
            : num1 / num2;

    // Mixed unitful/unitless LHS operands cannot be reliably checked without guessing implicit units
    if ((unit1Raw && !unit2Raw) || (!unit1Raw && unit2Raw)) {
      continue;
    }

    if (unit1Raw && unit2Raw && rhsUnitRaw) {
      const q1 = parseQuantity(`${num1} ${normalizeUnitAlias(unit1Raw)}`);
      const q2 = parseQuantity(`${num2} ${normalizeUnitAlias(unit2Raw)}`);
      const qRhs = parseQuantity(`${rhsNum} ${normalizeUnitAlias(rhsUnitRaw)}`);
      if (q1.ok && q2.ok && qRhs.ok) {
        if (op === '/' && q2.quantity.siValue === 0) {
          discrepancies.push(match[0].trim());
          continue;
        }
        if (
          !areArithmeticDimensionsCompatible(
            q1.quantity.dimension,
            op,
            q2.quantity.dimension,
            qRhs.quantity.dimension
          )
        ) {
          discrepancies.push(match[0].trim());
          continue;
        }
        const siEval =
          op === '+'
            ? q1.quantity.siValue + q2.quantity.siValue
            : op === '-'
              ? q1.quantity.siValue - q2.quantity.siValue
              : op === '*'
                ? q1.quantity.siValue * q2.quantity.siValue
                : q1.quantity.siValue / q2.quantity.siValue;
        if (!roughlyMatches(siEval, qRhs.quantity.siValue)) {
          discrepancies.push(match[0].trim());
        }
        continue;
      }
      continue;
    }

    if (unit1Raw && unit2Raw && !rhsUnitRaw) {
      const q1 = parseQuantity(`${num1} ${normalizeUnitAlias(unit1Raw)}`);
      const q2 = parseQuantity(`${num2} ${normalizeUnitAlias(unit2Raw)}`);
      if (q1.ok && q2.ok) {
        if (op === '/' && q2.quantity.siValue === 0) {
          discrepancies.push(match[0].trim());
          continue;
        }
        const siEval =
          op === '+'
            ? q1.quantity.siValue + q2.quantity.siValue
            : op === '-'
              ? q1.quantity.siValue - q2.quantity.siValue
              : op === '*'
                ? q1.quantity.siValue * q2.quantity.siValue
                : q1.quantity.siValue / q2.quantity.siValue;
        if (rhsNum === 0 && (op === '+' || op === '-') && q1.quantity.dimension === q2.quantity.dimension) {
          if (!roughlyMatches(siEval, 0)) {
            discrepancies.push(match[0].trim());
          }
          continue;
        }
        if (!areArithmeticDimensionsCompatible(q1.quantity.dimension, op, q2.quantity.dimension, 'dimensionless')) {
          discrepancies.push(match[0].trim());
          continue;
        }
        if (!roughlyMatches(siEval, rhsNum)) {
          discrepancies.push(match[0].trim());
        }
        continue;
      }
      continue;
    }

    if (!unit1Raw && !unit2Raw && rhsUnitRaw) {
      const qRhs = parseQuantity(`${rhsNum} ${normalizeUnitAlias(rhsUnitRaw)}`);
      if (qRhs.ok) {
        if (!roughlyMatches(evalRaw, qRhs.quantity.value) && !roughlyMatches(evalRaw, qRhs.quantity.siValue)) {
          discrepancies.push(match[0].trim());
        }
        continue;
      }
    }

    if (!roughlyMatches(evalRaw, rhsNum)) {
      discrepancies.push(match[0].trim());
    }
  }

  return discrepancies;
}

/**
 * Detects explicit assertive quantitative claims in dimensions outside the verified formulas.
 */
export function detectExtraUnverifiedClaims(
  rawAnswerText: string,
  computationResults: readonly ComputationResult[]
): readonly string[] {
  if (!rawAnswerText.trim() || computationResults.length === 0) return [];

  const normalized = normalizeResponseForClaimScan(rawAnswerText);
  const verifiedDimensions = new Set<PhysicalDimension>();
  const allInputs: ScientificQuantity[] = [];

  for (const res of computationResults) {
    if (res.result) {
      verifiedDimensions.add(res.result.dimension);
    }
    allInputs.push(...collectInputQuantities(res));
  }

  const extraClaims: string[] = [];

  for (const match of normalized.matchAll(QUANTITY_SCAN_REGEX)) {
    if (match.index === undefined) continue;
    const rawNum = match[1]!;
    const rawUnit = match[2]!;
    const rawMatch = match[0];
    const start = match.index;
    const end = start + rawMatch.length;

    const unitForParse = normalizeUnitAlias(rawUnit);
    const numericForParse = stripThousandsCommas(rawNum);
    const parsed = parseQuantity(`${numericForParse} ${unitForParse}`, {
      kind: 'reference_assumption',
      sourceLabel: 'ai_extra_claim_scan',
    });
    if (!parsed.ok) continue;

    if (verifiedDimensions.has(parsed.quantity.dimension)) {
      continue;
    }

    const localLeft = splitLocalClauseBefore(normalized, start);
    const tightClause = splitTightClauseBefore(localLeft);
    const commaTail = localLeft.slice(Math.max(0, localLeft.lastIndexOf(',')));
    const sentence = splitWholeSentence(normalized, start, end);

    if (
      NEGATION_CONTEXT_REGEX.test(tightClause) ||
      NEGATION_CONTEXT_REGEX.test(commaTail) ||
      NEGATED_LIST_CONTINUATION_REGEX.test(commaTail) ||
      NEGATED_LIST_CONTINUATION_REGEX.test(localLeft)
    ) {
      continue;
    }
    if (HYPOTHETICAL_CLAUSE_REGEX.test(sentence)) continue;
    if (isArithmeticOperandBeforeLaterEquals(normalized, start, end)) continue;
    if (INPUT_LABEL_PREFIX_REGEX.test(tightClause)) continue;

    const claimedVal = toParsedClaimValue(parsed.quantity, unitForParse);
    if (matchesAnyInputQuantity(claimedVal, allInputs)) continue;
    if (INPUT_INTRODUCER_PHRASE_REGEX.test(tightClause)) continue;

    const isExplicitAssertion =
      /(?:=|≈)\s*$/.test(tightClause) ||
      /\b[A-Za-z_]{1,16}\s*:\s*$/.test(tightClause) ||
      TARGET_PHRASE_ASSERTION_VERB_REGEX.test(tightClause) ||
      RESULT_CUE_REGEX.test(tightClause);

  if (isExplicitAssertion) {
      extraClaims.push(`${numericForParse} ${unitForParse}`);
    }
  }

  return extraClaims;
}

function extractChainedEquationLhsPrefix(tightClause: string): string | undefined {
  if (EXPLICIT_LHS_VARIABLE_REGEX.test(tightClause) && !isNumericUnitBeforeEquals(tightClause)) {
    return undefined;
  }
  // Scope to the innermost unclosed parenthetical segment so "(C = 100 µs / 1 kΩ = " never inherits an outer "τ = ".
  let segmentStart = 0;
  const openParens: number[] = [];
  for (let i = 0; i < tightClause.length; i++) {
    if (tightClause[i] === '(') openParens.push(i);
    else if (tightClause[i] === ')' && openParens.length > 0) openParens.pop();
  }
  if (openParens.length > 0) {
    segmentStart = openParens[openParens.length - 1]! + 1;
  }
  const segment = tightClause.slice(segmentStart);
  const trailingEqMatch = segment.match(/(?:=|≈)\s*$/);
  if (!trailingEqMatch || trailingEqMatch.index === undefined) return undefined;
  const lastEq = trailingEqMatch.index;
  const firstEq = segment.search(/(?:=|≈)/);
  if (firstEq < 0 || firstEq >= lastEq) return undefined;
  const middleExpr = segment.slice(firstEq + 1, lastEq);
  if (!/[+\-*/×·÷]/.test(middleExpr)) return undefined;
  return `${segment.slice(0, firstEq).trimEnd()} = `;
}

function isNumericUnitBeforeEquals(tightClause: string): boolean {
  const match = tightClause.match(
    /(?:^|[\s,(;[+\-*/×·÷])([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s+([A-Za-zΩΩµμ]+)\s*(?:=|≈|:)\s*$/
  );
  if (!match) return false;
  return parseQuantity(`${match[1]} ${normalizeUnitAlias(match[2]!)}`).ok;
}

function detectFormulaHintFromContext(
  tightClause: string,
  localSentenceLeft: string
): { readonly matchedFormulaIds: readonly string[]; readonly label?: string } {
  const explicitLabelIds: string[] = [];
  let matchedLabel: string | undefined;

  for (const spec of TARGET_PATTERNS) {
    const labelMatch = tightClause.match(spec.labelPattern);
    if (labelMatch) {
      explicitLabelIds.push(spec.formulaId);
      matchedLabel = matchedLabel ?? labelMatch[1];
    }
  }

  // If an explicit assignment label exists (e.g. "τ =" or "f_c ="), it exclusively identifies the target formula(s)
  if (explicitLabelIds.length > 0) {
    return {
      matchedFormulaIds: explicitLabelIds,
      ...(matchedLabel ? { label: matchedLabel } : {}),
    };
  }

  // Preserve leading LHS target variable across chained arithmetic steps (e.g. "I = 12 V / 4000 Ω = ")
  const chainedPrefix = extractChainedEquationLhsPrefix(tightClause);
  if (chainedPrefix) {
    for (const spec of TARGET_PATTERNS) {
      const chainedMatch = chainedPrefix.match(spec.labelPattern);
      if (chainedMatch) {
        explicitLabelIds.push(spec.formulaId);
        matchedLabel = matchedLabel ?? chainedMatch[1];
      }
    }
    if (explicitLabelIds.length > 0) {
      return {
        matchedFormulaIds: explicitLabelIds,
        ...(matchedLabel ? { label: matchedLabel } : {}),
      };
    }
  }

  // Otherwise match target phrases within the tight clause first
  const tightPhraseIds: string[] = [];
  if (!INPUT_LABEL_PREFIX_REGEX.test(tightClause)) {
    for (const spec of TARGET_PATTERNS) {
      if (spec.phrasePattern.test(tightClause)) {
        tightPhraseIds.push(spec.formulaId);
      }
    }
  }
  if (tightPhraseIds.length > 0) {
    return { matchedFormulaIds: tightPhraseIds };
  }

  // Fallback to sentence-left only if unambiguous and not preceded by another formula's clause
  const leftPhraseIds: string[] = [];
  if (!INPUT_LABEL_PREFIX_REGEX.test(tightClause)) {
    for (const spec of TARGET_PATTERNS) {
      if (spec.phrasePattern.test(localSentenceLeft)) {
        leftPhraseIds.push(spec.formulaId);
      }
    }
  }
  return { matchedFormulaIds: leftPhraseIds };
}

interface TableCellContext {
  readonly isTableRow: boolean;
  readonly isSeparatorRow: boolean;
  readonly cellBefore: string;
  readonly rowLabelText: string;
  readonly headerCellText: string;
}

const TABLE_SEPARATOR_ROW_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitPipeRow(line: string): Array<{ readonly text: string; readonly start: number; readonly end: number }> {
  const cells: Array<{ readonly text: string; readonly start: number; readonly end: number }> = [];
  let cellStart = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && (i === 0 || line[i - 1] !== '\\')) {
      cells.push({ text: line.slice(cellStart, i), start: cellStart, end: i });
      cellStart = i + 1;
    }
  }
  cells.push({ text: line.slice(cellStart), start: cellStart, end: line.length });
  // Trim outer empty split entries produced by leading/trailing pipes
  if (cells.length > 0 && cells[0]!.text.trim() === '') cells.shift();
  if (cells.length > 0 && cells[cells.length - 1]!.text.trim() === '') cells.pop();
  return cells;
}

function getTableCellContext(normalizedText: string, spanStart: number): TableCellContext {
  const lineStart = normalizedText.lastIndexOf('\n', spanStart - 1) + 1;
  const nextNewline = normalizedText.indexOf('\n', spanStart);
  const lineEnd = nextNewline < 0 ? normalizedText.length : nextNewline;
  const line = normalizedText.slice(lineStart, lineEnd);

  if (!line.includes('|') || (!line.trimStart().startsWith('|') && (line.match(/\|/g)?.length ?? 0) < 2)) {
    return { isTableRow: false, isSeparatorRow: false, cellBefore: '', rowLabelText: '', headerCellText: '' };
  }
  if (TABLE_SEPARATOR_ROW_REGEX.test(line)) {
    return { isTableRow: true, isSeparatorRow: true, cellBefore: '', rowLabelText: '', headerCellText: '' };
  }

  const cells = splitPipeRow(line);
  const localOffset = spanStart - lineStart;
  const colIdx = cells.findIndex((c) => localOffset >= c.start && localOffset <= c.end);
  if (colIdx < 0) {
    return { isTableRow: false, isSeparatorRow: false, cellBefore: '', rowLabelText: '', headerCellText: '' };
  }

  const currentCell = cells[colIdx]!;
  const cellBefore = line.slice(currentCell.start, localOffset);
  const rowLabelText = cells
    .slice(0, colIdx)
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join(' ');

  // Scan upwards within the contiguous table block for the header row above the separator line
  const beforeTable = normalizedText.slice(0, lineStart).split('\n');
  let headerCellText = '';
  for (let i = beforeTable.length - 1; i >= 0; i--) {
    const prev = beforeTable[i] ?? '';
    if (!prev.includes('|')) break;
    if (TABLE_SEPARATOR_ROW_REGEX.test(prev)) {
      const hdrLine = beforeTable[i - 1] ?? '';
      if (hdrLine.includes('|')) {
        const hdrCells = splitPipeRow(hdrLine);
        headerCellText = hdrCells[colIdx]?.text.trim() ?? '';
      }
      break;
    }
  }

  return {
    isTableRow: true,
    isSeparatorRow: false,
    cellBefore,
    rowLabelText,
    headerCellText,
  };
}

function matchesTargetLabelOrPhrase(text: string, spec: TargetPatternSpec): boolean {
  if (!text.trim()) return false;
  if (spec.phrasePattern.test(text)) return true;
  return spec.labelPattern.test(`${text.trim()} = `);
}

/**
 * Extracts bounded candidate result claims from a completed AI response text
 * for a given deterministic ComputationResult, distinguishing inputs, intermediate steps,
 * negated counterexamples, and hypothetical sensitivity remarks.
 */
export function extractClaimsForComputation(
  rawAnswerText: string,
  computation: ComputationResult
): readonly ExtractedClaim[] {
  const spec = TARGET_PATTERN_BY_ID.get(computation.formulaId);
  if (!spec || !rawAnswerText.trim()) return [];

  const normalized = normalizeResponseForClaimScan(rawAnswerText);
  const inputs = collectInputQuantities(computation);
  const claims: ExtractedClaim[] = [];
  const usedSpans: Array<{ start: number; end: number }> = [];

  // 1. Scan unit-bearing physical quantities
  for (const match of normalized.matchAll(QUANTITY_SCAN_REGEX)) {
    if (match.index === undefined) continue;
    const rawNum = match[1]!;
    const rawUnit = match[2]!;
    const rawMatch = match[0];
    const start = match.index;
    const end = start + rawMatch.length;

    const unitForParse = normalizeUnitAlias(rawUnit);
    const numericForParse = stripThousandsCommas(rawNum);
    const parsed = parseQuantity(`${numericForParse} ${unitForParse}`, {
      kind: 'reference_assumption',
      sourceLabel: 'ai_claim_scan',
    });
    if (!parsed.ok) continue;

    const tableCtx = getTableCellContext(normalized, start);
    if (tableCtx.isSeparatorRow) continue;

    const localLeft = splitLocalClauseBefore(normalized, start);
    const tightClause = splitTightClauseBefore(localLeft);
    const commaTail = localLeft.slice(Math.max(0, localLeft.lastIndexOf(',')));
    const sentence = splitWholeSentence(normalized, start, end);
    const afterSpan = normalized.slice(end);

    // Exclude negated / contrastive counterexamples ("not 3 A or 15 A", "instead of 15 A")
    if (
      NEGATION_CONTEXT_REGEX.test(tightClause) ||
      NEGATION_CONTEXT_REGEX.test(commaTail) ||
      NEGATED_LIST_CONTINUATION_REGEX.test(commaTail) ||
      NEGATED_LIST_CONTINUATION_REGEX.test(localLeft)
    ) {
      continue;
    }

    // Exclude hypothetical sensitivity scenarios ("For example, if R were 10 kΩ...")
    if (HYPOTHETICAL_CLAUSE_REGEX.test(sentence)) {
      continue;
    }

    // Exclude intermediate / arithmetic LHS expression operands
    if (isArithmeticOperandBeforeLaterEquals(normalized, start, end)) {
      continue;
    }

    // Check explicit input label (e.g. "Vin = 12 V", "R1 = 10 kΩ")
    if (INPUT_LABEL_PREFIX_REGEX.test(tightClause)) {
      continue;
    }

    const { matchedFormulaIds, label } = detectFormulaHintFromContext(tightClause, localLeft);
    const isExplicitlyForThisFormula = matchedFormulaIds.includes(computation.formulaId);
    const isExplicitlyForDifferentDimFormula =
      matchedFormulaIds.length > 0 &&
      !isExplicitlyForThisFormula &&
      matchedFormulaIds.every((id) => TARGET_PATTERN_BY_ID.get(id)?.expectedDimension !== spec.expectedDimension);

    if (isExplicitlyForDifferentDimFormula) {
      continue;
    }

    const insideBox =
      tightClause.includes('[BOX]') &&
      !tightClause.includes('[/BOX]') &&
      normalized.slice(end, end + 60).includes('[/BOX]');
    const isApproximate = APPROX_MARKER_REGEX.test(tightClause);
    const representation = extractSignalRepresentation(tightClause, afterSpan);
    const hasPhraseAssertion =
      spec.phrasePattern.test(tightClause) &&
      (TARGET_PHRASE_ASSERTION_VERB_REGEX.test(tightClause) || RESULT_CUE_REGEX.test(tightClause));

    const isTableTargetCell =
      tableCtx.isTableRow &&
      (matchesTargetLabelOrPhrase(tableCtx.cellBefore, spec) ||
        matchesTargetLabelOrPhrase(tableCtx.rowLabelText, spec) ||
        matchesTargetLabelOrPhrase(tableCtx.headerCellText, spec));

    // In a table row that does NOT target this formula (e.g. frequency-response sweep rows), ignore evaluation quantities
    if (tableCtx.isTableRow && !isTableTargetCell && !insideBox) {
      continue;
    }

    const hasResultCue =
      RESULT_CUE_REGEX.test(tightClause) || hasPhraseAssertion || insideBox || isTableTargetCell;
    const hasTargetPhrase =
      Boolean(label) || hasPhraseAssertion || isExplicitlyForThisFormula || isTableTargetCell;

    // Exclude explicit non-target variable assignments (e.g., V_R1 = 4 V or V_R1 = 12 V * 1 kΩ / 3 kΩ = 4 V when checking V_out;
    // f = 100 Hz when checking f_c), without mistaking a numeric operand's physical unit (e.g., "4000 Ω = ") for a variable name.
    const lhsMatch = tightClause.match(EXPLICIT_LHS_VARIABLE_REGEX);
    const chainedLhsPrefix = extractChainedEquationLhsPrefix(tightClause);
    const hasExplicitNonTargetLhs =
      (Boolean(lhsMatch) && !isNumericUnitBeforeEquals(tightClause)) ||
      Boolean(
        chainedLhsPrefix &&
          EXPLICIT_LHS_VARIABLE_REGEX.test(chainedLhsPrefix) &&
          !isNumericUnitBeforeEquals(chainedLhsPrefix)
      );
    if (
      hasExplicitNonTargetLhs &&
      !isExplicitlyForThisFormula &&
      !hasPhraseAssertion &&
      !isTableTargetCell &&
      !insideBox
    ) {
      continue;
    }

    // Exclude sweep/range bounds and evaluation points unless explicitly identified as a target claim
    const isTargetAnchored =
      insideBox || Boolean(label && isExplicitlyForThisFormula) || hasPhraseAssertion || isTableTargetCell;
    if (!isTargetAnchored) {
      if (RANGE_BOUND_BEFORE_REGEX.test(tightClause) && RANGE_BOUND_AFTER_REGEX.test(afterSpan)) {
        continue;
      }
      if (RANGE_BOUND_BEFORE_REGEX.test(tightClause) && /\b(?:from|between|over|ranging|spanning|sweep|plot)\b/i.test(localLeft)) {
        continue;
      }
      if (EVALUATION_POINT_BEFORE_REGEX.test(tightClause)) {
        continue;
      }
    }

    const claimedVal = toParsedClaimValue(parsed.quantity, unitForParse);

    // Exclude echoed user inputs unless explicitly asserted as the formula's result in this tight clause
    if (
      matchesAnyInputQuantity(claimedVal, inputs) &&
      !insideBox &&
      !label &&
      !hasPhraseAssertion &&
      !isTableTargetCell &&
      !(isExplicitlyForThisFormula && hasResultCue)
    ) {
      continue;
    }
    if (INPUT_INTRODUCER_PHRASE_REGEX.test(tightClause) && !hasTargetPhrase) {
      continue;
    }

    // Down-exclude subtotal / intermediate combination step when not boxed/final
    if (INTERMEDIATE_CUE_REGEX.test(tightClause) && !insideBox) {
      continue;
    }

    // Include claim if its dimension matches target OR an explicit label/tight-clause target phrase claims it for THIS formula
    const localExplicitlyTargetsThis =
      Boolean(label && isExplicitlyForThisFormula) || hasPhraseAssertion || isTableTargetCell;

    if (parsed.quantity.dimension !== spec.expectedDimension && !localExplicitlyTargetsThis) {
      continue;
    }

    usedSpans.push({ start, end });
    claims.push({
      rawText: rawMatch,
      normalizedText: `${numericForParse} ${unitForParse}`,
      quantity: claimedVal,
      span: { start, end },
      ...(label ? { label } : {}),
      kind: insideBox
        ? 'boxed_result'
        : (hasTargetPhrase && hasResultCue) || isTableTargetCell
          ? 'explicit_result'
          : label
            ? 'assignment'
            : 'standalone_quantity',
      isApproximate,
      ...(representation ? { representation } : {}),
      ...(isExplicitlyForThisFormula || isTableTargetCell ? { targetFormulaHint: computation.formulaId } : {}),
    });
  }

  // 2. Scan dimensionless claims specifically for dimensionless formulas (e.g. inverting op-amp gain)
  if (spec.expectedDimension === 'dimensionless') {
    for (const match of normalized.matchAll(DIMENSIONLESS_GAIN_SCAN_REGEX)) {
      if (match.index === undefined) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (usedSpans.some((s) => !(end <= s.start || start >= s.end))) continue;

      const rawNum = stripThousandsCommas(match[1]!);
      const value = Number(rawNum);
      if (!Number.isFinite(value)) continue;

      const localLeft = splitLocalClauseBefore(normalized, start);
      const tightClause = splitTightClauseBefore(localLeft);
      const commaTail = localLeft.slice(Math.max(0, localLeft.lastIndexOf(',')));
      const sentence = splitWholeSentence(normalized, start, end);

      if (
        NEGATION_CONTEXT_REGEX.test(tightClause) ||
        NEGATION_CONTEXT_REGEX.test(commaTail) ||
        NEGATED_LIST_CONTINUATION_REGEX.test(commaTail) ||
        NEGATED_LIST_CONTINUATION_REGEX.test(localLeft)
      ) {
        continue;
      }
      if (HYPOTHETICAL_CLAUSE_REGEX.test(sentence)) continue;
      if (MAGNITUDE_CONTEXT_REGEX.test(tightClause)) continue;
      if (isArithmeticOperandBeforeLaterEquals(normalized, start, end)) continue;

      const insideBox =
        tightClause.includes('[BOX]') &&
        !tightClause.includes('[/BOX]') &&
        normalized.slice(end, end + 60).includes('[/BOX]');
      const labelMatch = tightClause.match(spec.labelPattern);
      const hasGainPhrase =
        spec.phrasePattern.test(tightClause) &&
        (TARGET_PHRASE_ASSERTION_VERB_REGEX.test(tightClause) || RESULT_CUE_REGEX.test(tightClause));

      // Require an explicit gain/box/result anchor so step numbers or prose counts never trigger
      if (!insideBox && !labelMatch && !hasGainPhrase) continue;

      const isApproximate = APPROX_MARKER_REGEX.test(tightClause);
      claims.push({
        rawText: match[0],
        normalizedText: rawNum,
        quantity: {
          value,
          unit: '',
          prefix: '',
          baseUnit: '',
          siValue: value,
          siUnit: '',
          dimension: 'dimensionless',
        },
        span: { start, end },
        ...(labelMatch?.[1] ? { label: labelMatch[1] } : {}),
        kind: insideBox ? 'boxed_result' : labelMatch ? 'assignment' : 'explicit_result',
        isApproximate,
        targetFormulaHint: computation.formulaId,
      });
    }
  } else {
    // 3. Detect unitless explicit result assignment or phrase claims for dimensioned formulas (incomplete/ambiguous claim)
    for (const match of normalized.matchAll(UNITLESS_TARGET_ASSIGNMENT_REGEX)) {
      if (match.index === undefined) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (usedSpans.some((s) => !(end <= s.start || start >= s.end))) continue;

      const varName = match[1]!;
      const rawNum = match[2]!;
      const value = Number(rawNum);
      if (!Number.isFinite(value)) continue;

      if (!spec.labelPattern.test(`${varName} = `)) continue;
      const sentence = splitWholeSentence(normalized, start, end);
      if (HYPOTHETICAL_CLAUSE_REGEX.test(sentence)) continue;

      claims.push({
        rawText: match[0].trim(),
        normalizedText: rawNum,
        quantity: {
          value,
          unit: '',
          prefix: '',
          baseUnit: '',
          siValue: value,
          siUnit: '',
          dimension: 'dimensionless',
        },
        span: { start, end },
        label: varName,
        kind: 'assignment',
        isApproximate: false,
        targetFormulaHint: computation.formulaId,
        ambiguousUnitless: true,
      });
      usedSpans.push({ start, end });
    }

    // Also catch prose phrase claims missing a physical unit (e.g. "the current is 7.")
    for (const match of normalized.matchAll(DIMENSIONLESS_GAIN_SCAN_REGEX)) {
      if (match.index === undefined) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (usedSpans.some((s) => !(end <= s.start || start >= s.end))) continue;

      const rawNum = stripThousandsCommas(match[1]!);
      const value = Number(rawNum);
      if (!Number.isFinite(value)) continue;

      const localLeft = splitLocalClauseBefore(normalized, start);
      const tightClause = splitTightClauseBefore(localLeft);
      const commaTail = localLeft.slice(Math.max(0, localLeft.lastIndexOf(',')));
      const sentence = splitWholeSentence(normalized, start, end);

      if (
        NEGATION_CONTEXT_REGEX.test(tightClause) ||
        NEGATION_CONTEXT_REGEX.test(commaTail) ||
        NEGATED_LIST_CONTINUATION_REGEX.test(commaTail) ||
        NEGATED_LIST_CONTINUATION_REGEX.test(localLeft)
      ) {
        continue;
      }
      if (HYPOTHETICAL_CLAUSE_REGEX.test(sentence)) continue;
      if (isArithmeticOperandBeforeLaterEquals(normalized, start, end)) continue;

      const hasPhraseAssertion =
        spec.phrasePattern.test(tightClause) &&
        /\b(?:is|equals?|becomes?|gives?|yields?|comes?\s+out\s+to)\s*$/i.test(tightClause);
      if (!hasPhraseAssertion) continue;

      usedSpans.push({ start, end });
      claims.push({
        rawText: rawNum,
        normalizedText: rawNum,
        quantity: {
          value,
          unit: '',
          prefix: '',
          baseUnit: '',
          siValue: value,
          siUnit: '',
          dimension: 'dimensionless',
        },
        span: { start, end },
        kind: 'explicit_result',
        isApproximate: false,
        targetFormulaHint: computation.formulaId,
        ambiguousUnitless: true,
      });
    }
  }

  return claims;
}
