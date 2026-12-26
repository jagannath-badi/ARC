import {
  MEMORY_LIMITS,
  canRetrieveMemory,
  canWriteMemoryDuringRequest,
  createDefaultMemoryStoreState,
  isNonStrictPrivacyMode,
  migrateMemoryStore,
  utf8ByteLength,
  validateMemoryEntryInput,
  type MemoryEntry,
  type MemoryEntryInput,
  type MemoryEntryUpdate,
  type MemoryStoreState,
  type PrivacyMode,
} from '../../shared/memory.ts';
import type { PersistenceStorageType } from './sessionStorage.ts';

export const LOCAL_MEMORY_STORAGE_KEY = 'arc_local_memory';

export type MemoryPersistenceType = Exclude<PersistenceStorageType, 'indexeddb'>;

export interface MemoryStorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MemoryInspectResult {
  readonly state: MemoryStoreState;
  readonly storageType: MemoryPersistenceType;
  readonly recoveredFromCorruption: boolean;
  readonly migrated: boolean;
  readonly unsupportedFutureVersion: boolean;
  readonly persistentConsentVerified: boolean;
  readonly hasUnresolvedPrivacyOperations?: boolean;
}

export type MemoryWriteErrorReason =
  | 'CONSENT_REQUIRED'
  | 'STRICT_PRIVACY_BLOCKED'
  | 'INVALID_INPUT'
  | 'DISALLOWED_CONTENT'
  | 'STORAGE_LIMIT_REACHED'
  | 'NOT_FOUND'
  | 'UNSUPPORTED_VERSION'
  | 'PERSISTENCE_FAILED';

export type MemoryWriteResult =
  | {
      readonly ok: true;
      readonly entry: MemoryEntry;
      readonly storageType: MemoryPersistenceType;
      readonly persisted: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: MemoryWriteErrorReason;
      readonly message: string;
    };

export interface MemoryConsentResult {
  readonly ok: boolean;
  readonly persisted: boolean;
  readonly state: MemoryStoreState;
  readonly storageType: MemoryPersistenceType;
  readonly reason?: 'UNSUPPORTED_VERSION' | 'PERSISTENCE_FAILED' | 'STORAGE_LIMIT_REACHED';
  readonly message?: string;
}

export interface MemoryDeleteResult {
  readonly ok: boolean;
  readonly persisted: boolean;
  readonly deleted: boolean;
  readonly storageType: MemoryPersistenceType;
  readonly reason?: 'UNSUPPORTED_VERSION' | 'PERSISTENCE_FAILED' | 'STORAGE_LIMIT_REACHED';
  readonly message?: string;
}

export interface MemoryClearResult {
  readonly ok: boolean;
  readonly persisted: boolean;
  readonly storageType: MemoryPersistenceType;
  readonly reason?: 'UNSUPPORTED_VERSION' | 'PERSISTENCE_FAILED' | 'STORAGE_LIMIT_REACHED';
  readonly message?: string;
}

export interface MemoryStore {
  inspect(): Promise<MemoryInspectResult>;
  setConsent(enabled: boolean): Promise<MemoryConsentResult>;
  create(input: MemoryEntryInput): Promise<MemoryWriteResult>;
  update(id: string, patch: MemoryEntryUpdate): Promise<MemoryWriteResult>;
  delete(id: string): Promise<MemoryDeleteResult>;
  clear(): Promise<MemoryClearResult>;
  retrieveForRequest(privacyMode: PrivacyMode): Promise<readonly MemoryEntry[]>;
  writeDuringRequest(input: MemoryEntryInput, privacyMode: PrivacyMode): Promise<MemoryWriteResult>;
}

function resolveDefaultBackend(): MemoryStorageBackend | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

function createMemoryId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `arc-mem-${globalThis.crypto.randomUUID()}`;
  }
  return `arc-mem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

interface AuthorityReadResult {
  readonly state: MemoryStoreState;
  readonly persistentReadable: boolean;
  readonly recoveredFromCorruption: boolean;
  readonly migrated: boolean;
  readonly unsupportedFutureVersion: boolean;
  readonly persistentConsentVerified: boolean;
  readonly hasUnresolvedPrivacyOperations?: boolean;
}

/**
 * Creates a local-first, bounded, versioned memory store using conservative persistent authority.
 */
export function createMemoryStore(options: { readonly backend?: MemoryStorageBackend | null } = {}): MemoryStore {
  const backend = options.backend === undefined ? resolveDefaultBackend() : options.backend;
  let headlessState: MemoryStoreState | null = null;

  // Local privacy/removal suppressions applied only when persistent writes fail.
  let locallyRevokedConsent = false;
  let locallyCleared = false;
  const locallyDeletedIds = new Set<string>();

  function writeToBackend(nextState: MemoryStoreState):
    | { readonly ok: true; readonly persisted: boolean; readonly storageType: MemoryPersistenceType }
    | { readonly ok: false; readonly reason: 'STORAGE_LIMIT_REACHED' | 'PERSISTENCE_FAILED'; readonly message: string } {
    const serialized = JSON.stringify(nextState);
    if (utf8ByteLength(serialized) > MEMORY_LIMITS.MAX_SERIALIZED_BYTES) {
      return {
        ok: false,
        reason: 'STORAGE_LIMIT_REACHED',
        message: 'Memory storage UTF-8 byte limit exceeded.',
      };
    }

    if (!backend) {
      headlessState = nextState;
      return { ok: true, persisted: false, storageType: 'volatile_memory' };
    }

    try {
      backend.setItem(LOCAL_MEMORY_STORAGE_KEY, serialized);
      return { ok: true, persisted: true, storageType: 'local_storage' };
    } catch {
      return {
        ok: false,
        reason: 'PERSISTENCE_FAILED',
        message: 'Failed to persist memory state to local storage.',
      };
    }
  }

  function readAuthority(): AuthorityReadResult {
    if (!backend) {
      if (!headlessState) {
        headlessState = createDefaultMemoryStoreState();
      }
      return {
        state: headlessState,
        persistentReadable: true,
        recoveredFromCorruption: false,
        migrated: false,
        unsupportedFutureVersion: false,
        persistentConsentVerified: true,
      };
    }

    let rawText: string | null;
    try {
      rawText = backend.getItem(LOCAL_MEMORY_STORAGE_KEY);
    } catch {
      return {
        state: createDefaultMemoryStoreState(),
        persistentReadable: false,
        recoveredFromCorruption: false,
        migrated: false,
        unsupportedFutureVersion: false,
        persistentConsentVerified: false,
      };
    }

    if (rawText === null) {
      return {
        state: createDefaultMemoryStoreState(),
        persistentReadable: true,
        recoveredFromCorruption: false,
        migrated: false,
        unsupportedFutureVersion: false,
        persistentConsentVerified: true,
      };
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      const migrated = migrateMemoryStore(parsed);
      if (migrated.unsupportedFutureVersion) {
        return {
          state: migrated.state,
          persistentReadable: true,
          recoveredFromCorruption: false,
          migrated: false,
          unsupportedFutureVersion: true,
          persistentConsentVerified: false,
        };
      }

      if (!migrated.ok) {
        const clean = createDefaultMemoryStoreState();
        const written = writeToBackend(clean);
        return {
          state: clean,
          persistentReadable: written.ok,
          recoveredFromCorruption: true,
          migrated: false,
          unsupportedFutureVersion: false,
          persistentConsentVerified: written.ok,
        };
      }

      if (migrated.migrated) {
        writeToBackend(migrated.state);
      }

      return {
        state: migrated.state,
        persistentReadable: true,
        recoveredFromCorruption: false,
        migrated: migrated.migrated,
        unsupportedFutureVersion: false,
        persistentConsentVerified: true,
      };
    } catch {
      const clean = createDefaultMemoryStoreState();
      const written = writeToBackend(clean);
      return {
        state: clean,
        persistentReadable: written.ok,
        recoveredFromCorruption: true,
        migrated: false,
        unsupportedFutureVersion: false,
        persistentConsentVerified: written.ok,
      };
    }
  }

  function applyLocalSuppressions(authority: AuthorityReadResult): MemoryInspectResult {
    const hasSuppression = locallyRevokedConsent || locallyCleared || locallyDeletedIds.size > 0;
    const effectiveEntries = locallyCleared
      ? []
      : authority.state.entries.filter((entry) => !locallyDeletedIds.has(entry.id));

    const effectiveConsent = locallyRevokedConsent
      ? { enabled: false, updatedAt: authority.state.consent.updatedAt }
      : authority.state.consent;

    const effectiveState: MemoryStoreState = hasSuppression
      ? {
          ...authority.state,
          consent: effectiveConsent,
          entries: effectiveEntries,
        }
      : authority.state;

    const storageType: MemoryPersistenceType =
      !backend || !authority.persistentReadable || authority.unsupportedFutureVersion || hasSuppression
        ? 'volatile_memory'
        : 'local_storage';

    return {
      state: effectiveState,
      storageType,
      recoveredFromCorruption: authority.recoveredFromCorruption,
      migrated: authority.migrated,
      unsupportedFutureVersion: authority.unsupportedFutureVersion,
      persistentConsentVerified: authority.persistentConsentVerified,
      hasUnresolvedPrivacyOperations:
        locallyRevokedConsent || locallyCleared || locallyDeletedIds.size > 0,
    };
  }

  return {
    async inspect() {
      return applyLocalSuppressions(readAuthority());
    },

    async setConsent(enabled: boolean) {
      const authority = readAuthority();
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          persisted: false,
          state: authority.state,
          storageType: 'volatile_memory',
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot modify consent because stored memory uses an unsupported future schema version.',
        };
      }
      if (!authority.persistentReadable) {
        if (enabled === false) {
          locallyRevokedConsent = true;
        }
        return {
          ok: false,
          persisted: false,
          state: applyLocalSuppressions(authority).state,
          storageType: 'volatile_memory',
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot modify consent because persistent storage is unreadable.',
        };
      }

      const now = new Date().toISOString();
      const nextState: MemoryStoreState = {
        ...authority.state,
        consent: {
          enabled: enabled === true,
          updatedAt: now,
        },
        updatedAt: now,
      };

      const written = writeToBackend(nextState);
      if (!written.ok) {
        if (enabled === false) {
          locallyRevokedConsent = true;
          return {
            ok: false,
            persisted: false,
            state: applyLocalSuppressions(authority).state,
            storageType: 'volatile_memory',
            reason: written.reason,
            message: written.message,
          };
        }
        return {
          ok: false,
          persisted: false,
          state: applyLocalSuppressions(authority).state,
          storageType: 'volatile_memory',
          reason: written.reason,
          message: written.message,
        };
      }

      locallyRevokedConsent = false;
      return {
        ok: true,
        persisted: written.persisted,
        state: nextState,
        storageType: written.storageType,
      };
    },

    async create(input: MemoryEntryInput) {
      const authority = readAuthority();
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot write memory because stored data uses an unsupported future schema version.',
        };
      }
      if (!authority.persistentReadable) {
        return {
          ok: false,
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot write memory because persistent storage is unreadable.',
        };
      }

      const effective = applyLocalSuppressions(authority);
      if (!effective.state.consent.enabled) {
        return {
          ok: false,
          reason: 'CONSENT_REQUIRED',
          message: 'Memory is disabled. Explicit user opt-in is required before saving entries.',
        };
      }

      if (authority.state.entries.length >= MEMORY_LIMITS.MAX_ENTRIES) {
        return {
          ok: false,
          reason: 'STORAGE_LIMIT_REACHED',
          message: `Memory storage limit (${MEMORY_LIMITS.MAX_ENTRIES} entries) reached.`,
        };
      }

      const validation = validateMemoryEntryInput(input);
      if (!validation.ok) {
        return {
          ok: false,
          reason: validation.reason,
          message: validation.message,
        };
      }

      const now = new Date().toISOString();
      const entry: MemoryEntry = {
        id: createMemoryId(),
        category: validation.value.category,
        key: validation.value.key,
        value: validation.value.value,
        provenance: validation.value.provenance,
        createdAt: now,
        updatedAt: now,
      };

      const nextState: MemoryStoreState = {
        ...authority.state,
        entries: [...authority.state.entries, entry],
        updatedAt: now,
      };

      const written = writeToBackend(nextState);
      if (!written.ok) {
        return {
          ok: false,
          reason: written.reason,
          message: written.message,
        };
      }

      return {
        ok: true,
        entry,
        storageType: written.storageType,
        persisted: written.persisted,
      };
    },

    async update(id: string, patch: MemoryEntryUpdate) {
      const authority = readAuthority();
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot update memory because stored data uses an unsupported future schema version.',
        };
      }
      if (!authority.persistentReadable) {
        return {
          ok: false,
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot update memory because persistent storage is unreadable.',
        };
      }

      const effective = applyLocalSuppressions(authority);
      if (!effective.state.consent.enabled) {
        return {
          ok: false,
          reason: 'CONSENT_REQUIRED',
          message: 'Memory is disabled. Explicit user opt-in is required before updating entries.',
        };
      }

      if (locallyDeletedIds.has(id) || locallyCleared) {
        return {
          ok: false,
          reason: 'NOT_FOUND',
          message: 'Memory entry not found.',
        };
      }

      const index = authority.state.entries.findIndex((item) => item.id === id);
      if (index === -1) {
        return {
          ok: false,
          reason: 'NOT_FOUND',
          message: 'Memory entry not found.',
        };
      }

      const existing = authority.state.entries[index]!;
      const mergedInput: MemoryEntryInput = {
        category: patch.category ?? existing.category,
        key: patch.key ?? existing.key,
        value: patch.value ?? existing.value,
        provenance: patch.provenance,
      };

      const validation = validateMemoryEntryInput(mergedInput);
      if (!validation.ok) {
        return {
          ok: false,
          reason: validation.reason,
          message: validation.message,
        };
      }

      const now = new Date().toISOString();
      const updatedEntry: MemoryEntry = {
        ...existing,
        category: validation.value.category,
        key: validation.value.key,
        value: validation.value.value,
        provenance: validation.value.provenance,
        updatedAt: now,
      };

      const nextEntries = [...authority.state.entries];
      nextEntries[index] = updatedEntry;
      const nextState: MemoryStoreState = {
        ...authority.state,
        entries: nextEntries,
        updatedAt: now,
      };

      const written = writeToBackend(nextState);
      if (!written.ok) {
        return {
          ok: false,
          reason: written.reason,
          message: written.message,
        };
      }

      return {
        ok: true,
        entry: updatedEntry,
        storageType: written.storageType,
        persisted: written.persisted,
      };
    },

    async delete(id: string) {
      const authority = readAuthority();
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          persisted: false,
          deleted: false,
          storageType: 'volatile_memory',
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot delete entry because stored data uses an unsupported future schema version.',
        };
      }
      if (!authority.persistentReadable) {
        locallyDeletedIds.add(id);
        return {
          ok: false,
          persisted: false,
          deleted: false,
          storageType: 'volatile_memory',
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot delete entry because persistent storage is unreadable.',
        };
      }

      const nextEntries = authority.state.entries.filter((item) => item.id !== id);
      if (nextEntries.length === authority.state.entries.length) {
        locallyDeletedIds.delete(id);
        return {
          ok: true,
          persisted: Boolean(backend),
          deleted: false,
          storageType: backend ? 'local_storage' : 'volatile_memory',
        };
      }

      const nextState: MemoryStoreState = {
        ...authority.state,
        entries: nextEntries,
        updatedAt: new Date().toISOString(),
      };

      const written = writeToBackend(nextState);
      if (!written.ok) {
        locallyDeletedIds.add(id);
        return {
          ok: false,
          persisted: false,
          deleted: true,
          storageType: 'volatile_memory',
          reason: written.reason,
          message: written.message,
        };
      }

      locallyDeletedIds.delete(id);
      return {
        ok: true,
        persisted: written.persisted,
        deleted: true,
        storageType: written.storageType,
      };
    },

    async clear() {
      const authority = readAuthority();
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          persisted: false,
          storageType: 'volatile_memory',
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot clear memory because stored data uses an unsupported future schema version.',
        };
      }
      if (!authority.persistentReadable) {
        locallyCleared = true;
        return {
          ok: false,
          persisted: false,
          storageType: 'volatile_memory',
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot clear memory because persistent storage is unreadable.',
        };
      }

      const nextState: MemoryStoreState = {
        ...authority.state,
        entries: [],
        updatedAt: new Date().toISOString(),
      };

      const written = writeToBackend(nextState);
      if (!written.ok) {
        locallyCleared = true;
        return {
          ok: false,
          persisted: false,
          storageType: 'volatile_memory',
          reason: written.reason,
          message: written.message,
        };
      }

      locallyCleared = false;
      locallyDeletedIds.clear();
      return {
        ok: true,
        persisted: written.persisted,
        storageType: written.storageType,
      };
    },

    async retrieveForRequest(privacyMode: PrivacyMode) {
      if (!isNonStrictPrivacyMode(privacyMode)) {
        return [];
      }
      const authority = readAuthority();
      if (!authority.persistentReadable || !authority.persistentConsentVerified || authority.unsupportedFutureVersion) {
        return [];
      }
      const effective = applyLocalSuppressions(authority);
      if (!canRetrieveMemory(effective.state.consent, privacyMode)) {
        return [];
      }
      return effective.state.entries;
    },

    async writeDuringRequest(input: MemoryEntryInput, privacyMode: PrivacyMode) {
      if (!isNonStrictPrivacyMode(privacyMode)) {
        return {
          ok: false,
          reason: 'STRICT_PRIVACY_BLOCKED',
          message: 'Privacy mode blocks memory writes during requests.',
        };
      }
      const authority = readAuthority();
      if (!authority.persistentReadable || !authority.persistentConsentVerified) {
        return {
          ok: false,
          reason: 'PERSISTENCE_FAILED',
          message: 'Cannot write memory because persistent consent cannot be reliably established.',
        };
      }
      if (authority.unsupportedFutureVersion) {
        return {
          ok: false,
          reason: 'UNSUPPORTED_VERSION',
          message: 'Cannot write memory because stored data uses an unsupported future schema version.',
        };
      }
      const effective = applyLocalSuppressions(authority);
      if (!canWriteMemoryDuringRequest(effective.state.consent, privacyMode)) {
        return {
          ok: false,
          reason: 'CONSENT_REQUIRED',
          message: 'Memory is disabled. Explicit user opt-in is required before saving entries.',
        };
      }
      return this.create(input);
    },
  };
}

let sharedMemoryStoreInstance: MemoryStore | null = null;

/**
 * Returns the single application-lifetime memory store so local privacy suppressions
 * are preserved across requests.
 */
export function getSharedMemoryStore(): MemoryStore {
  if (!sharedMemoryStoreInstance) {
    sharedMemoryStoreInstance = createMemoryStore();
  }
  return sharedMemoryStoreInstance;
}
