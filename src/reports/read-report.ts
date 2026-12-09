import type { Diagnostic, ErrorCode } from '../errors.js';
import { NwiseKitError } from '../errors.js';
import { sameJson } from '../model/canonical.js';
import { prepareMatrix, prepareModel } from '../coverage/inputs.js';
import type { Limits } from '../model/limits.js';
import { LIMIT_NAMES, limitProblem, resolveLimits } from '../model/limits.js';
import { checkIdentifier, checkObject, describe, isRecord, Issues } from '../model/shape.js';
import type { RunOptions } from '../run.js';
import type { Report } from './report.js';
import { REPORT_SCHEMA_VERSION, runtimeReportFor, staticReportFor } from './report.js';

const REPORT_KEYS = [
  'schemaVersion',
  'toolVersion',
  'kind',
  'model',
  'matrix',
  'modelHash',
  'matrixHash',
  'strength',
  'analysisComplete',
  'runtimeComplete',
  'runId',
  'filters',
  'universe',
  'metrics',
  'profile',
  'groups',
  'missing',
  'diagnostics',
  'limits',
  'durationMs',
] as const;

/** Fields recomputed from the embedded inputs and compared with the stored ones. */
const DERIVED_KEYS = [
  'modelHash',
  'matrixHash',
  'strength',
  'analysisComplete',
  'runtimeComplete',
  'runId',
  'filters',
  'universe',
  'metrics',
  'profile',
  'groups',
  'missing',
  'diagnostics',
] as const;

/** Input errors inside a report are reported as an invalid report, at their path in it. */
const EMBEDDED_ERRORS: readonly ErrorCode[] = [
  'INVALID_MODEL',
  'INVALID_MATRIX',
  'UNSUPPORTED_SCHEMA_VERSION',
  'UNSATISFIABLE_MODEL',
  'INVALID_EVIDENCE',
];

/** The errors of a recomputation that stopped at a limit. */
const LIMIT_STOPS: readonly ErrorCode[] = ['LIMIT_EXCEEDED', 'ANALYSIS_INCOMPLETE'];

/** The limits a recomputation can stop at: it keeps no configurations and runs no search. */
const READ_LIMITS = LIMIT_NAMES.filter(
  (name) => name !== 'maxValidConfigurations' && name !== 'suggestionWork',
);

/** The limits a report has to fit as it records them, with the count each one bounds. */
const FITTED = [
  ['maxParameters', 'parameters'],
  ['maxRawConfigurations', 'raw configurations'],
  ['maxInteractions', 'valid interactions'],
] as const;

const REGENERATE = 'Regenerate the report with this version.';

const UNCHECKED =
  'This is what the report records and it is not checked; the model may need far less. Go by it only for a report you trust.';

export interface ReadReportOptions {
  /**
   * The limits the report is recomputed under; the defaults where none is
   * given. The limits a report records say how it was produced and are
   * never applied, so a report cannot ask for more work than these allow.
   */
  readonly limits?: Partial<Limits>;
}

/**
 * Reads a static or runtime report produced earlier and checks it. Every
 * count is recomputed from the embedded model, matrix and, for a runtime
 * report, evidence, under the limits of the reader; any stored value that
 * differs is rejected rather than trusted, so editing a percentage or a
 * count cannot make a report pass. The limits of the report are returned
 * as they were recorded. A valid structure or hash does not prove where
 * the report came from.
 */
export function readReport(input: unknown, options: ReadReportOptions = {}): Report {
  return readReportWith(input, options, {});
}

/** Reads a report like `readReport`, with what the package itself may set for the run. */
export function readReportWith(
  input: unknown,
  options: ReadReportOptions,
  run: RunOptions,
): Report {
  const limits = readerLimits(options);
  const issues = new Issues();
  const runtime =
    typeof input === 'object' && input !== null && (input as { kind?: unknown }).kind === 'runtime';
  const keys = runtime ? [...REPORT_KEYS, 'evidence'] : REPORT_KEYS;
  if (!checkObject(issues, input, '', 'The report', keys)) {
    throw invalid(issues.diagnostics);
  }
  if (input['schemaVersion'] !== REPORT_SCHEMA_VERSION) {
    throw new NwiseKitError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported report schemaVersion ${String(input['schemaVersion'])}`,
      [
        {
          code: 'UNSUPPORTED_SCHEMA_VERSION',
          severity: 'error',
          message: `This version of nwise-kit reads report schemaVersion ${String(REPORT_SCHEMA_VERSION)}`,
          path: '/schemaVersion',
        },
      ],
    );
  }
  if (input['kind'] !== 'static' && input['kind'] !== 'runtime') {
    issues.error(
      'UNSUPPORTED_REPORT_KIND',
      '/kind',
      `Report kind ${String(input['kind'])} is not supported by this version`,
      'Reports are "static" (from analyze) or "runtime" (from the Vitest reporter).',
    );
  }
  checkIdentifier(issues, input['toolVersion'], '/toolVersion', 'The tool version');
  const duration = input['durationMs'];
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
    issues.error('INVALID_TYPE', '/durationMs', 'durationMs must be a non-negative number');
  }
  checkStoredLimits(issues, input['limits']);
  if (issues.count > 0) {
    throw invalid(issues.diagnostics);
  }
  const stored = inOrder(input['limits'] as Limits);

  const fresh = recompute(input, limits, stored, run);
  // Compared value by value: the lists can be too long to write out as text twice.
  const mismatches: Diagnostic[] = DERIVED_KEYS.filter(
    (key) => !sameJson(input[key], (fresh as unknown as Record<string, unknown>)[key]),
  ).map((key) => ({
    code: 'REPORT_INCONSISTENT',
    severity: 'error',
    message: `The stored "${key}" differs from the value recomputed from the embedded inputs`,
    path: `/${key}`,
    hint: 'Regenerate the report instead of editing it.',
  }));
  const problems = [...mismatches, ...outgrown(fresh, stored)];
  if (problems.length > 0) {
    throw invalid(problems);
  }
  return { ...fresh, limits: stored, durationMs: duration as number };
}

/**
 * The limits a caller reads under. Options that are not an object, and a
 * cap on what a report may ask for, are refused, not ignored.
 */
function readerLimits(options: ReadReportOptions): Limits {
  const given: unknown = options;
  if (!isRecord(given)) {
    throw new NwiseKitError(
      'INVALID_ARGUMENTS',
      `The options of readReport must be an object, not ${describe(given)}`,
      [
        {
          code: 'INVALID_TYPE',
          severity: 'error',
          message: 'readReport takes the report and, optionally, an object of options',
          hint: 'Pass { limits } to read under other limits, or leave the options out.',
        },
      ],
    );
  }
  if ((options as { maxLimits?: unknown }).maxLimits !== undefined) {
    throw new NwiseKitError(
      'INVALID_ARGUMENTS',
      'readReport takes "limits", the limits to recompute under; "maxLimits" is gone',
      [
        {
          code: 'UNKNOWN_OPTION',
          severity: 'error',
          message: 'A report is recomputed under the limits of the reader, whatever it records',
          hint: 'Pass the same values as "limits", or leave them out to read under the defaults.',
        },
      ],
    );
  }
  return resolveLimits(options.limits);
}

/**
 * Checks the limits a report records: an object with every limit, each a
 * value that limit may have. They say how the report was produced.
 */
function checkStoredLimits(issues: Issues, value: unknown): void {
  const found = new Issues();
  if (checkObject(found, value, '/limits', 'The record of limits', LIMIT_NAMES)) {
    for (const name of LIMIT_NAMES.filter((key) => Object.hasOwn(value, key))) {
      const problem = limitProblem(name, value[name]);
      if (problem !== null) {
        found.error('INVALID_LIMIT', `/limits/${name}`, problem);
      }
    }
  }
  // One at a time: a record can have more unknown keys than a call takes arguments.
  for (const diagnostic of found.diagnostics) {
    issues.diagnostics.push({ hint: REGENERATE, ...diagnostic });
  }
}

/** Checked limits as an object of their own, in the order limits are written. */
function inOrder(limits: Limits): Limits {
  return Object.fromEntries(LIMIT_NAMES.map((name) => [name, limits[name]])) as unknown as Limits;
}

/** Recomputes a report from the inputs it embeds, under the limits of the reader. */
function recompute(
  input: Record<string, unknown>,
  limits: Limits,
  stored: Limits,
  run: RunOptions,
): Report {
  try {
    const { model } = within('/model', () => prepareModel(input['model'], limits));
    const cases = within('/matrix', () => prepareMatrix(model, input['matrix']));
    const inputs = { model, cases, limits };
    const toolVersion = input['toolVersion'] as string;
    if (input['kind'] === 'runtime') {
      return within('/evidence', () =>
        runtimeReportFor(inputs, input['evidence'], toolVersion, run),
      );
    }
    return within('/model', () => staticReportFor(inputs, toolVersion, run));
  } catch (error) {
    if (error instanceof NwiseKitError) {
      const unfit = outgrownAtStop(error, stored);
      throw unfit.length > 0 ? invalid(unfit) : withHigherLimits(error, stored, limits);
    }
    throw error;
  }
}

/**
 * A stop at a limit, with a note for each limit the report was produced
 * under that is higher than the reader's. A read that ran out of time is
 * told of the time limit only, and one stopped by a size of the sizes
 * only: the other kind did not stop it. The notes have no `limit` field:
 * what a report records of itself is not a value known to be enough, and
 * is not to be taken for one. An error that names no limit is one that no
 * limit resolves, and stays as it is.
 */
function withHigherLimits(error: NwiseKitError, stored: Limits, limits: Limits): NwiseKitError {
  if (!LIMIT_STOPS.includes(error.code) || !error.diagnostics.some((d) => d.limit !== undefined)) {
    return error;
  }
  const timed = error.diagnostics.some((d) => d.limit?.name === 'analysisTimeMs');
  const higher = READ_LIMITS.filter((name) => (name === 'analysisTimeMs') === timed).flatMap(
    (name) => higherLimit(name, stored[name], limits[name]),
  );
  return new NwiseKitError(error.code, error.message, [...error.diagnostics, ...higher]);
}

/** The note that a report records a higher limit than it is read under; null is no limit. */
function higherLimit(
  name: keyof Limits,
  stored: number | null,
  reader: number | null,
): Diagnostic[] {
  if (reader === null || (stored !== null && stored <= reader)) {
    return [];
  }
  const produced =
    stored === null ? `without a limit on ${name}` : `with ${name} ${String(stored)}`;
  return [
    {
      code: 'REPORT_LIMITS_HIGHER',
      severity: 'warning',
      message: `The report was produced ${produced}; it is being read with ${String(reader)}`,
      path: `/limits/${name}`,
      hint: UNCHECKED,
    },
  ];
}

/** The counts of a report that the limits it records would not have allowed. */
function outgrown(fresh: Report, stored: Limits): Diagnostic[] {
  const counts = {
    maxParameters: Object.keys(fresh.model.parameters).length,
    maxRawConfigurations: fresh.universe.rawConfigurations,
    maxInteractions: fresh.universe.interactions,
  };
  return FITTED.flatMap(([name, what]) => unfit(name, counts[name], what, stored));
}

/**
 * The same for a read that was refused before the work: the counts such a
 * refusal gives are exact, so one above the recorded limit shows, without
 * recomputing, that the report was not produced under the limits it records.
 */
function outgrownAtStop(error: NwiseKitError, stored: Limits): Diagnostic[] {
  if (error.code !== 'LIMIT_EXCEEDED') {
    return [];
  }
  return FITTED.flatMap(([name, what]) => {
    const count = error.diagnostics.find((d) => d.limit?.name === name)?.limit?.needed;
    return count === undefined ? [] : unfit(name, count, what, stored);
  });
}

/** The problem with a count of the model that the recorded limit on it does not allow. */
function unfit(
  name: (typeof FITTED)[number][0],
  count: number,
  what: string,
  stored: Limits,
): Diagnostic[] {
  if (count <= stored[name]) {
    return [];
  }
  return [
    {
      code: 'REPORT_INCONSISTENT',
      severity: 'error',
      message: `The report records ${name} ${String(stored[name])}, but its model has ${String(count)} ${what}`,
      path: `/limits/${name}`,
      hint: 'Regenerate the report instead of editing it.',
    },
  ];
}

/**
 * Runs `step`, reporting embedded input errors as an invalid report at
 * `prefix`. A model over the limits is not invalid and keeps its error;
 * only its paths are moved to where the model is in the report.
 */
function within<T>(prefix: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof NwiseKitError && EMBEDDED_ERRORS.includes(error.code)) {
      throw invalid(error.diagnostics.map((d) => ({ ...d, path: `${prefix}${d.path ?? ''}` })));
    }
    if (error instanceof NwiseKitError && error.code === 'LIMIT_EXCEEDED') {
      throw new NwiseKitError(error.code, error.message, error.diagnostics.map(inModel));
    }
    throw error;
  }
}

/** A diagnostic of the embedded model with its path, if it has one, as a path in the report. */
function inModel(diagnostic: Diagnostic): Diagnostic {
  return diagnostic.path === undefined
    ? diagnostic
    : { ...diagnostic, path: `/model${diagnostic.path}` };
}

function invalid(diagnostics: readonly Diagnostic[]): NwiseKitError {
  const n = diagnostics.length;
  return new NwiseKitError(
    'INVALID_REPORT',
    `The report has ${String(n)} error${n === 1 ? '' : 's'}`,
    diagnostics,
  );
}
