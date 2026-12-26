import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanTextForSpeech, loadVoiceSettings, splitIntoSpeechChunks } from '../src/hooks/useArcVoice.ts';
import { prepareSpeech } from '../src/utils/speechText.ts';

test('speech preserves qualification, comparison chains and magnitude', () => {
  assert.equal(cleanTextForSpeech('This is likely valid.'), 'This is likely valid.');
  assert.match(cleanTextForSpeech('If x < y > z and |H(jω)| = 0.707, check the cutoff.'),
    /x less than y greater than z and magnitude of H of j omega equals 0\.707/);
  assert.match(cleanTextForSpeech('$a \\leq b \\neq c \\ge d$'), /a less than or equal to b is not equal to c greater than or equal to d/);
  assert.match(cleanTextForSpeech('If x &lt; y, check |x + 1|.'), /x less than y.*magnitude of x plus 1, end magnitude/);
});

test('speech preserves signed quantities, decimal and exponent values, and SI case', () => {
  assert.match(cleanTextForSpeech('Apply −2.50 μA and +.25 mV across 1 mΩ, 2 MΩ, and 3 µF.'),
    /minus 2\.50 microamperes and plus 0\.25 millivolts across 1 milliohms, 2 megaohms, and 3 microfarads/);
  assert.match(cleanTextForSpeech('The range is 1.25e-6 A to 2E+3 Hz.'),
    /1\.25 times ten to the power of minus 6, amperes to 2 times ten to the power of plus 3, hertz/);
  assert.match(cleanTextForSpeech('$I = 2 \\times 10^{-3}\\text{ A}$'),
    /I equals 2 times ten to the power of minus 3, amperes/);
  assert.match(cleanTextForSpeech('Apply 2 × 10^-3 A at 3 m/s².'), /2 times ten to the power of minus 3, amperes at 3 meters per second squared/);
  assert.match(cleanTextForSpeech('Use 1.2 × 10⁻³ A or 600 μA.'), /1\.2 times ten to the power of minus 3, amperes or 600 microamperes/);
  assert.match(cleanTextForSpeech('$P = I²R$ at V₀.'), /P equals I to the power of 2 R at V sub 0/);
});

test('R01 distinguishes arithmetic inside and outside magnitude bars', () => {
  assert.equal(cleanTextForSpeech('|x| + 1'), 'magnitude of x, end magnitude, plus 1.');
  assert.equal(cleanTextForSpeech('|H(jω)| - 3'), 'magnitude of H of j omega, end magnitude, minus 3.');
  assert.equal(cleanTextForSpeech('|x|−1'), 'magnitude of x, end magnitude, minus 1.');
  assert.match(cleanTextForSpeech('|x + 1|'), /magnitude of x plus 1, end magnitude/i);
});

test('R02 separates compact subtraction from signed quantities and ranges', () => {
  for (const minus of ['-', '−']) {
    assert.equal(cleanTextForSpeech(`V = 5${minus}2 V`), 'V equals 5 minus 2 volts.');
    assert.equal(cleanTextForSpeech(`V = 5.25${minus}2e-3 V`), 'V equals 5.25 minus 2 times ten to the power of minus 3, volts.');
  }
  assert.equal(cleanTextForSpeech('V = -2.5 V.'), 'V equals minus 2.5 volts.');
  assert.equal(cleanTextForSpeech('Use the 5–10 V range.'), 'Use the 5 dash 10 volts range.');
  assert.equal(cleanTextForSpeech('Use the 5-10 V range.'), 'Use the 5 dash 10 volts range.');
  assert.equal(cleanTextForSpeech('V = 5–10 V.'), 'V equals 5 dash 10 volts.');
});

test('R03 reads bounded slew rate, phasor and magnitude power notation', () => {
  for (const micro of ['μ', 'µ', 'u']) {
    assert.equal(cleanTextForSpeech(`0.5 V/${micro}s`), '0.5 volts per microsecond.');
  }
  assert.equal(cleanTextForSpeech('$0.5 V/μs$'), '0.5 volts per microsecond.');
  assert.equal(cleanTextForSpeech('0.707∠-45°'), '0.707 at an angle of minus 45 degrees.');
  assert.equal(cleanTextForSpeech('$0.707∠−45°$'), '0.707 at an angle of minus 45 degrees.');
  assert.equal(cleanTextForSpeech('0.707∠θ'), 'See the mathematical expression on screen.');
  for (const power of ['^2', '^{2}', '²']) {
    assert.equal(cleanTextForSpeech(`|x|${power} = 4`), 'magnitude of x, end magnitude, to the power of 2 equals 4.');
  }
  assert.equal(cleanTextForSpeech('|x|^{a+b} = 4'), 'See the mathematical expression on screen.');
  assert.equal(cleanTextForSpeech('|x|^(a+b) = 4'), 'See the mathematical expression on screen.');
});

test('speech keeps prose around Markdown, reports skipped content and declines unfamiliar math', () => {
  const source = "## Check RMS\nThe result is **likely**\nvalid. See [the derivation](https://example.test/hidden). [2]\n"
    + '| Part | Value |\n| --- | --- |\n| R | 1 MΩ |\n\n'
    + 'Use `R_1`.\n```ts\nconst hidden = 42;\n```\nThe result uses $\\frac{1}{\\frac{2}{3}}$.';
  const spoken = cleanTextForSpeech(source);
  assert.match(spoken, /Check R M S.*likely valid.*the derivation/);
  assert.match(spoken, /table on screen.*R sub 1.*code on screen.*mathematical expression on screen/i);
  assert.doesNotMatch(spoken, /https:|hidden|\[2\]|\\frac|\*\*/);
  assert.match(cleanTextForSpeech('An ADC uses a MOSFET and reads dB.'), /A D C.*moss-fet.*decibels/);
  assert.match(
    cleanTextForSpeech('Check the LC filter, PLL, LDO, DSP, THD, and RF stage.'),
    /L C filter, P L L, L D O, D S P, T H D, and R F stage/
  );
});

test('speech chunks fit the limit even for unbroken expressions', () => {
  const chunks = splitIntoSpeechChunks(`Keep 0.707. ${'A'.repeat(260)} End.`, 35);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 35));
  assert.match(chunks.join(' '), /0\.707.*long token on screen.*End\./i);
});

test('playback preparation keeps technical phrases intact at chunk boundaries', () => {
  const prefix = 'Check the output. ' + 'word '.repeat(39);
  const chunks = prepareSpeech(prefix + '|H(jω)| = 0.707 and x ≤ −2.125 mΩ.');
  assert.ok(chunks.every(chunk => chunk.length <= 220));
  assert.ok(chunks.some(chunk => chunk.includes('magnitude of H of j omega equals 0.707')));
  assert.ok(chunks.some(chunk => chunk.includes('x less than or equal to minus 2.125 milliohms')));
  assert.match(prepareSpeech('$' + 'x + '.repeat(100) + '2$')[0], /mathematical expression on screen/);
});

test('voice preferences reject malformed fields and retain browser IDs and legacy keys', () => {
  const map = new Map<string, string>();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  } });
  try {
    map.set('arc_voice_settings', '{"voiceId":12,"interactionMode":"bad","speechRate":2e999,"autoSpeak":"true","rogue":1}');
    assert.deepEqual(loadVoiceSettings(), { voiceId: 'auto', interactionMode: 'single', speechRate: 1, pitch: 1, volume: 1, inputLang: '', outputLang: '', autoSpeak: false });
    map.clear();
    map.set('circuitsnap_voice_settings', '{"voiceId":"browser:test voice","interactionMode":"live","speechRate":0.8,"autoSpeak":true}');
    assert.deepEqual(loadVoiceSettings(), { voiceId: 'browser:test voice', interactionMode: 'live', speechRate: 0.8, pitch: 1, volume: 1, inputLang: '', outputLang: '', autoSpeak: true });
    assert.equal(map.has('circuitsnap_voice_settings'), false);
    map.set('arc_voice_settings', '{"voiceId":"af_heart"}');
    assert.equal(loadVoiceSettings().voiceId, 'auto');
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
