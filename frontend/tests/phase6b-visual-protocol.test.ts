import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createVisualTagStreamFilter,
  extractAndStripVisualBlocks,
} from '../api/_lib/orchestration/visualSelector.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { VISUAL_SCHEMA_VERSION } from '../shared/visualContracts.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';

function createStreamingGateway(chunks: readonly string[], opts: { readonly failAfterChunks?: boolean } = {}): TextProviderGateway {
  return {
    getCapabilities() {
      return [];
    },
    async executeText(req, callbacks) {
      let emitted = '';
      if (req.stream) {
        for (const c of chunks) {
          emitted += c;
          callbacks?.onChunk?.(c);
        }
      } else {
        emitted = chunks.join('');
      }
      if (opts.failAfterChunks) {
        return {
          status: 'error',
          completionState: 'interrupted',
          answer: emitted,
          provider: 'mock-openai',
          modelId: 'mock-text-model',
          attempts: 1,
          fallbackUsed: false,
          error: {
            code: 'STREAM_INTERRUPTED',
            message: 'Upstream stream interrupted.',
            retryable: false,
            afterPartialStream: true,
          },
        };
      }
      return {
        status: 'success',
        completionState: 'completed',
        answer: emitted,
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

function runStreamFilter(input: string, chunkSize = 1): string {
  let out = '';
  const filter = createVisualTagStreamFilter((delta) => {
    out += delta;
  });
  for (let i = 0; i < input.length; i += chunkSize) {
    filter.push(input.slice(i, i + chunkSize));
  }
  filter.flush();
  return out;
}

describe('ARC Phase 6B — Visual Streaming Gate Page Corrections', () => {
  describe('Visual-streaming protocol gate', () => {
    it('handles extra opening angle brackets immediately before recognized visual tags without leaking raw JSON', () => {
      const payload = '{"id":"cmp-1","category":"comparison_card","payload":{"schemaVersion":"1.0","columns":["A","B"],"rows":[]},"fallbackText":"Fallback"}';
      const inputs = [
        `Intro <<arc_visual_block>${payload}</arc_visual_block> End`,
        `Intro <<<arc_visual_block>${payload}</arc_visual_block> End`,
        `Intro <<ARC_VISUAL_BLOCK attr="x">${payload}</ARC_VISUAL_BLOCK> End`,
      ];

      for (const input of inputs) {
        const streamedChar = runStreamFilter(input, 1);
        const streamedWhole = runStreamFilter(input, input.length);
        const finalized = extractAndStripVisualBlocks(input);

        assert.doesNotMatch(streamedChar, /arc_visual_block/i);
        assert.doesNotMatch(streamedChar, /"category":"comparison_card"/);
        assert.doesNotMatch(finalized.cleanText, /arc_visual_block/i);
        assert.doesNotMatch(finalized.cleanText, /"category":"comparison_card"/);
        assert.equal(streamedChar, streamedWhole);
        assert.equal(streamedChar.trim(), finalized.cleanText.trim());
      }
    });

    it('strips stray closing visual tags with or without attributes consistently in streamed and finalized output', () => {
      const cases = [
        'Before </arc_visual_block> After',
        'Before </arc_visual_block   > After',
        'Before </arc_visual_block foo="bar"> After',
        'Before </arc_visual_block foo="bar"',
      ];

      for (const input of cases) {
        const streamedChar = runStreamFilter(input, 1);
        const finalized = extractAndStripVisualBlocks(input);
        assert.doesNotMatch(streamedChar, /arc_visual_block|foo="bar"/i);
        assert.doesNotMatch(finalized.cleanText, /arc_visual_block|foo="bar"/i);
        assert.equal(streamedChar.trimEnd(), finalized.cleanText.trimEnd());
      }
    });

    it('strips unfinished opening tags with attributes and quoted > consistently across stream and finalize', () => {
      const cases = [
        'Start <arc_visual_block',
        'Start <arc_visual_block attr="long_unfinished_value',
        'Start <arc_visual_block attr="a>b">{"secret":"RAW_LEAK"}</arc_visual_block> End',
        'Start <arc_visual_block attr="1">{"secret":"RAW_LEAK"',
      ];

      for (const input of cases) {
        const streamedChar = runStreamFilter(input, 1);
        const finalized = extractAndStripVisualBlocks(input);
        assert.doesNotMatch(streamedChar, /RAW_LEAK|arc_visual_block|long_unfinished_value/i);
        assert.doesNotMatch(finalized.cleanText, /RAW_LEAK|arc_visual_block|long_unfinished_value/i);
        assert.equal(streamedChar.trimEnd(), finalized.cleanText.trimEnd());
      }
    });

    it('strips fragmented nested tags at every boundary and handles interrupted payloads consistently', async () => {
      const full =
        'Alpha <arc_visual_block attr="' +
        'z'.repeat(40) +
        '"><arc_visual_block>{"inner":1}</arc_visual_block>{"outer":"LEAK"}</arc_visual_block> Omega';

      for (let split = 1; split < full.length; split += 7) {
        let out = '';
        const filter = createVisualTagStreamFilter((d) => {
          out += d;
        });
        filter.push(full.slice(0, split));
        filter.push(full.slice(split));
        filter.flush();
        assert.doesNotMatch(out, /LEAK|inner|arc_visual_block/i);
        assert.equal(out.replace(/\s+/g, ' ').trim(), 'Alpha Omega');
      }

      const interruptedChunks = [
        'Step 1: V = 5 V.\n<',
        'arc_visual_block attr="1',
        '">{"leaked":"interrupted',
      ];
      const streamedEvents: string[] = [];
      const res = await executeOrchestratedTurn(
        { message: 'Explain resistor divider', stream: true },
        { gateway: createStreamingGateway(interruptedChunks, { failAfterChunks: true }) },
        {
          onEvent: (ev) => {
            if (ev.type === 'chunk') streamedEvents.push(ev.delta);
          },
        }
      );

      assert.equal(res.status, 'error');
      assert.equal(res.completionState, 'interrupted');
      const streamedText = streamedEvents.join('');
      assert.doesNotMatch(streamedText, /leaked|arc_visual_block/i);
      assert.doesNotMatch(res.answer, /leaked|arc_visual_block/i);
      assert.equal(streamedText.trimEnd(), res.answer.trimEnd());
    });

    it('disables provider-generated visual block rendering by default while preserving deterministic blocks', async () => {
      const validComparison = JSON.stringify({
        id: 'provider-cmp-1',
        category: 'comparison_card',
        title: 'Provider Comparison',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['BJT', 'MOSFET'],
          rows: [{ criterion: 'Control', values: ['Current', 'Voltage'] }],
        },
        fallbackText: 'BJT is current-controlled; MOSFET is voltage-controlled.',
      });

      const res = await executeOrchestratedTurn(
        { message: 'Compare BJT and MOSFET', stream: true },
        {
          gateway: createStreamingGateway([
            'Comparison overview.\n\n',
            `<arc_visual_block>${validComparison}</arc_visual_block>`,
          ]),
        }
      );

      assert.equal(res.status, 'success');
      assert.equal(res.blocks, undefined, 'Provider-generated visual blocks must be disabled by default');
      assert.doesNotMatch(res.answer, /<arc_visual_block>/i);
      assert.doesNotMatch(res.answer, /provider-cmp-1/);
    });

    it('preserves ordinary math comparisons, Markdown, and code examples', () => {
      const proseCases = [
        'Check whether v_in < v_ref and x < a before proceeding.',
        'If 1 < 2 < 3 and i < arc_length, keep going.',
        '```c\nif (adc < threshold && a < b) { return 1; }\n```',
        'Tail comparison x < a',
      ];

      for (const prose of proseCases) {
        const streamed = runStreamFilter(prose, 1);
        const finalized = extractAndStripVisualBlocks(prose);
        assert.equal(streamed, prose);
        assert.equal(finalized.cleanText, prose);
      }
    });
  });

});
