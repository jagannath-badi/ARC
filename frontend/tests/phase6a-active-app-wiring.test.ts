import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  ResponseNotice,
  StructuredResponseBlock,
} from '../shared/contracts.ts';
import { VISUAL_SCHEMA_VERSION } from '../shared/visualContracts.ts';
import {
  saveSessionToStorage,
  loadSessionFromStorage,
  deleteSessionFromStorage,
} from '../src/utils/sessionStorage.ts';
import {
  filterValidatedBlocks,
  reconcileStreamedAndFinalBlocks,
  hasVisibleAssistantOutput,
} from '../src/utils/workbenchState.ts';
import {
  executeWorkbenchRequest,
  type ExecuteWorkbenchRequestParams,
} from '../src/utils/requestLifecycle.ts';
import type { DisplayMessage } from '../src/components/DiagnosticFeed.tsx';

function makeValidCalculatorBlock(id = 'calc-1'): StructuredResponseBlock {
  return {
    id,
    category: 'engineering_calculator',
    title: 'RC Cutoff Calculator',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      formulaId: 'elec_rc_cutoff_frequency',
      initialInputs: { R: '1 kΩ', C: '100 nF' },
    },
    fallbackText: 'fc = 1.59 kHz',
  };
}

function makeValidChartBlock(id = 'chart-1'): StructuredResponseBlock {
  return {
    id,
    category: 'scientific_chart',
    title: 'Bode Magnitude',
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      provenance: 'theoretical_computed',
      chartKind: 'frequency_response',
      series: [{ id: 's1', label: 'Gain', points: [{ x: 100, y: 0 }, { x: 1000, y: -3 }] }],
      xAxis: { label: 'Frequency', unit: 'Hz', scale: 'log' },
      yAxis: { label: 'Gain', unit: 'dB', scale: 'linear' },
    },
    fallbackText: 'Gain drops 3 dB at 1 kHz',
  };
}

function createHarness(overrides: Partial<ExecuteWorkbenchRequestParams> = {}) {
  let messages: DisplayMessage[] = [];
  let sessionGen = 0;
  let activeRequestId: string | null = null;
  let abortController: AbortController | null = null;
  let isLoading = false;
  let errorMessage: string | null = null;
  let cognitiveStep: string | null = null;
  let streamingMsgId: string | null = null;
  let restoredPrompt: string | null = null;
  let restoredFile: File | null = null;
  let clearedComposer = false;

  const baseParams: ExecuteWorkbenchRequestParams = {
    prompt: 'Calculate RC cutoff for R = 1 kΩ, C = 100 nF',
    draftImages: [],
    sessionArtifacts: [],
    activeArtifactId: null,
    activeDutImage: null,
    activeDutName: null,
    messages,
    sessionId: 'sess-1',
    responseStyle: 'academic',
    presentation: 'auto',
    privacyMode: 'guarded',
    getSessionGen: () => sessionGen,
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (id) => {
      activeRequestId = id;
    },
    setAbortController: (ctrl) => {
      abortController = ctrl;
    },
    setIsLoading: (loading) => {
      isLoading = loading;
    },
    setErrorMessage: (msg) => {
      errorMessage = msg;
    },
    setCognitiveStep: (step) => {
      cognitiveStep = step;
    },
    setStreamingMsgId: (id) => {
      streamingMsgId = id;
    },
    clearComposerOnSubmit: () => {
      clearedComposer = true;
    },
    restoreComposerOnFailure: (p, f) => {
      restoredPrompt = p;
      restoredFile = f[0]?.file ?? null;
    },
    appendMessage: (msg) => {
      messages = [...messages, msg];
    },
    updateMessage: (id, updater) => {
      messages = messages.map((m) => (m.id === id ? updater(m) : m));
    },
    pruneEmptyAssistantMessages: () => {
      messages = messages.filter((m) => m.role !== 'assistant' || hasVisibleAssistantOutput(m));
    },
    ...overrides,
  };

  return {
    params: baseParams,
    getState: () => ({
      messages,
      sessionGen,
      activeRequestId,
      abortController,
      isLoading,
      errorMessage,
      cognitiveStep,
      streamingMsgId,
      restoredPrompt,
      restoredFile,
      clearedComposer,
    }),
    bumpSessionGen: () => {
      sessionGen += 1;
    },
  };
}

function createSseResponse(events: ReadonlyArray<{ event: string; data: unknown }>): Response {
  const payload = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('ARC Phase 6A — Active Application Wiring Regressions', () => {
  it('connects onBlock/onNotice to assistant state and reconciles streamed + final blocks without duplication', async () => {
    const prevFetch = globalThis.fetch;
    const calcBlock = makeValidCalculatorBlock('calc-1');
    const chartBlock = makeValidChartBlock('chart-2');
    const notice: ResponseNotice = { kind: 'limitation', message: 'Assumes ideal components.' };

    globalThis.fetch = (async () =>
      createSseResponse([
        { event: 'chunk', data: { delta: 'Cutoff is 1.59 kHz.' } },
        { event: 'block', data: { block: calcBlock } },
        { event: 'notice', data: { notice } },
        {
          event: 'done',
          data: {
            response: {
              answer: 'Cutoff is 1.59 kHz.',
              blocks: [calcBlock, chartBlock],
              notices: [notice],
              status: 'success',
              completionState: 'completed',
              provider: 'ARC Core',
              modelId: 'auto',
              routingMode: 'auto',
              attempts: 1,
              fallbackUsed: false,
            },
          },
        },
      ])) as typeof fetch;

    try {
      const h = createHarness();
      const res = await executeWorkbenchRequest(h.params);
      assert.equal(res.started, true);
      const assistant = h.getState().messages.find((m) => m.role === 'assistant');
      assert.ok(assistant, 'Assistant message should exist');
      assert.equal(assistant.content, 'Cutoff is 1.59 kHz.');
      assert.equal(assistant.blocks?.length, 2, 'Should reconcile streamed calc-1 and final chart-2 without duplicating calc-1');
      assert.deepEqual(
        assistant.blocks?.map((b) => b.id),
        ['calc-1', 'chart-2']
      );
      assert.equal(assistant.notices?.length, 1);
      assert.equal(assistant.notices?.[0]?.message, 'Assumes ideal components.');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('preserves visual-only responses when prose is empty', async () => {
    const prevFetch = globalThis.fetch;
    const calcBlock = makeValidCalculatorBlock('visual-only-1');

    globalThis.fetch = (async () =>
      createSseResponse([
        { event: 'block', data: { block: calcBlock } },
        {
          event: 'done',
          data: {
            response: {
              answer: '',
              blocks: [calcBlock],
              status: 'success',
              completionState: 'completed',
              provider: 'ARC Deterministic Computation',
              modelId: 'deterministic',
              routingMode: 'auto',
              attempts: 0,
              fallbackUsed: false,
            },
          },
        },
      ])) as typeof fetch;

    try {
      const h = createHarness();
      await executeWorkbenchRequest(h.params);
      const assistant = h.getState().messages.find((m) => m.role === 'assistant');
      assert.ok(assistant, 'Visual-only assistant message must not be pruned');
      assert.equal(assistant.content, '');
      assert.equal(assistant.blocks?.length, 1);
      assert.equal(assistant.blocks?.[0]?.id, 'visual-only-1');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('respects text-only presentation preference and degrades invalid blocks safely', () => {
    const valid = makeValidCalculatorBlock('b-valid');
    const invalidWithFallback: StructuredResponseBlock = {
      id: 'b-bad',
      category: 'scientific_chart',
      payload: { bad: true },
      fallbackText: 'Safe fallback summary',
    };

    const suppressed = filterValidatedBlocks([valid], 'text-only');
    assert.equal(suppressed.length, 0);

    const reconciled = reconcileStreamedAndFinalBlocks([valid], [valid, invalidWithFallback], 'auto');
    assert.equal(reconciled.length, 2);
    assert.equal(reconciled[0]?.id, 'b-valid');
    assert.equal(reconciled[1]?.fallbackText, 'Safe fallback summary');
  });

  it('persists and restores visual blocks and notices across local session storage', async () => {
    const sessionId = `phase6a-persist-${Date.now()}`;
    const block = makeValidCalculatorBlock('persist-calc');
    const notice: ResponseNotice = { kind: 'limitation', message: 'Ideal load assumed.' };

    try {
      await saveSessionToStorage({
        id: sessionId,
        title: 'Visual Block Persistence Test',
        messages: [
          { id: 'u1', role: 'user', content: 'Show RC calculator' },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Here is the calculator:',
            blocks: [block],
            notices: [notice],
          },
        ],
      });

      const loaded = await loadSessionFromStorage(sessionId);
      const restoredAssistant = loaded.messages.find((m) => m.role === 'assistant');
      assert.ok(restoredAssistant);
      assert.equal(restoredAssistant.blocks?.length, 1);
      assert.equal(restoredAssistant.blocks?.[0]?.id, 'persist-calc');
      assert.equal(restoredAssistant.notices?.length, 1);
      assert.equal(restoredAssistant.notices?.[0]?.message, 'Ideal load assumed.');
    } finally {
      await deleteSessionFromStorage(sessionId);
    }
  });

  it('rejects an unsupported draft and handles an archived document reference without transport', async () => {
    const noTransport = {
      streamChatMessage: async () => assert.fail('Unexpected text request'),
      analyzeVisualRequest: async () => assert.fail('Unexpected image request'),
    };
    const rejected = createHarness({
      draftImages: [{
        file: new File(['# notes'], 'notes.md', { type: 'text/markdown' }),
        previewUrl: 'blob:unsupported',
      }],
      transport: noTransport,
    });
    assert.equal((await executeWorkbenchRequest(rejected.params)).reason, 'unsupported_attachment');
    assert.match(rejected.getState().errorMessage ?? '', /Unsupported attachment/);

    const archived = createHarness({
      prompt: 'Read the uploaded document archive.pdf',
      unavailableAttachmentNames: ['archive.pdf'],
      activeDutImage: 'blob:unrelated-image',
      activeDutName: 'circuit.png',
      transport: noTransport,
    });
    await executeWorkbenchRequest(archived.params);
    assert.match(archived.getState().messages.at(-1)?.content ?? '', /archived attachment is unavailable/);
  });

  it('sends the active image again for an explicit close inspection follow-up', async () => {
    const pictureUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACCKAoFF7n/BAAAAAElFTkSuQmCC';
    const h = createHarness({
      prompt: 'Look closer at this image.',
      activeDutImage: pictureUrl,
      activeDutName: 'board.png',
      activeArtifactId: 'board',
      sessionArtifacts: [{
        id: 'board', name: 'board.png', type: 'image', mimeType: 'image/png',
        size: 68, availability: 'accessible', createdAt: 1, previewUrl: pictureUrl,
      }],
      transport: {
        streamChatMessage: async () => assert.fail('Unexpected text request'),
        async analyzeVisualRequest(options) {
          assert.equal(options.images[0]?.sourceArtifactId, 'board');
          assert.equal(options.images[0]?.dataUrl, pictureUrl);
          return {
            answer: 'Inspected again.', provider: 'mock', model_id: 'mock', status: 'success',
            fallback_used: false, attempts: 1,
          };
        },
      },
    });
    await executeWorkbenchRequest(h.params);
    assert.equal(h.getState().messages.at(-1)?.content, 'Inspected again.');
  });

  it('propagates AbortSignal to image-analysis requests and cancels cleanly', async () => {
    let observedSignal: AbortSignal | undefined;
    const validPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACCKAoFF7n/BAAAAAElFTkSuQmCC';
    const imgFile = new File([new Uint8Array([1, 2])], 'board.png', { type: 'image/png' });

    let rejectPending!: (err: Error) => void;
    const h = createHarness({
      prompt: 'Inspect this board',
      draftImages: [{ file: imgFile, previewUrl: 'blob:test-image' }],
      transport: {
        prepareImagePayloadForTransport: async () => ({
          dataUrl: validPng,
          mimeType: 'image/png',
          sizeBytes: 68,
          wasResized: false,
        }),
        analyzeVisualRequest: (opts) => {
          observedSignal = opts.signal;
          return new Promise((_, reject) => {
            rejectPending = reject;
            opts.signal?.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        },
      },
    });

    const reqPromise = executeWorkbenchRequest(h.params);
    // Allow prepareImagePayloadForTransport microtask to reach analyzeVisualRequest
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(observedSignal, 'AbortSignal must be passed to analyzeVisualRequest');
    assert.equal(observedSignal.aborted, false);

    h.getState().abortController?.abort();
    await reqPromise;
    void rejectPending;

    assert.equal(observedSignal.aborted, true);
    assert.equal(h.getState().isLoading, false);
    assert.equal(h.getState().errorMessage, null);
  });

  it('prevents duplicate concurrent submissions and isolates stale session/request events', async () => {
    let resolveStream!: () => void;
    let lateOnChunk: ((c: string) => void) | undefined;
    let lateOnDone: ((r: never) => void) | undefined;

    const h = createHarness({
      prompt: 'First query',
      transport: {
        streamChatMessage: async (_msg, _hist, opts) => {
          lateOnChunk = opts.onChunk;
          lateOnDone = opts.onDone as (r: never) => void;
          await new Promise<void>((resolve) => {
            resolveStream = resolve;
          });
        },
      },
    });

    const firstPromise = executeWorkbenchRequest(h.params);
    const secondResult = await executeWorkbenchRequest(h.params);
    assert.equal(secondResult.started, false);
    assert.equal(secondResult.reason, 'already_in_flight');

    // Simulate switching sessions before first request finishes
    const messagesBeforeSwitch = h.getState().messages.length;
    h.bumpSessionGen();

    // Late events from stale request must be ignored
    lateOnChunk?.('STALE CHUNK');
    lateOnDone?.({
      answer: 'STALE DONE',
      provider: 'ARC',
      model_id: 'auto',
      status: 'success',
      fallback_used: false,
      attempts: 1,
    } as never);
    resolveStream();
    await firstPromise;

    assert.equal(h.getState().messages.length, messagesBeforeSwitch);
    assert.equal(
      h.getState().messages.some((m) => m.content.includes('STALE')),
      false
    );
  });

  it('stops image preparation without dispatching a cancelled inspection', async () => {
    let finishPreparation!: () => void;
    let preparations = 0;
    let analysisCalls = 0;
    const file = new File(['synthetic'], 'board.png', { type: 'image/png' });
    const h = createHarness({
      prompt: 'Inspect this board',
      draftImages: [{ file, previewUrl: 'blob:board' }, { file, previewUrl: 'blob:board-2' }],
      transport: {
        prepareImagePayloadForTransport: async () => {
          if (++preparations === 1) await new Promise<void>(resolve => { finishPreparation = resolve; });
          return { dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png', sizeBytes: 1, wasResized: false };
        },
        analyzeVisualRequest: async () => {
          analysisCalls++;
          throw new Error('Unexpected inspection');
        },
      },
    });
    const pending = executeWorkbenchRequest(h.params);
    h.getState().abortController?.abort();
    finishPreparation();
    await pending;

    assert.equal(preparations, 1);
    assert.equal(analysisCalls, 0);
    assert.equal(h.getState().isLoading, false);
    assert.match(h.getState().messages.at(-1)?.notices?.[0]?.message ?? '', /inspection cancelled/i);
  });

  it('reports an ejected image locally even if text inference is unavailable', async () => {
    let textCalls = 0;
    const h = createHarness({
      prompt: 'Can you inspect R1 in that schematic again?',
      messages: [{
        id: 'previous', role: 'assistant', content: 'R1 appears in the schematic.',
        metadata: { routing: { modality: 'vision', relationship: 'explicit_visual', requires_artifact: true } },
      }],
      transport: { streamChatMessage: async () => { textCalls++; throw new Error('Provider unavailable'); } },
    });
    await executeWorkbenchRequest(h.params);
    assert.equal(textCalls, 0);
    assert.match(h.getState().messages.at(-1)?.content ?? '', /image.*unavailable.*attach/i);
  });

  it('rejects false completion on an empty or missing terminal response and retains meaningful streamed output', async () => {
    for (const chunk of ['   ', 'Partial explanation']) {
      for (const terminal of ['empty', 'missing', 'error']) {
        const h = createHarness({
          transport: {
            async streamChatMessage(_text, _history, opts) {
              opts.onChunk?.(chunk);
              if (terminal === 'missing') return;
              opts.onDone?.({
                answer: '', status: terminal === 'error' ? 'error' : 'success', completion_state: 'completed',
                provider: 'mock', model_id: 'mock', fallback_used: false, attempts: 1,
              });
            },
          },
        });
        const result = await executeWorkbenchRequest(h.params);
        const state = h.getState();
        assert.equal(result.speechText, undefined);
        assert.equal(state.isLoading, false);
        if (chunk.trim()) {
          assert.equal(result.completionState, 'interrupted');
          assert.equal(state.restoredPrompt, null);
          assert.equal(state.messages.at(-1)?.content, chunk);
          assert.equal(state.messages.at(-1)?.metadata?.status, 'error');
        } else {
          assert.equal(result.completionState, 'unavailable');
          assert.equal(state.restoredPrompt, h.params.prompt);
        }
      }
    }
  });

  it('restores input prompt and attachment when request fails before visible output', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Upstream unavailable' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const imageFile = new File(['synthetic'], 'board.png', { type: 'image/png' });

    try {
      const h = createHarness({
        prompt: 'Inspect the board',
        draftImages: [{ file: imageFile, previewUrl: 'blob:test-image' }],
        transport: {
          prepareImagePayloadForTransport: async () => ({
            dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png', sizeBytes: 1, wasResized: false,
          }),
        },
      });

      await executeWorkbenchRequest(h.params);

      assert.equal(h.getState().clearedComposer, true);
      assert.equal(h.getState().restoredPrompt, 'Inspect the board');
      assert.equal(h.getState().restoredFile, imageFile);
      assert.ok(h.getState().errorMessage);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
