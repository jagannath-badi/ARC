import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { ExtendedRequest, ExtendedResponse } from '../api/_lib/http.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';
import { clearRateLimitStateForTests, acquireInferenceSlot } from '../api/_lib/security/rateLimit.js';
import { validateRequestEnvelope } from '../api/_lib/security/validation.js';
import chatHandler from '../api/chat.js';
import analyzeHandler from '../api/analyze.js';
import healthHandler from '../api/health.js';
import {
  REQUEST_LIMITS,
  type EvidenceReference,
  type StructuredResponseBlock,
} from '../shared/contracts.js';
import { VISUAL_LIMITS, VISUAL_SCHEMA_VERSION } from '../shared/visualContracts.js';
import {
  combineEvidenceWithBudget,
} from '../src/utils/multimodalEnvelope.ts';
import { executeWorkbenchRequest } from '../src/utils/requestLifecycle.ts';
import {
  filterValidatedBlocks,
  reconcileStreamedAndFinalBlocks,
} from '../src/utils/workbenchState.ts';

function createMockRequest(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): ExtendedRequest {
  const emitter = new EventEmitter() as ExtendedRequest;
  emitter.method = options.method ?? 'POST';
  emitter.url = options.url ?? '/api/chat';
  emitter.headers = {
    host: 'localhost:5173',
    ...(options.headers ?? {}),
  };
  if (options.body !== undefined) {
    emitter.body = options.body;
  } else {
    queueMicrotask(() => {
      emitter.emit('end');
    });
  }
  return emitter;
}

function createMockResponse() {
  const headers: Record<string, string | string[]> = {};
  const chunks: string[] = [];
  const emitter = new EventEmitter();
  let writableEnded = false;

  const capture = {
    statusCode: 200,
    headers,
    bodyText: '',
    writableEnded: false,
    res: Object.assign(emitter, {
      statusCode: 200,
      setHeader(name: string, value: string | string[]) {
        headers[name.toLowerCase()] = value;
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()];
      },
      status(code: number) {
        capture.statusCode = code;
        capture.res.statusCode = code;
        return capture.res;
      },
      json(data: unknown) {
        headers['content-type'] = 'application/json';
        capture.bodyText = JSON.stringify(data);
        writableEnded = true;
        capture.writableEnded = true;
        return capture.res;
      },
      write(chunk: string | Buffer) {
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        capture.bodyText = chunks.join('');
        return true;
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        }
        capture.statusCode = capture.res.statusCode;
        capture.bodyText = chunks.join('');
        writableEnded = true;
        capture.writableEnded = true;
        return capture.res;
      },
      get writableEnded() {
        return writableEnded;
      },
    }) as unknown as ExtendedResponse,
  };
  return capture;
}

function createPngBase64(width = 8, height = 8): string {
  const crc32 = (buf: Uint8Array): number => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i]!;
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Uint8Array): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(Buffer.alloc((1 + width * 3) * height));
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', compressed), makeChunk('IEND', Buffer.alloc(0))]).toString('base64');
}



function makeCalcBlock(id: string): StructuredResponseBlock {
  return {
    id,
    category: 'engineering_calculator',
    title: `Calc ${id}`,
    payload: {
      schemaVersion: VISUAL_SCHEMA_VERSION,
      formulaId: 'elec_rc_cutoff_frequency',
      initialInputs: { R: '1 kΩ', C: '100 nF' },
    },
    fallbackText: `fc = 1.59 kHz (${id})`,
  };
}

function createMockGateway(): TextProviderGateway {
  return {
    getCapabilities: () => [],
    async executeText() {
      return {
        status: 'success',
        completionState: 'completed',
        answer: 'Mock replacement response.',
        provider: 'mock-gateway',
        modelId: 'mock-model',
        attempts: 1,
        fallbackUsed: false,
      };
    },
    async executeVision() {
      return {
        status: 'success',
        completionState: 'completed',
        answer: 'Mock replacement vision.',
        provider: 'mock-vision',
        modelId: 'mock-vision-model',
        attempts: 1,
        fallbackUsed: false,
      };
    },
  };
}

describe('ARC Phase 6 Task B — Security & Final Wiring Regressions', () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERCEL: process.env.VERCEL,
  };

  afterEach(() => {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    clearRateLimitStateForTests();
  });

  it('A6-02: enforces MAX_FALLBACK_CHARS, safe fallback text, and MAX_BLOCKS_PER_RESPONSE', () => {
    const oversizedFallback = {
      id: 'bad-1',
      category: 'comparison_card',
      payload: {},
      fallbackText: 'A'.repeat(10_000),
    } as unknown as StructuredResponseBlock;

    const unsafeFallback = {
      id: 'bad-2',
      category: 'comparison_card',
      payload: {},
      fallbackText: '<script>alert(1)</script> fallback',
    } as unknown as StructuredResponseBlock;

    const validFallback = {
      id: 'ok-fallback',
      category: 'comparison_card',
      payload: {},
      fallbackText: 'Safe concise fallback',
    } as unknown as StructuredResponseBlock;

    const filtered = filterValidatedBlocks([oversizedFallback, unsafeFallback, validFallback]);
    assert.deepEqual(
      filtered.map((b) => b.id),
      ['ok-fallback']
    );

    const tenBlocks = Array.from({ length: 10 }, (_, i) => makeCalcBlock(`blk-${i}`));
    const reconciled = reconcileStreamedAndFinalBlocks(tenBlocks.slice(0, 5), tenBlocks.slice(3, 10));
    assert.equal(reconciled.length, VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE);
    assert.deepEqual(
      reconciled.map((b) => b.id),
      ['blk-0', 'blk-1', 'blk-2', 'blk-3']
    );
  });

  it('A6-03: enforces aggregate evidence item and character budgets when combining pasted excerpts and session context', () => {
    const twelveItems: EvidenceReference[] = Array.from({ length: 12 }, (_, i) => ({
      artifactId: 'art-a',
      artifactName: 'pasted example',
      excerpt: `Excerpt ${i} ` + 'x'.repeat(100),
      extractionMethod: 'user_excerpt',
    }));

    const combined = combineEvidenceWithBudget(twelveItems, 'Older conversation context note');
    assert.equal(combined.evidence.length, REQUEST_LIMITS.MAX_EVIDENCE_ITEMS);
    assert.equal(combined.omittedSupplementalContext, true);
    assert.ok(
      combined.notices.some((n) => n.kind === 'limitation' && n.message.includes('omitted')),
      'Must emit truthful limitation notice when supplemental context is omitted'
    );

    const validated = validateRequestEnvelope({
      message: 'Summarize the excerpt',
      evidence: combined.evidence,
    });
    assert.equal(validated.ok, true, validated.ok ? '' : validated.error.message);
  });

  it('A6-04: restores failed attachment after composer clear without overwriting newly selected attachment', async () => {
    const fileA = new File(['abc'], 'schematicA.png', { type: 'image/png' });
    const fileB = new File(['xyz'], 'schematicB.png', { type: 'image/png' });

    // Simulate ref-backed composer state like useFileAttachment + App.tsx
    let currentAttachment: File | null = fileA;
    const restoreAttachment = (failed: File) => {
      if (currentAttachment) return false;
      currentAttachment = failed;
      return true;
    };

    let sessionGen = 0;
    let activeReqId: string | null = null;
    await executeWorkbenchRequest({
      prompt: 'Analyze schematic',
      draftImages: [{ file: fileA, previewUrl: 'blob:test-image' }],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages: [],
      sessionId: 's1',
      responseStyle: 'academic',
      getSessionGen: () => sessionGen,
      getActiveRequestId: () => activeReqId,
      setActiveRequestId: (id) => {
        activeReqId = id;
      },
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      setLastRetrievedChunks: () => {},
      clearComposerOnSubmit: () => {
        currentAttachment = null;
      },
      restoreComposerOnFailure: (_p, images) => {
        const failedFile = images[0]?.file;
        if (failedFile) restoreAttachment(failedFile);
      },
      appendMessage: () => {},
      updateMessage: () => {},
      pruneEmptyAssistantMessages: () => {},
      transport: {
        prepareImagePayloadForTransport: async () => ({
          dataUrl: `data:image/png;base64,${createPngBase64()}`,
          mimeType: 'image/png',
          sizeBytes: 128,
        }),
        analyzeVisualRequest: async () => {
          throw new Error('Network failure');
        },
        streamChatMessage: async () => {
          throw new Error('Network failure');
        },
      },
    });
    assert.equal(currentAttachment, fileA, 'Failed attachment should be restored after submit cleared it');

    // Now if user selects fileB while request fails, restore must NOT overwrite fileB
    currentAttachment = fileA;
    await executeWorkbenchRequest({
      prompt: 'Analyze schematic',
      draftImages: [{ file: fileA, previewUrl: 'blob:test-image' }],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages: [],
      sessionId: 's1',
      responseStyle: 'academic',
      getSessionGen: () => sessionGen,
      getActiveRequestId: () => activeReqId,
      setActiveRequestId: (id) => {
        activeReqId = id;
      },
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      setLastRetrievedChunks: () => {},
      clearComposerOnSubmit: () => {
        currentAttachment = null;
      },
      restoreComposerOnFailure: (_p, images) => {
        const failedFile = images[0]?.file;
        if (failedFile) restoreAttachment(failedFile);
      },
      appendMessage: () => {},
      updateMessage: () => {},
      pruneEmptyAssistantMessages: () => {},
      transport: {
        prepareImagePayloadForTransport: async () => ({
          dataUrl: `data:image/png;base64,${createPngBase64()}`,
          mimeType: 'image/png',
          sizeBytes: 128,
        }),
        analyzeVisualRequest: async () => {
          currentAttachment = fileB;
          throw new Error('Network failure');
        },
        streamChatMessage: async () => {
          currentAttachment = fileB;
          throw new Error('Network failure');
        },
      },
    });
    assert.equal(currentAttachment, fileB, 'Must not overwrite newly selected attachment');
  });

  it('B2: fails closed in synthetic production/serverless mode across chat, analyze, and health', async () => {
    process.env.NODE_ENV = 'production';
    process.env.VERCEL_ENV = 'production';

    const directSlot = acquireInferenceSlot(true);
    assert.equal(directSlot.allowed, false);
    if (!directSlot.allowed) {
      assert.equal(directSlot.status, 503);
      assert.equal(directSlot.code, 'RATE_LIMIT_UNAVAILABLE');
    }

    // /api/chat -> 503
    const chatRes = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: { 'content-type': 'application/json' },
        body: { message: 'Explain RC filter' },
      }),
      chatRes.res,
      { gateway: createMockGateway(), localWorkspace: true }
    );
    assert.equal(chatRes.statusCode, 503);
    assert.equal(JSON.parse(chatRes.bodyText).error_type, 'RATE_LIMIT_UNAVAILABLE');

    // /api/analyze -> 503
    const analyzeRes = createMockResponse();
    await analyzeHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/analyze',
        headers: { 'content-type': 'application/json' },
        body: { prompt: 'Check image', image: createPngBase64() },
      }),
      analyzeRes.res,
      { gateway: createMockGateway(), localWorkspace: true }
    );
    assert.equal(analyzeRes.statusCode, 503);
    assert.equal(JSON.parse(analyzeRes.bodyText).error_type, 'RATE_LIMIT_UNAVAILABLE');

    // /api/health -> 503 degraded with inference_ready: false
    const healthRes = createMockResponse();
    await healthHandler(createMockRequest({ method: 'GET', url: '/api/health' }), healthRes.res, true);
    assert.equal(healthRes.statusCode, 503);
    const healthBody = JSON.parse(healthRes.bodyText);
    assert.equal(healthBody.status, 'degraded');
    assert.equal(healthBody.inference_ready, false);
    assert.equal(healthBody.distributed_rate_limit_ready, false);
  });

  it('B3: strict privacy omits conversation context and session identifiers', async () => {
    let capturedEnvelope: Record<string, unknown> | null = null;
    await executeWorkbenchRequest({
      prompt: 'What is Ohm law?',
      draftImages: [],
      sessionArtifacts: [],
      activeArtifactId: null,
      activeDutImage: null,
      activeDutName: null,
      messages: [
        { id: 'u1', role: 'user', content: 'Previous sensitive question' },
        { id: 'a1', role: 'assistant', content: 'Previous sensitive answer' },
      ],
      sessionId: 'sensitive-session-id',
      responseStyle: 'academic',
      privacyMode: 'strict',
      getSessionGen: () => 0,
      getActiveRequestId: () => null,
      setActiveRequestId: () => {},
      setAbortController: () => {},
      setIsLoading: () => {},
      setErrorMessage: () => {},
      setCognitiveStep: () => {},
      setStreamingMsgId: () => {},
      setLastRetrievedChunks: () => {},
      clearComposerOnSubmit: () => {},
      restoreComposerOnFailure: () => {},
      appendMessage: () => {},
      updateMessage: () => {},
      pruneEmptyAssistantMessages: () => {},
      transport: {
        streamChatMessage: async (_msg, history, opts) => {
          capturedEnvelope = { history, sessionId: opts.sessionId, vaultContext: opts.vaultContext };
          opts.onDone?.({
            answer: 'V = I * R',
            provider: 'mock',
            model_id: 'auto',
            status: 'success',
            fallback_used: false,
            attempts: 1,
          });
        },
      },
    });
    assert.deepEqual(capturedEnvelope, {
      history: [],
      sessionId: undefined,
      vaultContext: undefined,
    });
  });
});
