import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcRequestEnvelope, ArcStreamEvent, StructuredResponseBlock } from '../shared/contracts.ts';
import type { CircuitDiagramPayload, EngineeringCalculatorPayload, ScientificChartPayload } from '../shared/visualContracts.ts';
import { validateStructuredBlock } from '../shared/visualContracts.ts';
import { evaluateInteractiveCalculator } from '../shared/scientificVisuals.ts';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.ts';
import { buildConceptualVisualProtocolGuidance } from '../api/_lib/prompts/etcPrompts.ts';
import { routeScientificCalculation } from '../api/_lib/computation/router.ts';
import { selectVisualBlocksForTurn } from '../api/_lib/orchestration/visualSelector.ts';
import type { TextProviderGateway } from '../api/_lib/providers/types.ts';
import {
  isVisualInspectionIntent,
  resolveRoutingDecision,
  type ChatResponse,
  type StreamChatOptions,
} from '../src/api.ts';
import {
  executeWorkbenchRequest,
  type ExecuteWorkbenchRequestParams,
} from '../src/utils/requestLifecycle.ts';
import type { DisplayMessage } from '../src/components/DiagnosticFeed.tsx';

function createSpyGateway(reply = 'Provider fallback reply'): {
  gateway: TextProviderGateway;
  getTextCalls: () => number;
  getVisionCalls: () => number;
} {
  let textCalls = 0;
  let visionCalls = 0;
  return {
    getTextCalls: () => textCalls,
    getVisionCalls: () => visionCalls,
    gateway: {
      getCapabilities() {
        return [];
      },
      async executeText(req, callbacks) {
        textCalls += 1;
        if (req.stream) {
          callbacks?.onChunk?.(reply);
        }
        return {
          status: 'success',
          completionState: 'completed',
          answer: reply,
          provider: 'mock-spy-provider',
          modelId: 'mock-text-model',
          attempts: 1,
          fallbackUsed: false,
        };
      },
      async executeVision() {
        visionCalls += 1;
        return {
          status: 'success',
          completionState: 'completed',
          answer: reply,
          provider: 'mock-spy-provider',
          modelId: 'mock-vision-model',
          attempts: 1,
          fallbackUsed: false,
        };
      },
    },
  };
}

async function runFrontendToBackendTurn(params: {
  prompt: string;
  messages?: DisplayMessage[];
  sessionArtifacts?: ExecuteWorkbenchRequestParams['sessionArtifacts'];
  activeArtifactId?: string | null;
  activeDutImage?: string | null;
  activeDutName?: string | null;
  gateway: TextProviderGateway;
}): Promise<{
  capturedEnvelope: ArcRequestEnvelope | null;
  messages: DisplayMessage[];
  assistantMsg: DisplayMessage | undefined;
}> {
  let messages: DisplayMessage[] = [...(params.messages ?? [])];
  let sessionGen = 0;
  let activeRequestId: string | null = null;
  let abortController: AbortController | null = null;
  let capturedEnvelope: ArcRequestEnvelope | null = null;

  const streamChatMessage = async (
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    options: StreamChatOptions
  ) => {
    const envelope: ArcRequestEnvelope = {
      message,
      modality: 'text',
      model: 'auto',
      context: {
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        history,
      },
      ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      ...(options.evidence && options.evidence.length > 0 ? { evidence: options.evidence } : {}),
      preferences: {
        style: options.style ?? 'academic',
        depth: options.depth ?? 'auto',
        presentation: options.presentation ?? 'auto',
      },
      stream: true,
    };
    capturedEnvelope = envelope;

    const events: ArcStreamEvent[] = [];
    const finalResp = await executeOrchestratedTurn(envelope, { gateway: params.gateway }, {
      signal: options.signal,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'progress') options.onStep?.(ev.step);
        else if (ev.type === 'chunk') options.onChunk?.(ev.delta);
        else if (ev.type === 'block') options.onBlock?.(ev.block);
        else if (ev.type === 'notice') options.onNotice?.(ev.notice);
        else if (ev.type === 'done') {
          const r = ev.response;
          const chatRes: ChatResponse = {
            answer: r.answer,
            ...(r.blocks ? { blocks: r.blocks } : {}),
            ...(r.notices ? { notices: r.notices } : {}),
            provider: r.provider,
            model_id: r.modelId,
            status: r.status,
            completion_state: r.completionState,
            error_type: r.error?.code ?? null,
            fallback_used: r.fallbackUsed,
            attempts: r.attempts,
          };
          options.onDone?.(chatRes);
        }
      },
    });
    void finalResp;
  };

  await executeWorkbenchRequest({
    prompt: params.prompt,
    draftImages: [],
    sessionArtifacts: params.sessionArtifacts ?? [],
    activeArtifactId: params.activeArtifactId ?? null,
    activeDutImage: params.activeDutImage ?? null,
    activeDutName: params.activeDutName ?? null,
    messages,
    sessionId: 'c4a-sess',
    responseStyle: 'academic',
    presentation: 'auto',
    privacyMode: 'guarded',
    getSessionGen: () => sessionGen,
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (id) => { activeRequestId = id; },
    setAbortController: (c) => { abortController = c; void abortController; },
    setIsLoading: () => {},
    setErrorMessage: () => {},
    setCognitiveStep: () => {},
    setStreamingMsgId: () => {},
    clearComposerOnSubmit: () => {},
    restoreComposerOnFailure: () => {},
    appendMessage: (msg) => { messages = [...messages, msg]; },
    updateMessage: (id, updater) => {
      messages = messages.map((m) => (m.id === id ? updater(m) : m));
    },
    pruneEmptyAssistantMessages: () => {
      messages = messages.filter((m) => m.role !== 'assistant' || Boolean(m.content?.trim()) || Boolean(m.blocks?.length));
    },
    transport: {
      streamChatMessage,
    },
  });

  const assistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');
  return { capturedEnvelope, messages, assistantMsg };
}

describe('ARC Phase 6 Task C4A — Scientific Routing & Native Visual Intelligence', () => {
  it('C6-01/02: distinguishes fresh-session visual generation from inspecting an unavailable prior artifact', async () => {
    const genPrompts = [
      'Show the circuit diagram of an RC low-pass filter.',
      'Calculate the cutoff frequency of an RC low-pass filter with R = 1.86 kΩ and C = 100 nF. Show the circuit diagram, frequency response graph, and an interactive calculator for changing resistance and capacitance.',
      'Draw a voltage divider schematic and plot a frequency response graph.',
    ];

    for (const prompt of genPrompts) {
      assert.equal(isVisualInspectionIntent(prompt), false, `Visual generation prompt misclassified as inspection: ${prompt}`);
      const decision = resolveRoutingDecision(prompt, {
        hasActiveArtifact: false,
        recentMessages: [],
      });
      assert.notEqual(decision.relationship, 'unavailable_artifact', `Fresh session must not report unavailable_artifact for: ${prompt}`);
    }

    // End-to-end fresh session must not fabricate session-context-note unavailable evidence
    const spy = createSpyGateway();
    const res = await runFrontendToBackendTurn({
      prompt:
        'Calculate the cutoff frequency of an RC low-pass filter with R = 1.86 kΩ and C = 100 nF. Show the circuit diagram, frequency response graph, and an interactive calculator for changing resistance and capacitance.',
      gateway: spy.gateway,
    });

    assert.equal(
      res.capturedEnvelope?.evidence?.some((e) => e.artifactId === 'session-context-note') ?? false,
      false,
      'Fresh session must not send session-context-note unavailable artifact evidence'
    );
    assert.equal(spy.getTextCalls(), 0, 'Deterministic visual + calculation request must not invoke text provider');
    assert.equal(spy.getVisionCalls(), 0);
  });

  it('S6A: inspects an explicit reference to that image while it is active', () => {
    const decision = resolveRoutingDecision('What can you see in that image?', {
      hasActiveArtifact: true,
      activeArtifactName: 'fixture.png',
    });
    assert.equal(decision.modality, 'vision');
    assert.equal(decision.relationship, 'explicit_visual');
    assert.equal(decision.requiresArtifact, true);
  });

  it('C6-01/02: preserves unavailable_artifact warning when a previously inspected artifact was ejected', () => {
    const ejectedDecision = resolveRoutingDecision('Can you inspect R1 in that schematic again?', {
      hasActiveArtifact: false,
      recentMessages: [
        {
          role: 'assistant',
          content: 'R1 is in the upper-left corner of the schematic.',
          metadata: {
            routing: { modality: 'vision', relationship: 'explicit_visual', requires_artifact: true },
          },
        },
      ],
    });
    assert.equal(ejectedDecision.relationship, 'unavailable_artifact');
    assert.equal(ejectedDecision.modality, 'text');
    const imageDecision = resolveRoutingDecision('What can you see in that image?', {
      hasUnavailableArtifacts: true,
    });
    assert.equal(imageDecision.relationship, 'unavailable_artifact');
    assert.equal(imageDecision.requiresArtifact, false);
  });

  it('C6-01/02: preserves evidence-dependent routing when calculation depends on supplemental circuit context', async () => {
    const spy = createSpyGateway('With the additional 2 kΩ series resistor in lab.txt, total R = 6 kΩ and I = 2 mA.');
    const res = await executeOrchestratedTurn(
      {
        message: 'Calculate current through the 4 kΩ resistor in this circuit with a 12 V supply.',
        evidence: [
          {
            artifactId: 'doc-lab',
            artifactName: 'lab.txt',
            excerpt: 'Note: the 4 kΩ resistor is in series with an additional 2 kΩ resistor.',
          },
        ],
      },
      { gateway: spy.gateway }
    );
    assert.equal(res.status, 'success');
    assert.equal(spy.getTextCalls(), 1);
  });

  it('C6-07: solves failed voltage-divider and RC cutoff prompts deterministically with zero provider calls', async () => {
    const dividerPrompt =
      'An unloaded voltage divider has a 12 V supply, a 2 kΩ upper resistor and a 4 kΩ lower resistor. Calculate the output voltage across the lower resistor.';
    const rcPrompt =
      'Calculate the cutoff frequency of an unloaded first-order RC low-pass filter with R = 2.2 kΩ and C = 100 nF.';

    const spy = createSpyGateway();

    // 1. Exact voltage divider prompt through frontend -> backend orchestrator
    const divTurn = await runFrontendToBackendTurn({
      prompt: dividerPrompt,
      gateway: spy.gateway,
    });
    assert.equal(spy.getTextCalls(), 0, 'Voltage divider must execute deterministically with 0 provider calls');
    assert.match(divTurn.assistantMsg?.content ?? '', /\b8\s*V\b/);

    // 2. Exact RC cutoff prompt in the same session AFTER the voltage divider turn
    const rcTurn = await runFrontendToBackendTurn({
      prompt: rcPrompt,
      messages: divTurn.messages,
      gateway: spy.gateway,
    });
    assert.equal(spy.getTextCalls(), 0, 'RC cutoff after voltage divider must still execute with 0 provider calls');
    assert.match(rcTurn.assistantMsg?.content ?? '', /723\.43\d*\s*Hz/);

    // 3. Natural language variations
    const variations = [
      { p: 'An unloaded potential divider has a 12 V input voltage, a 2 kΩ top resistor and a 4 kΩ bottom resistor. Find Vout.', expected: /8\s*V/ },
      { p: 'Find the -3 dB corner frequency of an RC low-pass filter using a 2.2 kΩ resistor and a 100 nF capacitor.', expected: /723\.43\d*\s*Hz/ },
    ];
    for (const v of variations) {
      const r = await executeOrchestratedTurn({ message: v.p }, { gateway: spy.gateway });
      assert.equal(spy.getTextCalls(), 0);
      assert.match(r.answer, v.expected);
    }
  });

  it('C6-03..06: composes consistent circuit_diagram, scientific_chart, and engineering_calculator blocks without duplication or provider calls', async () => {
    const prompt =
      'Calculate the cutoff frequency of an RC low-pass filter with R = 1.86 kΩ and C = 100 nF. Show the circuit diagram, frequency response graph, and an interactive calculator for changing resistance and capacitance.';

    const spy = createSpyGateway();
    const turn = await runFrontendToBackendTurn({
      prompt,
      gateway: spy.gateway,
    });

    assert.equal(spy.getTextCalls(), 0, 'Combined RC visual prompt must not call external provider');
    assert.match(turn.assistantMsg?.content ?? '', /855\.67\d*\s*Hz/);
    assert.doesNotMatch(turn.assistantMsg?.content ?? '', /```(?:python|html|javascript)/i);

    const blocks: readonly StructuredResponseBlock[] = turn.assistantMsg?.blocks ?? [];
    assert.equal(blocks.length, 3, `Expected 3 visual blocks (diagram, chart, calculator), got ${blocks.length}`);

    const categories = new Set(blocks.map((b) => b.category));
    assert.equal(categories.has('circuit_diagram'), true);
    assert.equal(categories.has('scientific_chart'), true);
    assert.equal(categories.has('engineering_calculator'), true);

    const diagram = blocks.find((b) => b.category === 'circuit_diagram')!.payload as unknown as CircuitDiagramPayload;
    const rComp = diagram.components.find((c) => c.type === 'resistor');
    const cComp = diagram.components.find((c) => c.type === 'capacitor');
    assert.equal(rComp?.value, '1.86 kΩ');
    assert.equal(cComp?.value, '100 nF');

    const chart = blocks.find((b) => b.category === 'scientific_chart')!.payload as unknown as ScientificChartPayload;
    assert.equal(chart.provenance, 'theoretical_computed');
    assert.ok(chart.annotations && chart.annotations.length >= 1);
    assert.ok(Math.abs(chart.annotations[0]!.x - 855.6717) < 1.0);

    const calc = blocks.find((b) => b.category === 'engineering_calculator')!.payload as unknown as EngineeringCalculatorPayload;
    assert.equal(calc.formulaId, 'elec_rc_cutoff_frequency');
    assert.equal(calc.initialInputs.R, '1.86 kΩ');
    assert.equal(calc.initialInputs.C, '100 nF');

    // Interactive calculator updates locally with zero provider calls
    const updatedEval = evaluateInteractiveCalculator(calc.formulaId, { R: '2 kΩ', C: '100 nF' });
    assert.equal(updatedEval.ok, true);
    if (updatedEval.ok) {
      assert.ok(Math.abs(updatedEval.siValue - 795.7747) < 0.01);
    }
    assert.equal(spy.getTextCalls(), 0);
  });

  it('C6-03..07: enforces R = 0 Ω domain guards, unsupported topology protection, and no silent visual substitution', () => {
    const zeroR = routeScientificCalculation(
      'Calculate the cutoff frequency of an RC low-pass filter with R = 0 Ω and C = 100 nF.'
    );
    assert.equal(zeroR.kind, 'clarification');
    if (zeroR.kind === 'clarification') {
      assert.equal(zeroR.reason, 'inapplicable_domain');
    }

    const upperDivider = routeScientificCalculation(
      'An unloaded voltage divider has a 12 V supply, a 2 kΩ upper resistor and a 4 kΩ lower resistor. Calculate the output voltage across the upper resistor.'
    );
    assert.notEqual(upperDivider.kind, 'direct_answer');

    // Must not silently substitute circuit_diagram when user explicitly requests only a flowchart
    const flowchartOnlyReq = selectVisualBlocksForTurn({
      message: 'Show a flowchart of the troubleshooting procedure.',
      intent: 'concept_or_theory',
      presentation: 'auto',
      depth: 'auto',
    });
    assert.equal(flowchartOnlyReq.some((b) => b.category === 'circuit_diagram'), false);
  });

  it('C6-01..07: ignores unrelated session-context-note, preserves Python code requests, and honors text-only', async () => {
    const spy = createSpyGateway('```python\nprint("hello")\n```');

    // Unrelated session-context-note must not suppress deterministic calculation
    const detWithNote = await executeOrchestratedTurn(
      {
        message: 'Calculate the cutoff frequency of an unloaded first-order RC low-pass filter with R = 2.2 kΩ and C = 100 nF.',
        evidence: [
          {
            artifactId: 'session-context-note',
            artifactName: 'session_context',
            excerpt: '[Older conversation user]: Tell me about Ohm law.',
            extractionMethod: 'user_excerpt',
          },
        ],
      },
      { gateway: spy.gateway }
    );
    assert.equal(spy.getTextCalls(), 0);
    assert.match(detWithNote.answer, /723\.43\d*\s*Hz/);

    // Explicit Python code request stays on AI path
    const codeRes = await executeOrchestratedTurn(
      {
        message: 'Write a Python script using matplotlib to plot the RC low-pass filter with R = 1.86 kΩ and C = 100 nF.',
      },
      { gateway: spy.gateway }
    );
    assert.equal(spy.getTextCalls(), 1);
    assert.match(codeRes.answer, /```python/);

    // Text-only presentation suppresses visual blocks cleanly
    const textOnlyRes = await executeOrchestratedTurn(
      {
        message:
          'Calculate the cutoff frequency of an RC low-pass filter with R = 1.86 kΩ and C = 100 nF. Show the circuit diagram, frequency response graph, and an interactive calculator.',
        preferences: { style: 'academic', depth: 'auto', presentation: 'text-only' },
      },
      { gateway: spy.gateway }
    );
    assert.equal(spy.getTextCalls(), 1); // no additional provider call
    assert.equal(textOnlyRes.blocks, undefined);
    assert.match(textOnlyRes.answer, /855\.67\d*\s*Hz/);
  });

  it('routes a requested script through text inference without requiring a language name', async () => {
    const spy = createSpyGateway('```python\nfrom math import pi\nprint(1 / (2 * pi * 1000 * 1e-7))\n```');
    const result = await executeOrchestratedTurn(
      { message: 'Calculate the cutoff frequency of an RC low-pass filter with R = 1 kΩ and C = 100 nF. Write a script for the calculation.' },
      { gateway: spy.gateway }
    );
    assert.equal(spy.getTextCalls(), 1);
    assert.match(result.answer, /```python/);
  });

  it('C6-03..06: keeps self-contained combined RC visual prompt deterministic even after prior divider/RC turns in history', async () => {
    const spy = createSpyGateway();
    const res = await executeOrchestratedTurn(
      {
        message:
          'Calculate the cutoff frequency of an RC low-pass filter with R = 1.86 kΩ and C = 100 nF. Show the circuit diagram, frequency response graph, and an interactive calculator for changing resistance and capacitance.',
        context: {
          history: [
            {
              role: 'user',
              content:
                'An unloaded voltage divider has a 12 V supply, a 2 kΩ upper resistor and a 4 kΩ lower resistor. Calculate the output voltage across the lower resistor.',
            },
            {
              role: 'assistant',
              content:
                '**Unloaded Resistive Voltage Divider**\n\n- **Given:** Vin = 12 V, R1 = 2 kΩ, R2 = 4 kΩ\n- **Result:** **8 V**',
            },
            {
              role: 'user',
              content:
                'Calculate the cutoff frequency of an unloaded first-order RC low-pass filter with R = 2.2 kΩ and C = 100 nF.',
            },
            {
              role: 'assistant',
              content:
                '**First-Order RC Cutoff Frequency (-3 dB)**\n\n- **Given:** R = 2.2 kΩ, C = 100 nF\n- **Result:** **723.432 Hz**',
            },
          ],
        },
      },
      { gateway: spy.gateway }
    );

    assert.equal(spy.getTextCalls(), 0);
    assert.equal(res.provider, 'ARC Deterministic Computation');
    assert.match(res.answer, /855\.67\d*\s*Hz/);
    assert.deepEqual(
      res.blocks?.map((b) => b.category),
      ['circuit_diagram', 'scientific_chart', 'engineering_calculator']
    );
  });
});

function createCapturingGateway(options: {
  reply: string;
  streamChunks?: readonly string[];
  completionState?: 'completed' | 'interrupted';
}): {
  gateway: TextProviderGateway;
  getTextCalls: () => number;
  getLastSystemPrompt: () => string;
} {
  let textCalls = 0;
  let lastSystemPrompt = '';
  return {
    getTextCalls: () => textCalls,
    getLastSystemPrompt: () => lastSystemPrompt,
    gateway: {
      getCapabilities() {
        return [];
      },
      async executeText(req, callbacks) {
        textCalls += 1;
        lastSystemPrompt = req.systemPrompt;
        if (req.stream) {
          const chunks = options.streamChunks ?? [options.reply];
          for (const chunk of chunks) {
            callbacks?.onChunk?.(chunk);
          }
        }
        return {
          status: 'success',
          completionState: options.completionState ?? 'completed',
          answer: options.reply,
          provider: 'mock-capturing-provider',
          modelId: 'mock-text-model',
          attempts: 1,
          fallbackUsed: false,
        };
      },
      async executeVision() {
        return {
          status: 'success',
          completionState: 'completed',
          answer: options.reply,
          provider: 'mock-capturing-provider',
          modelId: 'mock-vision-model',
          attempts: 1,
          fallbackUsed: false,
        };
      },
    },
  };
}

describe('C4.1 bounded native visual generation connectivity (DEF-03)', () => {
  it('generates validated signal_waveform with illustrative provenance in default runtime without raw markup', async () => {
    const waveformBlock = JSON.stringify({
      id: 'vis-pwm-1',
      category: 'signal_waveform',
      title: 'Illustrative PWM Waveform',
      fallbackText: 'A 1 kHz PWM signal switching between 0 V and 5 V at 50% duty cycle.',
      payload: {
        schemaVersion: '1.0',
        representation: 'continuous_sampled',
        provenance: 'theoretical_computed',
        xAxis: { label: 'Time', unit: 'ms' },
        yAxis: { label: 'Voltage', unit: 'V' },
        signals: [
          {
            id: 'pwm',
            label: 'PWM Out',
            samples: [
              { t: 0, y: 0 },
              { t: 0.5, y: 5 },
              { t: 1, y: 0 },
            ],
          },
        ],
      },
    });
    const streamed: string[] = [];
    const gw = createCapturingGateway({
      reply: `Here is an illustrative PWM waveform.\n<arc_visual_block>${waveformBlock}</arc_visual_block>`,
      streamChunks: [
        'Here is an illustrative PWM waveform.\n<arc_visual',
        `_block>${waveformBlock}</arc_visual_block>`,
      ],
    });

    const res = await executeOrchestratedTurn(
      {
        message: 'Sketch a signal waveform of a 5 V PWM pulse train.',
        stream: true,
        context: { history: [] },
      },
      { gateway: gw.gateway },
      {
        onChunk: (chunk) => streamed.push(chunk),
      }
    );

    assert.equal(gw.getTextCalls(), 1);
    assert.match(gw.getLastSystemPrompt(), /signal_waveform/);
    assert.equal(streamed.join('').includes('<arc_visual_block>'), false);
    assert.equal(res.answer.includes('<arc_visual_block>'), false);
    assert.deepEqual(res.blocks?.map((b) => b.category), ['signal_waveform']);
    const payload = res.blocks?.[0]?.payload as { provenance?: string } | undefined;
    assert.equal(payload?.provenance, 'illustrative_model');
  });

  it('generates validated flowchart and comparison_card in default runtime', async () => {
    const flowchartBlock = JSON.stringify({
      id: 'vis-flow-1',
      category: 'flowchart',
      title: 'Op-Amp Rail Troubleshooting',
      fallbackText: '1. Check supply rails. 2. Measure output saturation.',
      payload: {
        schemaVersion: '1.0',
        diagramKind: 'flowchart',
        direction: 'TD',
        nodes: [
          { id: 'n1', label: 'Check Supply Rails' },
          { id: 'n2', label: 'Measure Output Swing' },
        ],
        edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'Nominal' }],
      },
    });
    const flowGw = createCapturingGateway({
      reply: `Follow this troubleshooting flow.\n<arc_visual_block>${flowchartBlock}</arc_visual_block>`,
    });

    const flowRes = await executeOrchestratedTurn(
      {
        message: 'Draw a flowchart for debugging an op-amp saturated at the positive rail.',
        context: { history: [] },
      },
      { gateway: flowGw.gateway }
    );

    assert.equal(flowRes.answer.includes('<arc_visual_block>'), false);
    assert.deepEqual(flowRes.blocks?.map((b) => b.category), ['flowchart']);

    const comparisonBlock = JSON.stringify({
      id: 'vis-comp-1',
      category: 'comparison_card',
      title: 'BJT vs MOSFET',
      fallbackText: 'BJT is current-controlled; MOSFET is voltage-controlled.',
      payload: {
        schemaVersion: '1.0',
        columns: ['BJT', 'MOSFET'],
        rows: [
          { criterion: 'Control', values: ['Base current', 'Gate voltage'] },
          { criterion: 'Input Impedance', values: ['Moderate', 'Very high'] },
        ],
      },
    });
    const compGw = createCapturingGateway({
      reply: `Here is a concise comparison.\n<arc_visual_block>${comparisonBlock}</arc_visual_block>`,
    });

    const compRes = await executeOrchestratedTurn(
      {
        message: 'Compare BJT vs MOSFET in a comparison table.',
        context: { history: [] },
      },
      { gateway: compGw.gateway }
    );

    assert.equal(compRes.answer.includes('<arc_visual_block>'), false);
    assert.deepEqual(compRes.blocks?.map((b) => b.category), ['comparison_card']);
  });

  it('degrades malformed provider visual blocks to readable fallbackText without raw tags', async () => {
    const malformed = '<arc_visual_block>{"id":"vis-bad-1","category":"flowchart","title":"Broken","fallbackText":"Step 1: check SPI clock; Step 2: check CS.","payload":{}}</arc_visual_block>';
    const gw = createCapturingGateway({
      reply: `Troubleshooting overview.\n${malformed}`,
    });

    const res = await executeOrchestratedTurn(
      {
        message: 'Show a flowchart for SPI bus bring-up.',
        context: { history: [] },
      },
      { gateway: gw.gateway }
    );

    assert.equal(res.answer.includes('<arc_visual_block>'), false);
    assert.equal(res.blocks?.length ?? 0, 0);
    assert.match(res.answer, /Step 1: check SPI clock/);
  });

  it('blocks unrequested provider visual categories and respects text-only preference', async () => {
    const unrequestedCircuit = JSON.stringify({
      category: 'circuit_diagram',
      title: 'Unrequested Circuit',
      fallbackText: 'Circuit fallback.',
      payload: {
        schemaVersion: '1.0',
        nodes: [{ id: 'n1', label: 'IN' }, { id: 'n2', label: 'GND' }],
        components: [{ id: 'r1', kind: 'resistor', label: 'R1', from: 'n1', to: 'n2' }],
      },
    });
    const gw = createCapturingGateway({
      reply: `Explanation.\n<arc_visual_block>${unrequestedCircuit}</arc_visual_block>`,
    });

    const unrequestedRes = await executeOrchestratedTurn(
      {
        message: 'Compare BJT and MOSFET switching losses.',
        context: { history: [] },
      },
      { gateway: gw.gateway }
    );

    assert.equal(unrequestedRes.blocks?.length ?? 0, 0);
    assert.equal(unrequestedRes.answer.includes('<arc_visual_block>'), false);

    const textOnlyGw = createCapturingGateway({
      reply: 'Text only response.',
    });
    const textOnlyRes = await executeOrchestratedTurn(
      {
        message: 'Compare BJT vs MOSFET in text only, no diagrams.',
        context: { history: [] },
      },
      { gateway: textOnlyGw.gateway }
    );

    assert.equal(textOnlyGw.getLastSystemPrompt().includes('<arc_visual_block>'), false);
    assert.equal(textOnlyRes.blocks?.length ?? 0, 0);
  });

  it('strips partial <arc_visual_block> tags on interrupted streams and adds zero prompt bloat on unrelated requests', async () => {
    const streamed: string[] = [];
    const interruptedGw = createCapturingGateway({
      reply: 'Partial explanation before drop.\n<arc_visual_block>{"category":"flowchart"',
      streamChunks: ['Partial explanation before drop.\n', '<arc_visual_block>{"category":"flowchart"'],
      completionState: 'interrupted',
    });

    const interruptedRes = await executeOrchestratedTurn(
      {
        message: 'Draw a flowchart for UART framing.',
        stream: true,
        context: { history: [] },
      },
      { gateway: interruptedGw.gateway },
      { onChunk: (chunk) => streamed.push(chunk) }
    );

    assert.equal(interruptedRes.completionState, 'interrupted');
    assert.equal(streamed.join('').includes('<arc_visual_block>'), false);
    assert.equal(interruptedRes.answer.includes('<arc_visual_block>'), false);

    const unrelatedGw = createCapturingGateway({ reply: 'Ohm law relates V = I * R.' });
    await executeOrchestratedTurn(
      {
        message: "What is Ohm's law?",
        context: { history: [] },
      },
      { gateway: unrelatedGw.gateway }
    );
    assert.equal(unrelatedGw.getLastSystemPrompt().includes('<arc_visual_block>'), false);
    assert.equal(unrelatedGw.getLastSystemPrompt().includes('signal_waveform'), false);
  });

  it('C4.4: protocol guidance examples for signal_waveform, flowchart, and comparison_card all pass production validateStructuredBlock', () => {
    const guidance = buildConceptualVisualProtocolGuidance(
      new Set(['signal_waveform', 'flowchart', 'comparison_card'])
    );
    const categories = ['signal_waveform', 'flowchart', 'comparison_card'] as const;

    for (const category of categories) {
      const line = guidance.split('\n').find((l) => l.startsWith(`${category}: `));
      assert.ok(line, `Missing guidance example line for ${category}`);
      const payload = JSON.parse(line.slice(category.length + 2)) as Record<string, unknown>;
      const result = validateStructuredBlock({
        id: `example-${category}`,
        category,
        title: `Example ${category}`,
        fallbackText: `Fallback for ${category}`,
        payload,
      });
      assert.equal(result.ok, true, `${category} example failed validation: ${result.ok ? '' : result.reason}`);
      if (category === 'signal_waveform') {
        const signals = payload.signals as Array<{ samples: Array<{ t: number; y: number }> }>;
        assert.ok(signals[0]!.samples.length >= 2, 'signal_waveform example must show multiple ordered samples');
        assert.ok(signals[0]!.samples[1]!.t > signals[0]!.samples[0]!.t, 'signal_waveform samples must be ordered');
      }
    }
  });
});
