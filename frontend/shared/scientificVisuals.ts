import {
  VISUAL_SCHEMA_VERSION,
  type CircuitDiagramPayload,
  type ScientificChartPayload,
  type SignalWaveformPayload,
  type SupportedCalculatorFormulaId,
} from './visualContracts.js';

export type CalculatorDimension =
  | 'voltage'
  | 'current'
  | 'resistance'
  | 'capacitance'
  | 'power'
  | 'frequency'
  | 'time'
  | 'dimensionless';

export interface CalculatorFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly dimension: CalculatorDimension;
  readonly placeholder: string;
  readonly isList?: boolean;
}

export interface CalculatorDefinitionSpec {
  readonly formulaId: SupportedCalculatorFormulaId;
  readonly name: string;
  readonly formulaDisplay: string;
  readonly fields: readonly CalculatorFieldSpec[];
  readonly outputDimension: CalculatorDimension;
  readonly outputSiUnit: string;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
}

export type CalculatorEvaluationResult =
  | {
      readonly ok: true;
      readonly formulaId: SupportedCalculatorFormulaId;
      readonly siValue: number;
      readonly siUnit: string;
      readonly formattedValue: string;
      readonly outputDimension: CalculatorDimension;
    }
  | {
      readonly ok: false;
      readonly formulaId: SupportedCalculatorFormulaId;
      readonly error: string;
    };

const SI_PREFIX_MAP: Readonly<Record<string, number>> = {
  T: 1e12,
  G: 1e9,
  M: 1e6,
  k: 1e3,
  m: 1e-3,
  u: 1e-6,
  µ: 1e-6,
  μ: 1e-6,
  n: 1e-9,
  p: 1e-12,
  f: 1e-15,
};

const UNIT_DIMENSION_MAP: Readonly<Record<string, { readonly dimension: CalculatorDimension; readonly canonical: string }>> = {
  V: { dimension: 'voltage', canonical: 'V' },
  v: { dimension: 'voltage', canonical: 'V' },
  A: { dimension: 'current', canonical: 'A' },
  a: { dimension: 'current', canonical: 'A' },
  'Ω': { dimension: 'resistance', canonical: 'Ω' },
  'Ω': { dimension: 'resistance', canonical: 'Ω' },
  ohm: { dimension: 'resistance', canonical: 'Ω' },
  ohms: { dimension: 'resistance', canonical: 'Ω' },
  F: { dimension: 'capacitance', canonical: 'F' },
  W: { dimension: 'power', canonical: 'W' },
  w: { dimension: 'power', canonical: 'W' },
  Hz: { dimension: 'frequency', canonical: 'Hz' },
  hz: { dimension: 'frequency', canonical: 'Hz' },
  s: { dimension: 'time', canonical: 's' },
};

const DIMENSION_DEFAULT_UNIT: Readonly<Record<CalculatorDimension, string>> = {
  voltage: 'V',
  current: 'A',
  resistance: 'Ω',
  capacitance: 'F',
  power: 'W',
  frequency: 'Hz',
  time: 's',
  dimensionless: '',
};

/**
 * Browser-safe SI quantity parser preserving case-sensitive prefixes (mΩ vs MΩ).
 */
export function parseCalculatorQuantity(
  raw: string,
  expectedDimension: CalculatorDimension
): { readonly ok: true; readonly siValue: number } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Value is required.' };
  }
  if (trimmed.length > 120) {
    return { ok: false, error: 'Input exceeds maximum allowed length (120 chars).' };
  }

  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: `Invalid numeric format "${trimmed}".` };
  }

  const numericValue = Number(match[1]);
  if (!Number.isFinite(numericValue)) {
    return { ok: false, error: 'Value must be finite (overflow).' };
  }
  const mantissa = match[1]!.split(/[eE]/)[0]!;
  if (numericValue === 0 && /[1-9]/.test(mantissa)) {
    return { ok: false, error: `Value "${trimmed}" underflowed finite floating-point range.` };
  }

  const unitPart = match[2]!.trim();
  if (!unitPart) {
    if (expectedDimension === 'dimensionless') {
      return { ok: true, siValue: numericValue };
    }
    return { ok: false, error: `Missing unit for ${expectedDimension} (expected e.g. ${DIMENSION_DEFAULT_UNIT[expectedDimension]}).` };
  }

  // Direct base unit match
  if (Object.hasOwn(UNIT_DIMENSION_MAP, unitPart)) {
    const spec = UNIT_DIMENSION_MAP[unitPart]!;
    if (spec.dimension !== expectedDimension) {
      return { ok: false, error: `Unit "${unitPart}" is ${spec.dimension}, expected ${expectedDimension}.` };
    }
    return { ok: true, siValue: numericValue };
  }

  // Case-sensitive SI prefix + base unit
  const prefix = unitPart[0]!;
  const baseUnit = unitPart.slice(1);
  if (Object.hasOwn(SI_PREFIX_MAP, prefix) && Object.hasOwn(UNIT_DIMENSION_MAP, baseUnit)) {
    const spec = UNIT_DIMENSION_MAP[baseUnit]!;
    if (spec.dimension !== expectedDimension) {
      return { ok: false, error: `Unit "${unitPart}" is ${spec.dimension}, expected ${expectedDimension}.` };
    }
    const siValue = numericValue * SI_PREFIX_MAP[prefix]!;
    if (!Number.isFinite(siValue)) {
      return { ok: false, error: `Scaled value "${trimmed}" overflows finite SI range.` };
    }
    if (numericValue !== 0 && siValue === 0) {
      return { ok: false, error: `Scaled value "${trimmed}" underflows finite SI range.` };
    }
    return { ok: true, siValue };
  }

  return { ok: false, error: `Unsupported unit "${unitPart}" for ${expectedDimension}.` };
}

export function formatEngineeringValue(siValue: number, siUnit: string): string {
  if (!Number.isFinite(siValue)) return 'Invalid';
  if (siValue === 0) return siUnit ? `0 ${siUnit}` : '0';
  if (!siUnit) {
    return Number(siValue.toPrecision(4)).toString();
  }

  const abs = Math.abs(siValue);
  const tiers: readonly { readonly prefix: string; readonly factor: number }[] = [
    { prefix: 'G', factor: 1e9 },
    { prefix: 'M', factor: 1e6 },
    { prefix: 'k', factor: 1e3 },
    { prefix: '', factor: 1 },
    { prefix: 'm', factor: 1e-3 },
    { prefix: 'µ', factor: 1e-6 },
    { prefix: 'n', factor: 1e-9 },
    { prefix: 'p', factor: 1e-12 },
  ];

  for (const tier of tiers) {
    if (abs >= tier.factor) {
      const scaled = siValue / tier.factor;
      const rounded = Number(scaled.toPrecision(4));
      return `${rounded} ${tier.prefix}${siUnit}`;
    }
  }
  return `${siValue.toExponential(3)} ${siUnit}`;
}

export const CALCULATOR_DEFINITIONS: Readonly<Record<SupportedCalculatorFormulaId, CalculatorDefinitionSpec>> = {
  elec_ohms_law_voltage: {
    formulaId: 'elec_ohms_law_voltage',
    name: "Ohm's Law — Voltage",
    formulaDisplay: 'V = I × R',
    fields: [
      { key: 'I', label: 'Current (I)', dimension: 'current', placeholder: 'e.g. 2 mA' },
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 4.7 kΩ' },
    ],
    outputDimension: 'voltage',
    outputSiUnit: 'V',
    assumptions: ['Linear ohmic resistor (R >= 0) under passive sign convention.'],
    limitations: ['Inapplicable to nonlinear devices (diodes, transistors).'],
  },
  elec_ohms_law_current: {
    formulaId: 'elec_ohms_law_current',
    name: "Ohm's Law — Current",
    formulaDisplay: 'I = V / R',
    fields: [
      { key: 'V', label: 'Voltage (V)', dimension: 'voltage', placeholder: 'e.g. 5 V' },
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 1 kΩ' },
    ],
    outputDimension: 'current',
    outputSiUnit: 'A',
    assumptions: ['Linear ohmic resistor with strictly positive resistance (R > 0).'],
    limitations: ['R = 0 Ω represents an ideal short circuit (singular).'],
  },
  elec_ohms_law_resistance: {
    formulaId: 'elec_ohms_law_resistance',
    name: "Ohm's Law — Resistance",
    formulaDisplay: 'R = V / I',
    fields: [
      { key: 'V', label: 'Voltage (V)', dimension: 'voltage', placeholder: 'e.g. 12 V' },
      { key: 'I', label: 'Current (I)', dimension: 'current', placeholder: 'e.g. 10 mA' },
    ],
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    assumptions: ['Non-zero current (I != 0) with passive sign polarity (V/I >= 0).'],
    limitations: ['Zero current yields indeterminate resistance.'],
  },
  elec_power_resistive_vr: {
    formulaId: 'elec_power_resistive_vr',
    name: 'Resistive Power (V, R)',
    formulaDisplay: 'P = V² / R',
    fields: [
      { key: 'V', label: 'Voltage (V)', dimension: 'voltage', placeholder: 'e.g. 12 V' },
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 100 Ω' },
    ],
    outputDimension: 'power',
    outputSiUnit: 'W',
    assumptions: ['Purely resistive linear load with R > 0 and DC/instantaneous voltage.'],
    limitations: ['Does not check resistor package thermal rating.'],
  },
  elec_power_resistive_ir: {
    formulaId: 'elec_power_resistive_ir',
    name: 'Resistive Power (I, R)',
    formulaDisplay: 'P = I² × R',
    fields: [
      { key: 'I', label: 'Current (I)', dimension: 'current', placeholder: 'e.g. 20 mA' },
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 220 Ω' },
    ],
    outputDimension: 'power',
    outputSiUnit: 'W',
    assumptions: ['Purely resistive load with R >= 0.'],
    limitations: ['Does not model thermal derating or self-heating.'],
  },
  elec_series_resistance: {
    formulaId: 'elec_series_resistance',
    name: 'Series Equivalent Resistance',
    formulaDisplay: 'R_eq = R₁ + R₂ + ...',
    fields: [
      { key: 'resistors', label: 'Resistors (comma-separated)', dimension: 'resistance', placeholder: 'e.g. 1 kΩ, 2.2 kΩ', isList: true },
    ],
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    assumptions: ['Linear passive resistors connected purely in series (R_i >= 0).'],
    limitations: ['Does not account for parasitic inductance or parallel branches.'],
  },
  elec_parallel_resistance: {
    formulaId: 'elec_parallel_resistance',
    name: 'Parallel Equivalent Resistance',
    formulaDisplay: '1/R_eq = 1/R₁ + 1/R₂ + ...',
    fields: [
      { key: 'resistors', label: 'Resistors (comma-separated)', dimension: 'resistance', placeholder: 'e.g. 1 kΩ, 1 kΩ', isList: true },
    ],
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    assumptions: ['Linear passive resistors connected across the same two nodes (R_i >= 0).'],
    limitations: ['Any 0 Ω branch yields an ideal 0 Ω short across the parallel network.'],
  },
  elec_voltage_divider_unloaded: {
    formulaId: 'elec_voltage_divider_unloaded',
    name: 'Unloaded Voltage Divider',
    formulaDisplay: 'V_out = V_in × R₂ / (R₁ + R₂)',
    fields: [
      { key: 'Vin', label: 'Input Voltage (Vin)', dimension: 'voltage', placeholder: 'e.g. 5 V' },
      { key: 'R1', label: 'Top Resistor (R1)', dimension: 'resistance', placeholder: 'e.g. 10 kΩ' },
      { key: 'R2', label: 'Bottom Resistor (R2)', dimension: 'resistance', placeholder: 'e.g. 10 kΩ' },
    ],
    outputDimension: 'voltage',
    outputSiUnit: 'V',
    assumptions: ['Ideal unloaded divider (zero load current drawn from V_out), R1 + R2 > 0.'],
    limitations: ['Inaccurate if a finite load resistance is connected to V_out.'],
  },
  elec_rc_time_constant: {
    formulaId: 'elec_rc_time_constant',
    name: 'RC Time Constant',
    formulaDisplay: 'τ = R × C',
    fields: [
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 10 kΩ' },
      { key: 'C', label: 'Capacitance (C)', dimension: 'capacitance', placeholder: 'e.g. 100 nF' },
    ],
    outputDimension: 'time',
    outputSiUnit: 's',
    assumptions: ['First-order ideal lumped R and C with R >= 0, C >= 0.'],
    limitations: ['Assumes negligible source impedance and zero load conductance.'],
  },
  elec_rc_cutoff_frequency: {
    formulaId: 'elec_rc_cutoff_frequency',
    name: 'First-Order RC Cutoff Frequency (-3 dB)',
    formulaDisplay: 'f_c = 1 / (2π R C)',
    fields: [
      { key: 'R', label: 'Resistance (R)', dimension: 'resistance', placeholder: 'e.g. 1 kΩ' },
      { key: 'C', label: 'Capacitance (C)', dimension: 'capacitance', placeholder: 'e.g. 100 nF' },
    ],
    outputDimension: 'frequency',
    outputSiUnit: 'Hz',
    assumptions: ['Ideal single-pole passive RC network with R > 0 and C > 0.'],
    limitations: ['Applies to unloaded single-pole stages only.'],
  },
  elec_inverting_opamp_gain: {
    formulaId: 'elec_inverting_opamp_gain',
    name: 'Ideal Inverting Op-Amp Gain',
    formulaDisplay: 'A_v = -R_f / R_in',
    fields: [
      { key: 'Rf', label: 'Feedback Resistor (Rf)', dimension: 'resistance', placeholder: 'e.g. 10 kΩ' },
      { key: 'Rin', label: 'Input Resistor (Rin)', dimension: 'resistance', placeholder: 'e.g. 1 kΩ' },
    ],
    outputDimension: 'dimensionless',
    outputSiUnit: '',
    assumptions: ['Ideal op-amp with infinite open-loop gain and virtual ground within linear rails.'],
    limitations: ['Does not model supply-rail saturation, slew rate, or GBW rolloff.'],
  },
};

/**
 * Evaluates a supported deterministic calculator locally in browser or server
 * without issuing any external LLM calls.
 */
export function evaluateInteractiveCalculator(
  formulaId: SupportedCalculatorFormulaId,
  rawInputs: Readonly<Record<string, string>>
): CalculatorEvaluationResult {
  const def = CALCULATOR_DEFINITIONS[formulaId];
  if (!def) {
    return { ok: false, formulaId, error: 'Unsupported calculator formula.' };
  }

  const parsedScalars: Record<string, number> = {};
  const parsedLists: Record<string, number[]> = {};

  for (const field of def.fields) {
    const rawVal = rawInputs[field.key] ?? '';
    if (field.isList) {
      const parts = rawVal.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length < 2) {
        return { ok: false, formulaId, error: `${field.label} requires at least two comma-separated values.` };
      }
      if (parts.length > 32) {
        return { ok: false, formulaId, error: `${field.label} exceeds maximum of 32 items.` };
      }
      const listVals: number[] = [];
      for (const part of parts) {
        const parsed = parseCalculatorQuantity(part, field.dimension);
        if (!parsed.ok) return { ok: false, formulaId, error: parsed.error };
        listVals.push(parsed.siValue);
      }
      parsedLists[field.key] = listVals;
    } else {
      const parsed = parseCalculatorQuantity(rawVal, field.dimension);
      if (!parsed.ok) return { ok: false, formulaId, error: `${field.label}: ${parsed.error}` };
      parsedScalars[field.key] = parsed.siValue;
    }
  }

  let siValue = 0;
  let expectNonZero = false;
  switch (formulaId) {
    case 'elec_ohms_law_voltage': {
      if (parsedScalars.R! < 0) return { ok: false, formulaId, error: 'Resistance R must be >= 0.' };
      expectNonZero = parsedScalars.I! !== 0 && parsedScalars.R! !== 0;
      siValue = parsedScalars.I! * parsedScalars.R!;
      break;
    }
    case 'elec_ohms_law_current': {
      if (parsedScalars.R! <= 0) return { ok: false, formulaId, error: 'Resistance R must be > 0 (R = 0 is singular).' };
      expectNonZero = parsedScalars.V! !== 0;
      siValue = parsedScalars.V! / parsedScalars.R!;
      break;
    }
    case 'elec_ohms_law_resistance': {
      if (parsedScalars.I! === 0) return { ok: false, formulaId, error: 'Current I cannot be 0 A when solving R = V / I.' };
      expectNonZero = parsedScalars.V! !== 0;
      siValue = parsedScalars.V! / parsedScalars.I!;
      if (siValue < 0) return { ok: false, formulaId, error: 'Opposite V and I polarities yield negative passive resistance.' };
      break;
    }
    case 'elec_power_resistive_vr': {
      if (parsedScalars.R! <= 0) return { ok: false, formulaId, error: 'Resistance R must be > 0 in P = V² / R.' };
      expectNonZero = parsedScalars.V! !== 0;
      siValue = (parsedScalars.V! * parsedScalars.V!) / parsedScalars.R!;
      break;
    }
    case 'elec_power_resistive_ir': {
      if (parsedScalars.R! < 0) return { ok: false, formulaId, error: 'Resistance R must be >= 0.' };
      expectNonZero = parsedScalars.I! !== 0 && parsedScalars.R! !== 0;
      siValue = parsedScalars.I! * parsedScalars.I! * parsedScalars.R!;
      break;
    }
    case 'elec_series_resistance': {
      const list = parsedLists.resistors!;
      if (list.some((r) => r < 0)) return { ok: false, formulaId, error: 'All resistances must be >= 0.' };
      expectNonZero = list.some((r) => r > 0);
      siValue = list.reduce((acc, r) => acc + r, 0);
      break;
    }
    case 'elec_parallel_resistance': {
      const list = parsedLists.resistors!;
      if (list.some((r) => r <= 0)) {
        return {
          ok: false,
          formulaId,
          error: list.some((r) => r === 0)
            ? 'Unsupported singular boundary: parallel branch cannot be 0 Ω in conductance-sum formula.'
            : 'All parallel resistances must be strictly positive (R_i > 0).',
        };
      }
      expectNonZero = true;
      if (list.length === 2) {
        siValue = (list[0]! * list[1]!) / (list[0]! + list[1]!);
      } else {
        const invSum = list.reduce((acc, r) => acc + 1 / r, 0);
        siValue = 1 / invSum;
      }
      break;
    }
    case 'elec_voltage_divider_unloaded': {
      if (parsedScalars.R1! < 0 || parsedScalars.R2! < 0 || parsedScalars.R1! + parsedScalars.R2! <= 0) {
        return { ok: false, formulaId, error: 'R1 and R2 must be >= 0 with R1 + R2 > 0.' };
      }
      expectNonZero = parsedScalars.Vin! !== 0 && parsedScalars.R2! !== 0;
      siValue = parsedScalars.Vin! * (parsedScalars.R2! / (parsedScalars.R1! + parsedScalars.R2!));
      break;
    }
    case 'elec_rc_time_constant': {
      if (parsedScalars.R! <= 0 || parsedScalars.C! <= 0) {
        return { ok: false, formulaId, error: 'Resistance R and capacitance C must both be strictly positive (R > 0, C > 0).' };
      }
      expectNonZero = true;
      siValue = parsedScalars.R! * parsedScalars.C!;
      break;
    }
    case 'elec_rc_cutoff_frequency': {
      if (parsedScalars.R! <= 0 || parsedScalars.C! <= 0) {
        return { ok: false, formulaId, error: 'R and C must both be > 0.' };
      }
      expectNonZero = true;
      siValue = 1 / (2 * Math.PI * parsedScalars.R! * parsedScalars.C!);
      break;
    }
    case 'elec_inverting_opamp_gain': {
      if (parsedScalars.Rf! < 0 || parsedScalars.Rin! <= 0) {
        return { ok: false, formulaId, error: 'Rf must be >= 0 and Rin must be > 0.' };
      }
      expectNonZero = parsedScalars.Rf! !== 0;
      siValue = -parsedScalars.Rf! / parsedScalars.Rin!;
      break;
    }
  }

  if (!Number.isFinite(siValue)) {
    return { ok: false, formulaId, error: 'Computed result overflows finite range.' };
  }
  if (expectNonZero && siValue === 0) {
    return { ok: false, formulaId, error: 'Computed result underflowed floating-point precision.' };
  }

  return {
    ok: true,
    formulaId,
    siValue,
    siUnit: def.outputSiUnit,
    formattedValue: formatEngineeringValue(siValue, def.outputSiUnit),
    outputDimension: def.outputDimension,
  };
}

function assertPositiveFinite(val: number, name: string): void {
  if (!Number.isFinite(val) || val <= 0) {
    throw new RangeError(`${name} must be a finite positive number.`);
  }
}

function assertValidPointCount(count: number): void {
  if (!Number.isInteger(count) || count < 11 || count > 200) {
    throw new RangeError('pointCount must be an integer between 11 and 200.');
  }
}

/**
 * Generates deterministic theoretical magnitude response (dB) for an ideal
 * first-order RC low-pass filter on a logarithmic frequency axis.
 */
export function generateRcLowPassResponse(
  rOhms: number,
  cFarads: number,
  pointCount = 49
): ScientificChartPayload {
  assertPositiveFinite(rOhms, 'Resistance R');
  assertPositiveFinite(cFarads, 'Capacitance C');
  assertValidPointCount(pointCount);

  const fc = 1 / (2 * Math.PI * rOhms * cFarads);
  const fMin = fc / 100;
  const fMax = fc * 100;
  if (!Number.isFinite(fc) || fc <= 0 || !Number.isFinite(fMin) || fMin <= 0 || !Number.isFinite(fMax)) {
    throw new RangeError('Frequency range overflows or underflows finite bounds.');
  }

  const points = Array.from({ length: pointCount }, (_, idx) => {
    const ratio = idx / (pointCount - 1);
    const freq = fMin * Math.pow(fMax / fMin, ratio);
    const mag = 1 / Math.sqrt(1 + Math.pow(freq / fc, 2));
    const db = 20 * Math.log10(mag);
    return { x: Number(freq.toPrecision(5)), y: Number(db.toFixed(3)) };
  });

  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    chartKind: 'frequency_response',
    provenance: 'theoretical_computed',
    xAxis: { label: 'Frequency', unit: 'Hz', scale: 'log' },
    yAxis: { label: 'Magnitude', unit: 'dB', scale: 'linear' },
    series: [
      {
        id: 'mag_db',
        label: '|H(jf)| (dB)',
        unit: 'dB',
        colorToken: 'mint',
        points,
      },
    ],
    annotations: [
      {
        x: Number(fc.toPrecision(4)),
        y: -3.01,
        label: `fc = ${formatEngineeringValue(fc, 'Hz')}`,
      },
    ],
    assumptions: [
      `Ideal unloaded single-pole RC low-pass filter (R = ${formatEngineeringValue(rOhms, 'Ω')}, C = ${formatEngineeringValue(cFarads, 'F')}).`,
    ],
  };
}

/**
 * Generates deterministic theoretical magnitude response (dB) for an ideal
 * first-order RC high-pass filter on a logarithmic frequency axis.
 */
export function generateRcHighPassResponse(
  rOhms: number,
  cFarads: number,
  pointCount = 49
): ScientificChartPayload {
  assertPositiveFinite(rOhms, 'Resistance R');
  assertPositiveFinite(cFarads, 'Capacitance C');
  assertValidPointCount(pointCount);

  const fc = 1 / (2 * Math.PI * rOhms * cFarads);
  const fMin = fc / 100;
  const fMax = fc * 100;
  if (!Number.isFinite(fc) || fc <= 0 || !Number.isFinite(fMin) || fMin <= 0 || !Number.isFinite(fMax)) {
    throw new RangeError('Frequency range overflows or underflows finite bounds.');
  }

  const points = Array.from({ length: pointCount }, (_, idx) => {
    const ratio = idx / (pointCount - 1);
    const freq = fMin * Math.pow(fMax / fMin, ratio);
    const u = freq / fc;
    const mag = u / Math.sqrt(1 + u * u);
    const db = 20 * Math.log10(mag);
    return { x: Number(freq.toPrecision(5)), y: Number(db.toFixed(3)) };
  });

  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    chartKind: 'frequency_response',
    provenance: 'theoretical_computed',
    xAxis: { label: 'Frequency', unit: 'Hz', scale: 'log' },
    yAxis: { label: 'Magnitude', unit: 'dB', scale: 'linear' },
    series: [
      {
        id: 'mag_db',
        label: '|H(jf)| (dB)',
        unit: 'dB',
        colorToken: 'indigo',
        points,
      },
    ],
    annotations: [
      {
        x: Number(fc.toPrecision(4)),
        y: -3.01,
        label: `fc = ${formatEngineeringValue(fc, 'Hz')}`,
      },
    ],
    assumptions: [
      `Ideal unloaded single-pole RC high-pass filter (R = ${formatEngineeringValue(rOhms, 'Ω')}, C = ${formatEngineeringValue(cFarads, 'F')}).`,
    ],
  };
}

/**
 * Generates deterministic RC step charging or discharging transient curve over 0..5*tau.
 */
export function generateRcTransientResponse(
  rOhms: number,
  cFarads: number,
  vInitialOrTarget: number,
  mode: 'charging' | 'discharging',
  pointCount = 51
): ScientificChartPayload {
  assertPositiveFinite(rOhms, 'Resistance R');
  assertPositiveFinite(cFarads, 'Capacitance C');
  if (!Number.isFinite(vInitialOrTarget)) throw new RangeError('Voltage must be finite.');
  assertValidPointCount(pointCount);

  const tau = rOhms * cFarads;
  const tMax = 5 * tau;
  if (!Number.isFinite(tau) || tau <= 0 || !Number.isFinite(tMax)) {
    throw new RangeError('Time constant overflows or underflows finite bounds.');
  }

  const points = Array.from({ length: pointCount }, (_, idx) => {
    const t = (tMax * idx) / (pointCount - 1);
    const v =
      mode === 'charging'
        ? vInitialOrTarget * (1 - Math.exp(-t / tau))
        : vInitialOrTarget * Math.exp(-t / tau);
    return { x: Number((t * 1000).toPrecision(5)), y: Number(v.toFixed(4)) };
  });

  const vAtTau = mode === 'charging' ? vInitialOrTarget * (1 - Math.exp(-1)) : vInitialOrTarget * Math.exp(-1);

  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    chartKind: 'transient',
    provenance: 'theoretical_computed',
    xAxis: { label: 'Time', unit: 'ms', scale: 'linear' },
    yAxis: { label: 'Capacitor Voltage', unit: 'V', scale: 'linear' },
    series: [
      {
        id: 'vc_t',
        label: mode === 'charging' ? 'vC(t) Charging' : 'vC(t) Discharging',
        unit: 'V',
        colorToken: 'mint',
        points,
      },
    ],
    annotations: [
      {
        x: Number((tau * 1000).toPrecision(4)),
        y: Number(vAtTau.toFixed(3)),
        label: `τ = ${formatEngineeringValue(tau, 's')}`,
      },
    ],
    assumptions: [
      `Ideal step response with τ = RC = ${formatEngineeringValue(tau, 's')}.`,
    ],
  };
}

/**
 * Generates deterministic continuous-sampled or discrete-time stem sinusoidal waveform.
 */
export function generateSinusoidalWaveform(params: {
  readonly amplitude: number;
  readonly frequencyHz: number;
  readonly phaseDeg?: number;
  readonly dcOffset?: number;
  readonly cycles?: number;
  readonly representation?: 'continuous_sampled' | 'discrete_stem';
  readonly sampleCount?: number;
}): SignalWaveformPayload {
  const amp = params.amplitude;
  const freq = Math.max(1e-6, params.frequencyHz);
  const phaseRad = ((params.phaseDeg ?? 0) * Math.PI) / 180;
  const dc = params.dcOffset ?? 0;
  const cycles = Math.min(5, Math.max(1, params.cycles ?? 2));
  const period = 1 / freq;
  const totalTime = cycles * period;
  const representation = params.representation ?? 'continuous_sampled';
  const count = Math.min(200, Math.max(12, params.sampleCount ?? (representation === 'discrete_stem' ? 24 : 80)));

  const samples = Array.from({ length: count }, (_, idx) => {
    const t = (totalTime * idx) / (count - 1);
    const y = dc + amp * Math.sin(2 * Math.PI * freq * t + phaseRad);
    return { t: Number((t * 1000).toPrecision(5)), y: Number(y.toFixed(4)) };
  });

  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    representation,
    provenance: 'theoretical_computed',
    xAxis: { label: 'Time', unit: 'ms' },
    yAxis: { label: 'Voltage', unit: 'V' },
    signals: [
      {
        id: 'sig_1',
        label: `v(t) = ${dc !== 0 ? `${dc} + ` : ''}${amp}·sin(2π·${formatEngineeringValue(freq, 'Hz')}·t)`,
        colorToken: 'mint',
        amplitude: amp,
        frequencyHz: freq,
        period,
        phaseDeg: params.phaseDeg ?? 0,
        dcOffset: dc,
        quantityKind: 'peak',
        samples,
      },
    ],
    assumptions: ['Amplitude specified as peak (not RMS) unless otherwise noted.'],
  };
}

/**
 * Generates ideal linear ohmic V-I characteristic curve.
 */
export function generateLinearViCharacteristic(rOhms: number, vMax = 10): ScientificChartPayload {
  const safeR = Math.max(1e-6, rOhms);
  const points = Array.from({ length: 21 }, (_, idx) => {
    const v = (vMax * idx) / 20;
    const i = v / safeR;
    return { x: Number(v.toFixed(3)), y: Number(i.toPrecision(5)) };
  });

  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    chartKind: 'vi_characteristic',
    provenance: 'theoretical_computed',
    xAxis: { label: 'Voltage V', unit: 'V', scale: 'linear' },
    yAxis: { label: 'Current I', unit: 'A', scale: 'linear' },
    series: [
      {
        id: 'vi_ohmic',
        label: `Ohmic I = V / ${formatEngineeringValue(safeR, 'Ω')}`,
        unit: 'A',
        colorToken: 'indigo',
        points,
      },
    ],
    assumptions: ['Ideal linear time-invariant resistor at constant temperature.'],
  };
}

export function buildRcLowPassSchematic(rValue = 'R', cValue = 'C'): CircuitDiagramPayload {
  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    provenance: 'canonical_educational',
    viewBox: { width: 460, height: 220 },
    components: [
      {
        id: 'Vin',
        type: 'terminal',
        label: 'Vin',
        x: 60,
        y: 80,
        terminals: [{ id: 'out', x: 60, y: 80, polarity: 'in' }],
      },
      {
        id: 'R1',
        type: 'resistor',
        label: 'R',
        value: rValue,
        x: 170,
        y: 80,
        rotation: 0,
        terminals: [
          { id: 'a', x: 130, y: 80 },
          { id: 'b', x: 210, y: 80 },
        ],
      },
      {
        id: 'C1',
        type: 'capacitor',
        label: 'C',
        value: cValue,
        x: 280,
        y: 130,
        rotation: 90,
        terminals: [
          { id: 'a', x: 280, y: 100 },
          { id: 'b', x: 280, y: 160 },
        ],
      },
      {
        id: 'Vout',
        type: 'terminal',
        label: 'Vout',
        x: 380,
        y: 80,
        terminals: [{ id: 'in', x: 380, y: 80, polarity: 'out' }],
      },
      {
        id: 'GND',
        type: 'ground',
        label: 'GND',
        x: 280,
        y: 185,
        terminals: [{ id: 'gnd', x: 280, y: 180, polarity: 'gnd' }],
      },
    ],
    wires: [
      { id: 'w1', from: { componentId: 'Vin', terminalId: 'out' }, to: { componentId: 'R1', terminalId: 'a' } },
      { id: 'w2', from: { componentId: 'R1', terminalId: 'b' }, to: { componentId: 'Vout', terminalId: 'in' }, netLabel: 'Vout' },
      { id: 'w3', from: { componentId: 'R1', terminalId: 'b' }, to: { componentId: 'C1', terminalId: 'a' }, waypoints: [{ x: 280, y: 80 }] },
      { id: 'w4', from: { componentId: 'C1', terminalId: 'b' }, to: { componentId: 'GND', terminalId: 'gnd' } },
    ],
    junctions: [{ x: 280, y: 80, netLabel: 'Vout' }],
    notes: ['Canonical first-order passive RC low-pass topology (unloaded).'],
  };
}

export function buildRcHighPassSchematic(rValue = 'R', cValue = 'C'): CircuitDiagramPayload {
  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    provenance: 'canonical_educational',
    viewBox: { width: 460, height: 220 },
    components: [
      {
        id: 'Vin',
        type: 'terminal',
        label: 'Vin',
        x: 60,
        y: 80,
        terminals: [{ id: 'out', x: 60, y: 80, polarity: 'in' }],
      },
      {
        id: 'C1',
        type: 'capacitor',
        label: 'C',
        value: cValue,
        x: 170,
        y: 80,
        rotation: 0,
        terminals: [
          { id: 'a', x: 140, y: 80 },
          { id: 'b', x: 200, y: 80 },
        ],
      },
      {
        id: 'R1',
        type: 'resistor',
        label: 'R',
        value: rValue,
        x: 280,
        y: 130,
        rotation: 90,
        terminals: [
          { id: 'a', x: 280, y: 90 },
          { id: 'b', x: 280, y: 170 },
        ],
      },
      {
        id: 'Vout',
        type: 'terminal',
        label: 'Vout',
        x: 380,
        y: 80,
        terminals: [{ id: 'in', x: 380, y: 80, polarity: 'out' }],
      },
      {
        id: 'GND',
        type: 'ground',
        label: 'GND',
        x: 280,
        y: 190,
        terminals: [{ id: 'gnd', x: 280, y: 185, polarity: 'gnd' }],
      },
    ],
    wires: [
      { id: 'w1', from: { componentId: 'Vin', terminalId: 'out' }, to: { componentId: 'C1', terminalId: 'a' } },
      { id: 'w2', from: { componentId: 'C1', terminalId: 'b' }, to: { componentId: 'Vout', terminalId: 'in' }, netLabel: 'Vout' },
      { id: 'w3', from: { componentId: 'C1', terminalId: 'b' }, to: { componentId: 'R1', terminalId: 'a' }, waypoints: [{ x: 280, y: 80 }] },
      { id: 'w4', from: { componentId: 'R1', terminalId: 'b' }, to: { componentId: 'GND', terminalId: 'gnd' } },
    ],
    junctions: [{ x: 280, y: 80, netLabel: 'Vout' }],
    notes: ['Canonical first-order passive RC high-pass topology (unloaded).'],
  };
}

export function buildVoltageDividerSchematic(r1Value = 'R1', r2Value = 'R2', vinValue = 'Vin'): CircuitDiagramPayload {
  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    provenance: 'canonical_educational',
    viewBox: { width: 420, height: 270 },
    components: [
      {
        id: 'Vs',
        type: 'voltage_source',
        label: 'Vin',
        value: vinValue,
        x: 90,
        y: 135,
        terminals: [
          { id: 'pos', x: 90, y: 100, polarity: '+' },
          { id: 'neg', x: 90, y: 170, polarity: '-' },
        ],
      },
      {
        id: 'R1',
        type: 'resistor',
        label: 'R1',
        value: r1Value,
        x: 220,
        y: 90,
        rotation: 90,
        terminals: [
          { id: 'a', x: 220, y: 50 },
          { id: 'b', x: 220, y: 130 },
        ],
      },
      {
        id: 'R2',
        type: 'resistor',
        label: 'R2',
        value: r2Value,
        x: 220,
        y: 180,
        rotation: 90,
        terminals: [
          { id: 'a', x: 220, y: 140 },
          { id: 'b', x: 220, y: 220 },
        ],
      },
      {
        id: 'Vout',
        type: 'terminal',
        label: 'Vout',
        x: 330,
        y: 135,
        terminals: [{ id: 'out', x: 330, y: 135, polarity: 'out' }],
      },
      {
        id: 'GND',
        type: 'ground',
        label: 'GND',
        x: 220,
        y: 245,
        terminals: [{ id: 'gnd', x: 220, y: 240, polarity: 'gnd' }],
      },
    ],
    wires: [
      { id: 'w1', from: { componentId: 'Vs', terminalId: 'pos' }, to: { componentId: 'R1', terminalId: 'a' }, waypoints: [{ x: 90, y: 50 }] },
      { id: 'w2', from: { componentId: 'R1', terminalId: 'b' }, to: { componentId: 'R2', terminalId: 'a' } },
      { id: 'w3', from: { componentId: 'R1', terminalId: 'b' }, to: { componentId: 'Vout', terminalId: 'out' }, waypoints: [{ x: 220, y: 135 }], netLabel: 'Vout' },
      { id: 'w4', from: { componentId: 'Vs', terminalId: 'neg' }, to: { componentId: 'R2', terminalId: 'b' }, waypoints: [{ x: 90, y: 220 }] },
      { id: 'w5', from: { componentId: 'R2', terminalId: 'b' }, to: { componentId: 'GND', terminalId: 'gnd' } },
    ],
    junctions: [
      { x: 220, y: 135, netLabel: 'Vout' },
      { x: 220, y: 220 },
    ],
    notes: ['Canonical unloaded resistive voltage divider.'],
  };
}

export function buildInvertingOpAmpSchematic(rinValue = 'Rin', rfValue = 'Rf'): CircuitDiagramPayload {
  return {
    schemaVersion: VISUAL_SCHEMA_VERSION,
    provenance: 'canonical_educational',
    viewBox: { width: 500, height: 260 },
    components: [
      {
        id: 'Vin',
        type: 'terminal',
        label: 'Vin',
        x: 60,
        y: 120,
        terminals: [{ id: 'out', x: 60, y: 120, polarity: 'in' }],
      },
      {
        id: 'Rin',
        type: 'resistor',
        label: 'Rin',
        value: rinValue,
        x: 150,
        y: 120,
        rotation: 0,
        terminals: [
          { id: 'a', x: 110, y: 120 },
          { id: 'b', x: 190, y: 120 },
        ],
      },
      {
        id: 'Rf',
        type: 'resistor',
        label: 'Rf',
        value: rfValue,
        x: 290,
        y: 55,
        rotation: 0,
        terminals: [
          { id: 'a', x: 250, y: 55 },
          { id: 'b', x: 330, y: 55 },
        ],
      },
      {
        id: 'U1',
        type: 'opamp',
        label: 'Op-Amp',
        x: 290,
        y: 135,
        terminals: [
          { id: 'inv', x: 250, y: 120, polarity: '-' },
          { id: 'noninv', x: 250, y: 150, polarity: '+' },
          { id: 'out', x: 340, y: 135, polarity: 'out' },
        ],
      },
      {
        id: 'Vout',
        type: 'terminal',
        label: 'Vout',
        x: 440,
        y: 135,
        terminals: [{ id: 'in', x: 440, y: 135, polarity: 'out' }],
      },
      {
        id: 'GND',
        type: 'ground',
        label: 'GND',
        x: 220,
        y: 205,
        terminals: [{ id: 'gnd', x: 220, y: 200, polarity: 'gnd' }],
      },
    ],
    wires: [
      { id: 'w1', from: { componentId: 'Vin', terminalId: 'out' }, to: { componentId: 'Rin', terminalId: 'a' } },
      { id: 'w2', from: { componentId: 'Rin', terminalId: 'b' }, to: { componentId: 'U1', terminalId: 'inv' } },
      { id: 'w3', from: { componentId: 'U1', terminalId: 'inv' }, to: { componentId: 'Rf', terminalId: 'a' }, waypoints: [{ x: 220, y: 120 }, { x: 220, y: 55 }] },
      { id: 'w4', from: { componentId: 'Rf', terminalId: 'b' }, to: { componentId: 'U1', terminalId: 'out' }, waypoints: [{ x: 370, y: 55 }, { x: 370, y: 135 }] },
      { id: 'w5', from: { componentId: 'U1', terminalId: 'out' }, to: { componentId: 'Vout', terminalId: 'in' }, netLabel: 'Vout' },
      { id: 'w6', from: { componentId: 'U1', terminalId: 'noninv' }, to: { componentId: 'GND', terminalId: 'gnd' }, waypoints: [{ x: 220, y: 150 }] },
    ],
    junctions: [
      { x: 220, y: 120 },
      { x: 370, y: 135, netLabel: 'Vout' },
    ],
    notes: ['Ideal inverting operational amplifier stage (virtual ground at inverting input).'],
  };
}
