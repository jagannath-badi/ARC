import type { FormulaDefinition } from './types.js';

const NON_SIMULATION_NOTE =
  'Ideal lumped analytical model only; does not simulate complete circuits, parasitics, or SPICE models.';

const FORMULA_REGISTRY_ENTRIES: Readonly<Record<string, FormulaDefinition>> = {
  elec_ohms_law_voltage: {
    id: 'elec_ohms_law_voltage',
    name: "Ohm's Law — Voltage",
    scientificMeaning: 'Calculates voltage drop across a linear passive resistor from current and resistance.',
    latex: 'V = I \\cdot R',
    requiredInputs: [
      { name: 'I', label: 'Current', dimension: 'current', description: 'Branch current through the resistor' },
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Ohmic resistance (R >= 0)' },
    ],
    outputDimension: 'voltage',
    outputSiUnit: 'V',
    applicabilityConditions: ['Linear time-invariant ohmic resistor (R >= 0) under passive sign convention.'],
    domainRestrictions: ['Resistance R must be >= 0.', 'Signed current I is allowed.'],
    assumptions: ['Constant resistance independent of current, voltage, or temperature.'],
    limitations: ['Inapplicable to nonlinear devices (diodes, transistors, varistors).', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      const r = inputs.scalars.R!;
      if (r.siValue < 0) {
        return { applicable: false, reason: 'Passive resistance R cannot be negative.' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return inputs.scalars.I!.siValue * inputs.scalars.R!.siValue;
    },
  },

  elec_ohms_law_current: {
    id: 'elec_ohms_law_current',
    name: "Ohm's Law — Current",
    scientificMeaning: 'Calculates current through a linear passive resistor from applied voltage and resistance.',
    latex: 'I = \\frac{V}{R}',
    requiredInputs: [
      { name: 'V', label: 'Voltage', dimension: 'voltage', description: 'Voltage across the resistor' },
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Ohmic resistance (R > 0)' },
    ],
    outputDimension: 'current',
    outputSiUnit: 'A',
    applicabilityConditions: ['Linear ohmic resistor with strictly positive resistance (R > 0).'],
    domainRestrictions: ['Resistance R must be > 0 (R = 0 is singular).', 'Signed voltage V is allowed.'],
    assumptions: ['Constant resistance and ideal voltage connection across the resistor.'],
    limitations: ['R = 0 represents an ideal short circuit with unbounded current.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      const r = inputs.scalars.R!;
      if (r.siValue <= 0) {
        return {
          applicable: false,
          reason: r.siValue === 0 ? 'Singular domain: resistance R cannot be 0 Ω when solving I = V / R.' : 'Passive resistance R must be positive.',
        };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return inputs.scalars.V!.siValue / inputs.scalars.R!.siValue;
    },
  },

  elec_ohms_law_resistance: {
    id: 'elec_ohms_law_resistance',
    name: "Ohm's Law — Resistance",
    scientificMeaning: 'Calculates passive ohmic resistance from voltage and current under passive sign convention.',
    latex: 'R = \\frac{V}{I}',
    requiredInputs: [
      { name: 'V', label: 'Voltage', dimension: 'voltage', description: 'Voltage across the resistor' },
      { name: 'I', label: 'Current', dimension: 'current', description: 'Non-zero current through the resistor' },
    ],
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    applicabilityConditions: ['Non-zero current (I != 0) and consistent passive sign polarity (V / I >= 0).'],
    domainRestrictions: ['Current I must be non-zero.', 'Resulting passive resistance must be >= 0.'],
    assumptions: ['Voltage and current are measured on the same linear passive element using passive sign convention.'],
    limitations: ['Zero current yields indeterminate resistance; opposite signs imply an active source rather than a passive resistor.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      const v = inputs.scalars.V!;
      const i = inputs.scalars.I!;
      if (i.siValue === 0) {
        return { applicable: false, reason: 'Singular domain: current I cannot be 0 A when solving R = V / I.' };
      }
      if (v.siValue / i.siValue < 0) {
        return {
          applicable: false,
          reason: 'Opposite voltage and current polarities yield negative R, violating passive ohmic resistor behavior.',
        };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return inputs.scalars.V!.siValue / inputs.scalars.I!.siValue;
    },
  },

  elec_power_resistive_vr: {
    id: 'elec_power_resistive_vr',
    name: 'Resistive Power Dissipation (V, R)',
    scientificMeaning: 'Calculates power dissipated as heat in a resistor from applied voltage and resistance.',
    latex: 'P = \\frac{V^2}{R}',
    requiredInputs: [
      { name: 'V', label: 'Voltage', dimension: 'voltage', description: 'DC or instantaneous voltage across the resistor' },
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Positive ohmic resistance (R > 0)' },
    ],
    outputDimension: 'power',
    outputSiUnit: 'W',
    applicabilityConditions: ['Purely resistive linear load with R > 0 and constant DC (or instantaneous) voltage V.'],
    domainRestrictions: ['Resistance R must be > 0.', 'Signed voltage V is allowed.'],
    assumptions: ['Purely resistive load; no reactive phase shift.'],
    limitations: ['Does not check package thermal power rating or AC RMS/peak conversions.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      const r = inputs.scalars.R!;
      if (r.siValue <= 0) {
        return {
          applicable: false,
          reason: r.siValue === 0 ? 'Singular domain: resistance R cannot be 0 Ω in P = V^2 / R.' : 'Passive resistance R must be positive.',
        };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      const v = inputs.scalars.V!.siValue;
      return (v * v) / inputs.scalars.R!.siValue;
    },
  },

  elec_power_resistive_ir: {
    id: 'elec_power_resistive_ir',
    name: 'Resistive Power Dissipation (I, R)',
    scientificMeaning: 'Calculates power dissipated as heat in a resistor from current and resistance.',
    latex: 'P = I^2 R',
    requiredInputs: [
      { name: 'I', label: 'Current', dimension: 'current', description: 'DC or instantaneous current through the resistor' },
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Non-negative ohmic resistance (R >= 0)' },
    ],
    outputDimension: 'power',
    outputSiUnit: 'W',
    applicabilityConditions: ['Purely resistive load with R >= 0.'],
    domainRestrictions: ['Resistance R must be >= 0.', 'Signed current I is allowed.'],
    assumptions: ['Purely resistive load; constant resistance over operating temperature.'],
    limitations: ['Does not model component self-heating or thermal derating.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      if (inputs.scalars.R!.siValue < 0) {
        return { applicable: false, reason: 'Passive resistance R cannot be negative.' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      const i = inputs.scalars.I!.siValue;
      return i * i * inputs.scalars.R!.siValue;
    },
  },

  elec_power_resistive_vi: {
    id: 'elec_power_resistive_vi',
    name: 'Signed Electrical Terminal Power (V, I)',
    scientificMeaning:
      'Calculates signed DC or instantaneous electrical terminal power from voltage and current under passive sign convention (P > 0 absorbed/dissipated, P < 0 delivered).',
    latex: 'P = V \\cdot I',
    requiredInputs: [
      { name: 'V', label: 'Voltage', dimension: 'voltage', description: 'Element terminal voltage' },
      { name: 'I', label: 'Current', dimension: 'current', description: 'Element terminal current' },
    ],
    outputDimension: 'power',
    outputSiUnit: 'W',
    applicabilityConditions: [
      'DC or instantaneous terminal voltage and current measured under passive sign convention.',
      'For strictly passive resistor dissipation, P = V * I must be >= 0 (opposite polarities indicate active power delivery rather than passive dissipation).',
    ],
    domainRestrictions: ['Signed V and I are physically meaningful (P > 0 absorbed, P < 0 delivered).'],
    assumptions: ['DC or instantaneous product; not directly valid for unaligned AC phasors without power factor.'],
    limitations: ['Does not compute AC reactive power Q or apparent power S.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain() {
      return { applicable: true };
    },
    computeSi(inputs) {
      return inputs.scalars.V!.siValue * inputs.scalars.I!.siValue;
    },
  },

  elec_series_resistance: {
    id: 'elec_series_resistance',
    name: 'Series Equivalent Resistance',
    scientificMeaning: 'Calculates total equivalent resistance of two or more passive resistors connected in series.',
    latex: 'R_{eq} = \\sum_{i=1}^{n} R_i',
    requiredInputs: [],
    listInput: {
      name: 'resistors',
      label: 'Series Resistors',
      dimension: 'resistance',
      minItems: 2,
      description: 'Two or more resistor values connected in series',
    },
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    applicabilityConditions: ['Resistors carry the exact same branch current with no intermediate tap currents.'],
    domainRestrictions: ['At least 2 resistors required.', 'Each resistance R_i must be >= 0.'],
    assumptions: ['Linear passive resistors; negligible interconnect/trace resistance.'],
    limitations: ['Invalid if intermediate nodes branch current to external loads.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Standard Lumped Circuit Theory',
    validateDomain(inputs) {
      const list = inputs.lists.resistors ?? [];
      if (list.length < 2) {
        return { applicable: false, reason: 'At least two resistors are required for series combination.' };
      }
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.siValue < 0) {
          return { applicable: false, reason: `Series resistor at index ${i} cannot be negative.` };
        }
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return (inputs.lists.resistors ?? []).reduce((sum, item) => sum + item.siValue, 0);
    },
  },

  elec_parallel_resistance: {
    id: 'elec_parallel_resistance',
    name: 'Parallel Equivalent Resistance',
    scientificMeaning: 'Calculates equivalent resistance of two or more positive passive resistors in parallel.',
    latex: 'R_{eq} = \\left(\\sum_{i=1}^{n} \\frac{1}{R_i}\\right)^{-1}',
    requiredInputs: [],
    listInput: {
      name: 'resistors',
      label: 'Parallel Resistors',
      dimension: 'resistance',
      minItems: 2,
      description: 'Two or more positive resistor values connected across the same node pair',
    },
    outputDimension: 'resistance',
    outputSiUnit: 'Ω',
    applicabilityConditions: ['All resistors share identical terminal node pairs and have positive resistance (R_i > 0).'],
    domainRestrictions: [
      'At least 2 resistors required.',
      'Each resistance R_i must be strictly positive (0 Ω is an ideal short circuit where 1/R_i is singular).',
    ],
    assumptions: ['Linear passive resistors; ideal zero-ohm node connections.'],
    limitations: [
      'Physically, an ideal 0 Ω parallel branch shorts the node pair (R_eq = 0 Ω); because 1/R_i is singular at 0 Ω, this analytical conductance-sum formula treats 0 Ω branches as an unsupported singular boundary.',
      'Does not compute branch current division automatically.',
      NON_SIMULATION_NOTE,
    ],
    referenceProvenance: 'Standard Lumped Circuit Theory',
    validateDomain(inputs) {
      const list = inputs.lists.resistors ?? [];
      if (list.length < 2) {
        return { applicable: false, reason: 'At least two resistors are required for parallel combination.' };
      }
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.siValue <= 0) {
          return {
            applicable: false,
            reason:
              list[i]!.siValue === 0
                ? `Unsupported singular boundary: parallel resistor at index ${i} is 0 Ω (physically an ideal short circuit giving R_eq = 0 Ω, where 1/R_i is singular in this conductance-sum formula).`
                : `Parallel resistor at index ${i} must be positive.`,
          };
        }
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      const list = inputs.lists.resistors ?? [];
      if (list.length === 2) {
        const r1 = list[0]!.siValue;
        const r2 = list[1]!.siValue;
        return (r1 * r2) / (r1 + r2);
      }
      const totalConductance = list.reduce((sum, item) => sum + 1 / item.siValue, 0);
      return 1 / totalConductance;
    },
  },

  elec_voltage_divider_unloaded: {
    id: 'elec_voltage_divider_unloaded',
    name: 'Unloaded Resistive Voltage Divider',
    scientificMeaning: 'Calculates open-circuit output voltage across lower resistor R2 in a series divider.',
    latex: 'V_{out} = V_{in} \\cdot \\frac{R_2}{R_1 + R_2}',
    requiredInputs: [
      { name: 'Vin', label: 'Input Voltage', dimension: 'voltage', description: 'Source voltage relative to ground' },
      { name: 'R1', label: 'Upper Resistance (R1)', dimension: 'resistance', description: 'Resistor between Vin and Vout' },
      { name: 'R2', label: 'Lower Resistance (R2)', dimension: 'resistance', description: 'Resistor between Vout and ground' },
    ],
    outputDimension: 'voltage',
    outputSiUnit: 'V',
    applicabilityConditions: ['Zero or negligible output load current (I_load << I_divider) and R1 + R2 > 0.'],
    domainRestrictions: ['R1 >= 0, R2 >= 0, and R1 + R2 > 0.', 'Signed Vin is physically valid.'],
    assumptions: [
      'R1 is connected between Vin and Vout; R2 is connected between Vout and reference/ground.',
      'No external load resistance pulls current from Vout.',
    ],
    limitations: [
      'Swapping R1 into the numerator gives the drop across R1 rather than Vout across R2.',
      'Any significant load impedance lowers Vout below the unloaded value.',
      NON_SIMULATION_NOTE,
    ],
    referenceProvenance: 'Sedra & Smith, Microelectronic Circuits',
    validateDomain(inputs) {
      const r1 = inputs.scalars.R1!.siValue;
      const r2 = inputs.scalars.R2!.siValue;
      if (r1 < 0 || r2 < 0) {
        return { applicable: false, reason: 'Divider resistances R1 and R2 cannot be negative.' };
      }
      if (r1 + r2 <= 0) {
        return { applicable: false, reason: 'Singular domain: R1 + R2 must be greater than 0 Ω.' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      const vin = inputs.scalars.Vin!.siValue;
      const r1 = inputs.scalars.R1!.siValue;
      const r2 = inputs.scalars.R2!.siValue;
      return vin * (r2 / (r1 + r2));
    },
  },

  elec_rc_time_constant: {
    id: 'elec_rc_time_constant',
    name: 'RC Time Constant',
    scientificMeaning: 'Calculates the characteristic first-order exponential time constant tau = R * C.',
    latex: '\\tau = R \\cdot C',
    requiredInputs: [
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Positive effective resistance (R > 0)' },
      { name: 'C', label: 'Capacitance', dimension: 'capacitance', description: 'Positive capacitance (C > 0)' },
    ],
    outputDimension: 'time',
    outputSiUnit: 's',
    applicabilityConditions: ['First-order lumped linear RC network with R > 0 and C > 0.'],
    domainRestrictions: ['R > 0 and C > 0.'],
    assumptions: ['Single-pole RC network; constant R and voltage-independent C.'],
    limitations: ['Does not model multi-stage RC ladders, stray inductance, or dielectric absorption.', NON_SIMULATION_NOTE],
    referenceProvenance: 'Hayt, Kemmerly & Durbin, Engineering Circuit Analysis',
    validateDomain(inputs) {
      const r = inputs.scalars.R!.siValue;
      const c = inputs.scalars.C!.siValue;
      if (r <= 0 || c <= 0) {
        return { applicable: false, reason: 'Resistance R and capacitance C must both be strictly positive.' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return inputs.scalars.R!.siValue * inputs.scalars.C!.siValue;
    },
  },

  elec_rc_cutoff_frequency: {
    id: 'elec_rc_cutoff_frequency',
    name: 'First-Order RC Cutoff Frequency (-3 dB)',
    scientificMeaning:
      'Calculates the -3 dB half-power corner frequency of an ideal single-pole passive RC network without assuming low-pass or high-pass topology.',
    latex: 'f_c = \\frac{1}{2\\pi R C}',
    requiredInputs: [
      { name: 'R', label: 'Resistance', dimension: 'resistance', description: 'Positive filter resistance (R > 0)' },
      { name: 'C', label: 'Capacitance', dimension: 'capacitance', description: 'Positive filter capacitance (C > 0)' },
    ],
    outputDimension: 'frequency',
    outputSiUnit: 'Hz',
    applicabilityConditions: [
      'First-order passive single-pole RC network (low-pass or high-pass passband behavior depends on topology) with R > 0 and C > 0.',
    ],
    domainRestrictions: ['R > 0 and C > 0 (R * C = 0 is singular).'],
    assumptions: [
      'Negligible source impedance compared to R.',
      'Open-circuit or negligible load conductance compared to 1/R and 2*pi*f*C.',
    ],
    limitations: [
      'Does not infer low-pass vs. high-pass filter behavior from R and C component values alone without circuit topology.',
      'Does not apply to loaded RC stages or active multi-pole filter topologies without modification.',
      NON_SIMULATION_NOTE,
    ],
    referenceProvenance: 'Sedra & Smith, Microelectronic Circuits',
    validateDomain(inputs) {
      const r = inputs.scalars.R!.siValue;
      const c = inputs.scalars.C!.siValue;
      if (r <= 0 || c <= 0) {
        return { applicable: false, reason: 'R and C must both be strictly positive to define cutoff frequency.' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return 1 / (2 * Math.PI * inputs.scalars.R!.siValue * inputs.scalars.C!.siValue);
    },
  },

  elec_inverting_opamp_gain: {
    id: 'elec_inverting_opamp_gain',
    name: 'Ideal Inverting Op-Amp Voltage Gain',
    scientificMeaning: 'Calculates closed-loop small-signal voltage gain of an ideal inverting op-amp stage.',
    latex: 'A_v = -\\frac{R_f}{R_{in}}',
    requiredInputs: [
      { name: 'Rf', label: 'Feedback Resistance (Rf)', dimension: 'resistance', description: 'Feedback resistor from output to inverting input (Rf >= 0)' },
      { name: 'Rin', label: 'Input Resistance (Rin)', dimension: 'resistance', description: 'Input resistor into inverting summing node (Rin > 0)' },
    ],
    outputDimension: 'dimensionless',
    outputSiUnit: '',
    applicabilityConditions: ['Ideal operational amplifier with active negative feedback operating within linear output rails.'],
    domainRestrictions: ['Rf >= 0 and Rin > 0 (Rin = 0 is singular).'],
    assumptions: [
      'Infinite open-loop gain A_OL, infinite op-amp input impedance, zero input offset/bias currents.',
      'Virtual ground holds at the inverting input and output does not saturate at supply rails.',
    ],
    limitations: [
      'Does not check supply rail clipping, gain-bandwidth rolloff, or slew-rate limits.',
      NON_SIMULATION_NOTE,
    ],
    referenceProvenance: 'Franco, Design with Operational Amplifiers and Analog Integrated Circuits',
    validateDomain(inputs) {
      const rf = inputs.scalars.Rf!.siValue;
      const rin = inputs.scalars.Rin!.siValue;
      if (rf < 0) {
        return { applicable: false, reason: 'Feedback resistance Rf cannot be negative.' };
      }
      if (rin <= 0) {
        return { applicable: false, reason: 'Singular domain: input resistance Rin must be strictly positive (Rin > 0).' };
      }
      return { applicable: true };
    },
    computeSi(inputs) {
      return -inputs.scalars.Rf!.siValue / inputs.scalars.Rin!.siValue;
    },
  },
};

// Null-prototype registry prevents inherited Object.prototype keys (constructor, toString, __proto__) from resolving.
export const ETC_FORMULAS: Readonly<Record<string, FormulaDefinition>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, FormulaDefinition>, FORMULA_REGISTRY_ENTRIES)
);

/**
 * Safely retrieves a registered formula definition using own-property lookup.
 */
export function getFormulaDefinition(formulaId: string): FormulaDefinition | undefined {
  if (typeof formulaId !== 'string' || !formulaId) return undefined;
  return Object.hasOwn(ETC_FORMULAS, formulaId) ? ETC_FORMULAS[formulaId] : undefined;
}
