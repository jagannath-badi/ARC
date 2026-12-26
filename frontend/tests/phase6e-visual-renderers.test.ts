/**
 * ARC Phase 6E — Visual Renderers & SSR-Safe Rendering Contracts
 *
 * Verifies:
 * - All SUPPORTED_VISUAL_CATEGORIES have a renderer path in VisualBlockRenderer
 * - validateStructuredBlock accepts valid payloads (with schemaVersion) and rejects invalid ones
 * - evaluateInteractiveCalculator is deterministic and handles edge cases safely
 * - All renderers degrade gracefully to fallbackText when validation fails
 * - VisualBlockRenderer imports all required sub-renderers
 * - No renderer uses document/window at module scope (SSR-safe)
 */

import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, describe } from 'node:test';

import {
  SUPPORTED_VISUAL_CATEGORIES,
  SUPPORTED_CALCULATOR_FORMULA_IDS,
  VISUAL_SCHEMA_VERSION,
  getExpectedTerminalAnchors,
  validateStructuredBlock,
} from '../shared/visualContracts.ts';
import { evaluateInteractiveCalculator, CALCULATOR_DEFINITIONS } from '../shared/scientificVisuals.ts';
import type { StructuredResponseBlock } from '../shared/contracts.ts';
import { computeDiagramLayout, wrapDiagramText } from '../src/components/visuals/diagramLayout.ts';

const SRC = join(import.meta.dirname, '..', 'src');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeBlock(
  category: string,
  payload: unknown,
  fallbackText = 'Fallback text'
): StructuredResponseBlock {
  return {
    id: 'test-block-1',
    category: category as StructuredResponseBlock['category'],
    title: 'Test Visual',
    payload,
    fallbackText,
  };
}

/** Payload factory with required schemaVersion for validated payloads */
function withSchema<T extends object>(payload: T): T & { schemaVersion: typeof VISUAL_SCHEMA_VERSION } {
  return { ...payload, schemaVersion: VISUAL_SCHEMA_VERSION };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ARC Phase 6E — Visual Renderers & SSR-Safe Rendering Contracts', () => {

  // --- Category coverage ---

  test('VisualBlockRenderer source has a case for each SUPPORTED_VISUAL_CATEGORY', () => {
    const vbrSource = readFileSync(
      join(SRC, 'components', 'visuals', 'VisualBlockRenderer.tsx'),
      'utf8'
    );
    for (const cat of SUPPORTED_VISUAL_CATEGORIES) {
      assert.ok(
        vbrSource.includes(`case '${cat}':`),
        `VisualBlockRenderer missing case for '${cat}'`
      );
    }
  });

  test('VisualBlockRenderer imports all sub-renderer modules', () => {
    const vbrSource = readFileSync(
      join(SRC, 'components', 'visuals', 'VisualBlockRenderer.tsx'),
      'utf8'
    );
    for (const imp of [
      'ScientificChartRenderer',
      'SignalWaveformRenderer',
      'EngineeringCalculatorRenderer',
      'CircuitDiagramRenderer',
      'DiagramRenderer',
      'ComparisonCardRenderer',
    ]) {
      assert.ok(vbrSource.includes(imp), `VisualBlockRenderer missing import for ${imp}`);
    }
  });

  // --- validateStructuredBlock: valid payloads (all require schemaVersion) ---

  test('validateStructuredBlock accepts a valid scientific_chart block', () => {
    const result = validateStructuredBlock(makeBlock('scientific_chart', withSchema({
      provenance: 'theoretical_computed',
      chartKind: 'frequency_response',
      series: [{ id: 's1', label: 'Gain', points: [{ x: 100, y: 0 }, { x: 1000, y: -3 }] }],
      xAxis: { label: 'Frequency', unit: 'Hz', scale: 'log' },
      yAxis: { label: 'Gain', unit: 'dB', scale: 'linear' },
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
    if (result.ok) assert.equal(result.block.category, 'scientific_chart');
  });

  test('validateStructuredBlock accepts a valid engineering_calculator block', () => {
    const result = validateStructuredBlock(makeBlock('engineering_calculator', withSchema({
      formulaId: 'elec_rc_cutoff_frequency',
      initialInputs: { R: '1000', C: '1e-9' },
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  test('validateStructuredBlock accepts a valid comparison_card block', () => {
    const result = validateStructuredBlock(makeBlock('comparison_card', withSchema({
      columns: ['Option A', 'Option B'],
      rows: [{ criterion: 'Bandwidth', values: ['10 MHz', '100 MHz'] }],
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  test('validateStructuredBlock accepts a valid circuit_diagram block', () => {
    const anchors = getExpectedTerminalAnchors('resistor', 100, 100, 0);
    const result = validateStructuredBlock(makeBlock('circuit_diagram', withSchema({
      provenance: 'canonical_educational',
      viewBox: { width: 400, height: 200 },
      components: [
        {
          id: 'R1',
          type: 'resistor',
          label: 'R1',
          value: '1kΩ',
          x: 100,
          y: 100,
          terminals: anchors.map((a, idx) => ({ id: `t${idx + 1}`, x: a.x, y: a.y })),
        },
      ],
      wires: [],
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  test('validateStructuredBlock accepts a valid flowchart block', () => {
    const result = validateStructuredBlock(makeBlock('flowchart', withSchema({
      diagramKind: 'flowchart',
      direction: 'TD',
      nodes: [
        { id: 'n1', kind: 'start_end', label: 'Start' },
        { id: 'n2', kind: 'start_end', label: 'End' },
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2' }],
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  test('validateStructuredBlock accepts a valid block_diagram block', () => {
    const result = validateStructuredBlock(makeBlock('block_diagram', withSchema({
      diagramKind: 'block_diagram',
      direction: 'LR',
      nodes: [
        { id: 'n1', kind: 'stage', label: 'Input' },
        { id: 'n2', kind: 'stage', label: 'Output' },
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'signal' }],
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  test('validateStructuredBlock accepts a valid signal_waveform block', () => {
    const result = validateStructuredBlock(makeBlock('signal_waveform', withSchema({
      representation: 'continuous_sampled',
      provenance: 'theoretical_computed',
      signals: [
        { id: 'sig1', label: 'V_out', samples: [{ t: 0, y: 0 }, { t: 0.001, y: 1 }] },
      ],
      xAxis: { label: 'Time', unit: 's' },
      yAxis: { label: 'Voltage', unit: 'V' },
    })));
    assert.ok(result.ok, `Expected ok but got: ${JSON.stringify(result)}`);
  });

  // --- validateStructuredBlock: rejection ---

  test('validateStructuredBlock rejects unsupported category', () => {
    const result = validateStructuredBlock(makeBlock('unknown_category', { foo: 'bar' }));
    assert.ok(!result.ok, 'Expected not-ok for unsupported category');
  });

  test('validateStructuredBlock rejects block missing schemaVersion', () => {
    const result = validateStructuredBlock(makeBlock('scientific_chart', {
      provenance: 'theoretical_computed',
      series: [{ id: 's1', label: 'L', points: [{ x: 1, y: 1 }] }],
      xAxis: { label: 'X', scale: 'linear' },
      yAxis: { label: 'Y', scale: 'linear' },
      // No schemaVersion
    }));
    assert.ok(!result.ok, 'Expected not-ok for missing schemaVersion');
  });

  test('validateStructuredBlock rejects scientific_chart missing series', () => {
    const result = validateStructuredBlock(makeBlock('scientific_chart', withSchema({
      provenance: 'theoretical_computed',
      xAxis: { label: 'X', scale: 'linear' },
      yAxis: { label: 'Y', scale: 'linear' },
    })));
    assert.ok(!result.ok, 'Expected not-ok for missing series');
  });

  test('validateStructuredBlock rejects engineering_calculator with unknown formulaId', () => {
    const result = validateStructuredBlock(makeBlock('engineering_calculator', withSchema({
      formulaId: 'nonexistent_formula_xyz',
      initialInputs: {},
    })));
    assert.ok(!result.ok, 'Expected not-ok for unknown formulaId');
  });

  test('validateStructuredBlock rejects comparison_card with no rows', () => {
    const result = validateStructuredBlock(makeBlock('comparison_card', withSchema({
      columns: ['A', 'B'],
      rows: [],
    })));
    assert.ok(!result.ok, 'Expected not-ok for empty rows');
  });

  // --- evaluateInteractiveCalculator ---

  test('evaluateInteractiveCalculator is deterministic for rc_cutoff_frequency', () => {
    const inputs = { R: '1kΩ', C: '1nF' };
    const r1 = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', inputs);
    const r2 = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', inputs);
    assert.equal(r1.ok, r2.ok);
    if (r1.ok && r2.ok) {
      assert.equal(r1.siValue, r2.siValue);
    }
  });

  test('evaluateInteractiveCalculator rc_cutoff_frequency produces ≈159 kHz for R=1kΩ, C=1nF', () => {
    const result = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', { R: '1kΩ', C: '1nF' });
    assert.ok(result.ok, `Expected ok=true but got: ${JSON.stringify(result)}`);
    if (result.ok) {
      // f = 1/(2π*RC) = 1/(2π × 10⁻⁶) ≈ 159154 Hz
      assert.ok(
        result.siValue > 158000 && result.siValue < 161000,
        `Expected ~159 kHz siValue, got ${result.siValue}`
      );
    }
  });

  test('evaluateInteractiveCalculator handles non-numeric input gracefully (ok=false, no throw)', () => {
    const result = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', { R: 'abc', C: '1nF' });
    assert.ok(!result.ok, `Expected ok=false for non-numeric input, got ${JSON.stringify(result)}`);
  });

  test('evaluateInteractiveCalculator handles R=0 safely (ok=false, no throw)', () => {
    const result = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', { R: '0Ω', C: '1nF' });
    assert.ok(!result.ok, `Expected ok=false for R=0, got ${JSON.stringify(result)}`);
  });

  test('CALCULATOR_DEFINITIONS covers all SUPPORTED_CALCULATOR_FORMULA_IDS', () => {
    for (const id of SUPPORTED_CALCULATOR_FORMULA_IDS) {
      assert.ok(id in CALCULATOR_DEFINITIONS, `CALCULATOR_DEFINITIONS missing entry for '${id}'`);
    }
  });

  // --- File existence ---

  test('all required sub-renderer tsx files exist in src/components/visuals/', () => {
    const visualsDir = join(SRC, 'components', 'visuals');
    const required = [
      'VisualBlockRenderer.tsx',
      'VisualFrame.tsx',
      'ScientificChartRenderer.tsx',
      'SignalWaveformRenderer.tsx',
      'EngineeringCalculatorRenderer.tsx',
      'CircuitDiagramRenderer.tsx',
      'DiagramRenderer.tsx',
      'ComparisonCardRenderer.tsx',
    ];
    for (const file of required) {
      assert.ok(existsSync(join(visualsDir, file)), `Missing renderer file: ${file}`);
    }
  });

  test('no sub-renderer uses document or window at module scope (SSR-safe)', () => {
    const visualsDir = join(SRC, 'components', 'visuals');
    for (const file of readdirSync(visualsDir).filter((f) => f.endsWith('.tsx'))) {
      const src = readFileSync(join(visualsDir, file), 'utf8');
      for (const line of src.split('\n')) {
        const stripped = line.trim();
        if (stripped.startsWith('document.') || stripped.startsWith('window.')) {
          assert.fail(`${file}: top-level document/window access: ${stripped}`);
        }
      }
    }
  });

  // --- Fallback and wiring ---

  test('VisualBlockRenderer renders fallbackText for invalid/unknown blocks', () => {
    const vbrSource = readFileSync(
      join(SRC, 'components', 'visuals', 'VisualBlockRenderer.tsx'),
      'utf8'
    );
    assert.ok(
      vbrSource.includes('block.fallbackText') || vbrSource.includes('valid.fallbackText'),
      'VisualBlockRenderer must render fallbackText'
    );
    assert.ok(
      vbrSource.includes('validateStructuredBlock'),
      'VisualBlockRenderer must call validateStructuredBlock'
    );
  });

  test('DiagnosticFeed wires blocks, notices, Info icon and has no badge remnants', () => {
    const dfSource = readFileSync(join(SRC, 'components', 'DiagnosticFeed.tsx'), 'utf8');
    assert.ok(dfSource.includes('VisualBlockRenderer'), 'Missing VisualBlockRenderer in DiagnosticFeed');
    assert.ok(dfSource.includes('blocks') && dfSource.includes('notices'), 'Missing blocks/notices wiring');
    assert.ok(dfSource.includes('Info'), 'Missing Info icon in DiagnosticFeed');
    assert.ok(!dfSource.includes('rehypeConfidenceBadges'), 'Found rehypeConfidenceBadges remnant');
    assert.ok(!dfSource.includes('badge-success') && !dfSource.includes('badge-danger'), 'Found badge CSS remnant');
  });

  // --- Flowchart & Block Diagram Layout ---

  test('computeDiagramLayout wraps long labels without truncation, separates Yes/No branches, and routes loops cleanly', () => {
    const longLabel = 'Are supply rails within ±5% of nominal voltage under full load?';
    const wrapped = wrapDiagramText(longLabel, 20);
    assert.ok(wrapped.length >= 3, 'Expected multi-line wrap');
    assert.equal(wrapped.join(' '), longLabel);

    const layout = computeDiagramLayout(withSchema({
      diagramKind: 'flowchart',
      direction: 'TD',
      nodes: [
        { id: 'n1', kind: 'start_end', label: 'Measure Supply Rails' },
        { id: 'n2', kind: 'decision', label: longLabel },
        { id: 'n3', kind: 'process', label: 'Inspect regulator & decoupling capacitors' },
        { id: 'n4', kind: 'decision', label: 'Is quiescent collector current inside target window?' },
        { id: 'n5', kind: 'process', label: 'Adjust bias divider resistor values' },
        { id: 'n6', kind: 'start_end', label: 'Verify undistorted sine output' },
      ],
      edges: [
        { id: 'e1', from: 'n1', to: 'n2' },
        { id: 'e2', from: 'n2', to: 'n3', label: 'No' },
        { id: 'e3', from: 'n2', to: 'n4', label: 'Yes' },
        { id: 'e4', from: 'n3', to: 'n1', label: 'Retry', style: 'dashed' },
        { id: 'e5', from: 'n4', to: 'n5', label: 'No' },
        { id: 'e6', from: 'n4', to: 'n6', label: 'Yes' },
        { id: 'e7', from: 'n5', to: 'n6' },
      ],
    }));

    // Complete labels preserved across wrapped lines (no ellipsis truncation)
    const decisionNode = layout.nodes.find((n) => n.id === 'n2')!;
    assert.equal(decisionNode.labelLines.join(' '), longLabel);
    assert.ok(!decisionNode.labelLines.some((l) => l.includes('…')));

    // Parallel branches n3 and n4 sit in the same layer side-by-side without overlapping
    const n3 = layout.nodes.find((n) => n.id === 'n3')!;
    const n4 = layout.nodes.find((n) => n.id === 'n4')!;
    assert.equal(n3.layer, n4.layer);
    assert.ok(n4.x >= n3.x + n3.w, 'Expected horizontal separation between branch nodes');

    // Yes/No edge labels from n2 do not overlap
    const e2 = layout.edges.find((e) => e.id === 'e2')!;
    const e3 = layout.edges.find((e) => e.id === 'e3')!;
    assert.ok(Math.abs(e2.labelX - e3.labelX) > 30, 'Expected separated Yes/No edge labels');

    // Back-edge e4 is marked as back-edge and routed outside content bounds
    const e4 = layout.edges.find((e) => e.id === 'e4')!;
    assert.equal(e4.isBackEdge, true);
    assert.ok(e4.labelX > n4.x + n4.w, 'Expected back-edge routed cleanly to the right channel');
  });

  test('computeDiagramLayout preserves LR block_diagram horizontal layout with feedback loop', () => {
    const layout = computeDiagramLayout(withSchema({
      diagramKind: 'block_diagram',
      direction: 'LR',
      nodes: [
        { id: 'sum', kind: 'sum', label: 'Summing Junction' },
        { id: 'amp', kind: 'stage', label: 'Forward Amplifier A(s)' },
        { id: 'out', kind: 'io', label: 'V_out' },
      ],
      edges: [
        { id: 'e1', from: 'sum', to: 'amp', label: 'Error' },
        { id: 'e2', from: 'amp', to: 'out' },
        { id: 'e3', from: 'out', to: 'sum', label: 'Feedback β', style: 'dashed' },
      ],
    }));
    const sum = layout.nodes.find((n) => n.id === 'sum')!;
    const amp = layout.nodes.find((n) => n.id === 'amp')!;
    const out = layout.nodes.find((n) => n.id === 'out')!;
    assert.ok(sum.x < amp.x && amp.x < out.x, 'Expected left-to-right stage progression');
    const fb = layout.edges.find((e) => e.id === 'e3')!;
    assert.equal(fb.isBackEdge, true);
    assert.ok(fb.labelY > out.y + out.h, 'Expected feedback loop routed below main blocks');
  });

  test('computeDiagramLayout separates parallel Yes/No edges between the same two nodes without label overlap', () => {
    const layout = computeDiagramLayout(withSchema({
      diagramKind: 'flowchart',
      direction: 'TD',
      nodes: [
        { id: 'd1', kind: 'decision', label: 'Check input?' },
        { id: 'p1', kind: 'process', label: 'Proceed' },
      ],
      edges: [
        { id: 'e_yes', from: 'd1', to: 'p1', label: 'Yes' },
        { id: 'e_no', from: 'd1', to: 'p1', label: 'No' },
      ],
    }));

    const yes = layout.edges.find((e) => e.id === 'e_yes')!;
    const no = layout.edges.find((e) => e.id === 'e_no')!;
    const centerGap = Math.abs(yes.labelX - no.labelX);
    const minRequiredGap = (yes.labelWidth + no.labelWidth) / 2;
    assert.ok(
      centerGap > minRequiredGap,
      `Expected parallel edge labels not to overlap (centerGap=${centerGap}, minRequired=${minRequiredGap})`
    );
    assert.notEqual(yes.pathD, no.pathD);
  });

  test('computeDiagramLayout routes self-loop edges as open loops without doubling back along the same path', () => {
    const tdLayout = computeDiagramLayout(withSchema({
      diagramKind: 'flowchart',
      direction: 'TD',
      nodes: [{ id: 'n1', kind: 'process', label: 'Poll status register' }],
      edges: [{ id: 'loop', from: 'n1', to: 'n1', label: 'Wait' }],
    }));

    const tdLoop = tdLayout.edges[0]!;
    assert.equal(tdLoop.isBackEdge, true);
    const tdCoords = tdLoop.pathD.match(/[ML]\s*[-\d.]+\s+[-\d.]+/g) ?? [];
    assert.ok(tdCoords.length >= 5, 'Expected open rectangular self-loop path in TD');
    assert.notEqual(tdCoords[0]?.slice(1).trim(), tdCoords[tdCoords.length - 1]?.slice(1).trim());

    const lrLayout = computeDiagramLayout(withSchema({
      diagramKind: 'block_diagram',
      direction: 'LR',
      nodes: [{ id: 'b1', kind: 'stage', label: 'Integrator' }],
      edges: [{ id: 'loop_lr', from: 'b1', to: 'b1', label: 'Self' }],
    }));
    const lrLoop = lrLayout.edges[0]!;
    assert.equal(lrLoop.isBackEdge, true);
    const lrCoords = lrLoop.pathD.match(/[ML]\s*[-\d.]+\s+[-\d.]+/g) ?? [];
    assert.ok(lrCoords.length >= 5, 'Expected open rectangular self-loop path in LR');
    assert.notEqual(lrCoords[0]?.slice(1).trim(), lrCoords[lrCoords.length - 1]?.slice(1).trim());
  });
});
