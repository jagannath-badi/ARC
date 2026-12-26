import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MemoryEntryInput } from '../shared/memory.js';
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

describe('ARC Stage 2C.2A — Storage Authority', () => {
  it('gives external deletion, clear, consent revocation, and key removal precedence over local suppressions', async () => {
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

    const storeA = createMemoryStore({ backend });
    const storeB = createMemoryStore({ backend });

    await storeA.setConsent(true);
    const e1 = await storeA.create(makeValidInput({ key: 'k1', value: 'v1' }));
    const e2 = await storeA.create(makeValidInput({ key: 'k2', value: 'v2' }));
    assert.equal(e1.ok && e2.ok, true);
    if (!e1.ok || !e2.ok) throw new Error('Expected creates to succeed');

    // storeA fails to delete e1 -> e1 is locally suppressed in storeA
    failWrites = true;
    const failedDel = await storeA.delete(e1.entry.id);
    assert.equal(failedDel.ok, false);
    assert.equal(failedDel.persisted, false);

    // storeB externally deletes e2
    failWrites = false;
    const extDel = await storeB.delete(e2.entry.id);
    assert.equal(extDel.ok, true);
    assert.equal(extDel.persisted, true);

    // storeA must NOT resurrect e2; both e1 (locally suppressed) and e2 (externally deleted) are absent
    assert.deepEqual((await storeA.inspect()).state.entries, []);
    assert.deepEqual(await storeA.retrieveForRequest('guarded'), []);

    // External key removal must also take precedence
    backing.delete(LOCAL_MEMORY_STORAGE_KEY);
    const afterKeyRemoval = await storeA.inspect();
    assert.equal(afterKeyRemoval.state.consent.enabled, false);
    assert.deepEqual(afterKeyRemoval.state.entries, []);
  });

  it('retries only the intended deletion against freshly validated storage and never reports false deletion for nonexistent IDs', async () => {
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
    const e1 = await storeA.create(makeValidInput({ key: 'k1', value: 'v1' }));
    assert.equal(e1.ok, true);
    if (!e1.ok) throw new Error('Expected create to succeed');

    // storeA fails to delete e1
    failWrites = true;
    await storeA.delete(e1.entry.id);

    // Storage recovers; deleting a nonexistent ID must NOT report deleted: true
    failWrites = false;
    const nonexistentDel = await storeA.delete('nonexistent-id');
    assert.equal(nonexistentDel.ok, true);
    assert.equal(nonexistentDel.deleted, false);

    // storeB adds e2 in the meantime
    const e2 = await storeB.create(makeValidInput({ key: 'k2', value: 'v2' }));
    assert.equal(e2.ok, true);
    if (!e2.ok) throw new Error('Expected e2 create to succeed');

    // storeA retries deleting e1 -> must remove e1 while preserving storeB's newer e2
    const retryE1 = await storeA.delete(e1.entry.id);
    assert.equal(retryE1.ok, true);
    assert.equal(retryE1.persisted, true);
    assert.equal(retryE1.deleted, true);

    const fresh = createMemoryStore({ backend });
    const freshEntries = (await fresh.inspect()).state.entries;
    assert.equal(freshEntries.length, 1);
    assert.equal(freshEntries[0]?.id, e2.entry.id);
  });

  it('blocks durable mutations and request-time retrieval when persistent storage is unreadable', async () => {
    const backend: MemoryStorageBackend = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };

    const memory = createMemoryStore({ backend });

    const consentRes = await memory.setConsent(true);
    assert.equal(consentRes.ok, false);
    assert.equal(consentRes.persisted, false);

    const createRes = await memory.create(makeValidInput());
    assert.equal(createRes.ok, false);

    const retrieved = await memory.retrieveForRequest('guarded');
    assert.deepEqual(retrieved, []);
  });

  it('records local privacy suppressions when revoke, delete, or clear fail on unreadable storage and preserves them after recovery', async () => {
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
    const e1 = await memory.create(makeValidInput({ key: 'k1', value: 'v1' }));
    const e2 = await memory.create(makeValidInput({ key: 'k2', value: 'v2' }));
    assert.equal(e1.ok && e2.ok, true);
    if (!e1.ok || !e2.ok) throw new Error('Expected creates to succeed');

    // Storage becomes unreadable; delete e1, clear, and revoke consent
    failReads = true;
    const delFail = await memory.delete(e1.entry.id);
    assert.equal(delFail.ok, false);
    const clearFail = await memory.clear();
    assert.equal(clearFail.ok, false);
    const revokeFail = await memory.setConsent(false);
    assert.equal(revokeFail.ok, false);

    // Storage recovers -> local suppressions must still hold until explicitly resolved
    failReads = false;
    const afterRecovery = await memory.inspect();
    assert.equal(afterRecovery.state.consent.enabled, false);
    assert.deepEqual(afterRecovery.state.entries, []);
    assert.deepEqual(await memory.retrieveForRequest('guarded'), []);
  });

  it('preserves unsupported future schema on transient read failure without discarding or overwriting', async () => {
    const futurePayload = JSON.stringify({
      version: 99,
      consent: { enabled: true, updatedAt: '2026-12-01T10:00:00.000Z' },
      entries: [{ id: 'future-1', futureField: 'keep-me' }],
      updatedAt: '2026-12-01T10:00:00.000Z',
    });

    let readCount = 0;
    const backing = new Map<string, string>([[LOCAL_MEMORY_STORAGE_KEY, futurePayload]]);
    const backend: MemoryStorageBackend = {
      getItem: (key) => {
        readCount++;
        if (readCount === 1) throw new Error('TransientReadError');
        return backing.get(key) ?? null;
      },
      setItem: (key, val) => backing.set(key, val),
      removeItem: (key) => backing.delete(key),
    };

    const memory = createMemoryStore({ backend });
    const firstInspect = await memory.inspect();
    assert.equal(firstInspect.persistentConsentVerified, false);
    // Transient read failure must NOT overwrite futurePayload in backing
    assert.equal(backing.get(LOCAL_MEMORY_STORAGE_KEY), futurePayload);

    const secondInspect = await memory.inspect();
    assert.equal(secondInspect.unsupportedFutureVersion, true);
    assert.equal(backing.get(LOCAL_MEMORY_STORAGE_KEY), futurePayload);
  });
});
