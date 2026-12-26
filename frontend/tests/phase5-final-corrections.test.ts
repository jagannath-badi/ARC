import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateStructuredBlock } from '../shared/visualContracts.js';
import {
  buildInvertingOpAmpSchematic,
  buildRcHighPassSchematic,
  buildRcLowPassSchematic,
  buildVoltageDividerSchematic,
} from '../shared/scientificVisuals.js';
import {
  createVisualTagStreamFilter,
  extractAndStripVisualBlocks,
} from '../api/_lib/orchestration/visualSelector.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';

function createCharStreamGateway(fullText: string): TextProviderGateway {
  return {
    getCapabilities() {
      return [];
    },
    async executeText(req, callbacks) {
      if (req.stream) {
        for (const ch of fullText) {
          callbacks?.onChunk?.(ch);
        }
      }
      return {
        status: 'success',
        completionState: 'completed',
        answer: fullText,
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

describe('ARC Phase 5 Final Localized Corrections (F5-01 to F5-03)', () => {
  it('F5-01: strips fragmented nested visual tags with long attributes during char-by-char streaming', () => {
    const input =
      'Intro <arc_visual_block><arc_visual_block attr="' +
      'x'.repeat(80) +
      '">{"nested":true}</arc_visual_block>{"outer":"RAW_PROBE"}</arc_visual_block> End';

    let streamed = '';
    const filter = createVisualTagStreamFilter((delta) => {
      streamed += delta;
    });
    for (const ch of input) {
      filter.push(ch);
    }
    filter.flush();

    assert.doesNotMatch(streamed, /RAW_PROBE/);
    assert.doesNotMatch(streamed, /arc_visual_block/i);
    assert.equal(streamed.replace(/\s+/g, ' ').trim(), 'Intro End');

    const extracted = extractAndStripVisualBlocks(input);
    assert.doesNotMatch(extracted.cleanText, /RAW_PROBE/);
    assert.equal(extracted.cleanText.replace(/\s+/g, ' ').trim(), 'Intro End');
  });

  it('F5-02: preserves safe bounded fallbackText from unsupported visual blocks even without surrounding prose', async () => {
    const payload =
      '<arc_visual_block>{"id":"demo","category":"educational_demo","payload":{},"fallbackText":"Useful fallback"}</arc_visual_block>';

    const res = await executeOrchestratedTurn(
      { message: 'Show me a demo', stream: true },
      { gateway: createCharStreamGateway(payload) }
    );

    assert.equal(res.status, 'success');
    assert.equal(res.completionState, 'completed');
    assert.match(res.answer, /Useful fallback/);
    assert.doesNotMatch(res.answer, /"id":"demo"/);

    // Also when prose exists
    const resWithProse = await executeOrchestratedTurn(
      { message: 'Show me a demo', stream: false },
      { gateway: createCharStreamGateway(`Intro text.\n\n${payload}`) }
    );
    assert.match(resWithProse.answer, /Intro text\./);
    assert.match(resWithProse.answer, /Useful fallback/);
  });

  it('F5-03: rejects shifted resistor terminal (170, 30) and validates all 4 canonical schematics against exact anchors', () => {
    const rcLowPass = buildRcLowPassSchematic('1 kΩ', '100 nF');
    const mutated = {
      ...rcLowPass,
      components: rcLowPass.components.map((c) =>
        c.id === 'R1'
          ? {
              ...c,
              terminals: [
                { id: 'a', x: 170, y: 30 },
                { id: 'b', x: 210, y: 80 },
              ],
            }
          : c
      ),
    };

    const bad = validateStructuredBlock({
      id: 'bad-anchor',
      category: 'circuit_diagram',
      payload: mutated as unknown as Record<string, unknown>,
      fallbackText: 'Mutated RC low-pass',
    });
    assert.equal(bad.ok, false);

    for (const payload of [
      buildRcLowPassSchematic('1 kΩ', '100 nF'),
      buildRcHighPassSchematic('10 kΩ', '10 nF'),
      buildVoltageDividerSchematic('10 kΩ', '10 kΩ', '5 V'),
      buildInvertingOpAmpSchematic('1 kΩ', '10 kΩ'),
    ]) {
      const ok = validateStructuredBlock({
        id: 'canonical-ok',
        category: 'circuit_diagram',
        payload: payload as unknown as Record<string, unknown>,
        fallbackText: 'Canonical circuit',
      });
      assert.equal(ok.ok, true);
    }
  });
});
