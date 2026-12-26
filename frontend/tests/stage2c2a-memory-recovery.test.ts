import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemoryEntryInput } from '../shared/memory.js';
import {
  LOCAL_MEMORY_STORAGE_KEY,
  createMemoryStore,
  type MemoryStorageBackend,
} from '../src/utils/memoryStorage.ts';

function makeValidInput(overrides: Partial<MemoryEntryInput> = {}): MemoryEntryInput {
  return {
    category: 'learning_preference',
    key: 'explanation_depth',
    value: 'Prefer intuitive analogies before formal derivations.',
    provenance: {
      source: 'user_explicit',
      confirmedByUser: true,
      confirmedAt: '2026-12-01T10:00:00.000Z',
    },
    ...overrides,
  };
}

describe('ARC Stage 2C.2A — Memory Recovery Safeguards', () => {
  it('persists a retried deletion after storage recovers', async () => {
    const backing = new Map<string, string>();
    let failWrites = false;
    const backend: MemoryStorageBackend = {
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

    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);
    const created = await memory.create(makeValidInput({ key: 'retry_del', value: 'Delete me' }));
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error('Expected create to succeed');

    // First delete fails to persist
    failWrites = true;
    const firstDelete = await memory.delete(created.entry.id);
    assert.equal(firstDelete.ok, false);
    assert.equal(firstDelete.persisted, false);
    assert.equal(firstDelete.deleted, true);

    // Storage recovers; retrying delete must persist the removal
    failWrites = false;
    const retryDelete = await memory.delete(created.entry.id);
    assert.equal(retryDelete.ok, true);
    assert.equal(retryDelete.persisted, true);
    assert.equal(retryDelete.storageType, 'local_storage');

    // Fresh instance must see the entry durably removed
    const fresh = createMemoryStore({ backend });
    assert.deepEqual((await fresh.inspect()).state.entries, []);
  });

  it('respects externally revoked consent even when another instance has pending volatile state', async () => {
    const backing = new Map<string, string>();
    let failWrites = false;
    const backend: MemoryStorageBackend = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, val) => {
        if (failWrites) throw new Error('QuotaExceededError');
        backing.set(key, val);
      },
      removeItem: (key) => backing.delete(key),
    };

    const storeA = createMemoryStore({ backend });
    const storeB = createMemoryStore({ backend });

    await storeA.setConsent(true);
    await storeA.create(makeValidInput({ key: 'initial_pref', value: 'Persisted' }));

    // storeA attempts a write while writes fail -> fails closed without creating stale volatile state
    failWrites = true;
    const volatileCreate = await storeA.create(makeValidInput({ key: 'volatile_pref', value: 'Pending' }));
    assert.equal(volatileCreate.ok, false);
    if (!volatileCreate.ok) {
      assert.equal(volatileCreate.reason, 'PERSISTENCE_FAILED');
    }

    // storeB revokes consent durably after writes recover
    failWrites = false;
    const revoked = await storeB.setConsent(false);
    assert.equal(revoked.ok, true);
    assert.equal(revoked.persisted, true);

    // storeA must observe the external revocation and block retrieval & new writes
    assert.deepEqual(await storeA.retrieveForRequest('guarded'), []);
    const blockedCreate = await storeA.create(makeValidInput({ key: 'after_revoke', value: 'Blocked' }));
    assert.equal(blockedCreate.ok, false);
    if (!blockedCreate.ok) {
      assert.equal(blockedCreate.reason, 'CONSENT_REQUIRED');
    }
  });

  it('blocks request-time retrieval when persistent consent cannot be reliably established', async () => {
    const backing = new Map<string, string>();
    let failReads = false;
    const backend: MemoryStorageBackend = {
      getItem: (key) => {
        if (failReads) throw new Error('SecurityError');
        return backing.get(key) ?? null;
      },
      setItem: (key, val) => backing.set(key, val),
      removeItem: (key) => backing.delete(key),
    };

    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);
    await memory.create(makeValidInput());

    // Persistent reads now fail -> persistent consent cannot be reliably established
    failReads = true;
    const retrieved = await memory.retrieveForRequest('guarded');
    assert.deepEqual(retrieved, []);

    const writeBlocked = await memory.writeDuringRequest(
      makeValidInput({ key: 'unverified_consent', value: 'Should be blocked' }),
      'guarded'
    );
    assert.equal(writeBlocked.ok, false);
  });

  it('never overwrites a newly encountered unsupported future schema with pending volatile state', async () => {
    const backing = new Map<string, string>();
    let failWrites = false;
    const backend: MemoryStorageBackend = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, val) => {
        if (failWrites) throw new Error('QuotaExceededError');
        backing.set(key, val);
      },
      removeItem: (key) => backing.delete(key),
    };

    const memory = createMemoryStore({ backend });
    await memory.setConsent(true);

    // Attempt write while writes fail -> fails closed
    failWrites = true;
    const pending = await memory.create(makeValidInput({ key: 'pending', value: 'Volatile' }));
    assert.equal(pending.ok, false);

    // External writer upgrades storage to future schema version 99
    failWrites = false;
    const futurePayload = JSON.stringify({
      version: 99,
      consent: { enabled: true, updatedAt: '2026-12-01T10:00:00.000Z' },
      entries: [{ id: 'future-1', futureField: 'preserve-me' }],
      updatedAt: '2026-12-01T10:00:00.000Z',
    });
    backing.set(LOCAL_MEMORY_STORAGE_KEY, futurePayload);

    // Retrying any mutation or inspection must detect future schema and never overwrite it
    const inspected = await memory.inspect();
    assert.equal(inspected.unsupportedFutureVersion, true);
    assert.equal(backing.get(LOCAL_MEMORY_STORAGE_KEY), futurePayload);

    const retryClear = await memory.clear();
    assert.equal(retryClear.ok, false);
    assert.equal(retryClear.reason, 'UNSUPPORTED_VERSION');
    assert.equal(backing.get(LOCAL_MEMORY_STORAGE_KEY), futurePayload);

    const retryDelete = await memory.delete('any-id');
    assert.equal(retryDelete.ok, false);
    assert.equal(retryDelete.reason, 'UNSUPPORTED_VERSION');
    assert.equal(backing.get(LOCAL_MEMORY_STORAGE_KEY), futurePayload);
  });
});
