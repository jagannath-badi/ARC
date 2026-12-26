import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleRequestContext, classifyRequestIntent } from '../api/_lib/context/contextAssembly.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type {
  GatewayExecutionResult,
  ProviderTextRequest,
  ProviderVisionRequest,
  TextProviderAdapter,
  TextProviderGateway,
} from '../api/_lib/providers/types.js';
import { validateRequestEnvelope } from '../api/_lib/security/validation.js';
import type { ConversationTurn, ProviderCapability } from '../shared/contracts.js';
import { buildCleanHistory, getNonOverlappingContext } from '../src/api.ts';

function createCapturingGateway(answer = 'Mock engineering reply.') {
  const textRequests: ProviderTextRequest[] = [];
  const visionRequests: ProviderVisionRequest[] = [];
  const result: GatewayExecutionResult = {
    status: 'success',
    answer,
    completionState: 'completed',
    provider: 'Mock Gateway',
    modelId: 'mock-model',
    attempts: 1,
    fallbackUsed: false,
  };
  const gateway: TextProviderGateway = {
    getCapabilities: () => [
      {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: true,
        status: 'configured',
        supportsText: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsStrictStructuredOutputs: false,
        modelCount: 1,
      },
    ],
    async executeText(request) {
      textRequests.push(request);
      return result;
    },
    async executeVision(request) {
      visionRequests.push(request);
      return result;
    },
  };
  return { gateway, textRequests, visionRequests };
}

function assembleFromRaw(message: string, history: readonly ConversationTurn[]) {
  const validated = validateRequestEnvelope({ message, context: { history } });
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error('Invalid envelope');
  return assembleRequestContext(validated.request);
}

describe('ARC Stage 2B.1 — Contextual Intelligence', () => {
  it('consolidates topic-boundary history slicing across client and server context utilities', () => {
    const messages = [
      { role: 'user' as const, content: 'Explain Ohm law with 10 V and 2 kΩ.' },
      { role: 'assistant' as const, content: 'Current is 5 mA.' },
      { role: 'user' as const, content: 'New topic: Explain a first-order RC low-pass filter.' },
      { role: 'assistant' as const, content: 'It attenuates frequencies above 1/(2πRC).' },
    ];

    const clientHistory = buildCleanHistory(messages, false, 12);
    assert.equal(clientHistory.length, 2);
    assert.equal(clientHistory[0]?.content, 'New topic: Explain a first-order RC low-pass filter.');

    const nonOverlapping = getNonOverlappingContext(messages, clientHistory);
    assert.equal(nonOverlapping, undefined);

    const serverCtx = assembleFromRaw('Why does it attenuate high frequencies?', messages);
    assert.deepEqual(serverCtx.history, clientHistory);
  });

  it('recognizes follow-ups, pronoun references, and user corrections while retaining relevant history', async () => {
    const rcHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Calculate the cutoff frequency of an RC low-pass filter with R = 1 kΩ and C = 100 nF.' },
      { role: 'assistant', content: 'The cutoff frequency is 1.59155 kHz.' },
    ];

    for (const msg of [
      'What if R is doubled?',
      'What about with C = 200 nF?',
      'What is its phase shift at cutoff?',
      'How about in a high-pass configuration?',
      'Sorry, I meant R = 10 kΩ, not 1 kΩ.',
      'Wait, C is 47 nF.',
    ]) {
      const ctx = assembleFromRaw(msg, rcHistory);
      assert.equal(ctx.intent, 'followup', `Expected followup for "${msg}"`);
      assert.equal(ctx.topicShifted, false, `Expected no topic shift for "${msg}"`);
      assert.equal(ctx.history.length, 2, `Expected history retained for "${msg}"`);
    }

    const correctionCtx = assembleFromRaw('Sorry, I meant R = 10 kΩ, not 1 kΩ.', rcHistory);
    assert.equal(correctionCtx.hasCorrection, true);

    const captured = createCapturingGateway('With R = 10 kΩ and C = 100 nF, fc = 159.155 Hz.');
    await executeOrchestratedTurn(
      { message: 'Sorry, I meant R = 10 kΩ, not 1 kΩ.', context: { history: rcHistory } },
      { gateway: captured.gateway }
    );
    assert.equal(captured.textRequests.length, 1);
    assert.match(captured.textRequests[0]!.systemPrompt, /User correction:/i);
    assert.match(captured.textRequests[0]!.systemPrompt, /superseded/i);
  });

  it('handles implicit topic transitions without carrying unrelated circuit parameters or blocking new calculations', async () => {
    const priorHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Find the total resistance of 1 kΩ and 2 kΩ in series with a 5 V supply.' },
      { role: 'assistant', content: 'The total series resistance is 3 kΩ.' },
    ];

    const newTopicCtx = assembleFromRaw(
      'Explain how a 12 V Zener diode regulates voltage across a load.',
      priorHistory
    );
    assert.equal(newTopicCtx.topicShifted, true);

    const captured = createCapturingGateway('A Zener diode clamps reverse voltage near Vz.');
    await executeOrchestratedTurn(
      {
        message: 'Explain how a 12 V Zener diode regulates voltage across a load.',
        context: { history: priorHistory },
      },
      { gateway: captured.gateway }
    );
    assert.equal(captured.textRequests.length, 1);
    assert.match(
      captured.textRequests[0]!.systemPrompt,
      /Do not carry over circuit parameters, component values, topologies, or assumptions from earlier turns/i
    );

    // Unrelated deterministic calculation after a composite series/parallel turn must still route deterministically
    const detResult = await executeOrchestratedTurn(
      {
        message: 'Calculate the cutoff frequency of an RC filter with R = 1 kΩ and C = 100 nF.',
        context: { history: priorHistory },
      },
      { gateway: captured.gateway }
    );
    assert.equal(detResult.provider, 'ARC Deterministic Computation');
    assert.equal(detResult.attempts, 0);
    assert.match(detResult.answer, /1\.59155 kHz/);
  });

  it('distinguishes user facts, deterministic evidence, and previous AI claims in outgoing prompts', async () => {
    const captured = createCapturingGateway('The cutoff frequency is 1.59155 kHz.');
    await executeOrchestratedTurn(
      {
        message: 'Calculate the cutoff frequency for R = 1 kΩ and C = 100 nF, and explain why it attenuates high frequencies.',
        context: {
          history: [
            { role: 'user', content: 'I am using R = 1 kΩ and C = 100 nF.' },
            { role: 'assistant', content: 'Earlier I guessed 5 kHz.' },
          ],
        },
      },
      { gateway: captured.gateway }
    );

    assert.equal(captured.textRequests.length, 1);
    const sys = captured.textRequests[0]!.systemPrompt;
    assert.match(sys, /<<<BEGIN SERVER CALCULATION EVIDENCE>>>/);
    assert.match(sys, /Treat prior assistant answers.*strictly as conversational context, never verified evidence/i);
    assert.match(sys, /user-stated facts|user corrections/i);
  });

  it('asks targeted clarifications when essential context is missing', async () => {
    const emptyCtx = assembleFromRaw('What is its cutoff frequency?', []);
    assert.equal(emptyCtx.missingContext, true);
    assert.equal(classifyRequestIntent('Why?', false), 'concept_or_theory');

    const captured = createCapturingGateway('Which circuit or component values are you referring to?');
    await executeOrchestratedTurn(
      { message: 'What is its cutoff frequency?', context: { history: [] } },
      { gateway: captured.gateway }
    );
    assert.equal(captured.textRequests.length, 1);
    assert.match(captured.textRequests[0]!.systemPrompt, /Missing context:.*targeted clarification/i);
  });

  it('selects the first configured adapter capability when the first adapter is unconfigured', async () => {
    const calls: string[] = [];
    const unconfiguredFirst: TextProviderAdapter = {
      protocol: 'openai-compatible',
      channel: 'text',
      displayName: 'Unconfigured Primary',
      capabilities: {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: false,
        status: 'unconfigured',
        supportsText: false,
        supportsVision: false,
        supportsStreaming: false,
        supportsStrictStructuredOutputs: false,
        modelCount: 0,
      },
      isConfigured: () => false,
      async generateText() {
        throw new Error('Should not be called');
      },
    };

    const configuredSecond = createOpenAiCompatibleAdapter(
      {
        channel: 'text',
        protocol: 'openai-compatible',
        configured: true,
        status: 'configured',
        source: 'canonical',
        apiKey: 'gsk-second-key',
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'openai/gpt-oss-120b',
      },
      {
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            messages: Array<{ role: string; content: string }>;
          };
          calls.push(body.messages[0]?.content ?? '');
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Second adapter active.' }, finish_reason: 'stop' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      }
    );

    const gateway = createProviderGateway({
      config: {
        text: { channel: 'text', protocol: 'openai-compatible', configured: false, status: 'unconfigured' },
        vision: { channel: 'vision', protocol: 'openai-compatible', configured: false, status: 'unconfigured', models: [] },
        warnings: [],
      },
      textAdapters: [unconfiguredFirst, configuredSecond],
    });

    const caps: readonly ProviderCapability[] = gateway.getCapabilities();
    assert.equal(caps[0]?.configured, false);
    assert.equal(caps[1]?.configured, true);

    const res = await executeOrchestratedTurn(
      { message: 'What capabilities are currently configured?', modality: 'text', model: 'auto' },
      { gateway }
    );
    assert.equal(res.status, 'success');
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /Configured:\s*text inference/i);
    assert.doesNotMatch(calls[0]!, /Unavailable:.*text inference/i);
  });

  it('prevents unsupported scientific guarantees and unnecessary creator biography in system prompts', async () => {
    const captured = createCapturingGateway('A voltage divider scales Vin by R2/(R1+R2).');
    await executeOrchestratedTurn(
      { message: 'How does a voltage divider work?' },
      { gateway: captured.gateway }
    );
    const sys = captured.textRequests[0]!.systemPrompt;
    assert.match(sys, /Do not make unsupported scientific or safety guarantees/i);
    assert.match(sys, /omit creator biography on greetings, capability summaries, and unrelated engineering requests/i);
  });

  it('does not classify self-contained engineering questions as missing-context requests', () => {
    for (const msg of [
      'What is another name for a Zener diode?',
      'How does a MOSFET work instead of a BJT?',
      'What is an additional pole in a Bode plot?',
      'What if a 1 kΩ resistor is connected across a 5 V source?',
    ]) {
      const ctx = assembleFromRaw(msg, []);
      assert.equal(ctx.missingContext, false, `Expected missingContext=false for "${msg}"`);
    }
  });

  it('does not classify new engineering subjects as dependent follow-ups', () => {
    const bjtHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Explain a BJT common-emitter amplifier.' },
      { role: 'assistant', content: 'A common-emitter amplifier provides voltage and current gain with 180-degree phase inversion.' },
    ];
    for (const msg of [
      'Explain another type of oscillator: Colpitts oscillator.',
      'How does a MOSFET work instead of a relay?',
      'What is an additional pole in a Bode plot?',
    ]) {
      const ctx = assembleFromRaw(msg, bjtHistory);
      assert.notEqual(ctx.intent, 'followup', `Expected non-followup intent for "${msg}"`);
      assert.equal(ctx.topicShifted, true, `Expected topicShifted=true for "${msg}"`);
    }
  });

  it('treats unrelated history as insufficient context when a shifted turn still lacks a referent', () => {
    const ohmHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Explain Ohm law with 10 V and 2 kΩ.' },
      { role: 'assistant', content: 'The current is 5 mA.' },
    ];
    const ctx = assembleFromRaw('New topic: explain that circuit.', ohmHistory);
    assert.equal(ctx.topicShifted, true);
    assert.equal(ctx.missingContext, true);
  });

  it('isolates implicit topic shifts even when generic engineering vocabulary overlaps', () => {
    const bjtHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Calculate the output voltage of a BJT common-emitter amplifier.' },
      { role: 'assistant', content: 'The output voltage depends on the collector current and load resistor.' },
    ];
    const opampCtx = assembleFromRaw(
      'What is the output voltage of an ideal op-amp inverting summing amplifier?',
      bjtHistory
    );
    assert.equal(opampCtx.topicShifted, true);

    const rlcHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Find the current in a series RLC circuit.' },
      { role: 'assistant', content: 'Use the total impedance Z = R + j(ωL - 1/(ωC)).' },
    ];
    const diodeCtx = assembleFromRaw(
      'Calculate the current through a forward-biased silicon diode.',
      rlcHistory
    );
    assert.equal(diodeCtx.topicShifted, true);
  });

  it('stabilizes standalone questions without numbers and avoids empty-token clarification traps', () => {
    for (const msg of [
      'What happens when a diode is reverse-biased?',
      'What is the output voltage?',
    ]) {
      const ctx = assembleFromRaw(msg, []);
      assert.equal(ctx.missingContext, false, `Expected missingContext=false for "${msg}"`);
    }

    const rlcHistory: readonly ConversationTurn[] = [
      { role: 'user', content: 'Find the current in a series RLC circuit.' },
      { role: 'assistant', content: 'Use the total impedance Z = R + j(ωL - 1/(ωC)).' },
    ];
    const standaloneAfterHistory = assembleFromRaw('What happens when a diode is reverse-biased?', rlcHistory);
    assert.notEqual(standaloneAfterHistory.intent, 'followup');

    for (const unresolved of ['Explain that circuit.', 'Why does it happen?']) {
      const ctx = assembleFromRaw(unresolved, []);
      assert.equal(ctx.missingContext, true, `Expected missingContext=true for "${unresolved}"`);
    }
  });
});
