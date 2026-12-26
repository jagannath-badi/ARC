/**
 * Session & Artifact Storage Engine for ARC Academic Workbench.
 *
 * Implements versioned local persistence using IndexedDB for image Blobs, with backward-compatible
 * localStorage migration and graceful fallbacks for non-browser / headless environments.
 */

import type {
  ResponseNotice,
  StructuredResponseBlock,
} from '../../shared/contracts';
import { isSupportedImageDataUrl, type SessionArtifact } from './imageAttachments.ts';

export interface PersistentArtifactRecord {
  id: string;
  sessionId: string;
  name: string;
  type: string;
  mimeType: string;
  size: number;
  availability: SessionArtifact['availability'];
  createdAt: number;
  fileBlob?: Blob;
  dataUrl?: string | null;
}

export interface SessionMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  imageArtifactIds?: readonly string[];
  blocks?: readonly StructuredResponseBlock[];
  notices?: readonly ResponseNotice[];
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export type PersistenceStorageType = 'indexeddb' | 'local_storage' | 'volatile_memory';

export interface StoredSessionRecord {
  id: string;
  // Read-only marker on records from the account-based workspace.
  owner_id?: string | null;
  title: string;
  dut_image: string | null;
  active_artifact_id?: string | null;
  version: number; // 1 = legacy, 2 = Phase 4.2+ artifact-aware
  storage_type?: PersistenceStorageType;
  messages: SessionMessage[];
  created_at: string;
  updated_at: string;
}

export interface SessionDetail extends StoredSessionRecord {
  artifacts?: PersistentArtifactRecord[];
  persistence_status?: PersistenceStorageType;
  is_durable?: boolean;
}

export interface SessionSummary {
  id: string;
  title: string;
  has_dut: boolean;
  message_count: number;
  artifact_count?: number;
  created_at: string;
  updated_at: string;
}

export interface SaveSessionPayload {
  id?: string;
  title?: string;
  dut_image?: string | null;
  active_artifact_id?: string | null;
  messages: unknown[];
  artifacts?: SessionArtifact[];
}

const DB_NAME = 'arc_workspace_db';
const DB_VERSION = 1;
const SESSIONS_STORE = 'sessions';
const ARTIFACTS_STORE = 'artifacts';
export const LOCAL_SESSIONS_STORAGE_KEY = 'arc_local_sessions';

function isLocalSession(record: StoredSessionRecord): boolean {
  return record.owner_id == null || record.owner_id === '';
}

class ArchivedSessionError extends Error {
  constructor() {
    super('This session ID is reserved by an archived workspace.');
  }
}

type IndexedArtifactRecord = Omit<PersistentArtifactRecord, 'id'> & {
  id: string | [sessionId: string, artifactId: string];
};

const memoryStore = {
  sessions: new Map<string, StoredSessionRecord>(),
  artifacts: new Map<string, PersistentArtifactRecord[]>(),
};

function hasIndexedDB(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.indexedDB);
  } catch {
    return false;
  }
}

/**
 * Initializes and returns the IndexedDB database instance.
 */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
        db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(ARTIFACTS_STORE)) {
        const artifactStore = db.createObjectStore(ARTIFACTS_STORE, { keyPath: 'id' });
        artifactStore.createIndex('sessionId', 'sessionId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'));
  });
}

/**
 * Reads legacy sessions from localStorage.
 */
function getLegacyLocalStorageSessions(): StoredSessionRecord[] | null {
  try {
    const raw = localStorage.getItem(LOCAL_SESSIONS_STORAGE_KEY);
    const records: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(records) && records.every((record) =>
      record && typeof record.id === 'string' && Array.isArray(record.messages)
    ) ? records : null;
  } catch {
    return null;
  }
}

function writeLocalStorageSessions(sessions: StoredSessionRecord[]): boolean {
  try {
    localStorage.setItem(LOCAL_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
    return true;
  } catch {
    return false;
  }
}

function updateLocalStorageIndex(record: StoredSessionRecord): boolean {
  const sessions = getLegacyLocalStorageSessions();
  // Never replace an index we could not read with a new single-session snapshot.
  if (!sessions) return false;
  const existing = sessions.find((session) => session.id === record.id);
  if (existing && !isLocalSession(existing)) return false;

  const lightweight: StoredSessionRecord = {
    ...record,
    dut_image: record.dut_image && record.dut_image.length < 50000 ? record.dut_image : null,
    messages: record.messages.slice(-10).map(({ id, role, content, imageArtifactIds, blocks, notices, metadata }) => ({
      id,
      role,
      content: typeof content === 'string' ? content.slice(0, 300) : '',
      imageArtifactIds,
      blocks,
      notices,
      metadata,
    })),
  };
  return writeLocalStorageSessions([lightweight, ...sessions.filter((session) => session.id !== record.id)]);
}

/**
 * Saves or updates a session with complete artifact preservation in local workspace storage.
 */
export async function saveSessionToStorage(payload: SaveSessionPayload): Promise<SessionDetail> {
  const id =
    payload.id?.trim() ||
    (payload as unknown as { session_id?: string }).session_id?.trim() ||
    `arc-session-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  let title = payload.title?.trim();
  const messages = Array.isArray(payload.messages) ? (payload.messages as SessionMessage[]) : [];

  if (!title && messages.length > 0) {
    const firstUser = messages.find(
      (m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim()
    );
    if (firstUser?.content) {
      const cleanContent = firstUser.content.replace(/^===.*?===\n?/g, '').trim();
      title = cleanContent.length > 48 ? `${cleanContent.slice(0, 48)}…` : cleanContent;
    }
  }
  if (!title) title = 'Study Session';

  const legacyRecord = getLegacyLocalStorageSessions()?.find((session) => session.id === id);
  if (legacyRecord && !isLocalSession(legacyRecord)) throw new ArchivedSessionError();

  // Prepare persistent artifact records
  const artifactRecords: PersistentArtifactRecord[] = [];
  if (Array.isArray(payload.artifacts)) {
    for (const art of payload.artifacts) {
      let fileBlob: Blob | undefined = undefined;
      if (art.file) {
        fileBlob = art.file;
      } else if (isSupportedImageDataUrl(art.dataUrl)) {
        try {
          const res = await fetch(art.dataUrl);
          fileBlob = await res.blob();
        } catch {
          fileBlob = undefined;
        }
      }

      artifactRecords.push({
        id: art.id,
        sessionId: id,
        name: art.name,
        type: art.type,
        mimeType: art.mimeType,
        size: art.size,
        availability: art.availability,
        createdAt: art.createdAt,
        fileBlob,
        dataUrl: art.dataUrl || null,
      });
    }
  }


  const sessionRecord: StoredSessionRecord = {
    id,
    title,
    dut_image: payload.dut_image || null,
    active_artifact_id: payload.active_artifact_id || null,
    version: 2, // Version 2 carries full artifact preservation
    messages,
    created_at: now,
    updated_at: now,
  };

  // 1. Browser IndexedDB Storage Path
  if (hasIndexedDB()) {
    try {
      const db = await openDatabase();

      // Single atomic readwrite transaction enforcing ownership before mutating session or artifacts
      await new Promise<void>((resolve, reject) => {
        let rejectedErr: Error | null = null;
        const failWith = (err: Error, tx: IDBTransaction) => {
          rejectedErr = err;
          try {
            tx.abort();
          } catch {
            // ignore abort errors if already inactive
          }
          reject(err);
        };

        const tx = db.transaction([SESSIONS_STORE, ARTIFACTS_STORE], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(rejectedErr ?? tx.error ?? new Error('Transaction failed'));
        tx.onabort = () =>
          reject(rejectedErr ?? new Error('Transaction aborted: Storage quota may be exceeded'));

        const sessionStore = tx.objectStore(SESSIONS_STORE);
        const getReq = sessionStore.get(id);
        getReq.onerror = () => {
          failWith(getReq.error ?? new Error('Failed to verify session ownership.'), tx);
        };
        getReq.onsuccess = () => {
          const existing = getReq.result as StoredSessionRecord | undefined;
          if (existing && !isLocalSession(existing)) {
            failWith(new ArchivedSessionError(), tx);
            return;
          }
          if (existing) {
            sessionRecord.created_at = existing.created_at;
          }

          sessionStore.put(sessionRecord);

          const artifactStore = tx.objectStore(ARTIFACTS_STORE);
          const index = artifactStore.index('sessionId');
          const range = IDBKeyRange.only(id);
          const pending = new Map(artifactRecords.map((artifact) => [artifact.id, artifact]));
          const req = index.openCursor(range);
          req.onsuccess = (e) => {
            const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cursor) {
              const stored = cursor.value as IndexedArtifactRecord;
              const artifactId = typeof stored.id === 'string' ? stored.id : stored.id[1];
              const update = pending.get(artifactId);
              if (update) pending.delete(artifactId);
              if (stored.type === 'image' && update) {
                artifactStore.put({
                  ...stored,
                  ...update,
                  id: stored.id,
                  fileBlob: update.fileBlob ?? stored.fileBlob,
                  dataUrl: update.dataUrl ?? stored.dataUrl,
                });
              }
              cursor.continue();
            } else {
              for (const artRec of pending.values()) {
                // Keep artifact IDs from different sessions from colliding with archived keys.
                const stored: IndexedArtifactRecord = { ...artRec, id: [id, artRec.id] };
                artifactStore.put(stored);
              }
            }
          };
        };
      });

      updateLocalStorageIndex(sessionRecord);
      memoryStore.sessions.delete(id);
      memoryStore.artifacts.delete(id);
      return {
        ...sessionRecord,
        storage_type: 'indexeddb',
        persistence_status: 'indexeddb',
        is_durable: true,
        artifacts: artifactRecords,
      };
    } catch (err: unknown) {
      if (err instanceof ArchivedSessionError) throw err;
      console.warn('[SessionStorage] IndexedDB save failed, attempting fallback:', err);
      // Fall through to fallback
    }
  }

  const existing = memoryStore.sessions.get(id) ?? legacyRecord;
  if (existing) sessionRecord.created_at = existing.created_at;
  const localStorageSaved = updateLocalStorageIndex(sessionRecord);
  memoryStore.sessions.set(id, sessionRecord);
  memoryStore.artifacts.set(id, artifactRecords);

  const persistence_status: PersistenceStorageType = localStorageSaved ? 'local_storage' : 'volatile_memory';
  const is_durable = localStorageSaved;

  return {
    ...sessionRecord,
    storage_type: persistence_status,
    persistence_status,
    is_durable,
    artifacts: artifactRecords,
  };
}

/**
 * Loads full session detail including preserved artifact registry from local storage.
 */
export async function loadSessionFromStorage(id: string): Promise<SessionDetail> {
  // 1. Attempt IndexedDB load
  if (hasIndexedDB()) {
    try {
      const db = await openDatabase();
      const session = await new Promise<StoredSessionRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(SESSIONS_STORE, 'readonly');
        const req = tx.objectStore(SESSIONS_STORE).get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      if (session) {
        if (!isLocalSession(session)) {
          throw new Error('Session not found in your local workspace.');
        }
        // Fetch associated artifacts
        const artifacts = await new Promise<PersistentArtifactRecord[]>((resolve) => {
          const tx = db.transaction(ARTIFACTS_STORE, 'readonly');
          const index = tx.objectStore(ARTIFACTS_STORE).index('sessionId');
          const req = index.getAll(IDBKeyRange.only(id));
          req.onsuccess = () => {
            const records: IndexedArtifactRecord[] = req.result;
            resolve(records.map((record) => ({
              ...record,
              id: typeof record.id === 'string' ? record.id : record.id[1],
            })));
          };
          req.onerror = () => resolve([]);
        });

        return {
          ...session,
          artifacts,
        };
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'Session not found in your local workspace.') {
        throw err;
      }
      console.warn('[SessionStorage] IndexedDB load failed, falling back to localStorage:', err);
    }
  }

  // 2. Headless in-memory store
  if (memoryStore.sessions.has(id)) {
    const session = memoryStore.sessions.get(id)!;
    if (!isLocalSession(session)) {
      throw new Error('Session not found in your local workspace.');
    }
    return {
      ...session,
      artifacts: memoryStore.artifacts.get(id) || [],
    };
  }

  // 3. Fallback to localStorage (supports legacy sessions)
  const legacySessions = getLegacyLocalStorageSessions();
  const found = legacySessions?.find((s) => s.id === id && isLocalSession(s));
  if (!found) {
    throw new Error('Session not found in local workspace.');
  }

  return {
    ...found,
    version: found.version || 1,
    artifacts: [], // Legacy sessions have no stored artifacts
  };
}

/** Lists archives available to the account-free workspace. */
export async function listSessionsFromStorage(): Promise<SessionSummary[]> {
  const sessions = new Map(getLegacyLocalStorageSessions()?.map((session) => [session.id, session]));
  for (const [id, session] of memoryStore.sessions) {
    const existing = sessions.get(id);
    if (!existing || isLocalSession(existing)) sessions.set(id, session);
  }
  if (hasIndexedDB()) {
    try {
      const db = await openDatabase();
      const indexedSessions = await new Promise<StoredSessionRecord[]>((resolve, reject) => {
        const tx = db.transaction(SESSIONS_STORE, 'readonly');
        const req = tx.objectStore(SESSIONS_STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      for (const session of indexedSessions) sessions.set(session.id, session);
    } catch (err) {
      console.warn('[SessionStorage] IndexedDB list failed, using localStorage fallback:', err);
    }
  }

  return Array.from(sessions.values())
    .filter(isLocalSession)
    .map((session) => ({
      id: session.id,
      title: session.title,
      has_dut: Boolean(session.dut_image),
      message_count: session.messages.length,
      created_at: session.created_at,
      updated_at: session.updated_at,
    }))
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
}

/**
 * Deletes a session and all its associated artifacts from local storage if available to the local workspace.
 */
export async function deleteSessionFromStorage(id: string): Promise<boolean> {
  const allLegacyPre = getLegacyLocalStorageSessions();
  const targetLegacyPre = allLegacyPre?.find((s) => s.id === id);
  if (targetLegacyPre && !isLocalSession(targetLegacyPre)) {
    return false;
  }

  let indexedDbDeleted = false;
  if (hasIndexedDB()) {
    try {
      const db = await openDatabase();

      const deletedInIdb = await new Promise<boolean>((resolve, reject) => {
        let denied = false;
        const tx = db.transaction([SESSIONS_STORE, ARTIFACTS_STORE], 'readwrite');
        tx.oncomplete = () => resolve(!denied);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => resolve(false);

        const sessionStore = tx.objectStore(SESSIONS_STORE);
        const getReq = sessionStore.get(id);
        getReq.onsuccess = () => {
          const existing = getReq.result as StoredSessionRecord | undefined;
          if (existing && !isLocalSession(existing)) {
            denied = true;
            try {
              tx.abort();
            } catch {
              // ignore
            }
            resolve(false);
            return;
          }

          sessionStore.delete(id);

          const artifactStore = tx.objectStore(ARTIFACTS_STORE);
          const index = artifactStore.index('sessionId');
          const req = index.openKeyCursor(IDBKeyRange.only(id));
          req.onsuccess = (e) => {
            const cursor = (e.target as IDBRequest<IDBCursor | null>).result;
            if (cursor) {
              artifactStore.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
        };
      });

      if (!deletedInIdb) {
        return false;
      }
      indexedDbDeleted = true;
    } catch (err) {
      console.warn('[SessionStorage] IndexedDB delete failed:', err);
    }
  }

  const allLegacy = getLegacyLocalStorageSessions();
  const targetLegacy = allLegacy?.find((s) => s.id === id);
  if (targetLegacy && !isLocalSession(targetLegacy)) {
    return false;
  }
  if (allLegacy && targetLegacy && !writeLocalStorageSessions(allLegacy.filter((s) => s.id !== id))) {
    return false;
  }
  const memoryDeleted = memoryStore.sessions.delete(id);
  memoryStore.artifacts.delete(id);
  return indexedDbDeleted || memoryDeleted || Boolean(targetLegacy);
}
