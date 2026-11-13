import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import v8 from 'node:v8';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LIMIT_NAMES } from '../../../src/model/limits.js';
import { createStaticReport, formatReport } from '../../../src/reports/report.js';
import { exampleDir, runCli } from './helpers.js';

let dir: string;
let report: string;

beforeEach(() => {
  dir = exampleDir('golden', ['model.json', 'cases.json']);
  report = join(dir, 'report.json');
  const analysed = runCli(
    'analyze',
    '--model',
    join(dir, 'model.json'),
    '--cases',
    join(dir, 'cases.json'),
    '--json',
    report,
  );
  expect(analysed.code).toBe(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('nwise-kit check', () => {
  test('refuses, with exit code 3, a file of small values that would fill the heap', () => {
    // 120,000 bytes of text hold 40,000 empty objects, about 2.5 MiB once parsed.
    const dense = join(dir, 'dense.json');
    writeFileSync(dense, `[${'{},'.repeat(39_999)}{}]`);
    const real = v8.getHeapStatistics();
    vi.spyOn(v8, 'getHeapStatistics').mockReturnValue({ ...real, heap_size_limit: 24 * 2 ** 20 });
    const result = runCli('check', '--input', dense, '--min-coverage', '0');
    expect(result).toEqual({
      code: 3,
      stdout: '',
      stderr: `nwise-kit: Cannot read ${dense}: going by its first 76%, it is counted as taking about 3 MiB of Node's heap, more than the third of 6 MiB that a file may take; NODE_OPTIONS=--max-old-space-size=8 or more makes room
`,
    });
    // The report of the example is small enough for the same heap.
    expect(
      runCli('check', '--input', report, '--metric', 'declared', '--min-coverage', '0').code,
    ).toBe(0);
  });

  test('exits 0 when declared coverage meets the threshold', () => {
    const result = runCli(
      'check',
      '--input',
      report,
      '--metric',
      'declared',
      '--min-coverage',
      '54.545',
    );
    expect(result).toEqual({
      code: 0,
      stdout: 'PASS: declared coverage 6/11 (54.545%) meets the 54.545% threshold\n',
      stderr: '',
    });
  });

  test('exits 1 when it does not', () => {
    const result = runCli(
      'check',
      '--input',
      report,
      '--metric',
      'declared',
      '--min-coverage',
      '54.546',
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toBe(
      'FAIL: declared coverage 6/11 (54.545%) is below the 54.546% threshold\n',
    );
  });

  test('exits 2 for the default observed metric on a static report, saying what to do', () => {
    const result = runCli('check', '--input', report, '--min-coverage', '95');
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('METRIC_UNAVAILABLE');
    expect(result.stderr).toContain('--metric declared');
    expect(result.stdout).toBe('');
  });

  test('exits 2 for an edited report', () => {
    const stored = JSON.parse(readFileSync(report, 'utf8')) as {
      metrics: { declared: { covered: number } };
    };
    stored.metrics.declared.covered = 11;
    writeFileSync(report, JSON.stringify(stored));
    const result = runCli(
      'check',
      '--input',
      report,
      '--metric',
      'declared',
      '--min-coverage',
      '50',
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(`INVALID_REPORT: ${report}:`);
    expect(result.stderr).toContain('REPORT_INCONSISTENT: /metrics');
  });

  test('exits 3, not 2, for a report whose model is over the limits it is read with', () => {
    const parameters = Object.fromEntries(
      Array.from({ length: 22 }, (_, i) => [`p${String(i)}`, [0]]),
    );
    const wide = createStaticReport({
      model: { schemaVersion: 1, id: 'wide', strength: 2, parameters },
      matrix: { schemaVersion: 1, modelId: 'wide', cases: [] },
      limits: { maxParameters: 22 },
      toolVersion: '9.9.9-test',
    });
    writeFileSync(report, formatReport(wide));
    const check = ['check', '--input', report, '--metric', 'declared', '--min-coverage', '0'];
    expect(runCli(...check)).toEqual({
      code: 3,
      stdout: '',
      stderr:
        `nwise-kit: LIMIT_EXCEEDED: ${report}: The model is larger than the limits allow\n` +
        '  error TOO_MANY_PARAMETERS: /model/parameters: The model has 22 parameters; the limit is 20\n' +
        '    hint: Raise maxParameters to at least 22, or remove parameters.\n' +
        '  note REPORT_LIMITS_HIGHER: /limits/maxParameters: The report was produced with maxParameters 22; it is being read with 20\n' +
        '    hint: This is what the report records and it is not checked; the model may need far less. Go by it only for a report you trust.\n' +
        'Raise with: --limit maxParameters=22\n',
    });
    expect(runCli(...check, '--limit', 'maxParameters=22').code).toBe(0);

    // Whatever a report records of its limits, the options to paste come from the counts taken.
    const huge = Object.fromEntries(LIMIT_NAMES.map((name) => [name, Number.MAX_SAFE_INTEGER]));
    const limits = { ...huge, maxConstraintDepth: 500, analysisTimeMs: null, suggestionWork: null };
    writeFileSync(report, JSON.stringify({ ...wide, limits }));
    const lines = runCli(...check).stderr.split('\n');
    const notes = lines.filter((line) => line.startsWith('  note REPORT_LIMITS_HIGHER: /limits/'));
    expect(notes).toHaveLength(7);
    expect(lines.slice(-2)).toEqual(['Raise with: --limit maxParameters=22', '']);
    // The read stopped at a size, so nothing is said of the time the report had.
    expect(lines.filter((line) => line.includes('analysisTimeMs'))).toEqual([]);
  });

  test('exits 2 for a report whose limits were recorded by another version', () => {
    const stored = JSON.parse(readFileSync(report, 'utf8')) as { limits: Record<string, unknown> };
    delete stored.limits['maxInteractionCells'];
    writeFileSync(report, JSON.stringify(stored));
    const result = runCli(
      'check',
      '--input',
      report,
      '--metric',
      'declared',
      '--min-coverage',
      '0',
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      `nwise-kit: INVALID_REPORT: ${report}: The report has 1 error\n` +
        '  error MISSING_KEY: /limits: The record of limits is missing "maxInteractionCells"\n' +
        '    hint: Regenerate the report with this version.\n',
    );
  });

  test('exits 2 for an unsupported report version', () => {
    const stored = JSON.parse(readFileSync(report, 'utf8')) as { schemaVersion: number };
    stored.schemaVersion = 2;
    writeFileSync(report, JSON.stringify(stored));
    const result = runCli(
      'check',
      '--input',
      report,
      '--metric',
      'declared',
      '--min-coverage',
      '50',
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('UNSUPPORTED_SCHEMA_VERSION');
  });

  test.each([
    [['--input', 'r.json'], 'Missing --min-coverage'],
    [['--min-coverage', '95'], 'Missing --input'],
    [['--input', 'r.json', '--min-coverage', '101'], 'Invalid coverage threshold "101"'],
    [['--input', 'r.json', '--min-coverage', '95.1234'], 'Invalid coverage threshold'],
    [['--input', 'r.json', '--min-coverage', '95', '--metric', 'lines'], 'Unknown metric "lines"'],
  ])('rejects arguments %j with exit 2 before reading files', (args, message) => {
    const result = runCli('check', ...args);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
  });

  test('exits 3 when the report cannot be read', () => {
    const result = runCli(
      'check',
      '--input',
      join(dir, 'absent.json'),
      '--metric',
      'declared',
      '--min-coverage',
      '50',
    );
    expect(result.code).toBe(3);
  });

  test('shows help and exits 0', () => {
    const result = runCli('check', '--help');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: nwise-kit check');
  });
});
