import type {
  ExpectedNumericalResult,
  QuantityRepresentation,
} from '../schema/evalTypes.js';

export interface IndependentParsedQuantity {
  readonly rawValue: number;
  readonly rawUnit: string;
  readonly prefix: string;
  readonly baseUnit: string;
  readonly dimension: string;
  readonly siValue: number;
}

export interface IndependentExtractedClaim {
  readonly rawText: string;
  readonly label?: string;
  readonly quantity: IndependentParsedQuantity;
  readonly representation?: QuantityRepresentation;
  readonly negated: boolean;
}

const SI_PREFIX_FACTORS: Readonly<Record<string, number>> = {
  T: 1e12,
  G: 1e9,
  M: 1e6,
  k: 1e3,
  m: 1e-3,
  u: 1e-6,
  'µ': 1e-6,
  'μ': 1e-6,
  n: 1e-9,
  p: 1e-12,
  f: 1e-15,
};

const BASE_UNIT_DIMENSIONS: Readonly<Record<string, { readonly canonical: string; readonly dimension: string }>> = {
  V: { canonical: 'V', dimension: 'voltage' },
  volt: { canonical: 'V', dimension: 'voltage' },
  volts: { canonical: 'V', dimension: 'voltage' },
  A: { canonical: 'A', dimension: 'current' },
  amp: { canonical: 'A', dimension: 'current' },
  amps: { canonical: 'A', dimension: 'current' },
  ampere: { canonical: 'A', dimension: 'current' },
  amperes: { canonical: 'A', dimension: 'current' },
  'Ω': { canonical: 'Ω', dimension: 'resistance' },
  'Ω': { canonical: 'Ω', dimension: 'resistance' },
  ohm: { canonical: 'Ω', dimension: 'resistance' },
  ohms: { canonical: 'Ω', dimension: 'resistance' },
  F: { canonical: 'F', dimension: 'capacitance' },
  farad: { canonical: 'F', dimension: 'capacitance' },
  farads: { canonical: 'F', dimension: 'capacitance' },
  H: { canonical: 'H', dimension: 'inductance' },
  henry: { canonical: 'H', dimension: 'inductance' },
  henries: { canonical: 'H', dimension: 'inductance' },
  Hz: { canonical: 'Hz', dimension: 'frequency' },
  hertz: { canonical: 'Hz', dimension: 'frequency' },
  W: { canonical: 'W', dimension: 'power' },
  watt: { canonical: 'W', dimension: 'power' },
  watts: { canonical: 'W', dimension: 'power' },
  s: { canonical: 's', dimension: 'time' },
  sec: { canonical: 's', dimension: 'time' },
  secs: { canonical: 's', dimension: 'time' },
  second: { canonical: 's', dimension: 'time' },
  seconds: { canonical: 's', dimension: 'time' },
  'V/V': { canonical: 'V/V', dimension: 'gain_ratio' },
  'A/A': { canonical: 'A/A', dimension: 'gain_ratio' },
  '%': { canonical: '%', dimension: 'percentage' },
  dB: { canonical: 'dB', dimension: 'decibel' },
  rad: { canonical: 'rad', dimension: 'angle' },
  deg: { canonical: 'deg', dimension: 'angle' },
  '°': { canonical: 'deg', dimension: 'angle' },
  degree: { canonical: 'deg', dimension: 'angle' },
  degrees: { canonical: 'deg', dimension: 'angle' },
};

/** Parse a unit string with case-sensitive SI prefix support. */
export function parseIndependentUnit(rawUnit: string):
  | { readonly ok: true; readonly prefix: string; readonly baseUnit: string; readonly dimension: string; readonly factor: number }
  | { readonly ok: false; readonly reason: string } {
  const cleaned = rawUnit
    .trim()
    .replace(/\\(?:text|mathrm)\{([^}]*)\}/g, '$1')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\mu/g, 'µ')
    .replace(/Ω/g, 'Ω')
    .trim();

  if (!cleaned) {
    return { ok: false, reason: 'Empty unit string.' };
  }

  // Exact base unit match first (must check before prefix stripping so "V", "m" aren't confused)
  const direct = BASE_UNIT_DIMENSIONS[cleaned] ?? BASE_UNIT_DIMENSIONS[cleaned.toLowerCase() === 'hz' ? 'Hz' : ''];
  if (BASE_UNIT_DIMENSIONS[cleaned]) {
    const info = BASE_UNIT_DIMENSIONS[cleaned]!;
    return {
      ok: true,
      prefix: '',
      baseUnit: info.canonical,
      dimension: info.dimension,
      factor: cleaned === '%' ? 0.01 : 1,
    };
  }
  if (cleaned === 'hz') {
    return { ok: false, reason: `Unit "${rawUnit}" must preserve SI case ("Hz").` };
  }
  void direct;

  // Check 1-char case-sensitive SI prefix + known base unit
  const firstChar = cleaned[0]!;
  const rest = cleaned.slice(1);
  if (firstChar in SI_PREFIX_FACTORS && rest in BASE_UNIT_DIMENSIONS) {
    const info = BASE_UNIT_DIMENSIONS[rest]!;
    if (info.canonical === '%' || info.canonical === 'dB' || info.canonical === 'V/V' || info.canonical === 'A/A') {
      return { ok: false, reason: `Prefix "${firstChar}" is not valid on "${rest}".` };
    }
    return {
      ok: true,
      prefix: firstChar,
      baseUnit: info.canonical,
      dimension: info.dimension,
      factor: SI_PREFIX_FACTORS[firstChar]!,
    };
  }

  // Handle "V_rms", "Vrms", "mV_pp", etc.
  const suffixMatch = cleaned.match(/^([TGMkmuµμnpf]?)(V|A|W)(?:_?(?:rms|pk-pk|pp|pk|peak))$/i);
  if (suffixMatch) {
    const prefix = suffixMatch[1] ?? '';
    const base = suffixMatch[2]!.toUpperCase();
    const factor = prefix ? (SI_PREFIX_FACTORS[prefix] ?? 0) : 1;
    const info = BASE_UNIT_DIMENSIONS[base];
    if (factor > 0 && info) {
      return {
        ok: true,
        prefix,
        baseUnit: info.canonical,
        dimension: info.dimension,
        factor,
      };
    }
  }

  return { ok: false, reason: `Unsupported or invalid unit "${rawUnit}".` };
}

export function parseIndependentQuantity(
  rawValue: number,
  rawUnit: string
): { readonly ok: true; readonly quantity: IndependentParsedQuantity } | { readonly ok: false; readonly reason: string } {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    return { ok: false, reason: 'Quantity value is not finite.' };
  }
  const unitResult = parseIndependentUnit(rawUnit);
  if (!unitResult.ok) return unitResult;
  return {
    ok: true,
    quantity: {
      rawValue,
      rawUnit: rawUnit.trim(),
      prefix: unitResult.prefix,
      baseUnit: unitResult.baseUnit,
      dimension: unitResult.dimension,
      siValue: rawValue * unitResult.factor,
    },
  };
}

/**
 * Validate whether any two entries in groundTruth.expectedResults contradict
 * each other for the same variable and representation.
 */
export function findContradictoryReferenceEntry(
  entries: readonly ExpectedNumericalResult[]
): string | null {
  const byKey = new Map<string, { readonly entry: ExpectedNumericalResult; readonly parsed: IndependentParsedQuantity }>();

  for (const entry of entries) {
    const normVar = entry.variable.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const rep = entry.representation ?? 'dc_or_instantaneous';
    const key = `${normVar}::${rep}`;
    const parsedRes = parseIndependentQuantity(entry.value, entry.unit);
    if (!parsedRes.ok) continue;

    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { entry, parsed: parsedRes.quantity });
      continue;
    }

    if (prev.parsed.dimension !== parsedRes.quantity.dimension) {
      return `Contradictory expectedResults for "${entry.variable}": incompatible dimensions "${prev.parsed.dimension}" and "${parsedRes.quantity.dimension}".`;
    }

    const prevUnit = parseIndependentUnit(prev.entry.unit);
    const currUnit = parseIndependentUnit(entry.unit);
    const prevTol =
      (prev.entry.absTolerance ?? 0) * (prevUnit.ok ? prevUnit.factor : 1) +
      prev.entry.relTolerance * Math.abs(prev.parsed.siValue);
    const currTol =
      (entry.absTolerance ?? 0) * (currUnit.ok ? currUnit.factor : 1) +
      entry.relTolerance * Math.abs(parsedRes.quantity.siValue);
    const allowedGap = Math.max(prevTol, currTol, 1e-12);

    if (Math.abs(prev.parsed.siValue - parsedRes.quantity.siValue) > allowedGap) {
      return `Contradictory expectedResults for "${entry.variable}": ${prev.entry.value} ${prev.entry.unit} conflicts with ${entry.value} ${entry.unit}.`;
    }
  }

  return null;
}

function preprocessResponseText(raw: string): string {
  return raw
    .replace(/\\boxed\{([^}]*)\}/g, ' $1 ')
    .replace(/\\(?:text|mathrm)\{([^}]*)\}/g, '$1')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\mu/g, 'µ')
    .replace(/\\approx/g, '=')
    .replace(/\\times\s*10\^\{?([+-]?\d+)\}?/g, 'e$1')
    .replace(/×\s*10\^?\{?([+-]?\d+)\}?/g, 'e$1')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
}

function inferRepresentation(contextWindow: string, rawUnit: string): QuantityRepresentation | undefined {
  const combined = `${contextWindow} ${rawUnit}`.toLowerCase();
  if (/(?:pk-pk|peak-to-peak|v_?pp|vpp|i_?pp)/.test(combined)) return 'peak_to_peak';
  if (/(?:v_?rms|i_?rms|\brms\b)/.test(combined)) return 'rms';
  if (/(?:v_?pk|i_?pk|\bpeak\b)/.test(combined)) return 'peak';
  if (/(?:\bdc\b)/.test(combined)) return 'dc_or_instantaneous';
  return undefined;
}

const NEGATION_CUES = /\b(?:not|never|incorrect(?:ly)?|wrong(?:ly)?|instead of|rather than|do not|don't)\s+$/i;

/**
 * Independently extract candidate numerical claims with physical units from
 * assistant prose/equations without relying on ARC's production claimExtractor.
 */
export function extractIndependentClaimsFromText(rawText: string): IndependentExtractedClaim[] {
  const text = preprocessResponseText(rawText);
  const claims: IndependentExtractedClaim[] = [];
  const tokenRegex =
    /([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:([TGMkmuµμnpf]?(?:V\/V|A\/A|Hz|dB|rad|deg|°|degrees|degree|ohms|ohm|volts|volt|amperes|ampere|amps|amp|farads|farad|henries|henry|watts|watt|seconds|second|secs|sec|V|A|Ω|Ω|F|H|W|s|%))(?:\s*(?:rms|pk-pk|pp|peak))?)(?![A-Za-z0-9_])/g;

  for (const match of text.matchAll(tokenRegex)) {
    const numStr = match[1];
    const unitStr = match[2];
    if (!numStr || !unitStr) continue;

    const val = Number(numStr);
    const parsed = parseIndependentQuantity(val, unitStr);
    if (!parsed.ok) continue;

    const idx = match.index ?? 0;
    const prefixWindow = text.slice(Math.max(0, idx - 64), idx);
    const suffixWindow = text.slice(idx, Math.min(text.length, idx + match[0].length + 24));

    // Look back only to the start of the current clause (after ',', ';', '\n', ':', or '. ')
    const clauseParts = prefixWindow.split(/(?:[,;\n:]|\.\s+)/);
    const clausePrefix = clauseParts[clauseParts.length - 1] ?? '';
    const isIntermediateOperand = /^\s*(?:[*·×/+]|\s-\s)/.test(text.slice(idx + match[0].length));

    let label: string | undefined;
    if (!isIntermediateOperand && /(?:=|≈)\s*$/.test(clausePrefix)) {
      const chainedLhs = clausePrefix.match(
        /^\s*(?:[-•]\s*)?(?:(?:while|and|then|so|where|with|for)\s+)?(\|?[A-Za-z][A-Za-z0-9_().|]{0,20}\|?)\s*(?:=|≈)/
      );
      if (chainedLhs?.[1]) {
        label = chainedLhs[1];
      } else {
        const directAssign = clausePrefix.match(/(\|?[A-Za-z][A-Za-z0-9_().|]{0,20}\|?)\s*(?:=|≈)\s*$/);
        if (directAssign?.[1]) {
          label = directAssign[1];
        }
      }
    }

    claims.push({
      rawText: match[0].trim(),
      ...(label ? { label } : {}),
      quantity: parsed.quantity,
      representation: inferRepresentation(`${clausePrefix} ${label ?? ''} ${suffixWindow}`, unitStr),
      negated: NEGATION_CUES.test(prefixWindow),
    });
  }

  return claims;
}

export function compareExpectedToClaim(
  expected: ExpectedNumericalResult,
  claim: IndependentExtractedClaim
): {
  readonly match: boolean;
  readonly reason?: 'dimension_mismatch' | 'scale_mismatch' | 'sign_mismatch' | 'representation_mismatch' | 'numerical_mismatch';
} {
  const expParsed = parseIndependentQuantity(expected.value, expected.unit);
  if (!expParsed.ok) {
    return { match: false, reason: 'dimension_mismatch' };
  }

  const expQ = expParsed.quantity;
  const actQ = claim.quantity;

  if (expQ.dimension !== actQ.dimension) {
    return { match: false, reason: 'dimension_mismatch' };
  }

  if (
    expected.representation &&
    claim.representation &&
    expected.representation !== claim.representation
  ) {
    return { match: false, reason: 'representation_mismatch' };
  }

  if ((expQ.siValue > 0 && actQ.siValue < 0) || (expQ.siValue < 0 && actQ.siValue > 0)) {
    return { match: false, reason: 'sign_mismatch' };
  }

  const unitInfo = parseIndependentUnit(expected.unit);
  const absTolSi = (expected.absTolerance ?? 0) * (unitInfo.ok ? unitInfo.factor : 1);
  const allowedDelta = absTolSi + expected.relTolerance * Math.abs(expQ.siValue);
  const diff = Math.abs(actQ.siValue - expQ.siValue);

  if (diff <= Math.max(allowedDelta, 1e-15)) {
    return { match: true };
  }

  // Detect pure SI prefix/scale errors (e.g. 1e3x, 1e6x, 1e-3x off on same mantissa)
  if (expQ.siValue !== 0 && actQ.siValue !== 0) {
    const ratio = Math.abs(actQ.siValue / expQ.siValue);
    const log10 = Math.log10(ratio);
    const nearestPow3 = Math.round(log10 / 3) * 3;
    if (nearestPow3 !== 0 && Math.abs(log10 - nearestPow3) < 0.02) {
      return { match: false, reason: 'scale_mismatch' };
    }
  }

  return { match: false, reason: 'numerical_mismatch' };
}
