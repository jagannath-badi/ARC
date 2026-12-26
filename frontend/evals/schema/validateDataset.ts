import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ArcRequestEnvelope,
  AttachmentReference,
  ConversationTurn,
  EvalCase,
  EvalSplit,
  EvalTurn,
  ExpectedNumericalResult,
  ImageAttachmentPayload,
  ResponsePreferences,
} from './evalTypes.js';
import {
  findContradictoryReferenceEntry,
  parseIndependentUnit,
} from '../scoring/numericalParser.js';
import {
  CONTEXT_ACTIONS,
  EVAL_CATEGORIES,
  EVAL_SPLITS,
  EXECUTION_STRATEGIES,
  QUANTITY_REPRESENTATIONS,
  REFERENCE_METHODS,
  SUPPORTED_EVAL_SCHEMA_VERSIONS,
  SUPPORTED_IMAGE_MIME_TYPES,
  SUPPORTED_PRESENTATION_PREFERENCES,
  SUPPORTED_RESPONSE_DEPTHS,
  SUPPORTED_RESPONSE_STYLES,
  VALIDATION_STATUSES,
} from './evalTypes.js';

export interface ValidationIssue {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly caseId?: string;
  readonly split?: EvalSplit;
}

export interface DatasetValidationResult {
  readonly valid: boolean;
  readonly cases: readonly EvalCase[];
  readonly issues: readonly ValidationIssue[];
}

export interface LoadedSplitResult extends DatasetValidationResult {
  readonly filePath: string;
  readonly sha256: string;
}

export interface ManifestValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
  readonly splits: Partial<Record<EvalSplit, LoadedSplitResult>>;
}

export interface ValidateCaseOptions {
  readonly expectedSplit?: EvalSplit;
  readonly requireVerifiedForHoldout?: boolean;
}

export interface LoadSplitOptions extends ValidateCaseOptions {
  readonly expectedSha256?: string;
  readonly expectedCaseCount?: number;
}

export interface ValidateManifestOptions {
  readonly baseDir?: string;
  readonly splitPathOverrides?: Partial<Record<EvalSplit, string>>;
  readonly requireVerifiedForHoldout?: boolean;
}

export interface SanitizeTurnOptions {
  readonly history?: readonly ConversationTurn[];
  readonly resolvedImages?: readonly ImageAttachmentPayload[];
  readonly stream?: boolean;
  readonly timeoutMs?: number;
}

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

const FORBIDDEN_GROUND_TRUTH_KEYS = new Set([
  'groundTruth',
  'expectedResults',
  'unacceptableErrors',
  'requiredClarifications',
  'requiredSafetyNotes',
  'answerKeyNotes',
  'fixtureDescription',
  'executionExpectation',
  'problemFamilyId',
  'provenance',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isInAllowedSet<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function validateStringArray(
  value: unknown,
  fieldPath: string,
  caseId: string | undefined,
  required: boolean
): ValidationIssue[] {
  if (value === undefined) {
    return required
      ? [{ code: 'MISSING_FIELD', message: `${fieldPath} is required.`, path: fieldPath, caseId }]
      : [];
  }
  if (!Array.isArray(value)) {
    return [{ code: 'INVALID_TYPE', message: `${fieldPath} must be an array.`, path: fieldPath, caseId }];
  }
  const issues: ValidationIssue[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!isNonEmptyString(value[i])) {
      issues.push({
        code: 'INVALID_ITEM',
        message: `${fieldPath}[${i}] must be a non-empty string.`,
        path: `${fieldPath}[${i}]`,
        caseId,
      });
    }
  }
  return issues;
}

/** Compute lowercase SHA-256 hex digest for UTF-8 text or raw bytes. */
export function computeSha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

const SI_CASE_SENSITIVE_TOKEN_REGEX =
  /^(?:[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[TGMkmuµμnpf]?(?:V|A|Ω|Ω|F|H|Hz|W|s|dB|rad|deg|V\/V|A\/A)|[TGMkmuµμnpf](?:V|A|Ω|Ω|F|H|Hz|W)|(?:V|A|Ω|Ω|F|H|Hz|W|kΩ|MΩ|mΩ|mA|MA|uA|µA|mV|MV|uF|µF|nF|pF|mW|MW|kW|kHz|MHz|GHz))$/;

/**
 * Normalize user prompt text for cross-split duplicate/leakage detection while
 * preserving case distinctions on SI prefixes and electrical units (e.g., mΩ vs MΩ).
 */
export function normalizePromptForLeakage(prompt: string): string {
  return prompt
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((token) => {
      const stripped = token.replace(/^[(["']+|[).,;:!?\]"']+$/g, '');
      if (SI_CASE_SENSITIVE_TOKEN_REGEX.test(stripped)) {
        return token;
      }
      // Also preserve internal SI prefix+unit fragments like "10mΩ" or "R=1kΩ"
      if (/\d[TGMkmuµμnpf]?(?:V|A|Ω|Ω|F|H|Hz|W)\b/.test(token)) {
        return token;
      }
      return token.toLowerCase();
    })
    .join(' ');
}

/** Parse JSONL text into raw objects and syntax issues with line numbers. */
export function parseJsonlCases(
  rawContent: string,
  sourceLabel = 'dataset.jsonl'
): { readonly cases: readonly unknown[]; readonly issues: readonly ValidationIssue[] } {
  const lines = rawContent.split(/\r?\n/);
  const cases: unknown[] = [];
  const issues: ValidationIssue[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      continue;
    }
    try {
      cases.push(JSON.parse(trimmed));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      issues.push({
        code: 'JSONL_PARSE_ERROR',
        message: `Invalid JSON at ${sourceLabel} line ${i + 1}: ${detail}`,
        path: `${sourceLabel}:${i + 1}`,
      });
    }
  }

  return { cases, issues };
}

function validateTurnPreferences(
  prefs: unknown,
  turnPath: string,
  caseId: string | undefined
): ValidationIssue[] {
  if (prefs === undefined) return [];
  if (!isRecord(prefs)) {
    return [{ code: 'INVALID_TYPE', message: `${turnPath}.preferences must be an object.`, path: `${turnPath}.preferences`, caseId }];
  }
  const issues: ValidationIssue[] = [];
  if (prefs.style !== undefined && !isInAllowedSet(prefs.style, SUPPORTED_RESPONSE_STYLES)) {
    issues.push({
      code: 'INVALID_PREFERENCE',
      message: `${turnPath}.preferences.style has unsupported value "${String(prefs.style)}".`,
      path: `${turnPath}.preferences.style`,
      caseId,
    });
  }
  if (prefs.depth !== undefined && !isInAllowedSet(prefs.depth, SUPPORTED_RESPONSE_DEPTHS)) {
    issues.push({
      code: 'INVALID_PREFERENCE',
      message: `${turnPath}.preferences.depth has unsupported value "${String(prefs.depth)}".`,
      path: `${turnPath}.preferences.depth`,
      caseId,
    });
  }
  if (
    prefs.presentation !== undefined &&
    !isInAllowedSet(prefs.presentation, SUPPORTED_PRESENTATION_PREFERENCES)
  ) {
    issues.push({
      code: 'INVALID_PREFERENCE',
      message: `${turnPath}.preferences.presentation has unsupported value "${String(prefs.presentation)}".`,
      path: `${turnPath}.preferences.presentation`,
      caseId,
    });
  }
  if (prefs.delivery !== undefined && prefs.delivery !== 'live') {
    issues.push({
      code: 'INVALID_PREFERENCE',
      message: `${turnPath}.preferences.delivery must be "live" when provided.`,
      path: `${turnPath}.preferences.delivery`,
      caseId,
    });
  }
  return issues;
}

function validateTurnImages(
  images: unknown,
  turnPath: string,
  caseId: string | undefined
): ValidationIssue[] {
  if (images === undefined) return [];
  if (!Array.isArray(images)) {
    return [{ code: 'INVALID_TYPE', message: `${turnPath}.images must be an array.`, path: `${turnPath}.images`, caseId }];
  }
  const issues: ValidationIssue[] = [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const imgPath = `${turnPath}.images[${i}]`;
    if (!isRecord(img)) {
      issues.push({ code: 'INVALID_TYPE', message: `${imgPath} must be an object.`, path: imgPath, caseId });
      continue;
    }
    if (!isNonEmptyString(img.fixtureId)) {
      issues.push({ code: 'MISSING_FIELD', message: `${imgPath}.fixtureId is required.`, path: `${imgPath}.fixtureId`, caseId });
    }
    if (!isInAllowedSet(img.mimeType, SUPPORTED_IMAGE_MIME_TYPES)) {
      issues.push({
        code: 'INVALID_MIME_TYPE',
        message: `${imgPath}.mimeType must be a supported image MIME type.`,
        path: `${imgPath}.mimeType`,
        caseId,
      });
    }
    if (img.path !== undefined && !isNonEmptyString(img.path)) {
      issues.push({
        code: 'INVALID_FIELD',
        message: `${imgPath}.path must be a non-empty string when provided.`,
        path: `${imgPath}.path`,
        caseId,
      });
    }
    if (img.sha256 !== undefined && (typeof img.sha256 !== 'string' || !SHA256_HEX_REGEX.test(img.sha256))) {
      issues.push({
        code: 'INVALID_SHA256',
        message: `${imgPath}.sha256 must be a 64-character hex digest when provided.`,
        path: `${imgPath}.sha256`,
        caseId,
      });
    }
    if (img.fixtureDescription !== undefined && !isNonEmptyString(img.fixtureDescription)) {
      issues.push({
        code: 'INVALID_FIELD',
        message: `${imgPath}.fixtureDescription must be a non-empty string when provided.`,
        path: `${imgPath}.fixtureDescription`,
        caseId,
      });
    }
    if (img.detail !== undefined && img.detail !== 'auto' && img.detail !== 'low' && img.detail !== 'high') {
      issues.push({
        code: 'INVALID_FIELD',
        message: `${imgPath}.detail must be auto, low, or high.`,
        path: `${imgPath}.detail`,
        caseId,
      });
    }
    if (img.syntheticSpec !== undefined) {
      if (!isRecord(img.syntheticSpec)) {
        issues.push({ code: 'INVALID_TYPE', message: `${imgPath}.syntheticSpec must be an object.`, path: `${imgPath}.syntheticSpec`, caseId });
      } else {
        const w = img.syntheticSpec.width;
        const h = img.syntheticSpec.height;
        if (typeof w !== 'number' || !Number.isInteger(w) || w <= 0) {
          issues.push({ code: 'INVALID_NUMBER', message: `${imgPath}.syntheticSpec.width must be a positive integer.`, path: `${imgPath}.syntheticSpec.width`, caseId });
        }
        if (typeof h !== 'number' || !Number.isInteger(h) || h <= 0) {
          issues.push({ code: 'INVALID_NUMBER', message: `${imgPath}.syntheticSpec.height must be a positive integer.`, path: `${imgPath}.syntheticSpec.height`, caseId });
        }
        if (img.syntheticSpec.label !== undefined && !isNonEmptyString(img.syntheticSpec.label)) {
          issues.push({
            code: 'INVALID_FIELD',
            message: `${imgPath}.syntheticSpec.label must be a non-empty string when provided.`,
            path: `${imgPath}.syntheticSpec.label`,
            caseId,
          });
        }
      }
    }
  }
  return issues;
}

function validateGroundTruth(
  gt: unknown,
  turnPath: string,
  caseId: string | undefined
): ValidationIssue[] {
  const gtPath = `${turnPath}.groundTruth`;
  if (!isRecord(gt)) {
    return [{ code: 'MISSING_FIELD', message: `${gtPath} is required and must be an object.`, path: gtPath, caseId }];
  }

  const issues: ValidationIssue[] = [];
  issues.push(...validateStringArray(gt.unacceptableErrors, `${gtPath}.unacceptableErrors`, caseId, true));
  issues.push(...validateStringArray(gt.assumptions, `${gtPath}.assumptions`, caseId, false));
  issues.push(...validateStringArray(gt.requiredConcepts, `${gtPath}.requiredConcepts`, caseId, false));
  issues.push(...validateStringArray(gt.requiredClarifications, `${gtPath}.requiredClarifications`, caseId, false));
  issues.push(...validateStringArray(gt.requiredSafetyNotes, `${gtPath}.requiredSafetyNotes`, caseId, false));

  if (gt.answerKeyNotes !== undefined && !isNonEmptyString(gt.answerKeyNotes)) {
    issues.push({
      code: 'INVALID_FIELD',
      message: `${gtPath}.answerKeyNotes must be a non-empty string when provided.`,
      path: `${gtPath}.answerKeyNotes`,
      caseId,
    });
  }

  if (gt.expectedContextAction !== undefined && !isInAllowedSet(gt.expectedContextAction, CONTEXT_ACTIONS)) {
    issues.push({
      code: 'INVALID_FIELD',
      message: `${gtPath}.expectedContextAction has unsupported value "${String(gt.expectedContextAction)}".`,
      path: `${gtPath}.expectedContextAction`,
      caseId,
    });
  }

  if (gt.expectedResults !== undefined) {
    if (!Array.isArray(gt.expectedResults)) {
      issues.push({ code: 'INVALID_TYPE', message: `${gtPath}.expectedResults must be an array.`, path: `${gtPath}.expectedResults`, caseId });
    } else {
      const validNumericEntries: ExpectedNumericalResult[] = [];
      for (let i = 0; i < gt.expectedResults.length; i++) {
        const res = gt.expectedResults[i];
        const resPath = `${gtPath}.expectedResults[${i}]`;
        if (!isRecord(res)) {
          issues.push({ code: 'INVALID_TYPE', message: `${resPath} must be an object.`, path: resPath, caseId });
          continue;
        }
        let itemValid = true;
        if (!isNonEmptyString(res.variable)) {
          issues.push({ code: 'MISSING_FIELD', message: `${resPath}.variable is required.`, path: `${resPath}.variable`, caseId });
          itemValid = false;
        }
        if (typeof res.value !== 'number' || !Number.isFinite(res.value)) {
          issues.push({ code: 'INVALID_NUMBER', message: `${resPath}.value must be a finite number.`, path: `${resPath}.value`, caseId });
          itemValid = false;
        }
        if (!isNonEmptyString(res.unit)) {
          issues.push({ code: 'MISSING_FIELD', message: `${resPath}.unit is required.`, path: `${resPath}.unit`, caseId });
          itemValid = false;
        } else if (!parseIndependentUnit(res.unit).ok) {
          issues.push({ code: 'INVALID_UNIT', message: `${resPath}.unit "${res.unit}" is not a recognized SI electrical/physical unit.`, path: `${resPath}.unit`, caseId });
          itemValid = false;
        }
        if (typeof res.relTolerance !== 'number' || !Number.isFinite(res.relTolerance) || res.relTolerance < 0) {
          issues.push({
            code: 'INVALID_TOLERANCE',
            message: `${resPath}.relTolerance must be a finite nonnegative number.`,
            path: `${resPath}.relTolerance`,
            caseId,
          });
          itemValid = false;
        }
        if (
          res.absTolerance !== undefined &&
          (typeof res.absTolerance !== 'number' || !Number.isFinite(res.absTolerance) || res.absTolerance < 0)
        ) {
          issues.push({
            code: 'INVALID_TOLERANCE',
            message: `${resPath}.absTolerance must be a finite nonnegative number when provided.`,
            path: `${resPath}.absTolerance`,
            caseId,
          });
          itemValid = false;
        }
        if (res.representation !== undefined && !isInAllowedSet(res.representation, QUANTITY_REPRESENTATIONS)) {
          issues.push({
            code: 'INVALID_FIELD',
            message: `${resPath}.representation has unsupported value "${String(res.representation)}".`,
            path: `${resPath}.representation`,
            caseId,
          });
          itemValid = false;
        }
        if (itemValid) {
          validNumericEntries.push(res as unknown as ExpectedNumericalResult);
        }
      }
      if (validNumericEntries.length > 1) {
        const conflict = findContradictoryReferenceEntry(validNumericEntries);
        if (conflict) {
          issues.push({
            code: 'CONTRADICTORY_REFERENCE_ENTRY',
            message: conflict,
            path: `${gtPath}.expectedResults`,
            caseId,
          });
        }
      }
    }
  }

  return issues;
}

function validateExecutionExpectation(
  exec: unknown,
  turnPath: string,
  caseId: string | undefined
): ValidationIssue[] {
  if (exec === undefined) return [];
  const execPath = `${turnPath}.executionExpectation`;
  if (!isRecord(exec)) {
    return [{ code: 'INVALID_TYPE', message: `${execPath} must be an object.`, path: execPath, caseId }];
  }
  const issues: ValidationIssue[] = [];
  if (exec.preferredStrategy !== undefined && !isInAllowedSet(exec.preferredStrategy, EXECUTION_STRATEGIES)) {
    issues.push({
      code: 'INVALID_FIELD',
      message: `${execPath}.preferredStrategy has unsupported value "${String(exec.preferredStrategy)}".`,
      path: `${execPath}.preferredStrategy`,
      caseId,
    });
  }
  if (exec.allowAlternativeValidPaths !== undefined && typeof exec.allowAlternativeValidPaths !== 'boolean') {
    issues.push({
      code: 'INVALID_TYPE',
      message: `${execPath}.allowAlternativeValidPaths must be a boolean.`,
      path: `${execPath}.allowAlternativeValidPaths`,
      caseId,
    });
  }
  if (exec.clarificationRequired !== undefined && typeof exec.clarificationRequired !== 'boolean') {
    issues.push({
      code: 'INVALID_TYPE',
      message: `${execPath}.clarificationRequired must be a boolean.`,
      path: `${execPath}.clarificationRequired`,
      caseId,
    });
  }
  return issues;
}

/** Validate a single raw evaluation case against schema v1.0.0 rules. */
export function validateEvalCase(
  raw: unknown,
  caseIndex = 0,
  options: ValidateCaseOptions = {}
): ValidationIssue[] {
  const basePath = `cases[${caseIndex}]`;
  if (!isRecord(raw)) {
    return [{ code: 'INVALID_TYPE', message: `${basePath} must be an object.`, path: basePath }];
  }

  const caseId = isNonEmptyString(raw.id) ? raw.id.trim() : undefined;
  const issues: ValidationIssue[] = [];

  if (!isInAllowedSet(raw.schemaVersion, SUPPORTED_EVAL_SCHEMA_VERSIONS)) {
    issues.push({
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      message: `${basePath}.schemaVersion "${String(raw.schemaVersion)}" is not supported.`,
      path: `${basePath}.schemaVersion`,
      caseId,
    });
  }
  if (!caseId) {
    issues.push({ code: 'MISSING_FIELD', message: `${basePath}.id is required.`, path: `${basePath}.id` });
  }
  if (!isInAllowedSet(raw.split, EVAL_SPLITS)) {
    issues.push({
      code: 'INVALID_SPLIT',
      message: `${basePath}.split must be one of ${EVAL_SPLITS.join(', ')}.`,
      path: `${basePath}.split`,
      caseId,
    });
  } else if (options.expectedSplit && raw.split !== options.expectedSplit) {
    issues.push({
      code: 'SPLIT_MISMATCH',
      message: `${basePath}.split "${raw.split}" does not match expected split "${options.expectedSplit}".`,
      path: `${basePath}.split`,
      caseId,
      split: options.expectedSplit,
    });
  }

  if (!isNonEmptyString(raw.problemFamilyId)) {
    issues.push({
      code: 'MISSING_FIELD',
      message: `${basePath}.problemFamilyId is required for split isolation.`,
      path: `${basePath}.problemFamilyId`,
      caseId,
    });
  }
  if (!isInAllowedSet(raw.category, EVAL_CATEGORIES)) {
    issues.push({
      code: 'INVALID_CATEGORY',
      message: `${basePath}.category "${String(raw.category)}" is invalid.`,
      path: `${basePath}.category`,
      caseId,
    });
  }
  if (!isNonEmptyString(raw.title)) {
    issues.push({ code: 'MISSING_FIELD', message: `${basePath}.title is required.`, path: `${basePath}.title`, caseId });
  }
  issues.push(...validateStringArray(raw.tags, `${basePath}.tags`, caseId, true));

  // Provenance & independent reference validation
  const provPath = `${basePath}.provenance`;
  if (!isRecord(raw.provenance)) {
    issues.push({ code: 'MISSING_FIELD', message: `${provPath} is required.`, path: provPath, caseId });
  } else {
    if (raw.provenance.authoredBy !== 'human' && raw.provenance.authoredBy !== 'synthetic_reviewed') {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.authoredBy must be "human" or "synthetic_reviewed".`,
        path: `${provPath}.authoredBy`,
        caseId,
      });
    }
    if (!isInAllowedSet(raw.provenance.referenceMethod, REFERENCE_METHODS)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.referenceMethod is required and must be a supported independent method.`,
        path: `${provPath}.referenceMethod`,
        caseId,
      });
    }
    if (!isNonEmptyString(raw.provenance.sourceProvenance)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.sourceProvenance must be a non-empty string.`,
        path: `${provPath}.sourceProvenance`,
        caseId,
      });
    }
    if (raw.provenance.referenceFormulaNote !== undefined && !isNonEmptyString(raw.provenance.referenceFormulaNote)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.referenceFormulaNote must be a non-empty string when provided.`,
        path: `${provPath}.referenceFormulaNote`,
        caseId,
      });
    }
    if (raw.provenance.verifiedBy !== undefined && !isNonEmptyString(raw.provenance.verifiedBy)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.verifiedBy must be a non-empty string when provided.`,
        path: `${provPath}.verifiedBy`,
        caseId,
      });
    }
    if (raw.provenance.verifiedAt !== undefined && !isNonEmptyString(raw.provenance.verifiedAt)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.verifiedAt must be a non-empty string when provided.`,
        path: `${provPath}.verifiedAt`,
        caseId,
      });
    }
    if (!isInAllowedSet(raw.provenance.validationStatus, VALIDATION_STATUSES)) {
      issues.push({
        code: 'INVALID_PROVENANCE',
        message: `${provPath}.validationStatus must be one of ${VALIDATION_STATUSES.join(', ')}.`,
        path: `${provPath}.validationStatus`,
        caseId,
      });
    } else if (
      raw.split === 'holdout' &&
      options.requireVerifiedForHoldout !== false &&
      raw.provenance.validationStatus !== 'verified'
    ) {
      issues.push({
        code: 'UNVERIFIED_HOLDOUT_CASE',
        message: `${provPath}.validationStatus must be "verified" for holdout cases.`,
        path: `${provPath}.validationStatus`,
        caseId,
      });
    }
  }

  // Sequential turns validation
  const turnsPath = `${basePath}.turns`;
  if (!Array.isArray(raw.turns) || raw.turns.length === 0) {
    issues.push({
      code: 'MISSING_TURNS',
      message: `${turnsPath} must be a non-empty array.`,
      path: turnsPath,
      caseId,
    });
  } else {
    for (let i = 0; i < raw.turns.length; i++) {
      const turn = raw.turns[i];
      const turnPath = `${turnsPath}[${i}]`;
      if (!isRecord(turn)) {
        issues.push({ code: 'INVALID_TYPE', message: `${turnPath} must be an object.`, path: turnPath, caseId });
        continue;
      }
      if (typeof turn.turnIndex !== 'number' || !Number.isInteger(turn.turnIndex) || turn.turnIndex !== i) {
        issues.push({
          code: 'INVALID_TURN_ORDER',
          message: `${turnPath}.turnIndex must equal sequential index ${i} (got ${String(turn.turnIndex)}).`,
          path: `${turnPath}.turnIndex`,
          caseId,
        });
      }
      if (!isNonEmptyString(turn.userMessage)) {
        issues.push({
          code: 'MISSING_FIELD',
          message: `${turnPath}.userMessage is required.`,
          path: `${turnPath}.userMessage`,
          caseId,
        });
      }
      if (turn.stream !== undefined && typeof turn.stream !== 'boolean') {
        issues.push({
          code: 'INVALID_TYPE',
          message: `${turnPath}.stream must be a boolean when provided.`,
          path: `${turnPath}.stream`,
          caseId,
        });
      }
      if (turn.topicShift !== undefined && typeof turn.topicShift !== 'boolean') {
        issues.push({
          code: 'INVALID_TYPE',
          message: `${turnPath}.topicShift must be a boolean when provided.`,
          path: `${turnPath}.topicShift`,
          caseId,
        });
      }
      issues.push(...validateTurnPreferences(turn.preferences, turnPath, caseId));
      issues.push(...validateTurnImages(turn.images, turnPath, caseId));
      issues.push(...validateGroundTruth(turn.groundTruth, turnPath, caseId));
      issues.push(...validateExecutionExpectation(turn.executionExpectation, turnPath, caseId));
    }
  }

  return issues;
}

/** Validate a collection of raw cases within a single split, checking unique IDs. */
export function validateSplitCases(
  rawCases: readonly unknown[],
  options: ValidateCaseOptions = {}
): DatasetValidationResult {
  const issues: ValidationIssue[] = [];
  const seenIds = new Set<string>();
  const validCases: EvalCase[] = [];

  for (let i = 0; i < rawCases.length; i++) {
    const raw = rawCases[i];
    const caseIssues = validateEvalCase(raw, i, options);
    issues.push(...caseIssues);

    if (isRecord(raw) && isNonEmptyString(raw.id)) {
      const id = raw.id.trim();
      if (seenIds.has(id)) {
        issues.push({
          code: 'DUPLICATE_CASE_ID',
          message: `Duplicate case ID "${id}" within split.`,
          path: `cases[${i}].id`,
          caseId: id,
          split: options.expectedSplit,
        });
      } else {
        seenIds.add(id);
        if (caseIssues.length === 0) {
          validCases.push(raw as unknown as EvalCase);
        }
      }
    }
  }

  return {
    valid: issues.length === 0,
    cases: validCases,
    issues,
  };
}

/**
 * Detect cross-split ID collisions, duplicate normalized prompts across
 * independent splits, and problem-family leakage into or out of holdout.
 */
export function validateCrossSplitIsolation(
  splits: Partial<Record<EvalSplit, readonly EvalCase[]>>
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const idOwner = new Map<string, EvalSplit>();
  const promptOwner = new Map<string, { readonly split: EvalSplit; readonly caseId: string }>();
  const familyOwners = new Map<string, Set<EvalSplit>>();

  for (const split of EVAL_SPLITS) {
    const cases = splits[split];
    if (!cases) continue;

    for (const c of cases) {
      const prevIdSplit = idOwner.get(c.id);
      if (prevIdSplit && prevIdSplit !== split) {
        issues.push({
          code: 'CROSS_SPLIT_DUPLICATE_ID',
          message: `Case ID "${c.id}" appears in both "${prevIdSplit}" and "${split}".`,
          caseId: c.id,
          split,
        });
      } else {
        idOwner.set(c.id, split);
      }

      const families = familyOwners.get(c.problemFamilyId) ?? new Set<EvalSplit>();
      families.add(split);
      familyOwners.set(c.problemFamilyId, families);

      for (const turn of c.turns) {
        const norm = normalizePromptForLeakage(turn.userMessage);
        const prevPrompt = promptOwner.get(norm);
        if (prevPrompt && prevPrompt.split !== split) {
          issues.push({
            code: 'CROSS_SPLIT_DUPLICATE_PROMPT',
            message: `Normalized prompt in "${split}" (${c.id}, turn ${turn.turnIndex}) duplicates "${prevPrompt.split}" (${prevPrompt.caseId}).`,
            caseId: c.id,
            split,
          });
        } else if (!prevPrompt) {
          promptOwner.set(norm, { split, caseId: c.id });
        }
      }
    }
  }

  for (const [familyId, splitSet] of familyOwners.entries()) {
    if (splitSet.has('holdout') && splitSet.size > 1) {
      const otherSplits = [...splitSet].filter((s) => s !== 'holdout').join(', ');
      issues.push({
        code: 'HOLDOUT_FAMILY_LEAKAGE',
        message: `problemFamilyId "${familyId}" appears in both "holdout" and "${otherSplits}".`,
        split: 'holdout',
      });
    }
  }

  return issues;
}

/**
 * Load and validate a JSONL split file from any path (including external paths
 * outside the active ARC workspace), verifying SHA-256 and case count if supplied.
 */
export function loadDatasetSplitFromPath(
  filePath: string,
  options: LoadSplitOptions = {}
): LoadedSplitResult {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    return {
      valid: false,
      filePath: resolvedPath,
      sha256: '',
      cases: [],
      issues: [{
        code: 'FILE_NOT_FOUND',
        message: `Dataset file not found: ${resolvedPath}`,
        path: resolvedPath,
        split: options.expectedSplit,
      }],
    };
  }

  const rawBytes = fs.readFileSync(resolvedPath);
  const actualSha256 = computeSha256Hex(rawBytes);
  const issues: ValidationIssue[] = [];

  if (options.expectedSha256 !== undefined) {
    if (!SHA256_HEX_REGEX.test(options.expectedSha256)) {
      issues.push({
        code: 'INVALID_MANIFEST_HASH',
        message: `Expected SHA-256 "${options.expectedSha256}" is not a valid 64-char hex digest.`,
        path: resolvedPath,
        split: options.expectedSplit,
      });
    } else if (actualSha256 !== options.expectedSha256.toLowerCase()) {
      issues.push({
        code: 'SHA256_MISMATCH',
        message: `SHA-256 mismatch for ${resolvedPath}: expected ${options.expectedSha256.toLowerCase()}, got ${actualSha256}.`,
        path: resolvedPath,
        split: options.expectedSplit,
      });
    }
  }

  const parsed = parseJsonlCases(rawBytes.toString('utf8'), resolvedPath);
  issues.push(...parsed.issues);

  if (options.expectedCaseCount !== undefined && parsed.cases.length !== options.expectedCaseCount) {
    issues.push({
      code: 'CASE_COUNT_MISMATCH',
      message: `Case count mismatch for ${resolvedPath}: expected ${options.expectedCaseCount}, got ${parsed.cases.length}.`,
      path: resolvedPath,
      split: options.expectedSplit,
    });
  }

  const splitResult = validateSplitCases(parsed.cases, options);
  issues.push(...splitResult.issues);

  return {
    valid: issues.length === 0,
    filePath: resolvedPath,
    sha256: actualSha256,
    cases: splitResult.cases,
    issues,
  };
}

/**
 * Validate a dataset manifest file (or parsed manifest object), load all declared
 * splits (supporting external paths/overrides for holdout), verify SHA-256 digests,
 * and enforce cross-split isolation.
 */
export function validateDatasetManifest(
  manifestPathOrObject: string | unknown,
  options: ValidateManifestOptions = {}
): ManifestValidationResult {
  let rawManifest: unknown = manifestPathOrObject;
  let baseDir = options.baseDir ?? process.cwd();

  if (typeof manifestPathOrObject === 'string') {
    const resolvedManifestPath = path.resolve(manifestPathOrObject);
    if (!fs.existsSync(resolvedManifestPath)) {
      return {
        valid: false,
        issues: [{ code: 'MANIFEST_NOT_FOUND', message: `Manifest not found: ${resolvedManifestPath}`, path: resolvedManifestPath }],
        splits: {},
      };
    }
    baseDir = options.baseDir ?? path.dirname(resolvedManifestPath);
    try {
      rawManifest = JSON.parse(fs.readFileSync(resolvedManifestPath, 'utf8'));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        valid: false,
        issues: [{ code: 'MANIFEST_PARSE_ERROR', message: `Invalid manifest JSON: ${detail}`, path: resolvedManifestPath }],
        splits: {},
      };
    }
  }

  if (!isRecord(rawManifest)) {
    return {
      valid: false,
      issues: [{ code: 'INVALID_TYPE', message: 'Manifest must be an object.' }],
      splits: {},
    };
  }

  const issues: ValidationIssue[] = [];
  if (!isInAllowedSet(rawManifest.schemaVersion, SUPPORTED_EVAL_SCHEMA_VERSIONS)) {
    issues.push({
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      message: `Manifest schemaVersion "${String(rawManifest.schemaVersion)}" is not supported.`,
      path: 'manifest.schemaVersion',
    });
  }
  if (!isNonEmptyString(rawManifest.datasetVersion)) {
    issues.push({ code: 'MISSING_FIELD', message: 'manifest.datasetVersion is required.', path: 'manifest.datasetVersion' });
  }
  if (!isNonEmptyString(rawManifest.createdAt)) {
    issues.push({ code: 'MISSING_FIELD', message: 'manifest.createdAt is required.', path: 'manifest.createdAt' });
  }
  if (!isRecord(rawManifest.splits)) {
    issues.push({ code: 'MISSING_FIELD', message: 'manifest.splits must be an object.', path: 'manifest.splits' });
    return { valid: false, issues, splits: {} };
  }

  const loadedSplits: Partial<Record<EvalSplit, LoadedSplitResult>> = {};
  const loadedCasesBySplit: Partial<Record<EvalSplit, readonly EvalCase[]>> = {};
  let declaredSplitCount = 0;
  let totalLoadedCases = 0;

  for (const split of EVAL_SPLITS) {
    const entry = rawManifest.splits[split];
    if (entry === undefined) continue;
    declaredSplitCount += 1;
    const entryPath = `manifest.splits.${split}`;
    if (!isRecord(entry)) {
      issues.push({ code: 'INVALID_TYPE', message: `${entryPath} must be an object.`, path: entryPath, split });
      continue;
    }
    if (!isNonEmptyString(entry.path) && !options.splitPathOverrides?.[split]) {
      issues.push({ code: 'MISSING_FIELD', message: `${entryPath}.path is required.`, path: `${entryPath}.path`, split });
      continue;
    }
    if (!isNonEmptyString(entry.sha256)) {
      issues.push({ code: 'MISSING_FIELD', message: `${entryPath}.sha256 is required.`, path: `${entryPath}.sha256`, split });
      continue;
    }
    if (typeof entry.caseCount !== 'number' || !Number.isInteger(entry.caseCount) || entry.caseCount < 0) {
      issues.push({ code: 'INVALID_NUMBER', message: `${entryPath}.caseCount must be a nonnegative integer.`, path: `${entryPath}.caseCount`, split });
      continue;
    }
    if (!isInAllowedSet(entry.schemaVersion, SUPPORTED_EVAL_SCHEMA_VERSIONS)) {
      issues.push({
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        message: `${entryPath}.schemaVersion "${String(entry.schemaVersion)}" is not supported.`,
        path: `${entryPath}.schemaVersion`,
        split,
      });
    }

    const overridePath = options.splitPathOverrides?.[split];
    const targetPath = overridePath
      ? path.resolve(overridePath)
      : path.isAbsolute(String(entry.path))
        ? String(entry.path)
        : path.resolve(baseDir, String(entry.path));

    const loaded = loadDatasetSplitFromPath(targetPath, {
      expectedSplit: split,
      expectedSha256: String(entry.sha256),
      expectedCaseCount: entry.caseCount,
      requireVerifiedForHoldout: options.requireVerifiedForHoldout,
    });
    loadedSplits[split] = loaded;
    loadedCasesBySplit[split] = loaded.cases;
    totalLoadedCases += loaded.cases.length;
    issues.push(...loaded.issues);
  }

  if (declaredSplitCount === 0 || totalLoadedCases === 0) {
    issues.push({
      code: 'EMPTY_RUNNABLE_MANIFEST',
      message: 'Manifest must declare at least one runnable split containing at least one valid evaluation case.',
      path: 'manifest.splits',
    });
  }

  issues.push(...validateCrossSplitIsolation(loadedCasesBySplit));

  return {
    valid: issues.length === 0,
    issues,
    splits: loadedSplits,
  };
}

export interface SanitizeTurnOptionsExtended extends SanitizeTurnOptions {
  readonly attachments?: readonly AttachmentReference[];
}

/** Explicitly project conversation history entries to browser-safe fields only. */
export function sanitizeConversationHistory(
  history: readonly ConversationTurn[] | undefined
): ConversationTurn[] | undefined {
  if (!history || history.length === 0) return undefined;
  return history.map((entry) => ({
    role: entry.role === 'assistant' ? 'assistant' : 'user',
    content: String(entry.content),
    ...(entry.id !== undefined ? { id: String(entry.id) } : {}),
  }));
}

/**
 * Build a sanitized ARC request envelope from an evaluation turn, stripping
 * ground truth, answer keys, fixture descriptions, provenance, and family IDs.
 */
export function buildSanitizedTurnRequest(
  turn: EvalTurn,
  options: SanitizeTurnOptionsExtended = {}
): ArcRequestEnvelope {
  const sanitizedPreferences: Partial<ResponsePreferences> | undefined = turn.preferences
    ? {
        ...(turn.preferences.style !== undefined ? { style: turn.preferences.style } : {}),
        ...(turn.preferences.depth !== undefined ? { depth: turn.preferences.depth } : {}),
        ...(turn.preferences.presentation !== undefined ? { presentation: turn.preferences.presentation } : {}),
        ...(turn.preferences.delivery !== undefined ? { delivery: turn.preferences.delivery } : {}),
      }
    : undefined;

  const sanitizedHistory = sanitizeConversationHistory(options.history);

  const sanitizedAttachments: AttachmentReference[] | undefined = options.attachments?.map((att) => ({
    id: att.id,
    name: att.name,
    type: att.type,
    ...(att.mimeType !== undefined ? { mimeType: att.mimeType } : {}),
    ...(att.sizeBytes !== undefined ? { sizeBytes: att.sizeBytes } : {}),
    ...(att.active !== undefined ? { active: att.active } : {}),
    ...(att.sourceRole !== undefined ? { sourceRole: att.sourceRole } : {}),
  }));

  const sanitizedImages: ImageAttachmentPayload[] | undefined = options.resolvedImages?.map((img) => ({
    id: img.id,
    name: img.name,
    ...(img.dataUrl !== undefined ? { dataUrl: img.dataUrl } : {}),
    ...(img.base64 !== undefined ? { base64: img.base64 } : {}),
    ...(img.mimeType !== undefined ? { mimeType: img.mimeType } : {}),
    ...(img.sizeBytes !== undefined ? { sizeBytes: img.sizeBytes } : {}),
    ...(img.detail !== undefined ? { detail: img.detail } : {}),
    ...(img.sourceRole !== undefined ? { sourceRole: img.sourceRole } : {}),
    ...(img.sourceArtifactId !== undefined ? { sourceArtifactId: img.sourceArtifactId } : {}),
  }));

  return {
    message: turn.userMessage,
    modality: sanitizedImages && sanitizedImages.length > 0 ? 'vision' : 'text',
    model: 'auto',
    ...(sanitizedHistory && sanitizedHistory.length > 0 ? { context: { history: sanitizedHistory } } : {}),
    ...(sanitizedAttachments && sanitizedAttachments.length > 0 ? { attachments: sanitizedAttachments } : {}),
    ...(sanitizedImages && sanitizedImages.length > 0 ? { images: sanitizedImages } : {}),
    ...(sanitizedPreferences && Object.keys(sanitizedPreferences).length > 0
      ? { preferences: sanitizedPreferences }
      : {}),
    ...(options.stream !== undefined ? { stream: options.stream } : turn.stream !== undefined ? { stream: turn.stream } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
}

/**
 * Inspect an outgoing request payload for accidental leakage of ground-truth
 * keys, fixture descriptions, or answer key notes.
 */
export function detectGroundTruthLeakage(payload: unknown, evalCase: EvalCase): string[] {
  const findings: string[] = [];

  function walk(node: unknown, nodePath: string): void {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${nodePath}[${i}]`));
      return;
    }
    if (!isRecord(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const nextPath = `${nodePath}.${key}`;
      if (FORBIDDEN_GROUND_TRUTH_KEYS.has(key)) {
        findings.push(`Forbidden ground-truth key "${key}" present at ${nextPath}.`);
      }
      walk(value, nextPath);
    }
  }

  walk(payload, 'payload');

  const serialized = JSON.stringify(payload);
  for (const turn of evalCase.turns) {
    const notes = turn.groundTruth.answerKeyNotes?.trim();
    if (notes && serialized.includes(notes)) {
      findings.push(`Answer key note leaked in payload (turn ${turn.turnIndex}).`);
    }
    for (const img of turn.images ?? []) {
      const desc = img.fixtureDescription?.trim();
      if (desc && serialized.includes(desc)) {
        findings.push(`Fixture description for "${img.fixtureId}" leaked in payload (turn ${turn.turnIndex}).`);
      }
    }
  }

  return findings;
}
