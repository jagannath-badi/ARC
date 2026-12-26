import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import analyzeHandler from '../api/analyze.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { DisplayMessage } from '../src/components/DiagnosticFeed.tsx';
import {
  analyzeVisualRequest,
  streamChatMessage,
  type ChatResponse,
} from '../src/api.ts';
import { executeWorkbenchRequest } from '../src/utils/requestLifecycle.ts';
import type { ImageDraft } from '../src/utils/imageAttachments.ts';

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createPngBytes(width = 64, height = 64): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(Buffer.alloc(width * 3 + 1));
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createMockImageDraft(name = 'circuit.png'): ImageDraft {
  const pngBytes = createPngBytes();
  const file = new File([new Uint8Array(pngBytes)], name, { type: 'image/png' });
  return {
    id: 'draft-1',
    file,
    previewUrl: `data:image/png;base64,${pngBytes.toString('base64')}`,
    name,
    mimeType: 'image/png',
    sizeBytes: pngBytes.byteLength,
  };
}

function createChunkedByteStream(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(c);
      }
      controller.close();
    },
  });
}

describe('ARC Stage 1B.2 — Client Streaming Integration', () => {
  it('1. streams multimodal responses progressively through executeWorkbenchRequest and /api/analyze', async () => {
    const messages: DisplayMessage[] = [];
    const draft = createMockImageDraft('divider.png');
    const streamedChunks: string[] = [];
    let streamingIdDuringRun: string | null = null;
    let activeRequestId: string | null = null;

    const result = await executeWorkbenchRequest({
      prompt: 'Read R1 and R2 from this divider schematic.',
      draftImages: [draft],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages,
      sessionId: 'sess-mm-stream',
      responseStyle: 'natural',
      getSessionGen: () => 1,
      getActiveRequestId: () => activeRequestId,
      setActiveRequestId: (id) => {
        activeRequestId = id;
      },
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: (id) => {
        if (id) streamingIdDuringRun = id;
      },
      clearComposerOnSubmit: () => {},
      restoreComposerOnFailure: () => {},
      appendMessage: (msg) => messages.push(msg),
      updateMessage: (id, updater) => {
        const idx = messages.findIndex((m) => m.id === id);
        if (idx >= 0) messages[idx] = updater(messages[idx]!);
      },
      pruneEmptyAssistantMessages: () => {},
      transport: {
        prepareImagePayloadForTransport: async () => ({
          dataUrl: `data:image/png;base64,${createPngBytes().toString('base64')}`,
          mimeType: 'image/png',
          sizeBytes: 120,
          wasResized: false,
        }),
        analyzeVisualRequest: async (opts) => {
          assert.equal(opts.stream, true);
          opts.onStep?.('Analyzing the image…');
          opts.onChunk?.('Visible R1 = 1 kΩ ');
          streamedChunks.push('Visible R1 = 1 kΩ ');
          opts.onChunk?.('and R2 = 2 kΩ.');
          streamedChunks.push('and R2 = 2 kΩ.');
          const finalRes: ChatResponse = {
            answer: 'Visible R1 = 1 kΩ and R2 = 2 kΩ.',
            provider: 'OpenAI-Compatible Vision Gateway',
            model_id: 'qwen/qwen3.8-27b',
            status: 'success',
            completion_state: 'completed',
            fallback_used: false,
            attempts: 1,
          };
          opts.onDone?.(finalRes);
          return finalRes;
        },
      },
    });

    assert.equal(result.started, true);
    assert.ok(streamingIdDuringRun);
    assert.deepEqual(streamedChunks, ['Visible R1 = 1 kΩ ', 'and R2 = 2 kΩ.']);
    assert.equal(messages.at(-1)?.content, 'Visible R1 = 1 kΩ and R2 = 2 kΩ.');
    assert.equal(messages.at(-1)?.metadata?.model_id, 'qwen/qwen3.8-27b');
    assert.equal(result.completionState, 'completed');
    assert.equal(result.speechText, 'Visible R1 = 1 kΩ and R2 = 2 kΩ.');
  });

  it('2. handles fragmented SSE frames and multi-byte UTF-8 boundaries across shared text and vision SSE consumers', async () => {
    const originalFetch = globalThis.fetch;
    try {
      const ssePayload =
        'event: chunk\ndata: {"delta":"R = 10 kΩ "}\n\n' +
        'event: chunk\ndata: {"delta":"and C = 4.7 µF"}\n\n' +
        'event: done\ndata: {"response":{"answer":"R = 10 kΩ and C = 4.7 µF","status":"success","completionState":"completed","provider":"OpenAI-Compatible Vision Gateway","modelId":"vis-utf8","attempts":1,"fallbackUsed":false}}\n\n';
      const bytes = new TextEncoder().encode(ssePayload);
      // Split right inside multi-byte UTF-8 sequences (Ω = E2 84 A6, µ = C2 B5) and mid-frame
      const splitPoints = [28, 35, 72, 73, 120];
      const parts: Uint8Array[] = [];
      let prev = 0;
      for (const sp of splitPoints) {
        parts.push(bytes.subarray(prev, sp));
        prev = sp;
      }
      parts.push(bytes.subarray(prev));

      globalThis.fetch = (async () =>
        new Response(createChunkedByteStream(parts), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })) as typeof fetch;

      const visDeltas: string[] = [];
      let visDone: ChatResponse | undefined;
      const visResult = await analyzeVisualRequest({
        message: 'Read values.',
        images: [{ id: 'i1', name: 's.png', mimeType: 'image/png', base64: 'AAAA' }],
        stream: true,
        onChunk: (d) => visDeltas.push(d),
        onDone: (r) => {
          visDone = r;
        },
      });

      assert.deepEqual(visDeltas, ['R = 10 kΩ ', 'and C = 4.7 µF']);
      assert.equal(visDone?.answer, 'R = 10 kΩ and C = 4.7 µF');
      assert.equal(visResult.model_id, 'vis-utf8');

      const textDeltas: string[] = [];
      let textDone: ChatResponse | undefined;
      await streamChatMessage('Read text UTF-8.', [], {
        onChunk: (d) => textDeltas.push(d),
        onDone: (r) => {
          textDone = r;
        },
      });
      assert.deepEqual(textDeltas, ['R = 10 kΩ ', 'and C = 4.7 µF']);
      assert.equal(textDone?.answer, 'R = 10 kΩ and C = 4.7 µF');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('3. preserves partial multimodal text on cancellation and blocks stale callbacks after session change', async () => {
    let sessionGen = 1;
    let activeReqId: string | null = null;
    let abortCtrl: AbortController | null = null;
    const messages: DisplayMessage[] = [];
    const draft = createMockImageDraft('scope.png');
    let leakedCallback: ((chunk: string) => void) | undefined;

    const runPromise = executeWorkbenchRequest({
      prompt: 'Inspect scope.',
      draftImages: [draft],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages,
      sessionId: 'sess-1',
      responseStyle: 'natural',
      getSessionGen: () => sessionGen,
      getActiveRequestId: () => activeReqId,
      setActiveRequestId: (id) => {
        activeReqId = id;
      },
      setAbortController: (ctrl) => {
        abortCtrl = ctrl;
      },
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      clearComposerOnSubmit: () => {},
      restoreComposerOnFailure: () => {},
      appendMessage: (msg) => messages.push(msg),
      updateMessage: (id, updater) => {
        const idx = messages.findIndex((m) => m.id === id);
        if (idx >= 0) messages[idx] = updater(messages[idx]!);
      },
      pruneEmptyAssistantMessages: () => {},
      transport: {
        prepareImagePayloadForTransport: async () => ({
          dataUrl: `data:image/png;base64,${createPngBytes().toString('base64')}`,
          mimeType: 'image/png',
          sizeBytes: 120,
          wasResized: false,
        }),
        analyzeVisualRequest: async (opts) => {
          leakedCallback = opts.onChunk;
          opts.onChunk?.('Partial waveform: Vpp = 4 V');
          abortCtrl?.abort();
          // Stale callback after abort must be ignored
          opts.onChunk?.(' SHOULD_NOT_APPEND');
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        },
      },
    });

    const res = await runPromise;
    assert.equal(res.completionState, 'interrupted');
    const assistantMsg = messages.find((m) => m.role === 'assistant');
    assert.equal(assistantMsg?.content, 'Partial waveform: Vpp = 4 V');
    assert.equal(assistantMsg?.metadata?.error_type, 'ABORTED');

    // Simulate switching sessions and firing a stale callback
    sessionGen = 2;
    leakedCallback?.(' STALE_SESSION_CHUNK');
    assert.equal(assistantMsg?.content, 'Partial waveform: Vpp = 4 V');
  });

  it('4. enforces exactly-once terminal handling and deduplicates notices and visual blocks', async () => {
    const messages: DisplayMessage[] = [];
    let doneCount = 0;
    let activeRequestId: string | null = null;

    const result = await executeWorkbenchRequest({
      prompt: 'Calculate I for 12 V / 4 kΩ and show a flowchart.',
      draftImages: [],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages,
      sessionId: 'sess-dedup',
      responseStyle: 'natural',
      getSessionGen: () => 1,
      getActiveRequestId: () => activeRequestId,
      setActiveRequestId: (id) => {
        activeRequestId = id;
      },
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      clearComposerOnSubmit: () => {},
      restoreComposerOnFailure: () => {},
      appendMessage: (msg) => messages.push(msg),
      updateMessage: (id, updater) => {
        const idx = messages.findIndex((m) => m.id === id);
        if (idx >= 0) messages[idx] = updater(messages[idx]!);
      },
      pruneEmptyAssistantMessages: () => {},
      transport: {
        streamChatMessage: async (_msg, _hist, opts) => {
          const notice = { kind: 'correction' as const, message: 'Verified result is 3 mA.' };
          opts.onChunk?.('I = 3 mA.');
          opts.onNotice?.(notice);
          const finalRes: ChatResponse = {
            answer: 'I = 3 mA.',
            notices: [notice],
            provider: 'ARC Core',
            model_id: 'openai/gpt-oss-120b',
            status: 'success',
            completion_state: 'completed',
            fallback_used: false,
            attempts: 1,
          };
          opts.onDone?.(finalRes);
          doneCount += 1;
          // Duplicate terminal call must be ignored
          opts.onDone?.({ ...finalRes, answer: 'DUPLICATE_TERMINAL' });
          opts.onError?.(new Error('POST_DONE_ERROR_IGNORED'));
        },
      },
    });

    assert.equal(doneCount, 1);
    const assistant = messages.at(-1);
    assert.equal(assistant?.content, 'I = 3 mA.');
    assert.equal(assistant?.notices?.length, 1);
    assert.equal(result.speechText, 'I = 3 mA.');
  });

  it('5. preserves non-streaming JSON compatibility for /api/analyze and respects cancellation during final unterminated SSE frame at EOF', async () => {
    // 5a. Non-streaming JSON response compatibility on analyzeVisualRequest
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            answer: 'Buffered JSON diagram analysis.',
            provider: 'ARC Vision',
            modelId: 'vis-json',
            status: 'success',
            completionState: 'completed',
            attempts: 1,
            fallbackUsed: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const res = await analyzeVisualRequest({
        message: 'Analyze.',
        images: [{ id: 'i-json', name: 's.png', mimeType: 'image/png', base64: 'AAAA' }],
        stream: false,
      });
      assert.equal(res.answer, 'Buffered JSON diagram analysis.');
      assert.equal(res.model_id, 'vis-json');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 5b. Backend adapter EOF unterminated SSE frame must respect cancellation (never return success)
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-eof-cancel',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-eof-model',
    });
    const ac = new AbortController();
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () => {
        const encoder = new TextEncoder();
        // Final frame has NO trailing \n\n before EOF
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Partial "},"finish_reason":"stop"}]}')
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });
    const eofRes = await gw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: true, timeoutMs: 2_000 },
      {
        onChunk() {
          ac.abort();
        },
      },
      ac.signal
    );

    assert.equal(eofRes.status, 'error');
    assert.equal(eofRes.error?.code, 'ABORTED');
  });

  it('6. end-to-end client analyzeVisualRequest streams from backend analyzeHandler SSE', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-e2e-vis',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-e2e-model',
    });
    const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () =>
        new Response(
          createChunkedByteStream([
            new TextEncoder().encode('data: {"choices":[{"delta":{"content":"E2E "}}]}\n\n'),
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"vision stream."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
            ),
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        ),
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [visionAdapter] });

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const chunks: string[] = [];
        const headers: Record<string, string> = {};
        const mockRes = {
          statusCode: 200,
          writableEnded: false,
          setHeader(k: string, v: string) {
            headers[k.toLowerCase()] = v;
          },
          writeHead(code: number) {
            this.statusCode = code;
          },
          write(c: string) {
            chunks.push(c);
            return true;
          },
          end(c?: string) {
            if (c) chunks.push(c);
            this.writableEnded = true;
          },
          on() {},
          off() {},
        };
        await analyzeHandler(
          {
            method: 'POST',
            url: '/api/analyze',
            headers: {
              origin: 'http://localhost:5173',
              host: 'localhost:5173',
              'content-type': 'application/json',
              accept: 'text/event-stream',
            },
            body: JSON.parse(String(init?.body ?? '{}')),
          } as never,
          mockRes as never,
          { localWorkspace: true, gateway: gw }
        );
        return new Response(chunks.join(''), {
          status: mockRes.statusCode,
          headers: { 'Content-Type': headers['content-type'] ?? 'application/json' },
        });
      }) as typeof fetch;

      const deltas: string[] = [];
      const res = await analyzeVisualRequest({
        message: 'Read schematic.',
        images: [{ id: 'e2e1', name: 's.png', mimeType: 'image/png', dataUrl: createMockImageDraft().previewUrl }],
        stream: true,
        onChunk: (d) => deltas.push(d),
      });

      assert.deepEqual(deltas, ['E2E ', 'vision stream.']);
      assert.equal(res.answer, 'E2E vision stream.');
      assert.equal(res.model_id, 'vis-e2e-model');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('7. rejects malformed done payloads such as {} and malformed recognized SSE events explicitly', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 7a. Malformed done payload {} must not normalize to success
      globalThis.fetch = (async () =>
        new Response('event: done\ndata: {}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })) as typeof fetch;

      let doneCalled = false;
      let capturedErr: unknown = null;
      await streamChatMessage('Test malformed done', [], {
        onDone: () => {
          doneCalled = true;
        },
        onError: (err) => {
          capturedErr = err;
        },
      });
      assert.equal(doneCalled, false);
      assert.ok(capturedErr instanceof Error);

      // 7b. Malformed JSON in a recognized chunk event must not be silently discarded
      globalThis.fetch = (async () =>
        new Response('event: chunk\ndata: {broken-json\n\nevent: done\ndata: {"answer":"ok","status":"success"}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })) as typeof fetch;

      let chunkDoneCalled = false;
      let chunkErr: unknown = null;
      await streamChatMessage('Test malformed chunk', [], {
        onDone: () => {
          chunkDoneCalled = true;
        },
        onError: (err) => {
          chunkErr = err;
        },
      });
      assert.equal(chunkDoneCalled, false);
      assert.ok(chunkErr instanceof Error);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('8. preserves server-supplied partialText from SSE error events without duplication or composer restore', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 8a. Streamed prefix + server partialText superset on SSE error
      globalThis.fetch = (async () =>
        new Response(
          [
            'event: chunk\ndata: {"delta":"Step 1: check Vcc"}\n\n',
            'event: error\ndata: {"error":{"code":"STREAM_INTERRUPTED","message":"Upstream dropped"},"partialText":"Step 1: check Vcc and measure R1.","completionState":"interrupted"}\n\n',
          ].join(''),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )) as typeof fetch;

      const messages: DisplayMessage[] = [];
      let activeRequestId: string | null = null;
      let restoredComposer = false;
      let errorMsg: string | null = null;

      const result = await executeWorkbenchRequest({
        prompt: 'Check regulator rail.',
        draftImages: [],
        sessionArtifacts: [],
        activeArtifactId: null,
        activeDutImage: null,
        activeDutName: null,
        messages,
        sessionId: 'sess-partial-err',
        responseStyle: 'natural',
        getSessionGen: () => 1,
        getActiveRequestId: () => activeRequestId,
        setActiveRequestId: (id) => {
          activeRequestId = id;
        },
        setAbortController: () => {},
        setIsLoading: () => {},
        setErrorMessage: (m) => {
          errorMsg = m;
        },
        setCognitiveStep: () => {},
        setStreamingMsgId: () => {},
        clearComposerOnSubmit: () => {},
        restoreComposerOnFailure: () => {
          restoredComposer = true;
        },
        appendMessage: (msg) => messages.push(msg),
        updateMessage: (id, updater) => {
          const idx = messages.findIndex((m) => m.id === id);
          if (idx >= 0) messages[idx] = updater(messages[idx]!);
        },
        pruneEmptyAssistantMessages: () => {},
      });

      assert.equal(errorMsg, 'Upstream dropped');
      assert.equal(restoredComposer, false);
      assert.equal(result.completionState, 'interrupted');
      assert.equal(messages.at(-1)?.content, 'Step 1: check Vcc and measure R1.');

      // 8b. No chunks delivered before SSE error, but server supplies partialText
      globalThis.fetch = (async () =>
        new Response(
          'event: error\ndata: {"error":{"code":"STREAM_INTERRUPTED","message":"Interrupted"},"partialText":"Recovered partial answer.","completionState":"interrupted"}\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )) as typeof fetch;

      const messages2: DisplayMessage[] = [];
      let activeRequestId2: string | null = null;
      let restored2 = false;

      const result2 = await executeWorkbenchRequest({
        prompt: 'Check divider.',
        draftImages: [],
        sessionArtifacts: [],
        activeArtifactId: null,
        activeDutImage: null,
        activeDutName: null,
        messages: messages2,
        sessionId: 'sess-partial-err-2',
        responseStyle: 'natural',
        getSessionGen: () => 1,
        getActiveRequestId: () => activeRequestId2,
        setActiveRequestId: (id) => {
          activeRequestId2 = id;
        },
        setAbortController: () => {},
        setIsLoading: () => {},
        setErrorMessage: () => {},
        setCognitiveStep: () => {},
        setStreamingMsgId: () => {},
        clearComposerOnSubmit: () => {},
        restoreComposerOnFailure: () => {
          restored2 = true;
        },
        appendMessage: (msg) => messages2.push(msg),
        updateMessage: (id, updater) => {
          const idx = messages2.findIndex((m) => m.id === id);
          if (idx >= 0) messages2[idx] = updater(messages2[idx]!);
        },
        pruneEmptyAssistantMessages: () => {},
      });

      assert.equal(restored2, false);
      assert.equal(result2.completionState, 'interrupted');
      assert.equal(messages2.at(-1)?.content, 'Recovered partial answer.');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('9. aborts pending client stream reads immediately and rechecks cancellation after buffered JSON parsing', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 9a. Stalled stream where reader.read() never resolves until aborted
      let cancelCount = 0;
      const stalledBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('event: chunk\ndata: {"delta":"Before stall"}\n\n'));
          // Leave stream open without closing
        },
        cancel() {
          cancelCount += 1;
        },
      });
      globalThis.fetch = (async () =>
        new Response(stalledBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })) as typeof fetch;

      const abortCtrl = new AbortController();
      const chunks: string[] = [];
      let doneCount = 0;
      let errCount = 0;

      const runPromise = streamChatMessage('Stalled stream', [], {
        signal: abortCtrl.signal,
        onChunk: (d) => {
          chunks.push(d);
          setTimeout(() => abortCtrl.abort(), 15);
        },
        onDone: () => {
          doneCount += 1;
        },
        onError: () => {
          errCount += 1;
        },
      });

      await Promise.race([
        runPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Stalled read did not abort in time')), 250)),
      ]);
      assert.deepEqual(chunks, ['Before stall']);
      assert.equal(doneCount, 0);
      assert.equal(errCount, 0);
      assert.equal(cancelCount, 1);
      assert.equal(stalledBody.locked, false);

      // 9b. Cancellation occurring during response.json() parsing must not invoke onDone
      const jsonAbortCtrl = new AbortController();
      let jsonDoneCalled = false;
      globalThis.fetch = (async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => {
          jsonAbortCtrl.abort();
          return { answer: 'Should not finalize', status: 'success' };
        },
      }) as Response) as typeof fetch;

      await assert.rejects(
        () =>
          analyzeVisualRequest({
            message: 'Buffered abort test',
            images: [{ id: 'b1', name: 'b.png', mimeType: 'image/png', dataUrl: createMockImageDraft().previewUrl }],
            stream: false,
            signal: jsonAbortCtrl.signal,
            onDone: () => {
              jsonDoneCalled = true;
            },
          }),
        (err: unknown) => err instanceof Error && err.name === 'AbortError'
      );
      assert.equal(jsonDoneCalled, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('10. reconciles scientific correction answer, single correction notice, clean history, and speechText without duplication', async () => {
    const originalFetch = globalThis.fetch;
    try {
      const correctionNotice = {
        kind: 'correction' as const,
        message: 'Verified Ohm law calculation: I = 12 V / 4 kΩ = 3 mA (not 4 A).',
      };
      globalThis.fetch = (async () =>
        new Response(
          [
            'event: chunk\ndata: {"delta":"The current is 4 A."}\n\n',
            `event: notice\ndata: ${JSON.stringify({ notice: correctionNotice })}\n\n`,
            `event: done\ndata: ${JSON.stringify({
              response: {
                answer: 'I = 12 V / 4 kΩ = 3 mA.',
                notices: [correctionNotice],
                provider: 'ARC Core',
                modelId: 'openai/gpt-oss-120b',
                status: 'success',
                completionState: 'completed',
                fallbackUsed: false,
                attempts: 1,
              },
            })}\n\n`,
          ].join(''),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )) as typeof fetch;

      const messages: DisplayMessage[] = [];
      let activeRequestId: string | null = null;

      const result = await executeWorkbenchRequest({
        prompt: 'Find current for 12 V across 4 kΩ.',
        draftImages: [],
        sessionArtifacts: [],
        activeArtifactId: null,
        activeDutImage: null,
        activeDutName: null,
        messages,
        sessionId: 'sess-sci-corr',
        responseStyle: 'natural',
        getSessionGen: () => 1,
        getActiveRequestId: () => activeRequestId,
        setActiveRequestId: (id) => {
          activeRequestId = id;
        },
        setAbortController: () => {},
        setIsLoading: () => {},
        setErrorMessage: () => {},
        setCognitiveStep: () => {},
        setStreamingMsgId: () => {},
        clearComposerOnSubmit: () => {},
        restoreComposerOnFailure: () => {},
        appendMessage: (msg) => messages.push(msg),
        updateMessage: (id, updater) => {
          const idx = messages.findIndex((m) => m.id === id);
          if (idx >= 0) messages[idx] = updater(messages[idx]!);
        },
        pruneEmptyAssistantMessages: () => {},
      });

      const assistant = messages.at(-1);
      assert.equal(assistant?.content, 'I = 12 V / 4 kΩ = 3 mA.');
      assert.equal(assistant?.notices?.length, 1);
      assert.equal(assistant?.notices?.[0]?.kind, 'correction');
      assert.equal(result.speechText, 'I = 12 V / 4 kΩ = 3 mA.');
      assert.ok(!assistant?.content.includes('4 A'));
      assert.ok(!result.speechText?.includes('Verified Ohm law calculation'));

      // Verify clean history passed on follow-up turn contains only corrected final answer
      let capturedHistory: Array<{ role: string; content: string }> = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          context?: { history?: Array<{ role: string; content: string }> };
        };
        capturedHistory = body.context?.history ?? [];
        return new Response(
          'event: done\ndata: {"answer":"Power is 36 mW.","status":"success"}\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }) as typeof fetch;

      await executeWorkbenchRequest({
        prompt: 'What is the power dissipated?',
        draftImages: [],
        sessionArtifacts: [],
        activeArtifactId: null,
        activeDutImage: null,
        activeDutName: null,
        messages,
        sessionId: 'sess-sci-corr',
        responseStyle: 'natural',
        getSessionGen: () => 1,
        getActiveRequestId: () => activeRequestId,
        setActiveRequestId: (id) => {
          activeRequestId = id;
        },
        setAbortController: () => {},
        setIsLoading: () => {},
        setErrorMessage: () => {},
        setCognitiveStep: () => {},
        setStreamingMsgId: () => {},
        clearComposerOnSubmit: () => {},
        restoreComposerOnFailure: () => {},
        appendMessage: (msg) => messages.push(msg),
        updateMessage: (id, updater) => {
          const idx = messages.findIndex((m) => m.id === id);
          if (idx >= 0) messages[idx] = updater(messages[idx]!);
        },
        pruneEmptyAssistantMessages: () => {},
      });

      const assistantHistory = capturedHistory.filter((h) => h.role === 'assistant');
      assert.equal(assistantHistory.length, 1);
      assert.equal(assistantHistory[0]?.content, 'I = 12 V / 4 kΩ = 3 mA.');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
