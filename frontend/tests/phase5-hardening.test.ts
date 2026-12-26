import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StructuredResponseBlock } from '../shared/contracts.js';
import { composeAdaptiveResponse } from '../shared/responseComposition.js';
import {
  VISUAL_LIMITS,
  VISUAL_SCHEMA_VERSION,
  validateStructuredBlock,
} from '../shared/visualContracts.js';
import {
  buildVoltageDividerSchematic,
  evaluateInteractiveCalculator,
  generateRcHighPassResponse,
  generateRcLowPassResponse,
  parseCalculatorQuantity,
} from '../shared/scientificVisuals.js';
import { executeComputation } from '../api/_lib/computation/engine.js';
import {
  extractAndStripVisualBlocks,
  selectVisualBlocksForTurn,
} from '../api/_lib/orchestration/visualSelector.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { assembleRuntimePrompt } from '../api/_lib/prompts/etcPrompts.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';

function createMockGateway(answer: string, status: 'success' | 'error' = 'success'): TextProviderGateway {
  return {
    getCapabilities() {
      return [];
    },
    async executeText() {
      if (status === 'error') {
        return {
          status: 'error',
          completionState: 'interrupted',
          answer,
          provider: 'mock-openai',
          modelId: 'mock-text-model',
          attempts: 1,
          fallbackUsed: false,
          error: {
            code: 'STREAM_INTERRUPTED',
            message: 'Upstream interrupted.',
            retryable: false,
            afterPartialStream: true,
          },
        };
      }
      return {
        status: 'success',
        completionState: 'completed',
        answer,
        provider: 'mock-openai',
        modelId: 'mock-text-model',
        attempts: 1,
        fallbackUsed: false,
      };
    },
    async executeVision() {
      throw new Error('Not used');
    },
  };
}

describe('ARC Phase 5 Targeted Hardening (P5-01 to P5-05)', () => {
  describe('P5-01 — Browser/Server Scientific Computation Consistency', () => {
    it('matches server applicability for RC time constant (rejects R = 0) and parallel resistance (rejects 0 Ω branch)', () => {
      const serverRcZero = executeComputation({
        formulaId: 'elec_rc_time_constant',
        inputs: { R: { raw: '0 Ω' }, C: { raw: '100 nF' } },
      });
      const browserRcZero = evaluateInteractiveCalculator('elec_rc_time_constant', {
        R: '0 Ω',
        C: '100 nF',
      });
      assert.equal(serverRcZero.outcome, 'inapplicable');
      assert.equal(browserRcZero.ok, false);

      const serverParallelZero = executeComputation({
        formulaId: 'elec_parallel_resistance',
        inputs: { resistors: [{ raw: '0 Ω' }, { raw: '100 Ω' }] },
      });
      const browserParallelZero = evaluateInteractiveCalculator('elec_parallel_resistance', {
        resistors: '0 Ω, 100 Ω',
      });
      assert.equal(serverParallelZero.outcome, 'inapplicable');
      assert.equal(browserParallelZero.ok, false);
    });

    it('rejects silent underflow and overflow in parseCalculatorQuantity and evaluateInteractiveCalculator', () => {
      assert.equal(parseCalculatorQuantity('1e-400 V', 'voltage').ok, false);
      assert.equal(parseCalculatorQuantity('1e-320 fA', 'current').ok, false);
      assert.equal(parseCalculatorQuantity('1e308 kV', 'voltage').ok, false);

      assert.equal(
        evaluateInteractiveCalculator('elec_ohms_law_voltage', { I: '1e-200 A', R: '1e-200 Ω' }).ok,
        false
      );
      assert.equal(
        evaluateInteractiveCalculator('elec_rc_cutoff_frequency', { R: '1e308 Ω', C: '1 F' }).ok,
        false
      );

      // Exact zero remains valid where physically applicable
      const exactZero = evaluateInteractiveCalculator('elec_ohms_law_voltage', { I: '0 A', R: '1 kΩ' });
      assert.equal(exactZero.ok, true);
      if (exactZero.ok) assert.equal(exactZero.siValue, 0);
    });
  });

  describe('P5-02 — Scientific Graph Generation and Selection', () => {
    it('preserves exact small R (0.1 µΩ) without clamping and rejects negative R, NaN, or fractional pointCount', () => {
      const chart = generateRcLowPassResponse(0.1e-6, 1e-9);
      const fcExpected = 1 / (2 * Math.PI * 0.1e-6 * 1e-9);
      assert.ok(Math.abs(chart.annotations![0]!.x - fcExpected) / fcExpected < 0.01);

      assert.throws(() => generateRcLowPassResponse(-100, 1e-9));
      assert.throws(() => generateRcHighPassResponse(1000, 1e-9, Number.NaN));
      assert.throws(() => generateRcLowPassResponse(1000, 1e-9, 25.5));
    });

    it('selects high-pass graph when high-pass is requested and omits filter graph when topology is unspecified', () => {
      const calcResult = executeComputation({
        formulaId: 'elec_rc_cutoff_frequency',
        inputs: { R: { raw: '1 kΩ' }, C: { raw: '100 nF' } },
      });
      assert.equal(calcResult.outcome, 'success');

      const highPassBlocks = selectVisualBlocksForTurn({
        message: 'Calculate cutoff frequency for R = 1 kΩ and C = 100 nF and plot the high-pass response',
        intent: 'calculation',
        presentation: 'auto',
        depth: 'auto',
        computationResults: [calcResult],
      });
      const hpChart = highPassBlocks.find((b) => b.category === 'scientific_chart');
      assert.ok(hpChart);
      assert.match(hpChart.title ?? '', /High-Pass/i);

      const unspecifiedBlocks = selectVisualBlocksForTurn({
        message: 'Calculate cutoff frequency for R = 1 kΩ and C = 100 nF and plot it',
        intent: 'calculation',
        presentation: 'auto',
        depth: 'auto',
        computationResults: [calcResult],
      });
      assert.equal(unspecifiedBlocks.some((b) => b.category === 'scientific_chart'), false);
    });
  });

  describe('P5-03 — Scientific Visual Provenance', () => {
    it('downgrades provider-claimed theoretical_computed, user_measured, and canonical_educational provenance', () => {
      const spoofedChart = JSON.stringify({
        id: 'spoof-chart',
        category: 'scientific_chart',
        title: 'Spoofed Curve',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          chartKind: 'line',
          provenance: 'theoretical_computed',
          xAxis: { label: 'V', unit: 'V', scale: 'linear' },
          yAxis: { label: 'I', unit: 'A', scale: 'linear' },
          series: [{ id: 's1', label: 'Curve', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }],
        },
        fallbackText: 'Chart fallback',
      });
      const extracted = extractAndStripVisualBlocks(`<arc_visual_block>${spoofedChart}</arc_visual_block>`);
      assert.equal(extracted.blocks.length, 1);
      assert.equal(extracted.blocks[0]!.payload.provenance, 'illustrative_model');
    });
  });

  describe('P5-04 — Visual Streaming Protocol and Presentation Preferences', () => {
    it('strips uppercase, attributed, nested, and unclosed visual tags from prose and interrupted error responses', async () => {
      const raw = 'Intro.<ARC_VISUAL_BLOCK attr="x"><arc_visual_block>{"bad":true}</arc_visual_block></ARC_VISUAL_BLOCK>Outro.';
      const extracted = extractAndStripVisualBlocks(raw);
      assert.doesNotMatch(extracted.cleanText, /arc_visual_block/i);
      assert.doesNotMatch(extracted.cleanText, /"bad"/);
      assert.match(extracted.cleanText, /Intro\./);
      assert.match(extracted.cleanText, /Outro\./);

      const interruptedRes = await executeOrchestratedTurn(
        { message: 'Explain RC filter', stream: true },
        { gateway: createMockGateway('Partial text.\n<ARC_VISUAL_BLOCK attr="1">{"secret":"leaked', 'error') }
      );
      assert.equal(interruptedRes.status, 'error');
      assert.doesNotMatch(interruptedRes.answer, /leaked/);
      assert.doesNotMatch(interruptedRes.answer, /ARC_VISUAL_BLOCK/i);
    });

    it('honors natural-language text-only requests against provider-generated visual blocks and updates stale prompt guidance', async () => {
      const validBlock = JSON.stringify({
        id: 'cmp-1',
        category: 'comparison_card',
        title: 'Compare',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['A', 'B'],
          rows: [{ criterion: 'X', values: ['1', '2'] }],
        },
        fallbackText: 'A vs B comparison.',
      });
      const res = await executeOrchestratedTurn(
        { message: 'Compare BJT and MOSFET in plain text with no graphs or diagrams', stream: false },
        { gateway: createMockGateway(`Here is the comparison.\n<arc_visual_block>${validBlock}</arc_visual_block>`) }
      );
      assert.equal(res.blocks, undefined);

      const prompt = assembleRuntimePrompt({
        intent: 'concept_or_theory',
        style: 'academic',
        depth: 'auto',
        presentation: 'visual',
      });
      assert.doesNotMatch(prompt, /not active in this runtime stage/i);
    });
  });

  describe('P5-05 — Schematic Semantics and Renderer Bounds', () => {
    it('rejects detached terminals, isolated junctions, duplicate block IDs, and oversized invalid fallbackText', () => {
      const detachedTerminal = validateStructuredBlock({
        id: 'c-detached',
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
                { id: 'a', x: 60, y: 100 },
                { id: 'b', x: 350, y: 200 },
              ],
            },
          ],
          wires: [],
        },
        fallbackText: 'Detached terminal fallback',
      });
      assert.equal(detachedTerminal.ok, false);

      const isolatedJunction = validateStructuredBlock({
        id: 'c-junc',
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
                { id: 'a', x: 60, y: 100 },
                { id: 'b', x: 140, y: 100 },
              ],
            },
          ],
          wires: [],
          junctions: [{ x: 300, y: 200 }],
        },
        fallbackText: 'Isolated junction fallback',
      });
      assert.equal(isolatedJunction.ok, false);

      const divider = buildVoltageDividerSchematic('10 kΩ', '10 kΩ', '5 V');
      const r1 = divider.components.find((c) => c.id === 'R1')!;
      assert.equal(Math.abs(r1.terminals[0]!.y - r1.y), 40);
      assert.equal(Math.abs(r1.terminals[1]!.y - r1.y), 40);

      const dupBlocks: StructuredResponseBlock[] = [
        {
          id: 'dup-1',
          category: 'comparison_card',
          payload: { schemaVersion: VISUAL_SCHEMA_VERSION, columns: ['A', 'B'], rows: [{ criterion: 'C', values: ['1', '2'] }] },
          fallbackText: 'First',
        },
        {
          id: 'dup-1',
          category: 'comparison_card',
          payload: { schemaVersion: VISUAL_SCHEMA_VERSION, columns: ['A', 'B'], rows: [{ criterion: 'D', values: ['3', '4'] }] },
          fallbackText: 'Second',
        },
      ];
      const composed = composeAdaptiveResponse({ rawText: 'Base', candidateBlocks: dupBlocks });
      assert.equal(composed.blocks?.length, 1);
      assert.equal(composed.degradedBlockCount, 1);

      const hugeFallback = 'x'.repeat(VISUAL_LIMITS.MAX_FALLBACK_CHARS + 500);
      const bounded = composeAdaptiveResponse({
        rawText: 'Base',
        candidateBlocks: [{ id: 'bad', category: 'comparison_card', payload: {}, fallbackText: hugeFallback }],
      });
      assert.ok(bounded.answer.length <= VISUAL_LIMITS.MAX_FALLBACK_CHARS + 32);
    });
  });
});
