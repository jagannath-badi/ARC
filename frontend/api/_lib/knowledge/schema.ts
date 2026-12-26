import { getFormulaDefinition } from '../computation/formulas.js';
import { isEntryEligibleForPromptIngestion, validateSourceReference } from './provenance.js';
import type {
  AcademicKnowledgeEntry,
  AcademicKnowledgePack,
  KnowledgeReviewStatus,
  KnowledgeSubject,
  KnowledgeValidationResult,
} from './types.js';

const SUPPORTED_SCHEMA_VERSIONS = new Set(['1.0.0']);

const ALLOWED_SUBJECTS: ReadonlySet<KnowledgeSubject> = new Set([
  'network_theory',
  'electronic_devices',
  'analog_electronics',
  'digital_electronics',
  'signals_and_systems',
  'engineering_mathematics',
  'practical_electronics',
  'electromagnetics',
  'embedded_systems',
]);

const ALLOWED_REVIEW_STATUS: ReadonlySet<KnowledgeReviewStatus> = new Set([
  'reviewed',
  'pending_review',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateNonEmptyStringArray(
  value: unknown,
  label: string,
  minItems = 1
): string[] {
  if (!Array.isArray(value)) {
    return [`${label} must be an array.`];
  }
  const errors: string[] = [];
  if (value.length < minItems) {
    errors.push(`${label} must contain at least ${minItems} item(s).`);
  }
  for (let i = 0; i < value.length; i++) {
    if (!isNonEmptyString(value[i])) {
      errors.push(`${label}[${i}] must be a non-empty string.`);
    }
  }
  return errors;
}

function validateOptionalObjects(entry: Record<string, unknown>, idLabel: string): string[] {
  const errors: string[] = [];

  if (entry.aliases !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.aliases, `${idLabel}.aliases`, 0));
  }
  if (entry.applicableUnits !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.applicableUnits, `${idLabel}.applicableUnits`, 0));
  }
  if (entry.physicalPrinciples !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.physicalPrinciples, `${idLabel}.physicalPrinciples`, 0));
  }
  if (entry.commonMisconceptions !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.commonMisconceptions, `${idLabel}.commonMisconceptions`, 0));
  }
  if (entry.relatedConceptIds !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.relatedConceptIds, `${idLabel}.relatedConceptIds`, 0));
  }
  if (entry.executableFormulaIds !== undefined) {
    errors.push(...validateNonEmptyStringArray(entry.executableFormulaIds, `${idLabel}.executableFormulaIds`, 0));
  }

  if (entry.symbols !== undefined) {
    if (!Array.isArray(entry.symbols)) {
      errors.push(`${idLabel}.symbols must be an array.`);
    } else {
      entry.symbols.forEach((sym, i) => {
        if (!isRecord(sym) || !isNonEmptyString(sym.symbol) || !isNonEmptyString(sym.meaning)) {
          errors.push(`${idLabel}.symbols[${i}] requires non-empty symbol and meaning.`);
          return;
        }
        if (sym.unit !== undefined && !isNonEmptyString(sym.unit)) {
          errors.push(`${idLabel}.symbols[${i}].unit must be a non-empty string when provided.`);
        }
        if (sym.caseSensitive !== undefined && typeof sym.caseSensitive !== 'boolean') {
          errors.push(`${idLabel}.symbols[${i}].caseSensitive must be a boolean.`);
        }
      });
    }
  }

  if (entry.equations !== undefined) {
    if (!Array.isArray(entry.equations)) {
      errors.push(`${idLabel}.equations must be an array.`);
    } else {
      entry.equations.forEach((eq, i) => {
        if (!isRecord(eq) || !isNonEmptyString(eq.latex) || !isNonEmptyString(eq.description)) {
          errors.push(`${idLabel}.equations[${i}] requires non-empty latex and description.`);
        } else if (eq.conceptualOnly !== true) {
          errors.push(`${idLabel}.equations[${i}] must set conceptualOnly: true to distinguish from executable formulas.`);
        }
      });
    }
  }

  if (entry.variables !== undefined) {
    if (!Array.isArray(entry.variables)) {
      errors.push(`${idLabel}.variables must be an array.`);
    } else {
      entry.variables.forEach((v, i) => {
        if (!isRecord(v) || !isNonEmptyString(v.name) || !isNonEmptyString(v.meaning)) {
          errors.push(`${idLabel}.variables[${i}] requires non-empty name and meaning.`);
          return;
        }
        if (v.unit !== undefined && !isNonEmptyString(v.unit)) {
          errors.push(`${idLabel}.variables[${i}].unit must be a non-empty string when provided.`);
        }
      });
    }
  }

  return errors;
}

/**
 * Validates a versioned ETC academic knowledge pack, including cross-entry links,
 * formula registry references, and source provenance integrity.
 */
export function validateKnowledgePack(
  raw: unknown,
  options: { readonly knownFormulaIds?: ReadonlySet<string>; readonly referenceDate?: string } = {}
): KnowledgeValidationResult {
  const referenceDate = options.referenceDate ?? new Date().toISOString().slice(0, 10);
  const emptyStats = {
    totalEntries: 0,
    reviewedCount: 0,
    pendingReviewCount: 0,
    promptEligibleCount: 0,
    restrictedExcludedCount: 0,
  };
  if (!isRecord(raw)) {
    return { ok: false, errors: ['Knowledge pack must be a JSON object.'], stats: emptyStats };
  }

  const errors: string[] = [];
  if (!isNonEmptyString(raw.packId)) errors.push('packId must be a non-empty string.');
  if (!isNonEmptyString(raw.packVersion)) errors.push('packVersion must be a non-empty string.');
  if (!isNonEmptyString(raw.schemaVersion)) {
    errors.push('schemaVersion must be a non-empty string.');
  } else if (!SUPPORTED_SCHEMA_VERSIONS.has(raw.schemaVersion)) {
    errors.push(
      `Unsupported schemaVersion "${raw.schemaVersion}". Supported versions: ${Array.from(SUPPORTED_SCHEMA_VERSIONS).join(', ')}.`
    );
  }
  if (!Array.isArray(raw.entries)) {
    errors.push('entries must be an array.');
    return { ok: false, errors, stats: emptyStats };
  }

  const seenIds = new Set<string>();
  const validEntries: AcademicKnowledgeEntry[] = [];
  let reviewedCount = 0;
  let pendingReviewCount = 0;
  let promptEligibleCount = 0;
  let restrictedExcludedCount = 0;

  for (let i = 0; i < raw.entries.length; i++) {
    const item = raw.entries[i];
    const fallbackLabel = `entries[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${fallbackLabel} must be an object.`);
      continue;
    }

    const idLabel = isNonEmptyString(item.id) ? `entry "${item.id}"` : fallbackLabel;
    if (!isNonEmptyString(item.id)) {
      errors.push(`${fallbackLabel}.id must be a non-empty string.`);
    } else if (seenIds.has(item.id)) {
      errors.push(`Duplicate knowledge entry id "${item.id}".`);
    } else {
      seenIds.add(item.id);
    }

    if (typeof item.subject !== 'string' || !ALLOWED_SUBJECTS.has(item.subject as KnowledgeSubject)) {
      errors.push(`${idLabel}.subject is invalid.`);
    }
    if (!isNonEmptyString(item.topic)) errors.push(`${idLabel}.topic must be a non-empty string.`);
    if (!isNonEmptyString(item.title)) errors.push(`${idLabel}.title must be a non-empty string.`);
    if (!isNonEmptyString(item.explanation)) errors.push(`${idLabel}.explanation must be a non-empty string.`);
    if (!isNonEmptyString(item.contentVersion)) errors.push(`${idLabel}.contentVersion must be a non-empty string.`);

    errors.push(...validateNonEmptyStringArray(item.keywords, `${idLabel}.keywords`, 1));
    errors.push(...validateNonEmptyStringArray(item.applicabilityConditions, `${idLabel}.applicabilityConditions`, 1));
    errors.push(...validateNonEmptyStringArray(item.assumptionsAndLimitations, `${idLabel}.assumptionsAndLimitations`, 1));
    errors.push(...validateOptionalObjects(item, idLabel));

    const reviewStatus = item.reviewStatus as KnowledgeReviewStatus;
    if (typeof item.reviewStatus !== 'string' || !ALLOWED_REVIEW_STATUS.has(reviewStatus)) {
      errors.push(`${idLabel}.reviewStatus must be "reviewed" or "pending_review".`);
    } else if (reviewStatus === 'reviewed') {
      reviewedCount += 1;
    } else {
      pendingReviewCount += 1;
    }

    if (!Array.isArray(item.sources)) {
      errors.push(`${idLabel}.sources must be an array.`);
    } else {
      if (reviewStatus === 'reviewed' && item.sources.length === 0) {
        errors.push(`${idLabel}: reviewed entry must include at least one verified source reference.`);
      }
      item.sources.forEach((src, sIdx) => {
        errors.push(
          ...validateSourceReference(src, reviewStatus ?? 'pending_review', `${idLabel}.sources[${sIdx}]`, referenceDate)
        );
      });
    }

    if (Array.isArray(item.executableFormulaIds)) {
      for (const formulaId of item.executableFormulaIds) {
        if (typeof formulaId !== 'string') continue;
        const exists = options.knownFormulaIds
          ? options.knownFormulaIds.has(formulaId)
          : getFormulaDefinition(formulaId) !== undefined;
        if (!exists) {
          errors.push(`${idLabel} references unknown executable formula id "${formulaId}".`);
        }
      }
    }

    validEntries.push(item as unknown as AcademicKnowledgeEntry);
  }

  // Second pass: validate relatedConceptIds against all declared entry IDs
  for (const entry of validEntries) {
    if (entry.reviewStatus === 'reviewed') {
      if (isEntryEligibleForPromptIngestion(entry)) {
        promptEligibleCount += 1;
      } else {
        restrictedExcludedCount += 1;
      }
    }
    if (!Array.isArray(entry.relatedConceptIds)) continue;
    for (const relatedId of entry.relatedConceptIds) {
      if (relatedId === entry.id) {
        errors.push(`entry "${entry.id}" cannot list itself in relatedConceptIds.`);
      } else if (!seenIds.has(relatedId)) {
        errors.push(`entry "${entry.id}" references broken relatedConceptId "${relatedId}".`);
      }
    }
  }

  const stats = {
    totalEntries: raw.entries.length,
    reviewedCount,
    pendingReviewCount,
    promptEligibleCount,
    restrictedExcludedCount,
  };

  if (errors.length > 0) {
    return { ok: false, errors, stats };
  }

  return {
    ok: true,
    pack: raw as unknown as AcademicKnowledgePack,
    errors: [],
    stats,
  };
}
