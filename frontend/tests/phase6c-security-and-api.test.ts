import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { ExtendedRequest, ExtendedResponse } from '../api/_lib/http.js';
import chatHandler from '../api/chat.js';
import analyzeHandler from '../api/analyze.js';
import healthHandler from '../api/health.js';
import { clearRateLimitStateForTests } from '../api/_lib/security/rateLimit.js';
import { ARTIFACT_VALIDATION_LIMITS } from '../api/_lib/multimodal/index.js';
import { HOSTING_LIMITS } from '../shared/contracts.js';
import type { TextProviderGateway } from '../api/_lib/providers/types.js';

interface MockResponseCapture {
  statusCode: number;
  headers: Record<string, string | string[]>;
  bodyText: string;
  writableEnded: boolean;
  res: ExtendedResponse;
}

function createMockRequest(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawText?: string;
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
  }
  if (options.rawText !== undefined) {
    const raw = options.rawText;
    queueMicrotask(() => {
      emitter.emit('data', Buffer.from(raw, 'utf8'));
      emitter.emit('end');
    });
  } else if (options.body === undefined) {
    queueMicrotask(() => {
      emitter.emit('end');
    });
  }
  return emitter;
}

function createMockResponse(): MockResponseCapture {
  const headers: Record<string, string | string[]> = {};
  const chunks: string[] = [];
  const emitter = new EventEmitter();

  const capture: MockResponseCapture = {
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
        const serialized = JSON.stringify(data);
        chunks.push(serialized);
        capture.bodyText = chunks.join('');
        capture.writableEnded = true;
        capture.res.writableEnded = true;
        emitter.emit('finish');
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
        capture.writableEnded = true;
        capture.res.writableEnded = true;
        emitter.emit('finish');
        return capture.res;
      },
    }) as unknown as ExtendedResponse,
  };

  return capture;
}

function createPngBase64(width = 16, height = 16): string {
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

function createMockTextAndVisionGateway(): TextProviderGateway {
  return {
    getCapabilities() {
      return [];
    },
    async executeText(req, callbacks) {
      if (req.stream) {
        callbacks?.onStep?.('Streaming mock response...');
        callbacks?.onChunk?.('Mock answer: ');
        callbacks?.onChunk?.('Ohm law is V = I * R.');
      }
      return {
        status: 'success',
        completionState: 'completed',
        answer: 'Mock answer: Ohm law is V = I * R.',
        provider: 'mock-openai-compatible',
        modelId: 'mock-text',
        attempts: 1,
        fallbackUsed: false,
      };
    },
    async executeVision(req, callbacks) {
      callbacks?.onStep?.('Inspecting mock image...');
      return {
        status: 'success',
        completionState: 'completed',
        answer: `Observed ${req.images.length} image(s) safely.`,
        provider: 'mock-vision',
        modelId: 'mock-vision-model',
        attempts: 1,
        fallbackUsed: false,
      };
    },
  };
}

describe('ARC Phase 6C — Local Access, Rate Limiting, Request Validation & Secure API Cutover', () => {
  it('rejects cross-origin requests and client identity/provider overrides, wrong Content-Type, and oversized bodies on /api/chat and /api/analyze', async () => {
    clearRateLimitStateForTests();

    // Cross-origin browser request rejected
    const csrfRes = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example.test',
          host: 'arc.example.com',
        },
        body: { message: 'Hello' },
      }),
      csrfRes.res,
      { localWorkspace: true }
    );
    assert.equal(csrfRes.statusCode, 403);

    // 4. Wrong Content-Type -> 415
    const wrongType = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'text/plain',
        },
        rawText: '{"message":"Hello"}',
      }),
      wrongType.res
    );
    assert.equal(wrongType.statusCode, 415);

    // 5. Oversized request body (> MAX_SERIALIZED_REQUEST_BYTES) -> 413
    const hugeRaw = JSON.stringify({
      message: 'x'.repeat(HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES + 1024),
    });
    const tooBigRes = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
        },
        rawText: hugeRaw,
      }),
      tooBigRes.res
    );
    assert.equal(tooBigRes.statusCode, 413);

    // 6. Forged userId / provider / model_id rejected -> 400
    const spoofedId = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
        },
        body: { message: 'Hello', userId: 'victim-user', model: 'auto' },
      }),
      spoofedId.res,
      { localWorkspace: true }
    );
    assert.equal(spoofedId.statusCode, 400);

    const overrideProvider = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
        },
        body: { message: 'Hello', provider: 'evil-proxy' },
      }),
      overrideProvider.res,
      { localWorkspace: true }
    );
    assert.equal(overrideProvider.statusCode, 400);
  });

  it('rejects document attachments on chat, image envelopes, and legacy-shaped image requests before inference', async () => {
    clearRateLimitStateForTests();
    const png = createPngBase64();
    const image = { id: 'image-1', name: 'circuit.png', mimeType: 'image/png', base64: png };
    const gateway = {
      ...createMockTextAndVisionGateway(),
      executeText: async () => assert.fail('Unexpected text inference'),
      executeVision: async () => assert.fail('Unexpected vision inference'),
    };
    const invalidAttachments = [
      { type: 'pdf', mimeType: 'application/pdf' },
      { type: 'text', mimeType: 'text/plain' },
      { type: 'markdown', mimeType: 'text/markdown' },
      { type: 'image', mimeType: 'application/pdf' },
    ];
    for (const [idx, metadata] of invalidAttachments.entries()) {
      const attachments = [{ id: 'old-file', name: 'old-file', ...metadata }];
      for (const [handler, url, shape] of [
        [chatHandler, '/api/chat', {}],
        [analyzeHandler, '/api/analyze', { images: [image] }],
        [analyzeHandler, '/api/analyze', { image: png, mime_type: 'image/png' }],
      ] as const) {
        clearRateLimitStateForTests();
        const response = createMockResponse();
        await handler(createMockRequest({
          url,
          headers: { 'content-type': 'application/json' },
          body: { message: 'Inspect this attachment', ...shape, attachments },
        }), response.res, { gateway, localWorkspace: true });
        assert.equal(response.statusCode, 400, `${url}, invalid attachment ${idx}`);
      }
    }

    for (const body of [
      { images: [{ ...image, sourceRole: 'rendered_pdf_page', pageNumber: 1 }] },
      { image: png, mime_type: 'image/png', document_evidence: 'old extracted text' },
      { images: [{ ...image, base64: Buffer.from('%PDF-1.4').toString('base64') }] },
    ]) {
      clearRateLimitStateForTests();
      const response = createMockResponse();
      await analyzeHandler(createMockRequest({
        url: '/api/analyze',
        headers: { 'content-type': 'application/json' },
        body: { message: 'Inspect this attachment', ...body },
      }), response.res, { gateway, localWorkspace: true });
      assert.equal(response.statusCode, 400);
    }
    clearRateLimitStateForTests();
  });

  it('sends distinct uploaded images to mocked vision with their validated source IDs', async () => {
    clearRateLimitStateForTests();
    const attachments = ['schematic.png', 'scope.png'].map((name, index) => ({
      id: `artifact-${index}`, name, type: 'image', mimeType: 'image/png', active: true,
    }));
    const images = attachments.map(({ id, name, mimeType }, index) => ({
      id: `image-${index}`, name, mimeType, base64: createPngBase64(index + 1, 1),
      sourceRole: 'uploaded_image', sourceArtifactId: id,
    }));
    const response = createMockResponse();
    const mock = createMockTextAndVisionGateway();
    await analyzeHandler(createMockRequest({
      url: '/api/analyze',
      headers: { 'content-type': 'application/json' },
      body: { message: 'Compare these images', attachments, images },
    }), response.res, {
      localWorkspace: true,
      gateway: {
        ...mock,
        async executeVision(req, callbacks) {
          assert.deepEqual(req.images.map((image) => image.name), attachments.map((item) => item.name));
          for (const attachment of attachments) {
            assert.ok(req.userPrompt.includes(`artifactId=${attachment.id}`));
          }
          return mock.executeVision!(req, callbacks);
        },
      },
    });
    assert.equal(response.statusCode, 200);
    assert.match(response.bodyText, /Observed 2 image/);
    clearRateLimitStateForTests();
  });

  it('executes /api/chat and /api/analyze with mocked gateway, enforces rate limits, and preserves Vercel hosting limits', async () => {
    clearRateLimitStateForTests();

    const gateway = createMockTextAndVisionGateway();

    // Verify hosting image limits stay strictly below Vercel's 4.5 MB request body ceiling
    assert.ok(HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES <= 4_200_000);
    assert.ok(
      Math.ceil((ARTIFACT_VALIDATION_LIMITS.MAX_TOTAL_IMAGE_BYTES * 4) / 3) <
        HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES
    );

    // Deterministic calculation through /api/chat streaming endpoint
    const streamRes = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
        },
        body: {
          message: 'Calculate cutoff frequency for R = 1 kΩ and C = 100 nF and plot the low-pass response',
          model: 'auto',
          stream: true,
        },
      }),
      streamRes.res,
      { gateway, localWorkspace: true }
    );
    assert.equal(streamRes.statusCode, 200);
    assert.match(streamRes.bodyText, /event: block/);
    assert.match(streamRes.bodyText, /event: done/);
    assert.match(streamRes.bodyText, /scientific_chart/);

    // Vision request through /api/analyze replacement path
    const visionRes = createMockResponse();
    await analyzeHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/analyze',
        headers: {
          'content-type': 'application/json',
        },
        body: {
          message: 'Identify the component in this image',
          model: 'auto',
          images: [
            {
              id: 'img-1',
              name: 'circuit.png',
              mimeType: 'image/png',
              base64: createPngBase64(),
              sourceRole: 'uploaded_image',
            },
          ],
        },
      }),
      visionRes.res,
      { gateway, localWorkspace: true }
    );
    assert.equal(visionRes.statusCode, 200);
    const visionJson = JSON.parse(visionRes.bodyText) as { status: string; answer: string };
    assert.equal(visionJson.status, 'success');
    assert.match(visionJson.answer, /Observed 1 image/);

    // Health reports access and channel configuration
    const healthRes = createMockResponse();
    await healthHandler(createMockRequest({ method: 'GET', url: '/api/health' }), healthRes.res, true);
    assert.equal(healthRes.statusCode, 200);
    const healthJson = JSON.parse(healthRes.bodyText);
    assert.equal(healthJson.inference_ready, true);
    assert.ok(healthJson.rate_limit_mode);
    assert.deepEqual(Object.keys(healthJson.channels), ['text', 'vision']);

    // Rate-limit enforcement
    let hitRateLimit = false;
    for (let i = 0; i < 30; i++) {
      const r = createMockResponse();
      await chatHandler(
        createMockRequest({
          method: 'POST',
          url: '/api/chat',
          headers: {
            'content-type': 'application/json',
          },
          body: { message: 'Hi', stream: false },
        }),
        r.res,
        { gateway, localWorkspace: true }
      );
      if (r.statusCode === 429) {
        hitRateLimit = true;
        assert.ok(r.headers['retry-after'], '429 response must include Retry-After header');
        break;
      }
    }
    assert.equal(hitRateLimit, true, 'Repeated requests must hit local workspace rate limit');
  });
});

