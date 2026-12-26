export const MEMORY_SCHEMA_VERSION = 1 as const;

export const MEMORY_LIMITS = {
  MAX_ENTRIES: 50,
  MAX_KEY_CHARS: 80,
  MAX_VALUE_CHARS: 300,
  MAX_PROVENANCE_NOTE_CHARS: 160,
  MAX_SESSION_ID_CHARS: 128,
  MAX_SERIALIZED_BYTES: 32_768,
} as const;

export type MemoryCategory =
  | 'learning_preference'
  | 'profile_fact'
  | 'engineering_interest';

export type PrivacyMode = 'strict' | 'guarded' | 'relaxed';

export const MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  'learning_preference',
  'profile_fact',
  'engineering_interest',
];

const ALLOWED_CATEGORIES: ReadonlySet<string> = new Set(MEMORY_CATEGORIES);

export interface MemoryProvenance {
  readonly source: 'user_explicit';
  readonly confirmedByUser: true;
  readonly confirmedAt: string;
  readonly sessionId?: string;
  readonly note?: string;
}

export interface MemoryEntry {
  readonly id: string;
  readonly category: MemoryCategory;
  readonly key: string;
  readonly value: string;
  readonly provenance: MemoryProvenance;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemoryEntryInput {
  readonly category: MemoryCategory;
  readonly key: string;
  readonly value: string;
  readonly provenance: MemoryProvenance;
}

export interface MemoryEntryUpdate {
  readonly category?: MemoryCategory;
  readonly key?: string;
  readonly value?: string;
  readonly provenance: MemoryProvenance;
}

export interface MemoryConsentState {
  readonly enabled: boolean;
  readonly updatedAt: string | null;
}

export interface MemoryStoreState {
  readonly version: typeof MEMORY_SCHEMA_VERSION;
  readonly consent: MemoryConsentState;
  readonly entries: readonly MemoryEntry[];
  readonly updatedAt: string;
}

export type MemoryValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'INVALID_INPUT' | 'DISALLOWED_CONTENT'; readonly message: string };

export type MemoryMigrationResult =
  | {
      readonly ok: true;
      readonly migrated: boolean;
      readonly unsupportedFutureVersion: false;
      readonly state: MemoryStoreState;
    }
  | {
      readonly ok: false;
      readonly migrated: false;
      readonly unsupportedFutureVersion: boolean;
      readonly state: MemoryStoreState;
      readonly error: string;
    };

const FORBIDDEN_ENVELOPE_KEYS = [
  'messages',
  'history',
  'artifacts',
  'dut_image',
  'fileBlob',
  'dataUrl',
] as const;

const ALLOWED_PROVENANCE_KEYS: ReadonlySet<string> = new Set([
  'source',
  'confirmedByUser',
  'confirmedAt',
  'sessionId',
  'note',
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const CREDENTIAL_KEY_PATTERN =
  /(?:^|[_\-\s.])(?:api[_-]?key|apikey|secret|password|passwd|passphrase|token|private[_-]?key|auth[_-]?header|credential|bearer|cookie|session[_-]?token)(?:$|[_\-\s.])/i;

/**
 * Heuristic patterns for common credential, attachment, and transcript formats.
 * Note: pattern matching is a defense-in-depth guard and cannot detect all sensitive information.
 */
const DISALLOWED_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly message: string }> = [
  {
    pattern: /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
    message: 'Credentials and API keys cannot be stored in memory.',
  },
  {
    pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]{12,}/i,
    message: 'Authorization tokens cannot be stored in memory.',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
    message: 'JWT tokens cannot be stored in memory.',
  },
  {
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s]+@/i,
    message: 'Database connection strings with credentials cannot be stored in memory.',
  },
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    message: 'Private keys cannot be stored in memory.',
  },
  {
    pattern: /\b(?:api[_-]?key|secret|password|passwd|auth[_-]?token|access[_-]?token)\s*[:=]\s*\S{6,}/i,
    message: 'Sensitive credentials cannot be stored in memory.',
  },
  {
    pattern: /data:(?:image|application|audio|video)\/[a-z0-9.+-]+;base64,/i,
    message: 'Binary attachments and data URLs cannot be stored in memory.',
  },
  {
    pattern: /(?:^|\r?\n)\s*(?:assistant|system)\s*:/i,
    message: 'Raw conversation transcripts and assistant claims cannot be stored in memory.',
  },
  {
    pattern: /===\s*(?:CONVERSATION|HISTORY|TRANSCRIPT|ARTIFACT)\b/i,
    message: 'Raw conversation or artifact blocks cannot be stored in memory.',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return isLeap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[9] !== undefined ? Number(match[9]) : 0;
  const offsetMinute = match[10] !== undefined ? Number(match[10]) : 0;

  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (offsetHour > 23 || offsetMinute > 59) return false;

  return Number.isFinite(Date.parse(value));
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function detectDisallowedMemoryContent(text: string): string | null {
  for (const rule of DISALLOWED_PATTERNS) {
    if (rule.pattern.test(text)) {
      return rule.message;
    }
  }
  return null;
}

export function createDefaultMemoryStoreState(now = new Date().toISOString()): MemoryStoreState {
  return {
    version: MEMORY_SCHEMA_VERSION,
    consent: {
      enabled: false,
      updatedAt: null,
    },
    entries: [],
    updatedAt: now,
  };
}

export function isNonStrictPrivacyMode(privacyMode: unknown): privacyMode is Exclude<PrivacyMode, 'strict'> {
  return privacyMode === 'guarded' || privacyMode === 'relaxed';
}

export function canRetrieveMemory(consent: MemoryConsentState, privacyMode: PrivacyMode): boolean {
  return consent.enabled === true && isNonStrictPrivacyMode(privacyMode);
}

export function canWriteMemoryDuringRequest(consent: MemoryConsentState, privacyMode: PrivacyMode): boolean {
  return consent.enabled === true && isNonStrictPrivacyMode(privacyMode);
}

export function validateMemoryProvenance(raw: unknown): MemoryValidationResult<MemoryProvenance> {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'INVALID_INPUT', message: 'Memory provenance must be an object.' };
  }
  for (const prop of Object.keys(raw)) {
    if (!ALLOWED_PROVENANCE_KEYS.has(prop)) {
      return { ok: false, reason: 'INVALID_INPUT', message: `Unsupported provenance field "${prop}".` };
    }
  }
  if (raw.source !== 'user_explicit') {
    return {
      ok: false,
      reason: 'DISALLOWED_CONTENT',
      message: 'Only user-explicit memory provenance is permitted.',
    };
  }
  if (raw.confirmedByUser !== true) {
    return {
      ok: false,
      reason: 'INVALID_INPUT',
      message: 'Memory entries must be explicitly confirmed by the user.',
    };
  }
  if (!isValidIsoTimestamp(raw.confirmedAt)) {
    return {
      ok: false,
      reason: 'INVALID_INPUT',
      message: 'Memory provenance must include a valid ISO-8601 confirmation timestamp.',
    };
  }

  let sessionId: string | undefined;
  if (raw.sessionId !== undefined) {
    if (typeof raw.sessionId !== 'string' || CONTROL_CHAR_PATTERN.test(raw.sessionId)) {
      return { ok: false, reason: 'INVALID_INPUT', message: 'Provenance sessionId must be a valid string.' };
    }
    const trimmedSessionId = raw.sessionId.trim();
    if (!trimmedSessionId || trimmedSessionId.length > MEMORY_LIMITS.MAX_SESSION_ID_CHARS) {
      return { ok: false, reason: 'INVALID_INPUT', message: 'Provenance sessionId exceeds bounds.' };
    }
    const sessionDisallowed = detectDisallowedMemoryContent(trimmedSessionId);
    if (sessionDisallowed) {
      return { ok: false, reason: 'DISALLOWED_CONTENT', message: sessionDisallowed };
    }
    sessionId = trimmedSessionId;
  }

  let note: string | undefined;
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string' || CONTROL_CHAR_PATTERN.test(raw.note)) {
      return { ok: false, reason: 'INVALID_INPUT', message: 'Provenance note must be a valid string.' };
    }
    const trimmedNote = raw.note.trim();
    if (trimmedNote.length > MEMORY_LIMITS.MAX_PROVENANCE_NOTE_CHARS) {
      return { ok: false, reason: 'INVALID_INPUT', message: 'Provenance note exceeds maximum length.' };
    }
    const disallowed = detectDisallowedMemoryContent(trimmedNote);
    if (disallowed) {
      return { ok: false, reason: 'DISALLOWED_CONTENT', message: disallowed };
    }
    if (trimmedNote.length > 0) {
      note = trimmedNote;
    }
  }

  return {
    ok: true,
    value: {
      source: 'user_explicit',
      confirmedByUser: true,
      confirmedAt: raw.confirmedAt,
      ...(sessionId ? { sessionId } : {}),
      ...(note ? { note } : {}),
    },
  };
}

export function validateMemoryCoreFields(raw: Record<string, unknown>): MemoryValidationResult<MemoryContextItem> {
  if (typeof raw.category !== 'string' || !ALLOWED_CATEGORIES.has(raw.category)) {
    return {
      ok: false,
      reason: 'INVALID_INPUT',
      message: 'Memory category must be learning_preference, profile_fact, or engineering_interest.',
    };
  }

  if (typeof raw.key !== 'string' || CONTROL_CHAR_PATTERN.test(raw.key)) {
    return { ok: false, reason: 'INVALID_INPUT', message: 'Memory key must be a valid string.' };
  }
  const key = raw.key.trim();
  if (!key || key.length > MEMORY_LIMITS.MAX_KEY_CHARS) {
    return {
      ok: false,
      reason: 'INVALID_INPUT',
      message: `Memory key must be 1-${MEMORY_LIMITS.MAX_KEY_CHARS} characters.`,
    };
  }
  const keyDisallowed = detectDisallowedMemoryContent(key);
  if (keyDisallowed) {
    return { ok: false, reason: 'DISALLOWED_CONTENT', message: keyDisallowed };
  }

  if (typeof raw.value !== 'string' || CONTROL_CHAR_PATTERN.test(raw.value)) {
    return { ok: false, reason: 'INVALID_INPUT', message: 'Memory value must be a valid string.' };
  }
  const value = raw.value.trim();
  if (!value || value.length > MEMORY_LIMITS.MAX_VALUE_CHARS) {
    return {
      ok: false,
      reason: 'INVALID_INPUT',
      message: `Memory value must be 1-${MEMORY_LIMITS.MAX_VALUE_CHARS} characters.`,
    };
  }
  const valueDisallowed = detectDisallowedMemoryContent(value);
  if (valueDisallowed) {
    return { ok: false, reason: 'DISALLOWED_CONTENT', message: valueDisallowed };
  }

  if (CREDENTIAL_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      reason: 'DISALLOWED_CONTENT',
      message: 'Credential-like keys and values cannot be stored in memory.',
    };
  }
  const comboDisallowed = detectDisallowedMemoryContent(`${key}: ${value}`);
  if (comboDisallowed) {
    return { ok: false, reason: 'DISALLOWED_CONTENT', message: comboDisallowed };
  }

  return {
    ok: true,
    value: {
      category: raw.category as MemoryCategory,
      key,
      value,
    },
  };
}

export function validateMemoryEntryInput(raw: unknown): MemoryValidationResult<MemoryEntryInput> {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'INVALID_INPUT', message: 'Memory entry must be an object.' };
  }

  for (const forbiddenKey of FORBIDDEN_ENVELOPE_KEYS) {
    if (forbiddenKey in raw && raw[forbiddenKey] !== undefined) {
      return {
        ok: false,
        reason: 'DISALLOWED_CONTENT',
        message: `Session or attachment field "${forbiddenKey}" cannot be stored in memory.`,
      };
    }
  }

  const coreResult = validateMemoryCoreFields(raw);
  if (!coreResult.ok) return coreResult;

  const provenanceResult = validateMemoryProvenance(raw.provenance);
  if (!provenanceResult.ok) {
    return provenanceResult;
  }

  return {
    ok: true,
    value: {
      category: coreResult.value.category,
      key: coreResult.value.key,
      value: coreResult.value.value,
      provenance: provenanceResult.value,
    },
  };
}

function validateStoredMemoryEntry(raw: unknown): MemoryEntry | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    !raw.id.trim() ||
    raw.id.length > 128 ||
    CONTROL_CHAR_PATTERN.test(raw.id)
  ) {
    return null;
  }

  const inputResult = validateMemoryEntryInput(raw);
  if (!inputResult.ok) return null;

  const createdAt = isValidIsoTimestamp(raw.createdAt)
    ? raw.createdAt
    : inputResult.value.provenance.confirmedAt;
  const updatedAt = isValidIsoTimestamp(raw.updatedAt) ? raw.updatedAt : createdAt;

  return {
    id: raw.id.trim(),
    category: inputResult.value.category,
    key: inputResult.value.key,
    value: inputResult.value.value,
    provenance: inputResult.value.provenance,
    createdAt,
    updatedAt,
  };
}

export function migrateMemoryStore(raw: unknown): MemoryMigrationResult {
  if (raw === null || raw === undefined) {
    return {
      ok: true,
      migrated: false,
      unsupportedFutureVersion: false,
      state: createDefaultMemoryStoreState(),
    };
  }

  if (!isRecord(raw)) {
    return {
      ok: false,
      migrated: false,
      unsupportedFutureVersion: false,
      state: createDefaultMemoryStoreState(),
      error: 'Corrupted memory store payload.',
    };
  }

  const rawVersion = raw.version;
  if (
    rawVersion !== undefined &&
    (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 0)
  ) {
    return {
      ok: false,
      migrated: false,
      unsupportedFutureVersion: false,
      state: createDefaultMemoryStoreState(),
      error: 'Corrupted memory schema version.',
    };
  }

  if (typeof rawVersion === 'number' && rawVersion > MEMORY_SCHEMA_VERSION) {
    return {
      ok: false,
      migrated: false,
      unsupportedFutureVersion: true,
      state: createDefaultMemoryStoreState(),
      error: 'Unsupported future memory schema version.',
    };
  }

  const isLegacyV0 = rawVersion === undefined || rawVersion === 0;
  const now = isValidIsoTimestamp(raw.updatedAt) ? raw.updatedAt : new Date().toISOString();

  const rawConsent = isRecord(raw.consent) ? raw.consent : null;
  const consentEnabled = rawConsent
    ? rawConsent.enabled === true
    : isLegacyV0 && raw.enabled === true;
  const consentUpdatedAt =
    rawConsent && isValidIsoTimestamp(rawConsent.updatedAt)
      ? rawConsent.updatedAt
      : consentEnabled
      ? now
      : null;

  const rawEntries = Array.isArray(raw.entries)
    ? raw.entries
    : isLegacyV0 && Array.isArray(raw.items)
    ? raw.items
    : [];

  const entries: MemoryEntry[] = [];
  const seenIds = new Set<string>();
  const baseState: MemoryStoreState = {
    version: MEMORY_SCHEMA_VERSION,
    consent: {
      enabled: consentEnabled,
      updatedAt: consentUpdatedAt,
    },
    entries,
    updatedAt: now,
  };

  for (const candidate of rawEntries) {
    if (entries.length >= MEMORY_LIMITS.MAX_ENTRIES) break;
    const valid = validateStoredMemoryEntry(candidate);
    if (!valid || seenIds.has(valid.id)) continue;

    entries.push(valid);
    if (utf8ByteLength(JSON.stringify(baseState)) > MEMORY_LIMITS.MAX_SERIALIZED_BYTES) {
      entries.pop();
      break;
    }
    seenIds.add(valid.id);
  }

  return {
    ok: true,
    migrated: isLegacyV0,
    unsupportedFutureVersion: false,
    state: baseState,
  };
}

export const MEMORY_CONTEXT_LIMITS = {
  MAX_ITEMS: 5,
  MAX_BYTES: 1500,
} as const;

export interface MemoryContextItem {
  readonly category: MemoryCategory;
  readonly key: string;
  readonly value: string;
}

export interface MemoryContextPayload {
  readonly items: readonly MemoryContextItem[];
  readonly sessionAuthorized: boolean;
  readonly privacyMode?: PrivacyMode;
}

const CONTEXT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'about', 'what', 'when',
  'where', 'which', 'how', 'why', 'can', 'could', 'would', 'should', 'please', 'explain',
  'calculate', 'find', 'using', 'use', 'prefer', 'preferred', 'student', 'user',
]);

function tokenizeForRelevance(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_+-]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !CONTEXT_STOP_WORDS.has(token));
  return new Set(tokens);
}

function hasPreferenceConflict(item: MemoryEntry, message: string): boolean {
  if (item.category !== 'learning_preference') return false;
  const val = item.value.toLowerCase();
  const msg = message.toLowerCase();

  // Depth conflicts
  if (/\b(?:concise|brief|short)\b/.test(val) && /\b(?:in\s+detail|detailed|thorough|step-by-step|deep\s+dive)\b/.test(msg)) {
    return true;
  }
  if (/\b(?:detailed|thorough|step-by-step)\b/.test(val) && /\b(?:concise|brief|short|tldr|tl;dr)\b/.test(msg)) {
    return true;
  }

  // Presentation conflicts
  if (/\b(?:visual|diagram|flowchart|chart)\b/.test(val) && /\b(?:text\s*only|no\s+visuals?|no\s+diagrams?|without\s+diagrams?)\b/.test(msg)) {
    return true;
  }
  if (/\b(?:text[-\s]*only|no\s+visuals?)\b/.test(val) && /\b(?:draw|diagram|flowchart|plot|visual|visualize)\b/.test(msg)) {
    return true;
  }

  return false;
}

/**
 * Selects bounded, relevant, confirmed memory entries for advisory request context,
 * stripping provenance, session identifiers, and sensitive or conflicting content.
 */
export function selectRelevantMemoryContext(
  entries: readonly MemoryEntry[],
  message: string
): readonly MemoryContextItem[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const messageTokens = tokenizeForRelevance(message);

  const selected: MemoryContextItem[] = [];
  let usedBytes = 2; // '[]'

  for (const entry of entries) {
    if (selected.length >= MEMORY_CONTEXT_LIMITS.MAX_ITEMS) break;
    if (!entry) continue;
    const provenanceResult = validateMemoryProvenance(entry.provenance);
    if (!provenanceResult.ok) continue;
    const coreResult = validateMemoryCoreFields({
      category: entry.category,
      key: entry.key,
      value: entry.value,
    });
    if (!coreResult.ok) continue;
    if (hasPreferenceConflict(entry, message)) {
      continue;
    }

    const entryTokens = tokenizeForRelevance(`${coreResult.value.key} ${coreResult.value.value}`);
    let hasOverlap = false;
    for (const token of entryTokens) {
      if (messageTokens.has(token)) {
        hasOverlap = true;
        break;
      }
    }
    if (!hasOverlap) continue;

    const item: MemoryContextItem = coreResult.value;
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + (selected.length > 0 ? 1 : 0);
    if (usedBytes + itemBytes > MEMORY_CONTEXT_LIMITS.MAX_BYTES) break;

    selected.push(item);
    usedBytes += itemBytes;
  }

  return selected;
}

export type MemoryContextValidationResult =
  | { readonly ok: true; readonly payload: MemoryContextPayload }
  | {
      readonly ok: false;
      readonly code: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE';
      readonly message: string;
    };

/**
 * Centralized validation for outgoing/incoming MemoryContextPayload across client and server.
 */
export function validateMemoryContextPayload(raw: unknown): MemoryContextValidationResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '"memory" must be an object.' };
  }
  const record = raw as Record<string, unknown>;
  const topKeys = Object.keys(record);
  if (topKeys.some((k) => k !== 'items' && k !== 'sessionAuthorized' && k !== 'privacyMode')) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: '"memory" contains unsupported extra fields.',
    };
  }
  if (record.sessionAuthorized !== true) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Memory transmission requires explicit session authorization.',
    };
  }
  if (!isNonStrictPrivacyMode(record.privacyMode)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Memory transmission is blocked under strict or unknown privacy mode.',
    };
  }
  if (!Array.isArray(record.items)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '"memory.items" must be an array.' };
  }
  if (record.items.length > MEMORY_CONTEXT_LIMITS.MAX_ITEMS) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `"memory.items" exceeds maximum of ${MEMORY_CONTEXT_LIMITS.MAX_ITEMS} items.`,
    };
  }

  const items: MemoryContextItem[] = [];
  for (const rawItem of record.items) {
    if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Each memory item must be an object.' };
    }
    const itemRecord = rawItem as Record<string, unknown>;
    const keys = Object.keys(itemRecord);
    if (keys.some((k) => k !== 'category' && k !== 'key' && k !== 'value')) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: 'Memory items must not include provenance, identifiers, or extra fields.',
      };
    }
    const coreResult = validateMemoryCoreFields(itemRecord);
    if (!coreResult.ok) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: coreResult.message,
      };
    }
    items.push(coreResult.value);
  }

  if (utf8ByteLength(JSON.stringify(items)) > MEMORY_CONTEXT_LIMITS.MAX_BYTES) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Memory context exceeds maximum byte budget.',
    };
  }

  return {
    ok: true,
    payload: {
      items,
      sessionAuthorized: true,
      privacyMode: record.privacyMode,
    },
  };
}
