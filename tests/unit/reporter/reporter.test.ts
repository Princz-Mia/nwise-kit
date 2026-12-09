import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { TestCase, Vitest } from 'vitest/node';
import { NwiseKitError } from '../../../src/errors.js';
import { matrixHash, modelHash } from '../../../src/model/canonical.js';
import { validateCases } from '../../../src/model/cases.js';
import type { Limits } from '../../../src/model/limits.js';
import { DEFAULT_LIMITS } from '../../../src/model/limits.js';
import { validateModel } from '../../../src/model/validate-model.js';
import type { Manifest } from '../../../src/reporter/index.js';
import { NwiseKitReporter, REPORTER_ANALYSIS_TIME_MS } from '../../../src/reporter/index.js';
import type { RuntimeReport } from '../../../src/reports/report.js';
import { neutralize } from '../../../src/reports/terminal.js';
import type { CaseMeta, Handshake } from '../../../src/vitest/protocol.js';
import { KEY, PROTOCOL } from '../../../src/vitest/protocol.js';
import { checkout, golden, goldenRows } from '../../fixtures/models.js';
import { failIndentedJson } from '../../support/json.js';

interface Suite {
  readonly id: string;
  readonly model: unknown;
  readonly cases: { id: string; values: Record<string, string | number | boolean> }[];
  readonly modelHash: string;
  readonly matrixHash: string;
}

function suite(
  input: { readonly id: string },
  cases: Suite['cases'],
  limits: Partial<Limits> = {},
): Suite {
  const model = validateModel(input, { ...DEFAULT_LIMITS, ...limits });
  return {
    id: input.id,
    model: input,
    cases,
    modelHash: modelHash(model),
    matrixHash: matrixHash(model, validateCases(cases, model)),
  };
}

/** Two matrices of one case each, in the order the reporter writes them. */
const suites = [
  suite(golden, goldenRows('000')),
  suite(checkout, [
    { id: 'guest', values: { role: 'guest', plan: 'free', newCheckout: false, region: 'EU' } },
  ]),
].sort((a, b) => (a.matrixHash < b.matrixHash ? -1 : 1));

/** One case, all zeros, of a model of `count` parameters with `values` values each. */
function uniform(id: string, count: number, values: number, strength: number): Suite {
  const names = Array.from({ length: count }, (_, i) => `p${String(i).padStart(2, '0')}`);
  const domain = Array.from({ length: values }, (_, v) => v);
  return suite(
    {
      schemaVersion: 1,
      id,
      strength,
      parameters: Object.fromEntries(names.map((name) => [name, domain])),
    } as { readonly id: string },
    [{ id: 'zeros', values: Object.fromEntries(names.map((name) => [name, 0])) }],
    { maxParameters: count },
  );
}

/** A passed test of the one case of `matrix`, as Vitest hands it to a reporter. */
function passedTest(matrix: Suite, runId: string): TestCase {
  const meta: CaseMeta = {
    protocol: PROTOCOL,
    runId,
    modelHash: matrix.modelHash,
    matrixHash: matrix.matrixHash,
    caseId: matrix.cases[0]?.id ?? '',
    registration: { model: matrix.model, cases: matrix.cases },
    checkpoints: [0],
    late: 0,
    workerId: '1',
  };
  return {
    id: `test-${matrix.id}`,
    fullName: `covers ${matrix.id}`,
    meta: () => ({ [KEY]: meta }),
    result: () => ({ state: 'passed' }),
    options: { mode: 'run' },
    diagnostic: () => ({ retryCount: 0 }),
    location: undefined,
    module: { moduleId: 'matrix.test.ts' },
  } as unknown as TestCase;
}

interface Run {
  readonly manifest: Manifest;
  readonly files: string[];
  readonly output: string;
  /** The reports the manifest lists, in its order. */
  readonly reports: RuntimeReport[];
}

/** Runs the reporter under `root` over one passed test per matrix. */
function runReporter(
  root: string,
  matrices: readonly Suite[] = suites,
  limits?: Partial<Limits>,
): { readonly handshake: Handshake; readonly output: () => string } {
  let output = '';
  let provided: Handshake | undefined;
  const reporter = new NwiseKitReporter({
    outputDir: 'out',
    write: (text) => (output += text),
    ...(limits === undefined ? {} : { limits }),
  });
  reporter.onInit({
    config: { root, testNamePattern: undefined },
    provide: (_key: string, handshake: Handshake) => {
      provided = handshake;
    },
  } as unknown as Vitest);
  const handshake = provided as Handshake;
  for (const matrix of matrices) {
    reporter.onTestCaseResult(passedTest(matrix, handshake.runId));
  }
  reporter.onTestRunEnd([], [], 'passed');
  return { handshake, output: () => output };
}

/** Runs the reporter and reads back what it wrote. */
function report(matrices: readonly Suite[] = suites, limits?: Partial<Limits>): Run {
  const root = mkdtempSync(join(tmpdir(), 'nwise-kit-reporter-'));
  const { handshake, output } = runReporter(root, matrices, limits);
  const directory = join(root, 'out', handshake.runId);
  const read = (file: string): unknown => JSON.parse(readFileSync(join(directory, file), 'utf8'));
  const manifest = read('manifest.json') as Manifest;
  const reports = manifest.reports.map((entry) => read(entry.report) as RuntimeReport);
  return { manifest, files: readdirSync(directory).sort(), output: output(), reports };
}

/** Makes every look at the clock find it `step` ms later than the look before. */
function stepClock(step: number): void {
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (time += step));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NwiseKitReporter', () => {
  test('writes one report per matrix and a manifest that lists them', () => {
    const run = report();
    expect(run.manifest.errors).toEqual([]);
    expect(run.manifest.reports.map((entry) => entry.report)).toEqual(
      suites.map((matrix) => `${matrix.matrixHash}.json`),
    );
    expect(run.files).toEqual(
      [...suites.map((matrix) => `${matrix.matrixHash}.json`), 'manifest.json'].sort(),
    );
  });

  test('keeps the other reports and the manifest when one report is too long to write', () => {
    const [first, second] = suites as [Suite, Suite];
    failIndentedJson((value) => (value as { model?: { id?: unknown } }).model?.id === first.id);
    const run = report();
    const problem = `Matrix ${first.matrixHash.slice(0, 12)}: The report is too large to write as one JSON file`;
    expect(run.manifest.errors).toEqual([problem]);
    expect(run.manifest.reports).toEqual([
      {
        modelId: second.id,
        matrixHash: second.matrixHash,
        runtimeComplete: true,
        report: `${second.matrixHash}.json`,
      },
    ]);
    expect(run.files).toEqual([`${second.matrixHash}.json`, 'manifest.json'].sort());
    expect(run.output).toContain(
      `nwise-kit: ${problem}\n  error OUTPUT_TOO_LARGE: The report is too large to write as one JSON file\n`,
    );
    expect(run.output).not.toContain('could not write runtime reports');
  });

  test('keeps in the manifest the count and the limit of every limit a model passes', () => {
    const [first] = suites as [Suite, Suite];
    const wide = uniform('wide', 31, 2, 2);
    const strong = uniform('strong', 19, 2, 19);
    const run = report([wide, first, strong]);
    const refused = 'The model is larger than the limits allow';
    expect([...run.manifest.errors].sort()).toEqual(
      [
        `Matrix ${wide.matrixHash.slice(0, 12)}: ${refused}: The model has 2147483648 raw configurations; the limit is 1000000000`,
        `Matrix ${strong.matrixHash.slice(0, 12)}: ${refused}: Strength 19 over 19 parameters needs 524287 parameter groups; the limit is 131072. The parameter groups have 1162261466 value combinations; the limit is 67108864. The model has 524288 valid interactions; the limit is 500000`,
      ].sort(),
    );
    expect(run.manifest.reports.map((entry) => entry.modelId)).toEqual([first.id]);
    // The console has the same in the usual layout, with the hints.
    expect(run.output).toContain(
      `nwise-kit: Matrix ${wide.matrixHash.slice(0, 12)}: ${refused}\n` +
        '  error RAW_CONFIGURATIONS_EXCEEDED: /parameters: The model has 2147483648 raw configurations; the limit is 1000000000\n' +
        '    hint: Raise maxRawConfigurations to at least 2147483648, or remove parameters or values.\n' +
        'Raise with: new NwiseKitReporter({ limits: { maxRawConfigurations: 2147483648 } })\n',
    );
    expect(run.output).toContain(
      'Raise with: new NwiseKitReporter({ limits: { maxParameterGroups: 524287, maxInteractionCells: 1162261466, maxInteractions: 524288 } })\n',
    );
  });

  test('hands the test files its limits: the defaults, and five minutes of its own', () => {
    const root = mkdtempSync(join(tmpdir(), 'nwise-kit-reporter-'));
    expect(REPORTER_ANALYSIS_TIME_MS).toBe(300_000);
    expect(runReporter(root, []).handshake).toEqual({
      protocol: 2,
      runId: expect.any(String) as string,
      limits: { ...DEFAULT_LIMITS, analysisTimeMs: 300_000 },
    });
    const given = { maxParameters: 22, analysisTimeMs: null };
    expect(runReporter(root, [], given).handshake.limits).toEqual({ ...DEFAULT_LIMITS, ...given });
    expect(runReporter(root, [], { analysisTimeMs: 7 }).handshake.limits.analysisTimeMs).toBe(7);
    // A limit the object only inherits is not a given one, for the time as for the others.
    const inherited = Object.create({ analysisTimeMs: 7, maxParameters: 22 }) as Partial<Limits>;
    expect(runReporter(root, [], inherited).handshake.limits).toEqual({
      ...DEFAULT_LIMITS,
      analysisTimeMs: 300_000,
    });
  });

  test.each([null, 5, { maxParameters: 0 }, { maxParameters: null }, { maxParamaters: 30 }])(
    'refuses the limits %j when it is made, before any test runs',
    (limits) => {
      const make = (): unknown => new NwiseKitReporter({ limits: limits as Partial<Limits> });
      expect(make).toThrow(NwiseKitError);
      expect(make).toThrow('Invalid resource limits');
    },
  );

  test('analyses a model under a raised limit, and says how to raise it otherwise', () => {
    const wide = uniform('wide', 66, 1, 2);
    const raised = report([wide], { maxParameters: 66 });
    expect(raised.manifest.errors).toEqual([]);
    expect(raised.reports.map((r) => [r.model.id, r.metrics.passed?.percentage])).toEqual([
      ['wide', 100],
    ]);
    // The report records the limits it was made with, the time limit of the reporter among them.
    expect(raised.reports[0]?.limits).toEqual({
      ...DEFAULT_LIMITS,
      maxParameters: 66,
      analysisTimeMs: 300_000,
    });

    const refused = report([wide]);
    expect(refused.manifest.reports).toEqual([]);
    expect(refused.output).toContain(
      '  error TOO_MANY_PARAMETERS: /parameters: The model has 66 parameters; the limit is 64\n' +
        '    hint: Raise maxParameters to at least 66, or remove parameters.\n' +
        'Raise with: new NwiseKitReporter({ limits: { maxParameters: 66 } })\n',
    );
  });

  test('stops one matrix at the time limit, names the option and keeps the other reports', () => {
    const [first] = suites as [Suite, Suite];
    const slow = uniform('slow', 10, 3, 2);
    stepClock(1);
    const run = report([slow, first], { analysisTimeMs: 20 });
    const stopped = `Matrix ${slow.matrixHash.slice(0, 12)}: The run did not finish within 20 ms (analysisTimeMs)`;
    expect(run.manifest.errors).toEqual([stopped]);
    expect(run.manifest.reports.map((entry) => entry.modelId)).toEqual([first.id]);
    expect(run.output).toContain(
      `nwise-kit: ${stopped}\n` +
        '  error ANALYSIS_TIME_EXCEEDED: The run did not finish within 20 ms (analysisTimeMs); no partial result is reported\n' +
        '    hint: Reduce the model, or raise analysisTimeMs or switch it off.\n' +
        'Raise with: new NwiseKitReporter({ limits: { analysisTimeMs: <n|null> } })\n',
    );
  });

  test('says now and then how far a long analysis is, and nothing during a short one', () => {
    expect(report().output).not.toMatch(/enumerating|measuring/);
    stepClock(1000);
    const run = report([uniform('slow', 10, 3, 2)], { analysisTimeMs: null });
    expect(run.manifest.errors).toEqual([]);
    // Each look at the clock is a second on: a line after ten, then one every thirty.
    const lines = run.output.split('\n').filter((line) => /enumerating|measuring/.test(line));
    expect(lines.slice(0, 2)).toEqual([
      'nwise-kit: 10 s, enumerating 1% of 59049 configurations, 740 valid',
      'nwise-kit: 40 s, enumerating 5% of 59049 configurations, 2960 valid',
    ]);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      expect(line).toMatch(/^nwise-kit: [0-9 mins]+, enumerating \d+% of 59049 configurations/);
    }
    // They are lines of a log: nothing is drawn over or removed.
    const text = run.output.replaceAll('\n', '');
    expect(neutralize(text)).toBe(text);
  });

  test('counts the time on those lines for each matrix, as its time limit is counted', () => {
    const slow = [uniform('slow', 10, 3, 2), uniform('slower', 10, 3, 2)];
    const following = (limits: Partial<Limits>): string[] =>
      report(slow, limits)
        .output.split('\n')
        .filter((line) => /enumerating|measuring|did not finish/.test(line))
        .map((line) => line.replace(/Matrix [0-9a-f]+/, 'Matrix'));
    stepClock(1000);
    // Both are stopped at twenty seconds, each after the line of its own tenth.
    const stopped = [
      'nwise-kit: 10 s, enumerating 1% of 59049 configurations, 740 valid',
      'nwise-kit: Matrix: The run did not finish within 20000 ms (analysisTimeMs)',
      '  error ANALYSIS_TIME_EXCEEDED: The run did not finish within 20000 ms (analysisTimeMs); no partial result is reported',
    ];
    expect(following({ analysisTimeMs: 20_000 })).toEqual([...stopped, ...stopped]);
    // With no limit the second matrix starts again at ten seconds, then forty.
    const lines = following({ analysisTimeMs: null });
    const half = lines.length / 2;
    expect(lines.slice(half)).toEqual(lines.slice(0, half));
    expect(lines.slice(half, half + 2)).toEqual([
      'nwise-kit: 10 s, enumerating 1% of 59049 configurations, 740 valid',
      'nwise-kit: 40 s, enumerating 5% of 59049 configurations, 2960 valid',
    ]);
  });

  test('says so when the manifest itself is too long to write', () => {
    failIndentedJson((value) => Object.hasOwn(value as object, 'reports'));
    const root = mkdtempSync(join(tmpdir(), 'nwise-kit-reporter-'));
    const { handshake, output } = runReporter(root);
    expect(output()).toContain(
      'nwise-kit: could not write runtime reports: The manifest is too large to write as one JSON file\n',
    );
    // The reports were written before the manifest was tried.
    expect(readdirSync(join(root, 'out', handshake.runId)).sort()).toEqual(
      suites.map((matrix) => `${matrix.matrixHash}.json`).sort(),
    );
  });
});
