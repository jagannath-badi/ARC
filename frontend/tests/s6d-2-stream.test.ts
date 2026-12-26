import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ApiHttpError, streamChatMessage } from '../src/api.ts';
import { executeWorkbenchRequest } from '../src/utils/requestLifecycle.ts';
import type { DisplayMessage } from '../src/components/DiagnosticFeed.tsx';

const done = 'event: done\ndata: {"answer":"Completed answer","status":"success"}\n\n';

it('releases an open SSE body at its first terminal event and ignores later frames', async (t) => {
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        done + done + 'event: chunk\ndata: {"delta":"obsolete"}\n\n' +
        'event: error\ndata: {"message":"obsolete"}\n\n',
      ));
    },
    cancel() { cancelled++; },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  const received: string[] = [];
  const controller = new AbortController();
  const request = streamChatMessage('Explain RC circuits', [], {
    signal: controller.signal,
    onChunk: (chunk) => received.push(chunk),
    onDone: ({ answer }) => received.push(answer),
    onError: (error) => received.push(error.message),
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      request,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`SSE body stayed open after ${received.join(', ')}`)), 200);
      }),
    ]);
    assert.deepEqual(received, ['Completed answer']);
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
  } finally {
    clearTimeout(timeout);
  }
});

it('reports an SSE error once and ignores a later Done frame', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'event: error\r\ndata: {"message":"Stopped"}\r\n\r\n' + done,
  ));
  const events: string[] = [];
  await streamChatMessage('Explain impedance', [], {
    onDone: () => events.push('done'),
    onError: (error) => events.push(error.message),
  });
  assert.deepEqual(events, ['Stopped']);
});

it('keeps a workbench request claimed until transport settles and exposes only its first final answer', async () => {
  let activeRequestId: string | null = null;
  const messages: DisplayMessage[] = [];
  let releaseTransport = () => {};
  const transportSettled = new Promise<void>((resolve) => { releaseTransport = resolve; });
  const request = executeWorkbenchRequest({
    prompt: 'Explain the purpose of a resistor',
    draftImages: [], sessionArtifacts: [], activeArtifactId: null, activeDutImage: null, activeDutName: null,
    messages: [], sessionId: null, responseStyle: 'natural',
    getSessionGen: () => 0,
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (id) => { activeRequestId = id; },
    setAbortController: () => {},
    setIsLoading: () => {},
    setErrorMessage: () => {},
    setCognitiveStep: () => {},
    setStreamingMsgId: () => {},
    clearComposerOnSubmit: () => {},
    restoreComposerOnFailure: () => {},
    appendMessage: (message) => messages.push(message),
    updateMessage: (id, updater) => {
      const index = messages.findIndex((message) => message.id === id);
      messages[index] = updater(messages[index]);
    },
    pruneEmptyAssistantMessages: () => {},
    transport: {
      async streamChatMessage(_text, _history, { onDone, onChunk, onError }) {
        const response = {
          answer: 'A resistor limits current.', status: 'success' as const, completion_state: 'completed' as const,
          provider: 'test', model_id: 'auto', fallback_used: false, attempts: 1,
        };
        onDone?.(response);
        onDone?.({ ...response, answer: 'Duplicate answer.' });
        onChunk?.('Late chunk.');
        onError?.(new Error('Late error.'));
        await transportSettled;
      },
    },
  });
  try {
    assert.ok(activeRequestId);
    assert.equal(messages.at(-1)?.content, 'A resistor limits current.');
  } finally {
    releaseTransport();
  }
  const outcome = await request;
  assert.equal(activeRequestId, null);
  assert.equal(outcome.completionState, 'completed');
  assert.equal(outcome.speechText, 'A resistor limits current.');
});

it('classifies SSE RATE_LIMITED as 429 and UPSTREAM_UNAVAILABLE as 503 while preserving retryAfterSeconds', async (t) => {
  const captured: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'event: error\ndata: {"error":{"code":"RATE_LIMITED","message":"Quota reached","retryAfterSeconds":12}}\n\n'
  ));
  await streamChatMessage('Explain BJT', [], {
    onError: (err) => captured.push(err),
  });
  assert.equal(captured.length, 1);
  assert.ok(captured[0] instanceof ApiHttpError);
  assert.equal(captured[0].status, 429);
  assert.equal(captured[0].code, 'RATE_LIMITED');
  assert.equal(captured[0].retryAfterSeconds, 12);
  assert.equal(captured[0].message, 'Quota reached');

  const captured503: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'event: error\ndata: {"error":{"code":"UPSTREAM_UNAVAILABLE","message":"Upstream down"}}\n\n'
  ));
  await streamChatMessage('Explain BJT', [], {
    onError: (err) => captured503.push(err),
  });
  assert.ok(captured503[0] instanceof ApiHttpError);
  assert.equal(captured503[0].status, 503);
  assert.equal(captured503[0].code, 'UPSTREAM_UNAVAILABLE');
});

it('restores composer on 429 rate-limit failure, recovers on retry, and preserves partial output on mid-stream 429', async (t) => {
  let mode: 'rate_limit' | 'partial_then_429' | 'ok' = 'rate_limit';
  const histories: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    histories.push(JSON.parse(String(init?.body)).context.history);
    if (mode === 'rate_limit') {
      return new Response('event: error\ndata: {"error":{"code":"RATE_LIMITED","message":"Rate limit"}}\n\n');
    }
    if (mode === 'partial_then_429') {
      return new Response(
        'event: chunk\ndata: {"delta":"Partial "}\n\n' +
        'event: error\ndata: {"error":{"code":"RATE_LIMITED","message":"Rate limit"}}\n\n'
      );
    }
    return new Response('event: done\ndata: {"answer":"Recovered answer","status":"success"}\n\n');
  });

  const messages: DisplayMessage[] = [];
  const restored: string[] = [];
  const errors: Array<string | null> = [];
  let activeRequestId: string | null = null;

  const runTurn = (prompt: string) => executeWorkbenchRequest({
    prompt,
    draftImages: [], sessionArtifacts: [], activeArtifactId: null, activeDutImage: null, activeDutName: null,
    messages: [...messages], sessionId: null, responseStyle: 'natural',
    getSessionGen: () => 0,
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (id) => { activeRequestId = id; },
    setAbortController: () => {},
    setIsLoading: () => {},
    setErrorMessage: (msg) => errors.push(msg),
    setCognitiveStep: () => {},
    setStreamingMsgId: () => {},
    clearComposerOnSubmit: () => {},
    restoreComposerOnFailure: (p, _images, userId, assistantId) => {
      restored.push(p);
      assert.equal(messages.at(-2)?.id, userId);
      assert.equal(messages.at(-1)?.id, assistantId);
      messages.splice(-2);
    },
    appendMessage: (m) => messages.push(m),
    updateMessage: (id, updater) => {
      const i = messages.findIndex((m) => m.id === id);
      if (i >= 0) messages[i] = updater(messages[i]);
    },
    pruneEmptyAssistantMessages: () => {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'assistant' && !messages[i].content.trim()) messages.splice(i, 1);
      }
    },
  });

  const r1 = await runTurn('Test 429');
  assert.equal(r1.completionState, 'unavailable');
  assert.deepEqual(restored, ['Test 429']);
  assert.equal(errors.at(-1), 'Rate limit');

  mode = 'ok';
  const r2 = await runTurn('Test 429');
  assert.equal(r2.completionState, 'completed');
  assert.deepEqual(histories, [[], []]);
  assert.equal(messages.length, 2);
  assert.equal(messages.at(-1)?.content, 'Recovered answer');

  mode = 'partial_then_429';
  const r3 = await runTurn('Partial test');
  assert.equal(r3.completionState, 'interrupted');
  assert.equal(restored.length, 1);
  assert.equal(messages.at(-1)?.content, 'Partial ');
  assert.equal(messages.at(-1)?.metadata?.error_type, 'RATE_LIMITED');
});
