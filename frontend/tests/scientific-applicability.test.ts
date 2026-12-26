import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import chatHandler from '../api/chat.js';
import { executeComputation } from '../api/_lib/computation/engine.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import { selectVisualBlocksForTurn } from '../api/_lib/orchestration/visualSelector.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';
import { verifyComputationEvidenceIntegrity } from '../api/_lib/verification/verifier.js';
import type { ArcAssistantResponse } from '../shared/contracts.js';

const unsupported = [
  'Calculate average power for a sine wave with a peak voltage of 12 V across 4 ohms.',
  'Calculate average power for a sine wave with a peak-to-peak voltage of 12 V across 4 ohms.',
  'Calculate real power for RMS voltage of 12 V and RMS current of 3 A with a phase angle of 60 degrees.',
  'Calculate the differential gain of a differential op-amp with matched resistor ratios, Rf = 10 kohms and Rin = 1 kohm.',
];

test('AC input and output representations cannot become DC answers or calculation evidence', () => {
  for (const signal of [
    'peak current of 2 A', 'peak-to-peak voltage of 8 V', 'RMS voltage of 6 V',
    'V_pp = 6 V', 'Ipk = 40 mA', 'V_rms = 120 mV', '12 V (r.m.s.)', '12 V peak',
    '12 Vpp', 'a sinusoidal voltage of 8 V', 'a 12 V pulse with 25% duty cycle',
    'a voltage amplitude of 3 V', 'a 24 V source at 50 Hz', '12 V sin(ωt)', '12 V p–p', 'a pulsed 8 V supply',
  ]) {
    const message = 'Calculate average power for ' + signal + ' across 8 Ω and explain.';
    assert.equal(routeScientificCalculation(message).kind, 'none', message);
  }
  for (const condition of ['phase shift of 45 degrees', 'current lagging by 30 degrees', 'PF = 0.8', 'PF 0.6', 'cos θ = 0.5']) {
    const message = 'Calculate real power for 10 V and 2 A with ' + condition + '.';
    assert.equal(routeScientificCalculation(message).kind, 'none', message);
  }
  assert.equal(routeScientificCalculation('Find the peak current for 9 V across 3 Ω.').kind, 'none');
});

test('two supplied quantities do not establish an unrequested Ohm’s law target', () => {
  for (const message of ['V = 12 V, I = 3 A.', 'Calculate energy for V = 12 V and I = 3 A over 5 s.', 'I have 12 V across 4 Ω. Calculate energy.']) {
    assert.equal(routeScientificCalculation(message).kind, 'none', message);
  }
  for (const request of ['Calculate I', 'How much current flows', 'How much CURRENT flows']) {
    const route = routeScientificCalculation(request + ' through 2 kΩ at 12 V?');
    assert.equal(route.kind, 'direct_answer');
    assert.equal(route.results[0]?.formattedResult, '6 mA');
  }
});

test('a resistor pair cannot establish the amplifier topology or the requested gain', () => {
  for (const request of [
    'Find the gain', 'Find the gain of a difference amplifier', 'Find gain of a non-inverting op-amp',
    'Calculate the input resistance of an inverting amplifier', 'Find output voltage of an inverting op-amp',
    'Find the noise gain of an inverting amplifier', 'Find gain of an inverting summing amplifier',
    'Find gain at the inverting input of a differential amplifier',
    'Find gain in dB of an inverting amplifier', 'Find the gain magnitude of an inverting amplifier',
    'Calculate input resistance for an inverting op-amp given a gain of -5',
  ]) {
    const message = request + ' with Rf = 30 kΩ and Rin = 5 kΩ.';
    assert.equal(routeScientificCalculation(message).kind, 'none', message);
  }
  const ambiguous = routeScientificCalculation('Find the gain of an inverting amplifier with 1 kΩ and 4 kΩ.');
  assert.equal(ambiguous.kind, 'clarification');
  assert.equal(ambiguous.reason, 'ambiguous_topology');
});

test('raw inputs cannot bypass signal applicability when the original source is available', () => {
  for (const sourceText of ['Calculate power with 12 V peak across 4 Ω.', 'Calculate power with 12 V at 50 Hz across 4 Ω.']) {
    const result = executeComputation({
      formulaId: 'elec_power_resistive_vr', sourceText,
      inputs: { V: { raw: '12 V' }, R: { raw: '4 Ω' } },
    });
    assert.notEqual(result.outcome, 'success');
    assert.equal(result.result, undefined);
  }
});

test('a non-inverting schematic request cannot select the canonical inverting circuit', () => {
  const diagrams = (topology: string) => selectVisualBlocksForTurn({
    message: 'Draw the schematic of an ' + topology + ' op-amp.',
    intent: 'concept_or_theory', presentation: 'auto', depth: 'auto',
  }).filter(block => block.category === 'circuit_diagram');
  assert.equal(diagrams('inverting').length, 1);
  assert.equal(diagrams('non-inverting').length, 0);
});

test('unchanged numeric spans cannot validate a result under incompatible scientific assumptions', () => {
  for (const [source, qualifier] of [
    ['Find power with 12 V across 4 Ω.', 'The voltage is peak-to-peak.'],
    ['Find the gain of an inverting amplifier with Rin = 2 kΩ and Rf = 8 kΩ.', 'It is a differential amplifier.'],
  ] as const) {
    const route = routeScientificCalculation(source);
    assert.equal(route.kind, 'direct_answer');
    assert.equal(verifyComputationEvidenceIntegrity(source, route.results).outcome, 'passed');
    assert.equal(verifyComputationEvidenceIntegrity(source + ' ' + qualifier, route.results).outcome, 'failed');
  }
});

test('chat defers unsupported assumptions once and preserves offline power and inverting gain', async t => {
  const prompts: string[] = [];
  const gateway: TextProviderGateway = {
    getCapabilities: () => [],
    async executeText(request) {
      prompts.push(request.systemPrompt);
      return { status: 'success', answer: 'Mock text response.', completionState: 'completed',
        provider: 'Mock', modelId: 'mock', attempts: 1, fallbackUsed: false };
    },
    executeVision: () => assert.fail('Unexpected vision call'),
  };
  const server = createServer((req, res) => { void chatHandler(req, res, { localWorkspace: true, gateway }); });
  t.after(() => { server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const post = async (message: string) => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, model: 'auto', stream: false }),
    });
    assert.equal(response.status, 200);
    return await response.json() as ArcAssistantResponse;
  };
  for (const [message, expected] of [
    ['Calculate power for 12 V DC across 4 Ω.', '36 W'],
    ['Find power with 20 mA through a 5 kΩ resistor.', '2 W'],
    ['Find the voltage gain of an ideal inverting op-amp with Rf = 10 kΩ and Rin = 1 kΩ.', '-10'],
  ] as const) {
    const result = await post(message);
    assert.equal(result.attempts, 0);
    assert.ok(result.answer.includes(expected), message);
  }
  assert.equal(prompts.length, 0);
  for (const [i, message] of unsupported.entries()) {
    const result = await post(message);
    assert.equal(result.answer, 'Mock text response.', message);
    assert.equal(result.attempts, 1);
    assert.equal(prompts.length, i + 1);
    assert.doesNotMatch(prompts[i]!, /BEGIN SERVER CALCULATION EVIDENCE/);
  }
});
