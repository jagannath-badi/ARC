import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import chatHandler from '../api/chat.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import {
  buildStrictVisualResponseFormat,
  parseStrictVisualResponse,
} from '../api/_lib/orchestration/structuredVisualSchema.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { TextEndpointConfig } from '../api/_lib/providers/types.js';
import { VISUAL_LIMITS, VISUAL_SCHEMA_VERSION } from '../shared/visualContracts.js';
import { computeDiagramLayout } from '../src/components/visuals/diagramLayout.js';

function assertGroqStrictSchemaCompliance(schema: unknown, path = 'root'): void {
  if (typeof schema !== 'object' || schema === null) return;
  const obj = schema as Record<string, unknown>;
  if (obj.type === 'object') {
    assert.equal(obj.additionalProperties, false, `${path}: additionalProperties must be false`);
    assert.ok(obj.properties && typeof obj.properties === 'object', `${path}: properties must exist`);
    const propKeys = Object.keys(obj.properties as Record<string, unknown>);
    assert.ok(Array.isArray(obj.required), `${path}: required must be an array`);
    for (const key of propKeys) {
      assert.ok((obj.required as string[]).includes(key), `${path}: required missing "${key}"`);
      assertGroqStrictSchemaCompliance((obj.properties as Record<string, unknown>)[key], `${path}.${key}`);
    }
  }
  if (obj.items) {
    assertGroqStrictSchemaCompliance(obj.items, `${path}[]`);
  }
  if (Array.isArray(obj.anyOf)) {
    obj.anyOf.forEach((sub, idx) => assertGroqStrictSchemaCompliance(sub, `${path}.anyOf[${idx}]`));
  }
}

const GROQ_CONFIG: TextEndpointConfig = {
  channel: 'text',
  protocol: 'openai-compatible',
  configured: true,
  status: 'configured',
  source: 'canonical',
  apiKey: 'gsk_test_key',
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'openai/gpt-oss-120b',
};

describe('ARC Reliable Structured Visual Generation (Groq Strict Outputs)', () => {
  it('produces Groq-strict-compliant JSON schemas for flowchart, signal_waveform, comparison_card, and multi-category unions', () => {
    const singleSets = [
      new Set(['flowchart'] as const),
      new Set(['signal_waveform'] as const),
      new Set(['comparison_card'] as const),
      new Set(['flowchart', 'signal_waveform', 'comparison_card'] as const),
    ];
    for (const catSet of singleSets) {
      const rf = buildStrictVisualResponseFormat(catSet);
      assert.ok(rf);
      assert.equal(rf.type, 'json_schema');
      assert.equal(rf.json_schema.strict, true);
      assertGroqStrictSchemaCompliance(rf.json_schema.schema);
    }
  });

  it('constructs non-streaming response_format request and renders flowchart with branches, convergence, and loops', async () => {
    const capturedRequests: Array<Record<string, unknown>> = [];
    const flowchartPayload = {
      answer: '1. Power off the circuit.\n2. Check fuse continuity.\n3. Verify 5V rail.',
      visual: {
        id: 'flow-diag-1',
        category: 'flowchart',
        title: '5V Rail Diagnostics',
        fallbackText: 'Start -> Check Fuse -> Branch OK/Blown -> Loop to retest.',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          diagramKind: 'flowchart',
          direction: 'TD',
          nodes: [
            { id: 'start', label: 'Start', kind: 'start_end', subtitle: null },
            { id: 'fuse', label: 'Fuse OK?', kind: 'decision', subtitle: null },
            { id: 'replace', label: 'Replace Fuse', kind: 'process', subtitle: null },
            { id: 'rail', label: 'Measure 5V Rail', kind: 'process', subtitle: null },
            { id: 'done', label: 'Done', kind: 'start_end', subtitle: null },
          ],
          edges: [
            { id: 'e1', from: 'start', to: 'fuse', label: null, style: null },
            { id: 'e2', from: 'fuse', to: 'rail', label: 'Yes', style: 'solid' },
            { id: 'e3', from: 'fuse', to: 'replace', label: 'No', style: 'solid' },
            { id: 'e4', from: 'replace', to: 'fuse', label: 'Retest', style: 'dashed' },
            { id: 'e5', from: 'rail', to: 'done', label: null, style: null },
          ],
          notes: ['Power off before resistance checks.'],
        },
      },
    };

    const adapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async (_url, init) => {
        capturedRequests.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(flowchartPayload) }, finish_reason: 'stop' }],
          }),
          { status: 200 }
        );
      },
    });
    const gateway = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [adapter],
    });

    const streamedChunks: string[] = [];
    const res = await executeOrchestratedTurn(
      { message: 'Create a troubleshooting flowchart for a dead 5V rail.', stream: true },
      { gateway },
      { onEvent: (e) => { if (e.type === 'chunk') streamedChunks.push(e.delta); } }
    );

    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0]!.stream, false);
    assert.equal(capturedRequests[0]!.model, 'openai/gpt-oss-120b');
    assert.equal((capturedRequests[0]!.response_format as any)?.type, 'json_schema');
    assert.equal((capturedRequests[0]!.response_format as any)?.json_schema?.strict, true);

    assert.equal(res.status, 'success');
    assert.equal(res.completionState, 'completed');
    assert.equal(res.blocks?.length, 1);
    assert.equal(res.blocks![0]!.category, 'flowchart');
    assert.equal(streamedChunks.join(''), res.answer);

    // Verify layout engine handles branches, convergence, and back-edge loop cleanly
    const layout = computeDiagramLayout(res.blocks![0]!.payload as any);
    assert.equal(layout.nodes.length, 5);
    assert.ok(layout.edges.some((e) => e.isBackEdge));
  });

  it('handles continuous and discrete waveforms and varying comparison cards', async () => {
    const waveformPayload = {
      answer: 'Sampled sine and discrete stem signals are shown below.',
      visual: {
        id: 'wave-1',
        category: 'signal_waveform',
        title: 'Continuous vs Discrete Signal',
        fallbackText: 'Sine wave sampled at 1 ms intervals.',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          representation: 'discrete_stem',
          provenance: 'illustrative_model',
          xAxis: { label: 'Time', unit: 'ms' },
          yAxis: { label: 'Amplitude', unit: 'V' },
          signals: [
            {
              id: 's1',
              label: 'Ch1',
              colorToken: 'mint',
              amplitude: 5,
              frequencyHz: 500,
              period: null,
              phaseDeg: 0,
              dcOffset: 0,
              quantityKind: 'peak',
              samples: [{ t: 0, y: 0 }, { t: 0.5, y: 5 }, { t: 1.0, y: 0 }],
            },
          ],
          assumptions: null,
        },
      },
    };

    const parsedWave = parseStrictVisualResponse(
      JSON.stringify(waveformPayload),
      new Set(['signal_waveform'])
    );
    assert.equal(parsedWave.ok, true);
    assert.equal(parsedWave.blocks.length, 1);
    assert.equal(parsedWave.blocks[0]!.category, 'signal_waveform');

    const comparisonPayload = {
      answer: 'Comparison of BJT, MOSFET, and IGBT.',
      visual: {
        id: 'cmp-1',
        category: 'comparison_card',
        title: 'Power Devices',
        fallbackText: 'BJT: current-driven; MOSFET: fast voltage-driven; IGBT: high-voltage.',
        payload: {
          schemaVersion: VISUAL_SCHEMA_VERSION,
          columns: ['BJT', 'MOSFET', 'IGBT'],
          rows: [
            { criterion: 'Drive', values: ['Current', 'Voltage', 'Voltage'] },
            { criterion: 'Speed', values: ['Medium', 'High', 'Low-Med'] },
          ],
          caveats: ['Illustrative summary only.'],
        },
      },
    };
    const parsedCmp = parseStrictVisualResponse(
      JSON.stringify(comparisonPayload),
      new Set(['comparison_card'])
    );
    assert.equal(parsedCmp.ok, true);
    assert.equal(parsedCmp.blocks.length, 1);
    assert.equal((parsedCmp.blocks[0]!.payload as any).columns.length, 3);
  });

  it('degrades malformed, missing, oversized, and truncated strict responses without crashing or losing text', async () => {
    // Missing visual (visual: null) -> preserves answer + limitation notice
    const missingAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ answer: 'Textual comparison.', visual: null }) }, finish_reason: 'stop' }],
          }),
          { status: 200 }
        ),
    });
    const gwMissing = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [missingAdapter],
    });
    const resMissing = await executeOrchestratedTurn(
      { message: 'Show a comparison card of UART vs SPI.', stream: false },
      { gateway: gwMissing }
    );
    assert.equal(resMissing.status, 'success');
    assert.equal(resMissing.answer, 'Textual comparison.');
    assert.ok(resMissing.notices?.some((n) => n.kind === 'limitation'));

    // Oversized node list -> local validator rejects & degrades to fallbackText
    const tooManyNodes = Array.from({ length: VISUAL_LIMITS.MAX_DIAGRAM_NODES + 5 }, (_, i) => ({
      id: `n${i}`,
      label: `Node ${i}`,
      kind: null,
      subtitle: null,
    }));
    const oversized = parseStrictVisualResponse(
      JSON.stringify({
        answer: 'Overview text.',
        visual: {
          id: 'flow-big',
          category: 'flowchart',
          title: 'Too Big',
          fallbackText: 'Readable fallback summary.',
          payload: {
            schemaVersion: VISUAL_SCHEMA_VERSION,
            diagramKind: 'flowchart',
            direction: 'TD',
            nodes: tooManyNodes,
            edges: [],
            notes: null,
          },
        },
      }),
      new Set(['flowchart'])
    );
    assert.equal(oversized.ok, true);
    assert.equal(oversized.blocks.length, 0);
    assert.equal(oversized.degradedCandidates.length, 1);

    // Incomplete/truncated JSON -> INVALID_RESPONSE, status error
    const truncatedAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"answer":"Halfway' }, finish_reason: 'length' }],
          }),
          { status: 200 }
        ),
    });
    const gwTrunc = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [truncatedAdapter],
    });
    const resTrunc = await executeOrchestratedTurn(
      { message: 'Draw a waveform of a square wave.', stream: false },
      { gateway: gwTrunc }
    );
    assert.equal(resTrunc.status, 'error');
    assert.equal(resTrunc.completionState, 'unavailable');
    assert.equal(resTrunc.error?.code, 'INVALID_RESPONSE');
  });

  it('distinguishes unsupported providers, rate limits, ordinary streaming, explicit code requests, and deterministic calculations', async () => {
    // 1. Unsupported provider (non-Groq / non-gpt-oss-120b) skips response_format and emits unsupported limitation notice
    const nonGroqConfig: TextEndpointConfig = {
      ...GROQ_CONFIG,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };
    const capturedNonGroq: Array<Record<string, unknown>> = [];
    const nonGroqAdapter = createOpenAiCompatibleAdapter(nonGroqConfig, {
      fetchImpl: async (_url, init) => {
        capturedNonGroq.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Plain explanation.' }, finish_reason: 'stop' }] }),
          { status: 200 }
        );
      },
    });
    assert.equal(nonGroqAdapter.capabilities.supportsStrictStructuredOutputs, false);
    const gwNonGroq = createProviderGateway({
      config: { text: nonGroqConfig, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [nonGroqAdapter],
    });
    const resNonGroq = await executeOrchestratedTurn(
      { message: 'Draw a troubleshooting flowchart for a linear regulator.', stream: false },
      { gateway: gwNonGroq }
    );
    assert.equal(capturedNonGroq[0]!.response_format, undefined);
    assert.equal(resNonGroq.status, 'success');
    assert.ok(resNonGroq.notices?.some((n) => n.kind === 'limitation' && /does not support strict structured/i.test(n.message)));

    // 2. Direct adapter rejection of response_format -> UNSUPPORTED_CAPABILITY
    const rejectRfAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }), { status: 400 }),
    });
    const gwReject = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [rejectRfAdapter],
    });
    const resReject = await executeOrchestratedTurn(
      { message: 'Draw a troubleshooting flowchart.', stream: false },
      { gateway: gwReject }
    );
    assert.equal(resReject.status, 'error');
    assert.equal(resReject.error?.code, 'UNSUPPORTED_CAPABILITY');

    // 3. Rate limit (HTTP 429) -> RATE_LIMITED
    const rateAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async () => new Response('Rate limited', { status: 429, headers: { 'Retry-After': '9' } }),
    });
    const gwRate = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [rateAdapter],
    });
    const resRate = await executeOrchestratedTurn(
      { message: 'Draw a PWM waveform.', stream: false },
      { gateway: gwRate }
    );
    assert.equal(resRate.status, 'error');
    assert.equal(resRate.error?.code, 'RATE_LIMITED');
    assert.equal(resRate.error?.retryAfterSeconds, 9);

    // 4. Explicit Python plotting request -> retains ordinary streaming (stream: true, no response_format)
    const capturedCodeReq: Array<Record<string, unknown>> = [];
    const codeAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async (_url, init) => {
        capturedCodeReq.push(JSON.parse(String(init?.body ?? '{}')));
        const sse = 'data: {"choices":[{"delta":{"content":"```python\\nprint(1)\\n```"}}]}\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    const gwCode = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [codeAdapter],
    });
    const resCode = await executeOrchestratedTurn(
      { message: 'Write Python matplotlib code to plot a sine waveform.', stream: true },
      { gateway: gwCode }
    );
    assert.equal(capturedCodeReq[0]!.stream, true);
    assert.equal(capturedCodeReq[0]!.response_format, undefined);
    assert.equal(resCode.status, 'success');

    // 5. Deterministic calculation -> zero provider calls
    let calls = 0;
    const calcAdapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
      fetchImpl: async () => {
        calls += 1;
        throw new Error('Should not be called');
      },
    });
    const gwCalc = createProviderGateway({
      config: { text: GROQ_CONFIG, vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] } },
      textAdapters: [calcAdapter],
    });
    const resCalc = await executeOrchestratedTurn(
      { message: 'Calculate voltage across a 220 Ω resistor carrying 10 mA.', stream: true },
      { gateway: gwCalc }
    );
    assert.equal(calls, 0);
    assert.equal(resCalc.status, 'success');
    assert.match(resCalc.answer, /2\.2\s*V/);
  });

  it('routes plural/natural visual phrasings and unfamiliar subjects through chatHandler with strict response_format and excludes explicit code requests', async () => {
    const createSseMockRes = () => {
      const headers: Record<string, string> = {};
      let body = '';
      return {
        statusCode: 200,
        writableEnded: false,
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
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
        getBody: () => body,
      };
    };

    const visualPrompts = [
      {
        prompt: 'Show the input and output waveforms of a full-wave rectifier.',
        expectedCategory: 'signal_waveform',
        expectedSchemaName: 'arc_signal_waveform_response',
      },
      {
        prompt: 'Display timing diagrams for a synchronous up-counter.',
        expectedCategory: 'signal_waveform',
        expectedSchemaName: 'arc_signal_waveform_response',
      },
      {
        prompt: 'Plot the oscillogram of a half-bridge LLC resonant tank current.',
        expectedCategory: 'signal_waveform',
        expectedSchemaName: 'arc_signal_waveform_response',
      },
      {
        prompt: 'Create troubleshooting flowcharts for a CAN bus transceiver fault.',
        expectedCategory: 'flowchart',
        expectedSchemaName: 'arc_flowchart_response',
      },
      {
        prompt: 'Show a decision tree for diagnosing an I2C bus lockup.',
        expectedCategory: 'flowchart',
        expectedSchemaName: 'arc_flowchart_response',
      },
      {
        prompt: 'Show side-by-side comparison cards for GaN vs SiC power switches.',
        expectedCategory: 'comparison_card',
        expectedSchemaName: 'arc_comparison_card_response',
      },
    ];

    for (const tc of visualPrompts) {
      const outboundBodies: Array<Record<string, unknown>> = [];
      const adapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
        fetchImpl: async (_url, init) => {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          outboundBodies.push(parsedBody);
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      answer: `Explanation for: ${tc.prompt}`,
                      visual: null,
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            }),
            { status: 200 }
          );
        },
      });
      const gateway = createProviderGateway({
        config: {
          text: GROQ_CONFIG,
          vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] },
        },
        textAdapters: [adapter],
      });

      const res = createSseMockRes();
      await chatHandler(
        {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: { message: tc.prompt, stream: true },
        } as any,
        res as any,
        { localWorkspace: true, gateway }
      );

      assert.equal(outboundBodies.length, 1, `${tc.prompt}: expected 1 outbound provider call`);
      const sent = outboundBodies[0]!;
      assert.equal(sent.stream, false, `${tc.prompt}: outbound stream must be false`);
      assert.equal(sent.model, 'openai/gpt-oss-120b');
      assert.equal((sent.response_format as any)?.type, 'json_schema', `${tc.prompt}: response_format.type`);
      assert.equal((sent.response_format as any)?.json_schema?.strict, true, `${tc.prompt}: strict:true`);
      assert.equal(
        (sent.response_format as any)?.json_schema?.name,
        tc.expectedSchemaName,
        `${tc.prompt}: schema name`
      );
      assert.match(res.getBody(), /event: notice\ndata: .*"kind":"limitation"/, `${tc.prompt}: visible limitation notice when visual is null`);
    }

    // Explicit code-request negative controls must stream and omit response_format
    const codeNegativeControls = [
      'Write Python matplotlib code to plot the input and output waveforms of a full-wave rectifier.',
      'Generate C code for a PWM waveform generator.',
      'Give me a SPICE netlist for a full-wave bridge rectifier.',
    ];

    for (const prompt of codeNegativeControls) {
      const outboundBodies: Array<Record<string, unknown>> = [];
      const adapter = createOpenAiCompatibleAdapter(GROQ_CONFIG, {
        fetchImpl: async (_url, init) => {
          outboundBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          const sse =
            'data: {"choices":[{"delta":{"content":"Code output"}}]}\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        },
      });
      const gateway = createProviderGateway({
        config: {
          text: GROQ_CONFIG,
          vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] },
        },
        textAdapters: [adapter],
      });

      const res = createSseMockRes();
      await chatHandler(
        {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: { message: prompt, stream: true },
        } as any,
        res as any,
        { localWorkspace: true, gateway }
      );

      assert.equal(outboundBodies.length, 1, `${prompt}: expected 1 call`);
      assert.equal(outboundBodies[0]!.stream, true, `${prompt}: negative control must retain streaming`);
      assert.equal(outboundBodies[0]!.response_format, undefined, `${prompt}: negative control must omit response_format`);
    }

    // Unsupported provider on plural visual request must emit a visible limitation notice
    const nonGroqConfig: TextEndpointConfig = {
      ...GROQ_CONFIG,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };
    const nonGroqOutbound: Array<Record<string, unknown>> = [];
    const nonGroqAdapter = createOpenAiCompatibleAdapter(nonGroqConfig, {
      fetchImpl: async (_url, init) => {
        nonGroqOutbound.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        const sse =
          'data: {"choices":[{"delta":{"content":"Text explanation."}}]}\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    const nonGroqGateway = createProviderGateway({
      config: {
        text: nonGroqConfig,
        vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] },
      },
      textAdapters: [nonGroqAdapter],
    });
    const nonGroqRes = createSseMockRes();
    await chatHandler(
      {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: { message: 'Show the input and output waveforms of a full-wave rectifier.', stream: true },
      } as any,
      nonGroqRes as any,
      { localWorkspace: true, gateway: nonGroqGateway }
    );
    assert.equal(nonGroqOutbound[0]!.response_format, undefined);
    assert.match(nonGroqRes.getBody(), /event: notice\ndata: .*"kind":"limitation".*does not support strict structured/i);
  });
});
