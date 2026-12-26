export type KnowledgeSubject =
  | 'network_theory'
  | 'electronic_devices'
  | 'analog_electronics'
  | 'digital_electronics'
  | 'signals_and_systems'
  | 'engineering_mathematics'
  | 'practical_electronics'
  | 'electromagnetics'
  | 'embedded_systems';

export type KnowledgeReviewStatus = 'reviewed' | 'pending_review';

export type KnowledgeLicenseCategory =
  | 'documentation_open_license'
  | 'documentation_sharealike'
  | 'documentation_noncommercial_sharealike'
  | 'public_domain_government'
  | 'dataset_open_license'
  | 'software_license'
  | 'publicly_accessible_unverified';

export type KnowledgeSourceUsageScope =
  | 'prompt_and_display'
  | 'reference_only'
  | 'restricted_excluded';

export interface KnowledgeSourceReference {
  readonly id: string;
  readonly title: string;
  readonly authorOrOrg: string;
  readonly locator: string;
  readonly url?: string;
  readonly license: string;
  readonly licenseCategory: KnowledgeLicenseCategory;
  readonly redistributionPermitted: boolean;
  readonly aiIngestionPermitted?: boolean;
  readonly usageScope?: KnowledgeSourceUsageScope;
  readonly verifiedDate?: string;
}

export interface KnowledgeSymbolDefinition {
  readonly symbol: string;
  readonly meaning: string;
  readonly unit?: string;
  readonly caseSensitive?: boolean;
}

export interface KnowledgeEquation {
  readonly latex: string;
  readonly description: string;
  readonly conceptualOnly: true;
}

export interface KnowledgeVariableDefinition {
  readonly name: string;
  readonly meaning: string;
  readonly unit?: string;
}

export interface AcademicKnowledgeEntry {
  readonly id: string;
  readonly subject: KnowledgeSubject;
  readonly topic: string;
  readonly title: string;
  readonly aliases?: readonly string[];
  readonly keywords: readonly string[];
  readonly symbols?: readonly KnowledgeSymbolDefinition[];
  readonly explanation: string;
  readonly equations?: readonly KnowledgeEquation[];
  readonly variables?: readonly KnowledgeVariableDefinition[];
  readonly applicableUnits?: readonly string[];
  readonly physicalPrinciples?: readonly string[];
  readonly applicabilityConditions: readonly string[];
  readonly assumptionsAndLimitations: readonly string[];
  readonly commonMisconceptions?: readonly string[];
  readonly relatedConceptIds?: readonly string[];
  readonly executableFormulaIds?: readonly string[];
  readonly sources: readonly KnowledgeSourceReference[];
  readonly reviewStatus: KnowledgeReviewStatus;
  readonly contentVersion: string;
}

export interface AcademicKnowledgePack {
  readonly packId: string;
  readonly packVersion: string;
  readonly schemaVersion: string;
  readonly entries: readonly AcademicKnowledgeEntry[];
}

export interface KnowledgePackStats {
  readonly totalEntries: number;
  readonly reviewedCount: number;
  readonly pendingReviewCount: number;
  readonly promptEligibleCount: number;
  readonly restrictedExcludedCount: number;
}

export interface KnowledgeValidationResult {
  readonly ok: boolean;
  readonly pack?: AcademicKnowledgePack;
  readonly errors: readonly string[];
  readonly stats: KnowledgePackStats;
}

export interface IndexedKnowledgeRecord {
  readonly entry: AcademicKnowledgeEntry;
  readonly normalizedTitle: string;
  readonly titleTokens: readonly string[];
  readonly normalizedAliases: readonly string[];
  readonly aliasTokenSets: readonly (readonly string[])[];
  readonly normalizedKeywords: readonly string[];
  readonly keywordTokens: readonly string[];
  readonly topicTokens: readonly string[];
  readonly subjectTokens: readonly string[];
  readonly exactSymbols: readonly { readonly symbol: string; readonly caseSensitive: boolean }[];
}

export interface KnowledgeIndex {
  readonly packId: string;
  readonly packVersion: string;
  readonly reviewedCount: number;
  readonly excludedPendingCount: number;
  readonly excludedRestrictedCount: number;
  readonly records: readonly IndexedKnowledgeRecord[];
}

export interface KnowledgeSearchMatch {
  readonly entry: AcademicKnowledgeEntry;
  readonly score: number;
  readonly matchedFields: readonly string[];
  readonly matchedTerms: readonly string[];
}

export interface KnowledgeBudgetConfig {
  readonly maxEntries: number;
  readonly maxChars: number;
}

export interface KnowledgeRetrievalResult {
  readonly entries: readonly AcademicKnowledgeEntry[];
  readonly matches: readonly KnowledgeSearchMatch[];
  readonly formattedContext: string;
  readonly totalChars: number;
  readonly estimatedTokens: number;
  readonly truncatedByBudget: boolean;
  readonly budgetConfig: KnowledgeBudgetConfig;
}
