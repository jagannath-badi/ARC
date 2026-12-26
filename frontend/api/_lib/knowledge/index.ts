export type {
  AcademicKnowledgeEntry,
  AcademicKnowledgePack,
  IndexedKnowledgeRecord,
  KnowledgeBudgetConfig,
  KnowledgeEquation,
  KnowledgeIndex,
  KnowledgeLicenseCategory,
  KnowledgePackStats,
  KnowledgeRetrievalResult,
  KnowledgeReviewStatus,
  KnowledgeSearchMatch,
  KnowledgeSourceReference,
  KnowledgeSourceUsageScope,
  KnowledgeSubject,
  KnowledgeSymbolDefinition,
  KnowledgeValidationResult,
  KnowledgeVariableDefinition,
} from './types.js';
export {
  ALLOWED_LICENSE_CATEGORIES,
  ALLOWED_USAGE_SCOPES,
  formatCompactProvenance,
  getPromptEligibleSources,
  isEntryEligibleForPromptIngestion,
  isLicenseCategoryPromptEligible,
  isSourceEligibleForPromptIngestion,
  summarizePackLicensing,
  validateSourceReference,
} from './provenance.js';
export { validateKnowledgePack } from './schema.js';
export {
  buildKnowledgeIndex,
  extractCasePreservingTokens,
  normalizeLexicalText,
  tokenizeLexicalTerms,
} from './indexer.js';
export {
  applyKnowledgeContextBudget,
  DEFAULT_KNOWLEDGE_BUDGET,
  estimateKnowledgeTokens,
  formatKnowledgeEntryForContext,
} from './budget.js';
export { retrieveAcademicKnowledge } from './retriever.js';
export {
  getDefaultKnowledgeIndex,
  getDefaultKnowledgePack,
  getDefaultKnowledgePackStats,
  loadKnowledgeIndexSafe,
  loadKnowledgePack,
  tryGetDefaultKnowledgeIndex,
  type SafeKnowledgeIndexResult,
} from './packLoader.js';
