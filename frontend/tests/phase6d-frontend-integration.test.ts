import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyzeVisualRequest,
  normalizeAssistantResponse,
  streamChatMessage,
} from '../src/api.js';
import {
  measureSerializedPayloadBytes,
  validateClientPayloadBudget,
} from '../src/utils/transportBudget.js';
import { HOSTING_LIMITS } from '../shared/contracts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createSseResponse(events: ReadonlyArray<{ event: string; data: unknown }>, status = 200): Response {
  const payload = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Split across odd boundaries to exercise SSE chunk fragmentation
      const mid = Math.floor(payload.length / 2);
      controller.enqueue(encoder.encode(payload.slice(0, mid)));
      controller.enqueue(encoder.encode(payload.slice(mid)));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('ARC Phase 6D — Active Frontend, Transport Budget & Multimodal Wiring', () => {
  it('validates serialized request byte size client-side before fetch and rejects oversized payloads', async () => {
    const small = { message: 'Calculate V = 5 V / 1 kΩ' };
    const smallCheck = validateClientPayloadBudget(small);
    assert.equal(smallCheck.ok, true);
    assert.equal(smallCheck.byteLength, measureSerializedPayloadBytes(small));

    const oversized = { message: 'x'.repeat(HOSTING_LIMITS.CLIENT_MAX_SERIALIZED_REQUEST_BYTES + 1024) };
    const bigCheck = validateClientPayloadBudget(oversized);
    assert.equal(bigCheck.ok, false);

    let fetchCalled = false;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    try {
      let caught: Error | null = null;
      await streamChatMessage(oversized.message, [], {
        onError: (err) => {
          caught = err;
        },
      });
      assert.equal(fetchCalled, false, 'Oversized request must be blocked before calling fetch');
      assert.ok(caught, 'Oversized payload must surface readable error');
      assert.match((caught as Error).message, /size|limit|exceeds/i);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('parses replacement ArcStreamEvent SSE protocol including blocks, notices, and normalized done response without retrying after streamed chunks', async () => {
    const prevFetch = globalThis.fetch;
    let fetchCount = 0;
    let capturedBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      fetchCount += 1;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return createSseResponse([
        { event: 'progress', data: { step: 'Executing deterministic ETC calculation...' } },
        { event: 'chunk', data: { delta: 'Cutoff frequency is 1.59 kHz.' } },
        {
          event: 'block',
          data: {
            block: {
              id: 'calc-1',
              category: 'engineering_calculator',
              title: 'RC Cutoff Calculator',
              payload: {
                schemaVersion: '1.0',
                formulaId: 'elec_rc_cutoff_frequency',
                initialInputs: { R: '1 kΩ', C: '100 nF' },
              },
              fallbackText: 'fc = 1.59 kHz',
            },
          },
        },
        { event: 'notice', data: { notice: { kind: 'limitation', message: 'Assumes ideal single-pole load.' } } },
        {
          event: 'done',
          data: {
            response: {
              answer: 'Cutoff frequency is 1.59 kHz.',
              blocks: [
                {
                  id: 'calc-1',
                  category: 'engineering_calculator',
                  title: 'RC Cutoff Calculator',
                  payload: {
                    schemaVersion: '1.0',
                    formulaId: 'elec_rc_cutoff_frequency',
                    initialInputs: { R: '1 kΩ', C: '100 nF' },
                  },
                  fallbackText: 'fc = 1.59 kHz',
                },
              ],
              notices: [{ kind: 'limitation', message: 'Assumes ideal single-pole load.' }],
              status: 'success',
              completionState: 'completed',
              provider: 'ARC Deterministic Computation',
              modelId: 'deterministic',
              routingMode: 'auto',
              attempts: 0,
              fallbackUsed: false,
              error: null,
            },
          },
        },
      ]);
    }) as typeof fetch;

    try {
      const steps: string[] = [];
      let text = '';
      const blocks: unknown[] = [];
      const notices: unknown[] = [];
      let doneRes: ReturnType<typeof normalizeAssistantResponse> | null = null;

      await streamChatMessage('Find cutoff for R = 1 kΩ, C = 100 nF', [], {
        style: 'academic',
        onStep: (s) => steps.push(s),
        onChunk: (c) => {
          text += c;
        },
        onBlock: (b) => blocks.push(b),
        onNotice: (n) => notices.push(n),
        onDone: (r) => {
          doneRes = r;
        },
      });

      assert.equal(fetchCount, 1);
      assert.equal(capturedBody?.['model'], 'auto');
      assert.equal((capturedBody as Record<string, unknown> | null)?.['provider'], undefined);
      assert.deepEqual(steps, ['Executing deterministic ETC calculation...']);
      assert.equal(text, 'Cutoff frequency is 1.59 kHz.');
      assert.equal(blocks.length, 1);
      assert.equal(notices.length, 1);
      assert.equal(doneRes?.completion_state, 'completed');
      assert.equal(doneRes?.blocks?.length, 1);
      assert.equal(doneRes?.notices?.length, 1);
      const withUsage = normalizeAssistantResponse({
        answer: 'Done',
        status: 'success',
        provider: 'mock',
        modelId: 'auto',
        usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
      });
      assert.deepEqual(withUsage.usage, { promptTokens: 12, completionTokens: 8, totalTokens: 20 });
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('submits multiple distinct or identical-bytes vision images with source associations to /api/analyze', async () => {
    const prevFetch = globalThis.fetch;
    let capturedEnvelope: Record<string, unknown> | null = null;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedEnvelope = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          answer: 'Inspected two image attachments.',
          status: 'success',
          completionState: 'completed',
          provider: 'ARC Vision',
          modelId: 'vision-model',
          routingMode: 'auto',
          attempts: 1,
          fallbackUsed: false,
          error: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const sameDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const res = await analyzeVisualRequest({
        message: 'Compare both attachments',
        images: [
          {
            id: 'img-a',
            name: 'board_a.png',
            dataUrl: sameDataUrl,
            mimeType: 'image/png',
            sourceRole: 'uploaded_image',
            sourceArtifactId: 'art-a',
          },
          {
            id: 'img-b',
            name: 'page_2.png',
            dataUrl: sameDataUrl,
            mimeType: 'image/png',
            sourceRole: 'uploaded_image',
            sourceArtifactId: 'art-second',
          },
        ],
        attachments: [
          { id: 'art-a', name: 'board_a.png', type: 'image', active: true },
          { id: 'art-second', name: 'manual.png', type: 'image', active: true },
        ],
      });

      assert.equal(res.status, 'success');
      assert.equal(capturedEnvelope?.['modality'], 'vision');
      assert.equal((capturedEnvelope?.['images'] as unknown[])?.length, 2);
      assert.equal(capturedEnvelope?.['provider'], undefined);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('removes legacy confidence-badge parser and unused confidence CSS from active UI', () => {
    const feedSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/DiagnosticFeed.tsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.resolve(__dirname, '../src/index.css'), 'utf8');
    assert.equal(feedSrc.includes('rehypeConfidenceBadges'), false);
    assert.equal(feedSrc.includes('VisualBlockRenderer'), true);
    assert.equal(cssSrc.includes('.badge-success'), false);
    assert.equal(cssSrc.includes('.badge-warm'), false);
    assert.equal(cssSrc.includes('.badge-danger'), false);
  });
});
