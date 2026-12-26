import type { StructuredBlockCategory, StructuredResponseBlock } from './contracts.js';

export const VISUAL_SCHEMA_VERSION = '1.0' as const;

export const SUPPORTED_VISUAL_CATEGORIES: ReadonlySet<StructuredBlockCategory> = new Set([
  'scientific_chart',
  'signal_waveform',
  'engineering_calculator',
  'circuit_diagram',
  'block_diagram',
  'flowchart',
  'comparison_card',
]);

export const VISUAL_LIMITS = {
  MAX_BLOCKS_PER_RESPONSE: 4,
  MAX_SERIES_PER_CHART: 6,
  MAX_POINTS_PER_SERIES: 250,
  MAX_ANNOTATIONS_PER_CHART: 12,
  MAX_ASSUMPTIONS: 8,
  MAX_CALCULATOR_PARAMS: 8,
  MAX_CIRCUIT_COMPONENTS: 24,
  MAX_CIRCUIT_WIRES: 48,
  MAX_CIRCUIT_JUNCTIONS: 24,
  MAX_CIRCUIT_TERMINALS_PER_COMPONENT: 8,
  MAX_DIAGRAM_NODES: 20,
  MAX_DIAGRAM_EDGES: 40,
  MAX_COMPARISON_COLUMNS: 6,
  MAX_COMPARISON_ROWS: 16,
  MAX_ID_CHARS: 64,
  MAX_LABEL_CHARS: 120,
  MAX_DESCRIPTION_CHARS: 600,
  MAX_FALLBACK_CHARS: 2000,
  MAX_PAYLOAD_DEPTH: 6,
  MAX_VIEWBOX_SIZE: 1600,
} as const;

export type VisualColorToken = 'indigo' | 'mint' | 'amber' | 'rose' | 'slate';

export type ScientificDataProvenance =
  | 'theoretical_computed'
  | 'user_measured'
  | 'illustrative_model';

export type CircuitProvenance =
  | 'canonical_educational'
  | 'illustrative_example'
  | 'uncertain_image_reconstruction';

export type SupportedCalculatorFormulaId =
  | 'elec_ohms_law_voltage'
  | 'elec_ohms_law_current'
  | 'elec_ohms_law_resistance'
  | 'elec_power_resistive_vr'
  | 'elec_power_resistive_ir'
  | 'elec_series_resistance'
  | 'elec_parallel_resistance'
  | 'elec_voltage_divider_unloaded'
  | 'elec_rc_time_constant'
  | 'elec_rc_cutoff_frequency'
  | 'elec_inverting_opamp_gain';

export const SUPPORTED_CALCULATOR_FORMULA_IDS: ReadonlySet<SupportedCalculatorFormulaId> = new Set([
  'elec_ohms_law_voltage',
  'elec_ohms_law_current',
  'elec_ohms_law_resistance',
  'elec_power_resistive_vr',
  'elec_power_resistive_ir',
  'elec_series_resistance',
  'elec_parallel_resistance',
  'elec_voltage_divider_unloaded',
  'elec_rc_time_constant',
  'elec_rc_cutoff_frequency',
  'elec_inverting_opamp_gain',
]);

export interface ChartPoint {
  readonly x: number;
  readonly y: number;
}

export interface ChartAxisSpec {
  readonly label: string;
  readonly unit?: string;
  readonly scale: 'linear' | 'log';
  readonly min?: number;
  readonly max?: number;
}

export interface ChartSeriesSpec {
  readonly id: string;
  readonly label: string;
  readonly unit?: string;
  readonly colorToken?: VisualColorToken;
  readonly points: readonly ChartPoint[];
}

export interface ChartAnnotationSpec {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

export interface ScientificChartPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly chartKind: 'line' | 'frequency_response' | 'transient' | 'vi_characteristic';
  readonly provenance: ScientificDataProvenance;
  readonly xAxis: ChartAxisSpec;
  readonly yAxis: ChartAxisSpec;
  readonly series: readonly ChartSeriesSpec[];
  readonly annotations?: readonly ChartAnnotationSpec[];
  readonly assumptions?: readonly string[];
}

export interface WaveformSample {
  readonly t: number;
  readonly y: number;
}

export interface WaveformSignalSpec {
  readonly id: string;
  readonly label: string;
  readonly colorToken?: VisualColorToken;
  readonly amplitude?: number;
  readonly frequencyHz?: number;
  readonly period?: number;
  readonly phaseDeg?: number;
  readonly dcOffset?: number;
  readonly quantityKind?: 'peak' | 'rms' | 'instantaneous';
  readonly samples: readonly WaveformSample[];
}

export interface SignalWaveformPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly representation: 'continuous_sampled' | 'discrete_stem';
  readonly provenance: ScientificDataProvenance;
  readonly xAxis: { readonly label: string; readonly unit: string };
  readonly yAxis: { readonly label: string; readonly unit: string };
  readonly signals: readonly WaveformSignalSpec[];
  readonly assumptions?: readonly string[];
}

export interface EngineeringCalculatorPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly formulaId: SupportedCalculatorFormulaId;
  readonly initialInputs: Readonly<Record<string, string>>;
  readonly preferredOutputUnit?: string;
  readonly assumptions?: readonly string[];
}

export type CircuitComponentType =
  | 'resistor'
  | 'capacitor'
  | 'inductor'
  | 'diode'
  | 'led'
  | 'voltage_source'
  | 'current_source'
  | 'ground'
  | 'switch'
  | 'bjt_npn'
  | 'nmos'
  | 'opamp'
  | 'terminal';

export type CircuitTerminalPolarity =
  | '+'
  | '-'
  | 'in'
  | 'out'
  | 'gnd'
  | 'b'
  | 'c'
  | 'e'
  | 'g'
  | 'd'
  | 's';

export interface CircuitTerminalSpec {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly polarity?: CircuitTerminalPolarity;
}

export interface CircuitComponentSpec {
  readonly id: string;
  readonly type: CircuitComponentType;
  readonly label?: string;
  readonly value?: string;
  readonly x: number;
  readonly y: number;
  readonly rotation?: 0 | 90 | 180 | 270;
  readonly terminals: readonly CircuitTerminalSpec[];
}

export interface CircuitWireEndpoint {
  readonly componentId: string;
  readonly terminalId: string;
}

export interface CircuitWireSpec {
  readonly id: string;
  readonly from: CircuitWireEndpoint;
  readonly to: CircuitWireEndpoint;
  readonly waypoints?: readonly { readonly x: number; readonly y: number }[];
  readonly netLabel?: string;
}

export interface CircuitJunctionSpec {
  readonly x: number;
  readonly y: number;
  readonly netLabel?: string;
}

export interface CircuitDiagramPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly provenance: CircuitProvenance;
  readonly viewBox: { readonly width: number; readonly height: number };
  readonly components: readonly CircuitComponentSpec[];
  readonly wires: readonly CircuitWireSpec[];
  readonly junctions?: readonly CircuitJunctionSpec[];
  readonly notes?: readonly string[];
}

export type DiagramNodeKind = 'stage' | 'sum' | 'process' | 'decision' | 'start_end' | 'io';

export interface DiagramNodeSpec {
  readonly id: string;
  readonly label: string;
  readonly kind?: DiagramNodeKind;
  readonly subtitle?: string;
}

export interface DiagramEdgeSpec {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly style?: 'solid' | 'dashed';
}

export interface DiagramPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly diagramKind: 'block_diagram' | 'flowchart';
  readonly direction: 'LR' | 'TD';
  readonly nodes: readonly DiagramNodeSpec[];
  readonly edges: readonly DiagramEdgeSpec[];
  readonly notes?: readonly string[];
}

export interface ComparisonRowSpec {
  readonly criterion: string;
  readonly values: readonly string[];
}

export interface ComparisonCardPayload {
  readonly schemaVersion: typeof VISUAL_SCHEMA_VERSION;
  readonly columns: readonly string[];
  readonly rows: readonly ComparisonRowSpec[];
  readonly caveats?: readonly string[];
}

export type ValidatedVisualPayload =
  | ScientificChartPayload
  | SignalWaveformPayload
  | EngineeringCalculatorPayload
  | CircuitDiagramPayload
  | DiagramPayload
  | ComparisonCardPayload;

export type BlockValidationResult =
  | { readonly ok: true; readonly block: StructuredResponseBlock }
  | { readonly ok: false; readonly reason: string };

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const UNSAFE_TEXT_PATTERN =
  /<script\b|<iframe\b|<object\b|<embed\b|<svg\b|javascript:|vbscript:|data:text\/html|on(?:error|load|click|mouseover|focus|blur|submit|change|input)\s*=|eval\s*\(|new\s+Function\s*\(|expression\s*\(|@import\b|\burl\s*\(|xmlns\s*=/i;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const VALID_COLOR_TOKENS: ReadonlySet<VisualColorToken> = new Set(['indigo', 'mint', 'amber', 'rose', 'slate']);

const VALID_SCIENTIFIC_PROVENANCE: ReadonlySet<ScientificDataProvenance> = new Set([
  'theoretical_computed',
  'user_measured',
  'illustrative_model',
]);

const VALID_CIRCUIT_PROVENANCE: ReadonlySet<CircuitProvenance> = new Set([
  'canonical_educational',
  'illustrative_example',
  'uncertain_image_reconstruction',
]);

const VALID_COMPONENT_TYPES: ReadonlySet<CircuitComponentType> = new Set([
  'resistor',
  'capacitor',
  'inductor',
  'diode',
  'led',
  'voltage_source',
  'current_source',
  'ground',
  'switch',
  'bjt_npn',
  'nmos',
  'opamp',
  'terminal',
]);

export interface SymbolTerminalAnchor {
  readonly dx: number;
  readonly dy: number;
  readonly polarities?: readonly CircuitTerminalPolarity[];
}

export const COMPONENT_TERMINAL_ANCHORS: Readonly<Record<CircuitComponentType, readonly SymbolTerminalAnchor[]>> = {
  resistor: [{ dx: -40, dy: 0 }, { dx: 40, dy: 0 }],
  capacitor: [{ dx: -30, dy: 0 }, { dx: 30, dy: 0 }],
  inductor: [{ dx: -36, dy: 0 }, { dx: 36, dy: 0 }],
  diode: [{ dx: -30, dy: 0 }, { dx: 30, dy: 0 }],
  led: [{ dx: -30, dy: 0 }, { dx: 30, dy: 0 }],
  voltage_source: [{ dx: 0, dy: -35, polarities: ['+'] }, { dx: 0, dy: 35, polarities: ['-'] }],
  current_source: [{ dx: 0, dy: -35 }, { dx: 0, dy: 35 }],
  ground: [{ dx: 0, dy: -5, polarities: ['gnd'] }],
  switch: [{ dx: -28, dy: 0 }, { dx: 28, dy: 0 }],
  bjt_npn: [
    { dx: -24, dy: 0, polarities: ['b'] },
    { dx: 12, dy: -18, polarities: ['c'] },
    { dx: 12, dy: 18, polarities: ['e'] },
  ],
  nmos: [
    { dx: -24, dy: 0, polarities: ['g'] },
    { dx: 12, dy: -18, polarities: ['d'] },
    { dx: 12, dy: 18, polarities: ['s'] },
  ],
  opamp: [
    { dx: -40, dy: -15, polarities: ['-'] },
    { dx: -40, dy: 15, polarities: ['+'] },
    { dx: 50, dy: 0, polarities: ['out'] },
  ],
  terminal: [{ dx: 0, dy: 0, polarities: ['in', 'out'] }],
};

export function getExpectedTerminalAnchors(
  type: CircuitComponentType,
  x: number,
  y: number,
  rotation: 0 | 90 | 180 | 270 = 0
): readonly { readonly x: number; readonly y: number; readonly polarities?: readonly CircuitTerminalPolarity[] }[] {
  return COMPONENT_TERMINAL_ANCHORS[type].map((anchor) => {
    let rx = anchor.dx;
    let ry = anchor.dy;
    if (rotation === 90) {
      rx = -anchor.dy;
      ry = anchor.dx;
    } else if (rotation === 180) {
      rx = -anchor.dx;
      ry = -anchor.dy;
    } else if (rotation === 270) {
      rx = anchor.dy;
      ry = -anchor.dx;
    }
    return {
      x: x + rx,
      y: y + ry,
      ...(anchor.polarities ? { polarities: anchor.polarities } : {}),
    };
  });
}

const VALID_TERMINAL_POLARITIES: ReadonlySet<CircuitTerminalPolarity> = new Set([
  '+',
  '-',
  'in',
  'out',
  'gnd',
  'b',
  'c',
  'e',
  'g',
  'd',
  's',
]);

const VALID_NODE_KINDS: ReadonlySet<DiagramNodeKind> = new Set([
  'stage',
  'sum',
  'process',
  'decision',
  'start_end',
  'io',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function containsUnsafeVisualText(value: string): boolean {
  return UNSAFE_TEXT_PATTERN.test(value);
}

function isSafeString(value: unknown, maxLen: number, allowEmpty = false): value is string {
  if (typeof value !== 'string') return false;
  if (!allowEmpty && !value.trim()) return false;
  if (value.length > maxLen) return false;
  if (containsUnsafeVisualText(value)) return false;
  return true;
}

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function checkStructureSafety(value: unknown, depth = 0): boolean {
  if (depth > VISUAL_LIMITS.MAX_PAYLOAD_DEPTH) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return !containsUnsafeVisualText(value);
  if (Array.isArray(value)) {
    if (value.length > VISUAL_LIMITS.MAX_POINTS_PER_SERIES + 16) return false;
    return value.every((item) => checkStructureSafety(item, depth + 1));
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length > 64) return false;
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) return false;
      if (!checkStructureSafety(value[key], depth + 1)) return false;
    }
    return true;
  }
  return false;
}

function validateStringArray(
  value: unknown,
  maxItems: number,
  maxChars: number
): value is readonly string[] {
  if (!Array.isArray(value) || value.length > maxItems) return false;
  return value.every((item) => isSafeString(item, maxChars));
}

function validateChartAxis(axis: unknown): axis is ChartAxisSpec {
  if (!isPlainRecord(axis)) return false;
  if (!isSafeString(axis.label, VISUAL_LIMITS.MAX_LABEL_CHARS)) return false;
  if (axis.unit !== undefined && !isSafeString(axis.unit, 32, true)) return false;
  if (axis.scale !== 'linear' && axis.scale !== 'log') return false;
  if (axis.min !== undefined && !isFiniteNumber(axis.min)) return false;
  if (axis.max !== undefined && !isFiniteNumber(axis.max)) return false;
  if (axis.min !== undefined && axis.max !== undefined && axis.min >= axis.max) return false;
  if (axis.scale === 'log') {
    if (axis.min !== undefined && axis.min <= 0) return false;
    if (axis.max !== undefined && axis.max <= 0) return false;
  }
  return true;
}

function validateScientificChartPayload(payload: Record<string, unknown>): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (
    payload.chartKind !== 'line' &&
    payload.chartKind !== 'frequency_response' &&
    payload.chartKind !== 'transient' &&
    payload.chartKind !== 'vi_characteristic'
  ) {
    return 'Unsupported chartKind.';
  }
  if (!VALID_SCIENTIFIC_PROVENANCE.has(payload.provenance as ScientificDataProvenance)) {
    return 'Missing or invalid scientific provenance.';
  }
  if (!validateChartAxis(payload.xAxis) || !validateChartAxis(payload.yAxis)) {
    return 'Invalid chart axis specification.';
  }
  if (
    !Array.isArray(payload.series) ||
    payload.series.length === 0 ||
    payload.series.length > VISUAL_LIMITS.MAX_SERIES_PER_CHART
  ) {
    return 'Invalid series array count.';
  }

  const seenSeriesIds = new Set<string>();
  for (const s of payload.series) {
    if (!isPlainRecord(s)) return 'Invalid series entry.';
    if (!isSafeId(s.id) || seenSeriesIds.has(s.id)) return 'Invalid or duplicate series id.';
    seenSeriesIds.add(s.id);
    if (!isSafeString(s.label, VISUAL_LIMITS.MAX_LABEL_CHARS)) return 'Invalid series label.';
    if (s.unit !== undefined && !isSafeString(s.unit, 32, true)) return 'Invalid series unit.';
    if (s.colorToken !== undefined && !VALID_COLOR_TOKENS.has(s.colorToken as VisualColorToken)) {
      return 'Invalid colorToken.';
    }
    if (
      !Array.isArray(s.points) ||
      s.points.length === 0 ||
      s.points.length > VISUAL_LIMITS.MAX_POINTS_PER_SERIES
    ) {
      return 'Invalid points array.';
    }
    for (const pt of s.points) {
      if (!isPlainRecord(pt) || !isFiniteNumber(pt.x) || !isFiniteNumber(pt.y)) {
        return 'Non-finite chart point.';
      }
      if ((payload.xAxis as ChartAxisSpec).scale === 'log' && pt.x <= 0) {
        return 'Logarithmic x-axis requires strictly positive values.';
      }
      if ((payload.yAxis as ChartAxisSpec).scale === 'log' && pt.y <= 0) {
        return 'Logarithmic y-axis requires strictly positive values.';
      }
    }
  }

  if (payload.annotations !== undefined) {
    if (
      !Array.isArray(payload.annotations) ||
      payload.annotations.length > VISUAL_LIMITS.MAX_ANNOTATIONS_PER_CHART
    ) {
      return 'Invalid annotations.';
    }
    for (const ann of payload.annotations) {
      if (
        !isPlainRecord(ann) ||
        !isFiniteNumber(ann.x) ||
        !isFiniteNumber(ann.y) ||
        !isSafeString(ann.label, VISUAL_LIMITS.MAX_LABEL_CHARS)
      ) {
        return 'Invalid annotation entry.';
      }
    }
  }

  if (
    payload.assumptions !== undefined &&
    !validateStringArray(payload.assumptions, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid assumptions.';
  }

  return null;
}

function validateSignalWaveformPayload(payload: Record<string, unknown>): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (payload.representation !== 'continuous_sampled' && payload.representation !== 'discrete_stem') {
    return 'Unsupported waveform representation.';
  }
  if (!VALID_SCIENTIFIC_PROVENANCE.has(payload.provenance as ScientificDataProvenance)) {
    return 'Invalid waveform provenance.';
  }
  if (
    !isPlainRecord(payload.xAxis) ||
    !isSafeString(payload.xAxis.label, VISUAL_LIMITS.MAX_LABEL_CHARS) ||
    !isSafeString(payload.xAxis.unit, 32, true)
  ) {
    return 'Invalid waveform xAxis.';
  }
  if (
    !isPlainRecord(payload.yAxis) ||
    !isSafeString(payload.yAxis.label, VISUAL_LIMITS.MAX_LABEL_CHARS) ||
    !isSafeString(payload.yAxis.unit, 32, true)
  ) {
    return 'Invalid waveform yAxis.';
  }
  if (
    !Array.isArray(payload.signals) ||
    payload.signals.length === 0 ||
    payload.signals.length > VISUAL_LIMITS.MAX_SERIES_PER_CHART
  ) {
    return 'Invalid signals array.';
  }

  const seenIds = new Set<string>();
  for (const sig of payload.signals) {
    if (!isPlainRecord(sig)) return 'Invalid signal entry.';
    if (!isSafeId(sig.id) || seenIds.has(sig.id)) return 'Invalid or duplicate signal id.';
    seenIds.add(sig.id);
    if (!isSafeString(sig.label, VISUAL_LIMITS.MAX_LABEL_CHARS)) return 'Invalid signal label.';
    if (sig.colorToken !== undefined && !VALID_COLOR_TOKENS.has(sig.colorToken as VisualColorToken)) {
      return 'Invalid signal colorToken.';
    }
    if (sig.amplitude !== undefined && !isFiniteNumber(sig.amplitude)) return 'Invalid amplitude.';
    if (sig.frequencyHz !== undefined && (!isFiniteNumber(sig.frequencyHz) || sig.frequencyHz < 0)) {
      return 'Invalid frequencyHz.';
    }
    if (sig.period !== undefined && (!isFiniteNumber(sig.period) || sig.period <= 0)) return 'Invalid period.';
    if (sig.phaseDeg !== undefined && !isFiniteNumber(sig.phaseDeg)) return 'Invalid phaseDeg.';
    if (sig.dcOffset !== undefined && !isFiniteNumber(sig.dcOffset)) return 'Invalid dcOffset.';
    if (
      sig.quantityKind !== undefined &&
      sig.quantityKind !== 'peak' &&
      sig.quantityKind !== 'rms' &&
      sig.quantityKind !== 'instantaneous'
    ) {
      return 'Invalid quantityKind.';
    }
    if (
      !Array.isArray(sig.samples) ||
      sig.samples.length === 0 ||
      sig.samples.length > VISUAL_LIMITS.MAX_POINTS_PER_SERIES
    ) {
      return 'Invalid samples array.';
    }
    for (const pt of sig.samples) {
      if (!isPlainRecord(pt) || !isFiniteNumber(pt.t) || !isFiniteNumber(pt.y)) {
        return 'Non-finite waveform sample.';
      }
    }
  }

  if (
    payload.assumptions !== undefined &&
    !validateStringArray(payload.assumptions, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid assumptions.';
  }

  return null;
}

function validateEngineeringCalculatorPayload(payload: Record<string, unknown>): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (
    typeof payload.formulaId !== 'string' ||
    !SUPPORTED_CALCULATOR_FORMULA_IDS.has(payload.formulaId as SupportedCalculatorFormulaId)
  ) {
    return 'Unsupported calculator formulaId.';
  }
  if (!isPlainRecord(payload.initialInputs)) return 'Invalid initialInputs.';
  const keys = Object.keys(payload.initialInputs);
  if (keys.length === 0 || keys.length > VISUAL_LIMITS.MAX_CALCULATOR_PARAMS) {
    return 'Invalid initialInputs count.';
  }
  for (const key of keys) {
    if (!isSafeId(key) || !isSafeString(payload.initialInputs[key], VISUAL_LIMITS.MAX_LABEL_CHARS, true)) {
      return 'Invalid calculator input parameter.';
    }
  }
  if (
    payload.preferredOutputUnit !== undefined &&
    !isSafeString(payload.preferredOutputUnit, 24, true)
  ) {
    return 'Invalid preferredOutputUnit.';
  }
  if (
    payload.assumptions !== undefined &&
    !validateStringArray(payload.assumptions, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid assumptions.';
  }
  return null;
}

function validateCircuitDiagramPayload(payload: Record<string, unknown>): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (!VALID_CIRCUIT_PROVENANCE.has(payload.provenance as CircuitProvenance)) {
    return 'Invalid circuit provenance.';
  }
  if (!isPlainRecord(payload.viewBox)) return 'Missing viewBox.';
  const { width, height } = payload.viewBox;
  if (
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    width < 160 ||
    height < 120 ||
    width > VISUAL_LIMITS.MAX_VIEWBOX_SIZE ||
    height > VISUAL_LIMITS.MAX_VIEWBOX_SIZE
  ) {
    return 'Invalid circuit viewBox bounds.';
  }
  if (
    !Array.isArray(payload.components) ||
    payload.components.length === 0 ||
    payload.components.length > VISUAL_LIMITS.MAX_CIRCUIT_COMPONENTS
  ) {
    return 'Invalid circuit components count.';
  }

  const terminalMap = new Map<string, Set<string>>();
  for (const comp of payload.components) {
    if (!isPlainRecord(comp)) return 'Invalid circuit component.';
    if (!isSafeId(comp.id) || terminalMap.has(comp.id)) {
      return 'Invalid or duplicate component id.';
    }
    if (!VALID_COMPONENT_TYPES.has(comp.type as CircuitComponentType)) {
      return 'Unsupported circuit component type.';
    }
    if (comp.label !== undefined && !isSafeString(comp.label, VISUAL_LIMITS.MAX_LABEL_CHARS, true)) {
      return 'Invalid component label.';
    }
    if (comp.value !== undefined && !isSafeString(comp.value, 48, true)) {
      return 'Invalid component value.';
    }
    if (
      !isFiniteNumber(comp.x) ||
      !isFiniteNumber(comp.y) ||
      comp.x < 0 ||
      comp.y < 0 ||
      comp.x > width ||
      comp.y > height
    ) {
      return 'Component coordinates out of viewBox bounds.';
    }
    if (comp.rotation !== undefined && comp.rotation !== 0 && comp.rotation !== 90 && comp.rotation !== 180 && comp.rotation !== 270) {
      return 'Invalid component rotation.';
    }
    if (
      !Array.isArray(comp.terminals) ||
      comp.terminals.length === 0 ||
      comp.terminals.length > VISUAL_LIMITS.MAX_CIRCUIT_TERMINALS_PER_COMPONENT
    ) {
      return 'Invalid component terminals.';
    }
    const expectedAnchors = getExpectedTerminalAnchors(
      comp.type as CircuitComponentType,
      comp.x,
      comp.y,
      (comp.rotation as 0 | 90 | 180 | 270 | undefined) ?? 0
    );
    if (comp.terminals.length !== expectedAnchors.length) {
      return `Component ${comp.id} (${comp.type}) must define ${expectedAnchors.length} terminal(s).`;
    }
    const matchedAnchors = new Set<number>();
    const termIds = new Set<string>();
    for (const term of comp.terminals) {
      if (!isPlainRecord(term) || !isSafeId(term.id) || termIds.has(term.id)) {
        return 'Invalid or duplicate terminal id.';
      }
      if (
        !isFiniteNumber(term.x) ||
        !isFiniteNumber(term.y) ||
        term.x < 0 ||
        term.y < 0 ||
        term.x > width ||
        term.y > height
      ) {
        return 'Terminal coordinates out of viewBox bounds.';
      }
      if (term.polarity !== undefined && !VALID_TERMINAL_POLARITIES.has(term.polarity as CircuitTerminalPolarity)) {
        return 'Invalid terminal polarity.';
      }
      const termX = term.x;
      const termY = term.y;
      const anchorIdx = expectedAnchors.findIndex(
        (anchor, idx) =>
          !matchedAnchors.has(idx) &&
          Math.hypot(termX - anchor.x, termY - anchor.y) <= 2 &&
          (!term.polarity || !anchor.polarities || anchor.polarities.includes(term.polarity as CircuitTerminalPolarity))
      );
      if (anchorIdx === -1) {
        return `Terminal ${term.id} on ${comp.id} does not match symbol lead anchor.`;
      }
      matchedAnchors.add(anchorIdx);
      termIds.add(term.id);
    }
    terminalMap.set(comp.id, termIds);
  }

  if (!Array.isArray(payload.wires) || payload.wires.length > VISUAL_LIMITS.MAX_CIRCUIT_WIRES) {
    return 'Invalid circuit wires array.';
  }
  const seenWireIds = new Set<string>();
  for (const wire of payload.wires) {
    if (!isPlainRecord(wire) || !isSafeId(wire.id) || seenWireIds.has(wire.id)) {
      return 'Invalid or duplicate wire id.';
    }
    seenWireIds.add(wire.id);
    if (!isPlainRecord(wire.from) || !isPlainRecord(wire.to)) return 'Invalid wire endpoints.';
    if (
      !isSafeId(wire.from.componentId) ||
      !isSafeId(wire.from.terminalId) ||
      !isSafeId(wire.to.componentId) ||
      !isSafeId(wire.to.terminalId)
    ) {
      return 'Invalid wire endpoint identifier.';
    }
    const fromTerms = terminalMap.get(wire.from.componentId);
    const toTerms = terminalMap.get(wire.to.componentId);
    if (!fromTerms?.has(wire.from.terminalId) || !toTerms?.has(wire.to.terminalId)) {
      return 'Dangling circuit wire terminal reference.';
    }
    if (wire.waypoints !== undefined) {
      if (!Array.isArray(wire.waypoints) || wire.waypoints.length > 16) return 'Invalid wire waypoints.';
      for (const wp of wire.waypoints) {
        if (
          !isPlainRecord(wp) ||
          !isFiniteNumber(wp.x) ||
          !isFiniteNumber(wp.y) ||
          wp.x < 0 ||
          wp.y < 0 ||
          wp.x > width ||
          wp.y > height
        ) {
          return 'Waypoint out of bounds.';
        }
      }
    }
    if (wire.netLabel !== undefined && !isSafeString(wire.netLabel, 32, true)) {
      return 'Invalid wire netLabel.';
    }
  }

  if (payload.junctions !== undefined) {
    if (!Array.isArray(payload.junctions) || payload.junctions.length > VISUAL_LIMITS.MAX_CIRCUIT_JUNCTIONS) {
      return 'Invalid junctions array.';
    }
    const wirePaths: readonly (readonly { readonly x: number; readonly y: number }[])[] = payload.wires.map(
      (wire) => {
        const w = wire as CircuitWireSpec;
        const fromComp = (payload.components as readonly CircuitComponentSpec[]).find((c) => c.id === w.from.componentId);
        const toComp = (payload.components as readonly CircuitComponentSpec[]).find((c) => c.id === w.to.componentId);
        const fromTerm = fromComp?.terminals.find((t) => t.id === w.from.terminalId);
        const toTerm = toComp?.terminals.find((t) => t.id === w.to.terminalId);
        return [
          ...(fromTerm ? [{ x: fromTerm.x, y: fromTerm.y }] : []),
          ...(w.waypoints ?? []),
          ...(toTerm ? [{ x: toTerm.x, y: toTerm.y }] : []),
        ];
      }
    );
    const pointOnSegment = (
      px: number,
      py: number,
      ax: number,
      ay: number,
      bx: number,
      by: number
    ): boolean => {
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) return Math.hypot(px - ax, py - ay) <= 2;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      const projX = ax + t * dx;
      const projY = ay + t * dy;
      return Math.hypot(px - projX, py - projY) <= 2;
    };

    for (const junc of payload.junctions) {
      if (
        !isPlainRecord(junc) ||
        !isFiniteNumber(junc.x) ||
        !isFiniteNumber(junc.y) ||
        junc.x < 0 ||
        junc.y < 0 ||
        junc.x > width ||
        junc.y > height
      ) {
        return 'Junction coordinates out of bounds.';
      }
      const jx = junc.x;
      const jy = junc.y;
      const touchesWire = wirePaths.some((path) => {
        for (let i = 0; i < path.length - 1; i++) {
          if (pointOnSegment(jx, jy, path[i]!.x, path[i]!.y, path[i + 1]!.x, path[i + 1]!.y)) {
            return true;
          }
        }
        return false;
      });
      if (!touchesWire) {
        return 'Isolated junction does not lie on any wire.';
      }
      if (junc.netLabel !== undefined && !isSafeString(junc.netLabel, 32, true)) {
        return 'Invalid junction netLabel.';
      }
    }
  }

  if (
    payload.notes !== undefined &&
    !validateStringArray(payload.notes, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid circuit notes.';
  }

  return null;
}

function validateDiagramPayload(
  payload: Record<string, unknown>,
  expectedCategory: 'block_diagram' | 'flowchart'
): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (payload.diagramKind !== expectedCategory) return 'diagramKind mismatch.';
  if (payload.direction !== 'LR' && payload.direction !== 'TD') return 'Invalid diagram direction.';
  if (
    !Array.isArray(payload.nodes) ||
    payload.nodes.length === 0 ||
    payload.nodes.length > VISUAL_LIMITS.MAX_DIAGRAM_NODES
  ) {
    return 'Invalid diagram nodes count.';
  }

  const nodeIds = new Set<string>();
  for (const node of payload.nodes) {
    if (!isPlainRecord(node) || !isSafeId(node.id) || nodeIds.has(node.id)) {
      return 'Invalid or duplicate diagram node id.';
    }
    if (!isSafeString(node.label, VISUAL_LIMITS.MAX_LABEL_CHARS)) return 'Invalid diagram node label.';
    if (node.kind !== undefined && !VALID_NODE_KINDS.has(node.kind as DiagramNodeKind)) {
      return 'Invalid diagram node kind.';
    }
    if (node.subtitle !== undefined && !isSafeString(node.subtitle, VISUAL_LIMITS.MAX_LABEL_CHARS, true)) {
      return 'Invalid diagram node subtitle.';
    }
    nodeIds.add(node.id);
  }

  if (!Array.isArray(payload.edges) || payload.edges.length > VISUAL_LIMITS.MAX_DIAGRAM_EDGES) {
    return 'Invalid diagram edges array.';
  }
  const edgeIds = new Set<string>();
  for (const edge of payload.edges) {
    if (!isPlainRecord(edge) || !isSafeId(edge.id) || edgeIds.has(edge.id)) {
      return 'Invalid or duplicate diagram edge id.';
    }
    if (!isSafeId(edge.from) || !isSafeId(edge.to) || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      return 'Dangling diagram edge node reference.';
    }
    if (edge.label !== undefined && !isSafeString(edge.label, 64, true)) return 'Invalid edge label.';
    if (edge.style !== undefined && edge.style !== 'solid' && edge.style !== 'dashed') {
      return 'Invalid edge style.';
    }
    edgeIds.add(edge.id);
  }

  if (
    payload.notes !== undefined &&
    !validateStringArray(payload.notes, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid diagram notes.';
  }

  return null;
}

function validateComparisonCardPayload(payload: Record<string, unknown>): string | null {
  if (payload.schemaVersion !== VISUAL_SCHEMA_VERSION) return 'Invalid schemaVersion.';
  if (
    !Array.isArray(payload.columns) ||
    payload.columns.length < 2 ||
    payload.columns.length > VISUAL_LIMITS.MAX_COMPARISON_COLUMNS ||
    !payload.columns.every((col) => isSafeString(col, VISUAL_LIMITS.MAX_LABEL_CHARS))
  ) {
    return 'Invalid comparison columns.';
  }
  if (
    !Array.isArray(payload.rows) ||
    payload.rows.length === 0 ||
    payload.rows.length > VISUAL_LIMITS.MAX_COMPARISON_ROWS
  ) {
    return 'Invalid comparison rows.';
  }
  for (const row of payload.rows) {
    if (!isPlainRecord(row)) return 'Invalid comparison row.';
    if (!isSafeString(row.criterion, VISUAL_LIMITS.MAX_LABEL_CHARS)) return 'Invalid row criterion.';
    if (
      !Array.isArray(row.values) ||
      row.values.length !== payload.columns.length ||
      !row.values.every((val) => isSafeString(val, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS))
    ) {
      return 'Invalid row values.';
    }
  }
  if (
    payload.caveats !== undefined &&
    !validateStringArray(payload.caveats, VISUAL_LIMITS.MAX_ASSUMPTIONS, VISUAL_LIMITS.MAX_DESCRIPTION_CHARS)
  ) {
    return 'Invalid caveats.';
  }
  return null;
}

/**
 * Runtime-validates a declarative StructuredResponseBlock against ARC's
 * Phase 5 security bounds and category-specific payload schemas.
 */
export function validateStructuredBlock(raw: unknown): BlockValidationResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: 'Block must be a plain object.' };
  }
  if (!isSafeId(raw.id)) {
    return { ok: false, reason: 'Invalid or missing block id.' };
  }
  if (typeof raw.category !== 'string' || !SUPPORTED_VISUAL_CATEGORIES.has(raw.category as StructuredBlockCategory)) {
    return { ok: false, reason: 'Unsupported or invalid block category.' };
  }
  if (!isSafeString(raw.fallbackText, VISUAL_LIMITS.MAX_FALLBACK_CHARS)) {
    return { ok: false, reason: 'Missing or unsafe fallbackText.' };
  }
  if (raw.title !== undefined && !isSafeString(raw.title, VISUAL_LIMITS.MAX_LABEL_CHARS)) {
    return { ok: false, reason: 'Invalid or unsafe block title.' };
  }
  if (!isPlainRecord(raw.payload) || !checkStructureSafety(raw.payload)) {
    return { ok: false, reason: 'Unsafe, non-finite, or overly nested block payload.' };
  }

  let payloadError: string | null = null;
  switch (raw.category) {
    case 'scientific_chart':
      payloadError = validateScientificChartPayload(raw.payload);
      break;
    case 'signal_waveform':
      payloadError = validateSignalWaveformPayload(raw.payload);
      break;
    case 'engineering_calculator':
      payloadError = validateEngineeringCalculatorPayload(raw.payload);
      break;
    case 'circuit_diagram':
      payloadError = validateCircuitDiagramPayload(raw.payload);
      break;
    case 'block_diagram':
      payloadError = validateDiagramPayload(raw.payload, 'block_diagram');
      break;
    case 'flowchart':
      payloadError = validateDiagramPayload(raw.payload, 'flowchart');
      break;
    case 'comparison_card':
      payloadError = validateComparisonCardPayload(raw.payload);
      break;
  }

  if (payloadError) {
    return { ok: false, reason: payloadError };
  }

  return {
    ok: true,
    block: {
      id: raw.id,
      category: raw.category as StructuredBlockCategory,
      ...(typeof raw.title === 'string' ? { title: raw.title.trim() } : {}),
      payload: raw.payload,
      fallbackText: raw.fallbackText.trim(),
    },
  };
}

/**
 * Sanitizes an invalid/unrecognized block into a safe plain-text fallback block,
 * enforcing ID, title, and MAX_FALLBACK_CHARS safety bounds without duplicating rules.
 */
export function sanitizeFallbackBlock(raw: unknown): StructuredResponseBlock | null {
  if (!isPlainRecord(raw)) return null;
  if (!isSafeId(raw.id)) return null;
  if (!isSafeString(raw.fallbackText, VISUAL_LIMITS.MAX_FALLBACK_CHARS)) return null;
  const category: StructuredBlockCategory =
    typeof raw.category === 'string' && SUPPORTED_VISUAL_CATEGORIES.has(raw.category as StructuredBlockCategory)
      ? (raw.category as StructuredBlockCategory)
      : 'comparison_card';
  return {
    id: raw.id,
    category,
    ...(typeof raw.title === 'string' && isSafeString(raw.title, VISUAL_LIMITS.MAX_LABEL_CHARS)
      ? { title: raw.title.trim() }
      : {}),
    payload: {},
    fallbackText: raw.fallbackText.trim(),
  };
}
