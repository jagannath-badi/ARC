import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildKnowledgeIndex } from './indexer.js';
import { validateKnowledgePack } from './schema.js';
import type {
  AcademicKnowledgePack,
  KnowledgeIndex,
  KnowledgePackStats,
} from './types.js';

const DEFAULT_PACK_PATH = fileURLToPath(new URL('./data/etc-knowledge-v1.json', import.meta.url));

let cachedPack: AcademicKnowledgePack | null = null;
let cachedStats: KnowledgePackStats | null = null;
let cachedIndex: KnowledgeIndex | null = null;

/**
 * Reads, parses, and validates a versioned JSON knowledge pack from disk.
 */
export function loadKnowledgePack(filePath: string = DEFAULT_PACK_PATH): {
  readonly pack: AcademicKnowledgePack;
  readonly stats: KnowledgePackStats;
} {
  const rawText = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(rawText);
  const validation = validateKnowledgePack(parsed);
  if (!validation.ok || !validation.pack) {
    throw new Error(`Invalid ETC knowledge pack (${filePath}): ${validation.errors.join(' | ')}`);
  }
  return {
    pack: validation.pack,
    stats: validation.stats,
  };
}

export type SafeKnowledgeIndexResult =
  | { readonly ok: true; readonly index: KnowledgeIndex }
  | { readonly ok: false; readonly errorCode: 'KNOWLEDGE_LOAD_FAILED' | 'KNOWLEDGE_VALIDATION_FAILED' };

/**
 * Safely loads and validates a knowledge pack into a runtime index without throwing
 * or exposing filesystem paths. Intended for controlled degradation in the orchestrator.
 */
export function loadKnowledgeIndexSafe(filePath: string = DEFAULT_PACK_PATH): SafeKnowledgeIndexResult {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { ok: false, errorCode: 'KNOWLEDGE_LOAD_FAILED' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, errorCode: 'KNOWLEDGE_LOAD_FAILED' };
  }

  const validation = validateKnowledgePack(parsed);
  if (!validation.ok || !validation.pack) {
    return { ok: false, errorCode: 'KNOWLEDGE_VALIDATION_FAILED' };
  }

  return {
    ok: true,
    index: buildKnowledgeIndex(validation.pack),
  };
}

function ensureDefaultLoaded(): void {
  if (cachedPack && cachedStats && cachedIndex) return;
  const loaded = loadKnowledgePack(DEFAULT_PACK_PATH);
  cachedPack = loaded.pack;
  cachedStats = loaded.stats;
  cachedIndex = buildKnowledgeIndex(loaded.pack);
}

/**
 * Returns the cached runtime retrieval index if valid, or null on load/validation failure
 * so inference can degrade gracefully without crashing or re-reading disk repeatedly.
 */
export function tryGetDefaultKnowledgeIndex(): KnowledgeIndex | null {
  if (cachedIndex) return cachedIndex;
  try {
    ensureDefaultLoaded();
    return cachedIndex;
  } catch {
    return null;
  }
}

/**
 * Returns the validated default ETC academic knowledge pack.
 */
export function getDefaultKnowledgePack(): AcademicKnowledgePack {
  ensureDefaultLoaded();
  return cachedPack!;
}

/**
 * Returns reviewed vs. pending-review entry counts for the default knowledge pack.
 */
export function getDefaultKnowledgePackStats(): KnowledgePackStats {
  ensureDefaultLoaded();
  return cachedStats!;
}

/**
 * Returns the cached runtime retrieval index built exclusively from reviewed entries.
 */
export function getDefaultKnowledgeIndex(): KnowledgeIndex {
  ensureDefaultLoaded();
  return cachedIndex!;
}
