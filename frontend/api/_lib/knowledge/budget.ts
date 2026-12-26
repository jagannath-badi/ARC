import {
  formatCompactProvenance,
  getPromptEligibleSources,
  isEntryEligibleForPromptIngestion,
} from './provenance.js';
import type {
  AcademicKnowledgeEntry,
  KnowledgeBudgetConfig,
  KnowledgeRetrievalResult,
  KnowledgeSearchMatch,
} from './types.js';

export const DEFAULT_KNOWLEDGE_BUDGET: KnowledgeBudgetConfig = {
  maxEntries: 3,
  maxChars: 2_400,
};

/**
 * Conservative heuristic estimate (~4 chars per token) for context budgeting only.
 * Never represents actual provider-reported token usage.
 */
export function estimateKnowledgeTokens(charCount: number): number {
  if (charCount <= 0) return 0;
  return Math.ceil(charCount / 4);
}

function normalizeBudgetBound(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0) return 0;
  if (!Number.isFinite(value)) return fallback;
  return Math.floor(value);
}

/**
 * Formats a single reviewed academic knowledge entry compactly for prompt injection
 * while preserving explanation, conceptual equations, applicability, limits, and source provenance.
 * Internal IDs remain on the retrieval entries and matches.
 */
export function formatKnowledgeEntryForContext(
  entry: AcademicKnowledgeEntry,
  compact = false
): string {
  const eligibleSources = getPromptEligibleSources(entry);
  if (!isEntryEligibleForPromptIngestion(entry) || eligibleSources.length === 0) {
    return '';
  }

  const lines: string[] = [
    entry.title,
    `Explanation: ${entry.explanation}`,
  ];

  if (entry.equations && entry.equations.length > 0) {
    const eqText = entry.equations
      .slice(0, compact ? 1 : 2)
      .map((eq) => `${eq.description}: $${eq.latex}$`)
      .join(' | ');
    lines.push(`Eq (conceptual): ${eqText}`);
  }

  if (!compact && entry.variables && entry.variables.length > 0) {
    const varsText = entry.variables
      .slice(0, 3)
      .map((v) => (v.unit ? `${v.name} (${v.unit}): ${v.meaning}` : `${v.name}: ${v.meaning}`))
      .join('; ');
    lines.push(`Vars: ${varsText}`);
  }

  if (!compact && entry.commonMisconceptions && entry.commonMisconceptions.length > 0) {
    lines.push(`Pitfall: ${entry.commonMisconceptions[0]}`);
  }

  lines.push(`Applies when: ${entry.applicabilityConditions.slice(0, compact ? 1 : 2).join(' ')}`);
  lines.push(`Limits: ${entry.assumptionsAndLimitations.slice(0, compact ? 1 : 2).join(' ')}`);
  lines.push(`Ref: ${formatCompactProvenance(eligibleSources)}`);

  return lines.join('\n');
}

/**
 * Selects top ranked knowledge matches within explicit entry-count and character budgets.
 */
export function applyKnowledgeContextBudget(
  matches: readonly KnowledgeSearchMatch[],
  overrides: Partial<KnowledgeBudgetConfig> = {}
): KnowledgeRetrievalResult {
  const budgetConfig: KnowledgeBudgetConfig = {
    maxEntries: normalizeBudgetBound(overrides.maxEntries, DEFAULT_KNOWLEDGE_BUDGET.maxEntries),
    maxChars: normalizeBudgetBound(overrides.maxChars, DEFAULT_KNOWLEDGE_BUDGET.maxChars),
  };

  if (matches.length === 0 || budgetConfig.maxEntries === 0 || budgetConfig.maxChars === 0) {
    return {
      entries: [],
      matches: [],
      formattedContext: '',
      totalChars: 0,
      estimatedTokens: 0,
      truncatedByBudget: matches.length > 0,
      budgetConfig,
    };
  }

  const selectedEntries: AcademicKnowledgeEntry[] = [];
  const selectedMatches: KnowledgeSearchMatch[] = [];
  const formattedChunks: string[] = [];
  let currentChars = 0;
  let truncatedByBudget = false;

  for (const match of matches) {
    if (!isEntryEligibleForPromptIngestion(match.entry)) {
      continue;
    }
    if (selectedEntries.length >= budgetConfig.maxEntries) {
      truncatedByBudget = true;
      break;
    }

    const separatorChars = formattedChunks.length > 0 ? 2 : 0; // '\n\n'
    const fullFormatted = formatKnowledgeEntryForContext(match.entry, false);
    if (!fullFormatted) continue;
    let chosenFormatted: string | undefined;

    if (currentChars + separatorChars + fullFormatted.length <= budgetConfig.maxChars) {
      chosenFormatted = fullFormatted;
    } else {
      const compactFormatted = formatKnowledgeEntryForContext(match.entry, true);
      if (currentChars + separatorChars + compactFormatted.length <= budgetConfig.maxChars) {
        chosenFormatted = compactFormatted;
        truncatedByBudget = true;
      }
    }

    if (!chosenFormatted) {
      truncatedByBudget = true;
      continue;
    }

    formattedChunks.push(chosenFormatted);
    selectedEntries.push(match.entry);
    selectedMatches.push(match);
    currentChars += separatorChars + chosenFormatted.length;
  }

  const formattedContext = formattedChunks.join('\n\n');
  return {
    entries: selectedEntries,
    matches: selectedMatches,
    formattedContext,
    totalChars: formattedContext.length,
    estimatedTokens: estimateKnowledgeTokens(formattedContext.length),
    truncatedByBudget,
    budgetConfig,
  };
}
