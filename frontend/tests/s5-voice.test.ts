import assert from 'node:assert/strict';
import { it } from 'node:test';
import { cleanTextForSpeech, splitIntoSpeechChunks, stripWakeWord } from '../src/hooks/useArcVoice.ts';

it('keeps technical words that start with ARC and removes a spoken wake phrase', () => {
  assert.equal(stripWakeWord('Architecture of an ADC'), 'Architecture of an ADC');
  assert.equal(stripWakeWord('Arc fault detection'), 'Arc fault detection');
  assert.equal(stripWakeWord('Hey ARC, explain ohmic losses'), 'explain ohmic losses');
});

it('preserves decimals and case-sensitive SI resistance prefixes in playback', () => {
  const spoken = cleanTextForSpeech('Compare 1.25 mΩ and 3 MΩ with 2 kΩ.');
  assert.equal(spoken, 'Compare 1.25 milliohms and 3 megaohms with 2 kiloohms.');
  assert.deepEqual(splitIntoSpeechChunks(spoken), [spoken]);
});
