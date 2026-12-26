import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import {
  ARTIFACT_VALIDATION_LIMITS,
  classifyMultimodalContext,
  prepareVisualEvidenceBundle,
  validateImagePayloads,
} from '../api/_lib/multimodal/index.js';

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

function createValidPngBytes(width: number, height: number): Uint8Array {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const compressed = deflateSync(Buffer.alloc(Math.min(width, 64) * 3 + 1));
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createValidJpegBytes(width: number, height: number): Uint8Array {
  // Minimal baseline JPEG structure: SOI + DQT + SOF0 + DHT + SOS + scan data + EOI
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
  const sos = Buffer.from([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x7f, // minimal entropy-coded byte
    0xff, 0xd9, // EOI
  ]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, sos]);
}

function createValidWebpVp8xBytes(width: number, height: number): Uint8Array {
  const vp8x = Buffer.alloc(18);
  vp8x.write('VP8X', 0, 'ascii');
  vp8x.writeUInt32LE(10, 4);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  vp8x[12] = wMinus1 & 0xff;
  vp8x[13] = (wMinus1 >> 8) & 0xff;
  vp8x[14] = (wMinus1 >> 16) & 0xff;
  vp8x[15] = hMinus1 & 0xff;
  vp8x[16] = (hMinus1 >> 8) & 0xff;
  vp8x[17] = (hMinus1 >> 16) & 0xff;

  const vp8l = Buffer.alloc(14);
  vp8l.write('VP8L', 0, 'ascii');
  vp8l.writeUInt32LE(6, 4);
  vp8l[8] = 0x2f;
  vp8l[9] = wMinus1 & 0xff;
  vp8l[10] = ((wMinus1 >> 8) & 0x3f) | ((hMinus1 & 0x03) << 6);
  vp8l[11] = (hMinus1 >> 2) & 0xff;
  vp8l[12] = (hMinus1 >> 10) & 0x0f;
  vp8l[13] = 0x00;

  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + vp8x.length + vp8l.length, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, vp8x, vp8l]);
}

function createValidGifBytes(width: number, height: number): Uint8Array {
  return Buffer.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0x80, 0x00, 0x00,
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x44, 0x01, 0x00,
    0x3b,
  ]);
}

describe('ARC Phase 4 — Artifact Validation, Classification and Classification', () => {
  it('validates supported image formats (PNG, JPEG, WebP, GIF) and extracts exact dimensions', () => {
    const pngB64 = Buffer.from(createValidPngBytes(320, 240)).toString('base64');
    const jpgB64 = Buffer.from(createValidJpegBytes(640, 480)).toString('base64');
    const webpB64 = Buffer.from(createValidWebpVp8xBytes(800, 600)).toString('base64');
    const gifB64 = Buffer.from(createValidGifBytes(128, 64)).toString('base64');

    const res = validateImagePayloads([
      { id: 'img-1', name: 'scope.png', dataUrl: `data:image/png;base64,${pngB64}` },
      { id: 'img-2', name: 'board.jpg', base64: jpgB64, mimeType: 'image/jpeg' },
      { id: 'img-3', name: 'chip.webp', dataUrl: `data:image/webp;base64,${webpB64}` },
      { id: 'img-4', name: 'plot.gif', dataUrl: `data:image/gif;base64,${gifB64}` },
    ]);

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.images.length, 4);
    assert.equal(res.images[0]?.width, 320);
    assert.equal(res.images[0]?.height, 240);
    assert.equal(res.images[1]?.mimeType, 'image/jpeg');
    assert.equal(res.images[1]?.width, 640);
    assert.equal(res.images[2]?.width, 800);
    assert.equal(res.images[3]?.height, 64);
  });

  it('rejects invalid signatures, MIME mismatches, empty payloads, malformed base64, oversized payloads, excessive dimensions, unsupported formats, and remote URLs', () => {
    const pngB64 = Buffer.from(createValidPngBytes(100, 100)).toString('base64');
    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8').toString('base64');
    const textB64 = Buffer.from('not really an image', 'utf8').toString('base64');
    const hugeDimPng = Buffer.from(createValidPngBytes(5000, 5000)).toString('base64');

    // 1. Invalid image signature (plain text disguised as PNG)
    const badSig = validateImagePayloads([
      { id: 'i1', name: 'fake.png', dataUrl: `data:image/png;base64,${textB64}` },
    ]);
    assert.equal(badSig.ok, false);
    if (!badSig.ok) assert.equal(badSig.code, 'VALIDATION_ERROR');

    // 2. MIME/signature mismatch (PNG bytes declared as JPEG)
    const mimeMismatch = validateImagePayloads([
      { id: 'i2', name: 'mismatch.jpg', dataUrl: `data:image/jpeg;base64,${pngB64}` },
    ]);
    assert.equal(mimeMismatch.ok, false);

    // 3. Empty payload
    const emptyPayload = validateImagePayloads([
      { id: 'i3', name: 'empty.png', dataUrl: 'data:image/png;base64,' },
    ]);
    assert.equal(emptyPayload.ok, false);

    // 4. Malformed base64
    const badBase64 = validateImagePayloads([
      { id: 'i4', name: 'broken.png', base64: '!!!not-valid-base64===', mimeType: 'image/png' },
    ]);
    assert.equal(badBase64.ok, false);

    // 5. Unsupported format (SVG and BMP rejected)
    const svgReject = validateImagePayloads([
      { id: 'i5', name: 'diagram.svg', dataUrl: `data:image/svg+xml;base64,${svgB64}` },
    ]);
    assert.equal(svgReject.ok, false);
    const bmpB64 = Buffer.from([0x42, 0x4d, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]).toString('base64');
    const bmpReject = validateImagePayloads([
      { id: 'i5b', name: 'diagram.bmp', dataUrl: `data:image/bmp;base64,${bmpB64}` },
    ]);
    assert.equal(bmpReject.ok, false);

    // 6. Excessive dimensions / pixel count
    const hugeDims = validateImagePayloads([
      { id: 'i6', name: 'huge.png', dataUrl: `data:image/png;base64,${hugeDimPng}` },
    ]);
    assert.equal(hugeDims.ok, false);
    if (!hugeDims.ok) assert.equal(hugeDims.code, 'PAYLOAD_TOO_LARGE');

    // 6b. Decoded byte length exceeding MAX_IMAGE_BYTES (4 MiB)
    const oversizedDecodedPng = Buffer.alloc(ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_BYTES + 32);
    Buffer.from(createValidPngBytes(100, 100)).copy(oversizedDecodedPng, 0);
    const oversizedDecodedRes = validateImagePayloads([
      {
        id: 'i6b',
        name: 'heavy.png',
        dataUrl: `data:image/png;base64,${oversizedDecodedPng.toString('base64')}`,
      },
    ]);
    assert.equal(oversizedDecodedRes.ok, false);
    if (!oversizedDecodedRes.ok) assert.equal(oversizedDecodedRes.code, 'PAYLOAD_TOO_LARGE');

    // 7. Declared sizeBytes mismatch
    const sizeMismatch = validateImagePayloads([
      { id: 'i7', name: 'spoof.png', dataUrl: `data:image/png;base64,${pngB64}`, sizeBytes: 99999 },
    ]);
    assert.equal(sizeMismatch.ok, false);

    // 8. Excessive attachment count (> MAX_IMAGE_ATTACHMENTS)
    const tooMany = validateImagePayloads(
      Array.from({ length: ARTIFACT_VALIDATION_LIMITS.MAX_IMAGE_ATTACHMENTS + 1 }, (_, idx) => ({
        id: `m-${idx}`,
        name: `img-${idx}.png`,
        dataUrl: `data:image/png;base64,${pngB64}`,
      }))
    );
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.code, 'PAYLOAD_TOO_LARGE');

    // 9. Remote URL forbidden (no arbitrary network fetching)
    const remoteUrl = validateImagePayloads([
      { id: 'i9', name: 'remote.png', dataUrl: 'https://evil.example.test/circuit.png' },
    ]);
    assert.equal(remoteUrl.ok, false);

    // 10. Oversized base64 string rejected prior to full decode
    const oversized = validateImagePayloads([
      {
        id: 'i10',
        name: 'giant.png',
        base64: 'A'.repeat(ARTIFACT_VALIDATION_LIMITS.MAX_BASE64_CHARS + 4),
        mimeType: 'image/png',
      },
    ]);
    assert.equal(oversized.ok, false);
    if (!oversized.ok) assert.equal(oversized.code, 'PAYLOAD_TOO_LARGE');
  });

  it('deduplicates identical image payloads and tracks honest provenance without history retransmission', () => {
    const pngB64 = Buffer.from(createValidPngBytes(200, 150)).toString('base64');
    const validated = validateImagePayloads([
      {
        id: 'img-a',
        name: 'scope_ch1.png',
        dataUrl: `data:image/png;base64,${pngB64}`,
        sourceRole: 'uploaded_image',
      },
      {
        id: 'img-b',
        name: 'scope_ch1_copy.png',
        dataUrl: `data:image/png;base64,${pngB64}`,
        sourceRole: 'uploaded_image',
      },
    ]);
    assert.equal(validated.ok, true);
    if (!validated.ok) return;

    const bundle = prepareVisualEvidenceBundle(validated.images);
    assert.equal(bundle.imagesForProvider.length, 1);
    assert.equal(bundle.duplicateCount, 1);
    assert.match(bundle.provenanceSummaryText, /scope_ch1\.png/);
    assert.match(bundle.provenanceSummaryText, /200×150/);
    assert.match(bundle.provenanceSummaryText, /unverified visual observation/i);
  });

  it('classifies practical engineering scenarios deterministically', () => {
    const scopeCls = classifyMultimodalContext({
      message: 'On this oscilloscope screen with a 10x probe at 2 V/div, what is Vpp and Vrms?',
      hasImages: true,
      attachments: [{ id: 'img-1', name: 'scope_trace.png', type: 'image' }],
      evidence: [],
    });
    assert.equal(scopeCls.isInstrumentOrWaveform, true);
    assert.ok(scopeCls.categories.includes('instrument_waveform'));

    const safetyCls = classifyMultimodalContext({
      message: 'My 230 V mains AC power supply has no DC output. Is it safe to touch the primary capacitor?',
      hasImages: false,
      attachments: [],
      evidence: [],
    });
    assert.equal(safetyCls.isTroubleshooting, true);
    assert.equal(safetyCls.isSafetySensitive, true);

    const dsCls = classifyMultimodalContext({
      message: 'Can I run this regulator continuously at its absolute maximum rating from the datasheet?',
      hasImages: false,
      attachments: [],
      evidence: [],
    });
    assert.equal(dsCls.isDatasheetQuery, true);
  });
});
