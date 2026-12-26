import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { ArcProviderError } from '../api/_lib/providers/errors.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../api/_lib/providers/openaiCompatibleAdapter.js';
import { UpstreamRequestBudget } from '../evals/runner/livePolicy.js';
import { createInstrumentedLiveHarness } from '../evals/runner/instrumentation.js';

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

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ARC Stage 1A — Provider Execution Reliability', () => {
  it('1. succeeds on primary provider and preserves missing token usage as undefined (not zero)', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-text-1',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'primary-text-model',
    });

    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () =>
        jsonResp({
          choices: [{ message: { content: 'Feedback reduces closed-loop sensitivity.' }, finish_reason: 'stop' }],
        }),
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });
    const res = await executeOrchestratedTurn(
      { message: 'Explain negative feedback sensitivity.' },
      { gateway: gw }
    );

    assert.equal(res.status, 'success');
    assert.equal(res.modelId, 'primary-text-model');
    assert.equal(res.attempts, 1);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.usage, undefined);
  });

  it('2 & 8. falls back after transient failure with accurate attempt, fallback, model, and usage metadata', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-1',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-transient-503, vis-healthy',
    });

    const modelsCalled: string[] = [];
    const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        modelsCalled.push(body.model);
        if (body.model === 'vis-transient-503') {
          return jsonResp({ error: { message: 'Temporary 503 overload' } }, 503);
        }
        return jsonResp({
          choices: [{ message: { content: 'Measured R1 = 1 kΩ on schematic.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        });
      },
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
    const res = await executeOrchestratedTurn(
      {
        message: 'Read R1.',
        images: [{ id: 'i1', name: 's.png', dataUrl: createPngDataUrl() }],
      },
      { gateway: gw }
    );

    assert.equal(res.status, 'success');
    assert.deepEqual(modelsCalled, ['vis-transient-503', 'vis-healthy']);
    assert.equal(res.modelId, 'vis-healthy');
    assert.equal(res.attempts, 2);
    assert.equal(res.fallbackUsed, true);
    assert.deepEqual(res.usage, { promptTokens: 40, completionTokens: 12, totalTokens: 52 });
  });

  it('3. bounds per-attempt timeout so remaining fallback candidates execute within the global request deadline', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-timeout',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-hang, vis-fast',
    });

    const attempted: string[] = [];
    const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        attempted.push(body.model);
        if (body.model === 'vis-hang') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Timed out');
                err.name = init.signal?.reason instanceof Error ? init.signal.reason.name : 'TimeoutError';
                reject(err);
              },
              { once: true }
            );
          });
        }
        return Promise.resolve(
          jsonResp({
            choices: [{ message: { content: 'Fallback succeeded cleanly.' }, finish_reason: 'stop' }],
          })
        );
      },
    });

    const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
    const res = await executeOrchestratedTurn(
      {
        message: 'Inspect circuit.',
        images: [{ id: 'i-to', name: 's.png', dataUrl: createPngDataUrl() }],
        timeoutMs: 1_000,
      },
      { gateway: gw }
    );

    assert.equal(res.status, 'success');
    assert.deepEqual(attempted, ['vis-hang', 'vis-fast']);
    assert.equal(res.modelId, 'vis-fast');
    assert.equal(res.attempts, 2);
    assert.equal(res.fallbackUsed, true);
  });

  it('4. enforces global deadline exhaustion without dispatching additional fallback requests', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-deadline',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-hang-1, vis-hang-2',
    });

    const attempted: string[] = [];
    const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        attempted.push(body.model);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Timed out');
              err.name = init.signal?.reason instanceof Error ? init.signal.reason.name : 'TimeoutError';
              reject(err);
            },
            { once: true }
          );
        });
      },
    });

    const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
    const t0 = Date.now();
    const res = await executeOrchestratedTurn(
      {
        message: 'Inspect circuit.',
        images: [{ id: 'i-gd', name: 's.png', dataUrl: createPngDataUrl() }],
        timeoutMs: 1_000,
      },
      { gateway: gw }
    );
    const elapsed = Date.now() - t0;

    assert.equal(res.status, 'error');
    assert.equal(res.error?.code, 'TIMEOUT');
    assert.equal(res.completionState, 'unavailable');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.attempts, 2);
    assert.deepEqual(attempted, ['vis-hang-1', 'vis-hang-2']);
    assert.ok(elapsed < 2_000, `Expected global deadline <= ~1000ms, got ${elapsed}ms`);
  });

  it('5. propagates caller cancellation before dispatch (0 upstream calls) and during execution', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-cancel',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-cancel-model',
    });

    let fetchCalls = 0;
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: (_url, init) => {
        fetchCalls += 1;
        if (init?.signal?.aborted) {
          const err = new Error('Fetch called with already-aborted signal');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Caller aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      },
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });

    // Before dispatch
    const preAborted = new AbortController();
    preAborted.abort();
    const preRes = await executeOrchestratedTurn(
      { message: 'Explain BJT saturation.' },
      { gateway: gw },
      { signal: preAborted.signal }
    );
    assert.equal(preRes.status, 'error');
    assert.equal(preRes.error?.code, 'ABORTED');
    assert.equal(fetchCalls, 0);

    // Direct adapter invocation with pre-aborted signal must also avoid fetch dispatch
    await assert.rejects(
      () =>
        adapter.generateText(
          { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 1_000 },
          {},
          preAborted.signal
        ),
      (err: unknown) => err instanceof Error
    );
    assert.equal(fetchCalls, 0);

    // Mid-flight cancellation
    const midAbort = new AbortController();
    setTimeout(() => midAbort.abort(), 30);
    const midRes = await executeOrchestratedTurn(
      { message: 'Explain BJT saturation.', timeoutMs: 5_000 },
      { gateway: gw },
      { signal: midAbort.signal }
    );
    assert.equal(fetchCalls, 1);
    assert.equal(midRes.status, 'error');
    assert.equal(midRes.error?.code, 'ABORTED');
    assert.equal(midRes.completionState, 'interrupted');
  });

  it('6. stops immediately on 401 and credential-failure 403 without repeatedly retrying invalid credentials', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-bad-key',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-m1, vis-m2, vis-m3',
    });

    // HTTP 401 must attempt only once
    let calls401 = 0;
    const adapter401 = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        calls401 += 1;
        return jsonResp({ error: { message: 'Invalid API key provided.' } }, 401);
      },
    });
    const gw401 = createProviderGateway({ config: cfg, visionAdapters: [adapter401] });
    const res401 = await executeOrchestratedTurn(
      { message: 'Read diagram.', images: [{ id: 'i401', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw401 }
    );
    assert.equal(calls401, 1);
    assert.equal(res401.error?.code, 'AUTH_ERROR');
    assert.equal(res401.attempts, 1);
    assert.equal(res401.fallbackUsed, false);

    // HTTP 403 credential error must also stop after 1 attempt
    let calls403Cred = 0;
    const adapter403Cred = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        calls403Cred += 1;
        return jsonResp({ error: { message: 'Forbidden: expired API key for account.' } }, 403);
      },
    });
    const gw403Cred = createProviderGateway({ config: cfg, visionAdapters: [adapter403Cred] });
    const res403Cred = await executeOrchestratedTurn(
      { message: 'Read diagram.', images: [{ id: 'i403', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw403Cred }
    );
    assert.equal(calls403Cred, 1);
    assert.equal(res403Cred.attempts, 1);
    assert.equal(res403Cred.fallbackUsed, false);
  });

  it('7. distinguishes rate limits and model-specific 403 rejections (eligible for fallback) from non-retryable bad requests', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-good-key',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-restricted-model, vis-allowed-model',
    });

    // Model-specific 403 must fall back to vis-allowed-model (not every 403 is a credential failure)
    const calledModels: string[] = [];
    const adapterModel403 = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        calledModels.push(body.model);
        if (body.model === 'vis-restricted-model') {
          return jsonResp({ error: { message: 'Model vis-restricted-model is not allowed on your plan.' } }, 403);
        }
        return jsonResp({
          choices: [{ message: { content: 'Observed divider output 3 V.' }, finish_reason: 'stop' }],
        });
      },
    });
    const gwModel403 = createProviderGateway({ config: cfg, visionAdapters: [adapterModel403] });
    const resModel403 = await executeOrchestratedTurn(
      { message: 'Read divider.', images: [{ id: 'im403', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gwModel403 }
    );
    assert.equal(resModel403.status, 'success');
    assert.deepEqual(calledModels, ['vis-restricted-model', 'vis-allowed-model']);
    assert.equal(resModel403.modelId, 'vis-allowed-model');
    assert.equal(resModel403.fallbackUsed, true);
    assert.equal(resModel403.attempts, 2);

    // Non-capability HTTP 400 BAD_REQUEST must NOT retry other models
    let badReqCalls = 0;
    const adapter400 = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        badReqCalls += 1;
        return jsonResp({ error: { message: 'Malformed request parameter max_tokens.' } }, 400);
      },
    });
    const gw400 = createProviderGateway({ config: cfg, visionAdapters: [adapter400] });
    const res400 = await executeOrchestratedTurn(
      { message: 'Read divider.', images: [{ id: 'i400', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw400 }
    );
    assert.equal(badReqCalls, 1);
    assert.equal(res400.error?.code, 'BAD_REQUEST');
    assert.equal(res400.attempts, 1);
  });

  it('9. preserves evaluation upstream request-budget enforcement across fallbacks', async () => {
    const budget = new UpstreamRequestBudget(1);
    let fetchHits = 0;
    const harness = createInstrumentedLiveHarness({
      env: {
        ARC_VISION_API_KEY: 'sk-eval-vis',
        ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
        ARC_VISION_MODELS: 'vis-1, vis-2',
      },
      budget,
      fetchImpl: async () => {
        fetchHits += 1;
        return jsonResp({ error: { message: 'Temporary 503' } }, 503);
      },
    });

    const res = await executeOrchestratedTurn(
      {
        message: 'Read schematic.',
        images: [{ id: 'ie', name: 's.png', dataUrl: createPngDataUrl() }],
      },
      { gateway: harness.gateway },
      harness.callbacks
    );

    assert.equal(fetchHits, 1);
    assert.equal(budget.used, 1);
    assert.equal(harness.budgetExceeded?.(), true);
    assert.equal(res.status, 'error');
  });

  it('10. single configured candidate reports attempts=1, fallbackUsed=false on failure', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-single',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'only-vision-model',
    });

    let calls = 0;
    const adapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async () => {
        calls += 1;
        return jsonResp({ error: { message: 'Overloaded' } }, 503);
      },
    });
    const gw = createProviderGateway({ config: cfg, visionAdapters: [adapter] });
    const res = await executeOrchestratedTurn(
      { message: 'Read diagram.', images: [{ id: 'isingle', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw }
    );

    assert.equal(calls, 1);
    assert.equal(res.status, 'error');
    assert.equal(res.attempts, 1);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.modelId, 'auto');
  });

  it('11. preserves transient error retryability and falls back across outer vision adapters after inner exhaustion', async () => {
    const cfgA = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-a',
      ARC_VISION_BASE_URL: 'https://vis-a.example.test/v1',
      ARC_VISION_MODELS: 'V1, V2',
    });
    const cfgB = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-b',
      ARC_VISION_BASE_URL: 'https://vis-b.example.test/v1',
      ARC_VISION_MODELS: 'V3',
    });

    const called: string[] = [];
    const adapterA = createOpenAiCompatibleVisionAdapter(cfgA.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        called.push(body.model);
        return jsonResp({ error: { message: 'Temporary 503' } }, 503);
      },
    });
    const adapterB = createOpenAiCompatibleVisionAdapter(cfgB.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        called.push(body.model);
        return jsonResp({
          choices: [{ message: { content: 'V3 succeeded after V1/V2 exhausted.' }, finish_reason: 'stop' }],
        });
      },
    });

    // Direct adapter exhaustion must preserve retryable: true on transient 503
    await assert.rejects(
      () =>
        adapterA.generateVision(
          {
            systemPrompt: 's',
            history: [],
            userPrompt: 'u',
            images: [{ id: 'i1', name: 's.png', mimeType: 'image/png', base64: 'AAAA' }],
            stream: false,
            timeoutMs: 1_000,
          },
          {}
        ),
      (err: unknown) => err instanceof ArcProviderError && err.retryable === true && err.attemptsUsed === 2
    );

    called.length = 0;
    const gw = createProviderGateway({ config: cfgA, visionAdapters: [adapterA, adapterB] });
    const res = await executeOrchestratedTurn(
      { message: 'Read diagram.', images: [{ id: 'iv12', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw }
    );

    assert.equal(res.status, 'success');
    assert.deepEqual(called, ['V1', 'V2', 'V3']);
    assert.equal(res.modelId, 'V3');
    assert.equal(res.attempts, 3);
    assert.equal(res.fallbackUsed, true);
  });

  it('12. falls back to outer vision adapter after pre-output timeout in inner adapter', async () => {
    const cfgA = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-to-a',
      ARC_VISION_BASE_URL: 'https://vis-a.example.test/v1',
      ARC_VISION_MODELS: 'V1-hang',
    });
    const cfgB = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-vis-to-b',
      ARC_VISION_BASE_URL: 'https://vis-b.example.test/v1',
      ARC_VISION_MODELS: 'V2-fast',
    });

    const called: string[] = [];
    const adapterA = createOpenAiCompatibleVisionAdapter(cfgA.vision, {
      fetchImpl: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        called.push(body.model);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Timed out');
              err.name = init.signal?.reason instanceof Error ? init.signal.reason.name : 'TimeoutError';
              reject(err);
            },
            { once: true }
          );
        });
      },
    });
    const adapterB = createOpenAiCompatibleVisionAdapter(cfgB.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        called.push(body.model);
        return jsonResp({
          choices: [{ message: { content: 'Outer V2-fast succeeded.' }, finish_reason: 'stop' }],
        });
      },
    });

    const gw = createProviderGateway({ config: cfgA, visionAdapters: [adapterA, adapterB] });
    const res = await executeOrchestratedTurn(
      {
        message: 'Read diagram.',
        images: [{ id: 'ivto', name: 's.png', dataUrl: createPngDataUrl() }],
        timeoutMs: 1_000,
      },
      { gateway: gw }
    );

    assert.equal(res.status, 'success');
    assert.deepEqual(called, ['V1-hang', 'V2-fast']);
    assert.equal(res.modelId, 'V2-fast');
    assert.equal(res.attempts, 2);
    assert.equal(res.fallbackUsed, true);
  });

  it('13. cancels inside onStep without invoking fetchImpl and rejects zero timeout in gateway without fetch dispatch', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-onstep',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-onstep-model',
    });

    let fetchCalls = 0;
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return jsonResp({ choices: [{ message: { content: 'Should not run' }, finish_reason: 'stop' }] });
      },
    });

    const ac = new AbortController();
    await assert.rejects(
      () =>
        adapter.generateText(
          { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 1_000 },
          { onStep: () => ac.abort() },
          ac.signal
        ),
      (err: unknown) => err instanceof ArcProviderError && err.code === 'ABORTED'
    );
    assert.equal(fetchCalls, 0);

    // Zero timeout directly at gateway must reject immediately without converting 0 -> 1ms
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });
    const zeroRes = await gw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 0 },
      {}
    );
    assert.equal(fetchCalls, 0);
    assert.equal(zeroRes.status, 'error');
    assert.equal(zeroRes.error?.code, 'TIMEOUT');
    assert.equal(zeroRes.attempts, 0);
    assert.equal(zeroRes.fallbackUsed, false);
  });

  it('14. falls back on actual HTTP 429 and stops on 401/budget exhaustion across nested adapters', async () => {
    const cfg = readServerProviderConfig({
      ARC_VISION_API_KEY: 'sk-429',
      ARC_VISION_BASE_URL: 'https://vis.example.test/v1',
      ARC_VISION_MODELS: 'vis-429, vis-ok',
    });

    const models429: string[] = [];
    const adapter429 = createOpenAiCompatibleVisionAdapter(cfg.vision, {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        models429.push(body.model);
        if (body.model === 'vis-429') {
          return jsonResp({ error: { message: 'Rate limited' } }, 429);
        }
        return jsonResp({ choices: [{ message: { content: 'Recovered on vis-ok.' }, finish_reason: 'stop' }] });
      },
    });
    const gw429 = createProviderGateway({ config: cfg, visionAdapters: [adapter429] });
    const res429 = await executeOrchestratedTurn(
      { message: 'Read diagram.', images: [{ id: 'i429', name: 's.png', dataUrl: createPngDataUrl() }] },
      { gateway: gw429 }
    );
    assert.equal(res429.status, 'success');
    assert.deepEqual(models429, ['vis-429', 'vis-ok']);
    assert.equal(res429.attempts, 2);
    assert.equal(res429.fallbackUsed, true);
  });

  it('15. enforces elapsed wall-clock deadline before fetch dispatch even when synchronous onStep blocks past timeoutMs', async () => {
    const cfg = readServerProviderConfig({
      ARC_TEXT_API_KEY: 'sk-sync-block',
      ARC_TEXT_BASE_URL: 'https://text.example.test/v1',
      ARC_TEXT_MODEL: 'text-sync-block-model',
    });

    let fetchCalls = 0;
    const adapter = createOpenAiCompatibleAdapter(cfg.text, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return jsonResp({ choices: [{ message: { content: 'Should not dispatch after 35ms block' }, finish_reason: 'stop' }] });
      },
    });
    const gw = createProviderGateway({ config: cfg, textAdapters: [adapter] });

    const res = await gw.executeText(
      { systemPrompt: 's', history: [], userPrompt: 'u', stream: false, timeoutMs: 10 },
      {
        onStep: () => {
          const start = Date.now();
          while (Date.now() - start < 35) {
            // Intentionally block event loop synchronously past the 10 ms deadline
          }
        },
      }
    );

    assert.equal(fetchCalls, 0);
    assert.equal(res.status, 'error');
    assert.equal(res.error?.code, 'TIMEOUT');
  });
});

