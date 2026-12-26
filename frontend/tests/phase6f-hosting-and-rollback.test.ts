/**
 * ARC Phase 6F — Hosting Limits & Deployment Telemetry
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, describe, it } from 'node:test';
import type { ExtendedRequest, ExtendedResponse } from '../api/_lib/http.js';
import chatHandler from '../api/chat.js';
import analyzeHandler from '../api/analyze.js';
import healthHandler from '../api/health.js';
import { clearRateLimitStateForTests } from '../api/_lib/security/rateLimit.js';
import { ARTIFACT_VALIDATION_LIMITS } from '../api/_lib/multimodal/index.js';
import { HOSTING_LIMITS } from '../shared/contracts.js';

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

function createMockResponse(): MockResponseCapture {
  const headers: Record<string, string | string[]> = {};
  const chunks: string[] = [];
  const emitter = new EventEmitter();

  let writableEnded = false;
  const capture: MockResponseCapture = {
    statusCode: 200,
    headers,
    bodyText: '',
    writableEnded: false,
    res: Object.assign(emitter, {
      status(code: number) {
        capture.statusCode = code;
        return capture.res;
      },
      json(data: unknown) {
        capture.bodyText = JSON.stringify(data);
        writableEnded = true;
        capture.writableEnded = true;
        return capture.res;
      },
      setHeader(name: string, value: string | string[]) {
        headers[name.toLowerCase()] = value;
      },
      write(chunk: string | Buffer) {
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        return true;
      },
      end(chunk?: string | Buffer) {
        if (chunk) {
          chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        }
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

describe('ARC Phase 6F — Hosting Limits & Deployment Telemetry', () => {
  afterEach(clearRateLimitStateForTests);

  it('respects Vercel Hobby 4.5 MB request body limits across server and client budgets', () => {
    assert.ok(
      HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES <= 4_000_000,
      `MAX_SERIALIZED_REQUEST_BYTES (${HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES}) exceeds conservative 4.0 MB bound`
    );
    assert.ok(
      HOSTING_LIMITS.CLIENT_MAX_SERIALIZED_REQUEST_BYTES <= HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES,
      'Client budget must not exceed server budget'
    );
    assert.ok(
      ARTIFACT_VALIDATION_LIMITS.MAX_TOTAL_IMAGE_BYTES * (4 / 3) < HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES,
      'Base64-expanded max image payload must fit inside MAX_SERIALIZED_REQUEST_BYTES'
    );
  });

  it('reports local inference availability and channel configuration on /api/health', async () => {
    const req = createMockRequest({ method: 'GET', url: '/api/health' });
    const res = createMockResponse();
    await healthHandler(req, res.res, true);
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.bodyText);
    assert.equal(body.inference_ready, true);
    assert.equal(typeof body.rate_limit_mode, 'string');
    assert.equal(body.distributed_rate_limit_ready, false);
    assert.deepEqual(Object.keys(body.channels), ['text', 'vision']);
    assert.equal('backend_mode' in body, false);
    assert.equal('models' in body, false);
  });

  it('blocks direct inference and preserves forbidden-key rejection in the local workspace', async () => {
    const unauthChat = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: { 'content-type': 'application/json' },
        body: { message: 'Explain Ohm law' },
      }),
      unauthChat.res
    );
    assert.equal(unauthChat.statusCode, 503);

    const unauthAnalyze = createMockResponse();
    await analyzeHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/analyze',
        headers: { 'content-type': 'application/json' },
        body: { prompt: 'Analyze circuit' },
      }),
      unauthAnalyze.res
    );
    assert.equal(unauthAnalyze.statusCode, 503);

    const forgedChat = createMockResponse();
    await chatHandler(
      createMockRequest({
        method: 'POST',
        url: '/api/chat',
        headers: {
          'content-type': 'application/json',
        },
        body: { message: 'Hello', userId: 'spoofed-user' },
      }),
      forgedChat.res,
      { localWorkspace: true }
    );
    assert.equal(forgedChat.statusCode, 400);
    const forgedBody = JSON.parse(forgedChat.bodyText);
    assert.equal(forgedBody.error.code, 'VALIDATION_ERROR');
  });
});
