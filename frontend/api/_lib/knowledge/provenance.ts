import type {
  AcademicKnowledgeEntry,
  KnowledgeLicenseCategory,
  KnowledgeReviewStatus,
  KnowledgeSourceReference,
  KnowledgeSourceUsageScope,
} from './types.js';

export const ALLOWED_LICENSE_CATEGORIES: ReadonlySet<KnowledgeLicenseCategory> = new Set([
  'documentation_open_license',
  'documentation_sharealike',
  'documentation_noncommercial_sharealike',
  'public_domain_government',
  'dataset_open_license',
  'software_license',
  'publicly_accessible_unverified',
]);

export const ALLOWED_USAGE_SCOPES: ReadonlySet<KnowledgeSourceUsageScope> = new Set([
  'prompt_and_display',
  'reference_only',
  'restricted_excluded',
]);

/**
 * Categories that permit commercial/open redistribution (with attribution) and carry
 * no AI-ingestion prohibition. `documentation_sharealike` (CC BY-SA) is kept distinct
 * from permissive `documentation_open_license` (CC BY) so ShareAlike notices remain explicit.
 */
const PROMPT_ELIGIBLE_LICENSE_CATEGORIES: ReadonlySet<KnowledgeLicenseCategory> = new Set([
  'documentation_open_license',
  'documentation_sharealike',
  'public_domain_government',
  'dataset_open_license',
]);

/**
 * Returns true only for open documentation/dataset or public-domain license categories.
 * NC-SA, software, unverified, and unknown categories fail closed.
 */
export function isLicenseCategoryPromptEligible(
  category: KnowledgeLicenseCategory | string | undefined
): boolean {
  if (typeof category !== 'string') return false;
  return PROMPT_ELIGIBLE_LICENSE_CATEGORIES.has(category as KnowledgeLicenseCategory);
}

/**
 * Conservative, fail-closed check determining whether a source reference permits
 * inclusion in model prompts. Missing or unknown permission fields always return false.
 */
export function isSourceEligibleForPromptIngestion(
  src: KnowledgeSourceReference | undefined
): boolean {
  if (!src) return false;
  return (
    isLicenseCategoryPromptEligible(src.licenseCategory) &&
    src.redistributionPermitted === true &&
    src.aiIngestionPermitted === true &&
    src.usageScope === 'prompt_and_display' &&
    isNonEmptyString(src.verifiedDate)
  );
}

/**
 * Returns only the subset of sources on an entry that are permitted for LLM prompt ingestion.
 */
export function getPromptEligibleSources(
  entry: AcademicKnowledgeEntry
): readonly KnowledgeSourceReference[] {
  return (entry.sources ?? []).filter(isSourceEligibleForPromptIngestion);
}

/**
 * Returns true only if a reviewed entry has at least one source verified as permitted
 * for both redistribution and AI/LLM prompt ingestion.
 */
export function isEntryEligibleForPromptIngestion(
  entry: AcademicKnowledgeEntry | undefined
): boolean {
  if (!entry || entry.reviewStatus !== 'reviewed') return false;
  return getPromptEligibleSources(entry).length > 0;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidCalendarIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Validates source provenance and licensing metadata for a knowledge entry.
 * Note: checks structural validity and license categorization only; does not establish external source authenticity.
 */
export function validateSourceReference(
  raw: unknown,
  reviewStatus: KnowledgeReviewStatus,
  contextLabel: string,
  referenceDate: string = new Date().toISOString().slice(0, 10)
): string[] {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return [`${contextLabel}: source reference must be an object.`];
  }

  const src = raw as Partial<KnowledgeSourceReference> & Record<string, unknown>;
  if (!isNonEmptyString(src.id)) errors.push(`${contextLabel}: source requires non-empty id.`);
  if (!isNonEmptyString(src.title)) errors.push(`${contextLabel}: source requires non-empty title.`);
  if (!isNonEmptyString(src.authorOrOrg)) errors.push(`${contextLabel}: source requires non-empty authorOrOrg.`);
  if (!isNonEmptyString(src.locator)) errors.push(`${contextLabel}: source requires non-empty locator.`);
  if (!isNonEmptyString(src.license)) errors.push(`${contextLabel}: source requires non-empty license.`);

  if (
    typeof src.licenseCategory !== 'string' ||
    !ALLOWED_LICENSE_CATEGORIES.has(src.licenseCategory as KnowledgeLicenseCategory)
  ) {
    errors.push(`${contextLabel}: source has invalid licenseCategory.`);
  }

  if (typeof src.redistributionPermitted !== 'boolean') {
    errors.push(`${contextLabel}: source requires boolean redistributionPermitted.`);
  }

  if (src.url !== undefined) {
    if (typeof src.url !== 'string' || !isValidHttpUrl(src.url)) {
      errors.push(`${contextLabel}: source url must be a valid http/https URL.`);
    }
  }

  if (src.verifiedDate !== undefined) {
    if (typeof src.verifiedDate !== 'string' || !isValidCalendarIsoDate(src.verifiedDate)) {
      errors.push(`${contextLabel}: source verifiedDate must be a valid YYYY-MM-DD calendar date.`);
    }
  }

  if (src.aiIngestionPermitted !== undefined && typeof src.aiIngestionPermitted !== 'boolean') {
    errors.push(`${contextLabel}: source aiIngestionPermitted must be a boolean when provided.`);
  }

  if (src.usageScope !== undefined) {
    if (typeof src.usageScope !== 'string' || !ALLOWED_USAGE_SCOPES.has(src.usageScope as KnowledgeSourceUsageScope)) {
      errors.push(`${contextLabel}: source has invalid usageScope.`);
    }
  }

  const claimsPromptEligible = src.usageScope === 'prompt_and_display' || src.aiIngestionPermitted === true;
  if (claimsPromptEligible) {
    if (!isLicenseCategoryPromptEligible(src.licenseCategory)) {
      errors.push(
        `${contextLabel}: source licenseCategory "${String(src.licenseCategory)}" cannot be marked for prompt_and_display or aiIngestionPermitted: true.`
      );
    }
    if (src.redistributionPermitted !== true) {
      errors.push(
        `${contextLabel}: source marked for prompt ingestion must permit redistribution (redistributionPermitted: true).`
      );
    }
    if (src.aiIngestionPermitted !== true || src.usageScope !== 'prompt_and_display') {
      errors.push(
        `${contextLabel}: source claiming prompt eligibility must set both aiIngestionPermitted: true and usageScope: "prompt_and_display".`
      );
    }
    if (!isNonEmptyString(src.verifiedDate)) {
      errors.push(`${contextLabel}: source marked for prompt ingestion requires verifiedDate.`);
    }
  }

  if (reviewStatus === 'reviewed') {
    if (src.licenseCategory === 'publicly_accessible_unverified') {
      errors.push(`${contextLabel}: reviewed entry cannot rely on publicly_accessible_unverified source.`);
    }
    if (src.licenseCategory === 'software_license') {
      errors.push(
        `${contextLabel}: reviewed academic knowledge entry cannot rely on software_license; use an academic documentation/dataset/public-domain license category.`
      );
    }
    if (
      src.redistributionPermitted !== true &&
      src.usageScope !== 'reference_only' &&
      src.usageScope !== 'restricted_excluded'
    ) {
      errors.push(
        `${contextLabel}: reviewed entry source must permit redistribution (redistributionPermitted: true) or be marked usageScope: "reference_only" / "restricted_excluded".`
      );
    }
    if (!isNonEmptyString(src.verifiedDate)) {
      errors.push(`${contextLabel}: reviewed entry source requires verifiedDate.`);
    } else if (isValidCalendarIsoDate(src.verifiedDate) && src.verifiedDate > referenceDate) {
      errors.push(
        `${contextLabel}: source verifiedDate (${src.verifiedDate}) cannot be in the future relative to ${referenceDate}.`
      );
    }
  }

  return errors;
}

/**
 * Formats concise reference provenance for runtime context without bloating prompts.
 */
export function formatCompactProvenance(sources: readonly KnowledgeSourceReference[]): string {
  if (sources.length === 0) return 'Pending source verification';
  return sources
    .map((s) => `${s.authorOrOrg}, "${s.title}" (${s.locator}; ${s.license})`)
    .join('; ');
}

/**
 * Summarizes license categories across a set of entries for reporting.
 */
export function summarizePackLicensing(
  entries: readonly AcademicKnowledgeEntry[]
): Readonly<Record<KnowledgeLicenseCategory, number>> {
  const counts: Record<KnowledgeLicenseCategory, number> = {
    documentation_open_license: 0,
    documentation_sharealike: 0,
    documentation_noncommercial_sharealike: 0,
    public_domain_government: 0,
    dataset_open_license: 0,
    software_license: 0,
    publicly_accessible_unverified: 0,
  };
  for (const entry of entries) {
    for (const src of entry.sources) {
      counts[src.licenseCategory] += 1;
    }
  }
  return counts;
}
