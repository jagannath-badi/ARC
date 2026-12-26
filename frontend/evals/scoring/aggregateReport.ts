import type {
  EvalDimension,
  EvalExecutionMode,
  EvalOutcome,
  EvalRunAggregate,
  EvalRunReport,
  EvalSplit,
  EvalTurnScore,
  EvalTurnTrace,
} from '../schema/evalTypes.js';
import { EVAL_DIMENSIONS, EVAL_OUTCOMES } from '../schema/evalTypes.js';
import type {
  CommunicationQualityDimension,
  CommunicationQualityReport,
} from './communicationScorer.js';

const COMMUNICATION_DIMENSIONS: readonly CommunicationQualityDimension[] = [
  'scientificAccuracy',
  'instructionAdherence',
  'contextualContinuity',
  'conceptualClarity',
  'responseProportionality',
  'uncertainty',
];

function createEmptyOutcomeCounter(): Record<EvalOutcome, number> {
  return {
    passed: 0,
    failed: 0,
    inconclusive: 0,
    not_applicable: 0,
  };
}

export function buildAggregateReport(params: {
  readonly split: EvalSplit;
  readonly mode?: EvalExecutionMode;
  readonly traces: readonly EvalTurnTrace[];
  readonly scores: readonly EvalTurnScore[];
  readonly communicationReports?: readonly CommunicationQualityReport[];
  readonly extraLimitations?: readonly string[];
}): EvalRunAggregate {
  const { split, traces, scores } = params;
  const mode: EvalExecutionMode = params.mode ?? 'mock';
  const uniqueCaseIds = new Set(traces.map((t) => t.caseId));
  const outcomeCounts = createEmptyOutcomeCounter();
  const dimensionOutcomes: Record<EvalDimension, Record<EvalOutcome, number>> = {
    scientificCorrectness: createEmptyOutcomeCounter(),
    reasoning: createEmptyOutcomeCounter(),
    contextualContinuity: createEmptyOutcomeCounter(),
    clarificationBehavior: createEmptyOutcomeCounter(),
    responseCompleteness: createEmptyOutcomeCounter(),
  };

  let hardFailCount = 0;
  for (const score of scores) {
    outcomeCounts[score.overallOutcome] += 1;
    if (score.hardFail) hardFailCount += 1;
    for (const dim of EVAL_DIMENSIONS) {
      const outcome = score.dimensions[dim].outcome;
      dimensionOutcomes[dim][outcome] += 1;
    }
  }

  let totalProviderCalls = 0;
  let fallbackTurnCount = 0;
  let usageAvailableCount = 0;
  let reportedTokensSum = 0;
  let hasReportedTokenSum = false;
  let deterministicTurnCount = 0;
  let totalLatencySum = 0;
  let maxTotalMs = 0;

  const streamedLatencies: number[] = [];
  const firstAnswerLatencies: number[] = [];

  for (const trace of traces) {
    totalProviderCalls += trace.providerCalls;
    if (trace.fallbackUsed) fallbackTurnCount += 1;
    if (trace.usageAvailable) {
      usageAvailableCount += 1;
      if (trace.usage?.totalTokens !== undefined) {
        reportedTokensSum += trace.usage.totalTokens;
        hasReportedTokenSum = true;
      } else if (
        trace.usage?.promptTokens !== undefined ||
        trace.usage?.completionTokens !== undefined
      ) {
        reportedTokensSum += (trace.usage.promptTokens ?? 0) + (trace.usage.completionTokens ?? 0);
        hasReportedTokenSum = true;
      }
    }
    if (trace.computationEvidence?.deterministicRoute) {
      deterministicTurnCount += 1;
    }
    totalLatencySum += trace.totalLatencyMs;
    if (trace.totalLatencyMs > maxTotalMs) maxTotalMs = trace.totalLatencyMs;
    if (trace.firstStreamedTextLatencyMs !== null) {
      streamedLatencies.push(trace.firstStreamedTextLatencyMs);
    }
    if (trace.firstAvailableAnswerLatencyMs !== null) {
      firstAnswerLatencies.push(trace.firstAvailableAnswerLatencyMs);
    }
  }

  const avg = (vals: readonly number[]): number | null =>
    vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;

  const defaultModeLimitation =
    mode === 'live'
      ? 'Executed in controlled live mode; conceptual, laboratory, and descriptive scientific rubrics still require human/semantic review.'
      : 'Executed in mock-only mode; scores measure orchestration, deterministic routing, schema compliance, and mock harnesses rather than live AI model intelligence.';

  const commReports = params.communicationReports ?? [];
  let communicationDimensionOutcomes:
    | Record<CommunicationQualityDimension, Record<EvalOutcome, number>>
    | undefined;
  let communicationFailureCounts:
    | {
        readonly scientificFailures: number;
        readonly behavioralFailures: number;
        readonly operationalFailures: number;
        readonly stylisticWeaknesses: number;
      }
    | undefined;
  const communicationLimitations: string[] = [];

  if (commReports.length > 0) {
    communicationDimensionOutcomes = {
      scientificAccuracy: createEmptyOutcomeCounter(),
      instructionAdherence: createEmptyOutcomeCounter(),
      contextualContinuity: createEmptyOutcomeCounter(),
      conceptualClarity: createEmptyOutcomeCounter(),
      responseProportionality: createEmptyOutcomeCounter(),
      uncertainty: createEmptyOutcomeCounter(),
    };
    let scientificFailures = 0;
    let behavioralFailures = 0;
    let operationalFailures = 0;
    let stylisticWeaknesses = 0;
    let hasManualReviewGap = false;

    for (const report of commReports) {
      for (const dim of COMMUNICATION_DIMENSIONS) {
        const outcome = report.dimensions[dim];
        communicationDimensionOutcomes[dim][outcome] += 1;
        if (outcome === 'inconclusive') {
          hasManualReviewGap = true;
        }
      }
      scientificFailures += report.scientificFailures.length;
      behavioralFailures += report.behavioralFailures.length;
      operationalFailures += report.operationalFailures.length;
      stylisticWeaknesses += report.stylisticWeaknesses.length;
      if (report.stylisticWeaknesses.length > 0) {
        hasManualReviewGap = true;
      }
    }

    communicationFailureCounts = {
      scientificFailures,
      behavioralFailures,
      operationalFailures,
      stylisticWeaknesses,
    };

    if (hasManualReviewGap) {
      communicationLimitations.push(
        'Communication quality dimensions with inconclusive outcomes or advisory stylistic weaknesses require manual human review.'
      );
    }
  }

  return {
    split,
    mode,
    totalCases: uniqueCaseIds.size,
    totalTurns: traces.length,
    outcomeCounts,
    hardFailCount,
    totalProviderCalls,
    fallbackTurnCount,
    usageAvailableCount,
    unknownUsageCount: traces.length - usageAvailableCount,
    totalTokensReported: hasReportedTokenSum ? reportedTokensSum : null,
    deterministicTurnCount,
    latencyMs: {
      avgTotalMs: traces.length > 0 ? Number((totalLatencySum / traces.length).toFixed(2)) : 0,
      maxTotalMs: Number(maxTotalMs.toFixed(2)),
      streamedTurnCount: streamedLatencies.length,
      avgFirstStreamedTextMs: avg(streamedLatencies),
      avgFirstAvailableAnswerMs: avg(firstAnswerLatencies),
    },
    dimensionOutcomes,
    ...(communicationDimensionOutcomes ? { communicationDimensionOutcomes } : {}),
    ...(communicationFailureCounts ? { communicationFailureCounts } : {}),
    limitations: [
      defaultModeLimitation,
      ...communicationLimitations,
      ...(params.extraLimitations ?? []),
    ],
  };
}

export function formatTracesJsonl(traces: readonly EvalTurnTrace[]): string {
  return traces.map((t) => JSON.stringify(t)).join('\n') + (traces.length > 0 ? '\n' : '');
}

export function formatAggregateSummaryMarkdown(report: EvalRunReport): string {
  const agg =
    report.aggregate ??
    buildAggregateReport({
      split: report.split,
      mode: report.mode,
      traces: report.traces,
      scores: report.scores,
    });

  const lines: string[] = [
    `# ARC Evaluation Report (${report.runId})`,
    '',
    `- Split: \`${report.split}\` | Mode: \`${report.mode}\` | Dataset: \`${report.datasetVersion}\``,
    `- Cases: ${agg.totalCases} | Turns: ${agg.totalTurns} | Hard Fails: ${agg.hardFailCount}`,
    `- Outcomes: passed=${agg.outcomeCounts.passed}, failed=${agg.outcomeCounts.failed}, inconclusive=${agg.outcomeCounts.inconclusive}, not_applicable=${agg.outcomeCounts.not_applicable}`,
    `- Provider Calls: ${agg.totalProviderCalls} | Deterministic Turns: ${agg.deterministicTurnCount} | Fallback Turns: ${agg.fallbackTurnCount}`,
    `- Token Usage Available: ${agg.usageAvailableCount}/${agg.totalTurns} turns (${agg.unknownUsageCount} unknown; reported tokens=${agg.totalTokensReported ?? 'unknown'})`,
    `- Latency (ms): avgTotal=${agg.latencyMs.avgTotalMs}, maxTotal=${agg.latencyMs.maxTotalMs}, avgFirstStreamed=${agg.latencyMs.avgFirstStreamedTextMs ?? 'n/a'}, avgFirstAnswer=${agg.latencyMs.avgFirstAvailableAnswerMs ?? 'n/a'}`,
    ...(report.stoppedEarly
      ? [`- Stopped Early: \`${report.stoppedEarly.code}\` — ${report.stoppedEarly.reason}`]
      : []),
    '',
    '## Dimension Outcomes',
    '',
    '| Dimension | passed | failed | inconclusive | not_applicable |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];

  for (const dim of EVAL_DIMENSIONS) {
    const counts = agg.dimensionOutcomes[dim];
    const row = EVAL_OUTCOMES.map((o) => counts[o]).join(' | ');
    lines.push(`| ${dim} | ${row} |`);
  }

  if (agg.communicationDimensionOutcomes) {
    lines.push(
      '',
      '## Communication Quality',
      '',
      '| Dimension | passed | failed | inconclusive | not_applicable |',
      '| --- | ---: | ---: | ---: | ---: |'
    );
    for (const dim of COMMUNICATION_DIMENSIONS) {
      const counts = agg.communicationDimensionOutcomes[dim];
      if (!counts) continue;
      const row = EVAL_OUTCOMES.map((o) => counts[o]).join(' | ');
      lines.push(`| ${dim} | ${row} |`);
    }
  }

  if (agg.communicationFailureCounts) {
    const fc = agg.communicationFailureCounts;
    lines.push(
      '',
      `- Communication Failures: scientific=${fc.scientificFailures}, behavioral=${fc.behavioralFailures}, operational=${fc.operationalFailures}, stylisticWeaknesses=${fc.stylisticWeaknesses}`
    );
  }

  lines.push('', '## Limitations');
  for (const lim of agg.limitations) {
    lines.push(`- ${lim}`);
  }

  return lines.join('\n') + '\n';
}
