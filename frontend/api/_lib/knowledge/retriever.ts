import { applyKnowledgeContextBudget } from './budget.js';
import {
  extractCasePreservingTokens,
  normalizeLexicalText,
  tokenizeLexicalTerms,
} from './indexer.js';
import { isEntryEligibleForPromptIngestion } from './provenance.js';
import type {
  IndexedKnowledgeRecord,
  KnowledgeBudgetConfig,
  KnowledgeIndex,
  KnowledgeRetrievalResult,
  KnowledgeSearchMatch,
} from './types.js';

const GREETING_PATTERN =
  /^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|yo|hola)[!.,\s]*$/i;

/**
 * Words that occur frequently in non-ETC domains ("antibiotic resistance", "coffee filter",
 * "machine learning bias", "current weather") and therefore must not trigger retrieval alone.
 */
const CROSS_DOMAIN_GENERIC_TERMS = new Set([
  'active',
  'bias',
  'biasing',
  'channel',
  'circuit',
  'circuits',
  'complex',
  'continuous',
  'current',
  'cutoff',
  'discrete',
  'divider',
  'effect',
  'effects',
  'error',
  'errors',
  'filter',
  'filters',
  'forward',
  'frequency',
  'function',
  'gain',
  'gate',
  'gates',
  'ideal',
  'input',
  'law',
  'linear',
  'load',
  'loading',
  'logic',
  'negative',
  'operating',
  'parallel',
  'periodic',
  'power',
  'region',
  'regions',
  'resistance',
  'resonance',
  'reverse',
  'safety',
  'saturation',
  'sequential',
  'series',
  'signal',
  'signals',
  'system',
  'systems',
  'table',
  'threshold',
  'time',
  'transform',
  'truth',
  'unit',
  'units',
  'voltage',
]);

const MIN_RELEVANCE_SCORE = 6.0;

const SI_PREFIXED_TOKEN_REGEX = /^([TGMkmuµnpf])(Hz|Ω|V|A|F|W|H|s)$/;

function hasSameBaseUnitPrefixContrast(rawCaseTokens: ReadonlySet<string>): boolean {
  const seenByBase = new Map<string, Set<string>>();
  for (const token of rawCaseTokens) {
    const match = SI_PREFIXED_TOKEN_REGEX.exec(token);
    if (!match) continue;
    const prefix = match[1]!;
    const base = match[2]!;
    let prefixes = seenByBase.get(base);
    if (!prefixes) {
      prefixes = new Set<string>();
      seenByBase.set(base, prefixes);
    }
    prefixes.add(prefix);
    if (prefixes.size >= 2) {
      return true;
    }
  }
  return false;
}

function buildSymbolDocFrequencies(records: readonly IndexedKnowledgeRecord[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const seenInRecord = new Set<string>();
    for (const sym of record.exactSymbols) {
      if (!seenInRecord.has(sym.symbol)) {
        seenInRecord.add(sym.symbol);
        counts.set(sym.symbol, (counts.get(sym.symbol) ?? 0) + 1);
      }
    }
  }
  return counts;
}

function hasWholeWordOrPhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`).test(haystack);
}

function scoreRecord(
  record: IndexedKnowledgeRecord,
  normalizedQuery: string,
  queryTokens: readonly string[],
  queryTokenSet: ReadonlySet<string>,
  rawCaseTokens: ReadonlySet<string>,
  hasUnitPrefixContrast: boolean,
  symbolDocFreqs: ReadonlyMap<string, number>
): KnowledgeSearchMatch | null {
  let score = 0;
  let strongMatches = 0;
  let specificTokenMatches = 0;
  let ambiguousShortAliasOnly = false;
  const matchedFields = new Set<string>();
  const matchedTerms = new Set<string>();

  // 1. Exact or phrase match on title
  if (normalizedQuery === record.normalizedTitle) {
    score += 16;
    strongMatches += 1;
    matchedFields.add('title_exact');
    matchedTerms.add(record.entry.title);
  } else if (
    record.normalizedTitle.length >= 4 &&
    hasWholeWordOrPhrase(normalizedQuery, record.normalizedTitle)
  ) {
    score += 13;
    strongMatches += 1;
    matchedFields.add('title_phrase');
    matchedTerms.add(record.entry.title);
  }

  // 2. Alias phrase / acronym matching
  let matchedUnambiguousAlias = false;
  let matchedShortAlias = false;
  const matchedAliasIndices = new Set<number>();
  for (let i = 0; i < record.normalizedAliases.length; i++) {
    const alias = record.normalizedAliases[i]!;
    if (!alias) continue;
    if (hasWholeWordOrPhrase(normalizedQuery, alias)) {
      matchedAliasIndices.add(i);
      if (alias.length >= 3 || alias.includes(' ')) {
        score += 11;
        strongMatches += 1;
        matchedUnambiguousAlias = true;
      } else {
        // 2-char abbreviations (e.g. "ce", "rc", "ac", "dc") need corroborating terms
        score += 4.5;
        matchedShortAlias = true;
      }
      matchedFields.add('alias');
      matchedTerms.add(alias);
    }
  }

  // 3. Multi-word keyword phrase matching
  for (const kw of record.normalizedKeywords) {
    if (kw.includes(' ') && hasWholeWordOrPhrase(normalizedQuery, kw)) {
      score += 6.5;
      strongMatches += 1;
      matchedFields.add('keyword_phrase');
      matchedTerms.add(kw);
    }
  }

  // 4. Individual token matches across title, keywords, topic, subject
  const titleSet = new Set(record.titleTokens);
  const keywordSet = new Set(record.keywordTokens);
  const topicSet = new Set(record.topicTokens);
  const subjectSet = new Set(record.subjectTokens);

  for (const token of queryTokens) {
    if (token.length < 2) continue; // Single-character tokens cannot score as lexical words
    const isGeneric = CROSS_DOMAIN_GENERIC_TERMS.has(token);
    const weightMultiplier = isGeneric ? 0.65 : 1.0;

    let tokenMatched = false;
    if (titleSet.has(token)) {
      score += 4.0 * weightMultiplier;
      matchedFields.add('title_token');
      tokenMatched = true;
    } else if (keywordSet.has(token)) {
      score += 2.6 * weightMultiplier;
      matchedFields.add('keyword_token');
      tokenMatched = true;
    } else if (topicSet.has(token)) {
      score += 1.8 * weightMultiplier;
      matchedFields.add('topic');
      tokenMatched = true;
    } else if (subjectSet.has(token)) {
      score += 1.2 * weightMultiplier;
      matchedFields.add('subject');
      tokenMatched = true;
    }

    if (tokenMatched) {
      matchedTerms.add(token);
      if (!isGeneric && token.length >= 3) {
        specificTokenMatches += 1;
      }
    }
  }

  // Also check canonicalized alias tokens (handles plurals like "MOSFETs" -> "mosfet", "diodes" -> "diode", or multi-word overlap)
  for (let i = 0; i < record.aliasTokenSets.length; i++) {
    if (matchedAliasIndices.has(i)) continue;
    const aliasTokens = record.aliasTokenSets[i]!;
    if (aliasTokens.length === 1 && aliasTokens[0]!.length >= 3 && queryTokenSet.has(aliasTokens[0]!)) {
      score += 11;
      strongMatches += 1;
      matchedUnambiguousAlias = true;
      matchedFields.add('alias');
      matchedTerms.add(aliasTokens[0]!);
    } else if (
      aliasTokens.length >= 2 &&
      aliasTokens.some((t) => !CROSS_DOMAIN_GENERIC_TERMS.has(t))
    ) {
      const hits = aliasTokens.filter((t) => queryTokenSet.has(t));
      if (hits.length === aliasTokens.length) {
        score += 5.0;
        strongMatches += 1;
        matchedFields.add('alias_tokens');
      }
    }
  }

  // 5. Case-sensitive scientific symbol & SI-prefix contrast matching
  if (
    hasUnitPrefixContrast &&
    (record.entry.id === 'math_si_prefixes_units' || record.entry.topic.toLowerCase().includes('metrology'))
  ) {
    score += 8.5;
    strongMatches += 1;
    matchedFields.add('symbol');
    matchedTerms.add('si_prefix_contrast');
  }

  let hasSubscriptSymbolOnly = false;
  const isMetrologyEntry = record.entry.id === 'math_si_prefixes_units';
  for (const sym of record.exactSymbols) {
    if (sym.symbol.length < 2) continue;
    const matched = sym.caseSensitive
      ? rawCaseTokens.has(sym.symbol)
      : Array.from(rawCaseTokens).some((t) => t.toLowerCase() === sym.symbol.toLowerCase());
    if (!matched) continue;

    const hasUnitGlyph = /[Ωµμ°]/.test(sym.symbol);
    const hasSubscript = sym.symbol.includes('_');
    const isUniqueTechnicalSymbol =
      hasSubscript &&
      (symbolDocFreqs.get(sym.symbol) ?? 0) === 1 &&
      (sym.symbol.includes('(') || sym.symbol.length >= 5);

    if (hasUnitGlyph) {
      // Do not allow incidental component units (1 MΩ, 10 µF) to dominate non-metrology queries
      // unless prefix contrast or metrology lexical overlap already exists
      if (isMetrologyEntry && !hasUnitPrefixContrast && score === 0) {
        continue;
      }
      if (score > 0 || !isMetrologyEntry) {
        score += isMetrologyEntry ? 6.0 : 2.0;
        if (isMetrologyEntry) strongMatches += 1;
        matchedFields.add('symbol');
        matchedTerms.add(sym.symbol);
      }
    } else if (isUniqueTechnicalSymbol) {
      score += 7.0;
      strongMatches += 1;
      matchedFields.add('symbol');
      matchedTerms.add(sym.symbol);
    } else if (hasSubscript) {
      if (score === 0) hasSubscriptSymbolOnly = true;
      score += 6.0;
      matchedFields.add('symbol');
      matchedTerms.add(sym.symbol);
    } else if (score > 0) {
      score += 2.2;
      matchedFields.add('symbol');
      matchedTerms.add(sym.symbol);
    }
  }

  if (matchedShortAlias && !matchedUnambiguousAlias && strongMatches === 0 && specificTokenMatches === 0 && matchedFields.size <= 2) {
    ambiguousShortAliasOnly = true;
  }

  // Guard: reject isolated short ambiguous abbreviations, uncorroborated subscript symbols (e.g. "V_th"), or single incidental generic words
  if (ambiguousShortAliasOnly) return null;
  if (hasSubscriptSymbolOnly && specificTokenMatches === 0 && strongMatches === 0 && matchedTerms.size < 2) return null;
  if (strongMatches === 0 && specificTokenMatches === 0 && matchedTerms.size < 2) return null;
  if (score < MIN_RELEVANCE_SCORE) return null;

  return {
    entry: record.entry,
    score: Number(score.toFixed(4)),
    matchedFields: Array.from(matchedFields),
    matchedTerms: Array.from(matchedTerms),
  };
}

/**
 * Performs bounded, deterministic lexical and symbol retrieval over reviewed ETC knowledge.
 */
export function retrieveAcademicKnowledge(
  query: string,
  index: KnowledgeIndex,
  budgetOverrides: Partial<KnowledgeBudgetConfig> = {}
): KnowledgeRetrievalResult {
  const trimmed = query.trim();
  if (!trimmed || GREETING_PATTERN.test(trimmed)) {
    return applyKnowledgeContextBudget([], budgetOverrides);
  }

  const normalizedQuery = normalizeLexicalText(trimmed);
  const queryTokens = tokenizeLexicalTerms(trimmed);
  const queryTokenSet = new Set(queryTokens);
  const rawCaseTokens = new Set(extractCasePreservingTokens(trimmed));
  const hasUnitPrefixContrast = hasSameBaseUnitPrefixContrast(rawCaseTokens);
  const symbolDocFreqs = buildSymbolDocFrequencies(index.records);

  if (!normalizedQuery || (queryTokens.length === 0 && rawCaseTokens.size === 0)) {
    return applyKnowledgeContextBudget([], budgetOverrides);
  }

  const matches: KnowledgeSearchMatch[] = [];
  for (const record of index.records) {
    // Defense-in-depth: prevent bypassing buildKnowledgeIndex() with restricted/unverified entries.
    if (!isEntryEligibleForPromptIngestion(record.entry)) continue;
    const match = scoreRecord(
      record,
      normalizedQuery,
      queryTokens,
      queryTokenSet,
      rawCaseTokens,
      hasUnitPrefixContrast,
      symbolDocFreqs
    );
    if (match) {
      matches.push(match);
    }
  }

  // Deterministic ranking with locale-independent tie-breaking
  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.matchedFields.length !== a.matchedFields.length) {
      return b.matchedFields.length - a.matchedFields.length;
    }
    return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
  });

  return applyKnowledgeContextBudget(matches, budgetOverrides);
}
