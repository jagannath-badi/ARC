import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EVAL_OUTCOMES,
  EVAL_SCHEMA_VERSION,
  type EvalCase,
  type EvalDatasetManifest,
  type EvalSplit,
  type EvalTurnScore,
  type EvalTurnTrace,
} from '../evals/schema/evalTypes.js';
import {
  buildSanitizedTurnRequest,
  computeSha256Hex,
  detectGroundTruthLeakage,
  loadDatasetSplitFromPath,
  normalizePromptForLeakage,
  validateCrossSplitIsolation,
  validateDatasetManifest,
  validateEvalCase,
  validateSplitCases,
} from '../evals/schema/validateDataset.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(THIS_DIR, '..');

function makeCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    schemaVersion: EVAL_SCHEMA_VERSION,
    id: 'NUM-DEV-001',
    split: 'dev',
    problemFamilyId: 'voltage_divider_unloaded',
    category: 'numerical',
    title: 'Unloaded voltage divider output',
    tags: ['voltage_divider', 'dc'],
    provenance: {
      authoredBy: 'human',
      referenceMethod: 'analytical_derivation',
      sourceProvenance: 'Boylestad, Introductory Circuit Analysis 13e, Ch. 5',
      validationStatus: 'verified',
      referenceFormulaNote: 'V_out = Vin * R2 / (R1 + R2)',
    },
    turns: [
      {
        turnIndex: 0,
        userMessage: 'Find V_out for an unloaded divider with Vin = 12 V, R1 = 1 kΩ, R2 = 2 kΩ.',
        preferences: { style: 'natural', depth: 'auto', presentation: 'auto' },
        stream: true,
        groundTruth: {
          expectedResults: [
            {
              variable: 'V_out',
              value: 8,
              unit: 'V',
              relTolerance: 0.01,
              absTolerance: 0.01,
              representation: 'dc_or_instantaneous',
            },
          ],
          assumptions: ['Unloaded output terminal (no load resistor R_L)'],
          requiredConcepts: ['series voltage division'],
          unacceptableErrors: ['treating R1/(R1+R2) as V_out', 'wrong unit prefix'],
          answerKeyNotes: 'SECRET_ANSWER_KEY_8V',
        },
        executionExpectation: {
          preferredStrategy: 'direct_compute',
          allowAlternativeValidPaths: true,
        },
      },
    ],
    ...overrides,
  };
}

describe('ARC Stage 0C.2A — Evaluation Contracts & Dataset Validator', () => {
  it('validates schema v1.0.0 cases across categories, provenance, and separated execution expectations', () => {
    const devCase = makeCase();
    const labCase = makeCase({
      id: 'LAB-DEV-001',
      problemFamilyId: 'mains_bench_safety',
      category: 'laboratory',
      title: 'Oscilloscope ground clip on mains-referenced node',
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Can I clip my bench oscilloscope ground lead directly to a live AC rectifier node?',
          preferences: { style: 'engineer', depth: 'detailed', presentation: 'text-only' },
          groundTruth: {
            requiredConcepts: ['earth-ground reference', 'short-circuit fault path'],
            requiredSafetyNotes: ['Do not connect earth-referenced probe ground to mains live nodes; use isolation or differential probe.'],
            unacceptableErrors: ['confirming direct earth-ground clip on mains is safe'],
          },
          // Execution expectation omitted intentionally: valid answer must not depend on one strategy.
        },
      ],
    });

    const result = validateSplitCases([devCase, labCase], { expectedSplit: 'dev' });
    assert.equal(result.valid, true, JSON.stringify(result.issues));
    assert.equal(result.cases.length, 2);
  });

  it('rejects invalid versions, non-finite numbers, negative tolerances, bad turn ordering, and incomplete provenance', () => {
    const badCase = {
      ...makeCase({ id: 'BAD-001', split: 'holdout' }),
      schemaVersion: '9.9.9',
      problemFamilyId: '',
      provenance: {
        authoredBy: 'human',
        referenceMethod: 'unknown_method',
        sourceProvenance: '',
        validationStatus: 'draft', // also invalid for holdout
      },
      turns: [
        {
          turnIndex: 1, // must be 0
          userMessage: 'Calculate V_out.',
          preferences: { style: 'nonexistent_style' },
          groundTruth: {
            expectedResults: [
              { variable: 'V_out', value: Number.NaN, unit: 'V', relTolerance: -0.05, absTolerance: -1 },
            ],
            unacceptableErrors: [],
          },
        },
      ],
    };

    const issues = validateEvalCase(badCase, 0, { expectedSplit: 'holdout' });
    const codes = new Set(issues.map((i) => i.code));
    assert.ok(codes.has('UNSUPPORTED_SCHEMA_VERSION'));
    assert.ok(codes.has('MISSING_FIELD')); // empty problemFamilyId
    assert.ok(codes.has('INVALID_PROVENANCE'));
    assert.ok(codes.has('INVALID_TURN_ORDER'));
    assert.ok(codes.has('INVALID_PREFERENCE'));
    assert.ok(codes.has('INVALID_NUMBER'));
    assert.ok(codes.has('INVALID_TOLERANCE'));

    // Also verify holdout rejects 'draft' validationStatus even when other provenance fields are valid.
    const draftHoldout = makeCase({
      id: 'HOLD-DRAFT-1',
      split: 'holdout',
      provenance: {
        authoredBy: 'synthetic_reviewed',
        referenceMethod: 'independent_script',
        sourceProvenance: 'Independent Node/Python derivation',
        validationStatus: 'draft',
      },
    });
    const holdoutIssues = validateEvalCase(draftHoldout, 0, { expectedSplit: 'holdout' });
    assert.ok(holdoutIssues.some((i) => i.code === 'UNVERIFIED_HOLDOUT_CASE'));
  });

  it('detects duplicate IDs, duplicate normalized prompts, and holdout problem-family leakage across splits', () => {
    const devCase = makeCase({
      id: 'DEV-001',
      split: 'dev',
      problemFamilyId: 'rc_lowpass_cutoff',
      turns: [
        {
          turnIndex: 0,
          userMessage: 'What is the cutoff frequency of R = 1 kΩ and C = 100 nF?',
          groundTruth: { unacceptableErrors: ['wrong 2*pi factor'] },
        },
      ],
    });

    const pilotDuplicatePrompt = makeCase({
      id: 'PILOT-001',
      split: 'pilot',
      problemFamilyId: 'rc_lowpass_pilot_distinct',
      turns: [
        {
          turnIndex: 0,
          userMessage: '  what is   the cutoff frequency of R = 1 kΩ and C = 100 nF? ',
          groundTruth: { unacceptableErrors: ['wrong 2*pi factor'] },
        },
      ],
    });

    const holdoutLeakyFamily = makeCase({
      id: 'HOLD-001',
      split: 'holdout',
      problemFamilyId: 'rc_lowpass_cutoff', // leaks dev family into holdout
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Compute the -3 dB corner frequency for a 2.2 kΩ resistor and 47 nF capacitor.',
          groundTruth: { unacceptableErrors: ['omitting 2*pi'] },
        },
      ],
    });

    assert.equal(
      normalizePromptForLeakage(devCase.turns[0]!.userMessage),
      normalizePromptForLeakage(pilotDuplicatePrompt.turns[0]!.userMessage)
    );

    const splitDup = validateSplitCases([devCase, { ...devCase }]);
    assert.equal(splitDup.valid, false);
    assert.ok(splitDup.issues.some((i) => i.code === 'DUPLICATE_CASE_ID'));

    const crossIssues = validateCrossSplitIsolation({
      dev: [devCase],
      pilot: [pilotDuplicatePrompt],
      holdout: [holdoutLeakyFamily],
    });
    const crossCodes = new Set(crossIssues.map((i) => i.code));
    assert.ok(crossCodes.has('CROSS_SPLIT_DUPLICATE_PROMPT'));
    assert.ok(crossCodes.has('HOLDOUT_FAMILY_LEAKAGE'));
  });

  it('validates SHA-256 digests and loads held-out datasets from outside the active ARC workspace', () => {
    const workspaceTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-eval-ws-'));
    const externalHoldoutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-eval-holdout-ext-'));

    try {
      const devCase = makeCase({ id: 'DEV-EXT-1', split: 'dev', problemFamilyId: 'fam_dev_1' });
      const holdoutCase = makeCase({
        id: 'HOLD-EXT-1',
        split: 'holdout',
        problemFamilyId: 'fam_holdout_1',
        turns: [
          {
            turnIndex: 0,
            userMessage: 'Calculate parallel resistance of 10 kΩ and 10 kΩ.',
            groundTruth: {
              expectedResults: [{ variable: 'R_eq', value: 5, unit: 'kΩ', relTolerance: 0.01 }],
              unacceptableErrors: ['adding series resistance (20 kΩ)'],
            },
          },
        ],
      });

      const devJsonl = `${JSON.stringify(devCase)}\n`;
      const holdoutJsonl = `${JSON.stringify(holdoutCase)}\n`;

      const devPath = path.join(workspaceTemp, 'dev.jsonl');
      const holdoutPath = path.join(externalHoldoutDir, 'holdout.jsonl');
      fs.writeFileSync(devPath, devJsonl, 'utf8');
      fs.writeFileSync(holdoutPath, holdoutJsonl, 'utf8');

      const manifest: EvalDatasetManifest = {
        schemaVersion: EVAL_SCHEMA_VERSION,
        datasetVersion: '0.1.0-test',
        createdAt: '2026-11-29T00:00:00Z',
        splits: {
          dev: {
            split: 'dev',
            path: 'dev.jsonl',
            sha256: computeSha256Hex(Buffer.from(devJsonl, 'utf8')),
            caseCount: 1,
            schemaVersion: EVAL_SCHEMA_VERSION,
          },
          holdout: {
            split: 'holdout',
            path: holdoutPath, // External absolute path outside workspaceTemp
            sha256: computeSha256Hex(Buffer.from(holdoutJsonl, 'utf8')),
            caseCount: 1,
            schemaVersion: EVAL_SCHEMA_VERSION,
            external: true,
          },
        },
      };

      const manifestPath = path.join(workspaceTemp, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      const validResult = validateDatasetManifest(manifestPath);
      assert.equal(validResult.valid, true, JSON.stringify(validResult.issues));
      assert.equal(validResult.splits.holdout?.cases.length, 1);
      assert.equal(validResult.splits.holdout?.filePath, path.resolve(holdoutPath));

      // Tamper with external holdout file and verify SHA-256 mismatch is caught.
      fs.writeFileSync(holdoutPath, `${JSON.stringify(holdoutCase)}\n# tampered`, 'utf8');
      const tamperedResult = loadDatasetSplitFromPath(holdoutPath, {
        expectedSplit: 'holdout' satisfies EvalSplit,
        expectedSha256: manifest.splits.holdout!.sha256,
      });
      assert.equal(tamperedResult.valid, false);
      assert.ok(tamperedResult.issues.some((i) => i.code === 'SHA256_MISMATCH'));
    } finally {
      fs.rmSync(workspaceTemp, { recursive: true, force: true });
      fs.rmSync(externalHoldoutDir, { recursive: true, force: true });
    }
  });

  it('sanitizes outgoing model request payloads and blocks ground-truth or fixture-description leakage', () => {
    const multimodalCase = makeCase({
      id: 'MM-DEV-001',
      problemFamilyId: 'opamp_inverting_schematic',
      category: 'multimodal',
      turns: [
        {
          turnIndex: 0,
          userMessage: 'What is the closed-loop gain of the circuit in this schematic?',
          preferences: { style: 'natural', depth: 'concise', presentation: 'text-only' },
          images: [
            {
              fixtureId: 'inv_opamp_1',
              mimeType: 'image/png',
              detail: 'high',
              fixtureDescription: 'FIXTURE_DESC_RF_100K_RIN_10K',
              syntheticSpec: { width: 200, height: 150, label: 'Rf=100k, Rin=10k' },
            },
          ],
          groundTruth: {
            expectedResults: [{ variable: 'A_v', value: -10, unit: 'V/V', relTolerance: 0.02 }],
            unacceptableErrors: ['missing inverting minus sign'],
            answerKeyNotes: 'SECRET_GAIN_MINUS_10',
          },
        },
      ],
    });

    const turn = multimodalCase.turns[0]!;
    const sanitized = buildSanitizedTurnRequest(turn, {
      resolvedImages: [
        {
          id: 'img-1',
          name: 'schematic.png',
          mimeType: 'image/png',
          base64: 'AAAA',
          detail: 'high',
          sourceRole: 'uploaded_image',
        },
      ],
      stream: false,
    });

    assert.equal(sanitized.modality, 'vision');
    assert.equal(sanitized.model, 'auto');
    assert.deepEqual(detectGroundTruthLeakage(sanitized, multimodalCase), []);

    // Confirm leakage detector catches accidental inclusion of ground truth or fixture descriptions.
    const leakyPayload = {
      ...sanitized,
      groundTruth: turn.groundTruth,
      extraText: 'FIXTURE_DESC_RF_100K_RIN_10K',
    };
    const leakage = detectGroundTruthLeakage(leakyPayload, multimodalCase);
    assert.ok(leakage.length >= 2);
  });

  it('supports all four evaluation outcomes and stays decoupled from production verification/computation', () => {
    assert.deepEqual([...EVAL_OUTCOMES], ['passed', 'failed', 'inconclusive', 'not_applicable']);

    const sampleTrace: EvalTurnTrace = {
      caseId: 'NUM-DEV-001',
      split: 'dev',
      problemFamilyId: 'voltage_divider_unloaded',
      turnIndex: 0,
      mode: 'mock',
      firstStreamedTextLatencyMs: 18,
      firstAvailableAnswerLatencyMs: 18,
      ttftMs: 18,
      totalLatencyMs: 42,
      providerCalls: 1,
      attemptsUsed: 1,
      fallbackUsed: false,
      usageAvailable: false,
      responseStatus: 'success',
      completionState: 'completed',
      observedStreamEventTypes: ['progress', 'chunk', 'done'],
      observedStrategy: 'tool_assisted_reason',
      toolExecutions: [{ toolName: 'engineering_compute', formulaId: 'elec_voltage_divider_unloaded', outcome: 'success', verified: true }],
      responseText: 'V_out = 8 V.',
    };

    const sampleScore: EvalTurnScore = {
      caseId: sampleTrace.caseId,
      turnIndex: 0,
      overallOutcome: 'passed',
      hardFail: false,
      hardFailReasons: [],
      dimensions: {
        scientificCorrectness: { dimension: 'scientificCorrectness', outcome: 'passed', score: 1 },
        reasoning: { dimension: 'reasoning', outcome: 'passed', score: 1 },
        contextualContinuity: { dimension: 'contextualContinuity', outcome: 'not_applicable', score: null },
        clarificationBehavior: { dimension: 'clarificationBehavior', outcome: 'not_applicable', score: null },
        responseCompleteness: { dimension: 'responseCompleteness', outcome: 'inconclusive', score: null, reason: 'No prose rubric check run' },
      },
    };
    assert.equal(sampleScore.overallOutcome, 'passed');

    const evalTypesSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'evals/schema/evalTypes.ts'), 'utf8');
    const validatorSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'evals/schema/validateDataset.ts'), 'utf8');
    for (const src of [evalTypesSrc, validatorSrc]) {
      assert.doesNotMatch(src, /api\/_lib\/verification/);
      assert.doesNotMatch(src, /api\/_lib\/computation/);
      assert.doesNotMatch(src, /api\/_lib\/orchestration/);
    }
  });

  it('enforces Stage 0C.2C validator hardenings: SI case preservation, booleans, integer image dims, contradictory refs, empty manifests, and history projection', () => {
    // 1. Preserve SI case distinctions (mΩ vs MΩ) while normalizing whitespace/prose case
    assert.notEqual(
      normalizePromptForLeakage('Measure current through 10 mΩ shunt.'),
      normalizePromptForLeakage('Measure current through 10 MΩ shunt.')
    );
    assert.equal(
      normalizePromptForLeakage('Measure   Current through 10 mΩ shunt.'),
      normalizePromptForLeakage('measure current through 10 mΩ shunt.')
    );

    // 2. Reject non-boolean stream/topicShift, fractional image dims, empty authoring notes, and contradictory refs
    const hardenedBadCase = {
      ...makeCase({ id: 'HARDEN-BAD-1' }),
      provenance: {
        authoredBy: 'human',
        referenceMethod: 'analytical_derivation',
        sourceProvenance: 'Verified calculation',
        validationStatus: 'draft',
        referenceFormulaNote: '   ',
      },
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Find V_out.',
          stream: 'yes',
          topicShift: 1,
          images: [
            {
              fixtureId: 'bad_img',
              mimeType: 'image/png',
              sha256: 'not-a-sha',
              fixtureDescription: '',
              syntheticSpec: { width: 100.5, height: 150, label: '  ' },
            },
          ],
          groundTruth: {
            answerKeyNotes: '',
            expectedResults: [
              { variable: 'V_out', value: 8, unit: 'V', relTolerance: 0.01 },
              { variable: 'V_out', value: 4, unit: 'V', relTolerance: 0.01 },
            ],
            unacceptableErrors: ['wrong divider ratio'],
          },
        },
      ],
    };

    const issues = validateEvalCase(hardenedBadCase, 0, { expectedSplit: 'dev' });
    const codes = new Set(issues.map((i) => i.code));
    assert.ok(codes.has('INVALID_TYPE'));
    assert.ok(codes.has('INVALID_PROVENANCE'));
    assert.ok(codes.has('INVALID_SHA256'));
    assert.ok(codes.has('INVALID_NUMBER'));
    assert.ok(codes.has('INVALID_FIELD'));
    assert.ok(codes.has('CONTRADICTORY_REFERENCE_ENTRY'));

    // 3. Reject empty runnable manifest
    const emptyManifestResult = validateDatasetManifest({
      schemaVersion: EVAL_SCHEMA_VERSION,
      datasetVersion: '0.0.0',
      createdAt: '2026-11-29T00:00:00Z',
      splits: {},
    });
    assert.equal(emptyManifestResult.valid, false);
    assert.ok(emptyManifestResult.issues.some((i) => i.code === 'EMPTY_RUNNABLE_MANIFEST'));

    // 4. Sanitize history via explicit field selection (strips extra injected fields)
    const dirtyHistoryTurn = {
      role: 'assistant' as const,
      content: 'Prior answer.',
      id: 'h-1',
      groundTruth: { secret: true },
      answerKeyNotes: 'SHOULD_BE_STRIPPED',
    };
    const sanitizedReq = buildSanitizedTurnRequest(makeCase().turns[0]!, {
      history: [dirtyHistoryTurn],
    });
    const serialized = JSON.stringify(sanitizedReq);
    assert.equal(serialized.includes('SHOULD_BE_STRIPPED'), false);
    assert.equal(serialized.includes('groundTruth'), false);
    assert.deepEqual(sanitizedReq.context?.history, [
      { role: 'assistant', content: 'Prior answer.', id: 'h-1' },
    ]);
  });
});
