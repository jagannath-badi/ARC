import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StructuredResponseBlock } from '../shared/contracts.js';
import { composeAdaptiveResponse } from '../shared/responseComposition.js';
import {
  SUPPORTED_VISUAL_CATEGORIES,
  VISUAL_LIMITS,
  VISUAL_SCHEMA_VERSION,
  validateStructuredBlock,
} from '../shared/visualContracts.js';
import {
  buildInvertingOpAmpSchematic,
  buildRcHighPassSchematic,
  buildRcLowPassSchematic,
  buildVoltageDividerSchematic,
  evaluateInteractiveCalculator,
  generateLinearViCharacteristic,
  generateRcLowPassResponse,
  generateRcTransientResponse,
  generateSinusoidalWaveform,
} from '../shared/scientificVisuals.js';
import {
  extractAndStripVisualBlocks,
  selectVisualBlocksForTurn,
} from '../api/_lib/orchestration/visualSelector.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';

function createMockTextGateway(answer: string, streamChunks?: string[]): TextProviderGateway {
  return {
    getCapabilities() {
      return [];
    },
    async executeText(req, callbacks) {
      if (req.stream && streamChunks) {
        for (const chunk of streamChunks) {
          callbacks?.onChunk?.(chunk);
        }
      }
      return {
        status: 'success',
        completionState: 'completed',
        answer,
        provider: 'mock-openai',
        modelId: 'mock-text-model',
        attempts: 1,
        fallbackUsed: false,
        usage: { promptTokens: 20, completionTokens: 30, totalTokens: 50 },
      };
    },
    async executeVision() {
      throw new Error('Vision not expected in text test');
    },
  };
}

describe('ARC Phase 5 — Adaptive Visual Intelligence', () => {
  describe('A. Composition & fallback', () => {
    it('keeps simple text-only requests free of forced visual blocks', () => {
      const blocks = selectVisualBlocksForTurn({
        message: 'What is a transistor?',
        intent: 'beginner_definition',
        presentation: 'auto',
        depth: 'auto',
      });
      assert.equal(blocks.length, 0);

      const composed = composeAdaptiveResponse({
        rawText: 'A transistor is a three-terminal semiconductor device used for amplification and switching.',
        candidateBlocks: blocks,
        supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
        presentation: 'auto',
      });
      assert.equal(composed.blocks, undefined);
      assert.equal(composed.degradedBlockCount, 0);
    });

    it('honors explicit text-only preference by suppressing visual blocks to fallback text', () => {
      const chartPayload = generateRcLowPassResponse(1_000, 100e-9);
      const block: StructuredResponseBlock = {
        id: 'rc-chart-1',
        category: 'scientific_chart',
        title: 'RC Low-Pass Frequency Response',
        payload: chartPayload as unknown as Record<string, unknown>,
        fallbackText: 'First-order RC low-pass cutoff at fc = 1.59 kHz.',
      };

      const composed = composeAdaptiveResponse({
        rawText: 'Here is the RC filter response.',
        candidateBlocks: [block],
        supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
        presentation: 'text-only',
      });

      assert.equal(composed.blocks, undefined);
      assert.equal(composed.degradedBlockCount, 1);
      assert.match(composed.answer, /First-order RC low-pass cutoff at fc = 1\.59 kHz\./);
    });

    it('degrades unsupported categories like educational_demo safely to text', () => {
      assert.equal(SUPPORTED_VISUAL_CATEGORIES.has('educational_demo'), false);

      const demoBlock: StructuredResponseBlock = {
        id: 'demo-1',
        category: 'educational_demo',
        title: 'Unsupported Demo',
        payload: { steps: ['step 1'] },
        fallbackText: 'Interactive demo fallback explanation.',
      };

      const composed = composeAdaptiveResponse({
        rawText: 'Base explanation.',
        candidateBlocks: [demoBlock],
        supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
        presentation: 'auto',
      });

      assert.equal(composed.blocks, undefined);
      assert.equal(composed.degradedBlockCount, 1);
      assert.match(composed.answer, /Interactive demo fallback explanation\./);
    });

    it('preserves valid blocks alongside text and caps block count at MAX_BLOCKS_PER_RESPONSE', () => {
      const blocks: StructuredResponseBlock[] = Array.from({ length: 6 }, (_, i) => ({
        id: `cmp-${i}`,
        category: 'comparison_card',
        title: `Comparison ${i}`,
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['BJT', 'MOSFET'],
          rows: [{ criterion: 'Control', values: ['Current-controlled', 'Voltage-controlled'] }],
        },
        fallbackText: `Comparison fallback ${i}`,
      }));

      const composed = composeAdaptiveResponse({
        rawText: 'Comparison overview.',
        candidateBlocks: blocks,
        supportedCategories: SUPPORTED_VISUAL_CATEGORIES,
        presentation: 'auto',
      });

      assert.equal(composed.blocks?.length, VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE);
      assert.equal(composed.degradedBlockCount, 6 - VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE);
    });
  });

  describe('B. Schema validation & security', () => {
    it('rejects unknown block categories, missing properties, and oversized collections', () => {
      const unknown = validateStructuredBlock({
        id: 'b1',
        category: 'arbitrary_html',
        payload: {},
        fallbackText: 'fallback',
      });
      assert.equal(unknown.ok, false);

      const missingFallback = validateStructuredBlock({
        id: 'b2',
        category: 'comparison_card',
        payload: { columns: ['A', 'B'], rows: [] },
      });
      assert.equal(missingFallback.ok, false);

      const oversizedPoints = Array.from({ length: VISUAL_LIMITS.MAX_POINTS_PER_SERIES + 5 }, (_, i) => ({
        x: i + 1,
        y: i,
      }));
      const tooManyPoints = validateStructuredBlock({
        id: 'b3',
        category: 'scientific_chart',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          chartKind: 'line',
          provenance: 'theoretical_computed',
          xAxis: { label: 'f', unit: 'Hz', scale: 'linear' },
          yAxis: { label: 'V', unit: 'V', scale: 'linear' },
          series: [{ id: 's1', label: 'S1', points: oversizedPoints }],
        },
        fallbackText: 'Chart fallback',
      });
      assert.equal(tooManyPoints.ok, false);
    });

    it('rejects NaN, Infinity, invalid log domains, and XSS/script injection payloads', () => {
      const nanChart = validateStructuredBlock({
        id: 'nan-1',
        category: 'scientific_chart',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          chartKind: 'line',
          provenance: 'theoretical_computed',
          xAxis: { label: 'f', unit: 'Hz', scale: 'linear' },
          yAxis: { label: 'V', unit: 'V', scale: 'linear' },
          series: [{ id: 's1', label: 'S1', points: [{ x: 1, y: Number.NaN }] }],
        },
        fallbackText: 'Safe fallback',
      });
      assert.equal(nanChart.ok, false);

      const logZeroChart = validateStructuredBlock({
        id: 'log-0',
        category: 'scientific_chart',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          chartKind: 'frequency_response',
          provenance: 'theoretical_computed',
          xAxis: { label: 'Frequency', unit: 'Hz', scale: 'log' },
          yAxis: { label: 'Gain', unit: 'dB', scale: 'linear' },
          series: [{ id: 's1', label: 'Mag', points: [{ x: 0, y: 0 }, { x: 100, y: -3 }] }],
        },
        fallbackText: 'Log fallback',
      });
      assert.equal(logZeroChart.ok, false);

      const xssBlock = validateStructuredBlock({
        id: 'xss-1',
        category: 'comparison_card',
        title: 'Compare <script>alert(1)</script>',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['A', 'B'],
          rows: [{ criterion: 'Click', values: ['javascript:alert(1)', 'safe'] }],
        },
        fallbackText: 'Safe comparison text.',
      });
      assert.equal(xssBlock.ok, false);
    });

    it('rejects duplicate IDs and dangling references in circuits and diagrams', () => {
      const badCircuit = validateStructuredBlock({
        id: 'c-bad',
        category: 'circuit_diagram',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          provenance: 'canonical_educational',
          viewBox: { width: 400, height: 240 },
          components: [
            {
              id: 'R1',
              type: 'resistor',
              x: 100,
              y: 100,
              terminals: [
                { id: 'a', x: 80, y: 100 },
                { id: 'b', x: 120, y: 100 },
              ],
            },
          ],
          wires: [
            {
              id: 'w1',
              from: { componentId: 'R1', terminalId: 'b' },
              to: { componentId: 'C1_MISSING', terminalId: 'a' },
            },
          ],
        },
        fallbackText: 'Circuit fallback',
      });
      assert.equal(badCircuit.ok, false);

      const badDiagram = validateStructuredBlock({
        id: 'd-bad',
        category: 'flowchart',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          diagramKind: 'flowchart',
          direction: 'TD',
          nodes: [
            { id: 'n1', label: 'Start' },
            { id: 'n1', label: 'Duplicate' },
          ],
          edges: [{ id: 'e1', from: 'n1', to: 'n2' }],
        },
        fallbackText: 'Flowchart fallback',
      });
      assert.equal(badDiagram.ok, false);
    });
  });

  describe('C. Scientific graphs & waveforms', () => {
    it('computes accurate RC low-pass cutoff (-3.01 dB at fc) with theoretical provenance', () => {
      const chart = generateRcLowPassResponse(1_000, 100e-9);
      const fcExpected = 1 / (2 * Math.PI * 1_000 * 100e-9);
      assert.equal(chart.provenance, 'theoretical_computed');
      assert.equal(chart.xAxis.scale, 'log');
      assert.ok(chart.series[0]!.points.length > 20);

      // Find point closest to fc
      const closest = chart.series[0]!.points.reduce(
        (best: { x: number; y: number }, pt: { x: number; y: number }) =>
          Math.abs(pt.x - fcExpected) < Math.abs(best.x - fcExpected) ? pt : best
      );
      assert.ok(Math.abs(closest.y - -3.0103) < 0.25, `Expected ~ -3.01 dB near fc, got ${closest.y}`);
    });

    it('computes RC transient charging and linear V-I curves accurately', () => {
      const transient = generateRcTransientResponse(1_000, 1e-6, 5, 'charging');
      assert.equal(transient.provenance, 'theoretical_computed');
      const last = transient.series[0]!.points.at(-1)!;
      assert.ok(last.y > 4.95 && last.y <= 5.0);

      const vi = generateLinearViCharacteristic(100, 10);
      assert.equal(vi.provenance, 'theoretical_computed');
      const at10V = vi.series[0]!.points.at(-1)!;
      assert.equal(at10V.x, 10);
      assert.ok(Math.abs(at10V.y - 0.1) < 1e-9);
    });

    it('generates valid sinusoidal continuous and discrete-time stem waveforms', () => {
      const cont = generateSinusoidalWaveform({
        amplitude: 5,
        frequencyHz: 1_000,
        phaseDeg: 0,
        dcOffset: 0,
        cycles: 2,
        representation: 'continuous_sampled',
      });
      assert.equal(cont.representation, 'continuous_sampled');
      assert.equal(cont.provenance, 'theoretical_computed');
      assert.ok(cont.signals[0]!.samples.length >= 40);

      const disc = generateSinusoidalWaveform({
        amplitude: 3.3,
        frequencyHz: 500,
        phaseDeg: 90,
        dcOffset: 1.65,
        cycles: 1,
        representation: 'discrete_stem',
      });
      assert.equal(disc.representation, 'discrete_stem');
      assert.ok(disc.signals[0]!.samples[0]!.y > 4.9); // cos(0) * 3.3 + 1.65 = 4.95
    });
  });

  describe('D. Interactive engineering calculators', () => {
    it('evaluates supported formulas deterministically with SI prefixes and rejects singularities', () => {
      const rcResult = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', {
        R: '1 kΩ',
        C: '100 nF',
      });
      assert.equal(rcResult.ok, true);
      if (rcResult.ok) {
        const expected = 1 / (2 * Math.PI * 1000 * 100e-9);
        assert.ok(Math.abs(rcResult.siValue - expected) < 1e-6);
        assert.equal(rcResult.siUnit, 'Hz');
      }

      // Parameter update (R = 2 kΩ -> half cutoff frequency)
      const rcUpdated = evaluateInteractiveCalculator('elec_rc_cutoff_frequency', {
        R: '2 kΩ',
        C: '100 nF',
      });
      assert.equal(rcUpdated.ok, true);
      if (rcResult.ok && rcUpdated.ok) {
        assert.ok(Math.abs(rcUpdated.siValue * 2 - rcResult.siValue) < 1e-6);
      }

      // Case-sensitive mΩ vs MΩ
      const milliOhm = evaluateInteractiveCalculator('elec_ohms_law_current', {
        V: '1 V',
        R: '1 mΩ',
      });
      const megaOhm = evaluateInteractiveCalculator('elec_ohms_law_current', {
        V: '1 V',
        R: '1 MΩ',
      });
      assert.equal(milliOhm.ok, true);
      assert.equal(megaOhm.ok, true);
      if (milliOhm.ok && megaOhm.ok) {
        assert.equal(milliOhm.siValue, 1000);
        assert.equal(megaOhm.siValue, 1e-6);
      }

      // Singular R = 0
      const singular = evaluateInteractiveCalculator('elec_ohms_law_current', {
        V: '5 V',
        R: '0 Ω',
      });
      assert.equal(singular.ok, false);
    });
  });

  describe('E. Canonical circuits & cyclic flowcharts', () => {
    it('builds valid canonical schematics with connected terminals and junction markers', () => {
      for (const builder of [
        () => buildRcLowPassSchematic('1 kΩ', '100 nF'),
        () => buildRcHighPassSchematic('10 kΩ', '10 nF'),
        () => buildVoltageDividerSchematic('10 kΩ', '10 kΩ', '5 V'),
        () => buildInvertingOpAmpSchematic('1 kΩ', '10 kΩ'),
      ]) {
        const payload = builder();
        const result = validateStructuredBlock({
          id: 'canonical-circuit',
          category: 'circuit_diagram',
          payload: payload as unknown as Record<string, unknown>,
          fallbackText: 'Canonical circuit fallback.',
        });
        assert.equal(result.ok, true);
      }
    });

    it('accepts cyclic flowcharts safely within node and edge bounds', () => {
      const cyclic = validateStructuredBlock({
        id: 'loop-flow',
        category: 'flowchart',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          diagramKind: 'flowchart',
          direction: 'TD',
          nodes: [
            { id: 'check', label: 'Measure Vcc', kind: 'process' },
            { id: 'ok', label: 'Within spec?', kind: 'decision' },
            { id: 'adjust', label: 'Adjust regulator', kind: 'process' },
            { id: 'done', label: 'Proceed', kind: 'start_end' },
          ],
          edges: [
            { id: 'e1', from: 'check', to: 'ok' },
            { id: 'e2', from: 'ok', to: 'done', label: 'Yes' },
            { id: 'e3', from: 'ok', to: 'adjust', label: 'No' },
            { id: 'e4', from: 'adjust', to: 'check', label: 'Retry', style: 'dashed' },
          ],
        },
        fallbackText: 'Troubleshooting loop fallback.',
      });
      assert.equal(cyclic.ok, true);
    });
  });

  describe('F. Provider protocol compatibility & orchestrator integration', () => {
    it('extracts valid visual blocks from provider output while stripping raw block markup from prose', () => {
      const validComparison = JSON.stringify({
        id: 'cmp-bjt-mosfet',
        category: 'comparison_card',
        title: 'BJT vs MOSFET',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['BJT', 'MOSFET'],
          rows: [{ criterion: 'Input Impedance', values: ['Moderate', 'Very High'] }],
        },
        fallbackText: 'BJT has moderate input impedance; MOSFET has very high gate impedance.',
      });

      const raw = `Here is the comparison:\n\n<arc_visual_block>${validComparison}</arc_visual_block>\n\nChoose MOSFET for high-impedance switching.`;
      const extracted = extractAndStripVisualBlocks(raw);
      assert.equal(extracted.blocks.length, 1);
      assert.equal(extracted.blocks[0]!.category, 'comparison_card');
      assert.doesNotMatch(extracted.cleanText, /<arc_visual_block>/);
      assert.match(extracted.cleanText, /Here is the comparison:/);
      assert.match(extracted.cleanText, /Choose MOSFET for high-impedance switching\./);
    });

    it('preserves readable text when provider emits malformed visual block JSON', async () => {
      const gateway = createMockTextGateway(
        'An RC filter attenuates high frequencies.\n\n<arc_visual_block>{not valid json</arc_visual_block>'
      );

      const res = await executeOrchestratedTurn(
        { message: 'Explain an RC low-pass filter', stream: false },
        { gateway }
      );

      assert.equal(res.status, 'success');
      assert.equal(res.completionState, 'completed');
      assert.match(res.answer, /An RC filter attenuates high frequencies\./);
      assert.doesNotMatch(res.answer, /<arc_visual_block>/);
    });

    it('attaches deterministic calculator/chart blocks on calculation turns when visually appropriate without extra LLM calls', async () => {
      const gateway = createMockTextGateway('unused');
      const res = await executeOrchestratedTurn(
        {
          message: 'Calculate cutoff frequency for R = 1 kΩ and C = 100 nF and plot how it behaves',
          stream: false,
        },
        { gateway }
      );

      assert.equal(res.status, 'success');
      assert.equal(res.provider, 'ARC Deterministic Computation');
      assert.equal(res.attempts, 0);
      assert.ok(res.blocks && res.blocks.length >= 1);
    });
  });
});
