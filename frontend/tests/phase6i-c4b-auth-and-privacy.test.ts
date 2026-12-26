import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteSessionFromStorage,
  listSessionsFromStorage,
  loadSessionFromStorage,
  saveSessionToStorage,
  LOCAL_SESSIONS_STORAGE_KEY,
  type StoredSessionRecord,
} from '../src/utils/sessionStorage.ts';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Minimal in-memory IDB mock implementing readwrite transactions, objectStores,
 * get/put/getAll/delete, and sessionId index key cursors so real sessionStorage.ts
 * IndexedDB atomic transaction code runs in Node.
 */
function createMockIndexedDbEnv() {
  const stores = {
    sessions: new Map<string, any>(),
    artifacts: new Map<string, any>(),
  };

  function makeReq<T>(executor: () => T) {
    const req: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  }

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction(storeNames: string | string[], mode: 'readonly' | 'readwrite' = 'readonly') {
      void mode;
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      // Snapshot for abort rollback
      const snapshotSessions = new Map(stores.sessions);
      const snapshotArtifacts = new Map(stores.artifacts);
      let aborted = false;

      const tx: any = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        abort() {
          aborted = true;
          stores.sessions.clear();
          for (const [k, v] of snapshotSessions) stores.sessions.set(k, v);
          stores.artifacts.clear();
          for (const [k, v] of snapshotArtifacts) stores.artifacts.set(k, v);
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore(name: string) {
          if (!names.includes(name)) throw new Error(`Store ${name} not in tx`);
          const map = name === 'sessions' ? stores.sessions : stores.artifacts;
          return {
            get(key: string) {
              return makeReq(() => map.get(key));
            },
            getAll() {
              return makeReq(() => Array.from(map.values()));
            },
            put(val: any) {
              return makeReq(() => {
                if (aborted) throw new Error('Transaction aborted');
                map.set(val.id, val);
                return val.id;
              });
            },
            delete(key: string) {
              return makeReq(() => {
                if (aborted) throw new Error('Transaction aborted');
                map.delete(key);
              });
            },
            index(idxName: string) {
              return {
                getAll(range: { value: string }) {
                  return makeReq(() =>
                    Array.from(map.values()).filter((v) => v[idxName] === range.value)
                  );
                },
                openCursor(range: { value: string }) {
                  return this.openKeyCursor(range);
                },
                openKeyCursor(range: { value: string }) {
                  const keys = Array.from(map.values())
                    .filter((v) => v[idxName] === range.value)
                    .map((v) => v.id);
                  let i = 0;
                  const req: any = { result: null, onsuccess: null, onerror: null };
                  const advance = () => {
                    queueMicrotask(() => {
                      if (i < keys.length) {
                        const key = keys[i++]!;
                        req.result = {
                          primaryKey: key,
                          value: map.get(key),
                          continue: advance,
                        };
                      } else {
                        req.result = null;
                      }
                      req.onsuccess?.({ target: req });
                    });
                  };
                  advance();
                  return req;
                },
              };
            },
          };
        },
      };

      // Complete transaction after microtasks settle
      setTimeout(() => {
        if (!aborted) tx.oncomplete?.();
      }, 5);

      return tx;
    },
  };

  return {
    stores,
    indexedDB: {
      open() {
        const req: any = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => req.onsuccess?.({ target: req }));
        return req;
      },
    },
    IDBKeyRange: {
      only(value: string) {
        return { value };
      },
    },
  };
}

function createMemoryLocalStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => { data.clear(); },
  };
}

describe('S2 browser-local archives and privacy', () => {
  for (const storage of ['IndexedDB', 'localStorage'] as const) {
    it(`preserves unowned and account-owned records in ${storage}`, async (t) => {
      const indexedDb = createMockIndexedDbEnv();
      const localStorage = createMemoryLocalStorage();
      const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
      const globals = {
        window: storage === 'IndexedDB' ? { indexedDB: indexedDb.indexedDB } : undefined,
        IDBKeyRange: indexedDb.IDBKeyRange,
        localStorage,
      };
      for (const [key, value] of Object.entries(globals)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, value });
      }
      t.after(() => {
        for (const [key, descriptor] of savedGlobals) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
      });

      const records: StoredSessionRecord[] = ['guest', 'archived'].map((id) => ({
        id,
        ...(id === 'archived' ? { owner_id: 'former-owner' } : {}),
        title: id,
        messages: [{ id: 'old', role: 'user', content: 'preserve original text '.repeat(25) }],
        dut_image: null,
        version: 1,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }));
      if (storage === 'IndexedDB') {
        for (const record of records) indexedDb.stores.sessions.set(record.id, record);
        // Existing fallback snapshots should be visible alongside IndexedDB archives.
        localStorage.setItem(LOCAL_SESSIONS_STORAGE_KEY, JSON.stringify([{ ...records[0], id: 'fallback' }]));
      } else {
        localStorage.setItem(LOCAL_SESSIONS_STORAGE_KEY, JSON.stringify(records));
      }

      const block = {
        id: 'gain',
        category: 'engineering_calculator',
        title: 'RC Cutoff',
        payload: {
          schemaVersion: '1.0',
          formulaId: 'elec_rc_cutoff_frequency',
          initialInputs: { R: '1 kΩ', C: '100 nF' },
        },
        fallbackText: 'Cutoff frequency is 1.59 kHz.',
      };
      const artifact = {
        id: 'shared-artifact-id',
        name: 'board.png',
        type: 'image',
        mimeType: 'image/png',
        size: 12,
        availability: 'accessible',
        processingState: 'ready',
        createdAt: 1,
        chunks: [],
        extractedText: 'Local text',
      } as const;
      const archivedArtifact = {
        ...artifact,
        sessionId: 'archived',
        type: 'text',
        name: 'course-notes.txt',
        mimeType: 'text/plain',
        extractedText: 'Archived text',
      };
      indexedDb.stores.artifacts.set(archivedArtifact.id, archivedArtifact);
      const saved = await saveSessionToStorage({
        id: 'new',
        artifacts: [artifact],
        messages: [{ id: 'new-message', role: 'assistant', content: 'Saved', blocks: [block] }],
      });
      assert.equal(saved.persistence_status, storage === 'IndexedDB' ? 'indexeddb' : 'local_storage');
      const restored = await loadSessionFromStorage('new');
      assert.deepEqual(restored.messages[0]?.blocks, [block]);
      assert.equal(restored.artifacts?.[0]?.id, artifact.id);
      assert.deepEqual((await loadSessionFromStorage('guest')).messages, records[0]?.messages);
      const ids = (await listSessionsFromStorage()).map((record) => record.id).sort();
      assert.deepEqual(ids, storage === 'IndexedDB' ? ['fallback', 'guest', 'new'] : ['guest', 'new']);

      if (storage === 'IndexedDB') {
        const oldDocument = { ...archivedArtifact, id: 'old-document', sessionId: 'guest' };
        indexedDb.stores.artifacts.set(oldDocument.id, oldDocument);
        await saveSessionToStorage({
          id: 'guest',
          artifacts: [artifact],
          messages: [{ role: 'user', content: 'Updated session' }],
        });
        assert.deepEqual(indexedDb.stores.artifacts.get(oldDocument.id), oldDocument);
        assert.ok((await loadSessionFromStorage('guest')).artifacts?.some((item) => item.id === oldDocument.id));
      }

      await assert.rejects(loadSessionFromStorage('archived'), /session not found/i);
      await assert.rejects(saveSessionToStorage({ id: 'archived', messages: [] }), /reserved/);
      assert.equal(await deleteSessionFromStorage('archived'), false);
      assert.equal(await deleteSessionFromStorage('new'), true);
      await assert.rejects(loadSessionFromStorage('new'), /session not found/i);

      const archived = storage === 'IndexedDB'
        ? indexedDb.stores.sessions.get('archived')
        : JSON.parse(localStorage.getItem(LOCAL_SESSIONS_STORAGE_KEY)!)
          .find((record: StoredSessionRecord) => record.id === 'archived');
      assert.deepEqual(archived, records[1]);
      assert.deepEqual(indexedDb.stores.artifacts.get(archivedArtifact.id), archivedArtifact);
    });
  }

  it('B6-03: uses Strict (Context Isolation) terminology with accurate persistence & upstream retention wording', () => {
    const modalSource = fs.readFileSync(
      path.resolve(__dirname, '../src/components/ArcSettingsModal.tsx'),
      'utf8'
    );
    assert.doesNotMatch(modalSource, /Strict \(Ephemeral\)/i);
    assert.match(modalSource, /Strict \(Context Isolation\)/);
    assert.match(modalSource, /upstream AI providers may process and retain/i);
  });

});
