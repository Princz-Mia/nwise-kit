import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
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

function rejection(input: unknown): NwiseKitError {
  try {
    readReport(input);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected readReport to throw');
}

function issues(input: unknown): [string, string | undefined][] {
  const error = rejection(input);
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

    const badLimits = stored();
    badLimits.limits.maxParameters = 0;
    expect(issues(badLimits)).toEqual([['INVALID_LIMIT', '/limits']]);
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

  test('refuses a report that asks for more parameter groups or cells than the reader', () => {
    const edited = stored();
    edited.limits.maxParameterGroups = 2 ** 17 + 1;
    edited.limits.maxInteractionCells = 2 ** 26 + 1;
    expect(issues(edited)).toEqual([
      ['LIMIT_TOO_HIGH', '/limits/maxParameterGroups'],
      ['LIMIT_TOO_HIGH', '/limits/maxInteractionCells'],
    ]);
  });

  test('stops as incomplete when the embedded limits are too low to recompute', () => {
    const edited = stored();
    edited.limits.maxValidConfigurations = 2;
    expect(rejection(edited).code).toBe('ANALYSIS_INCOMPLETE');
  });
});
