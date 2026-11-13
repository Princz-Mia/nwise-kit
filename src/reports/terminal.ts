import type { Metric } from '../coverage/coverage.js';
import type { Diagnostic } from '../errors.js';
import type { DomainValue } from '../model/types.js';
import type { Progress } from '../run.js';
import type { StopReason, SuggestionResult } from '../suggestions/greedy.js';
import type { CoverageVerdict } from './check.js';
import type { Report, ReportInteraction } from './report.js';

/** How many missing interactions the summary lists before truncating. */
export const MISSING_PREVIEW = 10;

// C0 controls, DEL, C1 controls and Unicode bidirectional overrides and isolates.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Escapes characters that could move the cursor, change colours or
 * reorder text in a terminal, so user-supplied values print as data.
 */
export function neutralize(text: string): string {
  return text.replace(UNSAFE, (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16)}}`);
}

export function formatPercentage(metric: Metric | null): string {
  return metric === null ? 'N/A' : `${metric.percentage.toFixed(2)}%`;
}

export function formatMetric(metric: Metric | null): string {
  return metric === null
    ? 'N/A'
    : `${String(metric.covered)}/${String(metric.total)} (${formatPercentage(metric)})`;
}

function formatValue(value: DomainValue): string {
  return neutralize(String(value));
}

export function formatInteraction(interaction: ReportInteraction): string {
  return interaction.parameters
    .map((name, i) => `${neutralize(name)}=${formatValue(interaction.values[i] ?? '')}`)
    .join(', ');
}

/** What interactions of a strength are called in summaries. */
export function unitOf(strength: number): string {
  switch (strength) {
    case 1:
      return 'values';
    case 2:
      return 'pairs';
    case 3:
      return 'triples';
    default:
      return `${String(strength)}-way interactions`;
  }
}

/** The human-readable summary of a static or runtime report, for standard output. */
export function renderSummary(report: Report, preview = MISSING_PREVIEW): string {
  const { metrics, universe, matrix } = report;
  const unit = unitOf(report.strength);
  const lines = [
    `Model ${neutralize(report.model.id)}, strength ${String(report.strength)}`,
    `Matrix: ${String(matrix.cases.length)} case${matrix.cases.length === 1 ? '' : 's'}, hash ${report.matrixHash.slice(0, 12)}`,
    `Analysis: complete; ${String(universe.validConfigurations)} of ${String(universe.rawConfigurations)} configurations valid, ${String(universe.interactions)} valid ${unit}`,
    ...runLines(report),
    '',
    'Coverage',
    `  declared  ${formatMetric(metrics.declared)}`,
    `  observed  ${formatMetric(metrics.observed)}`,
    `  passed    ${formatMetric(metrics.passed)}`,
    '',
    `By strength: ${report.profile
      .map((p) => `${String(p.strength)}-way ${formatMetric(p.declared)}`)
      .join(', ')}`,
  ];
  // Show the gaps of the strongest metric the report has.
  const [label, missing] =
    report.missing.passed !== null
      ? ['passed', report.missing.passed]
      : (['declared', report.missing.declared] as const);
  const scope = report.kind === 'runtime' ? ` for ${label} coverage` : '';
  if (missing.length === 0) {
    lines.push('', `No valid ${unit} are missing${scope}.`);
  } else {
    lines.push('', `Missing ${unit}${scope} (${String(missing.length)}):`);
    for (const interaction of missing.slice(0, preview)) {
      lines.push(`  ${formatInteraction(interaction)}`);
    }
    if (missing.length > preview) {
      lines.push(
        `  ... and ${String(missing.length - preview)} more; write a JSON report to see all`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

function runLines(report: Report): string[] {
  if (report.kind !== 'runtime') {
    return [];
  }
  const tests = report.evidence.tests.length;
  const state = report.runtimeComplete ? 'complete' : 'INCOMPLETE, runtime metrics unavailable';
  const lines = [
    `Run ${neutralize(report.runId)}: ${state}; ${String(tests)} test${tests === 1 ? '' : 's'} registered`,
  ];
  if (report.filters !== null) {
    const parts = [
      ...(report.filters.testNamePattern === null
        ? []
        : [`name pattern ${neutralize(report.filters.testNamePattern)}`]),
      ...report.filters.files.map((file) => neutralize(file)),
    ];
    lines.push(
      `Filtered run: ${parts.join(', ') || 'filters applied'}; the full matrix stays the denominator`,
    );
  }
  return lines;
}

/** One diagnostic as indented lines, for standard error. */
export function renderDiagnostic(diagnostic: Diagnostic): string {
  return labelled(diagnostic.severity, diagnostic);
}

/** A diagnostic that says more about an error without being a problem itself, in the same form. */
export function renderNote(diagnostic: Diagnostic): string {
  return labelled('note', diagnostic);
}

function labelled(label: string, diagnostic: Diagnostic): string {
  const where =
    diagnostic.path === undefined || diagnostic.path === ''
      ? ''
      : `${neutralize(diagnostic.path)}: `;
  const lines = [`  ${label} ${diagnostic.code}: ${where}${neutralize(diagnostic.message)}`];
  if (diagnostic.hint !== undefined) {
    lines.push(`    hint: ${neutralize(diagnostic.hint)}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * A percentage truncated, not rounded, to three decimals. Thresholds have
 * at most three decimals, so the printed figure never contradicts the
 * gate: 94,999 of 100,000 prints as 94.999%, not 95.00%.
 */
export function formatGatePercentage(covered: number, total: number): string {
  const thousandths = (BigInt(covered) * 100_000n) / BigInt(total);
  const whole = thousandths / 1000n;
  const fraction = (thousandths % 1000n).toString().padStart(3, '0');
  return `${whole.toString()}.${fraction}%`;
}

/** The result of a coverage gate, for standard output. */
export function renderVerdict(verdict: CoverageVerdict): string {
  const outcome = verdict.passed ? 'PASS' : 'FAIL';
  const relation = verdict.passed ? 'meets' : 'is below';
  const counts = `${String(verdict.covered)}/${String(verdict.total)} (${formatGatePercentage(verdict.covered, verdict.total)})`;
  return `${outcome}: ${verdict.metric} coverage ${counts} ${relation} the ${verdict.threshold}% threshold\n`;
}

/** Why a search stopped, naming the option or the limit that stopped it. */
export const STOP_REASONS: Readonly<Record<StopReason, string>> = {
  'target-reached': 'the target was reached',
  'case-budget': '--max-new-cases was reached before the target',
  'work-budget': 'the suggestionWork limit ran out before the target',
  'time-limit': 'the analysisTimeMs limit passed before the target',
};

/** The human-readable summary of a generated matrix, for standard output. */
export function renderGeneration(result: SuggestionResult, existingCases: number): string {
  const added = result.recommendations.length;
  const lines = [
    `Model ${neutralize(result.modelId)}, strength ${String(result.strength)}, target ${result.target}%`,
    `Cases: ${String(existingCases)} existing, ${String(added)} added`,
    `Coverage: ${formatMetric(result.baseline)} before, ${formatMetric(result.projected)} with the added cases`,
  ];
  if (!result.targetReached) {
    lines.push(
      `Target not reached: ${STOP_REASONS[result.stopReason]}. Still missing: ${String(result.remaining.length)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The option that raises the limit a search stopped at; either limit can also be switched off. */
const STOP_LIMITS: Readonly<Partial<Record<StopReason, string>>> = {
  'work-budget': '--limit suggestionWork=<n|none>',
  'time-limit': '--limit analysisTimeMs=<n|none>',
};

/**
 * Where a generated matrix was written, for standard output, and what to
 * do when it is short of its target. A stop at a limit names the option
 * that raises it. Going on from the matrix is not offered there: a run
 * that starts from cases usually scores every configuration before its
 * first choice, so under the same limit it may add nothing. A stop at
 * --max-new-cases gets the command that goes on from the matrix as the
 * cases of another run, which writes to a file of its own and needs the
 * limits of this one: `limits`, each as it was given to --limit. A
 * matrix that adds nothing says so.
 */
export function renderWritten(
  path: string,
  result: SuggestionResult,
  limits: readonly string[] = [],
): string {
  const added = result.recommendations.length;
  const lines = [
    `${added === 0 ? 'No case was added. ' : ''}Matrix written to ${neutralize(path)}`,
  ];
  const raise = STOP_LIMITS[result.stopReason];
  if (raise !== undefined) {
    lines.push(`Raise with: ${raise}`);
  }
  if (result.stopReason === 'case-budget') {
    const again = 'nwise-kit generate --model <model> --cases <this file> --out <a new file>';
    lines.push(`To add more: ${[again, ...limits.map((limit) => `--limit ${limit}`)].join(' ')}`);
  }
  return `${lines.join('\n')}\n`;
}

/** How long a run has taken, in the two largest units that fit: `12 s`, `3 min 05 s`, `1 h 02 min`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const two = (n: number): string => String(n).padStart(2, '0');
  if (minutes === 0) {
    return `${String(seconds)} s`;
  }
  return minutes < 60
    ? `${String(minutes)} min ${two(seconds % 60)} s`
    : `${String(Math.floor(minutes / 60))} h ${two(minutes % 60)} min`;
}

/**
 * One line that says how far a run is, for standard error. `unit` is what
 * the interactions of the model strength are called. The time comes
 * first: a terminal too narrow for the line cuts off its end, and half a
 * time would read as another time. The line names no time left: neither
 * how many configurations are valid nor how many cases a search will
 * choose is known before the end.
 */
export function renderProgress(progress: Progress, unit: string): string {
  const start = `nwise-kit: ${formatElapsed(progress.elapsedMs)}, `;
  switch (progress.phase) {
    case 'enumeration': {
      const percent = (BigInt(progress.visited) * 100n) / BigInt(progress.total);
      return `${start}enumerating ${percent.toString()}% of ${String(progress.total)} configurations, ${String(progress.valid)} valid`;
    }
    case 'coverage':
      return `${start}measuring ${String(progress.strength)}-way coverage, ${String(progress.rows)} of ${String(progress.total)} rows`;
    case 'search':
      return `${start}${String(progress.cases)} case${progress.cases === 1 ? '' : 's'} chosen, ${String(progress.covered)} of ${String(progress.total)} ${unit} covered`;
  }
}

/** The human-readable summary of a suggestion search, for standard output. */
export function renderSuggestions(result: SuggestionResult): string {
  const lines = [
    `Model ${neutralize(result.modelId)}, strength ${String(result.strength)}, basis ${result.basis}${result.runId === null ? '' : ` from run ${neutralize(result.runId)}`}`,
    `Baseline: ${formatMetric(result.baseline)}`,
    `Target: ${result.target}%, at most ${String(result.maxNewCases)} new case${result.maxNewCases === 1 ? '' : 's'}`,
    '',
  ];
  if (result.recommendations.length === 0) {
    lines.push('No recommendations.');
  } else {
    lines.push('Recommendations (projected: they count once the tests exist and pass):');
    result.recommendations.forEach((r, i) => {
      const values = Object.entries(r.values)
        .map(([name, value]) => `${neutralize(name)}=${neutralize(String(value))}`)
        .join(', ');
      const outcomes = new Map(r.previousOutcomes.map((o) => [o.caseId, o.outcome]));
      const matched =
        r.matchedCaseIds.length === 0
          ? ''
          : ` (existing: ${r.matchedCaseIds
              .map((id) => {
                const outcome = outcomes.get(id);
                return outcome === undefined ? neutralize(id) : `${neutralize(id)}, ${outcome}`;
              })
              .join('; ')})`;
      lines.push(
        `  ${String(i + 1)}. ${r.kind}${matched}: ${values}`,
        `     +${String(r.gain)}, projected ${formatMetric(r.projected)}`,
      );
    });
  }
  lines.push('', `Stopped because ${STOP_REASONS[result.stopReason]}.`);
  lines.push(`Projected coverage: ${formatMetric(result.projected)}`);
  if (result.remaining.length > 0) {
    lines.push(`Still missing: ${String(result.remaining.length)}`);
  }
  return `${lines.join('\n')}\n`;
}
