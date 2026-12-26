import type { IncomingMessage, ServerResponse } from 'node:http';
import { HOSTING_LIMITS } from '../../shared/contracts.js';

export interface ExtendedRequest extends IncomingMessage {
  body?: unknown;
  method?: string;
  url?: string;
}

export interface ExtendedResponse extends ServerResponse {
  status?: (code: number) => ExtendedResponse;
  json?: (data: unknown) => ExtendedResponse;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function sanitizeParsedJson(value: unknown, depth = 0): unknown {
  if (depth > 24 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeParsedJson(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    clean[key] = sanitizeParsedJson(val, depth + 1);
  }
  return clean;
}

export type BoundedJsonBodyResult =
  | { readonly ok: true; readonly data: Record<string, unknown>; readonly byteLength: number }
  | {
      readonly ok: false;
      readonly code: 'PAYLOAD_TOO_LARGE' | 'MALFORMED_JSON_PAYLOAD' | 'UNSUPPORTED_MEDIA_TYPE';
      readonly status: number;
      readonly message: string;
    };

export function hasJsonContentType(req: ExtendedRequest): boolean {
  const ct = req.headers?.['content-type'];
  if (typeof ct !== 'string') return false;
  const mediaType = ct.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json' || mediaType === 'application/problem+json';
}

export function setSecurityHeaders(res: ExtendedResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * Parses JSON request bodies with strict Content-Type, byte-size ceiling, and prototype-pollution guards.
 */
export async function parseBoundedJsonBody(
  req: ExtendedRequest,
  options: { readonly maxBytes?: number; readonly requireJsonHeader?: boolean } = {}
): Promise<BoundedJsonBodyResult> {
  const maxBytes = options.maxBytes ?? HOSTING_LIMITS.MAX_SERIALIZED_REQUEST_BYTES;
  const requireJsonHeader = options.requireJsonHeader ?? true;

  if (requireJsonHeader && !hasJsonContentType(req)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      status: 415,
      message: 'Unsupported Media Type: Content-Type must be application/json.',
    };
  }

  const rawContentLength = req.headers?.['content-length'];
  if (typeof rawContentLength === 'string') {
    const declaredLen = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return {
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        status: 413,
        message: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
      };
    }
  }

  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      const byteLen = Buffer.byteLength(req.body, 'utf8');
      if (byteLen > maxBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          status: 413,
          message: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
        };
      }
      if (!req.body.trim()) {
        return { ok: true, data: {}, byteLength: byteLen };
      }
      try {
        const parsed = JSON.parse(req.body);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return {
            ok: false,
            code: 'MALFORMED_JSON_PAYLOAD',
            status: 400,
            message: 'Request body must be a JSON object.',
          };
        }
        return {
          ok: true,
          data: sanitizeParsedJson(parsed) as Record<string, unknown>,
          byteLength: byteLen,
        };
      } catch {
        return {
          ok: false,
          code: 'MALFORMED_JSON_PAYLOAD',
          status: 400,
          message: 'Malformed JSON payload: Request body contains invalid JSON syntax.',
        };
      }
    }

    if (typeof req.body === 'object' && !Array.isArray(req.body)) {
      const serialized = JSON.stringify(req.body);
      const byteLen = Buffer.byteLength(serialized, 'utf8');
      if (byteLen > maxBytes) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          status: 413,
          message: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
        };
      }
      return {
        ok: true,
        data: sanitizeParsedJson(req.body) as Record<string, unknown>,
        byteLength: byteLen,
      };
    }

    return {
      ok: false,
      code: 'MALFORMED_JSON_PAYLOAD',
      status: 400,
      message: 'Request body must be a JSON object.',
    };
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: BoundedJsonBodyResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        if (typeof req.destroy === 'function') {
          req.destroy();
        }
        finish({
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          status: 413,
          message: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
        });
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        finish({ ok: true, data: {}, byteLength: totalBytes });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          finish({
            ok: false,
            code: 'MALFORMED_JSON_PAYLOAD',
            status: 400,
            message: 'Request body must be a JSON object.',
          });
          return;
        }
        finish({
          ok: true,
          data: sanitizeParsedJson(parsed) as Record<string, unknown>,
          byteLength: totalBytes,
        });
      } catch {
        finish({
          ok: false,
          code: 'MALFORMED_JSON_PAYLOAD',
          status: 400,
          message: 'Malformed JSON payload: Request body contains invalid JSON syntax.',
        });
      }
    });

    req.on('error', () => {
      finish({
        ok: false,
        code: 'MALFORMED_JSON_PAYLOAD',
        status: 400,
        message: 'Failed to read request body stream.',
      });
    });
  });
}

export function isSameOriginRequest(req: ExtendedRequest): boolean {
  const { origin, host } = req.headers ?? {};
  if (origin === undefined) return req.headers?.['sec-fetch-site'] !== 'cross-site';
  if (typeof origin !== 'string' || !host) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host === host.toLowerCase();
  } catch {
    return false;
  }
}

export function sendJson(res: ExtendedResponse, statusCode: number, data: unknown): void {
  setSecurityHeaders(res);
  if (typeof res.status === 'function') {
    res.status(statusCode);
  } else {
    res.statusCode = statusCode;
  }
  if (typeof res.json === 'function') {
    res.json(data);
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}
