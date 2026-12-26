import type { PhysicalDimension, ScientificQuantity } from './types.js';
import { areQuantitiesEquivalent, parseQuantity, QUANTITY_NUMBER_EXPRESSION, QUANTITY_UNIT_TOKEN } from './units.js';

export type CanonicalVarLabel = 'Vin' | 'V' | 'I' | 'R' | 'R1' | 'R2' | 'R3' | 'R4' | 'Rf' | 'Rin' | 'C';

export interface ExtractedQuantityEntry {
  readonly quantity: ScientificQuantity;
  readonly label?: CanonicalVarLabel;
  readonly rawMatch: string;
  readonly span: { readonly start: number; readonly end: number };
  readonly repeatCount: number;
}

export interface UnitlessParameterIssue {
  readonly label?: string;
  readonly rawValue: string;
  readonly dimensionHint: PhysicalDimension;
  readonly span: { readonly start: number; readonly end: number };
}

export interface UnsupportedQuantityEntry {
  readonly raw: string;
  readonly reason: string;
  readonly span: { readonly start: number; readonly end: number };
}

export interface ConflictingInputIssue {
  readonly key: string;
  readonly values: readonly string[];
}

export interface LabelDimensionMismatchIssue {
  readonly label: CanonicalVarLabel | string;
  readonly rawMatch: string;
  readonly expectedDimension: PhysicalDimension;
  readonly actualDimension: PhysicalDimension;
  readonly span: { readonly start: number; readonly end: number };
}

export interface NaturalLanguageExtraction {
  readonly quantities: readonly ExtractedQuantityEntry[];
  readonly unitlessParams: readonly UnitlessParameterIssue[];
  readonly quantityIssues: readonly UnsupportedQuantityEntry[];
  readonly unsupportedQuantities: readonly UnsupportedQuantityEntry[];
  readonly conflictingInputs: readonly ConflictingInputIssue[];
  readonly labelDimensionMismatches: readonly LabelDimensionMismatchIssue[];
  readonly hasEqualResistorsHint: boolean;
  readonly hasUnsupportedMultiplicity: boolean;
}

const WORD_COUNTS: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  '2': 2,
  '3': 3,
  '4': 4,
};

const NUMBER_CANDIDATE = new RegExp(String.raw`(?<![\p{L}\p{N}_.])${QUANTITY_NUMBER_EXPRESSION}`, 'giu');
const QUANTITY_UNIT_AFTER_NUMBER = new RegExp(String.raw`^(\s+|-|)(${QUANTITY_UNIT_TOKEN})(?![\p{L}\p{N}_])`, 'iu');

const SIGNAL_QUALIFIER = String.raw`(?:rms|vrms|irms|arms|pp|p-p|peak(?:\s*-\s*to\s*-\s*peak|\s+to\s+peak)?|ac)`;
const SIGNAL_QUALIFIER_TRAILER = new RegExp(String.raw`^\s+(?:\(\s*${SIGNAL_QUALIFIER}\s*\)|${SIGNAL_QUALIFIER}\b)`, 'i');

// A unit alone does not establish DC or instantaneous values. Qualifiers may
// precede the number, label a variable, or describe the waveform separately.
const SIGNAL_REPRESENTATION =
  /\b(?:peak|p[-‐‑–]?p|pk|r\.?m\.?s|root[-\s]mean[-\s]square|[vi]_?(?:p|pk|pp|peak|max|rms)|ac|amplitude)\b/i;
const WAVEFORM =
  /\b(?:sinusoid(?:al)?|sine|waveform|pulsed?|pwm|duty[-\s]cycle|(?:square|triangle|triangular|sawtooth)[-\s]?wave)\b|\b(?:sin|cos)\s*\(/i;
const PHASE_DEPENDENCE =
  /\b(?:phase|phasor|lagging|leading|degrees?|power[-\s]factor)\b|\b(?:lags?|leads?)\s+(?!to\b)|\bpf\s*(?=[:=.\d])|[θφϕ∠°]/i;

export function hasInvertingTopology(message: string): boolean {
  return /\binverting[-\s]+(?:op[-\s]?amp|operational[-\s]amplifier|amplifier|stage|configuration|(?:voltage\s+)?gain)\b/i.test(message)
    && !/\b(?:non[-\s‐‑–]?inverting|differential|difference|summing|instrumentation|integrator|differentiator)\b|\bnot\s+(?:an?\s+)?inverting\b/i.test(message);
}

export function requestsInvertingVoltageGain(message: string): boolean {
  return hasInvertingTopology(message) && /\b(?:gain|a_?v)\b/i.test(message)
    && !/\b(?:noise|current|power|unity|open[-\s]loop|common[-\s]mode)\s+gain\b/i.test(message)
    && !/\b(?:magnitude|dB|decibels?)\b|\b(?:gain|a_?v)\s*(?:of|=|is)\s*[+−-]?\d/i.test(message);
}

const COMPLEX_QUANTITY_REGEX =
  /(?<![A-Za-z0-9_.])(?:[+-]?\d+(?:\.\d+)?\s*[+-]\s*[ji]\s*\d+(?:\.\d+)?|[+-]?[ji]\s*\d+(?:\.\d+)?)(?:\s*[ΩΩA-Za-z]+)?/gi;

const RANGE_QUANTITY_REGEX =
  /(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*(?:-|–|—|\bto\b)\s*(\d+(?:\.\d+)?)\s*(?:[TGMkmuµμnpf]?(?:Hz|Ω|Ω|ohms?|V|v|A|a|F|W|w|s|volts?|amps?|amperes?|watts?|farads?|hertz)\b|[TGMkmuµμnpf]?[ΩΩ])/g;

const LABELED_ASSIGNMENT_PREFIX_REGEX =
  /(?:^|[\s,(;])(v_?in|v_?s|v_?out|vcc|vdd|v|i_?in|i_?r|i|r_?f|r_?in|r_?1|r_?2|r_?3|r_?4|r_?load|rl|r|c_?1|c)\s*(?:=|:|\bis\b|\bof\b)\s*$/i;

const UNITLESS_ASSIGNMENT_REGEX =
  /(?:^|[\s,(;])(v_?in|v|i|r_?f|r_?in|r_?1|r_?2|r_?3|r_?4|r|c)\s*(?:=|:|\bis\b)\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?=\s*(?:[,.;)?!]|$|\band\b|\bwith\b|\bfor\b|\bin\b|\bto\b))/gi;

const UNITLESS_NOUN_REGEX =
  /(?<![A-Za-z0-9_.-])([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s+(resistors?|resistance|capacitors?|capacitance|voltage|current)\b/gi;

const INDUCTANCE_UNIT_REGEX = /^(?:[TGMkmuµμnpf]?H|[TGMkmuµμnpf]?(?:[Hh]enry|[Hh]enries))$/;

const UNSUPPORTED_MULTIPLICITY_PATTERN =
  /\b(?:five|six|seven|eight|nine|ten|eleven|twelve|several|multiple|many|[5-9]|[1-9]\d+)\s+(?:(?:identical|equal|parallel|series)\s+){0,3}(?:\d+(?:\.\d+)?\s*[TGMkmuµμnpf]?(?:Ω|Ω|ohms?|F|farads?)\s+)?(?:(?:identical|equal|parallel|series)\s+){0,3}(?:resistors?|capacitors?|branches?)\b|\b(?:five|six|seven|eight|nine|ten|[5-9]|[1-9]\d+|2|3|4|two|three|four)\s+(?:(?:identical|equal|parallel|series)\s+){0,3}(?:resistors?|capacitors?|branches?)\s+of\b/i;

const NON_UNIT_FOLLOWERS = new Set([
  'point',
  'points',
  'band',
  'bands',
  'order',
  'stage',
  'stages',
  'step',
  'steps',
  'sentence',
  'sentences',
  'way',
  'ways',
  'part',
  'parts',
  'resistor',
  'resistors',
  'capacitor',
  'capacitors',
]);

function normalizeVarLabel(rawLabel: string): CanonicalVarLabel | 'R_load' | undefined {
  const cleaned = rawLabel.replace(/_/g, '').toLowerCase();
  if (cleaned === 'vin') return 'Vin';
  if (cleaned === 'v' || cleaned === 'vs' || cleaned === 'vcc' || cleaned === 'vdd') return 'V';
  if (cleaned === 'i' || cleaned === 'iin' || cleaned === 'ir') return 'I';
  if (cleaned === 'rf') return 'Rf';
  if (cleaned === 'rin') return 'Rin';
  if (cleaned === 'r1') return 'R1';
  if (cleaned === 'r2') return 'R2';
  if (cleaned === 'r3') return 'R3';
  if (cleaned === 'r4') return 'R4';
  if (cleaned === 'rload' || cleaned === 'rl') return 'R_load';
  if (cleaned === 'r') return 'R';
  if (cleaned === 'c' || cleaned === 'c1') return 'C';
  return undefined;
}

function expectedDimensionForCanonicalLabel(label: CanonicalVarLabel): PhysicalDimension {
  if (label === 'Vin' || label === 'V') return 'voltage';
  if (label === 'I') return 'current';
  if (label === 'C') return 'capacitance';
  return 'resistance';
}

function dimensionForLabel(label: string): PhysicalDimension {
  const norm = label.replace(/_/g, '').toLowerCase();
  if (norm === 'vin' || norm === 'v' || norm === 'voltage') return 'voltage';
  if (norm === 'i' || norm === 'current') return 'current';
  if (norm === 'c' || norm === 'capacitor' || norm === 'capacitance') return 'capacitance';
  return 'resistance';
}

function inferRolePhraseLabel(beforeText: string, afterText: string): CanonicalVarLabel | undefined {
  const tail = beforeText.slice(Math.max(0, beforeText.length - 48)).toLowerCase();
  if (/\b(?:feedback|rf)\s*(?:resistor|resistance)?\s*(?:of|is|=|:)?\s*$/.test(tail)) return 'Rf';
  if (/\b(?:input|rin)\s*(?:resistor|resistance)\s*(?:of|is|=|:)?\s*$/.test(tail)) return 'Rin';
  if (/\b(?:upper|top|r1)\s*(?:resistor|resistance)?\s*(?:of|is|=|:)?\s*$/.test(tail)) return 'R1';
  if (/\b(?:lower|bottom|r2)\s*(?:resistor|resistance)?\s*(?:of|is|=|:)?\s*$/.test(tail)) return 'R2';
  if (/\b(?:input\s+voltage|supply\s+voltage|source\s+voltage)\s*(?:of|is|=|:)?\s*$/.test(tail)) return 'Vin';

  const headChunk = afterText.slice(0, 48).split(/[,.;?!\n]|\b(?:and|or|with|for|to|calculate|compute|find|determine)\b/i)[0] ?? '';
  const head = headChunk.toLowerCase();
  if (/^\s*(?:of\s+)?(?:feedback|r_?f)\s*(?:resistor|resistance)\b|^\s*\(\s*(?:feedback|r_?f)\s*\)/.test(head)) return 'Rf';
  if (/^\s*(?:of\s+)?(?:input|r_?in)\s*(?:resistor|resistance)\b|^\s*\(\s*(?:input|r_?in)\s*\)/.test(head)) return 'Rin';
  if (/^\s*(?:of\s+)?(?:upper|top|r_?1)\s*(?:resistor|resistance)\b|^\s*\(\s*(?:upper|top|r_?1)\s*\)/.test(head)) return 'R1';
  if (/^\s*(?:of\s+)?(?:lower|bottom|r_?2)\s*(?:resistor|resistance)\b|^\s*\(\s*(?:lower|bottom|r_?2)\s*\)/.test(head)) return 'R2';
  if (/^\s*(?:dc\s+|input\s+|supply\s+|source\s+)?(?:supply|source|input\s+voltage|supply\s+voltage|source\s+voltage)\b|^\s*\(\s*(?:v_?in|supply|input)\s*\)/.test(head)) return 'Vin';

  return undefined;
}

function detectRepeatCount(beforeText: string, afterText: string): number {
  const beforeTail = beforeText.slice(Math.max(0, beforeText.length - 36)).toLowerCase();
  const afterHead = afterText.slice(0, 32).toLowerCase();
  if (!/^\s*(?:(?:identical|equal|parallel|series)\s+){0,2}resistors?\b/.test(afterHead)) return 1;

  const countMatch = beforeTail.match(/\b(two|three|four|2|3|4)(?:\s+(?:identical|equal|parallel|series)){0,2}\s+$/);
  if (!countMatch) return 1;
  return WORD_COUNTS[countMatch[1]!] ?? 1;
}

function spansOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Extracts explicit physical quantities, labels, unitless ambiguities, unsupported units,
 * and conflicting values from natural-language text while preserving original spans & provenance.
 */
export function extractNaturalLanguageInputs(message: string): NaturalLanguageExtraction {
  const quantities: ExtractedQuantityEntry[] = [];
  const unsupportedQuantities: UnsupportedQuantityEntry[] = [];
  const quantityIssues: UnsupportedQuantityEntry[] = [];
  const unitlessParams: UnitlessParameterIssue[] = [];
  const labelDimensionMismatches: LabelDimensionMismatchIssue[] = [];
  const consumedSpans: Array<{ start: number; end: number }> = [];
  const qualifiedSignal = SIGNAL_REPRESENTATION.test(message) || WAVEFORM.test(message) || PHASE_DEPENDENCE.test(message);

  // 1. Detect complex impedances/phasors first (unsupported)
  for (const match of message.matchAll(COMPLEX_QUANTITY_REGEX)) {
    if (match.index === undefined) continue;
    const raw = match[0];
    const span = { start: match.index, end: match.index + raw.length };
    consumedSpans.push(span);
    unsupportedQuantities.push({
      raw,
      reason: 'Complex quantities or phasors are not supported in deterministic Phase 2B execution.',
      span,
    });
  }

  // 1b. Detect ambiguous value ranges (e.g. "4-6 kΩ", "4 to 6 kΩ") so bounds are never collapsed
  for (const match of message.matchAll(RANGE_QUANTITY_REGEX)) {
    if (match.index === undefined) continue;
    const raw = match[0];
    const span = { start: match.index, end: match.index + raw.length };
    if (consumedSpans.some((s) => spansOverlap(s, span))) continue;
    consumedSpans.push(span);
    unsupportedQuantities.push({
      raw,
      reason: `Ambiguous range "${raw}" cannot be reduced to a single component value.`,
      span,
    });
  }

  // 2. Scan candidate quantities with unit suffixes
  const numbers = new RegExp(NUMBER_CANDIDATE);
  for (let match = numbers.exec(message); match; match = numbers.exec(message)) {
    let spanStart = match.index;
    let rawNumber = match[0];
    const numberEnd = spanStart + rawNumber.length;
    const unitMatch = message.slice(numberEnd).match(QUANTITY_UNIT_AFTER_NUMBER);
    if (!unitMatch) continue;
    let rawUnit = unitMatch[2]!;
    let spanEnd = numberEnd + unitMatch[0].length;

    // Never misread unspaced decade/plural years or shorthands like "1990s" or "4s" as seconds without prefix/space
    if (!unitMatch[1] && rawUnit === 's') {
      continue;
    }

    // Consume case-insensitive representation qualifier trailers (e.g. "12 V RMS", "12V PEAK", "12 V P-P", "12 V peak-to-peak")
    const qualifierMatch = message.slice(spanEnd).match(SIGNAL_QUALIFIER_TRAILER);
    if (qualifierMatch) {
      rawUnit += qualifierMatch[0];
      spanEnd += qualifierMatch[0].length;
    }
    if (rawNumber.includes('(')) {
      spanEnd += message.slice(spanEnd).match(/^(?:\s*\))+/)?.[0].length ?? 0;
    }
    // An exponent in a unit suffix must never start a new numeric expression.
    numbers.lastIndex = spanEnd;

    // A count before a complete resistance and resistor noun belongs to the existing topology syntax.
    const afterText = message.slice(spanEnd);
    const leadingCount = rawNumber.match(/^(?:two|three|four|[234])\s+/i)?.[0];
    if (leadingCount && detectRepeatCount(leadingCount, afterText) > 1) {
      const component = parseQuantity(message.slice(spanStart + leadingCount.length, spanEnd));
      if (component.ok && component.quantity.dimension === 'resistance') {
        spanStart += leadingCount.length;
        rawNumber = rawNumber.slice(leadingCount.length);
      }
    }
    const span = { start: spanStart, end: spanEnd };
    if (consumedSpans.some((s) => spansOverlap(s, span))) continue;
    const rawMatch = message.slice(spanStart, spanEnd);
    const firstWord = rawUnit.split(/\s+/)[0] ?? '';
    if (NON_UNIT_FOLLOWERS.has(firstWord.toLowerCase())) continue;

    const beforeText = message.slice(0, span.start);

    if (INDUCTANCE_UNIT_REGEX.test(rawUnit)) {
      consumedSpans.push(span);
      unsupportedQuantities.push({
        raw: rawMatch,
        reason: `Inductance unit "${rawUnit}" is outside the supported RC/resistive formula set.`,
        span,
      });
      continue;
    }

    const labelMatch = beforeText.match(LABELED_ASSIGNMENT_PREFIX_REGEX);
    const parsedLabel = labelMatch ? normalizeVarLabel(labelMatch[1]!) : undefined;

    const parsed = parseQuantity(rawMatch, {
      kind: 'user_input',
      sourceLabel: 'user_message',
      rawInput: rawMatch,
      sourceSpan: span,
    });

    if (!parsed.ok) {
      if (parsed.code === 'UNSUPPORTED_UNIT_RATE_OR_POWER') {
        consumedSpans.push(span);
        quantityIssues.push({
          raw: rawMatch,
          reason: `"${rawMatch}" uses a compound unit or a unit raised to a power. Provide a value with an explicit compatible unit.`,
          span,
        });
        continue;
      }
      if (parsed.outcome !== 'unsupported' && parseQuantity(`1 ${rawUnit}`).ok) {
        consumedSpans.push(span);
        quantityIssues.push({ raw: rawMatch, reason: parsed.message, span });
        continue;
      }
      if (parsed.outcome === 'unsupported') {
        // Detect bare SI-prefix shorthand (e.g. "4k resistor", "R = 4k") missing a base unit symbol
        if (/^[TGMkmunpf]$/.test(rawUnit) && (parsedLabel || /^\s*(?:resistors?|capacitors?)\b/i.test(afterText))) {
          consumedSpans.push(span);
          unitlessParams.push({
            ...(parsedLabel && parsedLabel !== 'R_load' ? { label: parsedLabel } : {}),
            rawValue: rawMatch,
            dimensionHint: parsedLabel ? expectedDimensionForCanonicalLabel(parsedLabel === 'R_load' ? 'R' : parsedLabel) : 'resistance',
            span,
          });
          continue;
        }

        // Treat "-3 dB" / "3 dB" immediately preceding cutoff/corner/frequency/point as a filter definition qualifier, not a numeric dB input
        if (
          /^db$/i.test(rawUnit) &&
          Math.abs(Number(rawNumber.replace(/−/g, '-'))) === 3 &&
          /^\s+(?:cutoff|cut-off|corner|break|bandwidth|frequency|point)\b/i.test(afterText)
        ) {
          consumedSpans.push(span);
          continue;
        }

        // Distinguish ordinary prose words after a number (e.g. "3 parallel") from real physical/unsupported units
        const isExplicitUnsupportedUnit =
          /(?:\b(?:rms|peak|p-p|pp)\b|peak[-\s]*to[-\s]*peak|(?:^|\s|\()ac\b|vpp|vpk|arms|irms|vrms|db|dbm|°|kelvin|celsius|fahrenheit|[/·*])/i.test(
            rawUnit
          );
        if (isExplicitUnsupportedUnit || parsed.code === 'UNSUPPORTED_SIGNAL_REPRESENTATION') {
          consumedSpans.push(span);
          unsupportedQuantities.push({
            raw: rawMatch,
            reason: parsed.message,
            span,
          });
        }
      }
      continue;
    }

    if (qualifiedSignal && (parsed.quantity.dimension === 'voltage' || parsed.quantity.dimension === 'current')) {
      consumedSpans.push(span);
      unsupportedQuantities.push({
        raw: rawMatch,
        reason: 'Waveform or phase information prevents treating this value as DC or instantaneous.',
        span,
      });
      continue;
    }

    if (parsedLabel === 'R_load') {
      consumedSpans.push(span);
      unsupportedQuantities.push({
        raw: rawMatch,
        reason: 'Loaded circuit parameter detected.',
        span,
      });
      continue;
    }

    // Validate explicit variable labels against physical dimensions (e.g. "V = 4 kΩ, R = 12 V")
    if (parsedLabel) {
      const expectedDim = expectedDimensionForCanonicalLabel(parsedLabel);
      if (parsed.quantity.dimension !== expectedDim) {
        consumedSpans.push(span);
        labelDimensionMismatches.push({
          label: parsedLabel,
          rawMatch,
          expectedDimension: expectedDim,
          actualDimension: parsed.quantity.dimension,
          span,
        });
        continue;
      }
    }

    const inferredLabel = parsedLabel ?? inferRolePhraseLabel(beforeText, afterText);
    const repeatCount = detectRepeatCount(beforeText, afterText);

    consumedSpans.push(span);
    quantities.push({
      quantity: parsed.quantity,
      ...(inferredLabel ? { label: inferredLabel } : {}),
      rawMatch,
      span,
      repeatCount,
    });
  }

  // 3. Detect explicit labeled unitless parameters (e.g. "R = 10", "Rf = 10")
  for (const match of message.matchAll(UNITLESS_ASSIGNMENT_REGEX)) {
    if (match.index === undefined) continue;
    const rawLabel = match[1]!;
    const rawValue = match[2]!;
    const valStart = match.index + match[0].lastIndexOf(rawValue);
    const span = { start: valStart, end: valStart + rawValue.length };
    if (consumedSpans.some((s) => spansOverlap(s, span))) continue;

    unitlessParams.push({
      label: rawLabel,
      rawValue,
      dimensionHint: dimensionForLabel(rawLabel),
      span,
    });
  }

  // 4. Detect noun-tagged unitless parameters (e.g. "across a 4 resistor")
  for (const match of message.matchAll(UNITLESS_NOUN_REGEX)) {
    if (match.index === undefined) continue;
    const rawValue = match[1]!;
    const noun = match[2]!;
    const span = { start: match.index, end: match.index + rawValue.length };
    if (consumedSpans.some((s) => spansOverlap(s, span))) continue;

    unitlessParams.push({
      rawValue,
      dimensionHint: dimensionForLabel(noun),
      span,
    });
  }

  // 5. Detect conflicting values assigned to the same explicit variable label
  const byLabel = new Map<CanonicalVarLabel, ExtractedQuantityEntry[]>();
  for (const entry of quantities) {
    if (!entry.label) continue;
    const list = byLabel.get(entry.label) ?? [];
    list.push(entry);
    byLabel.set(entry.label, list);
  }

  const conflictingInputs: ConflictingInputIssue[] = [];
  for (const [label, entries] of byLabel.entries()) {
    if (entries.length < 2) continue;
    const first = entries[0]!;
    const hasConflict = entries.slice(1).some((other) => !areQuantitiesEquivalent(first.quantity, other.quantity).equivalent);
    if (hasConflict) {
      conflictingInputs.push({
        key: label,
        values: entries.map((e) => e.rawMatch),
      });
    }
  }

  const hasEqualResistorsHint =
    /\b(?:equal(?:[-\s]+resistance|[-\s]+resistors?)?|identical\s+resistors?)\b/i.test(message);

  const hasUnsupportedMultiplicity = UNSUPPORTED_MULTIPLICITY_PATTERN.test(message);

  return {
    quantities,
    unitlessParams,
    quantityIssues,
    unsupportedQuantities,
    conflictingInputs,
    labelDimensionMismatches,
    hasEqualResistorsHint,
    hasUnsupportedMultiplicity,
  };
}
