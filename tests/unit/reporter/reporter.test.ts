import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { TestCase, Vitest } from 'vitest/node';
import { matrixHash, modelHash } from '../../../src/model/canonical.js';
import { validateCases } from '../../../src/model/cases.js';
import { validateModel } from '../../../src/model/validate-model.js';
import type { Manifest } from '../../../src/reporter/index.js';
import { NwiseKitReporter } from '../../../src/reporter/index.js';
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

function suite(input: { readonly id: string }, cases: Suite['cases']): Suite {
  const model = validateModel(input);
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
}

/** Runs the reporter under `root` over one passed test per matrix. */
function runReporter(root: string): { readonly runId: string; readonly output: () => string } {
  let output = '';
  let runId = '';
  const reporter = new NwiseKitReporter({ outputDir: 'out', write: (text) => (output += text) });
  reporter.onInit({
    config: { root, testNamePattern: undefined },
    provide: (_key: string, handshake: Handshake) => {
      runId = handshake.runId;
    },
  } as unknown as Vitest);
  for (const matrix of suites) {
    reporter.onTestCaseResult(passedTest(matrix, runId));
  }
  reporter.onTestRunEnd([], [], 'passed');
  return { runId, output: () => output };
}

/** Runs the reporter and reads back what it wrote. */
function report(): Run {
  const root = mkdtempSync(join(tmpdir(), 'nwise-kit-reporter-'));
  const { runId, output } = runReporter(root);
  const directory = join(root, 'out', runId);
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Manifest;
  return { manifest, files: readdirSync(directory).sort(), output: output() };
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

  test('says so when the manifest itself is too long to write', () => {
    failIndentedJson((value) => Object.hasOwn(value as object, 'reports'));
    const root = mkdtempSync(join(tmpdir(), 'nwise-kit-reporter-'));
    const { runId, output } = runReporter(root);
    expect(output()).toContain(
      'nwise-kit: could not write runtime reports: The manifest is too large to write as one JSON file\n',
    );
    // The reports were written before the manifest was tried.
    expect(readdirSync(join(root, 'out', runId)).sort()).toEqual(
      suites.map((matrix) => `${matrix.matrixHash}.json`).sort(),
    );
  });
});
