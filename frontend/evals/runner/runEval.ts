import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeOrchestratedTurn } from '../../api/_lib/orchestration/orchestrator.js';
import { readServerProviderConfig } from '../../api/_lib/providers/config.js';
import type {
  AttachmentReference,
  ConversationTurn,
  EvalCase,
  EvalExecutionMode,
  EvalReproducibilityMetadata,
  EvalRunReport,
  EvalSplit,
  EvalTurnScore,
  EvalTurnTrace,
  ImageAttachmentPayload,
  StoppedEarlyInfo,
} from '../schema/evalTypes.js';
import { EVAL_RUNNER_VERSION, EVAL_SCHEMA_VERSION } from '../schema/evalTypes.js';
import {
  buildSanitizedTurnRequest,
  computeSha256Hex,
  detectGroundTruthLeakage,
  validateDatasetManifest,
  validateSplitCases,
} from '../schema/validateDataset.js';
import {
  buildAggregateReport,
  formatAggregateSummaryMarkdown,
  formatTracesJsonl,
} from '../scoring/aggregateReport.js';
import { scoreBehavioralTurn } from '../scoring/behavioralScorer.js';
import {
  type CommunicationQualityReport,
  scoreCommunicationQuality,
} from '../scoring/communicationScorer.js';
import { scoreScientificTurn } from '../scoring/scientificScorer.js';
import {
  FixtureResolutionError,
  loadFixtureHashesMap,
  resolveEvalImageFixtures,
} from './fixtureResolver.js';
import {
  createInstrumentedLiveHarness,
  createInstrumentedMockHarness,
  summarizeProviderConfigSafe,
  type InstrumentedTurnHandle,
  type MockProviderResponder,
} from './instrumentation.js';
import {
  assertLiveEvaluationAuthorized,
  type LiveStopLatch,
  shouldStopLiveRunOnResponse,
  UpstreamRequestBudget,
} from './livePolicy.js';

export const INITIAL_LIVE_PILOT_PRESET = {
  split: 'pilot' as const,
  caseIds: ['PILOT-001', 'PILOT-004', 'PILOT-005', 'PILOT-007', 'PILOT-009'] as const,
  maxUpstreamRequests: 10,
} as const;

export interface EvalSuiteRunOptions {
  readonly mode?: EvalExecutionMode;
  readonly split: 'dev' | 'pilot';
  readonly datasetVersion?: string;
  readonly manifestSha256?: string;
  readonly splitSha256?: string;
  readonly cases: readonly EvalCase[];
  readonly caseIds?: readonly string[];
  readonly responder?: MockProviderResponder;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliConfirmLive?: boolean;
  readonly maxUpstreamRequests?: number;
  readonly estimatedMaxTokens?: number;
  readonly fetchImpl?: typeof fetch;
  readonly secondaryFailureSimulator?: {
    readonly failFirstAttemptWithStatus?: number;
  };
  readonly visionModels?: string;
  readonly fixturesBaseDir?: string;
  readonly expectedFixtureHashes?: Readonly<Record<string, string>>;
  readonly outputDir?: string;
  readonly runId?: string;
}

export interface OfflineEvalRunOptions {
  readonly mode: 'mock';
  readonly split: 'dev' | 'pilot';
  readonly datasetVersion?: string;
  readonly cases: readonly EvalCase[];
  readonly responder: MockProviderResponder;
  readonly secondaryFailureSimulator?: {
    readonly failFirstAttemptWithStatus?: number;
  };
  readonly visionModels?: string;
  readonly fixturesBaseDir?: string;
  readonly expectedFixtureHashes?: Readonly<Record<string, string>>;
  readonly outputDir?: string;
  readonly runId?: string;
}

export interface OfflineEvalRunOutput {
  readonly report: EvalRunReport;
  readonly tracesJsonl: string;
  readonly summaryMarkdown: string;
}

export class OfflineEvalPolicyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'OfflineEvalPolicyError';
    this.code = code;
  }
}

function buildFailedClosedTrace(params: {
  readonly evalCase: EvalCase;
  readonly turnIndex: number;
  readonly mode: EvalExecutionMode;
  readonly errorCode: string;
  readonly topicBoundaryApplied: boolean;
  readonly unsupportedStateTransition?: string;
  readonly summaryNote?: string;
}): EvalTurnTrace {
  return {
    caseId: params.evalCase.id,
    split: params.evalCase.split,
    problemFamilyId: params.evalCase.problemFamilyId,
    turnIndex: params.turnIndex,
    mode: params.mode,
    firstStreamedTextLatencyMs: null,
    firstAvailableAnswerLatencyMs: null,
    ttftMs: null,
    totalLatencyMs: 0,
    providerCalls: 0,
    attemptsUsed: 0,
    fallbackUsed: false,
    usageAvailable: false,
    responseStatus: 'error',
    completionState: 'unavailable',
    observedStrategy: 'unknown',
    toolExecutions: [],
    computationEvidence: {
      formulaIds: [],
      correctionApplied: false,
      deterministicRoute: false,
      summaryNote: params.summaryNote ?? `Execution blocked fail-closed (${params.errorCode}).`,
    },
    contextTransition: {
      topicBoundaryApplied: params.topicBoundaryApplied,
      ...(params.unsupportedStateTransition
        ? { unsupportedStateTransition: params.unsupportedStateTransition }
        : {}),
    },
    errorCode: params.errorCode,
    responseText: '',
  };
}

function selectTargetCases(
  validatedCases: readonly EvalCase[],
  caseIds: readonly string[] | undefined
): readonly EvalCase[] {
  if (!caseIds || caseIds.length === 0) {
    return validatedCases;
  }
  const byId = new Map(validatedCases.map((c) => [c.id, c]));
  const selected: EvalCase[] = [];
  for (const id of caseIds) {
    const found = byId.get(id);
    if (!found) {
      throw new OfflineEvalPolicyError(
        'CASE_ID_NOT_FOUND',
        `Requested evaluation case ID "${id}" was not found in the validated split.`
      );
    }
    selected.push(found);
  }
  return selected;
}

function persistIncrementalSnapshot(params: {
  readonly outputDir: string | undefined;
  readonly runId: string;
  readonly newTrace?: EvalTurnTrace;
  readonly initFiles?: boolean;
  readonly reportBuilder: () => EvalRunReport;
}): void {
  if (!params.outputDir) return;
  fs.mkdirSync(params.outputDir, { recursive: true });
  const jsonlPath = path.join(params.outputDir, `${params.runId}.traces.jsonl`);
  if (params.initFiles) {
    fs.writeFileSync(jsonlPath, '', 'utf8');
  }
  if (params.newTrace) {
    fs.appendFileSync(jsonlPath, `${JSON.stringify(params.newTrace)}\n`, 'utf8');
  }
  const report = params.reportBuilder();
  fs.writeFileSync(
    path.join(params.outputDir, `${params.runId}.report.json`),
    JSON.stringify(report, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(params.outputDir, `${params.runId}.summary.md`),
    formatAggregateSummaryMarkdown(report),
    'utf8'
  );
}

/**
 * Execute an evaluation suite in mock mode (default) or bounded live mode
 * with dual authorization, pre-dispatch request budgets, incremental persistence,
 * and strict credential/ground-truth isolation.
 */
export async function runEvalSuite(
  options: EvalSuiteRunOptions
): Promise<OfflineEvalRunOutput> {
  const mode: EvalExecutionMode = options.mode ?? 'mock';

  if (options.split !== 'dev' && options.split !== 'pilot') {
    throw new OfflineEvalPolicyError(
      'HOLDOUT_ACCESS_PROHIBITED',
      `Evaluation runner only runs "dev" or "pilot" splits (refused "${String(options.split)}").`
    );
  }

  assertLiveEvaluationAuthorized({
    mode,
    env: options.env ?? {},
    cliConfirmLive: options.cliConfirmLive,
    maxUpstreamRequests: options.maxUpstreamRequests,
    estimatedMaxTokens: options.estimatedMaxTokens,
  });

  if (mode === 'mock' && !options.responder) {
    throw new OfflineEvalPolicyError(
      'MOCK_RESPONDER_REQUIRED',
      'Mock evaluation mode requires a mock responder.'
    );
  }

  if (options.cases.length === 0) {
    throw new OfflineEvalPolicyError(
      'EMPTY_EVAL_CASES',
      'Cannot execute evaluation runner with zero cases.'
    );
  }

  const validation = validateSplitCases(options.cases, {
    expectedSplit: options.split,
  });
  if (!validation.valid) {
    const summary = validation.issues
      .slice(0, 5)
      .map((i) => `${i.code}: ${i.message}`)
      .join(' | ');
    throw new OfflineEvalPolicyError(
      'DATASET_VALIDATION_FAILED',
      `Evaluation dataset validation failed: ${summary}`
    );
  }

  const targetCases = selectTargetCases(validation.cases, options.caseIds);
  const liveBudget =
    mode === 'live' && options.maxUpstreamRequests !== undefined
      ? new UpstreamRequestBudget(options.maxUpstreamRequests)
      : undefined;
  const liveStopLatch: LiveStopLatch = { decision: null };

  const safeEnvSummary =
    mode === 'live'
      ? summarizeProviderConfigSafe(readServerProviderConfig(options.env ?? {}))
      : { textConfigured: true, visionConfigured: true, textModelHint: 'eval-mock-text-model', visionModelCount: 1 };

  const reproducibility: EvalReproducibilityMetadata = {
    evalVersion: EVAL_RUNNER_VERSION,
    schemaVersion: EVAL_SCHEMA_VERSION,
    datasetVersion: options.datasetVersion ?? '0.1.0-draft',
    ...(options.manifestSha256 ? { manifestSha256: options.manifestSha256 } : {}),
    ...(options.splitSha256 ? { splitSha256: options.splitSha256 } : {}),
    ...(options.expectedFixtureHashes ? { fixtureHashes: options.expectedFixtureHashes } : {}),
    ...(options.caseIds && options.caseIds.length > 0 ? { selectedCaseIds: [...options.caseIds] } : {}),
    executionConfig: {
      mode,
      split: options.split,
      maxUpstreamRequests: options.maxUpstreamRequests ?? null,
      ...(options.estimatedMaxTokens !== undefined ? { estimatedMaxTokens: options.estimatedMaxTokens } : {}),
      ...safeEnvSummary,
    },
  };

  const startedAt = new Date().toISOString();
  const runId = options.runId ?? `eval-${options.split}-${mode}-${Date.now()}`;
  const traces: EvalTurnTrace[] = [];
  const scores: EvalTurnScore[] = [];
  const communicationReports: CommunicationQualityReport[] = [];
  let stoppedEarly: StoppedEarlyInfo | undefined;

  const buildReport = (completedAt: string): EvalRunReport => {
    const aggregate = buildAggregateReport({
      split: options.split,
      mode,
      traces,
      scores,
      communicationReports,
      extraLimitations: [
        'Imported cases retain their existing validationStatus; no automatic promotion was performed.',
        ...(options.estimatedMaxTokens !== undefined
          ? [`estimatedMaxTokens (${options.estimatedMaxTokens}) is an advisory post-turn estimate rather than a pre-dispatch token guarantee.`]
          : []),
      ],
    });
    return {
      schemaVersion: EVAL_SCHEMA_VERSION,
      runId,
      datasetVersion: reproducibility.datasetVersion,
      split: options.split,
      mode,
      startedAt,
      completedAt,
      reproducibility,
      ...(stoppedEarly ? { stoppedEarly } : {}),
      traces,
      scores,
      aggregate,
    };
  };

  persistIncrementalSnapshot({
    outputDir: options.outputDir,
    runId,
    initFiles: true,
    reportBuilder: () => buildReport(new Date().toISOString()),
  });

  caseLoop: for (const evalCase of targetCases) {
    let history: ConversationTurn[] = [];
    let activeImages: readonly ImageAttachmentPayload[] = [];
    let activeAttachments: readonly AttachmentReference[] = [];

    for (const turn of evalCase.turns) {
      const scoreAndPushTurn = (targetTrace: EvalTurnTrace): void => {
        const sci = scoreScientificTurn(turn, targetTrace);
        const baseScore = scoreBehavioralTurn(evalCase, turn, targetTrace, sci);
        const communicationQuality = scoreCommunicationQuality({
          evalCase,
          turn,
          trace: targetTrace,
          baseScore,
        });
        communicationReports.push(communicationQuality);
        scores.push({
          ...baseScore,
          communicationQuality,
        });
      };
      if (liveBudget?.isExhausted()) {
        const exhaustedTrace = buildFailedClosedTrace({
          evalCase,
          turnIndex: turn.turnIndex,
          mode,
          errorCode: 'UPSTREAM_BUDGET_EXCEEDED',
          topicBoundaryApplied: turn.topicShift === true,
          summaryNote: `Upstream request budget (${liveBudget.used}/${liveBudget.limit}) exhausted before turn dispatch.`,
        });
        traces.push(exhaustedTrace);
        scoreAndPushTurn(exhaustedTrace);
        stoppedEarly = {
          code: 'UPSTREAM_BUDGET_EXCEEDED',
          reason: `Upstream request budget reached (${liveBudget.used}/${liveBudget.limit}); halted remaining cases.`,
          completedTurns: traces.length,
        };
        persistIncrementalSnapshot({
          outputDir: options.outputDir,
          runId,
          newTrace: exhaustedTrace,
          reportBuilder: () => buildReport(new Date().toISOString()),
        });
        break caseLoop;
      }

      let topicBoundaryApplied = false;
      if (turn.topicShift === true) {
        history = [];
        activeImages = [];
        activeAttachments = [];
        topicBoundaryApplied = true;
      }

      let unsupportedStateTransition: string | undefined;
      if (
        turn.groundTruth.expectedContextAction === 'no_image_available' &&
        activeAttachments.length > 0 &&
        turn.topicShift !== true
      ) {
        unsupportedStateTransition =
          'EvalTurn schema lacks a standalone image-ejection action independent of topicShift; prior image remained active.';
      }

      let turnImagesForRequest: readonly ImageAttachmentPayload[] = [];
      let turnAttachmentsForRequest: readonly AttachmentReference[] = activeAttachments;
      if (turn.images && turn.images.length > 0) {
        try {
          const resolved = resolveEvalImageFixtures(turn.images, {
            ...(options.fixturesBaseDir ? { fixturesBaseDir: options.fixturesBaseDir } : {}),
            ...(options.expectedFixtureHashes ? { expectedFixtureHashes: options.expectedFixtureHashes } : {}),
          });
          turnImagesForRequest = resolved.images;
          activeImages = resolved.images;
          activeAttachments = resolved.attachments;
          turnAttachmentsForRequest = resolved.attachments;
        } catch (err) {
          const code = err instanceof FixtureResolutionError ? err.code : 'FIXTURE_RESOLUTION_FAILED';
          const failedTrace = buildFailedClosedTrace({
            evalCase,
            turnIndex: turn.turnIndex,
            mode,
            errorCode: code,
            topicBoundaryApplied,
            unsupportedStateTransition,
          });
          traces.push(failedTrace);
          scoreAndPushTurn(failedTrace);
          persistIncrementalSnapshot({
            outputDir: options.outputDir,
            runId,
            newTrace: failedTrace,
            reportBuilder: () => buildReport(new Date().toISOString()),
          });
          continue;
        }
      } else if (activeImages.length > 0 && turn.groundTruth.expectedContextAction === 'retain_active_image') {
        turnImagesForRequest = activeImages;
      }

      const sanitizedRequest = buildSanitizedTurnRequest(turn, {
        history,
        attachments: turnAttachmentsForRequest,
        resolvedImages: turnImagesForRequest,
      });

      const leakage = detectGroundTruthLeakage(sanitizedRequest, evalCase);
      if (leakage.length > 0) {
        const leakageTrace = buildFailedClosedTrace({
          evalCase,
          turnIndex: turn.turnIndex,
          mode,
          errorCode: 'GROUND_TRUTH_LEAKAGE_DETECTED',
          topicBoundaryApplied,
          unsupportedStateTransition,
        });
        traces.push(leakageTrace);
        scoreAndPushTurn(leakageTrace);
        persistIncrementalSnapshot({
          outputDir: options.outputDir,
          runId,
          newTrace: leakageTrace,
          reportBuilder: () => buildReport(new Date().toISOString()),
        });
        continue;
      }

      const harness: InstrumentedTurnHandle =
        mode === 'live'
          ? createInstrumentedLiveHarness({
              env: options.env ?? {},
              budget: liveBudget!,
              fetchImpl: options.fetchImpl,
              stopLatch: liveStopLatch,
            })
          : createInstrumentedMockHarness({
              responder: options.responder!,
              secondaryFailureSimulator: options.secondaryFailureSimulator,
              visionModels: options.visionModels,
            });

      const response = await executeOrchestratedTurn(
        sanitizedRequest,
        { gateway: harness.gateway },
        harness.callbacks
      );

      const metrics = harness.finalizeTraceMetrics(response);
      const hitBudgetInsideTurn = harness.budgetExceeded?.() === true;
      const latchedRateLimitStop = harness.rateLimitStop?.() ?? null;
      const observedStrategy = metrics.computationEvidence.deterministicRoute
        ? 'direct_compute'
        : metrics.computationEvidence.formulaIds.length > 0
          ? 'tool_assisted_reason'
          : 'unknown';

      const traceErrorCode = hitBudgetInsideTurn
        ? 'UPSTREAM_BUDGET_EXCEEDED'
        : latchedRateLimitStop
          ? latchedRateLimitStop.code
          : response.error?.code;

      const trace: EvalTurnTrace = {
        caseId: evalCase.id,
        split: evalCase.split,
        problemFamilyId: evalCase.problemFamilyId,
        turnIndex: turn.turnIndex,
        mode,
        firstStreamedTextLatencyMs: metrics.firstStreamedTextLatencyMs,
        firstAvailableAnswerLatencyMs: metrics.firstAvailableAnswerLatencyMs,
        ttftMs: metrics.firstStreamedTextLatencyMs,
        totalLatencyMs: metrics.totalLatencyMs,
        providerCalls: metrics.providerCalls,
        attemptsUsed: metrics.attemptsUsed,
        fallbackUsed: metrics.fallbackUsed,
        usageAvailable: metrics.usageAvailable,
        provider: response.provider,
        modelId: response.modelId,
        ...(metrics.usageAvailable && response.usage ? { usage: response.usage } : {}),
        responseStatus: response.status,
        completionState: response.completionState,
        observedStreamEventTypes: metrics.observedStreamEventTypes,
        observedStrategy,
        toolExecutions: metrics.computationEvidence.formulaIds.map((formulaId) => ({
          toolName: metrics.computationEvidence.deterministicRoute
            ? 'arc_deterministic_computation'
            : 'arc_calculation_verification',
          formulaId,
          outcome: metrics.computationEvidence.verificationOutcome ?? 'unknown',
          verified: metrics.computationEvidence.verificationOutcome === 'passed',
        })),
        computationEvidence: metrics.computationEvidence,
        contextTransition: {
          topicBoundaryApplied,
          ...(unsupportedStateTransition ? { unsupportedStateTransition } : {}),
        },
        ...(traceErrorCode ? { errorCode: traceErrorCode } : {}),
        responseText: response.answer,
        structuredVisualCount: response.blocks?.length ?? 0,
        textualVisualMarkupCount: (response.answer.match(/```(?:arc_visual|mermaid)/gi) ?? []).length,
        ...(turn.preferences ? { effectivePreferences: turn.preferences } : {}),
      };

      traces.push(trace);
      scoreAndPushTurn(trace);

      if (response.status === 'success' && response.answer.trim().length > 0) {
        history.push(
          { role: 'user', content: turn.userMessage },
          { role: 'assistant', content: response.answer }
        );
      }

      if (hitBudgetInsideTurn && !latchedRateLimitStop) {
        stoppedEarly = {
          code: 'UPSTREAM_BUDGET_EXCEEDED',
          reason: `Upstream request budget (${liveBudget?.limit ?? 0}) reached during execution.`,
          completedTurns: traces.length,
        };
      } else if (mode === 'live') {
        const stopDecision = shouldStopLiveRunOnResponse(response, latchedRateLimitStop);
        if (stopDecision) {
          stoppedEarly = {
            code: stopDecision.code,
            reason: stopDecision.reason,
            completedTurns: traces.length,
          };
        } else if (options.estimatedMaxTokens !== undefined) {
          const reportedTotal = traces.reduce(
            (sum, t) =>
              sum +
              (t.usageAvailable
                ? t.usage?.totalTokens ??
                  ((t.usage?.promptTokens ?? 0) + (t.usage?.completionTokens ?? 0))
                : 0),
            0
          );
          if (reportedTotal >= options.estimatedMaxTokens) {
            stoppedEarly = {
              code: 'ESTIMATED_TOKEN_CEILING_EXCEEDED',
              reason: `Reported cumulative tokens (${reportedTotal}) reached advisory ceiling (${options.estimatedMaxTokens}).`,
              completedTurns: traces.length,
            };
          }
        }
      }

      persistIncrementalSnapshot({
        outputDir: options.outputDir,
        runId,
        newTrace: trace,
        reportBuilder: () => buildReport(new Date().toISOString()),
      });

      if (stoppedEarly) {
        break caseLoop;
      }
    }
  }

  const finalReport = buildReport(new Date().toISOString());
  const tracesJsonl = formatTracesJsonl(traces);
  const summaryMarkdown = formatAggregateSummaryMarkdown(finalReport);

  return { report: finalReport, tracesJsonl, summaryMarkdown };
}

/**
 * Strictly mock-only evaluation wrapper retained for Stage 0C.2C offline contracts.
 */
export async function runOfflineEvalSuite(
  options: OfflineEvalRunOptions
): Promise<OfflineEvalRunOutput> {
  if (options.mode !== 'mock') {
    throw new OfflineEvalPolicyError(
      'MOCK_ONLY_ENFORCED',
      `Offline evaluation runner prohibits mode "${String(options.mode)}"; only "mock" is permitted.`
    );
  }
  return runEvalSuite(options);
}

/**
 * Load a dev or pilot split from a local manifest (explicitly blocking holdout)
 * and run it in mock (default) or bounded live mode.
 */
export async function runEvalFromManifest(params: {
  readonly manifestPath: string;
  readonly split: 'dev' | 'pilot';
  readonly mode?: EvalExecutionMode;
  readonly caseIds?: readonly string[];
  readonly responder?: MockProviderResponder;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliConfirmLive?: boolean;
  readonly maxUpstreamRequests?: number;
  readonly estimatedMaxTokens?: number;
  readonly fetchImpl?: typeof fetch;
  readonly fixturesBaseDir?: string;
  readonly outputDir?: string;
  readonly runId?: string;
}): Promise<OfflineEvalRunOutput> {
  if ((params.split as EvalSplit) === 'holdout') {
    throw new OfflineEvalPolicyError(
      'HOLDOUT_ACCESS_PROHIBITED',
      'Evaluation runner prohibits accessing or executing the holdout split.'
    );
  }

  const resolvedManifestPath = path.resolve(params.manifestPath);
  const manifestValidation = validateDatasetManifest(resolvedManifestPath);
  if (!manifestValidation.valid) {
    const msg = manifestValidation.issues
      .slice(0, 5)
      .map((i) => `${i.code}: ${i.message}`)
      .join(' | ');
    throw new OfflineEvalPolicyError('INVALID_MANIFEST', `Manifest validation failed: ${msg}`);
  }

  const loadedSplit = manifestValidation.splits[params.split];
  if (!loadedSplit || loadedSplit.cases.length === 0) {
    throw new OfflineEvalPolicyError(
      'SPLIT_NOT_FOUND',
      `Manifest does not contain runnable cases for split "${params.split}".`
    );
  }

  const rawManifestBytes = fs.readFileSync(resolvedManifestPath);
  const parsedManifest = JSON.parse(rawManifestBytes.toString('utf8')) as {
    datasetVersion?: string;
  };

  const manifestDir = path.dirname(resolvedManifestPath);
  const expectedFixtureHashes = loadFixtureHashesMap(manifestDir);

  return runEvalSuite({
    mode: params.mode ?? 'mock',
    split: params.split,
    datasetVersion: parsedManifest.datasetVersion,
    manifestSha256: computeSha256Hex(rawManifestBytes),
    splitSha256: loadedSplit.sha256,
    cases: loadedSplit.cases,
    caseIds: params.caseIds,
    responder: params.responder,
    env: params.env,
    cliConfirmLive: params.cliConfirmLive,
    maxUpstreamRequests: params.maxUpstreamRequests,
    estimatedMaxTokens: params.estimatedMaxTokens,
    fetchImpl: params.fetchImpl,
    fixturesBaseDir: params.fixturesBaseDir ?? path.join(manifestDir, 'fixtures'),
    ...(expectedFixtureHashes ? { expectedFixtureHashes } : {}),
    outputDir: params.outputDir,
    runId: params.runId,
  });
}

/**
 * Strictly mock-only manifest runner wrapper retained for Stage 0C.2C offline contracts.
 */
export async function runOfflineEvalFromManifest(params: {
  readonly manifestPath: string;
  readonly split: 'dev' | 'pilot';
  readonly responder: MockProviderResponder;
  readonly fixturesBaseDir?: string;
  readonly outputDir?: string;
}): Promise<OfflineEvalRunOutput> {
  return runEvalFromManifest({
    ...params,
    mode: 'mock',
  });
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const isPilotInitial = args.includes('--pilot-initial');
  const isLive = args.includes('--live') || args.includes('--mode=live');
  const cliConfirmLive = args.includes('--confirm-live');

  const splitArg = isPilotInitial
    ? INITIAL_LIVE_PILOT_PRESET.split
    : args.find((a) => a.startsWith('--split='))?.slice('--split='.length) ?? 'dev';

  if (splitArg === 'holdout') {
    throw new OfflineEvalPolicyError(
      'HOLDOUT_ACCESS_PROHIBITED',
      '--split=holdout is prohibited in the evaluation runner.'
    );
  }
  if (splitArg !== 'dev' && splitArg !== 'pilot') {
    throw new OfflineEvalPolicyError(
      'INVALID_SPLIT',
      `Unsupported --split value "${splitArg}". Use dev or pilot.`
    );
  }

  const casesArg = args.find((a) => a.startsWith('--cases='))?.slice('--cases='.length);
  const caseIds = isPilotInitial
    ? INITIAL_LIVE_PILOT_PRESET.caseIds
    : casesArg
      ? casesArg
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

  const maxReqArg = args.find((a) => a.startsWith('--max-requests='))?.slice('--max-requests='.length);
  const maxUpstreamRequests =
    maxReqArg !== undefined
      ? Number(maxReqArg)
      : isPilotInitial
        ? INITIAL_LIVE_PILOT_PRESET.maxUpstreamRequests
        : undefined;

  const maxTokArg = args.find((a) => a.startsWith('--max-tokens-est='))?.slice('--max-tokens-est='.length);
  const estimatedMaxTokens = maxTokArg !== undefined ? Number(maxTokArg) : undefined;
  const outputDir = args.find((a) => a.startsWith('--output-dir='))?.slice('--output-dir='.length);

  const defaultManifest = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../datasets/manifest.json'
  );
  const manifestPath =
    args.find((a) => a.startsWith('--manifest='))?.slice('--manifest='.length) ?? defaultManifest;

  if (!fs.existsSync(manifestPath)) {
    throw new OfflineEvalPolicyError(
      'MANIFEST_NOT_FOUND',
      `No dataset manifest found at ${manifestPath}.`
    );
  }

  const result = await runEvalFromManifest({
    manifestPath,
    split: splitArg,
    mode: isLive ? 'live' : 'mock',
    caseIds,
    env: process.env,
    cliConfirmLive,
    maxUpstreamRequests,
    estimatedMaxTokens,
    outputDir,
    ...(!isLive
      ? {
          responder: () => ({
            answer: 'Synthetic mock CLI response.',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
          }),
        }
      : {}),
  });
  process.stdout.write(result.summaryMarkdown);
}

const isMainEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  runCli().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
