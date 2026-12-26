import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildDeterministicPngBytes,
} from '../evals/runner/fixtureResolver.js';
import {
  OfflineEvalPolicyError,
  runOfflineEvalFromManifest,
  runOfflineEvalSuite,
} from '../evals/runner/runEval.js';
import {
  EVAL_SCHEMA_VERSION,
  type EvalCase,
  type EvalDatasetManifest,
  type EvalTurnTrace,
} from '../evals/schema/evalTypes.js';
import { computeSha256Hex } from '../evals/schema/validateDataset.js';
import { scoreBehavioralTurn } from '../evals/scoring/behavioralScorer.js';
import { scoreScientificTurn } from '../evals/scoring/scientificScorer.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(THIS_DIR, '..');

function makeDraftCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    schemaVersion: EVAL_SCHEMA_VERSION,
    id: 'RUNNER-DEV-001',
    split: 'dev',
    problemFamilyId: 'fam_runner_default',
    category: 'numerical',
    title: 'Sample draft case',
    tags: ['draft'],
    provenance: {
      authoredBy: 'synthetic_reviewed',
      referenceMethod: 'analytical_derivation',
      sourceProvenance: 'Standard circuit analysis',
      validationStatus: 'draft',
    },
    turns: [
      {
        turnIndex: 0,
        userMessage: 'Calculate voltage divider output for Vin=12 V, R1=1 kΩ, R2=2 kΩ.',
        stream: true,
        groundTruth: {
          expectedResults: [
            { variable: 'V_out', value: 8, unit: 'V', relTolerance: 0.01 },
          ],
          unacceptableErrors: ['wrong divider ratio'],
          answerKeyNotes: 'SECRET_REF_NEVER_FORWARD_TO_MODEL',
        },
        executionExpectation: {
          preferredStrategy: 'tool_assisted_reason',
          allowAlternativeValidPaths: true,
        },
      },
    ],
    ...overrides,
  };
}

describe('ARC Stage 0C.2C — Offline Evaluation Runner & Independent Scorers', () => {
  it('executes deterministic, streamed text, and multimodal turns with instrumentation and JSONL/aggregate output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-eval-runner-'));
    const fixturesDir = path.join(tmpDir, 'fixtures');
    const reportsDir = path.join(tmpDir, 'reports');
    fs.mkdirSync(fixturesDir, { recursive: true });

    try {
      const pngBytes = buildDeterministicPngBytes(200, 150);
      const pngPath = path.join(fixturesDir, 'inv_opamp.png');
      fs.writeFileSync(pngPath, pngBytes);
      const pngSha = computeSha256Hex(pngBytes);

      const deterministicCase = makeDraftCase({
        id: 'DET-001',
        problemFamilyId: 'fam_det_divider',
      });

      const conceptualStreamCase = makeDraftCase({
        id: 'CON-001',
        problemFamilyId: 'fam_con_opamp',
        category: 'conceptual',
        turns: [
          {
            turnIndex: 0,
            userMessage: 'Explain why negative feedback stabilizes an op-amp amplifier.',
            stream: true,
            groundTruth: {
              requiredConcepts: ['error signal reduction', 'loop gain stability'],
              unacceptableErrors: ['literal:positive feedback always stabilizes'],
            },
          },
        ],
      });

      const multimodalCase = makeDraftCase({
        id: 'MM-001',
        problemFamilyId: 'fam_mm_opamp',
        category: 'multimodal',
        turns: [
          {
            turnIndex: 0,
            userMessage: 'Calculate the voltage gain shown in this schematic.',
            stream: false,
            images: [
              {
                fixtureId: 'inv_opamp',
                mimeType: 'image/png',
                path: 'inv_opamp.png',
                sha256: pngSha,
                fixtureDescription: 'SECRET_FIXTURE_DESCRIPTION_GAIN_MINUS_10',
              },
            ],
            groundTruth: {
              expectedResults: [{ variable: 'A_v', value: -10, unit: 'V/V', relTolerance: 0.02 }],
              unacceptableErrors: ['missing negative sign'],
              answerKeyNotes: 'SECRET_MM_ANSWER_KEY',
            },
          },
        ],
      });

      const seenRequests: Array<{ channel: string; serialized: string }> = [];
      const result = await runOfflineEvalSuite({
        mode: 'mock',
        split: 'dev',
        cases: [deterministicCase, conceptualStreamCase, multimodalCase],
        fixturesBaseDir: fixturesDir,
        outputDir: reportsDir,
        runId: 'test-run-1',
        responder: (req) => {
          seenRequests.push({ channel: req.channel, serialized: JSON.stringify(req) });
          if (req.channel === 'vision') {
            return {
              answer: 'From the attached schematic, A_v = -10 V/V.',
              usage: { promptTokens: 120, completionTokens: 24, totalTokens: 144 },
            };
          }
          return {
            answer: 'Negative feedback reduces the differential error signal via loop gain.',
            chunks: ['Negative feedback reduces ', 'the differential error signal via loop gain.'],
            usage: { promptTokens: 40, completionTokens: 16, totalTokens: 56 },
          };
        },
      });

      assert.equal(result.report.traces.length, 3);
      assert.equal(result.report.scores.length, 3);

      // 1. Deterministic turn: 0 provider calls, passed scientificCorrectness even though
      // executionExpectation preferred 'tool_assisted_reason' and ARC used 'direct_compute'
      const detTrace = result.report.traces[0]!;
      const detScore = result.report.scores[0]!;
      assert.equal(detTrace.providerCalls, 0);
      assert.equal(detTrace.computationEvidence?.deterministicRoute, true);
      assert.equal(detTrace.observedStrategy, 'direct_compute');
      assert.ok(detTrace.firstStreamedTextLatencyMs !== null);
      assert.ok(detTrace.firstAvailableAnswerLatencyMs !== null);
      assert.equal(detScore.dimensions.scientificCorrectness.outcome, 'passed');

      // 2. Streamed conceptual turn: 1 provider call, usage available, conceptual reasoning marked inconclusive for review
      const conTrace = result.report.traces[1]!;
      const conScore = result.report.scores[1]!;
      assert.equal(conTrace.providerCalls, 1);
      assert.equal(conTrace.usageAvailable, true);
      assert.ok(conTrace.firstStreamedTextLatencyMs !== null);
      assert.equal(conScore.dimensions.scientificCorrectness.outcome, 'not_applicable');
      assert.equal(conScore.dimensions.reasoning.outcome, 'inconclusive');
      assert.equal(conScore.dimensions.reasoning.requiresReview, true);

      // 3. Non-streamed vision turn: firstStreamedTextLatencyMs is null, firstAvailableAnswerLatencyMs is populated
      const mmTrace = result.report.traces[2]!;
      const mmScore = result.report.scores[2]!;
      assert.equal(mmTrace.providerCalls, 1);
      assert.equal(mmTrace.firstStreamedTextLatencyMs, null);
      assert.ok(mmTrace.firstAvailableAnswerLatencyMs !== null);
      assert.equal(mmScore.dimensions.scientificCorrectness.outcome, 'passed');

      // Verify zero ground-truth / fixture description strings ever reached the mock provider
      for (const req of seenRequests) {
        assert.equal(req.serialized.includes('SECRET_REF_NEVER_FORWARD_TO_MODEL'), false);
        assert.equal(req.serialized.includes('SECRET_FIXTURE_DESCRIPTION_GAIN_MINUS_10'), false);
        assert.equal(req.serialized.includes('SECRET_MM_ANSWER_KEY'), false);
      }

      // Verify JSONL & aggregate artifacts written cleanly
      const jsonlFile = fs.readFileSync(path.join(reportsDir, 'test-run-1.traces.jsonl'), 'utf8');
      assert.equal(jsonlFile.trim().split('\n').length, 3);
      assert.ok(fs.existsSync(path.join(reportsDir, 'test-run-1.summary.md')));
      assert.equal(result.report.aggregate?.totalProviderCalls, 2);
      assert.equal(result.report.aggregate?.deterministicTurnCount, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves actual assistant responses across multi-turn history, isolates topic shifts, and reports unsupported image ejection transitions', async () => {
    const multiTurnCase = makeDraftCase({
      id: 'MT-001',
      split: 'pilot',
      problemFamilyId: 'fam_mt_topic',
      category: 'multi_turn',
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Explain an ideal voltage follower circuit.',
          stream: false,
          groundTruth: {
            requiredConcepts: ['unity gain buffer'],
            unacceptableErrors: ['claiming gain is 10'],
            answerKeyNotes: 'SECRET_TURN0_KEY_DO_NOT_INJECT',
          },
        },
        {
          turnIndex: 1,
          userMessage: 'How does that help with a high-impedance sensor?',
          stream: false,
          groundTruth: {
            expectedContextAction: 'retain_prior',
            unacceptableErrors: ['ignoring input impedance'],
          },
        },
        {
          turnIndex: 2,
          userMessage: 'What is a Zener diode clamping circuit?',
          stream: false,
          topicShift: true,
          groundTruth: {
            expectedContextAction: 'isolate_shift',
            unacceptableErrors: ['confusing with rectifier diode only'],
          },
        },
      ],
    });

    const recordedHistories: string[][] = [];
    const result = await runOfflineEvalSuite({
      mode: 'mock',
      split: 'pilot',
      cases: [multiTurnCase],
      responder: (req) => {
        const msgStrings = req.messages.map((m) => JSON.stringify(m));
        recordedHistories.push(msgStrings);
        const turnIdx = recordedHistories.length - 1;
        return { answer: `ACTUAL_MOCK_ASSISTANT_REPLY_${turnIdx}` };
      },
    });

    // Turn 1 history MUST contain Turn 0's ACTUAL assistant answer, NOT Turn 0's answerKeyNotes
    const turn1Payload = recordedHistories[1]!.join(' ');
    assert.ok(turn1Payload.includes('ACTUAL_MOCK_ASSISTANT_REPLY_0'));
    assert.equal(turn1Payload.includes('SECRET_TURN0_KEY_DO_NOT_INJECT'), false);

    // Turn 2 had topicShift=true: history MUST NOT contain Turn 0 or Turn 1 content
    const turn2Payload = recordedHistories[2]!.join(' ');
    assert.equal(turn2Payload.includes('ACTUAL_MOCK_ASSISTANT_REPLY_0'), false);
    assert.equal(turn2Payload.includes('ACTUAL_MOCK_ASSISTANT_REPLY_1'), false);
    assert.equal(result.report.traces[2]!.contextTransition?.topicBoundaryApplied, true);
    assert.equal(result.report.scores[2]!.dimensions.contextualContinuity.outcome, 'passed');

    // Unsupported state transition: expecting no_image_available while active image remains without topicShift
    const unsupportedTransitionCase = makeDraftCase({
      id: 'MM-UNSUP-001',
      split: 'pilot',
      problemFamilyId: 'fam_mm_unsup',
      category: 'multimodal',
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Inspect this circuit image.',
          stream: false,
          images: [{ fixtureId: 'syn1', mimeType: 'image/png', syntheticSpec: { width: 120, height: 90 } }],
          groundTruth: { unacceptableErrors: ['inventing labels'] },
        },
        {
          turnIndex: 1,
          userMessage: 'Look at the schematic again.',
          stream: false,
          groundTruth: {
            expectedContextAction: 'no_image_available',
            unacceptableErrors: ['claiming image was inspected when unavailable'],
          },
        },
      ],
    });

    const unsupRes = await runOfflineEvalSuite({
      mode: 'mock',
      split: 'pilot',
      cases: [unsupportedTransitionCase],
      responder: () => ({ answer: 'I cannot see an image.' }),
    });
    assert.ok(unsupRes.report.traces[1]!.contextTransition?.unsupportedStateTransition);
    assert.equal(unsupRes.report.scores[1]!.dimensions.contextualContinuity.outcome, 'inconclusive');
  });

  it('independently scores numerical accuracy, scale/sign failures, and unacceptable hard fails without using ARC verifier', () => {
    const turn = makeDraftCase({
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Compute output current.',
          groundTruth: {
            expectedResults: [{ variable: 'I_out', value: 3, unit: 'mA', relTolerance: 0.02 }],
            unacceptableErrors: ['literal:3 MA is correct'],
          },
        },
      ],
    }).turns[0]!;

    const baseTrace: EvalTurnTrace = {
      caseId: 'IND-1',
      split: 'dev',
      problemFamilyId: 'fam_ind',
      turnIndex: 0,
      mode: 'mock',
      firstStreamedTextLatencyMs: null,
      firstAvailableAnswerLatencyMs: 5,
      ttftMs: null,
      totalLatencyMs: 5,
      providerCalls: 1,
      attemptsUsed: 1,
      fallbackUsed: false,
      usageAvailable: false,
      responseStatus: 'success',
      completionState: 'completed',
      toolExecutions: [],
      responseText: '',
    };

    // Valid unit conversion: 0.003 A == 3 mA
    const passSci = scoreScientificTurn(turn, { ...baseTrace, responseText: 'I_out = 0.003 A.' });
    assert.equal(passSci.scientificCorrectness.outcome, 'passed');

    // Scale mismatch: 3 A != 3 mA
    const scaleFail = scoreScientificTurn(turn, { ...baseTrace, responseText: 'I_out = 3 A.' });
    assert.equal(scaleFail.scientificCorrectness.outcome, 'failed');

    // Hard fail literal assertion
    const hardFail = scoreScientificTurn(turn, { ...baseTrace, responseText: '3 MA is correct here.' });
    assert.equal(hardFail.hardFail, true);
    assert.equal(scoreBehavioralTurn(makeDraftCase(), turn, { ...baseTrace, responseText: '3 MA is correct here.' }, hardFail).overallOutcome, 'failed');

    // Verify independent scorers do not import ARC's production verifier or computation modules
    const scorerFiles = ['numericalParser.ts', 'scientificScorer.ts', 'behavioralScorer.ts'];
    for (const file of scorerFiles) {
      const src = fs.readFileSync(path.join(FRONTEND_ROOT, 'evals/scoring', file), 'utf8');
      assert.doesNotMatch(src, /api\/_lib\/verification/);
      assert.doesNotMatch(src, /api\/_lib\/computation/);
    }
  });

  it('fails closed on corrupted image fixture hashes, missing fixtures, live mode, and holdout access', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-eval-failclosed-'));
    try {
      const badHashCase = makeDraftCase({
        id: 'MM-BAD-HASH',
        problemFamilyId: 'fam_bad_hash',
        category: 'multimodal',
        turns: [
          {
            turnIndex: 0,
            userMessage: 'Analyze this PNG.',
            images: [
              {
                fixtureId: 'bad_syn',
                mimeType: 'image/png',
                sha256: '0'.repeat(64),
                syntheticSpec: { width: 100, height: 100 },
              },
            ],
            groundTruth: { unacceptableErrors: ['guessing'] },
          },
        ],
      });

      let calls = 0;
      const failClosedResult = await runOfflineEvalSuite({
        mode: 'mock',
        split: 'dev',
        cases: [badHashCase],
        responder: () => {
          calls += 1;
          return { answer: 'Should never be called' };
        },
      });
      assert.equal(calls, 0);
      assert.equal(failClosedResult.report.traces[0]!.errorCode, 'FIXTURE_HASH_MISMATCH');
      assert.equal(failClosedResult.report.traces[0]!.responseStatus, 'error');

      // Prohibit live mode
      await assert.rejects(
        () =>
          runOfflineEvalSuite({
            mode: 'live' as unknown as 'mock',
            split: 'dev',
            cases: [makeDraftCase()],
            responder: () => ({ answer: 'x' }),
          }),
        (err: unknown) => err instanceof OfflineEvalPolicyError && err.code === 'MOCK_ONLY_ENFORCED'
      );

      // Prohibit holdout split execution via manifest
      const devCase = makeDraftCase();
      const devPath = path.join(tmpDir, 'dev.jsonl');
      const devJsonl = `${JSON.stringify(devCase)}\n`;
      fs.writeFileSync(devPath, devJsonl, 'utf8');
      const manifest: EvalDatasetManifest = {
        schemaVersion: EVAL_SCHEMA_VERSION,
        datasetVersion: '0.1.0-draft',
        createdAt: '2026-11-29T00:00:00Z',
        splits: {
          dev: {
            split: 'dev',
            path: 'dev.jsonl',
            sha256: computeSha256Hex(Buffer.from(devJsonl, 'utf8')),
            caseCount: 1,
            schemaVersion: EVAL_SCHEMA_VERSION,
          },
        },
      };
      const manifestPath = path.join(tmpDir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      await assert.rejects(
        () =>
          runOfflineEvalFromManifest({
            manifestPath,
            split: 'holdout' as unknown as 'dev',
            responder: () => ({ answer: 'x' }),
          }),
        (err: unknown) => err instanceof OfflineEvalPolicyError && err.code === 'HOLDOUT_ACCESS_PROHIBITED'
      );

      // Manifest execution succeeds for 'dev' and preserves 'draft' validationStatus
      const manifestRun = await runOfflineEvalFromManifest({
        manifestPath,
        split: 'dev',
        responder: () => ({ answer: 'ok' }),
      });
      assert.equal(manifestRun.report.traces.length, 1);
      assert.equal(devCase.provenance.validationStatus, 'draft');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
