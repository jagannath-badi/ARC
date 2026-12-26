import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ArcStreamEvent } from '../shared/contracts.js';
import { executeComputation } from '../api/_lib/computation/engine.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import type { ComputationResult, InputProvenance, ScientificQuantity } from '../api/_lib/computation/types.js';
import { parseQuantity } from '../api/_lib/computation/units.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import { createOpenAiCompatibleAdapter } from '../api/_lib/providers/openaiCompatibleAdapter.js';
import { extractClaimsForComputation } from '../api/_lib/verification/claimExtractor.js';
import type { VerificationSummary } from '../api/_lib/verification/types.js';
import {
  verifyAssistantCalculationResponse,
  verifyComputationEvidenceIntegrity,
} from '../api/_lib/verification/verifier.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(THIS_DIR, '..');

function createMockTextGateway(options: {
  readonly nonStreamReply?: string;
  readonly streamChunks?: readonly string[];
  readonly finishReason?: string;
  readonly httpStatus?: number;
  readonly networkError?: boolean;
}) {
  let providerCalls = 0;
  let lastRequestBody: { messages?: Array<{ role: string; content: string }>; stream?: boolean } = {};

  const config = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'synthetic-phase2c-key',
    ARC_TEXT_BASE_URL: 'https://gateway.example.test/v1',
    ARC_TEXT_MODEL: 'synthetic-phase2c-model',
  });

  const adapter = createOpenAiCompatibleAdapter(config.text, {
    fetchImpl: async (_url, init) => {
      providerCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages?: Array<{ role: string; content: string }>;
        stream?: boolean;
      };
      lastRequestBody = body;

      if (options.networkError) {
        throw new TypeError('Simulated transport disconnection');
      }

      if (options.httpStatus && options.httpStatus >= 400) {
        return new Response(JSON.stringify({ error: { message: 'Simulated upstream error' } }), {
          status: options.httpStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (body.stream) {
        const chunks = options.streamChunks ?? [options.nonStreamReply ?? ''];
        const encoder = new TextEncoder();
        const sseLines = chunks.map(
          (delta) => `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`
        );
        sseLines.push(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: options.finishReason ?? 'stop' }],
            usage: { prompt_tokens: 90, completion_tokens: 45, total_tokens: 135 },
          })}\n\n`
        );
        sseLines.push('data: [DONE]\n\n');

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const line of sseLines) {
              controller.enqueue(encoder.encode(line));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: options.nonStreamReply ?? '' },
              finish_reason: options.finishReason ?? 'stop',
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 45, total_tokens: 135 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  return {
    gateway: createProviderGateway({ config, textAdapters: [adapter] }),
    getProviderCalls: () => providerCalls,
    getLastRequestBody: () => lastRequestBody,
  };
}

function getTrustedComputation(prompt: string): readonly ComputationResult[] {
  const decision = routeScientificCalculation(prompt);
  assert.ok(
    decision.kind === 'direct_answer' || decision.kind === 'ai_assisted',
    `Expected computable route for "${prompt}", got ${decision.kind}`
  );
  return decision.results;
}

describe('ARC Phase 2C — Independent Scientific Verification', () => {
  it('passes valid, rounded, unit-converted, LaTeX, scientific notation, negated-example, and hypothetical answers', () => {
    // 1. Rounded RC cutoff + LaTeX math + intermediate step values
    const rcPrompt =
      'Calculate the RC cutoff frequency for R = 1 kΩ and C = 100 nF, and explain why frequency matters.';
    const rcResults = getTrustedComputation(rcPrompt);

    const rcValidAnswers = [
      'The -3 dB cutoff frequency is **1.59 kHz** (1591.55 Hz).',
      'Using $f_c = \\frac{1}{2\\pi (1\\,\\text{k}\\Omega)(100\\,\\text{nF})} \\approx 1.59\\,\\text{kHz}$, capacitive reactance matches resistance there.',
      'We obtain \\boxed{1.59155\\,\\text{kHz}}, or 1.59155 \\times 10^{3}\\text{ Hz}.',
    ];
    for (const answerText of rcValidAnswers) {
      const summary = verifyAssistantCalculationResponse({
        originalMessage: rcPrompt,
        answerText,
        computationResults: rcResults,
        responseStatus: 'success',
        completionState: 'completed',
        streamed: false,
        isSupportedCalculation: true,
      });
      assert.equal(summary.outcome, 'passed', `Expected passed for: ${answerText}`);
      assert.equal(summary.correctionApplied, false);
    }

    // 2. Ohm's law: scientific notation, equivalent base unit, negated wrong claim, hypothetical sensitivity example
    const ohmPrompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain why Ohm’s law holds.';
    const ohmResults = getTrustedComputation(ohmPrompt);

    const ohmValidAnswers = [
      'From $I = \\frac{12\\text{ V}}{4\\text{ k}\\Omega} = 3\\times 10^{-3}\\text{ A}$, the current is **3 mA**.',
      'The current is 3 mA (0.003 A), not 3 A or 15 A.',
      'The current is 3 mA. For example, if R were increased to 8 kΩ, the current would drop to 1.5 mA.',
    ];
    for (const answerText of ohmValidAnswers) {
      const summary = verifyAssistantCalculationResponse({
        originalMessage: ohmPrompt,
        answerText,
        computationResults: ohmResults,
        responseStatus: 'success',
        completionState: 'completed',
        streamed: false,
        isSupportedCalculation: true,
      });
      assert.equal(summary.outcome, 'passed', `Expected passed for: ${answerText}`);
    }

    // 3. Equivalent parallel resistance: echoed input resistors must NOT trigger false failure when result passes
    const parPrompt =
      'Find the equivalent resistance of 1 kΩ and 2 kΩ in parallel and explain why it is smaller.';
    const parResults = getTrustedComputation(parPrompt);
    const parSummary = verifyAssistantCalculationResponse({
      originalMessage: parPrompt,
      answerText:
        'With R1 = 1 kΩ and R2 = 2 kΩ connected across the same nodes, R_eq = (1 kΩ * 2 kΩ) / (1 kΩ + 2 kΩ) = 666.67 Ω.',
      computationResults: parResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(parSummary.outcome, 'passed');

    // 4. Signed inverting op-amp gain (-10), permitting magnitude |A_v| = 10 alongside Av = -10
    const opampPrompt =
      'Find the voltage gain of an ideal inverting op-amp with Rf = 10 kΩ and Rin = 1 kΩ and explain why phase flips.';
    const opampResults = getTrustedComputation(opampPrompt);
    const opampSummary = verifyAssistantCalculationResponse({
      originalMessage: opampPrompt,
      answerText:
        'The magnitude |A_v| = 10, and because feedback drives the inverting node to virtual ground, A_v = -10.',
      computationResults: opampResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(opampSummary.outcome, 'passed');
  });

  it('catches SI prefix/scale errors, sign flips, dimension mismatches, contradictions, and misses cleanly', () => {
    // 1. Scale / prefix mismatch (3 A instead of 3 mA; 15.9155 kHz instead of 1.59155 kHz)
    const ohmPrompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain why Ohm’s law holds.';
    const ohmResults = getTrustedComputation(ohmPrompt);

    const scaleFail = verifyAssistantCalculationResponse({
      originalMessage: ohmPrompt,
      answerText: 'Using I = V / R, the current is 3 A.',
      computationResults: ohmResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(scaleFail.outcome, 'failed');
    assert.equal(scaleFail.results[0]?.discrepancy?.reason, 'scale_mismatch');

    const rcPrompt =
      'Calculate the RC cutoff frequency for R = 1 kΩ and C = 100 nF, and explain why frequency matters.';
    const rcResults = getTrustedComputation(rcPrompt);
    const rcScaleFail = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: 'The cutoff frequency is 15.9155 kHz.',
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(rcScaleFail.outcome, 'failed');
    assert.equal(rcScaleFail.results[0]?.discrepancy?.reason, 'scale_mismatch');

    // 2. Dimensional mismatch (e.g. "I = 6 V" or "current is 6 V")
    const dimFail = verifyAssistantCalculationResponse({
      originalMessage: ohmPrompt,
      answerText: 'The current is I = 6 V across the resistor.',
      computationResults: ohmResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(dimFail.outcome, 'failed');
    assert.equal(dimFail.results[0]?.discrepancy?.reason, 'dimension_mismatch');

    // 3. Sign flip on inverting op-amp (+10 vs -10)
    const opampPrompt =
      'Find the voltage gain of an ideal inverting op-amp with Rf = 10 kΩ and Rin = 1 kΩ and explain why phase flips.';
    const opampResults = getTrustedComputation(opampPrompt);
    const signFail = verifyAssistantCalculationResponse({
      originalMessage: opampPrompt,
      answerText: 'The closed-loop voltage gain is A_v = 10.',
      computationResults: opampResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(signFail.outcome, 'failed');
    assert.equal(signFail.results[0]?.discrepancy?.reason, 'sign_mismatch');

    // 4. Direct resistance scale check (10 mΩ vs 10 MΩ must NEVER collapse or match)
    const resPrompt =
      'Calculate the resistance when 10 V produces 1 µA and explain why resistance is large.';
    const resResults = getTrustedComputation(resPrompt); // Expected: 10 MΩ
    const milliVsMegaFail = verifyAssistantCalculationResponse({
      originalMessage: resPrompt,
      answerText: 'The resistance is R = 10 mΩ.',
      computationResults: resResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(milliVsMegaFail.outcome, 'failed');
    assert.equal(milliVsMegaFail.results[0]?.discrepancy?.reason, 'scale_mismatch');

    // 5. Wrong echoed input claimed as equivalent resistance ("the equivalent resistance is 2 kΩ" for 2 kΩ || 2 kΩ = 1 kΩ)
    const equalParPrompt =
      'Calculate the parallel equivalent resistance of 2 kΩ and 2 kΩ and explain why it halves.';
    const equalParResults = getTrustedComputation(equalParPrompt);
    const wrongEchoedResult = verifyAssistantCalculationResponse({
      originalMessage: equalParPrompt,
      answerText: 'With two 2 kΩ resistors in parallel, the equivalent resistance is 2 kΩ.',
      computationResults: equalParResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(wrongEchoedResult.outcome, 'failed');

    // 6. Contradictory claims within one answer
    const contradiction = verifyAssistantCalculationResponse({
      originalMessage: ohmPrompt,
      answerText: 'First we get current = 3 mA. Summary: therefore I = 5 mA.',
      computationResults: ohmResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(contradiction.outcome, 'failed');
    assert.equal(contradiction.results[0]?.discrepancy?.reason, 'conflicting_claims');

    // 7. Missing or incomplete (unitless) claims => inconclusive, NEVER passed
    const missingClaim = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: 'Higher frequencies experience lower capacitive reactance, increasing attenuation.',
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(missingClaim.outcome, 'inconclusive');

    const unitlessClaim = verifyAssistantCalculationResponse({
      originalMessage: ohmPrompt,
      answerText: 'From the calculation, I = 3.',
      computationResults: ohmResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(unitlessClaim.outcome, 'inconclusive');

    // 8. Near-zero and femto-scale distinction: 0 s vs 1 ps, 0.1 fF vs 0.9 fF via synthetic RC/quantity checks
    const zeroCurrentPrompt =
      'A 0 V source is connected across a 4 kΩ resistor. Calculate the current and explain why it is zero.';
    const zeroCurrentRes = getTrustedComputation(zeroCurrentPrompt);
    const zeroMismatch = verifyAssistantCalculationResponse({
      originalMessage: zeroCurrentPrompt,
      answerText: 'The current is I = 1 pA due to tiny leakage.',
      computationResults: zeroCurrentRes,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(zeroMismatch.outcome, 'failed');

    const femtoPrompt =
      'Calculate the resistance when 0.1 mV produces 1 fA? Wait, compute RC time constant for R = 1 Ω and C = 0.1 fF and explain.';
    const femtoCleanPrompt = 'Calculate the RC time constant for R = 1 Ω and C = 0.1 fF and explain why.';
    const femtoResults = getTrustedComputation(femtoCleanPrompt);
    assert.ok(femtoPrompt.length > 0);
    const femtoFail = verifyAssistantCalculationResponse({
      originalMessage: femtoCleanPrompt,
      answerText: 'The time constant is τ = 0.9 fs.',
      computationResults: femtoResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(femtoFail.outcome, 'failed');
  });

  it('rejects tampered provenance, forged sourceSpan, AI-derived evidence, and fabricated computation results', () => {
    const msg = 'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain why.';
    const route = routeScientificCalculation(msg);
    assert.equal(route.kind, 'ai_assisted');
    if (route.kind !== 'ai_assisted') return;

    const validRes = route.results[0]!;

    // 1. Mismatched sourceSpan fails BOTH engine and independent verifier
    const validR = parseQuantity('4 kΩ', {
      kind: 'user_input',
      sourceLabel: 'user_message',
      rawInput: '4 kΩ',
      sourceSpan: { start: 0, end: 4 }, // points to "A 12" in msg, NOT "4 kΩ"
    });
    assert.equal(validR.ok, true);
    if (validR.ok) {
      const engineRes = executeComputation({
        formulaId: 'elec_ohms_law_current',
        inputs: { V: { raw: '12 V' }, R: validR.quantity },
        sourceText: msg,
      });
      assert.equal(engineRes.outcome, 'invalid');
      assert.equal(engineRes.failure?.code, 'INVALID_PROVENANCE');
    }

    // 2. Forged ComputationResult (changing result to 99 A even if AI parrots 99 A) is rejected
    const forgedResult: ComputationResult = {
      ...validRes,
      formattedResult: '99 A',
      result: {
        ...validRes.result!,
        value: 99,
        unit: 'A',
        prefix: '',
        siValue: 99,
      },
    };
    const forgedVerify = verifyAssistantCalculationResponse({
      originalMessage: msg,
      answerText: 'The current is 99 A.',
      computationResults: [forgedResult],
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(forgedVerify.outcome, 'failed');
    assert.equal(forgedVerify.results[0]?.discrepancy?.reason, 'untrusted_evidence');

    // 3. AI-inferred input provenance rejected
    const aiProvenance = { kind: 'ai_inferred' } as unknown as InputProvenance;
    const tamperedInputRes: ComputationResult = {
      ...validRes,
      inputs: {
        ...(validRes.inputs as Record<string, ScientificQuantity>),
        R: {
          ...(validRes.inputs.R as ScientificQuantity),
          provenance: aiProvenance,
        },
      },
    };
    const integrityCheck = verifyComputationEvidenceIntegrity(msg, [tamperedInputRes]);
    assert.equal(integrityCheck.outcome, 'failed');
    assert.equal(integrityCheck.results[0]?.discrepancy?.reason, 'tampered_provenance');
  });

  it('corrects non-streaming discrepancies cleanly and preserves verbatim streamed text with post-stream correction notice (0 extra LLM calls)', async () => {
    const ohmPrompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain physically why increasing resistance lowers current.';

    // 1. Non-streaming discrepancy -> preserves original text and delivers natural correction notice (0 extra LLM calls)
    const nonStreamBad = createMockTextGateway({
      nonStreamReply:
        'For a 12 V source across a 4 kΩ resistor, the current is 3 A. Higher resistance impedes charge flow.',
    });
    let capturedVerification: VerificationSummary | undefined;
    const correctedRes = await executeOrchestratedTurn(
      { message: ohmPrompt, stream: false },
      { gateway: nonStreamBad.gateway },
      { onVerification: (v) => (capturedVerification = v) }
    );
    assert.equal(correctedRes.status, 'success');
    assert.equal(correctedRes.completionState, 'completed');
    assert.equal(correctedRes.attempts, 1);
    assert.equal(nonStreamBad.getProviderCalls(), 1);
    assert.equal(capturedVerification?.outcome, 'failed');
    assert.ok(correctedRes.answer.startsWith('For a 12 V source across a 4 kΩ resistor, the current is 3 A.'));
    assert.ok(correctedRes.notices?.some((n) => n.kind === 'correction'));
    assert.match(correctedRes.answer, /> \*\*Correction:\*\*.*V = 12 V.*R = 4 kΩ.*3 mA/s);
    assert.doesNotMatch(correctedRes.answer, /\bCONFIRMED\b|\bLIKELY\b|\bCANNOT CONFIRM\b/);

    // 2. Non-streaming dual-formula partial mismatch (tau right, fc wrong) -> preserves explanation + distinguishes affected value
    const dualPrompt =
      'Calculate the RC time constant and cutoff frequency for R = 1 kΩ and C = 100 nF, and explain physically how C controls both.';
    const nonStreamDualBad = createMockTextGateway({
      nonStreamReply:
        'The RC time constant is $\\tau = 100\\,\\mu\\text{s}$ and the -3 dB cutoff frequency is $\\boxed{15.9\\,\\text{kHz}}$. Larger capacitance slows charging.',
    });
    const dualRes = await executeOrchestratedTurn(
      { message: dualPrompt, stream: false },
      { gateway: nonStreamDualBad.gateway }
    );
    assert.equal(dualRes.status, 'success');
    assert.equal(nonStreamDualBad.getProviderCalls(), 1);
    assert.ok(dualRes.notices?.some((n) => n.kind === 'correction'));
    assert.match(dualRes.answer, /> \*\*Correction:\*\*.*1\.59155 kHz/);
    assert.match(dualRes.answer, /remains 100 µs/);

    // 3. Streaming with discrepancy -> streamed chunks untouched verbatim + correction notice emitted after chunks & included consistently in final response
    const streamChunks = [
      'Using Ohm’s law, ',
      'the current through the 4 kΩ resistor is ',
      '3 A, because resistance restricts electron drift.',
    ];
    const expectedRawStreamed = streamChunks.join('');
    const streamBad = createMockTextGateway({ streamChunks });
    const streamEvents: ArcStreamEvent[] = [];
    let streamVerification: VerificationSummary | undefined;

    const streamedRes = await executeOrchestratedTurn(
      { message: ohmPrompt, stream: true },
      { gateway: streamBad.gateway },
      {
        onEvent: (evt) => streamEvents.push(evt),
        onVerification: (v) => (streamVerification = v),
      }
    );

    assert.equal(streamBad.getProviderCalls(), 1);
    assert.equal(streamedRes.attempts, 1);
    assert.equal(streamVerification?.outcome, 'failed');

    const emittedChunks = streamEvents
      .filter((e): e is Extract<ArcStreamEvent, { type: 'chunk' }> => e.type === 'chunk')
      .map((e) => e.delta)
      .join('');
    assert.equal(emittedChunks, expectedRawStreamed);

    const noticeEvents = streamEvents.filter(
      (e): e is Extract<ArcStreamEvent, { type: 'notice' }> => e.type === 'notice'
    );
    assert.equal(noticeEvents.length, 1);
    assert.equal(noticeEvents[0]!.notice.kind, 'correction');
    assert.match(noticeEvents[0]!.notice.message, /3 mA/);

    const doneEvent = streamEvents.find(
      (e): e is Extract<ArcStreamEvent, { type: 'done' }> => e.type === 'done'
    );
    assert.ok(doneEvent);
    assert.ok(doneEvent.response.answer.startsWith(expectedRawStreamed));
    assert.match(doneEvent.response.answer, /> \*\*Correction:\*\*.*3 mA/);
    assert.equal(doneEvent.response.notices?.[0]?.kind, 'correction');
  });

  it('marks incomplete/truncated/unavailable responses as skipped and non-calculation turns as out_of_scope without confidence markers', async () => {
    const ohmPrompt =
      'A 12 V source is connected across a 4 kΩ resistor. Calculate the current and explain physically why.';

    // 1. Truncated stream (finish_reason: length) -> skipped, NEVER marked passed
    const truncatedGateway = createMockTextGateway({
      streamChunks: ['The current is '],
      finishReason: 'length',
    });
    let truncVerification: VerificationSummary | undefined;
    const truncRes = await executeOrchestratedTurn(
      { message: ohmPrompt, stream: true },
      { gateway: truncatedGateway.gateway },
      { onVerification: (v) => (truncVerification = v) }
    );
    assert.equal(truncRes.completionState, 'truncated');
    assert.equal(truncVerification?.outcome, 'skipped');

    // 2. Empty upstream reply -> unavailable + skipped
    const emptyGateway = createMockTextGateway({ nonStreamReply: '   ' });
    let emptyVerification: VerificationSummary | undefined;
    const emptyRes = await executeOrchestratedTurn(
      { message: ohmPrompt, stream: false },
      { gateway: emptyGateway.gateway },
      { onVerification: (v) => (emptyVerification = v) }
    );
    assert.equal(emptyRes.status, 'error');
    assert.equal(emptyVerification?.outcome, 'skipped');

    // 3. Out-of-scope conceptual question -> out_of_scope, zero confidence classifications
    const conceptualGateway = createMockTextGateway({
      nonStreamReply: 'Passive first-order RC networks roll off at -20 dB/decade above the corner frequency.',
    });
    let scopeVerification: VerificationSummary | undefined;
    const conceptualRes = await executeOrchestratedTurn(
      { message: 'Why do first-order RC filters have a -20 dB/decade roll-off?' },
      { gateway: conceptualGateway.gateway },
      { onVerification: (v) => (scopeVerification = v) }
    );
    assert.equal(conceptualRes.status, 'success');
    assert.equal(scopeVerification?.outcome, 'out_of_scope');
    assert.doesNotMatch(conceptualRes.answer, /\bCONFIRMED\b|\bLIKELY\b|\bCANNOT CONFIRM\b/);
    assert.equal((conceptualRes as unknown as Record<string, unknown>).confidence, undefined);
  });

  it('implements all five Phase 2B targeted boundary improvements and maintains isolation from legacy verification', async () => {
    // (7.1) Direct worked solution includes numerical substitution
    const directRes = routeScientificCalculation('A 12 V source is connected across a 4 kΩ resistor. Calculate the current.');
    assert.equal(directRes.kind, 'direct_answer');
    if (directRes.kind === 'direct_answer') {
      assert.match(directRes.answer, /\*\*Substitution:\*\*\s*I = 12 V \/ 4 kΩ = 3 mA/);
    }

    // (7.2) sourceSpan text mismatch verified against actual original input text
    const badSpanQty = parseQuantity('4 kΩ', {
      kind: 'user_input',
      rawInput: '4 kΩ',
      sourceSpan: { start: 0, end: 4 },
    });
    assert.equal(badSpanQty.ok, true);
    if (badSpanQty.ok) {
      const check = executeComputation({
        formulaId: 'elec_ohms_law_current',
        inputs: { V: { raw: '12 V' }, R: badSpanQty.quantity },
        sourceText: 'Compute current for 12 V across 4 kΩ.',
      });
      assert.equal(check.outcome, 'invalid');
      assert.equal(check.failure?.code, 'INVALID_PROVENANCE');
    }

    // (7.3) Do not infer low-pass or high-pass behavior from RC values alone
    const rcDirect = routeScientificCalculation('Calculate the RC cutoff frequency for R = 1 kΩ and C = 100 nF.');
    assert.equal(rcDirect.kind, 'direct_answer');
    if (rcDirect.kind === 'direct_answer') {
      assert.match(rcDirect.answer, /low-pass vs\. high-pass/i);
      assert.doesNotMatch(rcDirect.answer, /this is a low-pass|attenuates high frequencies by default/i);
    }

    // (7.4) concise depth preference MUST NOT suppress explicitly requested conceptual reasoning
    const conciseWithWhyPrompt =
      'Calculate the current for 12 V across 4 kΩ and explain why higher resistance lowers current.';
    const conciseRoute = routeScientificCalculation(conciseWithWhyPrompt, { depth: 'concise' });
    assert.equal(conciseRoute.kind, 'ai_assisted');

    const conciseGateway = createMockTextGateway({
      nonStreamReply: 'The current is 3 mA because doubling R restricts charge flow proportionally.',
    });
    const conciseTurn = await executeOrchestratedTurn(
      {
        message: conciseWithWhyPrompt,
        preferences: { depth: 'concise', style: 'concise', presentation: 'auto' },
      },
      { gateway: conciseGateway.gateway }
    );
    assert.equal(conciseTurn.status, 'success');
    assert.equal(conciseGateway.getProviderCalls(), 1);
    assert.match(conciseTurn.answer, /3 mA/);

    // (7.5) Ideal 0 Ω parallel branch documents unsupported singular boundary without calling physical result impossible
    const zeroParallel = routeScientificCalculation('Calculate parallel equivalent resistance of 0 Ω and 1 kΩ.');
    assert.equal(zeroParallel.kind, 'clarification');
    if (zeroParallel.kind === 'clarification') {
      assert.equal(zeroParallel.reason, 'inapplicable_domain');
      assert.match(zeroParallel.message, /ideal short circuit giving R_eq = 0 Ω/i);
      assert.doesNotMatch(zeroParallel.message, /impossible/i);
    }

    // Claim extractor & verification files remain completely isolated from legacy modules and confidence classifications
    const verificationDir = path.join(FRONTEND_DIR, 'api', '_lib', 'verification');
    const files = (await fs.readdir(verificationDir)).sort();
    assert.deepEqual(files, ['claimExtractor.ts', 'types.ts', 'verifier.ts']);

    for (const file of files) {
      const content = await fs.readFile(path.join(verificationDir, file), 'utf8');
      assert.doesNotMatch(content, /src\/verification/);
      assert.doesNotMatch(content, /_lib\/provider\.js/);
      assert.doesNotMatch(content, /\b(?:CONFIRMED|LIKELY|CANNOT CONFIRM)\b/);
    }

    // Sanity check on direct claim extractor output for dimensionless vs dimensioned queries
    const extractedCurrent = extractClaimsForComputation(
      'I = 3 mA, not 3 A.',
      routeScientificCalculation('A 12 V source is connected across a 4 kΩ resistor. Calculate the current.')
        .kind === 'direct_answer'
        ? getTrustedComputation('A 12 V source is connected across a 4 kΩ resistor. Calculate the current.')[0]!
        : ({} as ComputationResult)
    );
    assert.equal(extractedCurrent.length, 1);
    assert.equal(extractedCurrent[0]?.quantity.siValue, 0.003);
  });

  it('Stage A: distinguishes scientific roles, comma-grouped values, sweep ranges, tables, and multi-quantity prose', () => {
    // 1. Correct RC cutoff alongside evaluation frequencies, sweep ranges, tables, and comma-formatted Hz
    const rcPrompt =
      'Calculate the -3 dB cutoff frequency of a first-order RC low-pass filter with R = 3.3 kΩ and C = 0.01 μF, and explain its frequency response.';
    const rcResults = getTrustedComputation(rcPrompt);

    const rcWithTableAndSweep = [
      'For $R = 3.3\\,\\text{k}\\Omega$ and $C = 0.01\\,\\mu\\text{F}$, the cutoff frequency is $f_c = 4.82288\\,\\text{kHz}$ ($4,823\\text{ Hz}$, approximately $4.82\\text{ kHz}$).',
      '',
      'Evaluating across a plotting range from 10 Hz to 1 MHz (at 482 Hz in the passband and 48.2 kHz in the stopband):',
      '',
      '| Frequency | $|H(j\\omega)|$ | Gain (dB) | Phase |',
      '| --- | --- | --- | --- |',
      '| 100 Hz | 0.9998 | -0.002 dB | -1.2° |',
      '| 482 Hz | 0.995 | -0.04 dB | -5.7° |',
      '| 4.82 kHz | 0.707 | -3.01 dB | -45° |',
      '| 48.2 kHz | 0.0995 | -20.04 dB | -84.3° |',
    ].join('\n');

    const rcSweepPass = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: rcWithTableAndSweep,
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: true,
      isSupportedCalculation: true,
    });
    assert.equal(rcSweepPass.outcome, 'passed');
    assert.equal(rcSweepPass.correctionApplied, false);

    // 2. Comma-formatted number must never partially extract "823 Hz" from "4,823 Hz"
    const commaExtracted = extractClaimsForComputation('f_c = 4,823 Hz.', rcResults[0]!);
    assert.equal(commaExtracted.length, 1);
    assert.equal(commaExtracted[0]?.quantity.siValue, 4823);

    // 3. Genuinely incorrect cutoff inside a Markdown table must be caught
    const tableFailAnswer = [
      'Summary of filter behavior:',
      '',
      '| Parameter | Value |',
      '| --- | --- |',
      '| Cutoff frequency ($f_c$) | 12.5 kHz |',
      '| Passband test point | 100 Hz |',
    ].join('\n');
    const tableFail = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: tableFailAnswer,
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(tableFail.outcome, 'failed');
    assert.equal(tableFail.correctionApplied, true);
    assert.match(tableFail.correctionNotice?.message ?? '', /12\.5 kHz/);

    // 4. Correct rounded equivalents + genuine wrong target claim deduplicates rounded equivalents in conflict notice
    const mixedConflictAnswer =
      'The cutoff frequency is f_c = 4.82 kHz (4,823 Hz), and later summary incorrectly states f_c = 12 kHz.';
    const mixedConflict = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: mixedConflictAnswer,
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: true,
      isSupportedCalculation: true,
    });
    assert.equal(mixedConflict.outcome, 'failed');
    assert.equal(mixedConflict.results[0]?.discrepancy?.reason, 'conflicting_claims');
    const noticeMsg = mixedConflict.correctionNotice?.message ?? '';
    assert.match(noticeMsg, /4\.82 kHz/);
    assert.match(noticeMsg, /12 kHz/);
    assert.doesNotMatch(noticeMsg, /4823 Hz/);

    // 5. Multiple distinct voltages, currents, resistances, and powers in one answer
    const dividerPrompt =
      'Calculate Vout across R2 in an unloaded voltage divider with Vin = 12 V, R1 = 2 kΩ, and R2 = 4 kΩ, and explain branch values.';
    const dividerResults = getTrustedComputation(dividerPrompt); // Vout = 8 V
    const multiVoltageSameDim = verifyAssistantCalculationResponse({
      originalMessage: dividerPrompt,
      answerText: 'Across R1 the drop is V_R1 = 4 V with V_in = 12 V, while the divider output is V_out = 8 V.',
      computationResults: dividerResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(multiVoltageSameDim.outcome, 'passed');

    const multiQuantitySummary = verifyAssistantCalculationResponse({
      originalMessage: dividerPrompt,
      answerText:
        'Total resistance is R_total = 6 kΩ, branch current is I_1 = 2 mA, drop across R1 is V_R1 = 4 V (P_R1 = 8 mW), and V_out = 8 V (P_R2 = 16 mW).',
      computationResults: dividerResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(multiQuantitySummary.results[0]?.outcome, 'passed');
    assert.equal(multiQuantitySummary.correctionApplied, false);

    const seriesPrompt =
      'Find total series resistance of 2 kΩ and 4 kΩ and explain why it increases.';
    const seriesResults = getTrustedComputation(seriesPrompt); // R_eq = 6 kΩ
    const multiResSummary = verifyAssistantCalculationResponse({
      originalMessage: seriesPrompt,
      answerText: 'With R_1 = 2 kΩ and R_2 = 4 kΩ (12 V total, I = 2 mA, P = 24 mW), R_eq = 6 kΩ.',
      computationResults: seriesResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(multiResSummary.results[0]?.outcome, 'passed');
    assert.equal(multiResSummary.correctionApplied, false);

    // 6. Existing ambiguity and incompatible-dimension safeguards remain active
    const unitlessRes = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: 'Therefore f_c = 4.82.',
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(unitlessRes.outcome, 'inconclusive');

    const dimMismatch = verifyAssistantCalculationResponse({
      originalMessage: rcPrompt,
      answerText: 'The cutoff frequency is f_c = 4.82 V.',
      computationResults: rcResults,
      responseStatus: 'success',
      completionState: 'completed',
      streamed: false,
      isSupportedCalculation: true,
    });
    assert.equal(dimMismatch.outcome, 'failed');
    assert.equal(dimMismatch.results[0]?.discrepancy?.reason, 'dimension_mismatch');
  });
});
