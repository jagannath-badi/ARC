import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { it } from 'node:test';
import chatHandler from '../api/chat.js';
import { executeComputation } from '../api/_lib/computation/engine.js';
import { extractNaturalLanguageInputs } from '../api/_lib/computation/nlExtractor.js';
import { routeScientificCalculation } from '../api/_lib/computation/router.js';
import { parseQuantity } from '../api/_lib/computation/units.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';
import { clearRateLimitStateForTests } from '../api/_lib/security/rateLimit.js';
import { verifyComputationEvidenceIntegrity } from '../api/_lib/verification/verifier.js';
import type { ArcAssistantResponse } from '../shared/contracts.js';
import { evaluateInteractiveCalculator } from '../shared/scientificVisuals.js';
import type { EngineeringCalculatorPayload, ScientificChartPayload } from '../shared/visualContracts.js';

const currentPrompt = (voltage: string, resistance = '2 kΩ') =>
  `Calculate the current through a ${resistance} resistor with ${voltage} across it.`;
const acousticTranscript = 'Calculate the current through a 2K ohm resistor connected across a 12 Volt DC supply.';

function assertDirectResult(message: string, expected: string) {
  const route = routeScientificCalculation(message);
  assert.equal(route.kind, 'direct_answer');
  assert.equal(route.results[0]?.formattedResult, expected);
  assert.equal(verifyComputationEvidenceIntegrity(message, route.results).outcome, 'passed');
}

const successfulInputs = [
  ['12 V', '2K ohm', 12, 2000, '6 mA'],
  ['12 Volt', '2 kΩ', 12, 2000, '6 mA'],
  ['12 volts', '2 Ohm', 12, 2, '6 A'],
  ['12 volts', '2 ohms', 12, 2, '6 A'],
  ['12 V', '2 kilo ohms', 12, 2000, '6 mA'],
  ['12 V', '2 kilo-ohms', 12, 2000, '6 mA'],
  ['12 V', '2 kilohms', 12, 2000, '6 mA'],
  ['12-Volt', '2 k ohm', 12, 2000, '6 mA'],
  ['12V', '2 m-ohm', 12, 0.002, '6 kA'],
  ['12V', '2 mΩ', 12, 0.002, '6 kA'],
  ['12V', '2 MΩ', 12, 2e6, '6 µA'],
  ['negative 12.5 volts', '2 kΩ', -12.5, 2000, '-6.25 mA'],
  ['minus 12 V', '2 kΩ', -12, 2000, '-6 mA'],
  ['−12 V', '2 kΩ', -12, 2000, '-6 mA'],
  ['–12 V', '2 kΩ', -12, 2000, '-6 mA'],
  ['-12.5 V', '2 kΩ', -12.5, 2000, '-6.25 mA'],
  ['12 point 5 volts', '2 kΩ', 12.5, 2000, '6.25 mA'],
  ['minus 12 point 05 volts', '2 kΩ', -12.05, 2000, '-6.025 mA'],
  ['positive 12 point 50 volts', '2 kΩ', 12.5, 2000, '6.25 mA'],
  ['plus .5 V', '2 kΩ', 0.5, 2000, '250 µA'],
  ['+0.5V', '2 kΩ', 0.5, 2000, '250 µA'],
  ['−1.25e+1 V', '2 kΩ', -12.5, 2000, '-6.25 mA'],
  ['1.25e−2 V', '2 kΩ', 0.0125, 2000, '6.25 µA'],
  ['12 V', '21K Ohm', 12, 21000, '571.429 µA'],
] as const;

for (const [voltage, resistance, volts, ohms, answer] of successfulInputs) {
  it(`preserves and computes ${voltage} across ${resistance}`, () => {
    const message = currentPrompt(voltage, resistance);
    const extracted = extractNaturalLanguageInputs(message);
    assert.equal(extracted.quantities.length, 2);
    for (const [raw, expected] of [[voltage, volts], [resistance, ohms]] as const) {
      const parsed = parseQuantity(raw);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.quantity.siValue, expected);
      assert.equal(parsed.quantity.provenance.rawInput, raw);
      const entry = extracted.quantities.find((q) => q.rawMatch === raw);
      assert.ok(entry);
      assert.equal(entry.repeatCount, 1);
      assert.equal(entry.quantity.siValue, expected);
      assert.equal(message.slice(entry.span.start, entry.span.end), raw);
      assert.deepEqual(entry.quantity.provenance.sourceSpan, entry.span);
      assert.equal(entry.quantity.provenance.rawInput, raw);
    }
    assertDirectResult(message, answer);
  });
}

it('computes 6 mA from the exact Edge acoustic transcript', () => {
  const { quantities } = extractNaturalLanguageInputs(acousticTranscript);
  assert.deepEqual(quantities.map(({ rawMatch, quantity }) => [rawMatch, quantity.siValue]), [
    ['2K ohm', 2000], ['12 Volt', 12],
  ]);
  assertDirectResult(acousticTranscript, '6 mA');
});

const ambiguousVoltages = [
  'one hundred 5 volts',
  'one hundred and 5 volts',
  'one hundred, 5 volts',
  'two one 5 V',
  '12 point five volts',
  '12 point five 6 volts',
  '12 point 5 6 volts',
  'negative minus 12 V',
  'minus -12 V',
  'minus: 12 V',
  '--12 V',
  '±12 V',
  '∓12 V',
  '12 5 volts',
  '1/2 V',
  '1,200 V',
  '1 × 10^3 V',
  '1e- 5 V',
  'twelve volts',
  '1e999 V',
] as const;

const localizedAmbiguousVoltages = [
  ['negative (12 V)', '12 V'],
  ['− (12 V)', '12 V'],
  ['1e--3 V', '-3 V'],
  ['1.2 times 10 to the power of 3 V', '3 V'],
  ['one hundred & 5 volts', '5 volts'],
] as const;

const poweredAndRateVoltages = [
  ['12 volts per second', '12 volts'],
  ['12 V^2', '12 V'],
  ['12 volts squared', '12 volts'],
  ['12 V per millisecond', '12 V'],
  ['12 V²', '12 V'],
] as const;

for (const raw of ambiguousVoltages) {
  it(`clarifies ${raw} without using a fragment or a competing valid voltage`, () => {
    for (const voltage of [raw, `${raw} and 12 V`]) {
      const message = currentPrompt(voltage);
      const extracted = extractNaturalLanguageInputs(message);
      assert.deepEqual(extracted.quantities.map((q) => q.rawMatch), voltage === raw ? ['2 kΩ'] : ['2 kΩ', '12 V']);
      assert.equal(parseQuantity(raw).ok, false);
      const route = routeScientificCalculation(message);
      assert.equal(route.kind, 'clarification');
      assert.ok(route.message.includes(raw));
    }
  });
}

for (const [raw] of [...localizedAmbiguousVoltages, ...poweredAndRateVoltages]) {
  it(`preserves the complete rejected expression ${raw}`, () => {
    assert.equal(parseQuantity(raw).ok, false);
    for (const voltage of [raw, `${raw} and 12 V`]) {
      const message = currentPrompt(voltage);
      const extraction = extractNaturalLanguageInputs(message);
      assert.deepEqual(extraction.quantities.map((q) => q.rawMatch), voltage === raw ? ['2 kΩ'] : ['2 kΩ', '12 V']);
      const issue = extraction.quantityIssues[0];
      assert.equal(issue?.raw, raw);
      assert.equal(message.slice(issue.span.start, issue.span.end), raw);
      const route = routeScientificCalculation(message);
      assert.equal(route.kind, 'clarification');
      assert.match(route.message, /explicit unit|rate|power/i);
    }
  });
}

it('preserves ordinary parenthetical voltages and wording about individual resistors', () => {
  assertDirectResult(currentPrompt('(12 V)'), '6 mA');
  assertDirectResult(currentPrompt('12 V per resistor'), '6 mA');
  assert.equal(routeScientificCalculation(currentPrompt('12–15 V')).kind, 'none');
});

it('keeps the literal resistance and requires component count and topology where applicable', () => {
  const message = 'Calculate the equivalent resistance of 21K Ohm resistors.';
  const extracted = extractNaturalLanguageInputs(message);
  assert.equal(extracted.quantities[0]?.quantity.siValue, 21000);
  assert.equal(extracted.quantities[0]?.repeatCount, 1);
  const route = routeScientificCalculation(message);
  assert.equal(route.kind, 'clarification');
  assert.match(route.message, /two resistance values|count/i);
  assertDirectResult('Calculate the parallel equivalent resistance of two 1 kΩ resistors.', '500 Ω');
  assert.equal(routeScientificCalculation('Calculate equivalent resistance of 1 kΩ and 21K Ohm resistors.').kind, 'clarification');
  const current = routeScientificCalculation('Calculate the current through 21K Ohm resistors across a 12 V supply.');
  assert.equal(current.kind, 'clarification');
  assert.match(current.message, /count.*series or in parallel/i);
});

it('retains domain, dimension and unsupported unit or representation checks', () => {
  for (const resistance of ['−2 kΩ', 'minus 2 kilo-ohms', '0 Ω']) {
    const route = routeScientificCalculation(currentPrompt('12 V', resistance));
    assert.equal(route.kind, 'clarification');
    assert.equal(route.reason, 'inapplicable_domain');
  }
  for (const voltage of ['12 V RMS', '12 V Peak-to-Peak', '12 °C', '12 V/s', '12 dBm', '12 to 15 volts']) {
    assert.equal(parseQuantity(voltage).ok, false);
    assert.equal(routeScientificCalculation(currentPrompt(voltage)).kind, 'none');
  }
  for (const raw of ['2 KΩ', '2 KHz', '2 K volts', '2 K']) {
    assert.equal(parseQuantity(raw).ok, false);
  }
  const mismatch = routeScientificCalculation('Calculate current for V = 12 Ohm and R = 2 kilo-ohms.');
  assert.equal(mismatch.kind, 'clarification');
  assert.equal(mismatch.reason, 'label_dimension_mismatch');
});

const misleadingSpans = [
  ['negative 12.5 volts', '12.5 volts'],
  ['minus 12 V', '12 V'],
  ['−12 V', '12 V'],
  ['12 point 5 volts', '5 volts'],
  ['one hundred 5 volts', '5 volts'],
  ['one hundred and 5 volts', '5 volts'],
  ['1/2 V', '2 V'],
  ['1,200 V', '200 V'],
  ['112 V', '12 V'],
  ['1e3 V', '3 V'],
  ['12 V RMS', '12 V'],
  ['12 V (RMS)', '12 V'],
  ['12 V/s', '12 V'],
  ['12 volts', '12 volt'],
  ['–12 V', '12 V'],
  ...localizedAmbiguousVoltages,
  ...poweredAndRateVoltages,
] as const;

for (const [raw, clipped] of misleadingSpans) {
  it(`rejects forged provenance ${clipped} within ${raw}`, () => {
    const message = currentPrompt(raw);
    const start = message.indexOf(raw) + raw.indexOf(clipped);
    const inputs = {
      V: { raw: clipped, provenance: { kind: 'user_input', sourceSpan: { start, end: start + clipped.length } } },
      R: { raw: '2 kΩ', provenance: { kind: 'user_input', sourceSpan: { start: message.indexOf('2 kΩ'), end: message.indexOf('2 kΩ') + 4 } } },
    } as const;
    const request = { formulaId: 'elec_ohms_law_current', inputs };
    const forged = executeComputation(request);
    assert.equal(forged.outcome, 'success');
    const verification = verifyComputationEvidenceIntegrity(message, [forged]);
    assert.equal(verification.outcome, 'failed');
    assert.equal(verification.results[0]?.discrepancy?.reason, 'tampered_provenance');
    assert.equal(executeComputation({ ...request, sourceText: message }).failure?.code, 'INVALID_PROVENANCE');
  });
}

async function withLocalChat(run: (send: (message: string, stream: boolean) => Promise<ArcAssistantResponse>) => Promise<void>) {
  let calls = 0;
  const unexpectedCall = () => {
    calls += 1;
    throw new Error('Unexpected mock provider call');
  };
  const gateway: TextProviderGateway = { getCapabilities: () => [], executeText: unexpectedCall, executeVision: unexpectedCall };
  const server = createServer((req, res) => { void chatHandler(req, res, { localWorkspace: true, gateway }); });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    clearRateLimitStateForTests();
    await run(async (message, stream) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/chat${stream ? '/stream' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(stream ? { Accept: 'text/event-stream' } : {}) },
        body: JSON.stringify({ model: 'auto', message, stream }),
      });
      assert.equal(response.status, 200);
      let result: ArcAssistantResponse;
      if (stream) {
        assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
        const frames = (await response.text()).trim().split('\n\n');
        assert.equal(frames.filter((frame) => frame.startsWith('event: done\n')).length, 1);
        assert.ok(frames.some((frame) => frame.startsWith('event: chunk\n')));
        assert.ok(frames.every((frame) => !frame.startsWith('event: error\n')));
        result = JSON.parse(frames.at(-1)!.split('\ndata: ')[1]!).response;
      } else {
        result = await response.json() as ArcAssistantResponse;
      }
      assert.equal(result.status, 'success');
      assert.equal(result.completionState, 'completed');
      assert.equal(result.provider, 'ARC Deterministic Computation');
      assert.equal(result.attempts, 0);
      return result;
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.equal(calls, 0);
  }
}

it('returns verified deterministic results and clarifications over production JSON and SSE with zero provider calls', async () => {
  await withLocalChat(async (send) => {
    const visualPrompt = 'Calculate the cutoff frequency of an RC low-pass filter with R = 2 kilo-ohms and C = 100 nano-farads. Show the circuit diagram, frequency response graph, and an interactive calculator.';
    const controls = [
      [acousticTranscript, /6 mA/],
      [currentPrompt('12 V', '2K ohm'), /6 mA/],
      [currentPrompt('12 Volt'), /6 mA/],
      [currentPrompt('12 V', '2 kilo-ohms'), /6 mA/],
      [currentPrompt('negative 12.5 volts'), /-6\.25 mA/],
      [currentPrompt('minus 12 V'), /-6 mA/],
      [currentPrompt('−12 V'), /-6 mA/],
      [currentPrompt('12 point 5 volts'), /6\.25 mA/],
      [currentPrompt('one hundred 5 volts and 12 V'), /one hundred 5 volts/],
      ['Calculate the equivalent resistance of 21K Ohm resistors.', /two resistance values|count/i],
      [visualPrompt, /795\.775 Hz/],
    ] as const;
    for (const stream of [false, true]) {
      clearRateLimitStateForTests();
      for (const [message, expected] of controls) {
        const result = await send(message, stream);
        assert.match(result.answer, expected);
        if (message === visualPrompt) {
          assert.deepEqual(result.blocks?.map(({ category }) => category), ['circuit_diagram', 'scientific_chart', 'engineering_calculator']);
          const chart = result.blocks?.[1]?.payload as unknown as ScientificChartPayload;
          const calculator = result.blocks?.[2]?.payload as unknown as EngineeringCalculatorPayload;
          assert.deepEqual(calculator.initialInputs, { R: '2 kΩ', C: '100 nF' });
          const evaluated = evaluateInteractiveCalculator(calculator.formulaId, calculator.initialInputs);
          assert.equal(evaluated.ok, true);
          assert.equal(Number(evaluated.siValue.toPrecision(4)), chart.annotations?.[0]?.x);
        }
      }
    }
  });
});

for (const [raw] of [...localizedAmbiguousVoltages, ...poweredAndRateVoltages]) {
  it(`returns a deterministic clarification for ${raw} over JSON and SSE`, async () => {
    await withLocalChat(async (send) => {
      for (const stream of [false, true]) {
        const result = await send(currentPrompt(raw), stream);
        assert.ok(result.answer.includes(raw));
        assert.match(result.answer, /explicit unit|rate|power/i);
        assert.doesNotMatch(result.answer, /\bmA\b/);
        assert.equal(result.blocks?.length ?? 0, 0);
      }
    });
  });
}

it('returns the correctly signed current for –12 V over JSON and SSE', async () => {
  await withLocalChat(async (send) => {
    for (const stream of [false, true]) {
      assert.match((await send(currentPrompt('–12 V'), stream)).answer, /-6 mA/);
    }
  });
});

for (const [topology, resistors, canonicalResistors, siValue, answer] of [
  ['parallel', 'two 1 kilo-ohm resistors', '1 kΩ, 1 kΩ', 500, '500 Ω'],
  ['series', 'a 1 kilo-ohm resistor and a 2 kilo-ohm resistor', '1 kΩ, 2 kΩ', 3000, '3 kΩ'],
] as const) {
  it(`seeds the production ${topology} calculator with evaluable canonical resistor values`, async () => {
    const message = `Calculate the ${topology} equivalent resistance of ${resistors}. Show an interactive calculator.`;
    await withLocalChat(async (send) => {
      for (const stream of [false, true]) {
        const result = await send(message, stream);
        assert.ok(result.answer.includes(answer));
        const block = result.blocks?.find(({ category }) => category === 'engineering_calculator');
        assert.ok(block);
        const payload = block.payload as unknown as EngineeringCalculatorPayload;
        assert.equal(payload.formulaId, `elec_${topology}_resistance`);
        const evaluated = evaluateInteractiveCalculator(payload.formulaId, payload.initialInputs);
        assert.equal(evaluated.ok, true, JSON.stringify(payload.initialInputs));
        assert.equal(evaluated.siValue, siValue);
        assert.deepEqual(payload.initialInputs, { resistors: canonicalResistors });
      }
    });
  });
}
