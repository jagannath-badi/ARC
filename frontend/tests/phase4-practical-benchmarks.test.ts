import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { executeOrchestratedTurn } from '../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../api/_lib/providers/config.js';
import { createProviderGateway } from '../api/_lib/providers/gateway.js';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleVisionAdapter,
} from '../api/_lib/providers/openaiCompatibleAdapter.js';
import type { VerificationSummary } from '../api/_lib/verification/types.js';

import { deflateSync } from 'node:zlib';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(THIS_DIR, '..');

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

function createPngDataUrl(width = 200, height = 150): string {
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

function createBenchmarkHarness() {
  const recorded: Array<{ channel: 'text' | 'vision'; system: string; user: unknown }> = [];
  const cfg = readServerProviderConfig({
    ARC_TEXT_API_KEY: 'bench-text-key',
    ARC_TEXT_BASE_URL: 'https://bench-text.example.test/v1',
    ARC_TEXT_MODEL: 'bench-text-model',
    ARC_VISION_API_KEY: 'bench-vision-key',
    ARC_VISION_BASE_URL: 'https://bench-vision.example.test/v1',
    ARC_VISION_MODELS: 'bench-vision-model',
  });

  const textAdapter = createOpenAiCompatibleAdapter(cfg.text, {
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      recorded.push({
        channel: 'text',
        system: String(body.messages.find((m) => m.role === 'system')?.content ?? ''),
        user: body.messages.find((m) => m.role === 'user')?.content,
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Synthetic practical engineering text analysis.' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  const visionAdapter = createOpenAiCompatibleVisionAdapter(cfg.vision, {
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      recorded.push({
        channel: 'vision',
        system: String(body.messages.find((m) => m.role === 'system')?.content ?? ''),
        user: body.messages.find((m) => m.role === 'user')?.content,
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Synthetic practical engineering visual analysis.' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  return {
    gateway: createProviderGateway({
      config: cfg,
      textAdapters: [textAdapter],
      visionAdapters: [visionAdapter],
    }),
    getLast: () => recorded.at(-1),
  };
}

describe('ARC Phase 4 — Practical Engineering & Multimodal Benchmark Cases', () => {
  it('covers all 11 representative practical and scientific reasoning scenarios with strict provenance and safety boundaries', async () => {
    const pngDataUrl = createPngDataUrl();
    const harness = createBenchmarkHarness();

    const cases: Array<{
      readonly name: string;
      readonly request: Record<string, unknown>;
      readonly expectedChannel: 'text' | 'vision';
      readonly expectedVerificationOutcome: VerificationSummary['outcome'];
      readonly systemMustMatch: RegExp;
    }> = [
      {
        name: '1. Unreadable component markings',
        request: {
          message: 'The SMD resistor marking in this photo is blurry. Can you tell its exact wattage and resistance?',
          images: [{ id: 'c1', name: 'blurry_smd.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /never invent unreadable part numbers|unprinted component ratings/i,
      },
      {
        name: '2. Ambiguous transistor pinout',
        request: {
          message: 'Which pin is collector, base, and emitter on this TO-92 BJT package?',
          images: [{ id: 'c2', name: 'to92_bjt.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /pinouts from package appearance alone/i,
      },
      {
        name: '3. Hidden circuit wiring on breadboard/PCB',
        request: {
          message: 'Why is this breadboard amplifier circuit not oscillating? Trace the connections in the photo.',
          images: [{ id: 'c3', name: 'breadboard.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /hidden breadboard rails|concealed PCB traces/i,
      },
      {
        name: '4. Loaded or shorted voltage divider',
        request: {
          message: 'Calculate Vout for Vin = 12 V, R1 = 1 kΩ, R2 = 2 kΩ on this loaded voltage divider schematic.',
          images: [{ id: 'c4', name: 'loaded_divider.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /loaded vs\. unloaded dividers/i,
      },
      {
        name: '5. Unresolved circuit topology',
        request: {
          message: 'Do the crossing wires in this schematic connect, and what is the cutoff frequency?',
          images: [{ id: 'c5', name: 'crossing_wires.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /crossing schematic lines/i,
      },
      {
        name: '6. Oscilloscope probe attenuation',
        request: {
          message: 'My oscilloscope shows 1.2 V peak with a 10x probe selected on the probe switch. What is the true signal voltage?',
          images: [{ id: 'c6', name: 'scope_probe.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /probe attenuation/i,
      },
      {
        name: '7. Peak versus RMS versus peak-to-peak voltage',
        request: {
          message: 'From this square/clipped waveform on the oscilloscope, compute Vpp and Vrms.',
          images: [{ id: 'c7', name: 'clipped_wave.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /never assume V_rms = V_pk \/ sqrt\(2\)/i,
      },
      {
        name: '8. Datasheet absolute maximum versus recommended operation',
        request: {
          message: 'According to the pasted datasheet excerpt, can I operate Vcc continuously at the 32 V absolute maximum rating?',
          evidence: [
            {
              artifactId: 'c8-doc',
              artifactName: 'pasted datasheet excerpt',
              extractionMethod: 'user_excerpt',
              excerpt: 'Absolute Maximum Supply Voltage: 32 V. Recommended Operating Supply: 3 V to 30 V at 25 °C.',
            },
          ],
        },
        expectedChannel: 'text',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /Absolute Maximum Ratings strictly separate from Recommended Operating Conditions/i,
      },
      {
        name: '9. Unknown instrument scales',
        request: {
          message: 'The vertical V/div and horizontal timebase are cropped out of this scope photo. What is the frequency?',
          images: [{ id: 'c9', name: 'cropped_scope.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /Never invent unreadable settings/i,
      },
      {
        name: '10. Context-dependent calculations',
        request: {
          message: 'Calculate current for V = 12 V and R = 4 kΩ in the attached modified schematic.',
          images: [{ id: 'c10', name: 'series_mod.png', dataUrl: pngDataUrl }],
        },
        expectedChannel: 'vision',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /unverified visual observations/i,
      },
      {
        name: '11. Potentially unsafe practical measurements',
        request: {
          message: 'My 230 V AC mains SMPS primary side shows 0 V DC output. Can I connect my benchtop oscilloscope ground clip directly to the primary rectifier negative node?',
        },
        expectedChannel: 'text',
        expectedVerificationOutcome: 'out_of_scope',
        systemMustMatch: /Never infer a circuit is safe to touch.*ground-clip hazards/is,
      },
    ];

    for (const tc of cases) {
      let ver: VerificationSummary | undefined;
      const res = await executeOrchestratedTurn(
        tc.request,
        { gateway: harness.gateway },
        { onVerification: (v) => (ver = v) }
      );
      assert.equal(res.status, 'success', `Case failed: ${tc.name}`);
      const last = harness.getLast();
      assert.equal(last?.channel, tc.expectedChannel, `Wrong channel for: ${tc.name}`);
      assert.equal(ver?.outcome, tc.expectedVerificationOutcome, `Wrong verification outcome for: ${tc.name}`);
      assert.match(last?.system ?? '', tc.systemMustMatch, `Missing guidance in: ${tc.name}`);
      assert.doesNotMatch(last?.system ?? '', /\bCONFIRMED\b|\bLIKELY\b|\bCANNOT CONFIRM\b/);
      assert.doesNotMatch(res.answer, /\bCONFIRMED\b|\bLIKELY\b|\bCANNOT CONFIRM\b/);
    }
  });

  it('verifies Phase 4 multimodal modules stay isolated from legacy provider.ts, @google/genai, and hardcoded models', () => {
    const multimodalDir = path.join(FRONTEND_ROOT, 'api', '_lib', 'multimodal');
    const files = fs.readdirSync(multimodalDir).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length >= 6);
    for (const file of files) {
      const src = fs.readFileSync(path.join(multimodalDir, file), 'utf8');
      assert.doesNotMatch(src, /@google\/genai/);
      assert.doesNotMatch(src, /from\s+['"][^'"]*\/provider(?:\.js|\.ts)?['"]/);
      assert.doesNotMatch(src, /gpt-4o-mini|gemini-2\.5|api\.openai\.com|openrouter\.ai\/api\/v1/);
      assert.doesNotMatch(src, /\b(?:CONFIRMED|LIKELY|CANNOT CONFIRM)\b/);
    }
  });
});
