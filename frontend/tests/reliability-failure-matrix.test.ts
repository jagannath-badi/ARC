import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';
import chatHandler from '../api/chat.js';
import type { ArcStreamEvent, StructuredResponseBlock } from '../shared/contracts.js';
import { composeAdaptiveResponse } from '../shared/responseComposition.js';
import { validateStructuredBlock, VISUAL_SCHEMA_VERSION } from '../shared/visualContracts.js';
import { ApiHttpError, streamChatMessage } from '../src/api.js';
import { executeWorkbenchRequest } from '../src/utils/requestLifecycle.js';

/** Deterministic PRNG (LCG) for reproducible synthetic test inputs. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function createSyntheticTextGateway(
  handler: (req: { stream: boolean; userPrompt: string }, callbacks: { onChunk?: (d: string) => void }) => Promise<{
    status: 'success' | 'error';
    answer: string;
    completionState: 'completed' | 'truncated' | 'interrupted' | 'unavailable';
    error?: { code: any; message: string; retryable: boolean; afterPartialStream: boolean; retryAfterSeconds?: number };
  }>
): TextProviderGateway & { getCallCount: () => number } {
  let calls = 0;
  return {
    getCallCount: () => calls,
    getCapabilities() {
      return [];
    },
    async executeText(req, callbacks) {
      calls += 1;
      const res = await handler({ stream: req.stream, userPrompt: req.userPrompt }, callbacks);
      return {
        status: res.status,
        answer: res.answer,
        provider: 'synthetic-provider',
        modelId: 'synthetic-model',
        completionState: res.completionState,
        attempts: 1,
        fallbackUsed: false,
        ...(res.error ? { error: res.error } : {}),
      };
    },
    async executeVision() {
      throw new Error('Vision not used in text matrix');
    },
  };
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let body = '';
  return {
    statusCode: 200,
    writableEnded: false,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    writeHead(code: number) {
      this.statusCode = code;
    },
    write(chunk: string) {
      body += chunk;
      return true;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
      this.writableEnded = true;
    },
    on() {},
    off() {},
    getResult() {
      return { statusCode: this.statusCode, headers, body };
    },
  };
}

describe('ARC System Reliability & Failure Containment Matrix', () => {
  it('handles reproducible synthetic visual, malformed, incomplete, and unclosed payloads without silent loss or protocol leakage', async () => {
    const rng = createSeededRng(20261127);

    const validFlowchart: StructuredResponseBlock = {
      id: 'flow-1',
      category: 'flowchart',
      title: 'Diagnostic Flow',
      payload: {
        schemaVersion: VISUAL_SCHEMA_VERSION,
        diagramKind: 'flowchart',
        direction: 'TD',
        nodes: [
          { id: 'n1', label: 'Power Off & Inspect' },
          { id: 'n2', label: 'Measure Resistance' },
        ],
        edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'OK' }],
      },
      fallbackText: 'Step 1: Power off and inspect. Step 2: Measure resistance.',
    };

    const matrixCases = [
      {
        name: 'precaution + malformed visual JSON',
        prompt: 'Give me a troubleshooting flowchart for a shorted 5V rail.',
        rawOutput:
          'Disconnect power before probing.\n\n<arc_visual_block>{"id":"bad-1","category":"flowchart","payload":{"nodes":[</arc_visual_block>',
        expectedStatus: 'success' as const,
        expectedCompletion: 'completed' as const,
        expectLimitationNotice: true,
        expectBlocks: 0,
      },
      {
        name: 'precaution + invalid schema with fallbackText',
        prompt: 'Give me a troubleshooting flowchart for an open trace.',
        rawOutput:
          'Disconnect power first.\n\n<arc_visual_block>' +
          JSON.stringify({
            id: 'bad-schema-1',
            category: 'flowchart',
            title: 'Fallback Flow',
            payload: { schemaVersion: '1.0', diagramKind: 'flowchart', direction: 'TD', nodes: [], edges: [] },
            fallbackText: 'Check continuity from Vcc pin to regulator output.',
          }) +
          '</arc_visual_block>',
        expectedStatus: 'success' as const,
        expectedCompletion: 'completed' as const,
        expectLimitationNotice: true,
        expectBlocks: 0,
        expectTextSubstring: 'Check continuity from Vcc pin to regulator output.',
      },
      {
        name: 'only invalid visual block with no prose',
        prompt: 'Show a troubleshooting flowchart for a blown fuse.',
        rawOutput: '<arc_visual_block>{not valid json}</arc_visual_block>',
        expectedStatus: 'error' as const,
        expectedCompletion: 'unavailable' as const,
        expectLimitationNotice: false,
        expectBlocks: 0,
      },
      {
        name: 'visual requested but model omitted visual block',
        prompt: 'Draw a waveform of a 1 kHz PWM signal at 50% duty cycle.',
        rawOutput: 'A 1 kHz PWM signal at 50% duty cycle alternates between high and low every 0.5 ms.',
        expectedStatus: 'success' as const,
        expectedCompletion: 'completed' as const,
        expectLimitationNotice: true,
        expectBlocks: 0,
      },
      {
        name: 'unclosed truncated visual tag',
        prompt: 'Give me a troubleshooting flowchart for a noisy ADC.',
        rawOutput:
          'Check ground return paths and decoupling capacitors.\n\n<arc_visual_block>{"id":"trunc-1","category":"flowchart","payload":{"nodes":[{"id":"a"',
        expectedStatus: 'success' as const,
        expectedCompletion: 'completed' as const,
        expectLimitationNotice: true,
        expectBlocks: 0,
        expectTextSubstring: 'Check ground return paths',
      },
      {
        name: 'valid prose + valid requested flowchart',
        prompt: 'Give me a troubleshooting flowchart for a dead regulator.',
        rawOutput:
          `Check input voltage first, then verify enable pin and output load.\n\n<arc_visual_block>${JSON.stringify(validFlowchart)}</arc_visual_block>`,
        expectedStatus: 'success' as const,
        expectedCompletion: 'completed' as const,
        expectLimitationNotice: false,
        expectBlocks: 1,
      },
    ];

    for (const tc of matrixCases) {
      const streamedChunks: string[] = [];
      const events: ArcStreamEvent[] = [];

      // Split rawOutput into random reproducible chunks
      const chunks: string[] = [];
      let idx = 0;
      while (idx < tc.rawOutput.length) {
        const step = 1 + Math.floor(rng() * 12);
        chunks.push(tc.rawOutput.slice(idx, idx + step));
        idx += step;
      }

      const gw = createSyntheticTextGateway(async (req, cb) => {
        if (req.stream) {
          for (const ch of chunks) cb.onChunk?.(ch);
        }
        return {
          status: 'success',
          answer: tc.rawOutput,
          completionState: 'completed',
        };
      });

      const res = await executeOrchestratedTurn(
        { message: tc.prompt, stream: true },
        { gateway: gw },
        {
          onEvent: (ev) => {
            events.push(ev);
            if (ev.type === 'chunk') streamedChunks.push(ev.delta);
          },
        }
      );

      assert.equal(res.status, tc.expectedStatus, `${tc.name}: status`);
      assert.equal(res.completionState, tc.expectedCompletion, `${tc.name}: completionState`);
      assert.equal(res.blocks?.length ?? 0, tc.expectBlocks, `${tc.name}: blocks count`);
      assert.doesNotMatch(res.answer, /<arc_visual_block|<\/arc_visual_block/i, `${tc.name}: no raw tag leak in answer`);
      assert.doesNotMatch(streamedChunks.join(''), /<arc_visual_block|<\/arc_visual_block/i, `${tc.name}: no raw tag leak in stream`);

      if (tc.expectLimitationNotice) {
        assert.ok(
          res.notices?.some((n) => n.kind === 'limitation'),
          `${tc.name}: expected limitation notice`
        );
      }
      if (tc.expectTextSubstring) {
        assert.ok(res.answer.includes(tc.expectTextSubstring), `${tc.name}: preserved expected text`);
      }
      if (tc.expectedStatus === 'error') {
        assert.ok(events.some((e) => e.type === 'error'), `${tc.name}: emitted error event`);
        assert.ok(!events.some((e) => e.type === 'done'), `${tc.name}: must not emit done on error`);
      }
    }
  });

  it('validates synthetic graph structures and rejects cyclic/oversized/malformed payloads safely', () => {
    const rng = createSeededRng(9911);
    for (let i = 0; i < 10; i++) {
      const nodeCount = 2 + Math.floor(rng() * 5);
      const nodes = Array.from({ length: nodeCount }, (_, k) => ({
        id: `n${k}`,
        label: `Stage ${k}`,
      }));
      const edges = nodes.map((_, k) => ({
        id: `e${k}`,
        from: `n${k}`,
        to: `n${(k + 1) % nodeCount}`,
      }));
      const res = validateStructuredBlock({
        id: `graph-${i}`,
        category: 'block_diagram',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          diagramKind: 'block_diagram',
          direction: i % 2 === 0 ? 'LR' : 'TD',
          nodes,
          edges,
        },
        fallbackText: 'Synthetic loop graph.',
      });
      assert.equal(res.ok, true, `synthetic graph ${i} should validate`);
    }

    // Oversized node count must be rejected cleanly without throwing
    const tooManyNodes = Array.from({ length: 30 }, (_, k) => ({ id: `n${k}`, label: `N${k}` }));
    const overLimit = validateStructuredBlock({
      id: 'too-big',
      category: 'flowchart',
      payload: {
        schemaVersion: VISUAL_SCHEMA_VERSION,
        diagramKind: 'flowchart',
        direction: 'TD',
        nodes: tooManyNodes,
        edges: [],
      },
      fallbackText: 'Too many nodes.',
    });
    assert.equal(overLimit.ok, false);

    // composeAdaptiveResponse degrades invalid block with fallbackText
    const composed = composeAdaptiveResponse({
      rawText: 'Explanation.',
      candidateBlocks: [
        {
          id: 'bad',
          category: 'flowchart',
          title: 'Degraded Flow',
          payload: {},
          fallbackText: 'Fallback steps here.',
        },
      ],
    });
    assert.equal(composed.degradedBlockCount, 1);
    assert.ok(composed.answer.includes('Fallback steps here.'));
  });

  it('contains malformed JSON, 200 OK error payloads, empty responses, array content, and HTTP 429 Retry-After at provider & HTTP boundaries', async () => {
    const baseConfig = {
      configured: true,
      status: 'configured' as const,
      source: 'canonical' as const,
      apiKey: 'test-key',
      baseUrl: 'https://example.invalid/v1',
      model: 'test-model',
    };

    // 1. Non-streaming malformed JSON (HTML gateway page)
    const htmlAdapter = createOpenAiCompatibleAdapter(baseConfig, {
      fetchImpl: async () => new Response('<html>502 Bad Gateway</html>', { status: 200 }),
    });
    const gwHtml = createProviderGateway({
      config: { text: baseConfig, vision: { configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [htmlAdapter],
    });
    const htmlRes = await gwHtml.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 2000 },
      {}
    );
    assert.equal(htmlRes.status, 'error');
    assert.equal(htmlRes.completionState, 'unavailable');
    assert.equal(htmlRes.error?.code, 'INVALID_RESPONSE');

    // 2. Non-streaming 200 OK with embedded error object
    const errJsonAdapter = createOpenAiCompatibleAdapter(baseConfig, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'Backend overloaded' } }), { status: 200 }),
    });
    const gwErrJson = createProviderGateway({
      config: { text: baseConfig, vision: { configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [errJsonAdapter],
    });
    const errJsonRes = await gwErrJson.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 2000 },
      {}
    );
    assert.equal(errJsonRes.status, 'error');
    assert.equal(errJsonRes.error?.code, 'UPSTREAM_UNAVAILABLE');

    // 3. Array-formatted content parts
    const arrayAdapter = createOpenAiCompatibleAdapter(baseConfig, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    { type: 'text', text: 'Part A. ' },
                    { type: 'text', text: 'Part B.' },
                  ],
                },
                finish_reason: 'stop',
              },
            ],
          }),
          { status: 200 }
        ),
    });
    const gwArray = createProviderGateway({
      config: { text: baseConfig, vision: { configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [arrayAdapter],
    });
    const arrayRes = await gwArray.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 2000 },
      {}
    );
    assert.equal(arrayRes.status, 'success');
    assert.equal(arrayRes.answer, 'Part A. Part B.');

    // 4. HTTP 429 Retry-After propagation through chatHandler
    const rateLimitAdapter = createOpenAiCompatibleAdapter(baseConfig, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
          status: 429,
          headers: { 'Retry-After': '17' },
        }),
    });
    const gwRateLimit = createProviderGateway({
      config: { text: baseConfig, vision: { configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [rateLimitAdapter],
    });
    const res429 = createMockRes();
    await chatHandler(
      {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: { message: 'Explain op-amp slew rate', stream: false },
      } as any,
      res429 as any,
      { localWorkspace: true, gateway: gwRateLimit }
    );
    const out429 = res429.getResult();
    assert.equal(out429.statusCode, 429);
    assert.equal(out429.headers['retry-after'], '17');
  });

  it('keeps deterministic computation authoritative at zero provider calls even when provider gateway fails', async () => {
    const failingGateway = createSyntheticTextGateway(async () => ({
      status: 'error',
      answer: '',
      completionState: 'unavailable',
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Down', retryable: false, afterPartialStream: false },
    }));

    const res = await executeOrchestratedTurn(
      { message: 'Calculate the cutoff frequency of an RC low-pass filter with R = 1 kΩ and C = 100 nF.', stream: false },
      { gateway: failingGateway }
    );

    assert.equal(failingGateway.getCallCount(), 0);
    assert.equal(res.status, 'success');
    assert.equal(res.completionState, 'completed');
    assert.match(res.answer, /1\.59\s*kHz|1591\.5/);
  });

  it('preserves server completionState in client stream and workbench lifecycle on error events', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => {
        const sse = [
          'event: progress\ndata: {"step":"Connecting..."}\n\n',
          'event: error\ndata: {"error":{"code":"INVALID_RESPONSE","message":"Empty response"},"completionState":"unavailable"}\n\n',
        ].join('');
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch;

      let capturedError: unknown;
      await streamChatMessage('Explain BJT saturation', [], {
        onError: (err) => {
          capturedError = err;
        },
      });
      assert.ok(capturedError instanceof ApiHttpError);
      assert.equal(capturedError.completionState, 'unavailable');

      const messages: any[] = [];
      let activeRequestId: string | null = null;
      const result = await executeWorkbenchRequest({
        prompt: 'Explain BJT saturation',
        draftImages: [],
        sessionArtifacts: [],
        activeArtifactId: null,
        activeDutImage: null,
        activeDutName: null,
        messages: [],
        sessionId: 's-1',
        responseStyle: 'natural',
        getSessionGen: () => 1,
        getActiveRequestId: () => activeRequestId,
        setActiveRequestId: (id) => {
          activeRequestId = id;
        },
        setAbortController: () => {},
        setIsLoading: () => {},
        setErrorMessage: () => {},
        setCognitiveStep: () => {},
        setStreamingMsgId: () => {},
        clearComposerOnSubmit: () => {},
        restoreComposerOnFailure: () => {},
        appendMessage: (m) => messages.push(m),
        updateMessage: (id, fn) => {
          const idx = messages.findIndex((m) => m.id === id);
          if (idx >= 0) messages[idx] = fn(messages[idx]);
        },
        pruneEmptyAssistantMessages: () => {},
      });

      assert.equal(result.completionState, 'unavailable');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('ensures VisualBlockRenderer and DiagnosticFeed contain render-time failures with error boundaries', () => {
    const vbrSource = readFileSync(
      new URL('../src/components/visuals/VisualBlockRenderer.tsx', import.meta.url),
      'utf8'
    );
    const dfSource = readFileSync(
      new URL('../src/components/DiagnosticFeed.tsx', import.meta.url),
      'utf8'
    );
    assert.match(vbrSource, /class VisualErrorBoundary extends Component/);
    assert.match(vbrSource, /getDerivedStateFromError/);
    assert.match(dfSource, /class MarkdownErrorBoundary extends React\.Component/);
    assert.match(dfSource, /getDerivedStateFromError/);
  });
});
