import { isEntryEligibleForPromptIngestion } from './provenance.js';
import type {
  AcademicKnowledgePack,
  IndexedKnowledgeRecord,
  KnowledgeIndex,
} from './types.js';

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'do',
  'does',
  'explain',
  'for',
  'from',
  'how',
  'in',
  'into',
  'is',
  'it',
  'its',
  'meaning',
  'of',
  'on',
  'or',
  'the',
  'their',
  'this',
  'to',
  'what',
  'whats',
  'when',
  'where',
  'which',
  'why',
  'with',
]);

const TECHNICAL_PLURAL_MAP: Readonly<Record<string, string>> = {
  diodes: 'diode',
  mosfets: 'mosfet',
  jfets: 'jfet',
  bjts: 'bjt',
  opamps: 'opamp',
  resistors: 'resistor',
  capacitors: 'capacitor',
  inductors: 'inductor',
  transistors: 'transistor',
  amplifiers: 'amplifier',
  rectifiers: 'rectifier',
  oscillators: 'oscillator',
  dividers: 'divider',
  switches: 'switch',
  theorems: 'theorem',
  equations: 'equation',
  regions: 'region',
  transforms: 'transform',
  filters: 'filter',
  gates: 'gate',
  signals: 'signal',
  systems: 'system',
  circuits: 'circuit',
  prefixes: 'prefix',
  units: 'unit',
  waveguides: 'waveguide',
  counters: 'counter',
  registers: 'register',
  interrupts: 'interrupt',
  timers: 'timer',
  sensors: 'sensor',
  microcontrollers: 'microcontroller',
  converters: 'converter',
  machines: 'machine',
};

/**
 * Normalizes prose/phrases for deterministic lexical matching (preserving alphanumeric words).
 */
export function normalizeLexicalText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bop\s+amps\b/g, 'op amp')
    .trim();
}

/**
 * Tokenizes normalized text into meaningful search terms (filtering conversational stopwords
 * and mapping conservative technical plurals without mangling CMOS/bias/RMS/Idss).
 */
export function tokenizeLexicalTerms(text: string): string[] {
  const normalized = normalizeLexicalText(text);
  if (!normalized) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const rawPart of normalized.split(/\s+/)) {
    const part = TECHNICAL_PLURAL_MAP[rawPart] ?? rawPart;
    if (!part || STOPWORDS.has(part)) continue;
    if (!seen.has(part)) {
      seen.add(part);
      tokens.push(part);
    }
  }
  return tokens;
}

/**
 * Extracts raw case-preserving tokens for scientific symbol matching (e.g. mΩ vs MΩ, CE, KCL, V_GS(off)),
 * normalizing lookalike Unicode Ohm/mu glyphs while preserving ASCII prefix case.
 */
export function extractCasePreservingTokens(text: string): string[] {
  const glyphNormalized = text.replace(/\u2126/g, 'Ω').replace(/\u03BC/g, 'µ');
  const matches = glyphNormalized.match(/[A-Za-zµΩ][A-Za-z0-9_µΩ°-]*(?:\([A-Za-z0-9_-]+\))?/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    if (!seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

/**
 * Builds an immutable lexical and symbol index exclusively from `reviewed` entries
 * that have at least one source permitted for redistribution and AI/LLM prompt ingestion.
 * Entries marked `pending_review` or lacking prompt-ingestion permissions are strictly excluded.
 */
export function buildKnowledgeIndex(pack: AcademicKnowledgePack): KnowledgeIndex {
  const records: IndexedKnowledgeRecord[] = [];
  let excludedPendingCount = 0;
  let excludedRestrictedCount = 0;

  for (const entry of pack.entries) {
    if (entry.reviewStatus !== 'reviewed') {
      excludedPendingCount += 1;
      continue;
    }
    if (!isEntryEligibleForPromptIngestion(entry)) {
      excludedRestrictedCount += 1;
      continue;
    }

    const aliases = entry.aliases ?? [];
    const normalizedAliases = aliases.map(normalizeLexicalText).filter(Boolean);
    const aliasTokenSets = normalizedAliases.map((alias) => tokenizeLexicalTerms(alias));

    const keywordTokensSet = new Set<string>();
    for (const kw of entry.keywords) {
      for (const tok of tokenizeLexicalTerms(kw)) {
        keywordTokensSet.add(tok);
      }
    }

    records.push({
      entry,
      normalizedTitle: normalizeLexicalText(entry.title),
      titleTokens: tokenizeLexicalTerms(entry.title),
      normalizedAliases,
      aliasTokenSets,
      normalizedKeywords: entry.keywords.map(normalizeLexicalText).filter(Boolean),
      keywordTokens: Array.from(keywordTokensSet),
      topicTokens: tokenizeLexicalTerms(entry.topic),
      subjectTokens: tokenizeLexicalTerms(entry.subject.replaceAll('_', ' ')),
      exactSymbols: (entry.symbols ?? []).map((s) => ({
        symbol: s.symbol,
        caseSensitive: Boolean(s.caseSensitive),
      })),
    });
  }

  return {
    packId: pack.packId,
    packVersion: pack.packVersion,
    reviewedCount: records.length,
    excludedPendingCount,
    excludedRestrictedCount,
    records,
  };
}
