import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import { parseJson } from '../../../src/model/json.js';
import type { Limits } from '../../../src/model/limits.js';
import {
  DEEPEST_CONSTRAINT,
  DEFAULT_LIMITS,
  LIMIT_NAMES,
  NULLABLE_LIMITS,
} from '../../../src/model/limits.js';
import type { ReadReportOptions } from '../../../src/reports/read-report.js';
import { readReport } from '../../../src/reports/read-report.js';
import { createStaticReport, formatReport } from '../../../src/reports/report.js';
import type { StaticReport } from '../../../src/reports/report.js';
import { golden, goldenRows } from '../../fixtures/models.js';
import { reversedKeys } from '../../support/json.js';

const report = createStaticReport({
  model: golden,
  matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
  toolVersion: '1.2.3',
});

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

  test('refuses to recompute with limits above the ceiling of the reader', () => {
    const raised = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
      limits: { maxRawConfigurations: 5_000_000, analysisTimeMs: 600_000 },
      toolVersion: '1.2.3',
    });
    const text = JSON.parse(formatReport(raised)) as unknown;
    expect(issues(text)).toEqual([
      ['LIMIT_TOO_HIGH', '/limits/maxRawConfigurations'],
      ['LIMIT_TOO_HIGH', '/limits/analysisTimeMs'],
    ]);
    const allowed = { maxRawConfigurations: 5_000_000, analysisTimeMs: 600_000 };
    expect(readReport(text, { maxLimits: allowed }).limits.maxRawConfigurations).toBe(5_000_000);
  });

  test('reads a report made without a time or work limit only when the reader allows none', () => {
    const limits = { analysisTimeMs: null, suggestionWork: null };
    const unlimited = createStaticReport({
      model: golden,
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
      limits,
      toolVersion: '1.2.3',
    });
    const text = JSON.parse(formatReport(unlimited)) as unknown;
    const error = rejection(text);
    expect(error.diagnostics.map((d) => [d.code, d.path, d.message])).toEqual([
      [
        'LIMIT_TOO_HIGH',
        '/limits/analysisTimeMs',
        'The report asks for analysisTimeMs without a limit; this reader allows 30000',
      ],
      [
        'LIMIT_TOO_HIGH',
        '/limits/suggestionWork',
        'The report asks for suggestionWork without a limit; this reader allows 20000000',
      ],
    ]);
    expect(error.diagnostics.map((d) => d.hint)).toEqual([
      'No number allows a report made without this limit. Read it with maxLimits { analysisTimeMs: null } only if you trust the report.',
      'No number allows a report made without this limit. Read it with maxLimits { suggestionWork: null } only if you trust the report.',
    ]);
    // The highest number there is does not allow it either, and null for one limit allows that one.
    const highest = Number.MAX_SAFE_INTEGER;
    expect(
      rejection(text, { maxLimits: { analysisTimeMs: highest, suggestionWork: highest } })
        .diagnostics[0]?.message,
    ).toBe(
      `The report asks for analysisTimeMs without a limit; this reader allows ${String(highest)}`,
    );
    expect(issues(text, { maxLimits: { analysisTimeMs: null } })).toEqual([
      ['LIMIT_TOO_HIGH', '/limits/suggestionWork'],
    ]);
    expect(readReport(text, { maxLimits: limits })).toEqual(unlimited);
    // A reader without a time limit also reads a report that had one.
    expect(readReport(stored(), { maxLimits: limits })).toEqual(report);
  });

  test('refuses a report that asks for more parameter groups or cells than the reader', () => {
    const edited = stored();
    edited.limits.maxParameterGroups = 2 ** 17 + 1;
    edited.limits.maxInteractionCells = 2 ** 26 + 1;
    expect(issues(edited)).toEqual([
      ['LIMIT_TOO_HIGH', '/limits/maxParameterGroups'],
      ['LIMIT_TOO_HIGH', '/limits/maxInteractionCells'],
    ]);
  });

  test('says to raise the ceiling for a stored limit that is a number', () => {
    const edited = stored();
    edited.limits.analysisTimeMs = 30_001;
    expect(rejection(edited).diagnostics).toMatchObject([
      {
        message: 'The report asks for analysisTimeMs 30001; this reader allows 30000',
        hint: 'Recomputing would use more resources than allowed. Raise maxLimits when reading only if you trust the report.',
      },
    ]);
  });

  test.each(LIMIT_NAMES.filter((name) => !NULLABLE_LIMITS.includes(name)))(
    'refuses null as the ceiling on %s instead of reading without one',
    (name) => {
      const edited = stored();
      // One more than the default ceiling, which every limit accepts as a value.
      edited.limits[name] = (DEFAULT_LIMITS[name] ?? 0) + 1;
      expect(issues(edited)).toEqual([['LIMIT_TOO_HIGH', `/limits/${name}`]]);
      // The types do not allow null here, but a caller in plain JavaScript can pass it.
      const error = rejection(edited, { maxLimits: { [name]: null } });
      expect(error.code).toBe('INVALID_LIMITS');
      expect(error.diagnostics.map((d) => d.message)).toEqual([
        `Limit "${name}" must be a positive integer; only analysisTimeMs and suggestionWork may be null`,
      ]);
    },
  );

  test('checks the ceiling like any limits, whatever the report holds', () => {
    const misspelt = rejection(stored(), { maxLimits: { maxRawConfiguration: 5 } as never });
    expect(misspelt.code).toBe('INVALID_LIMITS');
    expect(misspelt.diagnostics[0]).toMatchObject({
      code: 'UNKNOWN_LIMIT',
      message: 'Unknown limit "maxRawConfiguration"',
    });
    expect(rejection(stored(), { maxLimits: { maxInteractions: 1.5 } }).code).toBe(
      'INVALID_LIMITS',
    );
    expect(rejection({}, { maxLimits: { analysisTimeMs: 0 } }).code).toBe('INVALID_LIMITS');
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
    const read = readReport(parseJson(text), { maxLimits: limits });
    // Compared as text: the comparison of the values themselves would nest as deep.
    expect(formatReport(read) === text).toBe(true);
  });

  test('stops as incomplete when the embedded limits are too low to recompute', () => {
    const edited = stored();
    edited.limits.maxInteractions = 10;
    expect(rejection(edited).code).toBe('ANALYSIS_INCOMPLETE');
  });

  test('refuses, as over a limit, a model larger than the embedded limits allow', () => {
    const fewer = stored();
    fewer.limits.maxParameters = 2;
    const error = rejection(fewer);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      ['TOO_MANY_PARAMETERS', '/model/parameters', { name: 'maxParameters', needed: 3 }],
    ]);
    const smaller = stored();
    smaller.limits.maxRawConfigurations = 7;
    expect(rejection(smaller).diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      [
        'RAW_CONFIGURATIONS_EXCEEDED',
        '/model/parameters',
        { name: 'maxRawConfigurations', needed: 8 },
      ],
    ]);
  });

  test('places a limit error of the embedded model where the model is in the report', () => {
    const shallow = stored();
    shallow.limits.maxConstraintDepth = 1;
    const error = rejection(shallow);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['CONSTRAINT_TOO_DEEP', '/model/constraints/0/rule/implies/0'],
    ]);
    // The same diagnostic is at the same place when the report has another error as well.
    const broken = stored();
    broken.limits.maxConstraintDepth = 1;
    (broken.model as { strength: number }).strength = 0;
    expect(issues(broken)).toEqual([
      ['UNSUPPORTED_STRENGTH', '/model/strength'],
      ['CONSTRAINT_TOO_DEEP', '/model/constraints/0/rule/implies/0'],
    ]);
    // A diagnostic that is about no place in the model stays without a path.
    const fewGroups = stored();
    fewGroups.limits.maxParameterGroups = 5;
    expect(rejection(fewGroups).diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['PARAMETER_GROUPS_EXCEEDED', undefined],
    ]);
  });

  test('reads a report whatever its limit on valid configurations, since measuring keeps none', () => {
    const edited = stored();
    edited.limits.maxValidConfigurations = 2;
    expect(readReport(edited).universe.validConfigurations).toBe(6);
  });
});
