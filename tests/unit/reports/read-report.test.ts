import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import { parseJson } from '../../../src/model/json.js';
import type { Limits } from '../../../src/model/limits.js';
import { DEEPEST_CONSTRAINT, DEFAULT_LIMITS, LIMIT_NAMES } from '../../../src/model/limits.js';
import type { ReadReportOptions } from '../../../src/reports/read-report.js';
import { readReport, readReportWith } from '../../../src/reports/read-report.js';
import { createStaticReport, formatReport } from '../../../src/reports/report.js';
import type { StaticReport } from '../../../src/reports/report.js';
import { golden, goldenRows } from '../../fixtures/models.js';
import { reversedKeys } from '../../support/json.js';

const report = createStaticReport({
  model: golden,
  matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
  toolVersion: '1.2.3',
});

/** Sixty-six parameters, two more than the default limits allow, with four configurations. */
const wide = {
  schemaVersion: 1,
  id: 'wide',
  strength: 2,
  parameters: Object.fromEntries(
    Array.from({ length: 66 }, (_, i) => [`p${String(i)}`, i < 2 ? [0, 1] : [0]]),
  ),
};

/** The limits a read can stop at; the two of a search are not among them. */
const READ_LIMITS = LIMIT_NAMES.filter(
  (name) => name !== 'maxValidConfigurations' && name !== 'suggestionWork',
);

/** The hint on what a report records of its own limits. */
const UNCHECKED =
  'This is what the report records and it is not checked; the model may need far less. Go by it only for a report you trust.';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

/** A fresh, mutable copy of the report as it would be read from disk. */
function stored(): Mutable<StaticReport> {
  return JSON.parse(formatReport(report)) as Mutable<StaticReport>;
}

function at<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at ${String(index)}`);
  }
  return item;
}

function rejection(input: unknown, options?: ReadReportOptions): NwiseKitError {
  try {
    readReport(input, options);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected readReport to throw');
}

function issues(input: unknown, options?: ReadReportOptions): [string, string | undefined][] {
  const error = rejection(input, options);
  expect(error.code).toBe('INVALID_REPORT');
  return error.diagnostics.map((d) => [d.code, d.path]);
}

describe('readReport', () => {
  test('reads back a report unchanged', () => {
    expect(readReport(stored())).toEqual(report);
  });

  test('rejects an edited percentage', () => {
    const edited = stored();
    edited.metrics.declared.percentage = 100;
    expect(issues(edited)).toEqual([['REPORT_INCONSISTENT', '/metrics']]);
  });

  test('rejects edited counts in the profile and groups', () => {
    const edited = stored();
    at(edited.profile, 1).declared.covered = 11;
    at(edited.groups, 0).declared.covered = 3;
    expect(issues(edited)).toEqual([
      ['REPORT_INCONSISTENT', '/profile'],
      ['REPORT_INCONSISTENT', '/groups'],
    ]);
  });

  test('rejects a missing list with entries removed', () => {
    const edited = stored();
    edited.missing.declared.pop();
    expect(issues(edited)).toEqual([['REPORT_INCONSISTENT', '/missing']]);
  });

  test('rejects a missing list of the right length with one value changed', () => {
    const value = stored();
    at(value.missing.declared, 4).values[1] = 7;
    expect(issues(value)).toEqual([['REPORT_INCONSISTENT', '/missing']]);

    const index = stored();
    at(index.missing.declared, 0).indices[0] = 1;
    expect(issues(index)).toEqual([['REPORT_INCONSISTENT', '/missing']]);

    const extra = stored();
    extra.missing.declared.push(at(extra.missing.declared, 0));
    expect(issues(extra)).toEqual([['REPORT_INCONSISTENT', '/missing']]);
  });

  test('rejects a stored value of another shape', () => {
    expect(issues({ ...stored(), groups: {} })).toEqual([['REPORT_INCONSISTENT', '/groups']]);
    expect(issues({ ...stored(), metrics: [] })).toEqual([['REPORT_INCONSISTENT', '/metrics']]);
    expect(issues({ ...stored(), strength: '2' })).toEqual([['REPORT_INCONSISTENT', '/strength']]);
    expect(issues({ ...stored(), diagnostics: null })).toEqual([
      ['REPORT_INCONSISTENT', '/diagnostics'],
    ]);
    const added = stored();
    Object.assign(added.universe, { note: 1 });
    expect(issues(added)).toEqual([['REPORT_INCONSISTENT', '/universe']]);
  });

  test('rejects a stored list that is only gaps of the right length', () => {
    const missing = stored();
    missing.missing.declared = new Array<never>(missing.missing.declared.length);
    expect(issues(missing)).toEqual([['REPORT_INCONSISTENT', '/missing']]);
    expect(issues({ ...stored(), groups: new Array<never>(report.groups.length) })).toEqual([
      ['REPORT_INCONSISTENT', '/groups'],
    ]);
    expect(issues({ ...stored(), profile: new Array<never>(report.profile.length) })).toEqual([
      ['REPORT_INCONSISTENT', '/profile'],
    ]);
  });

  test('rejects a stored number that JSON cannot hold', () => {
    const value = stored();
    value.metrics.declared.percentage = Number.NaN;
    expect(issues(value)).toEqual([['REPORT_INCONSISTENT', '/metrics']]);
  });

  test('reads a report whose object keys are in another order', () => {
    expect(readReport(reversedKeys(stored()))).toEqual(report);
  });

  test('takes a stored -0 as 0', () => {
    const empty = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: [] },
      toolVersion: '1.2.3',
    });
    const text = formatReport(empty).replace('"covered": 0,', '"covered": -0,');
    const read = JSON.parse(text) as Mutable<StaticReport>;
    expect(Object.is(read.metrics.declared.covered, -0)).toBe(true);
    expect(readReport(read).metrics.declared.covered).toBe(0);
  });

  test('rejects a row added to the embedded matrix without new counts', () => {
    const edited = stored();
    edited.matrix.cases.push({ id: 'extra', values: { A: 0, B: 0, C: 1 } });
    expect(issues(edited).map(([, path]) => path)).toEqual([
      '/matrixHash',
      '/metrics',
      '/profile',
      '/groups',
      '/missing',
    ]);
  });

  test('rejects a changed hash', () => {
    const edited = stored();
    edited.modelHash = '0'.repeat(64);
    expect(issues(edited)).toEqual([['REPORT_INCONSISTENT', '/modelHash']]);
  });

  test('reports errors in the embedded inputs at their path in the report', () => {
    const badModel = stored();
    badModel.model.parameters['A'] = [];
    expect(issues(badModel)).toEqual([['EMPTY_DOMAIN', '/model/parameters/A']]);

    const badRow = stored();
    at(badRow.matrix.cases, 0).values['A'] = 1;
    expect(issues(badRow)).toEqual([['CONSTRAINT_VIOLATION', '/matrix/cases/0']]);
  });

  test('rejects unknown keys, other kinds and bad metadata', () => {
    expect(issues({ ...stored(), note: 'x' })).toEqual([['UNKNOWN_KEY', '/note']]);
    expect(issues({ ...stored(), kind: 'other' })).toEqual([['UNSUPPORTED_REPORT_KIND', '/kind']]);
    expect(issues({ ...stored(), kind: 'runtime' })).toEqual([['MISSING_KEY', '']]);
    expect(issues({ ...stored(), toolVersion: '' })).toEqual([
      ['INVALID_IDENTIFIER', '/toolVersion'],
    ]);
    expect(issues({ ...stored(), durationMs: -1 })).toEqual([['INVALID_TYPE', '/durationMs']]);
  });

  test('rejects an unsupported schema version', () => {
    expect(rejection({ ...stored(), schemaVersion: 2 }).code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });

  test.each([[null], [5], ['high'], [[]]])('rejects limits recorded as %j', (limits) => {
    const error = rejection({ ...stored(), limits });
    expect(error.code).toBe('INVALID_REPORT');
    expect(error.diagnostics).toMatchObject([
      { code: 'INVALID_TYPE', path: '/limits', hint: 'Regenerate the report with this version.' },
    ]);
  });

  test('rejects a record of limits that lacks a limit or has another key', () => {
    expect(issues({ ...stored(), limits: {} })).toEqual(
      LIMIT_NAMES.map(() => ['MISSING_KEY', '/limits']),
    );
    const older = stored();
    delete (older.limits as Partial<Mutable<Limits>>).maxParameterGroups;
    expect(rejection(older).diagnostics).toEqual([
      {
        code: 'MISSING_KEY',
        severity: 'error',
        message: 'The record of limits is missing "maxParameterGroups"',
        path: '/limits',
        hint: 'Regenerate the report with this version.',
      },
    ]);
    const extra = stored();
    Object.assign(extra.limits, { maxCases: 5 });
    // An unknown key keeps the hint that lists the keys there are.
    expect(rejection(extra).diagnostics).toEqual([
      {
        code: 'UNKNOWN_KEY',
        severity: 'error',
        message: 'Unknown key "maxCases" in The record of limits',
        path: '/limits/maxCases',
        hint: `Allowed keys: ${LIMIT_NAMES.map((name) => `"${name}"`).join(', ')}.`,
      },
    ]);
    // Reported together with whatever else is wrong with the shape of the report.
    expect(issues({ ...stored(), durationMs: -1, limits: 5 })).toEqual([
      ['INVALID_TYPE', '/durationMs'],
      ['INVALID_TYPE', '/limits'],
    ]);
  });

  test('rejects a record of limits with more unknown keys than one call takes arguments', () => {
    const keys = 200_000;
    const crowded = {
      ...stored(),
      limits: Object.fromEntries(Array.from({ length: keys }, (_, i) => [`k${String(i)}`, 1])),
    };
    const error = rejection(crowded);
    expect(error.code).toBe('INVALID_REPORT');
    expect(error.diagnostics).toHaveLength(keys + LIMIT_NAMES.length);
    expect(error.diagnostics[keys - 1]).toMatchObject({
      code: 'UNKNOWN_KEY',
      path: `/limits/k${String(keys - 1)}`,
    });
    expect(error.diagnostics[keys]).toMatchObject({ code: 'MISSING_KEY', path: '/limits' });
  });

  test('rejects a recorded limit that no limits may hold, at its place in the report', () => {
    const edited = stored();
    Object.assign(edited.limits, {
      maxParameters: 0,
      maxConstraintDepth: DEEPEST_CONSTRAINT + 1,
      maxInteractions: null,
      analysisTimeMs: 1.5,
    });
    const error = rejection(edited);
    expect(error.code).toBe('INVALID_REPORT');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.message])).toEqual([
      [
        'INVALID_LIMIT',
        '/limits/maxParameters',
        'Limit "maxParameters" must be a positive integer',
      ],
      [
        'INVALID_LIMIT',
        '/limits/maxConstraintDepth',
        'Limit "maxConstraintDepth" may be at most 500; deeper expressions overflow the call stack',
      ],
      [
        'INVALID_LIMIT',
        '/limits/maxInteractions',
        'Limit "maxInteractions" must be a positive integer; only analysisTimeMs and suggestionWork may be null',
      ],
      [
        'INVALID_LIMIT',
        '/limits/analysisTimeMs',
        'Limit "analysisTimeMs" must be a positive integer or null',
      ],
    ]);
    expect(new Set(error.diagnostics.map((d) => d.hint))).toEqual(
      new Set(['Regenerate the report with this version.']),
    );
  });

  test('reads a report made with raised limits it did not need, as it was recorded', () => {
    const limits = { maxRawConfigurations: 5_000_000, analysisTimeMs: 600_000 };
    const raised = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
      limits,
      toolVersion: '1.2.3',
    });
    const read = readReport(JSON.parse(formatReport(raised)));
    expect(read).toEqual(raised);
    expect(read.limits).toEqual({ ...DEFAULT_LIMITS, ...limits });
  });

  test('reads a report made with a time and a work limit without them, and one without with', () => {
    const limits = { analysisTimeMs: 600_000, suggestionWork: 1_000 };
    const limited = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
      limits,
      toolVersion: '1.2.3',
    });
    const read = readReport(JSON.parse(formatReport(limited)));
    expect(read).toEqual(limited);
    expect(read.limits).toEqual({ ...DEFAULT_LIMITS, ...limits });
    // The limits returned are the ones the report records, not the reader's.
    expect(readReport(stored(), { limits })).toEqual(report);
    expect(report.limits).toMatchObject({ analysisTimeMs: null, suggestionWork: null });
  });

  test('never applies the limits a report records, however high or low', () => {
    const high = stored();
    Object.assign(high.limits, {
      maxRawConfigurations: Number.MAX_SAFE_INTEGER,
      maxParameterGroups: Number.MAX_SAFE_INTEGER,
      maxInteractionCells: Number.MAX_SAFE_INTEGER,
      analysisTimeMs: null,
    });
    expect(readReport(high)).toEqual({ ...report, limits: high.limits });
    // Each of these would refuse the model if it were applied.
    const low = stored();
    Object.assign(low.limits, {
      maxConstraintDepth: 1,
      maxConstraintNodes: 1,
      maxValidConfigurations: 2,
      maxParameterGroups: 5,
      maxInteractionCells: 1,
    });
    expect(readReport(low)).toEqual({ ...report, limits: low.limits });
  });

  test('returns the recorded limits in the order limits are written', () => {
    const read = readReport(reversedKeys(stored()));
    expect(Object.keys(read.limits)).toEqual(LIMIT_NAMES);
    expect(formatReport(read)).toBe(formatReport(report));
  });

  test('rejects recorded limits that the model of the report does not fit', () => {
    const edited = stored();
    Object.assign(edited.limits, {
      maxParameters: 2,
      maxRawConfigurations: 7,
      maxInteractions: 10,
    });
    const error = rejection(edited);
    expect(error.code).toBe('INVALID_REPORT');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.message])).toEqual([
      [
        'REPORT_INCONSISTENT',
        '/limits/maxParameters',
        'The report records maxParameters 2, but its model has 3 parameters',
      ],
      [
        'REPORT_INCONSISTENT',
        '/limits/maxRawConfigurations',
        'The report records maxRawConfigurations 7, but its model has 8 raw configurations',
      ],
      [
        'REPORT_INCONSISTENT',
        '/limits/maxInteractions',
        'The report records maxInteractions 10, but its model has 11 valid interactions',
      ],
    ]);
    // Limits that are exactly enough could have produced the report.
    const exact = stored();
    Object.assign(exact.limits, { maxParameters: 3, maxRawConfigurations: 8, maxInteractions: 11 });
    expect(readReport(exact)).toEqual({ ...report, limits: exact.limits });
    // Listed with any stored value that differs from the recomputed one.
    const both = stored();
    both.limits.maxRawConfigurations = 7;
    both.metrics.declared.percentage = 100;
    expect(issues(both)).toEqual([
      ['REPORT_INCONSISTENT', '/metrics'],
      ['REPORT_INCONSISTENT', '/limits/maxRawConfigurations'],
    ]);
  });

  test('refuses, as over a limit, a report that needed a raise until it is read with one', () => {
    const made = createStaticReport({
      model: wide,
      matrix: { schemaVersion: 1, modelId: 'wide', cases: [] },
      limits: { maxParameters: 70 },
      toolVersion: '1.2.3',
    });
    const text = JSON.parse(formatReport(made)) as unknown;
    const error = rejection(text);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.message).toBe('The model is larger than the limits allow');
    expect(error.diagnostics).toEqual([
      {
        code: 'TOO_MANY_PARAMETERS',
        severity: 'error',
        message: 'The model has 66 parameters; the limit is 64',
        path: '/model/parameters',
        hint: 'Raise maxParameters to at least 66, or remove parameters.',
        limit: { name: 'maxParameters', needed: 66 },
      },
      {
        code: 'REPORT_LIMITS_HIGHER',
        severity: 'warning',
        message: 'The report was produced with maxParameters 70; it is being read with 64',
        path: '/limits/maxParameters',
        hint: UNCHECKED,
      },
    ]);
    // What the model needs is enough; the reader does not have to match the report.
    expect(readReport(text, { limits: { maxParameters: 66 } })).toEqual(made);
  });

  test('gives what a report records of its limits as a note, never as a value to raise to', () => {
    const forged = JSON.parse(
      formatReport(
        createStaticReport({
          model: wide,
          matrix: { schemaVersion: 1, modelId: 'wide', cases: [] },
          limits: { maxParameters: 66 },
          toolVersion: '1.2.3',
        }),
      ),
    ) as Mutable<StaticReport>;
    const sizes = READ_LIMITS.filter((name) => name !== 'analysisTimeMs');
    Object.assign(forged.limits, {
      ...Object.fromEntries(sizes.map((name) => [name, Number.MAX_SAFE_INTEGER])),
      maxConstraintDepth: DEEPEST_CONSTRAINT,
      analysisTimeMs: null,
    });
    const error = rejection(forged);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    // A size stopped the read, so the time the report records is beside the point.
    expect(error.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['TOO_MANY_PARAMETERS', '/model/parameters'],
      ...sizes.map((name) => ['REPORT_LIMITS_HIGHER', `/limits/${name}`]),
    ]);
    // Only the count that was taken says how far to raise a limit.
    expect(error.diagnostics.flatMap((d) => (d.limit === undefined ? [] : [d.limit]))).toEqual([
      { name: 'maxParameters', needed: 66 },
    ]);
    expect(
      new Set(error.diagnostics.slice(1).map((d) => `${d.severity}: ${d.hint ?? ''}`)),
    ).toEqual(new Set([`warning: ${UNCHECKED}`]));
  });

  test('stops as incomplete when the time limit it is read with passes', () => {
    const timedOut = (input: unknown): unknown => {
      let time = 0;
      try {
        // The size is below what the report records as well, but it did not stop the read.
        const limits = { analysisTimeMs: 1, maxRawConfigurations: 100 };
        return readReportWith(input, { limits }, { now: () => (time += 10) });
      } catch (thrown) {
        return thrown;
      }
    };
    expect(timedOut(stored())).toMatchObject({
      diagnostics: [
        { code: 'ANALYSIS_TIME_EXCEEDED' },
        {
          severity: 'warning',
          message:
            'The report was produced without a limit on analysisTimeMs; it is being read with 1',
        },
      ],
    });
    const timed = stored();
    timed.limits.analysisTimeMs = 30_000;
    expect(timedOut(timed)).toMatchObject({
      code: 'ANALYSIS_INCOMPLETE',
      message: 'The run did not finish within 1 ms (analysisTimeMs)',
      diagnostics: [
        { code: 'ANALYSIS_TIME_EXCEEDED', limit: { name: 'analysisTimeMs' } },
        {
          code: 'REPORT_LIMITS_HIGHER',
          path: '/limits/analysisTimeMs',
          message: 'The report was produced with analysisTimeMs 30000; it is being read with 1',
        },
      ],
    });
  });

  test('rejects, without recomputing, a report refused for a count over the limit it records', () => {
    const made = createStaticReport({
      model: wide,
      matrix: { schemaVersion: 1, modelId: 'wide', cases: [] },
      limits: { maxParameters: 66 },
      toolVersion: '1.2.3',
    });
    const edited = JSON.parse(formatReport(made)) as Mutable<StaticReport>;
    Object.assign(edited.limits, { maxParameters: 65, maxInteractions: 40 });
    const error = rejection(edited);
    expect(error.code).toBe('INVALID_REPORT');
    expect(error.diagnostics).toEqual([
      {
        code: 'REPORT_INCONSISTENT',
        severity: 'error',
        message: 'The report records maxParameters 65, but its model has 66 parameters',
        path: '/limits/maxParameters',
        hint: 'Regenerate the report instead of editing it.',
      },
    ]);
    // Every count the refusal took is compared, and only the ones it took.
    const tight = { limits: { maxParameters: 66, maxRawConfigurations: 3, maxInteractions: 5 } };
    Object.assign(edited.limits, { maxParameters: 66, maxRawConfigurations: 3 });
    expect(issues(edited, tight)).toEqual([
      ['REPORT_INCONSISTENT', '/limits/maxRawConfigurations'],
      ['REPORT_INCONSISTENT', '/limits/maxInteractions'],
    ]);
    // A count the recorded limit allows leaves the refusal as it is.
    const fitting = rejection(JSON.parse(formatReport(made)), tight);
    expect(fitting.code).toBe('LIMIT_EXCEEDED');
    expect(fitting.diagnostics.map((d) => [d.code, d.limit?.needed])).toEqual([
      ['RAW_CONFIGURATIONS_EXCEEDED', 4],
      ['INTERACTIONS_EXCEEDED', made.universe.interactions],
      ['REPORT_LIMITS_HIGHER', undefined],
      ['REPORT_LIMITS_HIGHER', undefined],
    ]);
  });

  test('keeps a stop part-way as it is, whatever the report records: its count is a bound', () => {
    const edited = stored();
    edited.limits.maxInteractions = 11;
    const error = rejection(edited, { limits: { maxInteractions: 10 } });
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    // The bound of 12 is over the recorded 11, yet the model has only 11 valid interactions.
    expect(error.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['INTERACTIONS_EXCEEDED', { name: 'maxInteractions', needed: 12 }],
      ['REPORT_LIMITS_HIGHER', undefined],
    ]);
    expect(readReport(edited)).toEqual({ ...report, limits: edited.limits });
  });

  test('stops as incomplete when a limit of the reader runs out part-way', () => {
    const made = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
      limits: { maxValidConfigurations: 5_000_000, analysisTimeMs: null, suggestionWork: null },
      toolVersion: '1.2.3',
    });
    const text = JSON.parse(formatReport(made)) as unknown;
    const error = rejection(text, { limits: { maxInteractions: 10 } });
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    // Reading keeps no configurations and runs no search, so their limits are not named,
    // and the read did not run out of time, so neither is the time the report had.
    expect(error.diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      ['INTERACTIONS_EXCEEDED', undefined, { name: 'maxInteractions', needed: 12 }],
      ['REPORT_LIMITS_HIGHER', '/limits/maxInteractions', undefined],
    ]);
    expect(error.diagnostics[1]).toMatchObject({
      message: 'The report was produced with maxInteractions 500000; it is being read with 10',
      hint: UNCHECKED,
    });
  });

  test('says nothing of the recorded limits when no limit would let the report be read', () => {
    const crafted = stored();
    crafted.model.parameters = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`p${String(i)}`, [0, 1]]),
    );
    crafted.model.constraints = [];
    crafted.matrix.cases = [];
    Object.assign(crafted.limits, { maxParameters: 64, maxRawConfigurations: 2 ** 53 - 1 });
    const error = rejection(crafted, { limits: { maxParameters: 60 } });
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      ['RAW_CONFIGURATIONS_UNCOUNTABLE', '/model/parameters', undefined],
    ]);
  });

  test('places a limit error of the embedded model where the model is in the report', () => {
    const shallow = { limits: { maxConstraintDepth: 1 } };
    const error = rejection(stored(), shallow);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['CONSTRAINT_TOO_DEEP', '/model/constraints/0/rule/implies/0'],
      ['REPORT_LIMITS_HIGHER', '/limits/maxConstraintDepth'],
    ]);
    // A report that is also malformed is invalid, and its limits are beside the point.
    const broken = stored();
    (broken.model as { strength: number }).strength = 0;
    expect(issues(broken, shallow)).toEqual([
      ['UNSUPPORTED_STRENGTH', '/model/strength'],
      ['CONSTRAINT_TOO_DEEP', '/model/constraints/0/rule/implies/0'],
    ]);
    // A diagnostic that is about no place in the model stays without a path.
    const fewGroups = rejection(stored(), { limits: { maxParameterGroups: 5 } });
    expect(fewGroups.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['PARAMETER_GROUPS_EXCEEDED', undefined],
      ['REPORT_LIMITS_HIGHER', '/limits/maxParameterGroups'],
    ]);
  });

  test('passes on an error that is not its own as it is', () => {
    const failure = new RangeError('Array buffer allocation failed');
    const failing = Object.defineProperty(stored(), 'model', {
      enumerable: true,
      get: () => {
        throw failure;
      },
    });
    expect(() => readReport(failing)).toThrow(failure);
  });

  test('refuses the option that used to cap the limits of a report instead of ignoring it', () => {
    const error = rejection(stored(), { maxLimits: { maxRawConfigurations: 5 } } as never);
    expect(error.code).toBe('INVALID_ARGUMENTS');
    expect(error.message).toBe(
      'readReport takes "limits", the limits to recompute under; "maxLimits" is gone',
    );
    expect(error.diagnostics).toEqual([
      {
        code: 'UNKNOWN_OPTION',
        severity: 'error',
        message: 'A report is recomputed under the limits of the reader, whatever it records',
        hint: 'Pass the same values as "limits", or leave them out to read under the defaults.',
      },
    ]);
  });

  test('checks the limits of the reader like any limits, whatever the report holds', () => {
    const misspelt = rejection(stored(), { limits: { maxRawConfiguration: 5 } as never });
    expect(misspelt.code).toBe('INVALID_LIMITS');
    expect(misspelt.diagnostics[0]).toMatchObject({
      code: 'UNKNOWN_LIMIT',
      message: 'Unknown limit "maxRawConfiguration"',
    });
    expect(rejection(stored(), { limits: { maxInteractions: 1.5 } }).code).toBe('INVALID_LIMITS');
    expect(rejection(stored(), { limits: { maxParameters: null } as never }).code).toBe(
      'INVALID_LIMITS',
    );
    expect(rejection({}, { limits: { analysisTimeMs: 0 } }).code).toBe('INVALID_LIMITS');
  });

  test.each([
    [null, 'null'],
    [5, 'a number'],
    ['high', 'a string'],
    [[], 'an array'],
  ])(
    'refuses %j as the limits of the reader instead of reading under the defaults',
    (limits, was) => {
      const error = rejection(stored(), { limits: limits as never });
      expect(error.code).toBe('INVALID_LIMITS');
      expect(error.diagnostics).toMatchObject([
        { code: 'INVALID_TYPE', message: `Limits must be an object, not ${was}` },
      ]);
    },
  );

  test.each([
    [null, 'null'],
    [5, 'a number'],
    [[], 'an array'],
  ])('refuses %j as its options', (options, was) => {
    const error = rejection(stored(), options as never);
    expect(error.code).toBe('INVALID_ARGUMENTS');
    expect(error.message).toBe(`The options of readReport must be an object, not ${was}`);
    expect(error.diagnostics).toEqual([
      {
        code: 'INVALID_TYPE',
        severity: 'error',
        message: 'readReport takes the report and, optionally, an object of options',
        hint: 'Pass { limits } to read under other limits, or leave the options out.',
      },
    ]);
  });

  test('reads under the defaults when the options or their limits are left out', () => {
    expect(readReport(stored(), undefined)).toEqual(report);
    expect(readReport(stored(), {})).toEqual(report);
    expect(readReport(stored(), { limits: undefined } as never)).toEqual(report);
  });

  test('reads back a report whose model has a constraint at the deepest nesting allowed', () => {
    // Each `and` is an object holding an array: two levels of JSON for each one of the rule.
    let rule: unknown = { eq: ['A', 1] };
    for (let depth = 1; depth < DEEPEST_CONSTRAINT; depth++) {
      rule = { and: [{ eq: ['B', 1] }, rule] };
    }
    const limits = { maxConstraintDepth: DEEPEST_CONSTRAINT };
    const deep = createStaticReport({
      model: { ...golden, constraints: [{ id: 'deep', rule }] },
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('110', '111') },
      limits,
      toolVersion: '1.2.3',
    });
    expect(deep.universe).toMatchObject({ rawConfigurations: 8, validConfigurations: 2 });
    const text = formatReport(deep);
    const read = readReport(parseJson(text), { limits });
    // Compared as text: the comparison of the values themselves would nest as deep.
    expect(formatReport(read) === text).toBe(true);
  });
});
