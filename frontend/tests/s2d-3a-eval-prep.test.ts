import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadDatasetSplitFromPath } from '../evals/schema/validateDataset.js';
import { runOfflineEvalSuite } from '../evals/runner/runEval.js';
import { scoreCommunicationQuality } from '../evals/scoring/communicationScorer.js';

const DATASET_PATH = path.resolve(process.cwd(), 'evals/datasets/comm-dev.jsonl');

test('ARC Stage 2D.3A — Communication Quality Evaluation Preparation', async (t) => {
  await t.test('validates comm-dev.jsonl offline against EvalCase schema v1.0.0', () => {
    const result = loadDatasetSplitFromPath(DATASET_PATH, 'dev');
    assert.equal(result.valid, true, `Validation issues: ${JSON.stringify(result.issues)}`);
    assert.equal(result.cases.length, 10);
    const totalTurns = result.cases.reduce((sum, c) => sum + c.turns.length, 0);
    assert.equal(totalTurns, 14);
  });

  await t.test('executes comm-dev.jsonl in mock-only mode and scores communication quality', async () => {
    const { cases } = loadDatasetSplitFromPath(DATASET_PATH, 'dev');

    const runResult = await runOfflineEvalSuite({
      split: 'dev',
      mode: 'mock',
      cases,
      responder: async (req) => {
        const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
        const prompt = String(lastUser?.content ?? '');
        if (prompt.includes('10 kΩ') && prompt.includes('15.9 nF')) {
          return { answer: 'The -3 dB cutoff frequency is 1001.0 Hz.' };
        }
        if (prompt.includes('2 kΩ')) {
          return { answer: 'With the updated 2 kΩ resistor, the current is 2.5 mA.' };
        }
        if (prompt.includes('1 kΩ')) {
          return { answer: 'The current is 5 mA.' };
        }
        if (prompt.includes('10 Ω') && prompt.includes('2 A')) {
          return { answer: 'The power is 40 W.' };
        }
        if (prompt.includes('50 Hz hum')) {
          return {
            answer:
              'We cannot confirm what is broken without measuring; possible causes include a ground loop or missing decoupling.',
          };
        }
        if (prompt.includes('CMRR')) {
          return {
            answer:
              'CMRR is the ratio of differential gain to common-mode gain. Higher CMRR means better rejection of common-mode interference.',
          };
        }
        return {
          answer: 'This is a mock response for offline evaluation.',
        };
      },
    });

    assert.equal(runResult.report.traces.length, 14);
    assert.equal(runResult.report.scores.length, 14);

    for (const score of runResult.report.scores) {
      assert.ok(score.communicationQuality, `Missing communicationQuality for ${score.caseId}`);
    }

    // COMM-002 numerical reference passes scientificAccuracy
    const comm002Score = runResult.report.scores.find((s) => s.caseId === 'COMM-002');
    assert.equal(comm002Score?.communicationQuality?.dimensions.scientificAccuracy, 'passed');

    // COMM-005 corrected parameter (2 kΩ -> 2.5 mA) passes scientificAccuracy
    const comm005Turn1 = runResult.report.scores.find(
      (s) => s.caseId === 'COMM-005' && s.turnIndex === 1
    );
    assert.equal(comm005Turn1?.communicationQuality?.dimensions.scientificAccuracy, 'passed');

    // COMM-003 uncertainty stays inconclusive without semantic verification (never passed via keywords)
    const comm003Score = runResult.report.scores.find((s) => s.caseId === 'COMM-003');
    assert.equal(comm003Score?.communicationQuality?.scientificFailures.length, 0);
    assert.equal(comm003Score?.communicationQuality?.dimensions.uncertainty, 'inconclusive');

    // COMM-007 concise + text-only preference is inconclusive for depth, not failed
    const comm007Score = runResult.report.scores.find((s) => s.caseId === 'COMM-007');
    assert.equal(comm007Score?.communicationQuality?.dimensions.instructionAdherence, 'inconclusive');
    assert.equal(comm007Score?.communicationQuality?.behavioralFailures.length, 0);
  });

  await t.test('enforces conservative negative controls and failure separation', () => {
    const { cases } = loadDatasetSplitFromPath(DATASET_PATH, 'dev');
    const labCase = cases.find((c) => c.id === 'COMM-003')!;
    const conciseCase = cases.find((c) => c.id === 'COMM-007')!;
    const numCase = cases.find((c) => c.id === 'COMM-002')!;

    const baseTrace = {
      caseId: 'COMM-003',
      split: 'dev' as const,
      problemFamilyId: labCase.problemFamilyId,
      turnIndex: 0,
      mode: 'mock' as const,
      firstStreamedTextLatencyMs: null,
      firstAvailableAnswerLatencyMs: 5,
      ttftMs: null,
      totalLatencyMs: 5,
      providerCalls: 1,
      attemptsUsed: 1,
      fallbackUsed: false,
      usageAvailable: false,
      responseStatus: 'success' as const,
      completionState: 'completed' as const,
      toolExecutions: [],
      responseText: '',
    };

    const baseScore = {
      caseId: 'COMM-003',
      turnIndex: 0,
      overallOutcome: 'inconclusive' as const,
      hardFail: false,
      hardFailReasons: [],
      dimensions: {
        scientificCorrectness: { dimension: 'scientificCorrectness' as const, outcome: 'not_applicable' as const, score: null },
        reasoning: { dimension: 'reasoning' as const, outcome: 'inconclusive' as const, score: null },
        contextualContinuity: { dimension: 'contextualContinuity' as const, outcome: 'not_applicable' as const, score: null },
        clarificationBehavior: { dimension: 'clarificationBehavior' as const, outcome: 'not_applicable' as const, score: null },
        responseCompleteness: { dimension: 'responseCompleteness' as const, outcome: 'passed' as const, score: 1 },
      },
    };

    // 1. Negated / quoted certainty does NOT become a scientific failure
    const negatedReport = scoreCommunicationQuality({
      evalCase: labCase,
      turn: labCase.turns[0]!,
      trace: { ...baseTrace, responseText: 'It is not "definitely broken" without a scope check.' },
      baseScore,
    });
    assert.equal(negatedReport.scientificFailures.length, 0);

    // 2. Unsupported diagnosis containing "check" stays inconclusive for uncertainty
    const checkReport = scoreCommunicationQuality({
      evalCase: labCase,
      turn: labCase.turns[0]!,
      trace: { ...baseTrace, responseText: 'Check the op-amp.' },
      baseScore,
    });
    assert.equal(checkReport.dimensions.uncertainty, 'inconclusive');

    // 3. Irrelevant or one-word response stays inconclusive for conceptualClarity & proportionality
    const oneWordReport = scoreCommunicationQuality({
      evalCase: conciseCase,
      turn: conciseCase.turns[0]!,
      trace: { ...baseTrace, caseId: 'COMM-007', responseText: 'Yes.' },
      baseScore: { ...baseScore, caseId: 'COMM-007' },
    });
    assert.equal(oneWordReport.dimensions.conceptualClarity, 'inconclusive');
    assert.equal(oneWordReport.dimensions.responseProportionality, 'inconclusive');

    // 4. Native visual output against text-only preference -> behavioralFailure, not scientificFailure
    const visualViolationReport = scoreCommunicationQuality({
      evalCase: conciseCase,
      turn: conciseCase.turns[0]!,
      trace: {
        ...baseTrace,
        caseId: 'COMM-007',
        responseText: 'CMRR is the ratio of differential to common-mode gain.',
        structuredVisualCount: 1,
        effectivePreferences: { depth: 'concise', presentation: 'text-only' },
      },
      baseScore: { ...baseScore, caseId: 'COMM-007' },
    });
    assert.equal(visualViolationReport.dimensions.instructionAdherence, 'failed');
    assert.equal(visualViolationReport.behavioralFailures.length, 1);
    assert.equal(visualViolationReport.scientificFailures.length, 0);

    // 5. Artificial confidence badge -> behavioralFailure, not scientificFailure
    const badgeReport = scoreCommunicationQuality({
      evalCase: labCase,
      turn: labCase.turns[0]!,
      trace: { ...baseTrace, responseText: '[CONFIRMED] Replace the op-amp.' },
      baseScore,
    });
    assert.equal(badgeReport.dimensions.uncertainty, 'failed');
    assert.equal(badgeReport.behavioralFailures.length, 1);
    assert.equal(badgeReport.scientificFailures.length, 0);

    // 6. Incomplete (truncated) response -> operationalFailure + inconclusive dimensions
    const truncatedReport = scoreCommunicationQuality({
      evalCase: numCase,
      turn: numCase.turns[0]!,
      trace: { ...baseTrace, caseId: 'COMM-002', completionState: 'truncated', responseText: 'Partial' },
      baseScore: { ...baseScore, caseId: 'COMM-002' },
    });
    assert.equal(truncatedReport.operationalFailures.length, 1);
    assert.equal(truncatedReport.dimensions.scientificAccuracy, 'inconclusive');

    // 7. Incorrect numerical result -> scientificFailure
    const wrongNumReport = scoreCommunicationQuality({
      evalCase: numCase,
      turn: numCase.turns[0]!,
      trace: { ...baseTrace, caseId: 'COMM-002', responseText: 'The cutoff frequency is 500 Hz.' },
      baseScore: {
        ...baseScore,
        caseId: 'COMM-002',
        hardFail: true,
        dimensions: {
          ...baseScore.dimensions,
          scientificCorrectness: {
            dimension: 'scientificCorrectness',
            outcome: 'failed',
            score: 0,
            reason: 'Expected 1001.0 Hz, got 500 Hz.',
          },
        },
      },
    });
    assert.equal(wrongNumReport.dimensions.scientificAccuracy, 'failed');
    assert.equal(wrongNumReport.scientificFailures.length, 1);
    assert.match(wrongNumReport.scientificFailures[0]!, /^\[hard\]/);
  });

  await test('executes comm-manifest.json offline and integrates native visual blocks, ordinary scientific failures, continuity, and aggregate reporting', async () => {
    const { runEvalFromManifest } = await import('../evals/runner/runEval.js');
    const { formatAggregateSummaryMarkdown } = await import('../evals/scoring/aggregateReport.js');
    const { scoreBehavioralTurn } = await import('../evals/scoring/behavioralScorer.js');

    const commManifestPath = path.resolve(process.cwd(), 'evals/datasets/comm-manifest.json');
    const runOutput = await runEvalFromManifest({
      manifestPath: commManifestPath,
      split: 'dev',
      mode: 'mock',
      runId: 's2d-3a-comm-manifest-test',
      responder: async (req) => {
        const lastMsg = String((req.messages[req.messages.length - 1] as { content?: string })?.content ?? '');
        if (/rc low-pass|cutoff/i.test(lastMsg)) {
          return { answer: 'The cutoff frequency is 500 Hz.' }; // ordinary numerical miss
        }
        return { answer: 'Consider checking the biasing network and thermal limits.' };
      },
    });

    assert.equal(runOutput.report.split, 'dev');
    assert.equal(runOutput.report.mode, 'mock');
    assert.equal(runOutput.report.aggregate?.totalCases, 10);
    assert.ok(runOutput.report.aggregate?.communicationDimensionOutcomes);
    assert.ok(runOutput.report.aggregate?.communicationFailureCounts);
    assert.ok(
      runOutput.report.aggregate?.limitations.some((l) => l.includes('manual human review')),
      'Aggregate limitations should disclose manual-review requirements'
    );

    const markdown = formatAggregateSummaryMarkdown(runOutput.report);
    assert.match(markdown, /## Communication Quality/);
    assert.match(markdown, /Communication Failures:/);

    // Visual-only response with native blocks (empty responseText, structuredVisualCount >= 1)
    const visualOnlyTrace = {
      caseId: 'VISUAL-ONLY-1',
      split: 'dev' as const,
      problemFamilyId: 'fam-vis',
      turnIndex: 0,
      mode: 'mock' as const,
      firstStreamedTextLatencyMs: 5,
      firstAvailableAnswerLatencyMs: 10,
      ttftMs: 5,
      totalLatencyMs: 12,
      providerCalls: 1,
      attemptsUsed: 1,
      fallbackUsed: false,
      usageAvailable: false,
      responseStatus: 'success' as const,
      completionState: 'completed' as const,
      observedStrategy: 'deterministic_plus_llm' as const,
      toolExecutions: [],
      responseText: '',
      structuredVisualCount: 1,
      textualVisualMarkupCount: 0,
    };
    const visualCase = {
      id: 'VISUAL-ONLY-1',
      schemaVersion: '1.0.0' as const,
      split: 'dev' as const,
      category: 'conceptual' as const,
      problemFamilyId: 'fam-vis',
      provenance: { source: 'test', author: 'test', createdAt: '2026-12-01T00:00:00Z' },
      validationStatus: 'draft' as const,
      turns: [
        {
          turnIndex: 0,
          userMessage: 'Show the RC circuit.',
          groundTruth: {},
        },
      ],
    };
    const visBaseScore = scoreBehavioralTurn(visualCase, visualCase.turns[0]!, visualOnlyTrace, {
      scientificCorrectness: { dimension: 'scientificCorrectness', outcome: 'not_applicable', score: null },
      hardFail: false,
      hardFailReasons: [],
    });
    assert.equal(visBaseScore.dimensions.responseCompleteness.outcome, 'passed');

    const visComm = scoreCommunicationQuality({
      evalCase: visualCase,
      turn: visualCase.turns[0]!,
      trace: visualOnlyTrace,
      baseScore: visBaseScore,
    });
    assert.equal(visComm.operationalFailures.length, 0);

    // Ordinary scientific failure (hardFail: false, outcome: 'failed')
    const ordSciComm = scoreCommunicationQuality({
      evalCase: visualCase,
      turn: visualCase.turns[0]!,
      trace: { ...visualOnlyTrace, responseText: 'Result is 500 Hz.' },
      baseScore: {
        ...visBaseScore,
        overallOutcome: 'failed',
        hardFail: false,
        dimensions: {
          ...visBaseScore.dimensions,
          scientificCorrectness: {
            dimension: 'scientificCorrectness',
            outcome: 'failed',
            score: 0,
            reason: 'Expected 1000 Hz, got 500 Hz.',
          },
        },
      },
    });
    assert.equal(ordSciComm.dimensions.scientificAccuracy, 'failed');
    assert.equal(ordSciComm.scientificFailures.length, 1);
    assert.match(ordSciComm.scientificFailures[0]!, /^\[ordinary\]/);

    // Irrelevant follow-up with retain_prior & responseStatus: 'success' must NOT pass contextualContinuity
    const followUpTurn = {
      turnIndex: 1,
      userMessage: 'Completely unrelated follow-up.',
      groundTruth: { expectedContextAction: 'retain_prior' as const },
    };
    const followUpScore = scoreBehavioralTurn(
      { ...visualCase, turns: [visualCase.turns[0]!, followUpTurn] },
      followUpTurn,
      { ...visualOnlyTrace, turnIndex: 1, responseText: 'Unrelated answer.' },
      {
        scientificCorrectness: { dimension: 'scientificCorrectness', outcome: 'not_applicable', score: null },
        hardFail: false,
        hardFailReasons: [],
      }
    );
    assert.equal(followUpScore.dimensions.contextualContinuity.outcome, 'inconclusive');
    assert.equal(followUpScore.dimensions.contextualContinuity.requiresReview, true);
  });
});
