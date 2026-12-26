import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MEMORY_LIMITS,
  MEMORY_SCHEMA_VERSION,
  canRetrieveMemory,
  canWriteMemoryDuringRequest,
  migrateMemoryStore,
  validateMemoryEntryInput,
  type MemoryEntryInput,
} from '../shared/memory.js';
import {
  LOCAL_MEMORY_STORAGE_KEY,
  createMemoryStore,
  type MemoryStorageBackend,
} from '../src/utils/memoryStorage.ts';
import {
  LOCAL_SESSIONS_STORAGE_KEY,
  deleteSessionFromStorage,
  listSessionsFromStorage,
  saveSessionToStorage,
} from '../src/utils/sessionStorage.ts';

function createMockLocalStorage(initial: Record<string, string> = {}): MemoryStorageBackend & {
  dump: () => Record<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
    dump() {
      return Object.fromEntries(store.entries());
    },
  };
}

function makeValidInput(overrides: Partial<MemoryEntryInput> = {}): MemoryEntryInput {
  return {
    category: 'learning_preference',
    key: 'explanation_depth',
    value: 'Prefer intuitive analogies before formal Laplace derivations.',
    provenance: {
      source: 'user_explicit',
      confirmedByUser: true,
      confirmedAt: '2026-12-01T09:00:00.000Z',
      sessionId: 'arc-session-1',
      note: 'User confirmed in study preferences.',
    },
    ...overrides,
  };
}

describe('ARC Stage 2C.1 — Memory Foundation', () => {
  it('disables memory by default and enforces explicit opt-in consent', async () => {
    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });

    const initial = await memory.inspect();
    assert.equal(initial.state.version, MEMORY_SCHEMA_VERSION);
    assert.equal(initial.state.consent.enabled, false);
    assert.equal(initial.state.consent.updatedAt, null);
    assert.deepEqual(initial.state.entries, []);

    const blockedCreate = await memory.create(makeValidInput());
    assert.equal(blockedCreate.ok, false);
    if (!blockedCreate.ok) {
      assert.equal(blockedCreate.reason, 'CONSENT_REQUIRED');
    }

    const enabled = await memory.setConsent(true);
    assert.equal(enabled.ok, true);
    assert.equal(enabled.state.consent.enabled, true);
    assert.ok(enabled.state.consent.updatedAt);

    const created = await memory.create(makeValidInput());
    assert.equal(created.ok, true);

    await memory.setConsent(false);
    const blockedAfterRevoke = await memory.create(
      makeValidInput({ key: 'math_style', value: 'Show intermediate phasor steps.' })
    );
    assert.equal(blockedAfterRevoke.ok, false);
    if (!blockedAfterRevoke.ok) {
      assert.equal(blockedAfterRevoke.reason, 'CONSENT_REQUIRED');
    }

    const retrievedWhenDisabled = await memory.retrieveForRequest('guarded');
    assert.deepEqual(retrievedWhenDisabled, []);
  });

  it('persists typed entries with provenance across reloads and supports inspect, update, delete, and clear', async () => {
    const backend = createMockLocalStorage();
    const memoryA = createMemoryStore({ backend });
    await memoryA.setConsent(true);

    const pref = await memoryA.create(makeValidInput());
    const fact = await memoryA.create(
      makeValidInput({
        category: 'profile_fact',
        key: 'academic_level',
        value: 'Second-year B.Tech ETC student',
      })
    );
    const interest = await memoryA.create(
      makeValidInput({
        category: 'engineering_interest',
        key: 'focus_area',
        value: 'Analog filter design and RF front-ends',
      })
    );

    assert.equal(pref.ok, true);
    assert.equal(fact.ok, true);
    assert.equal(interest.ok, true);
    if (!pref.ok || !fact.ok || !interest.ok) throw new Error('Expected creates to succeed');

    const rawPersisted = backend.getItem(LOCAL_MEMORY_STORAGE_KEY);
    assert.ok(rawPersisted, 'Expected memory state to be persisted under arc_local_memory');

    // Reload with a fresh store instance over the same storage backend
    const memoryB = createMemoryStore({ backend });
    const inspected = await memoryB.inspect();
    assert.equal(inspected.storageType, 'local_storage');
    assert.equal(inspected.state.consent.enabled, true);
    assert.equal(inspected.state.entries.length, 3);
    assert.equal(inspected.state.entries[0]?.provenance.source, 'user_explicit');
    assert.equal(inspected.state.entries[0]?.provenance.confirmedByUser, true);

    const updated = await memoryB.update(pref.entry.id, {
      value: 'Prefer concise derivations with numerical sanity checks.',
      provenance: {
        source: 'user_explicit',
        confirmedByUser: true,
        confirmedAt: '2026-12-01T09:10:00.000Z',
      },
    });
    assert.equal(updated.ok, true);
    if (updated.ok) {
      assert.equal(updated.entry.id, pref.entry.id);
      assert.equal(updated.entry.createdAt, pref.entry.createdAt);
      assert.equal(updated.entry.value, 'Prefer concise derivations with numerical sanity checks.');
    }

    const deleted = await memoryB.delete(fact.entry.id);
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal((await memoryB.inspect()).state.entries.length, 2);

    const deletedMissing = await memoryB.delete('non-existent-id');
    assert.equal(deletedMissing.ok, true);
    assert.equal(deletedMissing.deleted, false);

    const cleared = await memoryB.clear();
    assert.equal(cleared.ok, true);
    const afterClear = await memoryB.inspect();
    assert.deepEqual(afterClear.state.entries, []);
    assert.equal(afterClear.state.consent.enabled, true);
  });

  it('recovers safely from corrupted storage, future versions, and migrates legacy v0 records', async () => {
    const corruptedBackend = createMockLocalStorage({
      [LOCAL_MEMORY_STORAGE_KEY]: '{not-valid-json',
    });
    const corruptedStore = createMemoryStore({ backend: corruptedBackend });
    const recovered = await corruptedStore.inspect();
    assert.equal(recovered.recoveredFromCorruption, true);
    assert.equal(recovered.state.version, MEMORY_SCHEMA_VERSION);
    assert.equal(recovered.state.consent.enabled, false);
    assert.deepEqual(recovered.state.entries, []);

    const futureMigration = migrateMemoryStore({
      version: 999,
      consent: { enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' },
      entries: [],
    });
    assert.equal(futureMigration.ok, false);
    assert.equal(futureMigration.state.version, MEMORY_SCHEMA_VERSION);
    assert.equal(futureMigration.state.consent.enabled, false);
    assert.deepEqual(futureMigration.state.entries, []);

    const legacyV0 = {
      version: 0,
      enabled: true,
      items: [
        {
          id: 'mem-1',
          category: 'engineering_interest',
          key: 'topic',
          value: 'Power electronics and buck converters',
          provenance: {
            source: 'user_explicit',
            confirmedByUser: true,
            confirmedAt: '2026-11-30T10:00:00.000Z',
          },
          createdAt: '2026-11-30T10:00:00.000Z',
          updatedAt: '2026-11-30T10:00:00.000Z',
        },
        {
          // Unconfirmed entry must be dropped during migration
          id: 'mem-2',
          category: 'profile_fact',
          key: 'unconfirmed',
          value: 'Should be dropped',
          provenance: {
            source: 'assistant',
            confirmedByUser: false,
            confirmedAt: '2026-11-30T10:00:00.000Z',
          },
        },
        {
          // Secret must be dropped during migration
          id: 'mem-3',
          category: 'profile_fact',
          key: 'api_key',
          value: 'sk-1234567890abcdef1234567890abcdef',
          provenance: {
            source: 'user_explicit',
            confirmedByUser: true,
            confirmedAt: '2026-11-30T10:00:00.000Z',
          },
        },
      ],
    };

    const migrated = migrateMemoryStore(legacyV0);
    assert.equal(migrated.ok, true);
    assert.equal(migrated.migrated, true);
    assert.equal(migrated.state.version, MEMORY_SCHEMA_VERSION);
    assert.equal(migrated.state.consent.enabled, true);
    assert.equal(migrated.state.entries.length, 1);
    assert.equal(migrated.state.entries[0]?.id, 'mem-1');
  });

  it('rejects unconfirmed entries, assistant claims, raw conversations, attachments, credentials, and oversized payloads', async () => {
    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);

    const disallowedInputs: Array<{ label: string; input: unknown }> = [
      {
        label: 'unconfirmed entry',
        input: {
          ...makeValidInput(),
          provenance: {
            source: 'user_explicit',
            confirmedByUser: false,
            confirmedAt: '2026-12-01T09:00:00.000Z',
          },
        },
      },
      {
        label: 'assistant source',
        input: {
          ...makeValidInput(),
          provenance: {
            source: 'assistant',
            confirmedByUser: true,
            confirmedAt: '2026-12-01T09:00:00.000Z',
          },
        },
      },
      {
        label: 'API key / credential',
        input: makeValidInput({
          key: 'provider_key',
          value: 'Use sk-proj-abcdefghijklmnopqrstuvwxyz123456 for calls',
        }),
      },
      {
        label: 'Bearer token',
        input: makeValidInput({
          key: 'auth_header',
          value: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        }),
      },
      {
        label: 'data URL attachment',
        input: makeValidInput({
          key: 'circuit_image',
          value: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        }),
      },
      {
        label: 'raw conversation transcript',
        input: makeValidInput({
          key: 'chat_log',
          value: 'user: calculate RC cutoff\nassistant: the cutoff frequency is 1.59 kHz',
        }),
      },
      {
        label: 'oversized value',
        input: makeValidInput({
          value: 'x'.repeat(MEMORY_LIMITS.MAX_VALUE_CHARS + 1),
        }),
      },
    ];

    for (const testCase of disallowedInputs) {
      const validation = validateMemoryEntryInput(testCase.input);
      assert.equal(validation.ok, false, `Expected ${testCase.label} to fail validation`);

      const createRes = await memory.create(testCase.input as MemoryEntryInput);
      assert.equal(createRes.ok, false, `Expected ${testCase.label} create to be rejected`);
    }

    assert.deepEqual((await memory.inspect()).state.entries, []);

    // Enforce bounded entry count
    for (let i = 0; i < MEMORY_LIMITS.MAX_ENTRIES; i++) {
      const res = await memory.create(
        makeValidInput({
          key: `pref_${i}`,
          value: `Learning preference number ${i}`,
        })
      );
      assert.equal(res.ok, true);
    }

    const overflow = await memory.create(
      makeValidInput({
        key: 'pref_overflow',
        value: 'Should exceed MAX_ENTRIES',
      })
    );
    assert.equal(overflow.ok, false);
    if (!overflow.ok) {
      assert.equal(overflow.reason, 'STORAGE_LIMIT_REACHED');
    }
  });

  it('keeps memory strictly isolated from session history and temporary circuit parameters', async () => {
    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);
    await memory.create(
      makeValidInput({
        category: 'engineering_interest',
        key: 'domain',
        value: 'Control systems and Bode plots',
      })
    );

    const savedSession = await saveSessionToStorage({
      id: 'arc-session-isolation-test',
      title: 'RC Circuit Session',
      messages: [
        { id: 'u1', role: 'user', content: 'R = 10 kΩ, C = 100 nF, find cutoff.' },
        { id: 'a1', role: 'assistant', content: 'fc = 159.15 Hz.' },
      ],
    });

    assert.equal(savedSession.id, 'arc-session-isolation-test');
    const sessionsBeforeClear = await listSessionsFromStorage();
    assert.ok(sessionsBeforeClear.some((s) => s.id === 'arc-session-isolation-test'));

    // Clearing memory must not touch session storage
    await memory.clear();
    const sessionsAfterClear = await listSessionsFromStorage();
    assert.ok(sessionsAfterClear.some((s) => s.id === 'arc-session-isolation-test'));
    assert.equal(backend.getItem(LOCAL_SESSIONS_STORAGE_KEY), null);

    // Deleting session must not touch memory entries
    await memory.create(
      makeValidInput({
        category: 'profile_fact',
        key: 'course',
        value: 'Analog Integrated Circuits',
      })
    );
    await deleteSessionFromStorage('arc-session-isolation-test');
    const inspected = await memory.inspect();
    assert.equal(inspected.state.entries.length, 1);
    assert.equal(inspected.state.entries[0]?.key, 'course');
  });

  it('prevents memory retrieval and writes during requests when strict privacy is enabled', async () => {
    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);
    await memory.create(makeValidInput());

    assert.equal(canRetrieveMemory({ enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' }, 'strict'), false);
    assert.equal(canWriteMemoryDuringRequest({ enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' }, 'strict'), false);
    assert.equal(canRetrieveMemory({ enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' }, 'guarded'), true);
    assert.equal(canWriteMemoryDuringRequest({ enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' }, 'guarded'), true);

    const strictEntries = await memory.retrieveForRequest('strict');
    assert.deepEqual(strictEntries, []);

    const strictWrite = await memory.writeDuringRequest(
      makeValidInput({ key: 'blocked_in_strict', value: 'Should not be persisted' }),
      'strict'
    );
    assert.equal(strictWrite.ok, false);
    if (!strictWrite.ok) {
      assert.equal(strictWrite.reason, 'STRICT_PRIVACY_BLOCKED');
    }

    const guardedEntries = await memory.retrieveForRequest('guarded');
    assert.equal(guardedEntries.length, 1);

    const guardedWrite = await memory.writeDuringRequest(
      makeValidInput({ key: 'allowed_in_guarded', value: 'Allowed when opted in and guarded' }),
      'guarded'
    );
    assert.equal(guardedWrite.ok, true);
    assert.equal((await memory.inspect()).state.entries.length, 2);
  });

  it('falls back cleanly to volatile_memory when localStorage is unavailable', async () => {
    const memory = createMemoryStore({ backend: null });
    const initial = await memory.inspect();
    assert.equal(initial.storageType, 'volatile_memory');
    assert.equal(initial.state.version, MEMORY_SCHEMA_VERSION);
    assert.deepEqual(initial.state.consent, { enabled: false, updatedAt: null });
    assert.deepEqual(initial.state.entries, []);

    await memory.setConsent(true);
    const created = await memory.create(makeValidInput());
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.equal(created.storageType, 'volatile_memory');
    }
    assert.equal((await memory.inspect()).state.entries.length, 1);
  });

  it('fails closed on creates when readable storage is unwritable without corrupting persistent state', async () => {
    const initialPersisted = JSON.stringify({
      version: MEMORY_SCHEMA_VERSION,
      consent: { enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' },
      entries: [
        {
          id: 'mem-stale-1',
          category: 'profile_fact',
          key: 'stale_key',
          value: 'Stale persisted value',
          provenance: {
            source: 'user_explicit',
            confirmedByUser: true,
            confirmedAt: '2026-12-01T09:00:00.000Z',
          },
          createdAt: '2026-12-01T09:00:00.000Z',
          updatedAt: '2026-12-01T09:00:00.000Z',
        },
      ],
      updatedAt: '2026-12-01T09:00:00.000Z',
    });

    const readOnlyStore = new Map<string, string>([[LOCAL_MEMORY_STORAGE_KEY, initialPersisted]]);
    const readableUnwritableBackend: MemoryStorageBackend = {
      getItem: (key) => readOnlyStore.get(key) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('ReadOnlyError');
      },
    };

    const memory = createMemoryStore({ backend: readableUnwritableBackend });
    const created = await memory.create(
      makeValidInput({ key: 'newer_volatile', value: 'Newer volatile value' })
    );
    assert.equal(created.ok, false);
    if (!created.ok) {
      assert.equal(created.reason, 'PERSISTENCE_FAILED');
    }

    const inspected = await memory.inspect();
    assert.equal(inspected.storageType, 'local_storage');
    assert.equal(inspected.state.entries.length, 1);
    assert.equal(inspected.state.entries[0]?.key, 'stale_key');

    const retrieved = await memory.retrieveForRequest('guarded');
    assert.equal(retrieved.length, 1);
  });

  it('fails safely on consent revocation, deletion, and clear when persistence fails without resurrecting stale memory', async () => {
    const backing = new Map<string, string>();
    let failWrites = false;
    const flakyBackend: MemoryStorageBackend = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, val) => {
        if (failWrites) throw new Error('QuotaExceededError');
        backing.set(key, val);
      },
      removeItem: (key) => {
        if (failWrites) throw new Error('ReadOnlyError');
        backing.delete(key);
      },
    };

    const memory = createMemoryStore({ backend: flakyBackend });
    await memory.setConsent(true);
    const created = await memory.create(makeValidInput({ key: 'persisted_pref', value: 'Show Bode plots' }));
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error('Expected create to succeed');

    // Now simulate unwritable storage for revocation, deletion, and clear
    failWrites = true;

    const delRes = await memory.delete(created.entry.id);
    assert.equal(delRes.ok, false);
    assert.equal(delRes.persisted, false);
    assert.equal(delRes.storageType, 'volatile_memory');
    // Must not resurrect deleted entry in current session
    assert.deepEqual((await memory.inspect()).state.entries, []);
    assert.deepEqual(await memory.retrieveForRequest('guarded'), []);

    const clearRes = await memory.clear();
    assert.equal(clearRes.ok, false);
    assert.equal(clearRes.persisted, false);
    assert.deepEqual((await memory.inspect()).state.entries, []);

    const revokeRes = await memory.setConsent(false);
    assert.equal(revokeRes.ok, false);
    assert.equal(revokeRes.persisted, false);
    assert.equal(revokeRes.state.consent.enabled, false);
    assert.deepEqual(await memory.retrieveForRequest('guarded'), []);

    // Verify a fresh instance over the still-unmodified backend sees the durable backend state honestly
    failWrites = false;
    const fresh = createMemoryStore({ backend: flakyBackend });
    const freshInspect = await fresh.inspect();
    assert.equal(freshInspect.state.entries.length, 1);
  });

  it('preserves unsupported future schemas without destructive overwrite', async () => {
    const futurePayload = JSON.stringify({
      version: 99,
      consent: { enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' },
      entries: [{ id: 'future-1', futureField: 'keep-me' }],
      updatedAt: '2026-12-01T09:00:00.000Z',
    });
    const backend = createMockLocalStorage({
      [LOCAL_MEMORY_STORAGE_KEY]: futurePayload,
    });
    const memory = createMemoryStore({ backend });

    const inspected = await memory.inspect();
    assert.equal(inspected.unsupportedFutureVersion, true);
    assert.equal(inspected.state.consent.enabled, false);
    assert.deepEqual(inspected.state.entries, []);
    // Must not overwrite future payload in storage
    assert.equal(backend.getItem(LOCAL_MEMORY_STORAGE_KEY), futurePayload);

    const retrieved = await memory.retrieveForRequest('guarded');
    assert.deepEqual(retrieved, []);

    const blockedMutation = await memory.setConsent(true);
    assert.equal(blockedMutation.ok, false);
    assert.equal(backend.getItem(LOCAL_MEMORY_STORAGE_KEY), futurePayload);
  });

  it('enforces serialized UTF-8 byte limits during migration and all mutations', async () => {
    // 50 entries with multi-byte UTF-8 characters ('Ω' = 3 bytes each) exceed 32,768 bytes
    const multiByteValue = 'Ω'.repeat(280); // 840 UTF-8 bytes per entry
    const oversizedLegacyEntries = Array.from({ length: 50 }, (_, idx) => ({
      id: `mem-utf8-${idx}`,
      category: 'learning_preference',
      key: `pref_${idx}`,
      value: multiByteValue,
      provenance: {
        source: 'user_explicit',
        confirmedByUser: true,
        confirmedAt: '2026-12-01T09:00:00.000Z',
      },
      createdAt: '2026-12-01T09:00:00.000Z',
      updatedAt: '2026-12-01T09:00:00.000Z',
    }));

    const migrated = migrateMemoryStore({
      version: 0,
      enabled: true,
      items: oversizedLegacyEntries,
    });
    assert.equal(migrated.ok, true);
    const migratedBytes = new TextEncoder().encode(JSON.stringify(migrated.state)).length;
    assert.ok(
      migratedBytes <= MEMORY_LIMITS.MAX_SERIALIZED_BYTES,
      `Expected migrated UTF-8 bytes (${migratedBytes}) <= ${MEMORY_LIMITS.MAX_SERIALIZED_BYTES}`
    );
    assert.ok(migrated.state.entries.length < 50);

    // Also verify mutation byte-limit enforcement
    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);

    let hitByteLimit = false;
    for (let i = 0; i < MEMORY_LIMITS.MAX_ENTRIES; i++) {
      const res = await memory.create(
        makeValidInput({
          key: `utf8_pref_${i}`,
          value: multiByteValue,
        })
      );
      if (!res.ok) {
        assert.equal(res.reason, 'STORAGE_LIMIT_REACHED');
        hitByteLimit = true;
        break;
      }
    }
    assert.equal(hitByteLimit, true);
  });

  it('rejects credential-like key/value combinations, invalid ISO timestamps, and invalid privacy modes (fail-closed)', async () => {
    const credentialCombos: MemoryEntryInput[] = [
      makeValidInput({ key: 'openai_api_key', value: 'my-unprefixed-secret-value-987654' }),
      makeValidInput({ key: 'password', value: 'correct-horse-battery-staple' }),
      makeValidInput({ key: 'auth_token', value: 'tok_live_9876543210abcdef' }),
      makeValidInput({ key: 'db_url', value: 'postgres://admin:supersecret@db.example.com:5432/arc' }),
    ];
    for (const combo of credentialCombos) {
      const check = validateMemoryEntryInput(combo);
      assert.equal(check.ok, false, `Expected credential combo (${combo.key}) to be rejected`);
    }

    const badTimestamps = [
      'May 1, 2026',
      '2026-02-30T00:00:00.000Z',
      '2026-13-01T00:00:00Z',
      'not-an-iso-timestamp',
    ];
    for (const ts of badTimestamps) {
      const check = validateMemoryEntryInput(
        makeValidInput({
          provenance: {
            source: 'user_explicit',
            confirmedByUser: true,
            confirmedAt: ts,
          },
        })
      );
      assert.equal(check.ok, false, `Expected invalid ISO timestamp (${ts}) to be rejected`);
    }

    const consent = { enabled: true, updatedAt: '2026-12-01T09:00:00.000Z' };
    assert.equal(canRetrieveMemory(consent, 'unknown' as never), false);
    assert.equal(canWriteMemoryDuringRequest(consent, '' as never), false);

    const backend = createMockLocalStorage();
    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);
    await memory.create(makeValidInput());

    assert.deepEqual(await memory.retrieveForRequest('invalid-mode' as never), []);
    const invalidWrite = await memory.writeDuringRequest(
      makeValidInput({ key: 'k2', value: 'v2' }),
      'invalid-mode' as never
    );
    assert.equal(invalidWrite.ok, false);
    if (!invalidWrite.ok) {
      assert.equal(invalidWrite.reason, 'STRICT_PRIVACY_BLOCKED');
    }
  });
});
