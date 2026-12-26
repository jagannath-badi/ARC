import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcStreamEvent } from '../shared/contracts.js';
import { getDefaultKnowledgeIndex, retrieveAcademicKnowledge } from '../api/_lib/knowledge/index.js';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../api/_lib/providers/openaiCompatibleAdapter.js';
import { validateRequestEnvelope } from '../api/_lib/security/validation.js';
import type { VerificationSummary } from '../api/_lib/verification/types.js';

import { deflateSync } from 'node:zlib';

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

function createPngDataUrl(width = 120, height = 80): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(Buffer.alloc(Math.min(width, 64) * 3 + 1));
  const buf = Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function createSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(encoder.encode(ch));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('ARC Phase 4 — Vision Execution, Modality Routing, and Practical Engineering', () => {
  it('routes modalities accurately across text, deterministic calc, image, pasted excerpts, combined, and missing/unsupported vision', async () => {
    const pngDataUrl = createPngDataUrl(240, 180);
    const fullConfig = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'text-key',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-model',
      ARC_VISION_API_KEY: 'vision-key',
      ARC_VISION_BASE_URL: 'https://vision.example.test/v1',
      ARC_VISION_MODELS: 'vis-model-1, vis-model-2',
    });

    const recordedCalls: Array<{ channel: 'text' | 'vision'; url: string; body: Record<string, unknown> }> = [];
    const textAdapter = createOpenAiCompatibleAdapter(fullConfig.text, {
      fetchImpl: async (url, init) => {
        recordedCalls.push({
          channel: 'text',
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Text answer.' }, finish_reason: 'stop' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const visionAdapter = createOpenAiCompatibleVisionAdapter(fullConfig.vision, {
      fetchImpl: async (url, init) => {
        recordedCalls.push({
          channel: 'vision',
          url: String(url),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Observed resistor bands; markings partially blurred.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    const gateway = createProviderGateway({
      config: fullConfig,
      textAdapters: [textAdapter],
      visionAdapters: [visionAdapter],
    });

    // 1. Deterministic calculation still takes zero provider calls
    const detRes = await executeOrchestratedTurn(
      { message: 'Calculate current for V = 12 V and R = 4 kΩ.' },
      { gateway }
    );
    assert.equal(detRes.status, 'success');
    assert.equal(detRes.attempts, 0);
    assert.equal(recordedCalls.length, 0);

    // 2. Ordinary text request routes to text channel only
    const textRes = await executeOrchestratedTurn(
      { message: 'Explain why negative feedback stabilizes op-amp gain.' },
      { gateway }
    );
    assert.equal(textRes.status, 'success');
    assert.equal(recordedCalls.length, 1);
    assert.equal(recordedCalls[0]?.channel, 'text');

    // 3. Image request routes to vision channel with OpenAI-compatible image_url content
    const imgRes = await executeOrchestratedTurn(
      {
        message: 'Identify this component and its visible markings.',
        images: [{ id: 'img-1', name: 'resistor.png', dataUrl: pngDataUrl, detail: 'high' }],
      },
      { gateway }
    );
    assert.equal(imgRes.status, 'success');
    assert.equal(imgRes.modelId, 'vis-model-1');
    assert.deepEqual(imgRes.usage, { promptTokens: 120, completionTokens: 24, totalTokens: 144 });
    assert.equal(recordedCalls.length, 2);
    assert.equal(recordedCalls[1]?.channel, 'vision');
    assert.equal(recordedCalls[1]?.url, 'https://vision.example.test/v1/chat/completions');
    const visMessages = recordedCalls[1]?.body.messages as Array<{ role: string; content: unknown }>;
    const userMsg = visMessages.find((m) => m.role === 'user');
    assert.ok(Array.isArray(userMsg?.content));
    const userContentParts = (userMsg?.content ?? []) as Array<Record<string, unknown>>;
    const imagePart = userContentParts.find((p) => p.type === 'image_url');
    assert.ok(imagePart);
    assert.deepEqual(imagePart.image_url, { url: pngDataUrl, detail: 'high' });

    // 4. Pasted excerpt question routes to text channel with excerpt provenance
    const docRes = await executeOrchestratedTurn(
      {
        message: 'What is the maximum supply voltage in the pasted datasheet excerpt?',
        evidence: [
          {
            artifactId: 'doc-1',
            artifactName: 'pasted datasheet excerpt',
            extractionMethod: 'user_excerpt',
            excerpt: 'Supply voltage Vcc max = 32 V (Absolute Maximum). Recommended operating: 3 V to 30 V.',
          },
        ],
      },
      { gateway }
    );
    assert.equal(docRes.status, 'success');
    assert.equal(recordedCalls[2]?.channel, 'text');
    const docMessages = (recordedCalls[2]?.body.messages ?? []) as Array<{ role: string; content: string }>;
    const docSystem = docMessages.find((m) => m.role === 'system')?.content ?? '';
    const docUser = docMessages.find((m) => m.role === 'user')?.content ?? '';
    assert.match(docSystem, /Absolute Maximum Ratings/i);
    assert.match(docUser, /Vcc max = 32 V/);

    // 5. Combined image + pasted context routes to vision channel and includes pasted text + image provenance
    const combinedRes = await executeOrchestratedTurn(
      {
        message: 'Check if this board matches the pasted pinout.',
        images: [{ id: 'img-2', name: 'pcb.png', dataUrl: pngDataUrl }],
        evidence: [
          {
            artifactId: 'doc-2',
            artifactName: 'pasted pinout',
            excerpt: 'Pin 1 = VCC (3.3 V), Pin 2 = GND, Pin 3 = OUT.',
          },
        ],
      },
      { gateway }
    );
    assert.equal(combinedRes.status, 'success');
    assert.equal(recordedCalls[3]?.channel, 'vision');

    // 6. Active image with an otherwise deterministic text calculation withholds isolated calculation & correction
    let imageCalcVer: VerificationSummary | undefined;
    const activeImgCalcRes = await executeOrchestratedTurn(
      {
        message: 'Calculate current for V = 12 V and R = 4 kΩ.',
        images: [{ id: 'img-3', name: 'loaded_divider.png', dataUrl: pngDataUrl }],
      },
      { gateway },
      { onVerification: (v) => (imageCalcVer = v) }
    );
    assert.equal(activeImgCalcRes.status, 'success');
    assert.equal(recordedCalls[4]?.channel, 'vision');
    assert.equal(imageCalcVer?.outcome, 'out_of_scope');
    assert.equal(Boolean(activeImgCalcRes.notices?.some((n) => n.kind === 'correction')), false);

    // 7. Missing vision configuration fails honestly without routing images to text model
    let textCallsBefore = recordedCalls.filter((c) => c.channel === 'text').length;
    const textOnlyCfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'text-only-key',
      ARC_TEXT_BASE_URL: 'https://text-only.example.test/v1',
      ARC_TEXT_MODEL: 'text-only-model',
    });
    const textOnlyGateway = createProviderGateway({
      config: textOnlyCfg,
      textAdapters: [textAdapter],
    });
    const missingVisionRes = await executeOrchestratedTurn(
      {
        message: 'Analyze this schematic.',
        images: [{ id: 'img-4', name: 'sch.png', dataUrl: pngDataUrl }],
      },
      { gateway: textOnlyGateway }
    );
    assert.equal(missingVisionRes.status, 'error');
    assert.equal(missingVisionRes.completionState, 'unavailable');
    assert.equal(missingVisionRes.error?.code, 'CONFIG_MISSING');
    assert.equal(recordedCalls.filter((c) => c.channel === 'text').length, textCallsBefore);

    // 8. Explicit text-only modality with images is rejected cleanly
    const explicitTextWithImage = validateRequestEnvelope({
      message: 'Analyze image.',
      modality: 'text',
      images: [{ id: 'img-5', name: 'sch.png', dataUrl: pngDataUrl }],
    });
    assert.equal(explicitTextWithImage.ok, false);
    if (!explicitTextWithImage.ok) {
      assert.equal(explicitTextWithImage.error.code, 'VALIDATION_ERROR');
    }
  });

  it('enforces vision reliability: ordered model fallback, no fallback after partial stream, cancellation, timeout, unsupported capability, and size cap', async () => {
    const pngDataUrl = createPngDataUrl(100, 100);
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'vision-key-secret',
      ARC_VISION_BASE_URL: 'https://vision.example.test/v1',
      ARC_VISION_MODELS: 'vis-primary, vis-secondary',
    });

    // 1. Ordered candidate fallback before streamed content (429 on vis-primary -> succeeds on vis-secondary)
    {
      const attemptedModels: string[] = [];
      const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as { model: string };
          attemptedModels.push(body.model);
          if (body.model === 'vis-primary') {
            return new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
              status: 429,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return createSseResponse([
            'data: {"choices":[{"delta":{"content":"Fallback vision observation."}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        },
      });
      const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
      const res = await executeOrchestratedTurn(
        {
          message: 'Inspect oscilloscope waveform.',
          images: [{ id: 'v1', name: 'scope.png', dataUrl: pngDataUrl }],
          stream: true,
        },
        { gateway: gw }
      );
      assert.equal(res.status, 'success');
      assert.equal(res.completionState, 'completed');
      assert.equal(res.modelId, 'vis-secondary');
      assert.equal(res.fallbackUsed, true);
      assert.equal(res.attempts, 2);
      assert.deepEqual(attemptedModels, ['vis-primary', 'vis-secondary']);
    }

    // 2. No fallback after partial streamed output + malformed SSE / unsupported finish_reason
    {
      const attemptedModels: string[] = [];
      const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as { model: string };
          attemptedModels.push(body.model);
          return createSseResponse([
            'data: {"choices":[{"delta":{"content":"Visible resistor R1"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        },
      });
      const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
      const events: ArcStreamEvent[] = [];
      const res = await executeOrchestratedTurn(
        {
          message: 'Identify R1.',
          images: [{ id: 'v2', name: 'pcb.png', dataUrl: pngDataUrl }],
          stream: true,
        },
        { gateway: gw },
        { onEvent: (e) => events.push(e) }
      );
      assert.equal(res.status, 'error');
      assert.equal(res.completionState, 'interrupted');
      assert.equal(res.answer, 'Visible resistor R1');
      assert.deepEqual(attemptedModels, ['vis-primary']);
      assert.equal(events.at(-1)?.type, 'error');
    }

    // 3. Unsupported provider capability when vision endpoint rejects image_url
    {
      const singleCfg = readServerProviderConfig({
        ARC_VISION_API_KEY: 'vision-key',
        ARC_VISION_BASE_URL: 'https://vision.example.test/v1',
        ARC_VISION_MODELS: 'text-only-mislabeled',
      });
      const adapter = createOpenAiCompatibleVisionAdapter(singleCfg.vision, {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: { message: 'Invalid content: image_url is not supported by this model.' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          ),
      });
      const gw = createProviderGateway({ config: singleCfg, visionAdapters: [adapter] });
      const res = await executeOrchestratedTurn(
        {
          message: 'Read resistor color bands.',
          images: [{ id: 'v3', name: 'r.png', dataUrl: pngDataUrl }],
        },
        { gateway: gw }
      );
      assert.equal(res.status, 'error');
      assert.equal(res.completionState, 'unavailable');
      assert.equal(res.error?.code, 'UNSUPPORTED_CAPABILITY');
    }

    // 4. Cancellation and timeout
    {
      const slowAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
        fetchImpl: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Aborted');
                err.name = init.signal?.reason instanceof Error ? init.signal.reason.name : 'AbortError';
                reject(err);
              },
              { once: true }
            );
          }),
      });
      const gw = createProviderGateway({ config: cfg, visionAdapters: [slowAdapter] });
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 25);
      const cancelRes = await executeOrchestratedTurn(
        {
          message: 'Inspect schematic.',
          images: [{ id: 'v4', name: 's.png', dataUrl: pngDataUrl }],
        },
        { gateway: gw },
        { signal: ac.signal }
      );
      assert.equal(cancelRes.status, 'error');
      assert.equal(cancelRes.completionState, 'interrupted');
      assert.equal(cancelRes.error?.code, 'ABORTED');

      const timeoutRes = await executeOrchestratedTurn(
        {
          message: 'Inspect schematic.',
          images: [{ id: 'v5', name: 's.png', dataUrl: pngDataUrl }],
          timeoutMs: 1_000,
        },
        { gateway: gw }
      );
      assert.equal(timeoutRes.status, 'error');
      assert.equal(timeoutRes.completionState, 'unavailable');
      assert.equal(timeoutRes.error?.code, 'TIMEOUT');
    }

    // 5. Malformed SSE frame on vision stream, rate-limit (429) terminal failure, and response-size truncation
    {
      const singleCfg = readServerProviderConfig({
        ARC_VISION_API_KEY: 'vis-key',
        ARC_VISION_BASE_URL: 'https://vision.example.test/v1',
        ARC_VISION_MODELS: 'vis-only',
      });
      const malformedSseAdapter = createOpenAiCompatibleVisionAdapter(singleCfg.vision, {
        fetchImpl: async () =>
          createSseResponse([
            'data: {"choices":[{"delta":{"content":"Partial observation "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":BROKEN\n\n',
            'data: [DONE]\n\n',
          ]),
      });
      const malformedGw = createProviderGateway({ config: singleCfg, visionAdapters: [malformedSseAdapter] });
      const malformedRes = await executeOrchestratedTurn(
        {
          message: 'Inspect board.',
          images: [{ id: 'v6', name: 'b.png', dataUrl: pngDataUrl }],
          stream: true,
        },
        { gateway: malformedGw }
      );
      assert.equal(malformedRes.status, 'error');
      assert.equal(malformedRes.completionState, 'interrupted');
      assert.equal(malformedRes.answer, 'Partial observation ');

      const rateLimitAdapter = createOpenAiCompatibleVisionAdapter(singleCfg.vision, {
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      const rateLimitGw = createProviderGateway({ config: singleCfg, visionAdapters: [rateLimitAdapter] });
      const rateLimitRes = await executeOrchestratedTurn(
        {
          message: 'Inspect board.',
          images: [{ id: 'v7', name: 'b.png', dataUrl: pngDataUrl }],
        },
        { gateway: rateLimitGw }
      );
      assert.equal(rateLimitRes.status, 'error');
      assert.equal(rateLimitRes.completionState, 'unavailable');
      assert.equal(rateLimitRes.error?.code, 'RATE_LIMITED');

      const oversizedReplyAdapter = createOpenAiCompatibleVisionAdapter(singleCfg.vision, {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'X'.repeat(130_000) }, finish_reason: 'stop' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      });
      const sizeCapGw = createProviderGateway({ config: singleCfg, visionAdapters: [oversizedReplyAdapter] });
      const sizeCapRes = await executeOrchestratedTurn(
        {
          message: 'Inspect board.',
          images: [{ id: 'v8', name: 'b.png', dataUrl: pngDataUrl }],
        },
        { gateway: sizeCapGw }
      );
      assert.equal(sizeCapRes.status, 'success');
      assert.equal(sizeCapRes.completionState, 'truncated');
      assert.equal(sizeCapRes.answer.length, 128_000);
    }
  });

  it('enforces practical engineering safeguards, excludes pending-review knowledge', async () => {
    // 1. Pending-review oscilloscope & component derating knowledge entries remain excluded from retrieval
    const idx = getDefaultKnowledgeIndex();
    const scopeKnowledge = retrieveAcademicKnowledge('oscilloscope 10x probe compensation ground clip', idx);
    assert.equal(scopeKnowledge.entries.some((e) => e.id === 'prac_oscilloscope_fundamentals'), false);
    const deratingKnowledge = retrieveAcademicKnowledge('resistor wattage power rating thermal derating', idx);
    assert.equal(deratingKnowledge.entries.some((e) => e.id === 'prac_component_ratings_derating'), false);

    // 2. Practical safety + oscilloscope + component prompt guidance injected only when applicable, without artificial confidence markers
    const pngDataUrl = createPngDataUrl(160, 120);
    let capturedSystem = '';
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'vis-key',
      ARC_VISION_BASE_URL: 'https://vision.example.test/v1',
      ARC_VISION_MODELS: 'vis-model',
      ARC_TEXT_API_KEY: 'txt-key',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'txt-model',
    });
    const visAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: unknown }> };
        capturedSystem = String(parsed.messages.find((m) => m.role === 'system')?.content ?? '');
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Probe attenuation and coupling are unclear.' }, finish_reason: 'stop' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const txtAdapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'Please provide a rendered page image.' }, finish_reason: 'stop' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [txtAdapter], visionAdapters: [visAdapter] });

    const scopeRes = await executeOrchestratedTurn(
      {
        message: 'On this oscilloscope capture of a 230 V mains PSU, what is Vrms and is it safe to probe with my ground clip?',
        images: [{ id: 's1', name: 'scope_psu.png', dataUrl: pngDataUrl }],
      },
      { gateway: gw }
    );
    assert.equal(scopeRes.status, 'success');
    assert.match(capturedSystem, /probe attenuation/i);
    assert.match(capturedSystem, /V_rms = V_pk \/ sqrt\(2\)/i);
    assert.match(capturedSystem, /safe to touch|ground-clip/i);
    assert.doesNotMatch(capturedSystem, /\bCONFIRMED\b|\bLIKELY\b|\bCANNOT CONFIRM\b/);


  });
});
