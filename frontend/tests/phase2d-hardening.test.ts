import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcStreamEvent } from '../shared/contracts.js';
import { executeComputation } from '../api/_lib/computation/engine.js';
import { extractNaturalLanguageInputs } from '../api/_lib/computation/nlExtractor.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { VerificationSummary } from '../api/_lib/verification/types.js';
import {
  verifyAssistantCalculationResponse,
  verifyComputationEvidenceIntegrity,
} from '../api/_lib/verification/verifier.js';

function createMockGateway(options: {
  readonly nonStreamReply?: string;
  readonly streamChunks?: readonly string[];
} = {}) {
  let providerCalls = 0;
  let lastRequestBody: {
    messages?: Array<{ role: string; content: string }>;
    stream?: boolean;
  } = {};

  const config = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'synthetic-phase2d-key',
    ARC_TEXT_BASE_URL: 'https://gateway.example.test/v1',
    ARC_TEXT_MODEL: 'synthetic-phase2d-model',
  });

  const adapter = createOpenAiCompatibleAdapter(config.text, {
    fetchImpl: async (_url, init) => {
      providerCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages?: Array<{ role: string; content: string }>;
        stream?: boolean;
      };
      lastRequestBody = body;

      if (body.stream) {
        const chunks = options.streamChunks ?? [options.nonStreamReply ?? ''];
        const encoder = new TextEncoder();
        const lines = chunks.map(
          (delta) => `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`
        );
        lines.push(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
          })}\n\n`
        );
        lines.push('data: [DONE]\n\n');
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: options.nonStreamReply ?? 'Contextual inference response.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  return {
    gateway: createProviderGateway({ config, textAdapters: [adapter] }),
    getProviderCalls: () => providerCalls,
    getLastMessages: () => lastRequestBody.messages ?? [],
  };
}

describe('ARC Phase 2D — Independent Scientific Reliability Hardening', () => {
  it('1. binds voltage-divider components without reusing assigned resistors, rejects extra R3, and checks explicit label dimensions', () => {
    // Remaining resistor unambiguously fills R1 when R2 is labeled (Vin=12V, R1=1kΩ, R2=2kΩ -> Vout=8 V, NOT 6 V)
    const unambiguousDivider = routeScientificCalculation(
      'Calculate the output voltage of a voltage divider with Vin = 12 V, R2 = 2 kΩ and 1 kΩ.'
    );
    assert.equal(unambiguousDivider.kind, 'direct_answer');
    if (unambiguousDivider.kind === 'direct_answer') {
      assert.ok(Math.abs((unambiguousDivider.results[0]?.result?.siValue ?? 0) - 8) < 1e-9);
      assert.ok(unambiguousDivider.answer.includes('8 V'));
      assert.doesNotMatch(unambiguousDivider.answer, /\b6 V\b/);
    }

    // Extra third resistor (R3 = 3 kΩ) must NOT be silently ignored as a 2-resistor divider
    const threeResistorDivider = routeScientificCalculation(
      'Calculate the output voltage of a voltage divider with Vin = 12 V, R1 = 1 kΩ, R2 = 2 kΩ, R3 = 3 kΩ.'
    );
    assert.notEqual(threeResistorDivider.kind, 'direct_answer');

    // Explicit variable labels with wrong physical dimensions (V = 4 kΩ, R = 12 V) must NOT rearrange into 3 mA
    const mismatchedLabels = routeScientificCalculation('Calculate current: V = 4 kΩ, R = 12 V.');
    assert.equal(mismatchedLabels.kind, 'clarification');
    if (mismatchedLabels.kind === 'clarification') {
      assert.match(mismatchedLabels.message, /dimension|voltage|resistance/i);
    }
  });

  it('2. detects contradictory redundant power inputs, ignores incidental topic words, and routes multi/mixed requests cleanly', async () => {
    // Overdetermined inconsistent power inputs (V=12V, I=1A, R=4kΩ) must NOT return 36 mW ignoring I
    const inconsistentPower = routeScientificCalculation('Calculate power for V = 12 V, I = 1 A, R = 4 kΩ.');
    assert.equal(inconsistentPower.kind, 'clarification');
    if (inconsistentPower.kind === 'clarification') {
      assert.equal(inconsistentPower.reason, 'conflicting_inputs');
      assert.match(inconsistentPower.message, /inconsistent|contradict|ohm/i);
    }

    // Consistent overdetermined inputs (V=12V, I=3mA, R=4kΩ -> V/R = 3mA) succeed cleanly
    const consistentPower = routeScientificCalculation('Calculate power for V = 12 V, I = 3 mA, R = 4 kΩ.');
    assert.equal(consistentPower.kind, 'direct_answer');
    if (consistentPower.kind === 'direct_answer') {
      assert.ok(Math.abs((consistentPower.results[0]?.result?.siValue ?? 0) - 0.036) < 1e-12);
    }

    // Mixed/multiple requested calculations ("current and power") must NOT silently drop current
    const multiCalc = routeScientificCalculation(
      'Calculate the current and power for a 12 V source across a 4 kΩ resistor.'
    );
    assert.notEqual(multiCalc.kind, 'clarification');
    assert.ok(multiCalc.kind === 'ai_assisted' || multiCalc.kind === 'none');

    // Mixed calculation + conceptual definition ("and what is Ohm's law?") must use AI-assisted path
    const mixedCalcConcept = routeScientificCalculation(
      'Calculate the current for a 12 V source across a 4 kΩ resistor, and what is Ohm’s law?'
    );
    assert.equal(mixedCalcConcept.kind, 'ai_assisted');

    // Unused extra physical dimensions (capacitance in Ohm's law) & incidental "power supply"/"power rating" wording
    const unusedCapacitor = routeScientificCalculation('Calculate current for V = 12 V, R = 4 kΩ, C = 100 nF.');
    assert.equal(unusedCapacitor.kind, 'none');

    const incidentalPowerWord = routeScientificCalculation(
      'A 12 V power supply is connected across a 4 kΩ resistor. Calculate the current.'
    );
    assert.equal(incidentalPowerWord.kind, 'direct_answer');
    if (incidentalPowerWord.kind === 'direct_answer') {
      assert.ok(Math.abs((incidentalPowerWord.results[0]?.result?.siValue ?? 0) - 0.003) < 1e-12);
    }

    const mock = createMockGateway({
      nonStreamReply: 'The current is 3 mA by Ohm’s law ($I = V / R$), which states current is proportional to voltage.',
    });
    const res = await executeOrchestratedTurn(
      { message: 'Calculate the current for a 12 V source across a 4 kΩ resistor, and what is Ohm’s law?' },
      { gateway: mock.gateway }
    );
    assert.equal(res.status, 'success');
    assert.equal(mock.getProviderCalls(), 1);
  });

  it('3. keeps conceptual definitions off calculation clarifications, supports compact/spelled units, and blocks uppercase RMS', () => {
    // Conceptual "What is ..." questions without numbers must route to 'none', NOT 'clarification'
    const conceptualPrompts = [
      'What is the voltage divider?',
      'What is the cutoff frequency?',
      'What is the current?',
    ];
    for (const q of conceptualPrompts) {
      const decision = routeScientificCalculation(q);
      assert.equal(decision.kind, 'none', `Expected 'none' for conceptual "${q}", got ${decision.kind}`);
    }

    // Compact notation: 12V, 4kΩ, 3mA, 100nF
    const compactOhm = routeScientificCalculation('A 12V source is connected across a 4kΩ resistor. Calculate the current.');
    assert.equal(compactOhm.kind, 'direct_answer');
    if (compactOhm.kind === 'direct_answer') {
      assert.ok(Math.abs((compactOhm.results[0]?.result?.siValue ?? 0) - 0.003) < 1e-12);
    }

    const compactVolt = routeScientificCalculation('A 3mA current flows through a 4kΩ resistor. What is the voltage?');
    assert.equal(compactVolt.kind, 'direct_answer');
    if (compactVolt.kind === 'direct_answer') {
      assert.ok(Math.abs((compactVolt.results[0]?.result?.siValue ?? 0) - 12) < 1e-12);
    }

    const compactRc = routeScientificCalculation('Calculate the cutoff frequency for R = 4kΩ and C = 100nF.');
    assert.equal(compactRc.kind, 'direct_answer');
    if (compactRc.kind === 'direct_answer') {
      const expectedFc = 1 / (2 * Math.PI * 4000 * 100e-9);
      assert.ok(Math.abs((compactRc.results[0]?.result?.siValue ?? 0) - expectedFc) < 1e-6);
    }

    // Supported spelled-out units
    const spelledOut = routeScientificCalculation(
      'A 12 volts source is connected across a 4 kilohms resistor. Calculate the current.'
    );
    assert.equal(spelledOut.kind, 'direct_answer');
    if (spelledOut.kind === 'direct_answer') {
      assert.ok(Math.abs((spelledOut.results[0]?.result?.siValue ?? 0) - 0.003) < 1e-12);
    }

    // Uppercase RMS, PEAK, P-P must NOT collapse to DC power
    const rmsPower = routeScientificCalculation('Calculate power for V = 12 V RMS, I = 3 mA.');
    assert.equal(rmsPower.kind, 'none');
    if (rmsPower.kind === 'none') {
      assert.equal(rmsPower.reason, 'unsupported_engineering_problem');
    }

    const peakPower = routeScientificCalculation('Calculate power for V = 12V PEAK, I = 3 mA.');
    assert.equal(peakPower.kind, 'none');

    // Unsupported multiplicities & circuit relationships defer safely instead of bogus "missing input"
    const fiveResistors = routeScientificCalculation(
      'Calculate the equivalent resistance of five 1 kΩ resistors in parallel.'
    );
    assert.equal(fiveResistors.kind, 'none');

    const ratioDivider = routeScientificCalculation(
      'Calculate Vout for a voltage divider with Vin = 12 V, R1 = 1 kΩ, and R2 is twice R1.'
    );
    assert.equal(ratioDivider.kind, 'none');

    // Ambiguous range and bare SI multiplier shorthand never collapse or falsely fail as missing input
    const rangeRes = routeScientificCalculation('Calculate current for 12 V across 4-6 kΩ.');
    assert.equal(rangeRes.kind, 'none');

    const barePrefixRes = routeScientificCalculation('Calculate the current for 12 V across a 4k resistor.');
    assert.equal(barePrefixRes.kind, 'clarification');
    if (barePrefixRes.kind === 'clarification') {
      assert.equal(barePrefixRes.reason, 'ambiguous_unit');
    }
  });

  it('4. respects attached artifact evidence and prior conversation history instead of short-circuiting to self-contained calculation', async () => {
    // Supplemental circuit evidence altering circuit topology
    const docMock = createMockGateway({
      nonStreamReply: 'Because the 4 kΩ resistor is in series with 2 kΩ (total 6 kΩ), current is 2 mA.',
    });
    const docRes = await executeOrchestratedTurn(
      {
        message: 'Calculate current through the 4 kΩ resistor in this circuit with a 12 V supply.',
        evidence: [
          {
            artifactId: 'circuit-notes',
            artifactName: 'lab.txt',
            excerpt: 'The 4 kΩ resistor is in series with an additional 2 kΩ resistor.',
          },
        ],
      },
      { gateway: docMock.gateway }
    );
    assert.equal(docRes.status, 'success');
    assert.equal(docMock.getProviderCalls(), 1);
    assert.notEqual(docRes.provider, 'ARC Deterministic Computation');
    const docMsgs = docMock.getLastMessages();
    const docSys = docMsgs.find((m) => m.role === 'system')?.content ?? '';
    const docUser = docMsgs.find((m) => m.role === 'user')?.content ?? '';
    assert.doesNotMatch(docSys, /Deterministic result: 3 mA/);
    assert.match(docUser, /additional 2 kΩ resistor/);

    // Conversation-dependent follow-up turn
    const histMock = createMockGateway({
      nonStreamReply: 'Using Vin = 12 V, R1 = 10 kΩ from earlier and R2 = 2 kΩ gives Vout = 2 V.',
    });
    const histRes = await executeOrchestratedTurn(
      {
        message: 'Now calculate Vout if R2 = 2 kΩ.',
        context: {
          history: [
            { role: 'user', content: 'Suppose an unloaded voltage divider has Vin = 12 V and R1 = 10 kΩ.' },
            { role: 'assistant', content: 'Got it, Vin = 12 V and R1 = 10 kΩ.' },
          ],
        },
      },
      { gateway: histMock.gateway }
    );
    assert.equal(histRes.status, 'success');
    assert.equal(histMock.getProviderCalls(), 1);
    const histMsgs = histMock.getLastMessages();
    assert.ok(histMsgs.some((m) => m.role === 'user' && m.content.includes('Vin = 12 V')));
  });

  it('5. eliminates unsafe numerical replacement and emits structured natural corrections referencing trusted inputs and formula', async () => {
    const prompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain why increasing resistance lowers it.';

    // 1. "I = 12/400 = 30 mA." must NOT become "I = 12/400 = 3 mA."
    const eqMock = createMockGateway({ nonStreamReply: 'I = 12/400 = 30 mA. Higher R reduces I.' });
    let eqVerification: VerificationSummary | undefined;
    const eqRes = await executeOrchestratedTurn(
      { message: prompt, stream: false },
      { gateway: eqMock.gateway },
      { onVerification: (v) => (eqVerification = v) }
    );
    assert.equal(eqVerification?.outcome, 'failed');
    assert.equal(eqMock.getProviderCalls(), 1);
    assert.ok(eqRes.answer.startsWith('I = 12/400 = 30 mA. Higher R reduces I.'));
    assert.doesNotMatch(eqRes.answer, /12\/400\s*=\s*3 mA/);
    assert.ok(eqRes.notices?.some((n) => n.kind === 'correction'));
    assert.match(eqRes.answer, /> \*\*Correction:\*\*.*Ohm's Law.*V = 12 V.*R = 4 kΩ.*3 mA.*30 mA/s);

    // 2. "The current is 3 A, so the power is 36 W." must NOT become "The current is 3 mA, so the power is 36 W."
    const depMock = createMockGateway({ nonStreamReply: 'The current is 3 A, so the power is 36 W.' });
    const depRes = await executeOrchestratedTurn({ message: prompt, stream: false }, { gateway: depMock.gateway });
    assert.equal(depMock.getProviderCalls(), 1);
    assert.ok(depRes.answer.startsWith('The current is 3 A, so the power is 36 W.'));
    assert.doesNotMatch(depRes.answer, /current is 3 mA,\s*so the power is 36 W/);
    assert.match(depRes.answer, /> \*\*Correction:\*\*.*3 mA.*3 A/);

    // 3. Streaming preserves streamed text verbatim + delivers natural correction
    const streamChunks = ['The current is ', '3 A, so the power is 36 W.'];
    const streamMock = createMockGateway({ streamChunks });
    const events: ArcStreamEvent[] = [];
    const streamRes = await executeOrchestratedTurn(
      { message: prompt, stream: true },
      { gateway: streamMock.gateway },
      { onEvent: (e) => events.push(e) }
    );
    assert.equal(streamMock.getProviderCalls(), 1);
    const streamedJoined = events
      .filter((e): e is Extract<ArcStreamEvent, { type: 'chunk' }> => e.type === 'chunk')
      .map((e) => e.delta)
      .join('');
    assert.equal(streamedJoined, streamChunks.join(''));
    assert.ok(streamRes.answer.startsWith(streamChunks.join('')));
    assert.match(streamRes.answer, /> \*\*Correction:\*\*.*3 mA/);
  });

  it('6. rejects natural-language user_input provenance without matching source spans and blocks tampered deterministic delivery', async () => {
    // Structured computation produces V=12 V, R=4 kΩ WITHOUT sourceSpan, while original message says V=24 V
    const structuredComp = executeComputation({
      formulaId: 'elec_ohms_law_current',
      inputs: {
        V: { raw: '12 V', provenance: { kind: 'user_input' } },
        R: { raw: '4 kΩ', provenance: { kind: 'user_input' } },
      },
    });
    assert.equal(structuredComp.outcome, 'success');

    const nlVerify = verifyAssistantCalculationResponse({
      originalMessage: 'V = 24 V, R = 4 kΩ.',
      answerText: 'The current is 3 mA.',
      computationResults: [structuredComp],
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(nlVerify.outcome, 'failed');
    assert.equal(nlVerify.results[0]?.discrepancy?.reason, 'tampered_provenance');

    const directIntegrity = verifyComputationEvidenceIntegrity('V = 24 V, R = 4 kΩ.', [structuredComp]);
    assert.equal(directIntegrity.outcome, 'failed');
    assert.equal(directIntegrity.results[0]?.discrepancy?.reason, 'tampered_provenance');

    // Explicit structured mode remains separate for offline API verification when explicitly requested
    const structuredVerify = verifyAssistantCalculationResponse({
      originalMessage: 'Structured input verification',
      answerText: 'The current is 3 mA.',
      computationResults: [structuredComp],
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
      inputOrigin: 'structured_inputs',
    });
    assert.equal(structuredVerify.outcome, 'passed');

    // Orchestrator refuses to deliver a deterministic answer as trustworthy if evidence integrity fails
    const mock = createMockGateway();
    let blockedVerification: VerificationSummary | undefined;
    const blockedRes = await executeOrchestratedTurn(
      { message: 'V = 24 V, R = 4 kΩ. Calculate the current.' },
      {
        gateway: mock.gateway,
        routeCalculation: () => ({
          kind: 'direct_answer',
          results: [structuredComp], // 12 V / 4 kΩ = 3 mA without source spans matching V = 24 V
          answer: 'Result: 3 mA',
        }),
      },
      { onVerification: (v) => (blockedVerification = v) }
    );
    assert.equal(blockedRes.status, 'error');
    assert.equal(blockedRes.completionState, 'unavailable');
    assert.equal(blockedRes.answer, '');
    assert.equal(blockedVerification?.outcome, 'failed');
    assert.equal(mock.getProviderCalls(), 0);
  });

  it('7. preserves inconclusive outcome for mixed resolved + ambiguous claims and guards registry against prototype keys', () => {
    // "I = 3 mA. I = 7." must NOT return unqualified 'passed'
    const prompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain why.';
    const route = routeScientificCalculation(prompt);
    assert.equal(route.kind, 'ai_assisted');
    if (route.kind === 'ai_assisted') {
      const mixedSummary = verifyAssistantCalculationResponse({
        originalMessage: prompt,
        answerText: 'I = 3 mA. I = 7.',
        computationResults: route.results,
        responseStatus: 'success',
        completionState: 'completed',
        streamed: false,
        isSupportedCalculation: true,
      });
      assert.equal(mixedSummary.outcome, 'inconclusive');
      assert.doesNotMatch(JSON.stringify(mixedSummary), /\b(?:CONFIRMED|LIKELY|CANNOT CONFIRM)\b/);
    }

    // Inherited Object.prototype keys must return 'unsupported' cleanly without throwing TypeError
    for (const badId of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
      const res = executeComputation({
        formulaId: badId,
        inputs: { V: { raw: '12 V' }, R: { raw: '4 kΩ' } },
      });
      assert.equal(res.outcome, 'unsupported');
      assert.equal(res.failure?.code, 'UNSUPPORTED_FORMULA');
    }
  });

  it('8. preserves valid zero-provider-call deterministic calculations', async () => {
    const mock = createMockGateway();
    const res = await executeOrchestratedTurn(
      { message: 'A 12 V source is connected across a 4 kΩ resistor. Calculate the current.' },
      { gateway: mock.gateway }
    );
    assert.equal(res.status, 'success');
    assert.equal(res.attempts, 0);
    assert.equal(res.provider, 'ARC Deterministic Computation');
    assert.ok(res.answer.includes('3 mA'));
    assert.equal(mock.getProviderCalls(), 0);
  });

  it('9. applies context applicability guards to AI-assisted and attachment-dependent calculations', async () => {
    // 9a: Supplemental excerpts modify topology on an AI-assisted prompt
    {
      const mock = createMockGateway({
        nonStreamReply: 'The total resistance is 6 kΩ, so the current is 2 mA.',
      });
      let verification: VerificationSummary | undefined;
      const res = await executeOrchestratedTurn(
        {
          message: 'Calculate current through the 4 kΩ resistor in this circuit with a 12 V supply, and explain why.',
          evidence: [
            {
              artifactId: 'doc-series',
              artifactName: 'circuit-notes.pdf',
              excerpt: 'The 4 kΩ resistor is in series with an additional 2 kΩ resistor.',
            },
          ],
        },
        { gateway: mock.gateway },
        { onVerification: (summary) => (verification = summary) }
      );

      assert.equal(res.status, 'success');
      assert.equal(res.attempts, 1);
      assert.equal(mock.getProviderCalls(), 1);
      const msgs = mock.getLastMessages();
      const sys = msgs.find((m) => m.role === 'system')?.content ?? '';
      const usr = msgs.find((m) => m.role === 'user')?.content ?? '';
      assert.doesNotMatch(sys, /<<<BEGIN SERVER CALCULATION EVIDENCE>>>/);
      assert.doesNotMatch(sys, /3 mA/);
      assert.match(usr, /<<<BEGIN UNTRUSTED USER EVIDENCE>>>/);
      assert.match(usr, /additional 2 kΩ resistor/);
      assert.doesNotMatch(res.answer, /3 mA/);
      assert.doesNotMatch(res.answer, /Verification note/i);
      assert.match(res.answer, /2 mA/);
      assert.equal(verification?.outcome, 'out_of_scope');
    }

    // 9b: Conversation history modifies topology on an AI-assisted follow-up prompt
    {
      const mock = createMockGateway({
        nonStreamReply: 'Since the 4 kΩ resistor is in series with 2 kΩ, total resistance is 6 kΩ and current is 2 mA.',
      });
      let verification: VerificationSummary | undefined;
      const res = await executeOrchestratedTurn(
        {
          message: 'Now calculate current through the 4 kΩ resistor with the 12 V supply, and explain why.',
          context: {
            history: [
              {
                role: 'user',
                content: 'Consider a 4 kΩ resistor connected in series with a 2 kΩ resistor.',
              },
            ],
          },
        },
        { gateway: mock.gateway },
        { onVerification: (summary) => (verification = summary) }
      );

      assert.equal(res.status, 'success');
      assert.equal(mock.getProviderCalls(), 1);
      const msgs = mock.getLastMessages();
      const sys = msgs.find((m) => m.role === 'system')?.content ?? '';
      assert.doesNotMatch(sys, /<<<BEGIN SERVER CALCULATION EVIDENCE>>>/);
      assert.doesNotMatch(sys, /3 mA/);
      assert.ok(msgs.some((m) => m.content.includes('series with a 2 kΩ resistor')));
      assert.doesNotMatch(res.answer, /3 mA/);
      assert.doesNotMatch(res.answer, /Verification note/i);
      assert.match(res.answer, /2 mA/);
      assert.equal(verification?.outcome, 'out_of_scope');
    }

    // 9c: Attachment reference without extracted evidence on an AI-assisted prompt
    {
      const mock = createMockGateway({
        nonStreamReply: 'From the attached circuit configuration, the current is 2 mA.',
      });
      let verification: VerificationSummary | undefined;
      const res = await executeOrchestratedTurn(
        {
          message: 'Calculate current through the 4 kΩ resistor in the attached circuit with a 12 V supply, and explain why.',
          attachments: [{ id: 'att-1', name: 'schematic.png', type: 'image' }],
        },
        { gateway: mock.gateway },
        { onVerification: (summary) => (verification = summary) }
      );

      assert.equal(res.status, 'success');
      assert.equal(mock.getProviderCalls(), 1);
      const sys = mock.getLastMessages()?.find((m) => m.role === 'system')?.content ?? '';
      assert.doesNotMatch(sys, /<<<BEGIN SERVER CALCULATION EVIDENCE>>>/);
      assert.doesNotMatch(sys, /3 mA/);
      assert.doesNotMatch(res.answer, /3 mA/);
      assert.doesNotMatch(res.answer, /Verification note/i);
      assert.equal(verification?.outcome, 'out_of_scope');
    }

    // 9d: Attachment reference without extracted evidence on a direct calculation prompt
    {
      const mock = createMockGateway({
        nonStreamReply: 'Based on the attached schematic, the resistor current is 2 mA.',
      });
      let verification: VerificationSummary | undefined;
      const res = await executeOrchestratedTurn(
        {
          message: 'Calculate current through the 4 kΩ resistor in the attached circuit with a 12 V supply.',
          attachments: [{ id: 'att-2', name: 'divider.png', type: 'image' }],
        },
        { gateway: mock.gateway },
        { onVerification: (summary) => (verification = summary) }
      );

      assert.equal(res.status, 'success');
      assert.equal(mock.getProviderCalls(), 1);
      const sys = mock.getLastMessages()?.find((m) => m.role === 'system')?.content ?? '';
      assert.doesNotMatch(sys, /<<<BEGIN SERVER CALCULATION EVIDENCE>>>/);
      assert.doesNotMatch(sys, /3 mA/);
      assert.doesNotMatch(res.answer, /3 mA/);
      assert.equal(verification?.outcome, 'out_of_scope');
    }
  });

  it('10. conservatively defers open-switch and open-circuit conditions instead of computing closed-loop Ohm current', async () => {
    const prompts = [
      'Calculate current in a 12 V circuit with a 4 kΩ resistor and an open switch.',
      'Calculate current through a 4 kΩ resistor in an open circuit with a 12 V source.',
      'If the switch is open in a 12 V circuit with a 4 kΩ resistor, calculate the current.',
    ];

    for (const prompt of prompts) {
      const route = routeScientificCalculation(prompt);
      assert.equal(route.kind, 'none', `Expected route.kind === 'none' for: ${prompt}`);
      if (route.kind === 'none') {
        assert.equal(route.reason, 'unsupported_engineering_problem');
      }
    }

    const mock = createMockGateway({
      nonStreamReply: 'Because the switch is open, no closed path exists and the steady-state current is 0 A.',
    });
    let verification: VerificationSummary | undefined;
    const res = await executeOrchestratedTurn(
      { message: prompts[0]! },
      { gateway: mock.gateway },
      { onVerification: (summary) => (verification = summary) }
    );
    assert.equal(res.status, 'success');
    assert.equal(mock.getProviderCalls(), 1);
    assert.doesNotMatch(res.answer, /3 mA/);
    assert.doesNotMatch(res.answer, /Verification note/i);
    assert.match(res.answer, /0 A/);
    assert.equal(verification?.outcome, 'out_of_scope');
  });

  it('11. defers unsupported multiplicity consistently across wordings while preserving supported 2-resistor wording', () => {
    const unsupportedPrompts = [
      'Calculate equivalent resistance of five 2 kΩ parallel resistors.',
      'Calculate equivalent resistance of five 2 kΩ resistors in parallel.',
      'Calculate equivalent resistance of five 2 kΩ series resistors.',
    ];

    for (const prompt of unsupportedPrompts) {
      const extracted = extractNaturalLanguageInputs(prompt);
      assert.equal(extracted.hasUnsupportedMultiplicity, true, `Expected hasUnsupportedMultiplicity for: ${prompt}`);

      const route = routeScientificCalculation(prompt);
      assert.equal(route.kind, 'none', `Expected route.kind === 'none' for: ${prompt}`);
      if (route.kind === 'none') {
        assert.equal(route.reason, 'unsupported_engineering_problem');
      }
    }

    const supported = routeScientificCalculation(
      'Calculate equivalent resistance of two 2 kΩ parallel resistors.'
    );
    assert.equal(supported.kind, 'direct_answer');
    if (supported.kind === 'direct_answer') {
      assert.match(supported.answer, /1 kΩ/);
    }
  });
});
