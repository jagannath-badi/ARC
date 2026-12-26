import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import analyzeHandler from '../api/analyze.js';
import chatHandler from '../api/chat.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';
import {
  executeHttpTurnResponse,
  handleStreamOrJsonCatchError,
} from '../api/_lib/streaming.js';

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

function createPngDataUrl(width = 64, height = 64): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(Buffer.alloc(width * 3 + 1));
  return `data:image/png;base64,${Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')}`;
}

function createMockReq(body: unknown, headers: Record<string, string> = {}, url = '/api/analyze') {
  return {
    method: 'POST',
    url,
    headers: {
      origin: 'http://localhost:5173',
      host: 'localhost:5173',
      'content-type': 'application/json',
      ...headers,
    },
    body,
  };
}

function createMockRes() {
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  const listeners = new Map<string, Set<() => void>>();
  let jsonCalledAfterSseHeaders = false;

  return {
    statusCode: 200,
    writableEnded: false,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    writeHead(code: number) {
      this.statusCode = code;
    },
    write(chunk: string) {
      if (
        headers['content-type']?.includes('text/event-stream') &&
        chunk.trimStart().startsWith('{')
      ) {
        jsonCalledAfterSseHeaders = true;
      }
      chunks.push(chunk);
      return true;
    },
    end(chunk?: string) {
      if (chunk) {
        this.write(chunk);
      }
      this.writableEnded = true;
    },
    on(event: string, cb: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(cb);
      listeners.set(event, set);
    },
    off(event: string, cb: () => void) {
      listeners.get(event)?.delete(cb);
    },
    triggerClose() {
      for (const cb of listeners.get('close') ?? []) {
        cb();
      }
    },
    getEvents() {
      const raw = chunks.join('');
      return raw
        .split('\n\n')
        .map((frame) => frame.trim())
        .filter(Boolean)
        .map((frame) => {
          const eventMatch = frame.match(/^event:\s*(.+)$/m);
          const dataMatch = frame.match(/^data:\s*(.+)$/m);
          return {
            event: eventMatch?.[1]?.trim() ?? '',
            data: dataMatch?.[1] ? (JSON.parse(dataMatch[1]) as Record<string, unknown>) : {},
          };
        });
    },
    getBodyText() {
      return chunks.join('');
    },
    getHeaders() {
      return headers;
    },
    didSendJsonAfterSseHeaders() {
      return jsonCalledAfterSseHeaders;
    },
  };
}

function createSseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('ARC Stage 1B.1 — Backend Streaming Unification', () => {
  it('streams multimodal SSE chunks through /api/analyze while preserving non-streaming JSON compatibility', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-stream',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-stream-model',
    });

    const seenStreamFlags: boolean[] = [];
    const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { stream?: boolean };
        seenStreamFlags.push(Boolean(body.stream));
        if (body.stream) {
          return createSseResponse([
            'data: {"choices":[{"delta":{"content":"Observed R1 = 1 kΩ "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"and R2 = 2 kΩ."}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":10,"total_tokens":40}}\n\n',
            'data: [DONE]\n\n',
          ]);
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Buffered JSON observation.' }, finish_reason: 'stop' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [visionAdapter] });
    const pngDataUrl = createPngDataUrl();

    // 1. Streaming multimodal request
    const sseRes = createMockRes();
    await analyzeHandler(
      createMockReq({
        message: 'Identify visible resistors.',
        images: [{ id: 'v1', name: 'circuit.png', dataUrl: pngDataUrl }],
        stream: true,
      }) as never,
      sseRes as never,
      { localWorkspace: true, gateway: gw }
    );

    assert.equal(seenStreamFlags[0], true);
    assert.equal(sseRes.getHeaders()['content-type'], 'text/event-stream');
    const events = sseRes.getEvents();
    const chunkDeltas = events.filter((e) => e.event === 'chunk').map((e) => e.data.delta);
    assert.deepEqual(chunkDeltas, ['Observed R1 = 1 kΩ ', 'and R2 = 2 kΩ.']);
    const terminalDone = events.at(-1);
    assert.equal(terminalDone?.event, 'done');
    const doneResponse = terminalDone?.data.response as { answer: string } | undefined;
    assert.equal(doneResponse?.answer, 'Observed R1 = 1 kΩ and R2 = 2 kΩ.');

    // 2. Non-streaming compatibility preserved
    const jsonRes = createMockRes();
    await analyzeHandler(
      createMockReq({
        message: 'Identify visible resistors.',
        images: [{ id: 'v2', name: 'circuit.png', dataUrl: pngDataUrl }],
      }) as never,
      jsonRes as never,
      { localWorkspace: true, gateway: gw }
    );
    assert.equal(seenStreamFlags[1], false);
    assert.equal(jsonRes.getHeaders()['content-type'], 'application/json');
    const parsedJson = JSON.parse(jsonRes.getBodyText()) as { status: string; answer: string };
    assert.equal(parsedJson.status, 'success');
    assert.equal(parsedJson.answer, 'Buffered JSON observation.');
  });

  it('prevents fallback after partial multimodal stream delivery and emits consistent terminal error with partialText', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-partial',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-partial, vis-secondary',
    });

    const attemptedModels: string[] = [];
    const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        attemptedModels.push(body.model);
        // Emits partial chunk then closes prematurely without [DONE] or finish_reason
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"Partial schematic reading"}}]}\n\n',
        ]);
      },
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [visionAdapter] });
    const res = createMockRes();

    await analyzeHandler(
      createMockReq({
        message: 'Read schematic values.',
        images: [{ id: 'vp1', name: 's.png', dataUrl: createPngDataUrl() }],
        stream: true,
      }) as never,
      res as never,
      { localWorkspace: true, gateway: gw }
    );

    assert.deepEqual(attemptedModels, ['vis-partial']);
    const events = res.getEvents();
    const chunks = events.filter((e) => e.event === 'chunk').map((e) => e.data.delta);
    assert.deepEqual(chunks, ['Partial schematic reading']);
    const terminal = events.at(-1);
    assert.equal(terminal?.event, 'error');
    assert.equal(terminal?.data.completionState, 'interrupted');
    assert.equal(terminal?.data.partialText, 'Partial schematic reading');
  });

  it('emits terminal SSE error (never sendJson) when an unexpected exception occurs mid-stream in chat or analyze', async () => {
    const throwingGateway: TextProviderGateway = {
      getCapabilities: () => [],
      async executeText() {
        throw new Error('Unexpected adapter crash');
      },
      async executeVision() {
        throw new Error('Unexpected vision crash');
      },
    };

    const chatRes = createMockRes();
    await chatHandler(
      createMockReq({ message: 'Explain op-amp slew rate.', stream: true }, {}, '/api/chat') as never,
      chatRes as never,
      { localWorkspace: true, gateway: throwingGateway }
    );
    assert.equal(chatRes.didSendJsonAfterSseHeaders(), false);
    assert.equal(chatRes.writableEnded, true);
    assert.equal(chatRes.getEvents().at(-1)?.event, 'error');

    const analyzeRes = createMockRes();
    await analyzeHandler(
      createMockReq({
        message: 'Read diagram.',
        images: [{ id: 'vi', name: 's.png', dataUrl: createPngDataUrl() }],
        stream: true,
      }) as never,
      analyzeRes as never,
      { localWorkspace: true, gateway: throwingGateway }
    );
    assert.equal(analyzeRes.didSendJsonAfterSseHeaders(), false);
    assert.equal(analyzeRes.writableEnded, true);
    assert.equal(analyzeRes.getEvents().at(-1)?.event, 'error');
  });

  it('cancels and releases upstream SSE reader on client disconnect/interruption', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-reader',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-reader',
    });

    let streamCancelled = false;
    let capturedBody: ReadableStream<Uint8Array> | undefined;

    const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        const encoder = new TextEncoder();
        capturedBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Chunk 1 "}}]}\n\n')
            );
            // Leave stream open pending next read
          },
          cancel() {
            streamCancelled = true;
          },
        });
        return new Response(capturedBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });

    const gw = createProviderGateway({ config: cfg, visionAdapters: [visionAdapter] });
    const res = createMockRes();

    const runPromise = analyzeHandler(
      createMockReq({
        message: 'Inspect circuit.',
        images: [{ id: 'vr', name: 's.png', dataUrl: createPngDataUrl() }],
        stream: true,
      }) as never,
      res as never,
      { localWorkspace: true, gateway: gw }
    );

    await new Promise((r) => setTimeout(r, 25));
    res.triggerClose();
    await runPromise;

    assert.equal(streamCancelled, true);
    assert.equal(capturedBody?.locked, false);
  });

  it('enforces pre-dispatch deadline check after request serialization', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-ser-deadline',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-ser-model',
    });

    let fetchCalls = 0;
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Should not dispatch' }, finish_reason: 'stop' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });

    // Create a history item whose getter/content blocks synchronously during JSON.stringify serialization
    const slowTurn = {
      role: 'user' as const,
      get content(): string {
        const start = Date.now();
        while (Date.now() - start < 35) {
          // Simulate slow serialization consuming a 15ms timeout budget
        }
        return 'Delayed serialized turn';
      },
    };

    const res = await gw.executeText(
      {
        systemPrompt: 'sys',
        history: [slowTurn],
        userPrompt: 'Explain BJT.',
        stream: false,
        timeoutMs: 15,
      },
      {}
    );

    assert.equal(fetchCalls, 0);
    assert.equal(res.status, 'error');
    assert.equal(res.error?.code, 'TIMEOUT');
  });

  it('does not hang when upstream reader.cancel() never settles and still releases reader lock', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-hang-cancel',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-hang-cancel-model',
    });

    let capturedBody: ReadableStream<Uint8Array> | undefined;
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () => {
        const encoder = new TextEncoder();
        capturedBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First"}}]}\n\n'));
          },
          cancel() {
            // Intentionally never resolves
            return new Promise<void>(() => undefined);
          },
        });
        return new Response(capturedBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });

    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 25);

    const t0 = Date.now();
    const res = await gw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: true, timeoutMs: 2_000 },
      {},
      ac.signal
    );
    const elapsed = Date.now() - t0;

    assert.equal(res.status, 'error');
    assert.equal(res.error?.code, 'ABORTED');
    assert.equal(capturedBody?.locked, false);
    assert.ok(elapsed < 1_000, `Expected bounded cancel cleanup, took ${elapsed}ms`);
  });

  it('enforces exactly-once terminal events, ignores post-termination callbacks, and preserves partialText on mid-stream throw', async () => {
    // 1. Duplicate terminal callbacks + outer catch after done must not emit second terminal event
    const gwDup: TextProviderGateway = {
      getCapabilities: () => [],
      async executeText(_req, callbacks) {
        callbacks.onChunk?.('Hello ');
        callbacks.onChunk?.('world.');
        return {
          status: 'success',
          answer: 'Hello world.',
          provider: 'p',
          modelId: 'm',
          completionState: 'completed',
          attempts: 1,
          fallbackUsed: false,
        };
      },
    };

    const resDup = createMockRes();
    const acDup = new AbortController();
    const streamState = await executeHttpTurnResponse({
      res: resDup as never,
      envelope: { message: 'Explain Ohm law.', stream: true },
      wantsStream: true,
      gateway: gwDup,
      abortController: acDup,
      mapErrorStatusCode: () => 500,
    });
    // Simulate outer catch firing after normal completion
    handleStreamOrJsonCatchError({
      res: resDup as never,
      wantsStream: true,
      err: new Error('Late post-done error'),
      errorType: 'SERVER_ERROR',
      providerName: 'ARC',
      messagePrefix: 'Err',
      streamState,
    });
    const dupEvents = resDup.getEvents();
    const terminalEvents = dupEvents.filter((e) => e.event === 'done' || e.event === 'error');
    assert.equal(terminalEvents.length, 1);
    assert.equal(terminalEvents[0]?.event, 'done');

    // 2. Unexpected exception after partial chunk delivery must preserve partialText & interrupted state
    const gwPartialThrow: TextProviderGateway = {
      getCapabilities: () => [],
      async executeText(_req, callbacks) {
        callbacks.onChunk?.('Partial calculation ');
        throw new Error('Socket reset mid-stream');
      },
    };
    const resPartial = createMockRes();
    await chatHandler(
      createMockReq({ message: 'Explain KVL.', stream: true }, {}, '/api/chat') as never,
      resPartial as never,
      { localWorkspace: true, gateway: gwPartialThrow }
    );
    const partialEvents = resPartial.getEvents();
    const lastErr = partialEvents.at(-1);
    assert.equal(lastErr?.event, 'error');
    assert.equal(lastErr?.data.completionState, 'interrupted');
    assert.equal(lastErr?.data.partialText, 'Partial calculation ');
    const lastErrPayload = lastErr?.data.error as { afterPartialStream: boolean } | undefined;
    assert.equal(lastErrPayload?.afterPartialStream, true);
  });

  it('normalizes analyze.ts stream flag consistently when Accept: text/event-stream conflicts with body.stream=false', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-conflict',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-conflict-model',
    });

    const seenStreamFlags: boolean[] = [];
    const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { stream?: boolean };
        seenStreamFlags.push(Boolean(body.stream));
        if (body.stream) {
          return createSseResponse([
            'data: {"choices":[{"delta":{"content":"Streamed despite body.stream=false"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Buffered JSON.' }, finish_reason: 'stop' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [visionAdapter] });

    const res = createMockRes();
    await analyzeHandler(
      createMockReq(
        {
          message: 'Inspect.',
          images: [{ id: 'vc1', name: 's.png', dataUrl: createPngDataUrl() }],
          stream: false,
        },
        { accept: 'text/event-stream' }
      ) as never,
      res as never,
      { localWorkspace: true, gateway: gw }
    );

    assert.equal(seenStreamFlags[0], true);
    assert.equal(res.getHeaders()['content-type'], 'text/event-stream');
    assert.equal(res.getEvents().at(-1)?.event, 'done');
  });

  it('enforces vision deadline before message assembly and stops on [DONE] without EOF or mid-buffer cancellation', async () => {
    // 1. Vision assembly deadline exhaustion
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-asm',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-asm-model',
    });
    let visFetchCalls = 0;
    const visAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        visFetchCalls += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Nope' } }] }), { status: 200 });
      },
    });
    const slowHistTurn = {
      role: 'user' as const,
      get content(): string {
        const start = Date.now();
        while (Date.now() - start < 35) {
          // Consume 15ms vision budget during message assembly
        }
        return 'Slow vision history';
      },
    };
    await assert.rejects(
      () =>
        visAdapter.generateVision(
          {
            systemPrompt: 's',
            history: [slowHistTurn],
            userPrompt: 'u',
            images: [{ id: 'va1', name: 's.png', mimeType: 'image/png', base64: 'AAAA' }],
            stream: false,
            timeoutMs: 15,
          },
          {}
        ),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'TIMEOUT'
    );
    assert.equal(visFetchCalls, 0);

    // 2. [DONE] without EOF resolves immediately and preserves usage metadata
    const textCfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-done-no-eof',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-done-model',
    });
    let doneBody: ReadableStream<Uint8Array> | undefined;
    const doneAdapter = createOpenAiCompatibleAdapter(textCfg.text, {
      fetchImpl: async () => {
        const encoder = new TextEncoder();
        doneBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"Done answer."}}]}\n\n' +
                  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\n' +
                  'data: [DONE]\n\n'
              )
            );
            // Intentionally do NOT call controller.close() (no EOF)
          },
        });
        return new Response(doneBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    const doneGw = createProviderGateway({ config: textCfg, textAdapters: [doneAdapter] });
    const doneRes = await doneGw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: true, timeoutMs: 2_000 },
      {}
    );
    assert.equal(doneRes.status, 'success');
    assert.equal(doneRes.answer, 'Done answer.');
    assert.deepEqual(doneRes.usage, { promptTokens: 12, completionTokens: 4, totalTokens: 16 });
    assert.equal(doneBody?.locked, false);

    // 3. Cancellation between buffered SSE frames stops before processing subsequent frames
    const cancelAc = new AbortController();
    const receivedDeltas: string[] = [];
    const bufCancelAdapter = createOpenAiCompatibleAdapter(textCfg.text, {
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"delta":{"content":"Frame1 "}}]}\n\n' +
            'data: {"choices":[{"delta":{"content":"Frame2 "}}]}\n\n' +
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
            'data: [DONE]\n\n',
        ]),
    });
    const bufGw = createProviderGateway({ config: textCfg, textAdapters: [bufCancelAdapter] });
    const bufRes = await bufGw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: true, timeoutMs: 2_000 },
      {
        onChunk(delta) {
          receivedDeltas.push(delta);
          cancelAc.abort();
        },
      },
      cancelAc.signal
    );
    assert.deepEqual(receivedDeltas, ['Frame1 ']);
    assert.equal(bufRes.status, 'error');
    assert.equal(bufRes.error?.code, 'ABORTED');
  });
});
