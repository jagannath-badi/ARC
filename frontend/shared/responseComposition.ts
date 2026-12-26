import type {
  PresentationPreference,
  ResponseNotice,
  StructuredBlockCategory,
  StructuredResponseBlock,
} from './contracts.js';
import {
  containsUnsafeVisualText,
  SUPPORTED_VISUAL_CATEGORIES,
  validateStructuredBlock,
  VISUAL_LIMITS,
} from './visualContracts.js';

export interface ComposeAdaptiveResponseInput {
  readonly rawText: string;
  readonly candidateBlocks?: readonly StructuredResponseBlock[];
  readonly supportedCategories?: ReadonlySet<StructuredBlockCategory>;
  readonly presentation?: PresentationPreference;
  readonly notices?: readonly ResponseNotice[];
  readonly preserveTrailingWhitespace?: boolean;
}

export interface ComposedResponseContent {
  readonly answer: string;
  readonly blocks?: readonly StructuredResponseBlock[];
  readonly notices?: readonly ResponseNotice[];
  readonly degradedBlockCount: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Composes text-first responses while safely degrading unsupported, invalid,
 * over-limit, or text-only-suppressed structured presentation blocks into readable text.
 */
export function composeAdaptiveResponse(input: ComposeAdaptiveResponseInput): ComposedResponseContent {
  const supported = input.supportedCategories ?? SUPPORTED_VISUAL_CATEGORIES;
  const presentation = input.presentation ?? 'auto';
  const acceptedBlocks: StructuredResponseBlock[] = [];
  const seenBlockIds = new Set<string>();
  const degradedFallbacks: string[] = [];
  let degradedBlockCount = 0;

  for (const candidate of input.candidateBlocks ?? []) {
    const rawCandidate: unknown = candidate;
    const validation = validateStructuredBlock(rawCandidate);
    if (!validation.ok) {
      degradedBlockCount += 1;
      const rawFallback =
        isPlainRecord(rawCandidate) && typeof rawCandidate.fallbackText === 'string'
          ? rawCandidate.fallbackText.trim().slice(0, VISUAL_LIMITS.MAX_FALLBACK_CHARS)
          : '';
      if (rawFallback && !containsUnsafeVisualText(rawFallback)) {
        const rawTitle =
          isPlainRecord(rawCandidate) &&
          typeof rawCandidate.title === 'string' &&
          rawCandidate.title.trim() &&
          !containsUnsafeVisualText(rawCandidate.title)
            ? `**${rawCandidate.title.trim().slice(0, VISUAL_LIMITS.MAX_LABEL_CHARS)}**\n`
            : '';
        degradedFallbacks.push(`${rawTitle}${rawFallback}`);
      }
      continue;
    }

    const validBlock = validation.block;
    if (
      presentation === 'text-only' ||
      !supported.has(validBlock.category) ||
      seenBlockIds.has(validBlock.id) ||
      acceptedBlocks.length >= VISUAL_LIMITS.MAX_BLOCKS_PER_RESPONSE
    ) {
      degradedBlockCount += 1;
      const heading = validBlock.title?.trim() ? `**${validBlock.title.trim()}**\n` : '';
      degradedFallbacks.push(`${heading}${validBlock.fallbackText.trim()}`);
      continue;
    }

    seenBlockIds.add(validBlock.id);
    acceptedBlocks.push(validBlock);
  }

  let answer = input.preserveTrailingWhitespace ? input.rawText : input.rawText.trimEnd();
  if (degradedFallbacks.length > 0) {
    const fallbackSection = degradedFallbacks.join('\n\n');
    answer = answer ? `${answer}\n\n${fallbackSection}` : fallbackSection;
  }
  if (!answer.trim() && acceptedBlocks.length > 0) {
    answer = acceptedBlocks
      .map((b) => (b.title ? `${b.title}: ${b.fallbackText}` : b.fallbackText))
      .join('\n\n');
  }

  const validNotices = (input.notices ?? []).filter(
    (n) => typeof n.message === 'string' && n.message.trim().length > 0 && !containsUnsafeVisualText(n.message)
  );

  for (const notice of validNotices) {
    if (notice.kind === 'correction' && !answer.includes(notice.message.trim())) {
      const prefix = answer ? '\n\n' : '';
      answer = `${answer}${prefix}> **Correction:** ${notice.message.trim()}`;
    }
  }

  return {
    answer,
    ...(acceptedBlocks.length > 0 ? { blocks: acceptedBlocks } : {}),
    ...(validNotices.length > 0 ? { notices: validNotices } : {}),
    degradedBlockCount,
  };
}
