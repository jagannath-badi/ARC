import type {
  PresentationPreference,
  ResponseNotice,
  StructuredResponseBlock,
} from '../../shared/contracts.ts';
import {
  sanitizeFallbackBlock,
  validateStructuredBlock,
  VISUAL_LIMITS,
} from '../../shared/visualContracts.ts';

export interface AssistantOutputShape {
  readonly content: string;
  readonly blocks?: readonly StructuredResponseBlock[];
  readonly notices?: readonly ResponseNotice[];
  readonly metadata?: {
    readonly blocks?: readonly StructuredResponseBlock[];
    readonly notices?: readonly ResponseNotice[];
    readonly [key: string]: unknown;
  };
}

/**
 * Generates a collision-resistant identifier for requests and messages.
 */
export function createStableId(prefix: 'user' | 'assistant' | 'req' | 'image'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Suppresses live-region announcements on the conversation log during historical
 * session restoration for 500ms, returning a cleanup for rapid switches/unmount.
 */
export function suppressHistoricalLiveAnnouncements(
  el: Pick<HTMLElement, 'setAttribute' | 'removeAttribute'> | null,
  restoreSignal: number,
  delayMs = 500
): () => void {
  if (!el || restoreSignal <= 0) return () => {};
  el.setAttribute('aria-live', 'off');
  const timer = setTimeout(() => {
    el.removeAttribute('aria-live');
  }, delayMs);
  return () => {
    clearTimeout(timer);
    el.removeAttribute('aria-live');
  };
}

/**
 * Validates structured visual blocks and applies presentation preferences.
 * When `presentation === 'text-only'`, visual blocks are suppressed.
 * Invalid blocks with non-empty `fallbackText` are preserved in safe fallback form
 * so `VisualBlockRenderer` degrades them to plain text without crashing.
 */
export function filterValidatedBlocks(
  blocks: readonly StructuredResponseBlock[] | undefined,
  presentation: PresentationPreference = 'auto'
): StructuredResponseBlock[] {
  if (!blocks || blocks.length === 0 || presentation === 'text-only') {
    return [];
  }

  const out: StructuredResponseBlock[] = [];
  const seenIds = new Set<string>();
  for (const raw of blocks) {
    if (out.length >= VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE) break;
    if (!raw || typeof raw !== 'object') continue;
    const validation = validateStructuredBlock(raw);
    const accepted = validation.ok ? validation.block : sanitizeFallbackBlock(raw);
    if (!accepted || seenIds.has(accepted.id)) continue;
    seenIds.add(accepted.id);
    out.push(accepted);
  }
  return out;
}

/**
 * Reconciles incrementally streamed visual blocks with final response blocks
 * without duplication, preserving natural reading order, preferring final
 * validated block definitions when IDs match, and enforcing MAX_BLOCKS_PER_RESPONSE.
 */
export function reconcileStreamedAndFinalBlocks(
  streamedBlocks: readonly StructuredResponseBlock[] | undefined,
  finalBlocks: readonly StructuredResponseBlock[] | undefined,
  presentation: PresentationPreference = 'auto'
): StructuredResponseBlock[] {
  if (presentation === 'text-only') {
    return [];
  }

  const mergedById = new Map<string, StructuredResponseBlock>();
  const order: string[] = [];

  for (const block of filterValidatedBlocks(streamedBlocks, presentation)) {
    if (!mergedById.has(block.id)) {
      order.push(block.id);
    }
    mergedById.set(block.id, block);
  }

  for (const block of filterValidatedBlocks(finalBlocks, presentation)) {
    if (!mergedById.has(block.id)) {
      order.push(block.id);
    }
    mergedById.set(block.id, block);
  }

  return order
    .slice(0, VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE)
    .map((id) => mergedById.get(id)!)
    .filter(Boolean);
}

/**
 * Reconciles streamed notices with final response notices without duplication.
 */
export function reconcileNotices(
  streamedNotices: readonly ResponseNotice[] | undefined,
  finalNotices: readonly ResponseNotice[] | undefined
): ResponseNotice[] {
  const seen = new Set<string>();
  const out: ResponseNotice[] = [];

  for (const list of [streamedNotices, finalNotices]) {
    if (!list) continue;
    for (const notice of list) {
      if (!notice || typeof notice.message !== 'string' || !notice.message.trim()) continue;
      const key = `${notice.kind}:${notice.message.trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: notice.kind, message: notice.message });
    }
  }

  return out;
}

/**
 * Returns true if an assistant message has any visible prose, validated visual blocks, or notices.
 * Prevents discarding valid visual-only responses when prose is empty.
 */
export function hasVisibleAssistantOutput(msg: AssistantOutputShape): boolean {
  if (typeof msg.content === 'string' && msg.content.trim().length > 0) {
    return true;
  }
  const blocks = msg.blocks ?? msg.metadata?.blocks;
  if (Array.isArray(blocks) && blocks.length > 0) {
    return true;
  }
  const notices = msg.notices ?? msg.metadata?.notices;
  if (Array.isArray(notices) && notices.length > 0) {
    return true;
  }
  return false;
}
