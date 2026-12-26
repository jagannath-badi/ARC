import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import type {
  AttachmentReference,
  EvalImageFixture,
  ImageAttachmentPayload,
} from '../schema/evalTypes.js';

export class FixtureResolutionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FixtureResolutionError';
    this.code = code;
  }
}

export interface ResolvedFixtureBundle {
  readonly images: readonly ImageAttachmentPayload[];
  readonly attachments: readonly AttachmentReference[];
  readonly resolvedSha256s: readonly string[];
}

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

/** Deterministically build raw PNG bytes matching positive integer dimensions. */
export function buildDeterministicPngBytes(width: number, height: number): Buffer {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new FixtureResolutionError(
      'INVALID_FIXTURE_DIMENSIONS',
      `Synthetic PNG dimensions must be positive integers (got ${width}x${height}).`
    );
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB

  const rowStride = width * 3 + 1;
  const maxRows = Math.min(height, 16);
  const rawScanlines = Buffer.alloc(rowStride * maxRows);
  const compressed = deflateSync(rawScanlines);

  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function resolveContainedPath(baseDir: string, relativeOrSubpath: string): string {
  const root = path.resolve(baseDir);
  const target = path.resolve(root, relativeOrSubpath);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new FixtureResolutionError(
      'FIXTURE_PATH_ESCAPE',
      `Image fixture path "${relativeOrSubpath}" escapes fixture root "${root}".`
    );
  }
  return target;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

/** Load fixture-hashes.json from a dataset directory if present. */
export function loadFixtureHashesMap(datasetDir: string): Readonly<Record<string, string>> | undefined {
  const hashesPath = path.join(path.resolve(datasetDir), 'fixture-hashes.json');
  if (!fs.existsSync(hashesPath)) return undefined;
  const raw = JSON.parse(fs.readFileSync(hashesPath, 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new FixtureResolutionError('INVALID_FIXTURE_HASH_MAP', `Invalid JSON object in ${hashesPath}.`);
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val !== 'string' || !/^[a-f0-9]{64}$/i.test(val)) {
      throw new FixtureResolutionError(
        'INVALID_FIXTURE_HASH_MAP',
        `Invalid SHA-256 entry for "${key}" in ${hashesPath}.`
      );
    }
    result[key] = val.toLowerCase();
  }
  return result;
}

/**
 * Resolve declared evaluation image fixtures into sanitized payloads, failing
 * closed if any declared fixture is missing, malformed, or fails SHA-256 verification.
 */
export function resolveEvalImageFixtures(
  fixtures: readonly EvalImageFixture[],
  options: {
    readonly fixturesBaseDir?: string;
    readonly expectedFixtureHashes?: Readonly<Record<string, string>>;
  } = {}
): ResolvedFixtureBundle {
  const images: ImageAttachmentPayload[] = [];
  const attachments: AttachmentReference[] = [];
  const resolvedSha256s: string[] = [];

  for (let i = 0; i < fixtures.length; i++) {
    const fixture = fixtures[i]!;
    let rawBytes: Buffer;
    let fileName = `${fixture.fixtureId}${MIME_EXTENSIONS[fixture.mimeType] ?? '.png'}`;

    if (fixture.path) {
      if (!options.fixturesBaseDir) {
        throw new FixtureResolutionError(
          'FIXTURE_ROOT_MISSING',
          `Cannot resolve file fixture "${fixture.fixtureId}" (${fixture.path}) without fixturesBaseDir.`
        );
      }
      const targetPath = resolveContainedPath(options.fixturesBaseDir, fixture.path);
      if (!fs.existsSync(targetPath)) {
        throw new FixtureResolutionError(
          'FIXTURE_FILE_NOT_FOUND',
          `Declared image fixture file not found: ${targetPath}`
        );
      }
      rawBytes = fs.readFileSync(targetPath);
      fileName = path.basename(targetPath);
    } else if (fixture.syntheticSpec) {
      if (fixture.mimeType !== 'image/png') {
        throw new FixtureResolutionError(
          'UNSUPPORTED_SYNTHETIC_MIME',
          `Synthetic image fixture "${fixture.fixtureId}" requires mimeType "image/png" (got "${fixture.mimeType}").`
        );
      }
      rawBytes = buildDeterministicPngBytes(
        fixture.syntheticSpec.width,
        fixture.syntheticSpec.height
      );
    } else if (options.fixturesBaseDir) {
      const inferredRelPath = `${fixture.fixtureId}${MIME_EXTENSIONS[fixture.mimeType] ?? '.png'}`;
      const targetPath = resolveContainedPath(options.fixturesBaseDir, inferredRelPath);
      if (!fs.existsSync(targetPath)) {
        throw new FixtureResolutionError(
          'FIXTURE_FILE_NOT_FOUND',
          `Declared image fixture "${fixture.fixtureId}" not found at ${targetPath}.`
        );
      }
      rawBytes = fs.readFileSync(targetPath);
      fileName = path.basename(targetPath);
    } else {
      throw new FixtureResolutionError(
        'UNRESOLVABLE_FIXTURE',
        `Declared image fixture "${fixture.fixtureId}" has neither a valid path, fixturesBaseDir, nor a syntheticSpec.`
      );
    }

    const actualSha256 = sha256Hex(rawBytes);
    const expectedHash =
      fixture.sha256?.toLowerCase() ??
      options.expectedFixtureHashes?.[fileName]?.toLowerCase() ??
      options.expectedFixtureHashes?.[fixture.fixtureId]?.toLowerCase();

    if (options.expectedFixtureHashes && !expectedHash && !fixture.syntheticSpec) {
      throw new FixtureResolutionError(
        'FIXTURE_HASH_MISSING',
        `No expected SHA-256 hash found for image fixture "${fileName}" in fixture-hashes.json or inline metadata.`
      );
    }

    if (expectedHash && actualSha256 !== expectedHash) {
      throw new FixtureResolutionError(
        'FIXTURE_HASH_MISMATCH',
        `SHA-256 mismatch for image fixture "${fixture.fixtureId}": expected ${expectedHash}, got ${actualSha256}.`
      );
    }

    const artifactId = `eval-fixture-${fixture.fixtureId}`;
    images.push({
      id: artifactId,
      name: fileName,
      mimeType: fixture.mimeType,
      base64: rawBytes.toString('base64'),
      sizeBytes: rawBytes.byteLength,
      ...(fixture.detail ? { detail: fixture.detail } : {}),
      sourceRole: 'uploaded_image',
      sourceArtifactId: artifactId,
    });
    attachments.push({
      id: artifactId,
      name: fileName,
      type: 'image',
      mimeType: fixture.mimeType,
      sizeBytes: rawBytes.byteLength,
      active: true,
      sourceRole: 'uploaded_image',
    });
    resolvedSha256s.push(actualSha256);
  }

  return { images, attachments, resolvedSha256s };
}
