import type {
  InputProvenance,
  PhysicalDimension,
  QuantityMetadata,
  QuantityParseResult,
  ScientificQuantity,
} from './types.js';

interface PrefixEntry {
  readonly symbol: string;
  readonly multiplier: number;
}

const SI_PREFIXES: readonly PrefixEntry[] = [
  { symbol: 'T', multiplier: 1e12 },
  { symbol: 'G', multiplier: 1e9 },
  { symbol: 'M', multiplier: 1e6 },
  { symbol: 'k', multiplier: 1e3 },
  { symbol: 'm', multiplier: 1e-3 },
  { symbol: 'u', multiplier: 1e-6 },
  { symbol: 'µ', multiplier: 1e-6 },
  { symbol: 'μ', multiplier: 1e-6 },
  { symbol: 'n', multiplier: 1e-9 },
  { symbol: 'p', multiplier: 1e-12 },
  { symbol: 'f', multiplier: 1e-15 },
];

const PREFIX_MULTIPLIERS: ReadonlyMap<string, number> = new Map(
  SI_PREFIXES.map((entry) => [entry.symbol, entry.multiplier])
);

interface BaseUnitSpec {
  readonly canonicalSymbol: string;
  readonly dimension: Exclude<PhysicalDimension, 'dimensionless'>;
}

// Case-sensitive for SI symbols (e.g., V/A/Ω/F/W/Hz vs s); spelled-out words handled safely below.
const CASE_SENSITIVE_UNIT_SYMBOLS: Readonly<Record<string, BaseUnitSpec>> = {
  V: { canonicalSymbol: 'V', dimension: 'voltage' },
  v: { canonicalSymbol: 'V', dimension: 'voltage' },
  A: { canonicalSymbol: 'A', dimension: 'current' },
  a: { canonicalSymbol: 'A', dimension: 'current' },
  'Ω': { canonicalSymbol: 'Ω', dimension: 'resistance' },
  F: { canonicalSymbol: 'F', dimension: 'capacitance' },
  W: { canonicalSymbol: 'W', dimension: 'power' },
  w: { canonicalSymbol: 'W', dimension: 'power' },
  Hz: { canonicalSymbol: 'Hz', dimension: 'frequency' },
  hz: { canonicalSymbol: 'Hz', dimension: 'frequency' },
  s: { canonicalSymbol: 's', dimension: 'time' },
};

const WORD_UNIT_ALIASES: Readonly<Record<string, BaseUnitSpec>> = {
  volt: { canonicalSymbol: 'V', dimension: 'voltage' },
  volts: { canonicalSymbol: 'V', dimension: 'voltage' },
  amp: { canonicalSymbol: 'A', dimension: 'current' },
  amps: { canonicalSymbol: 'A', dimension: 'current' },
  ampere: { canonicalSymbol: 'A', dimension: 'current' },
  amperes: { canonicalSymbol: 'A', dimension: 'current' },
  ohm: { canonicalSymbol: 'Ω', dimension: 'resistance' },
  ohms: { canonicalSymbol: 'Ω', dimension: 'resistance' },
  farad: { canonicalSymbol: 'F', dimension: 'capacitance' },
  farads: { canonicalSymbol: 'F', dimension: 'capacitance' },
  watt: { canonicalSymbol: 'W', dimension: 'power' },
  watts: { canonicalSymbol: 'W', dimension: 'power' },
  hertz: { canonicalSymbol: 'Hz', dimension: 'frequency' },
  sec: { canonicalSymbol: 's', dimension: 'time' },
  secs: { canonicalSymbol: 's', dimension: 'time' },
  second: { canonicalSymbol: 's', dimension: 'time' },
  seconds: { canonicalSymbol: 's', dimension: 'time' },
};

const SPELLED_PREFIX_MULTIPLIERS: Readonly<Record<string, { readonly symbol: string; readonly multiplier: number }>> = {
  tera: { symbol: 'T', multiplier: 1e12 },
  giga: { symbol: 'G', multiplier: 1e9 },
  mega: { symbol: 'M', multiplier: 1e6 },
  kilo: { symbol: 'k', multiplier: 1e3 },
  milli: { symbol: 'm', multiplier: 1e-3 },
  micro: { symbol: 'µ', multiplier: 1e-6 },
  nano: { symbol: 'n', multiplier: 1e-9 },
  pico: { symbol: 'p', multiplier: 1e-12 },
  femto: { symbol: 'f', multiplier: 1e-15 },
};

const SPOKEN_SIGNS = 'negative|minus|positive|plus';
const MANTISSA = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const DIGIT_LITERAL = String.raw`[+-]?${MANTISSA}(?:[eE][+-]?\d+)?`;
const SIGN = '[+−±∓–-]';
const SIGN_RUN = String.raw`${SIGN}(?:\s*${SIGN})*`;
const DIGIT_CANDIDATE = String.raw`(?:${SIGN_RUN}\s*)?${MANTISSA}(?:[eE](?:\s*${SIGN_RUN})?\s*\d+)?`;
// Recognize the boundaries of ordinary number words without assigning them values.
const NUMBER_WORD = `(?:${SPOKEN_SIGNS}|point|dot|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|trillions?|(?:a\\s+)?(?:half|quarter|third)s?|double|triple)(?![\\p{L}\\p{N}_])`;
const NUMBER_TOKEN = `(?:${DIGIT_CANDIDATE}|${NUMBER_WORD}|${SIGN_RUN})`;
const NUMBER_OPERATOR = '[&/+×*^÷−±∓–—-]';
const NUMBER_JOIN = String.raw`(?:\s*${NUMBER_OPERATOR}\s*|\s+(?:\b(?:and|to(?:\s+the\s+power\s+of)?|over|times|(?:divided|multiplied)\s+by|raised\s+to)\s+|(?!\s|${NUMBER_OPERATOR}))|(?<=\d)[,.](?=\d)|(?<=[A-Za-z])[:,]\s*)`;
const SIGNED_GROUP_START = String.raw`(?:\b(?:${SPOKEN_SIGNS})\b|${SIGN_RUN})\s*(?:\(\s*)+`;
// Scan the whole numeric phrase before looking for its unit so a unit match cannot backtrack into the number.
export const QUANTITY_NUMBER_EXPRESSION = `(?:${SIGNED_GROUP_START})?${NUMBER_TOKEN}(?:${NUMBER_JOIN}${NUMBER_TOKEN})*`;

const SPELLED_PREFIXES = Object.keys(SPELLED_PREFIX_MULTIPLIERS).join('|');
const PREFIX_SEPARATOR = String.raw`(?:\s*-\s*|\s+)`;
const BASE_UNIT_TOKEN = [...Object.keys(WORD_UNIT_ALIASES), ...Object.keys(CASE_SENSITIVE_UNIT_SYMBOLS), 'Ω', 'f'].join('|');
const UNIT_PREFIX = `(?:${SPELLED_PREFIXES}|[TGMKkmuµμnpf])`;
const RATE_DENOMINATOR = String.raw`(?:${UNIT_PREFIX}${PREFIX_SEPARATOR}?)?(?:${BASE_UNIT_TOKEN}|m|met(?:er|re)s?|H|henr(?:y|ies)|kelvins?|°[CFK])(?![\p{L}\p{Nd}_])`;
const UNIT_RATE_OR_POWER_SUFFIX = String.raw`(?:\s+per\s+${RATE_DENOMINATOR}|\s*\^(?:\s*(?:\(\s*[+−-]?\d+\s*\)|[+−-]?\d+|[a-z]+))?|[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+|\s+(?:squared|cubed)\b)`;
const UNSUPPORTED_UNIT_RATE_OR_POWER = new RegExp(UNIT_RATE_OR_POWER_SUFFIX, 'iu');
export const QUANTITY_UNIT_TOKEN = String.raw`(?:${UNIT_PREFIX}${PREFIX_SEPARATOR}(?:${BASE_UNIT_TOKEN})(?![\p{L}\p{Nd}_])|[A-Za-zΩΩµμ°%]+)(?:\s*[/·*]\s*[A-Za-z0-9ΩΩµμ°%]+)?${UNIT_RATE_OR_POWER_SUFFIX}?`;

const QUANTITY_NUMBER_START = new RegExp(`^${QUANTITY_NUMBER_EXPRESSION}`, 'iu');
const SPELLED_UNIT = new RegExp(`^(${SPELLED_PREFIXES})(?:${PREFIX_SEPARATOR})?([a-z]+)$`);
const TYPED_NUMBER = new RegExp(`^(?:${DIGIT_LITERAL})$`);
const SPOKEN_SIGN = new RegExp(`^(${SPOKEN_SIGNS})\\s+`, 'i');
const SPOKEN_DECIMAL = /^(\d+)\s+point\s+(\d{1,32})$/i;

function normalizeQuantityNumber(rawNumber: string): string | undefined {
  const spokenSign = rawNumber.match(SPOKEN_SIGN);
  const unsigned = spokenSign ? rawNumber.slice(spokenSign[0].length) : rawNumber;
  const normalized = unsigned.replace(/−/g, '-').replace(/^–(?=[\d.])/, '-').replace(/^([+-])\s+/, '$1');
  const decimal = normalized.match(SPOKEN_DECIMAL);
  const literal = decimal ? `${decimal[1]}.${decimal[2]}` : normalized;
  if (!TYPED_NUMBER.test(literal)) return undefined;
  if (!spokenSign) return literal;
  if (/^[+-]/.test(literal)) return undefined;
  return /^(?:negative|minus)$/i.test(spokenSign[1]!) ? `-${literal}` : `+${literal}`;
}

const DIMENSION_SI_UNITS: Record<PhysicalDimension, string> = {
  voltage: 'V',
  current: 'A',
  resistance: 'Ω',
  capacitance: 'F',
  power: 'W',
  frequency: 'Hz',
  time: 's',
  dimensionless: '',
};

const UNSUPPORTED_COMPLEX_PATTERN =
  /(?:^|[0-9.\s])[+-]\s*(?:j|i)\s*[0-9.]+|[0-9.]\s*[ij](?:\b|$)|^\s*[+-]?\s*[ji]\s*[0-9.]+/i;
const UNSUPPORTED_RMS_PEAK_PATTERN =
  /(?:\b(?:rms|peak|p-p|pp)\b|peak[-\s]*to[-\s]*peak|(?:^|\s)ac\b|[TGMkmuµμnpf]?[VAva](?:rms|pp|pk|ac))/i;
const UNSUPPORTED_DB_PATTERN = /\b(?:dB|dBm|dBW|dBV|dBu)\b/i;
const UNSUPPORTED_TEMP_PATTERN = /(?:°\s*[CFK]|kelvin|celsius|fahrenheit)/i;
const UNSUPPORTED_COMPOUND_PATTERN = /[/*·]/;

const PREFERRED_DISPLAY_PREFIXES: readonly PrefixEntry[] = [
  { symbol: 'G', multiplier: 1e9 },
  { symbol: 'M', multiplier: 1e6 },
  { symbol: 'k', multiplier: 1e3 },
  { symbol: '', multiplier: 1 },
  { symbol: 'm', multiplier: 1e-3 },
  { symbol: 'µ', multiplier: 1e-6 },
  { symbol: 'n', multiplier: 1e-9 },
  { symbol: 'p', multiplier: 1e-12 },
];

export interface ParseQuantityOptions {
  readonly expectedDimension?: PhysicalDimension;
  readonly metadata?: QuantityMetadata;
}

function invalidParse(
  outcome: 'invalid' | 'ambiguous' | 'unsupported',
  code: string,
  message: string
): QuantityParseResult {
  return { ok: false, outcome, code, message };
}

/**
 * Normalizes Unicode unit lookalikes (Ohm sign U+2126 -> Ω, Greek mu U+03BC -> µ)
 * while strictly preserving ASCII prefix case (m vs M).
 */
export function normalizeScientificUnitGlyphs(unitText: string): string {
  return unitText.replace(/\u2126/g, 'Ω').replace(/\u03BC/g, 'µ');
}

function resolveUnitString(rawUnitInput: string):
  | {
      readonly ok: true;
      readonly prefix: string;
      readonly multiplier: number;
      readonly baseUnit: string;
      readonly siUnit: string;
      readonly dimension: Exclude<PhysicalDimension, 'dimensionless'>;
    }
  | {
      readonly ok: false;
      readonly outcome: 'invalid' | 'unsupported';
      readonly code: string;
      readonly message: string;
    } {
  const unitRaw = normalizeScientificUnitGlyphs(rawUnitInput.trim());
  if (UNSUPPORTED_DB_PATTERN.test(unitRaw)) {
    return {
      ok: false,
      outcome: 'unsupported',
      code: 'UNSUPPORTED_LOG_UNIT',
      message: `Logarithmic unit "${unitRaw}" is not supported in Phase 2A.`,
    };
  }
  if (UNSUPPORTED_RMS_PEAK_PATTERN.test(unitRaw)) {
    return {
      ok: false,
      outcome: 'unsupported',
      code: 'UNSUPPORTED_SIGNAL_REPRESENTATION',
      message: `RMS/peak representation "${unitRaw}" is not supported in Phase 2A.`,
    };
  }
  if (UNSUPPORTED_TEMP_PATTERN.test(unitRaw)) {
    return {
      ok: false,
      outcome: 'unsupported',
      code: 'UNSUPPORTED_TEMPERATURE_UNIT',
      message: `Temperature unit "${unitRaw}" is not supported in Phase 2A.`,
    };
  }
  if (UNSUPPORTED_UNIT_RATE_OR_POWER.test(unitRaw)) {
    return {
      ok: false,
      outcome: 'unsupported',
      code: 'UNSUPPORTED_UNIT_RATE_OR_POWER',
      message: `Compound or powered unit "${unitRaw}" is unsupported here.`,
    };
  }
  if (UNSUPPORTED_COMPOUND_PATTERN.test(unitRaw)) {
    return {
      ok: false,
      outcome: 'unsupported',
      code: 'UNSUPPORTED_COMPOUND_UNIT',
      message: `Compound unit "${unitRaw}" is not supported in Phase 2A.`,
    };
  }

  // Exact base unit symbol match (no prefix)
  const directSymbol = Object.hasOwn(CASE_SENSITIVE_UNIT_SYMBOLS, unitRaw) ? CASE_SENSITIVE_UNIT_SYMBOLS[unitRaw] : undefined;
  if (directSymbol) {
    return {
      ok: true,
      prefix: '',
      multiplier: 1,
      baseUnit: directSymbol.canonicalSymbol,
      siUnit: DIMENSION_SI_UNITS[directSymbol.dimension],
      dimension: directSymbol.dimension,
    };
  }

  const word = unitRaw.toLowerCase();
  const directWord = Object.hasOwn(WORD_UNIT_ALIASES, word) ? WORD_UNIT_ALIASES[word] : undefined;
  if (directWord) {
    return {
      ok: true,
      prefix: '',
      multiplier: 1,
      baseUnit: directWord.canonicalSymbol,
      siUnit: DIMENSION_SI_UNITS[directWord.dimension],
      dimension: directWord.dimension,
    };
  }

  // Attempt 1-char case-sensitive SI prefix + supported base unit
  const prefixMatch = unitRaw.match(/^([TGMKkmuµnpf])(?:\s*-\s*|\s+)?([A-Za-zΩ]+)$/);
  if (prefixMatch) {
    const symbol = prefixMatch[1]!;
    const rest = prefixMatch[2]!;
    // The uppercase speech alias applies only to K followed by a space and the word ohm(s).
    const prefix = symbol === 'K' && /^K\s+ohms?$/i.test(unitRaw) ? 'k' : symbol;
    const multiplier = PREFIX_MULTIPLIERS.get(prefix);
    const prefixedSymbol =
      (Object.hasOwn(CASE_SENSITIVE_UNIT_SYMBOLS, rest) ? CASE_SENSITIVE_UNIT_SYMBOLS[rest] : undefined) ??
      // Allow common lowercase capacitor shorthand with explicit prefix (e.g., nf, uf, pf)
      (rest === 'f' ? { canonicalSymbol: 'F', dimension: 'capacitance' as const } : undefined);
    const baseWord = rest.toLowerCase();
    const base = prefixedSymbol ?? (Object.hasOwn(WORD_UNIT_ALIASES, baseWord) ? WORD_UNIT_ALIASES[baseWord] : undefined);
    if (multiplier !== undefined && base) {
      return {
        ok: true,
        prefix,
        multiplier,
        baseUnit: base.canonicalSymbol,
        siUnit: DIMENSION_SI_UNITS[base.dimension],
        dimension: base.dimension,
      };
    }
  }

  // Spelled-out English SI prefixes paired with unit words (e.g., "kilohms", "kiloohms", "milliamps", "nanofarads")
  const contractedSpelled = word
    .replace(/^kilohms?$/, (m) => `kilo${m.slice(3)}`)
    .replace(/^megohms?$/, (m) => `mega${m.slice(3)}`);
  const spelledMatch = contractedSpelled.match(SPELLED_UNIT);
  if (spelledMatch) {
    const prefixEntry = SPELLED_PREFIX_MULTIPLIERS[spelledMatch[1]!];
    const alias = spelledMatch[2]!;
    const baseWord = Object.hasOwn(WORD_UNIT_ALIASES, alias) ? WORD_UNIT_ALIASES[alias] : undefined;
    if (prefixEntry && baseWord) {
      return {
        ok: true,
        prefix: prefixEntry.symbol,
        multiplier: prefixEntry.multiplier,
        baseUnit: baseWord.canonicalSymbol,
        siUnit: DIMENSION_SI_UNITS[baseWord.dimension],
        dimension: baseWord.dimension,
      };
    }
  }

  return {
    ok: false,
    outcome: 'unsupported',
    code: 'UNSUPPORTED_UNIT',
    message: `Unit "${unitRaw}" is unsupported or unrecognized in Phase 2A.`,
  };
}

/**
 * Constructs a validated ScientificQuantity from a finite value and unit string.
 */
export function createQuantity(params: {
  readonly value: number;
  readonly unit: string;
  readonly provenance: InputProvenance;
  readonly expectedDimension?: PhysicalDimension;
  readonly metadata?: QuantityMetadata;
}): QuantityParseResult {
  if (typeof params.value !== 'number' || !Number.isFinite(params.value)) {
    return invalidParse('invalid', 'NON_FINITE_QUANTITY', 'Quantity value must be a finite number.');
  }

  const trimmedUnit = normalizeScientificUnitGlyphs(params.unit.trim());
  if (!trimmedUnit) {
    if (params.expectedDimension && params.expectedDimension !== 'dimensionless') {
      return invalidParse(
        'ambiguous',
        'AMBIGUOUS_UNITLESS_INPUT',
        `Ambiguous unitless value (${params.value}); an explicit ${params.expectedDimension} unit is required.`
      );
    }
    if (params.expectedDimension !== 'dimensionless') {
      return invalidParse(
        'ambiguous',
        'AMBIGUOUS_UNITLESS_INPUT',
        `Ambiguous unitless value (${params.value}); specify an explicit physical unit or expect dimensionless.`
      );
    }

    return {
      ok: true,
      quantity: {
        value: params.value,
        unit: '',
        prefix: '',
        baseUnit: '',
        siValue: params.value,
        siUnit: '',
        dimension: 'dimensionless',
        provenance: params.provenance,
        ...(params.metadata ? { metadata: params.metadata } : {}),
      },
    };
  }

  const resolved = resolveUnitString(trimmedUnit);
  if (!resolved.ok) {
    return invalidParse(resolved.outcome, resolved.code, resolved.message);
  }

  const siValue = params.value * resolved.multiplier;
  if (!Number.isFinite(siValue)) {
    return invalidParse(
      'invalid',
      'NON_FINITE_QUANTITY',
      `Normalized SI value overflows finite representation for "${params.value} ${trimmedUnit}".`
    );
  }
  if (params.value !== 0 && siValue === 0) {
    return invalidParse(
      'invalid',
      'NUMERIC_UNDERFLOW',
      `Normalized SI value underflowed finite representation for "${params.value} ${trimmedUnit}".`
    );
  }

  if (params.expectedDimension && resolved.dimension !== params.expectedDimension) {
    return invalidParse(
      'invalid',
      'DIMENSION_MISMATCH',
      `Dimension mismatch: expected ${params.expectedDimension}, got ${resolved.dimension} ("${trimmedUnit}").`
    );
  }

  return {
    ok: true,
    quantity: {
      value: params.value,
      unit: trimmedUnit,
      prefix: resolved.prefix,
      baseUnit: resolved.baseUnit,
      siValue,
      siUnit: resolved.siUnit,
      dimension: resolved.dimension,
      provenance: params.provenance,
      ...(params.metadata ? { metadata: params.metadata } : {}),
    },
  };
}

/**
 * Parses a textual quantity (e.g. "4 kΩ", "100 nF", "4.7 µF", "-10") into a typed ScientificQuantity.
 */
export function parseQuantity(
  rawText: string,
  provenance: InputProvenance = { kind: 'user_input' },
  options: ParseQuantityOptions = {}
): QuantityParseResult {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return invalidParse('invalid', 'INVALID_QUANTITY', 'Quantity string must be non-empty.');
  }

  const trimmed = rawText.trim();

  if (UNSUPPORTED_COMPLEX_PATTERN.test(trimmed)) {
    return invalidParse(
      'unsupported',
      'UNSUPPORTED_COMPLEX_QUANTITY',
      `Complex quantity "${trimmed}" is not supported in Phase 2A.`
    );
  }

  const match = trimmed.match(QUANTITY_NUMBER_START);
  if (!match) {
    return invalidParse('invalid', 'INVALID_QUANTITY', `Could not parse numeric quantity from "${trimmed}".`);
  }

  const literal = normalizeQuantityNumber(match[0]);
  if (literal === undefined) {
    return invalidParse('ambiguous', 'AMBIGUOUS_NUMBER_EXPRESSION', `Write the value in "${trimmed}" as one number with an explicit unit.`);
  }

  const numValue = Number(literal);
  if (!Number.isFinite(numValue)) {
    return invalidParse('invalid', 'NON_FINITE_QUANTITY', `Quantity "${trimmed}" is not a finite number.`);
  }
  if (numValue === 0 && /[1-9]/.test(literal.split(/[eE]/, 1)[0]!)) {
    return invalidParse(
      'invalid',
      'NUMERIC_UNDERFLOW',
      `Quantity "${trimmed}" underflowed finite floating-point representation.`
    );
  }

  const unitPart = trimmed.slice(match[0].length).trimStart().replace(/^-(?=[A-Za-zΩΩµμ])/, '');
  const created = createQuantity({
    value: numValue,
    unit: unitPart,
    provenance: {
      ...provenance,
      rawInput: provenance.rawInput ?? rawText,
    },
    expectedDimension: options.expectedDimension,
    metadata: options.metadata,
  });

  return created;
}

/**
 * Converts a ScientificQuantity to a compatible target unit without losing provenance.
 */
export function convertQuantity(
  quantity: ScientificQuantity,
  targetUnit: string
): QuantityParseResult {
  const trimmedTarget = normalizeScientificUnitGlyphs(targetUnit.trim());
  if (!trimmedTarget) {
    if (quantity.dimension !== 'dimensionless') {
      return invalidParse(
        'invalid',
        'DIMENSION_MISMATCH',
        `Cannot convert ${quantity.dimension} quantity to dimensionless.`
      );
    }
    return { ok: true, quantity };
  }

  const resolved = resolveUnitString(trimmedTarget);
  if (!resolved.ok) {
    return invalidParse(resolved.outcome, resolved.code, resolved.message);
  }
  if (resolved.dimension !== quantity.dimension) {
    return invalidParse(
      'invalid',
      'DIMENSION_MISMATCH',
      `Cannot convert ${quantity.dimension} ("${quantity.unit}") to incompatible dimension ${resolved.dimension} ("${trimmedTarget}").`
    );
  }

  const convertedValue = quantity.siValue / resolved.multiplier;
  if (!Number.isFinite(convertedValue)) {
    return invalidParse('invalid', 'NON_FINITE_QUANTITY', 'Converted value overflows finite representation.');
  }
  if (quantity.siValue !== 0 && convertedValue === 0) {
    return invalidParse(
      'invalid',
      'NUMERIC_UNDERFLOW',
      `Converted value underflowed finite representation when converting "${quantity.unit}" to "${trimmedTarget}".`
    );
  }

  return {
    ok: true,
    quantity: {
      value: convertedValue,
      unit: trimmedTarget,
      prefix: resolved.prefix,
      baseUnit: resolved.baseUnit,
      siValue: quantity.siValue,
      siUnit: resolved.siUnit,
      dimension: quantity.dimension,
      provenance: quantity.provenance,
      ...(quantity.metadata ? { metadata: quantity.metadata } : {}),
    },
  };
}

/**
 * Chooses a clean engineering SI unit representation for a computed SI value.
 */
export function fromSiValue(params: {
  readonly siValue: number;
  readonly dimension: PhysicalDimension;
  readonly provenance: InputProvenance;
  readonly preferredUnit?: string;
  readonly metadata?: QuantityMetadata;
}): QuantityParseResult {
  if (!Number.isFinite(params.siValue)) {
    return invalidParse('invalid', 'NON_FINITE_QUANTITY', 'Computed SI value is non-finite.');
  }

  if (params.dimension === 'dimensionless') {
    return {
      ok: true,
      quantity: {
        value: params.siValue,
        unit: '',
        prefix: '',
        baseUnit: '',
        siValue: params.siValue,
        siUnit: '',
        dimension: 'dimensionless',
        provenance: params.provenance,
        ...(params.metadata ? { metadata: params.metadata } : {}),
      },
    };
  }

  const siUnit = DIMENSION_SI_UNITS[params.dimension];
  const baseQty: ScientificQuantity = {
    value: params.siValue,
    unit: siUnit,
    prefix: '',
    baseUnit: siUnit,
    siValue: params.siValue,
    siUnit,
    dimension: params.dimension,
    provenance: params.provenance,
    ...(params.metadata ? { metadata: params.metadata } : {}),
  };

  if (params.preferredUnit) {
    return convertQuantity(baseQty, params.preferredUnit);
  }

  const absVal = Math.abs(params.siValue);
  if (absVal === 0) {
    return { ok: true, quantity: baseQty };
  }

  for (const prefixEntry of PREFERRED_DISPLAY_PREFIXES) {
    if (absVal >= prefixEntry.multiplier * 0.999999) {
      const scaledUnit = `${prefixEntry.symbol}${siUnit}`;
      return convertQuantity(baseQty, scaledUnit);
    }
  }

  return convertQuantity(baseQty, `p${siUnit}`);
}

export function formatNumericValue(value: number): string {
  if (Object.is(value, -0)) return '0';
  if (Number.isInteger(value) && Math.abs(value) < 1e12) {
    return String(value);
  }
  const rounded = Number(value.toPrecision(6));
  return String(rounded);
}

export function formatQuantity(quantity: ScientificQuantity): string {
  const numStr = formatNumericValue(quantity.value);
  return quantity.unit ? `${numStr} ${quantity.unit}` : numStr;
}

export function areQuantitiesEquivalent(
  q1: ScientificQuantity,
  q2: ScientificQuantity,
  relativeTolerance = 1e-4,
  absoluteTolerance = 1e-18
): { readonly equivalent: boolean; readonly reason?: string } {
  if (q1.dimension !== q2.dimension) {
    return {
      equivalent: false,
      reason: `Dimension mismatch: ${q1.dimension} vs ${q2.dimension}.`,
    };
  }

  if (q1.siValue === q2.siValue) {
    return { equivalent: true };
  }

  const diff = Math.abs(q1.siValue - q2.siValue);
  const maxVal = Math.max(Math.abs(q1.siValue), Math.abs(q2.siValue));

  if (Math.min(Math.abs(q1.siValue), Math.abs(q2.siValue)) === 0) {
    return diff <= absoluteTolerance
      ? { equivalent: true }
      : { equivalent: false, reason: `Value mismatch against zero: ${q1.siValue} vs ${q2.siValue}.` };
  }

  const relDiff = diff / maxVal;
  return relDiff <= relativeTolerance
    ? { equivalent: true }
    : {
        equivalent: false,
        reason: `Relative discrepancy ${(relDiff * 100).toFixed(4)}% exceeds tolerance ${(relativeTolerance * 100).toFixed(4)}%.`,
      };
}
