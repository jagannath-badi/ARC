import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { createVoiceCapture, type BrowserSpeechRecognition } from '../src/utils/voiceCapture.ts';

function capture(t: TestContext, live = true) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rec: BrowserSpeechRecognition = {
    continuous: false, interimResults: false, lang: '',
    start: t.mock.fn(), stop: t.mock.fn(), abort: t.mock.fn(),
    onresult: null, onerror: null, onspeechstart: null, onspeechend: null, onend: null,
  };
  const onFinish = t.mock.fn((_result: { finalText: string; canSubmit: boolean; notice?: string }) => {});
  const onFinalizing = t.mock.fn();
  const onPreview = t.mock.fn();
  const turn = createVoiceCapture(rec, { live, onFinish, onFinalizing, onPreview });
  turn.start();
  const result = (...segments: [string, boolean][]) => rec.onresult?.({
    results: segments.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })),
  });
  const finish = () => {
    rec.onend?.();
    t.mock.timers.tick(250);
    assert.equal(onFinish.mock.callCount(), 1);
    return onFinish.mock.calls[0].arguments[0];
  };
  return { rec, turn, onFinish, onFinalizing, onPreview, result, finish };
}

it('waits through natural pauses and keeps all final segments, including a late result after end', (t) => {
  const { rec, onFinish, onFinalizing, result } = capture(t);
  rec.onspeechstart?.();
  result(['Hey ARC, explain resistance', true]);
  rec.onspeechend?.();
  t.mock.timers.tick(1000);
  rec.onspeechstart?.();
  t.mock.timers.tick(1000);
  assert.equal(onFinalizing.mock.callCount(), 0);
  result(['Hey ARC, explain resistance', true], ['and how', false]);
  rec.onspeechend?.();
  t.mock.timers.tick(1500);
  rec.onend?.();
  t.mock.timers.tick(100);
  result(['Hey ARC, explain resistance', true], ['and how it affects current', true]);
  t.mock.timers.tick(150);
  assert.deepEqual(onFinish.mock.calls.map(call => call.arguments[0]), [
    { finalText: 'explain resistance and how it affects current', canSubmit: true, notice: undefined },
  ]);
});

it('retains finals as drafts when stop produces no end, then ignores stale events', (t) => {
  const { rec, turn, onFinish, result } = capture(t);
  const lateEnd = rec.onend;
  turn.stop();
  t.mock.timers.tick(1000);
  result(['Find the current', true], ['with a', false]);
  t.mock.timers.tick(2000);
  lateEnd?.();
  assert.deepEqual(onFinish.mock.calls.map(call => call.arguments[0]), [
    { finalText: 'Find the current', canSubmit: false, notice: 'Speech recognition did not finish in time.' },
  ]);
});

it('retains a known final when recognition reports a network error before end', (t) => {
  const { rec, onFinish, result } = capture(t);
  result(['Compare AC and DC', true]);
  const lateEnd = rec.onend;
  rec.onerror?.({ error: 'network' });
  lateEnd?.();
  t.mock.timers.tick(4000);
  assert.deepEqual(onFinish.mock.calls.map(call => call.arguments[0]), [
    { finalText: 'Compare AC and DC', canSubmit: false, notice: 'Speech recognition lost its network connection.' },
  ]);
});

it('retains the finalized text when the browser throws on stop', (t) => {
  const { rec, turn, result, onFinish } = capture(t);
  rec.stop = () => { throw new DOMException('Recognizer stopped', 'InvalidStateError'); };
  result(['Explain impedance', true]);
  turn.stop();
  assert.deepEqual(onFinish.mock.calls.map(call => call.arguments[0]), [
    { finalText: 'Explain impedance', canSubmit: false, notice: 'Speech recognition could not finish.' },
  ]);
});

it('keeps an unresolved interim tail out of the saved draft even when retracted by the browser', (t) => {
  const { turn, result, finish } = capture(t);
  result(['Define RMS', true], ['when the', false]);
  result(['Define RMS', true]);
  turn.stop();
  assert.deepEqual(finish(), {
    finalText: 'Define RMS', canSubmit: false, notice: 'Some speech could not be finalized.',
  });
});

it('does not treat a spontaneous end or the capture deadline as a confirmed endpoint', (t) => {
  const spontaneous = capture(t);
  spontaneous.result(['Explain resonance', true]);
  spontaneous.rec.onspeechend?.();
  assert.equal(spontaneous.finish().canSubmit, false);
  t.mock.timers.reset();
  const timed = capture(t);
  timed.rec.onspeechstart?.();
  timed.result(['Explain resonance', true]);
  t.mock.timers.tick(30000);
  assert.equal(timed.finish().canSubmit, false);
});

it('explicitly cancelled and wake-only captures cannot submit', (t) => {
  const { rec, turn, onFinish, result } = capture(t);
  result(['Discard this speech', true]);
  const lateResult = rec.onresult;
  const lateEnd = rec.onend;
  turn.cancel();
  lateResult?.({ results: [{ 0: { transcript: 'Stale' }, isFinal: true }] });
  lateEnd?.();
  t.mock.timers.tick(4000);
  assert.equal(onFinish.mock.callCount(), 0);
  t.mock.timers.reset();
  const wake = capture(t);
  wake.result(['Hey ARC.', true]);
  wake.turn.stop();
  assert.deepEqual(wake.finish(), {
    finalText: '', canSubmit: false, notice: 'Say a question after the wake phrase.',
  });
});
