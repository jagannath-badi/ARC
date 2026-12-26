import { getFormulaDefinition } from './formulas.js';
import { extractNaturalLanguageInputs, requestsInvertingVoltageGain, type NaturalLanguageExtraction } from './nlExtractor.js';
import type {
  ComputationFailure,
  ComputationOutcome,
  ComputationRawInput,
  ComputationRequest,
  ComputationResult,
  NormalizedFormulaInputs,
  PhysicalDimension,
  ProvenanceKind,
  ScientificQuantity,
} from './types.js';
import { createQuantity, formatQuantity, fromSiValue, parseQuantity } from './units.js';

const ALLOWED_PROVENANCE_KINDS: ReadonlySet<ProvenanceKind> = new Set([
  'user_input',
  'derived_internal',
  'reference_assumption',
]);

function failureResult(params: {
  readonly outcome: Exclude<ComputationOutcome, 'success'>;
  readonly code: string;
  readonly message: string;
  readonly formulaId: string;
  readonly formulaName?: string;
  readonly inputs?: Readonly<Record<string, ScientificQuantity | readonly ScientificQuantity[]>>;
  readonly appliedAssumptions?: readonly string[];
  readonly limitations?: readonly string[];
  readonly referenceProvenance?: string;
}): ComputationResult {
  const failure: ComputationFailure = {
    outcome: params.outcome,
    code: params.code,
    message: params.message,
  };
  return {
    outcome: params.outcome,
    formulaId: params.formulaId,
    ...(params.formulaName ? { formulaName: params.formulaName } : {}),
    inputs: params.inputs ?? {},
    appliedAssumptions: params.appliedAssumptions ?? [],
    limitations: params.limitations ?? [],
    ...(params.referenceProvenance ? { referenceProvenance: params.referenceProvenance } : {}),
    failure,
  };
}

function isScientificQuantity(value: unknown): value is ScientificQuantity {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'siValue' in value &&
    'dimension' in value &&
    'provenance' in value
  );
}

interface SourceEvidence {
  readonly text: string;
  readonly extraction: NaturalLanguageExtraction;
}

function validateQuantityObject(
  qty: ScientificQuantity,
  expectedDimension: PhysicalDimension,
  label: string,
  source?: SourceEvidence
): { readonly ok: true } | { readonly ok: false; readonly outcome: Exclude<ComputationOutcome, 'success'>; readonly code: string; readonly message: string } {
  if (!Number.isFinite(qty.value) || !Number.isFinite(qty.siValue)) {
    return {
      ok: false,
      outcome: 'invalid',
      code: 'NON_FINITE_QUANTITY',
      message: `Input "${label}" must be finite.`,
    };
  }
  if (!qty.provenance || !ALLOWED_PROVENANCE_KINDS.has(qty.provenance.kind)) {
    return {
      ok: false,
      outcome: 'invalid',
      code: 'INVALID_PROVENANCE',
      message: `Input "${label}" lacks valid non-AI input provenance.`,
    };
  }
  if (qty.provenance.sourceSpan) {
    const { start, end } = qty.provenance.sourceSpan;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      return {
        ok: false,
        outcome: 'invalid',
        code: 'INVALID_PROVENANCE',
        message: `Input "${label}" contains invalid provenance source span.`,
      };
    }
    if (source) {
      if (end > source.text.length) {
        return {
          ok: false,
          outcome: 'invalid',
          code: 'INVALID_PROVENANCE',
          message: `Input "${label}" provenance source span exceeds original input bounds.`,
        };
      }
      const slice = source.text.slice(start, end);
      if (qty.provenance.rawInput !== undefined && slice !== qty.provenance.rawInput) {
        return {
          ok: false,
          outcome: 'invalid',
          code: 'INVALID_PROVENANCE',
          message: `Input "${label}" provenance rawInput does not match original source span.`,
        };
      }
      const entry = source.extraction.quantities.find(({ span }) => span.start === start && span.end === end);
      if (!entry || entry.quantity.dimension !== expectedDimension || source.extraction.quantityIssues.length > 0) {
        return {
          ok: false,
          outcome: 'invalid',
          code: 'INVALID_PROVENANCE',
          message: `Input "${label}" requires a complete, unambiguous quantity in the original message.`,
        };
      }
      if (!Object.is(entry.quantity.siValue, qty.siValue)) {
        return {
          ok: false,
          outcome: 'invalid',
          code: 'INVALID_PROVENANCE',
          message: `Input "${label}" value does not match original source span "${slice}".`,
        };
      }
    }
  }
  if (qty.dimension !== expectedDimension) {
    return {
      ok: false,
      outcome: 'invalid',
      code: 'DIMENSION_MISMATCH',
      message: `Input "${label}" expected ${expectedDimension}, received ${qty.dimension}.`,
    };
  }
  if (expectedDimension !== 'dimensionless' && !qty.unit.trim()) {
    return {
      ok: false,
      outcome: 'ambiguous',
      code: 'AMBIGUOUS_UNITLESS_INPUT',
      message: `Input "${label}" is missing an explicit physical unit.`,
    };
  }
  const reconstructed = createQuantity({
    value: qty.value,
    unit: qty.unit,
    provenance: qty.provenance,
    expectedDimension,
  });
  if (!reconstructed.ok) {
    return {
      ok: false,
      outcome: reconstructed.outcome,
      code: reconstructed.code,
      message: `Input "${label}" failed integrity check: ${reconstructed.message}`,
    };
  }
  const tol = Math.max(1e-18, Math.abs(reconstructed.quantity.siValue) * 1e-12);
  if (Math.abs(qty.siValue - reconstructed.quantity.siValue) > tol) {
    return {
      ok: false,
      outcome: 'invalid',
      code: 'INVALID_PROVENANCE',
      message: `Input "${label}" normalized SI value does not match original value and unit.`,
    };
  }
  return { ok: true };
}

function resolveSingleQuantity(
  rawItem: unknown,
  expectedDimension: PhysicalDimension,
  label: string,
  source?: SourceEvidence
):
  | { readonly ok: true; readonly quantity: ScientificQuantity }
  | {
      readonly ok: false;
      readonly outcome: Exclude<ComputationOutcome, 'success'>;
      readonly code: string;
      readonly message: string;
    } {
  if (isScientificQuantity(rawItem)) {
    const check = validateQuantityObject(rawItem, expectedDimension, label, source);
    if (!check.ok) return check;
    return { ok: true, quantity: rawItem };
  }

  if (
    typeof rawItem === 'object' &&
    rawItem !== null &&
    !Array.isArray(rawItem) &&
    'raw' in rawItem &&
    typeof (rawItem as { raw: unknown }).raw === 'string'
  ) {
    const entry = rawItem as { readonly raw: string; readonly provenance?: ScientificQuantity['provenance'] };
    const provenance = entry.provenance ?? { kind: 'user_input' as const };
    if (!ALLOWED_PROVENANCE_KINDS.has(provenance.kind)) {
      return {
        ok: false,
        outcome: 'invalid',
        code: 'INVALID_PROVENANCE',
        message: `Input "${label}" lacks valid non-AI input provenance.`,
      };
    }

    const parsed = parseQuantity(entry.raw, provenance, { expectedDimension });
    if (!parsed.ok) {
      return {
        ok: false,
        outcome: parsed.outcome,
        code: parsed.code,
        message: `${label}: ${parsed.message}`,
      };
    }
    const spanCheck = validateQuantityObject(parsed.quantity, expectedDimension, label, source);
    if (!spanCheck.ok) return spanCheck;
    return { ok: true, quantity: parsed.quantity };
  }

  return {
    ok: false,
    outcome: 'invalid',
    code: 'INVALID_INPUT_FORMAT',
    message: `Input "${label}" must be a typed ScientificQuantity or { raw: string }.`,
  };
}

function resolveSeriesOrParallelResistors(
  rawInputs: Readonly<Record<string, ComputationRawInput>>,
  listName: string,
  expectedDimension: PhysicalDimension,
  source?: SourceEvidence
):
  | { readonly ok: true; readonly items: readonly ScientificQuantity[] }
  | {
      readonly ok: false;
      readonly outcome: Exclude<ComputationOutcome, 'success'>;
      readonly code: string;
      readonly message: string;
    } {
  const explicitList = rawInputs[listName];
  let candidates: readonly unknown[];

  if (Array.isArray(explicitList)) {
    candidates = explicitList;
  } else if (rawInputs.R1 !== undefined || rawInputs.R2 !== undefined) {
    const numbered: unknown[] = [];
    for (let idx = 1; ; idx++) {
      const val = rawInputs[`R${idx}`];
      if (val === undefined) break;
      numbered.push(val);
    }
    candidates = numbered;
  } else {
    return {
      ok: false,
      outcome: 'invalid',
      code: 'MISSING_INPUT',
      message: `Missing required list input "${listName}" (or numbered inputs R1, R2, ...).`,
    };
  }

  const resolved: ScientificQuantity[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const itemRes = resolveSingleQuantity(
      candidates[i],
      expectedDimension,
      `${listName}[${i}]`,
      source
    );
    if (!itemRes.ok) return itemRes;
    resolved.push(itemRes.quantity);
  }

  return { ok: true, items: resolved };
}

/**
 * Executes a deterministic ETC calculation from validated typed quantities.
 * Operates completely offline without AI providers, network calls, or eval().
 */
export function executeComputation(request: ComputationRequest): ComputationResult {
  const formula = getFormulaDefinition(request.formulaId);
  if (!formula) {
    return failureResult({
      outcome: 'unsupported',
      code: 'UNSUPPORTED_FORMULA',
      message: `Formula "${request.formulaId}" is not registered or supported in Phase 2A.`,
      formulaId: request.formulaId,
    });
  }

  const resolvedScalars: Record<string, ScientificQuantity> = {};
  const resolvedLists: Record<string, readonly ScientificQuantity[]> = {};
  const preservedInputs: Record<string, ScientificQuantity | readonly ScientificQuantity[]> = {};
  const source = request.sourceText === undefined ? undefined : {
    text: request.sourceText,
    extraction: extractNaturalLanguageInputs(request.sourceText),
  };

  if (source && formula.id === 'elec_inverting_opamp_gain' && !requestsInvertingVoltageGain(source.text)) {
    return failureResult({
      outcome: 'inapplicable',
      code: 'DOMAIN_RESTRICTION_VIOLATED',
      message: 'The source does not establish an inverting voltage gain calculation.',
      formulaId: formula.id,
    });
  }

  for (const param of formula.requiredInputs) {
    const rawValue = request.inputs[param.name];
    if (rawValue === undefined) {
      return failureResult({
        outcome: 'invalid',
        code: 'MISSING_INPUT',
        message: `Missing required input "${param.name}" (${param.label}).`,
        formulaId: formula.id,
        formulaName: formula.name,
        inputs: preservedInputs,
        appliedAssumptions: formula.assumptions,
        limitations: formula.limitations,
        referenceProvenance: formula.referenceProvenance,
      });
    }

    const itemRes = resolveSingleQuantity(rawValue, param.dimension, param.name, source);
    if (!itemRes.ok) {
      return failureResult({
        outcome: itemRes.outcome,
        code: itemRes.code,
        message: itemRes.message,
        formulaId: formula.id,
        formulaName: formula.name,
        inputs: preservedInputs,
        appliedAssumptions: formula.assumptions,
        limitations: formula.limitations,
        referenceProvenance: formula.referenceProvenance,
      });
    }

    resolvedScalars[param.name] = itemRes.quantity;
    preservedInputs[param.name] = itemRes.quantity;
  }

  if (formula.listInput) {
    const listRes = resolveSeriesOrParallelResistors(
      request.inputs,
      formula.listInput.name,
      formula.listInput.dimension,
      source
    );
    if (!listRes.ok) {
      return failureResult({
        outcome: listRes.outcome,
        code: listRes.code,
        message: listRes.message,
        formulaId: formula.id,
        formulaName: formula.name,
        inputs: preservedInputs,
        appliedAssumptions: formula.assumptions,
        limitations: formula.limitations,
        referenceProvenance: formula.referenceProvenance,
      });
    }
    resolvedLists[formula.listInput.name] = listRes.items;
    preservedInputs[formula.listInput.name] = listRes.items;
  }

  // Raw inputs can lack spans. The original signal context still constrains the formula.
  if (source && (resolvedScalars.V || resolvedScalars.I || resolvedScalars.Vin) &&
      (source.extraction.unsupportedQuantities.length > 0 ||
       source.extraction.quantities.some(({ quantity }) => quantity.dimension === 'frequency'))) {
    return failureResult({
      outcome: 'unsupported',
      code: 'UNSUPPORTED_SIGNAL_REPRESENTATION',
      message: 'The source does not establish DC or instantaneous electrical inputs.',
      formulaId: formula.id,
    });
  }

  const normalizedInputs: NormalizedFormulaInputs = {
    scalars: resolvedScalars,
    lists: resolvedLists,
  };

  const domainCheck = formula.validateDomain(normalizedInputs);
  if (!domainCheck.applicable) {
    return failureResult({
      outcome: 'inapplicable',
      code: 'DOMAIN_RESTRICTION_VIOLATED',
      message: domainCheck.reason ?? 'Formula domain restrictions are not satisfied.',
      formulaId: formula.id,
      formulaName: formula.name,
      inputs: preservedInputs,
      appliedAssumptions: formula.assumptions,
      limitations: formula.limitations,
      referenceProvenance: formula.referenceProvenance,
    });
  }

  const rawSiOutput = formula.computeSi(normalizedInputs);
  if (!Number.isFinite(rawSiOutput)) {
    return failureResult({
      outcome: 'inapplicable',
      code: 'NUMERIC_OVERFLOW_OR_SINGULAR',
      message: 'Computation produced a non-finite or singular value.',
      formulaId: formula.id,
      formulaName: formula.name,
      inputs: preservedInputs,
      appliedAssumptions: formula.assumptions,
      limitations: formula.limitations,
      referenceProvenance: formula.referenceProvenance,
    });
  }
  if (rawSiOutput === 0 && !isValidZeroFormulaOutput(formula.id, normalizedInputs)) {
    return failureResult({
      outcome: 'inapplicable',
      code: 'NUMERIC_UNDERFLOW',
      message: 'Computation underflowed floating-point representation from non-zero inputs.',
      formulaId: formula.id,
      formulaName: formula.name,
      inputs: preservedInputs,
      appliedAssumptions: formula.assumptions,
      limitations: formula.limitations,
      referenceProvenance: formula.referenceProvenance,
    });
  }

  const formattedQty = fromSiValue({
    siValue: rawSiOutput,
    dimension: formula.outputDimension,
    preferredUnit: request.preferredOutputUnit,
    provenance: {
      kind: 'derived_internal',
      sourceLabel: formula.id,
    },
    metadata: {
      representation: 'dc_or_instantaneous',
      assumptions: formula.assumptions,
    },
  });

  if (!formattedQty.ok) {
    return failureResult({
      outcome: formattedQty.outcome,
      code: 'OUTPUT_CONVERSION_FAILED',
      message: formattedQty.message,
      formulaId: formula.id,
      formulaName: formula.name,
      inputs: preservedInputs,
      appliedAssumptions: formula.assumptions,
      limitations: formula.limitations,
      referenceProvenance: formula.referenceProvenance,
    });
  }

  return {
    outcome: 'success',
    formulaId: formula.id,
    formulaName: formula.name,
    result: formattedQty.quantity,
    formattedResult: formatQuantity(formattedQty.quantity),
    inputs: preservedInputs,
    appliedAssumptions: formula.assumptions,
    limitations: formula.limitations,
    referenceProvenance: formula.referenceProvenance,
  };
}

function isValidZeroFormulaOutput(
  formulaId: string,
  inputs: NormalizedFormulaInputs
): boolean {
  switch (formulaId) {
    case 'elec_ohms_law_current':
    case 'elec_ohms_law_resistance':
    case 'elec_power_resistive_vr':
      return inputs.scalars.V?.siValue === 0;
    case 'elec_ohms_law_voltage':
    case 'elec_power_resistive_ir':
      return inputs.scalars.I?.siValue === 0 || inputs.scalars.R?.siValue === 0;
    case 'elec_power_resistive_vi':
      return inputs.scalars.V?.siValue === 0 || inputs.scalars.I?.siValue === 0;
    case 'elec_series_resistance':
      return (inputs.lists.resistors ?? []).every((r) => r.siValue === 0);
    case 'elec_parallel_resistance':
    case 'elec_rc_time_constant':
    case 'elec_rc_cutoff_frequency':
      return false;
    case 'elec_voltage_divider_unloaded':
      return inputs.scalars.Vin?.siValue === 0 || inputs.scalars.R2?.siValue === 0;
    case 'elec_inverting_opamp_gain':
      return inputs.scalars.Rf?.siValue === 0;
    default:
      return false;
  }
}
