export type PhysicalDimension =
  | 'voltage'
  | 'current'
  | 'resistance'
  | 'capacitance'
  | 'power'
  | 'frequency'
  | 'time'
  | 'dimensionless';

export type ProvenanceKind = 'user_input' | 'derived_internal' | 'reference_assumption';

export interface InputSourceSpan {
  readonly start: number;
  readonly end: number;
}

export interface InputProvenance {
  readonly kind: ProvenanceKind;
  readonly sourceLabel?: string;
  readonly rawInput?: string;
  readonly sourceSpan?: InputSourceSpan;
}

export interface QuantityMetadata {
  readonly representation?: 'dc_or_instantaneous';
  readonly assumptions?: readonly string[];
}

export interface ScientificQuantity {
  readonly value: number;
  readonly unit: string;
  readonly prefix: string;
  readonly baseUnit: string;
  readonly siValue: number;
  readonly siUnit: string;
  readonly dimension: PhysicalDimension;
  readonly provenance: InputProvenance;
  readonly metadata?: QuantityMetadata;
}

export type QuantityParseOutcome = 'valid' | 'invalid' | 'ambiguous' | 'unsupported';

export type QuantityParseResult =
  | { readonly ok: true; readonly quantity: ScientificQuantity }
  | {
      readonly ok: false;
      readonly outcome: Exclude<QuantityParseOutcome, 'valid'>;
      readonly code: string;
      readonly message: string;
    };

export type ComputationOutcome =
  | 'success'
  | 'invalid'
  | 'ambiguous'
  | 'unsupported'
  | 'inapplicable';

export interface FormulaParameterSpec {
  readonly name: string;
  readonly label: string;
  readonly dimension: PhysicalDimension;
  readonly description: string;
}

export interface NormalizedFormulaInputs {
  readonly scalars: Readonly<Record<string, ScientificQuantity>>;
  readonly lists: Readonly<Record<string, readonly ScientificQuantity[]>>;
}

export interface DomainValidationResult {
  readonly applicable: boolean;
  readonly reason?: string;
}

export interface FormulaDefinition {
  readonly id: string;
  readonly name: string;
  readonly scientificMeaning: string;
  readonly latex: string;
  readonly requiredInputs: readonly FormulaParameterSpec[];
  readonly listInput?: {
    readonly name: string;
    readonly label: string;
    readonly dimension: PhysicalDimension;
    readonly minItems: number;
    readonly description: string;
  };
  readonly outputDimension: PhysicalDimension;
  readonly outputSiUnit: string;
  readonly applicabilityConditions: readonly string[];
  readonly domainRestrictions: readonly string[];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly referenceProvenance: string;
  validateDomain(inputs: NormalizedFormulaInputs): DomainValidationResult;
  computeSi(inputs: NormalizedFormulaInputs): number;
}

export type ComputationRawInput =
  | ScientificQuantity
  | readonly ScientificQuantity[]
  | { readonly raw: string; readonly provenance?: InputProvenance }
  | readonly { readonly raw: string; readonly provenance?: InputProvenance }[];

export interface ComputationRequest {
  readonly formulaId: string;
  readonly inputs: Readonly<Record<string, ComputationRawInput>>;
  readonly preferredOutputUnit?: string;
  readonly sourceText?: string;
}

export interface ComputationFailure {
  readonly outcome: Exclude<ComputationOutcome, 'success'>;
  readonly code: string;
  readonly message: string;
}

export interface ComputationResult {
  readonly outcome: ComputationOutcome;
  readonly formulaId: string;
  readonly formulaName?: string;
  readonly result?: ScientificQuantity;
  readonly formattedResult?: string;
  readonly inputs: Readonly<Record<string, ScientificQuantity | readonly ScientificQuantity[]>>;
  readonly appliedAssumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly referenceProvenance?: string;
  readonly failure?: ComputationFailure;
}
