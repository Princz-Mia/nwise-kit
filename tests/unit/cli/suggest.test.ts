import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { createRuntimeReport, formatReport } from '../../../src/reports/report.js';
import { golden } from '../../fixtures/models.js';
import { evidence, rows, testEntry } from '../evidence/helpers.js';
import { exampleDir, runCli } from './helpers.js';

let dir: string;
let model: string;
let cases: string;
let out: string;

beforeEach(() => {
  dir = exampleDir('golden', ['model.json', 'cases.json']);
  model = join(dir, 'model.json');
  cases = join(dir, 'cases.json');
  out = join(dir, 'suggestions.json');
});

function suggest(...extra: string[]) {
  return runCli('suggest', '--model', model, '--cases', cases, '--out', out, ...extra);
}

describe('nwise-kit suggest', () => {
  test('prints and writes the recommendations', () => {
    const result = suggest();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Baseline: 6/11 (54.55%)');
    expect(result.stdout).toContain(
      '  1. add-case: A=0, B=0, C=1\n     +2, projected 8/11 (72.73%)',
    );
    expect(result.stdout).toContain(
      '  3. add-case: A=1, B=1, C=0\n     +1, projected 11/11 (100.00%)',
    );
    expect(result.stdout).toContain('Stopped because the target was reached.');
    const written = JSON.parse(readFileSync(out, 'utf8')) as {
      kind: string;
      toolVersion: string;
      recommendations: { indices: number[] }[];
    };
    expect(written.kind).toBe('suggestions');
    expect(written.toolVersion).toBe('9.9.9-test');
    expect(written.recommendations.map((r) => r.indices.join(''))).toEqual(['001', '010', '110']);
  });

  test('returns a partial list with exit 0, or exit 1 with --require-target', () => {
    const partial = suggest('--max-new-cases', '1');
    expect(partial.code).toBe(0);
    expect(partial.stdout).toContain(
      'Stopped because --max-new-cases was reached before the target.',
    );
    expect(partial.stdout).toContain('Still missing: 3');
    // A limit that stops the search is named like the option that does.
    const short = suggest('--limit', 'suggestionWork=1', '--force');
    expect(short.code).toBe(0);
    expect(short.stdout).toContain(
      'Stopped because the suggestionWork limit ran out before the target.',
    );

    const required = runCli(
      'suggest',
      '--model',
      model,
      '--cases',
      cases,
      '--out',
      join(dir, 'required.json'),
      '--max-new-cases',
      '1',
      '--require-target',
    );
    expect(required.code).toBe(1);
  });

  test('stops at a lower target', () => {
    const result = suggest('--target', '72.727');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('  1. add-case');
    expect(result.stdout).not.toContain('  2. ');
  });

  test('refuses to replace an existing file without --force', () => {
    writeFileSync(out, 'keep');
    expect(suggest().code).toBe(2);
    expect(readFileSync(out, 'utf8')).toBe('keep');
    expect(suggest('--force').code).toBe(0);
  });

  test.each([
    [['--max-new-cases', '0'], 'Invalid --max-new-cases "0"'],
    [['--max-new-cases', '2.5'], 'Invalid --max-new-cases'],
    [['--target', '100.5'], 'Invalid coverage threshold'],
    [['--basis', 'lines'], 'Unknown basis "lines"'],
    [['--basis', 'observed'], 'requires --run'],
    [['--run', 'run.json'], '--run is only used with --basis observed or passed'],
  ])('rejects %j with exit 2', (args, message) => {
    const result = suggest(...args);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
  });

  test('starts from a runtime report and recommends reruns', () => {
    const run = join(dir, 'run.json');
    writeFileSync(
      run,
      formatReport(
        createRuntimeReport({
          model: golden,
          matrix: { schemaVersion: 1, modelId: 'golden', cases: rows },
          evidence: evidence([
            testEntry(rows[0]?.id ?? ''),
            testEntry(rows[1]?.id ?? '', { outcome: 'failed', checkpointAttempts: [] }),
          ]),
          toolVersion: 'test',
        }),
      ),
    );
    writeFileSync(cases, JSON.stringify({ schemaVersion: 1, modelId: 'golden', cases: rows }));
    const result = suggest('--basis', 'observed', '--run', run);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('basis observed from run run-1');
    expect(result.stdout).toContain(`rerun-existing (existing: ${rows[1]?.id ?? ''}, failed)`);
    // The limits of the command hold the reading of the run as well as the search.
    const low = ['--limit', 'maxRawConfigurations=1', '--force'];
    const held = suggest('--basis', 'observed', '--run', run, ...low);
    expect(held.code).toBe(3);
    expect(held.stderr).toContain(`LIMIT_EXCEEDED: ${run}: The model is larger than the limits`);
  });

  test('refuses a static report or an incomplete run as --run', () => {
    const report = join(dir, 'static.json');
    expect(runCli('analyze', '--model', model, '--cases', cases, '--json', report).code).toBe(0);
    const fromStatic = suggest('--basis', 'observed', '--run', report);
    expect(fromStatic.code).toBe(2);
    expect(fromStatic.stderr).toContain('is a static report');

    const incomplete = join(dir, 'incomplete.json');
    writeFileSync(
      incomplete,
      formatReport(
        createRuntimeReport({
          model: golden,
          matrix: { schemaVersion: 1, modelId: 'golden', cases: rows },
          evidence: evidence([testEntry(rows[0]?.id ?? '', { outcome: 'missing' })]),
          toolVersion: 'test',
        }),
      ),
    );
    writeFileSync(cases, JSON.stringify({ schemaVersion: 1, modelId: 'golden', cases: rows }));
    const refused = suggest('--basis', 'passed', '--run', incomplete);
    expect(refused.code).toBe(3);
    // The run is at fault there, not the model, so the model file is not named.
    expect(refused.stderr).toContain('nwise-kit: RUNTIME_INCOMPLETE: Run run-1 is incomplete\n');
  });

  test('refuses a run of another matrix without naming the model file', () => {
    const run = join(dir, 'run.json');
    const matrix = { schemaVersion: 1 as const, modelId: 'golden', cases: rows };
    const complete = evidence(rows.map((row) => testEntry(row.id)));
    writeFileSync(
      run,
      formatReport(
        createRuntimeReport({ model: golden, matrix, evidence: complete, toolVersion: 'test' }),
      ),
    );
    // --cases is still the matrix of the example, which is not the one that was run.
    const result = suggest('--basis', 'observed', '--run', run);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(
      /^nwise-kit: INVALID_EVIDENCE: The runtime evidence has \d+ errors\n/,
    );
    expect(result.stderr).toContain('MATRIX_HASH_MISMATCH');
  });

  test('names the model file and the option to paste when the search stops at a limit', () => {
    const result = suggest('--limit', 'maxValidConfigurations=1');
    expect(result.code).toBe(3);
    const lines = result.stderr.split('\n');
    expect(lines[0]).toBe(
      `nwise-kit: ANALYSIS_INCOMPLETE: ${model}: The model has more than 1 valid configurations (of 8 raw)`,
    );
    // With constraints the count is not known, so the value is one that is always enough.
    expect(lines.at(-2)).toBe('Raise with: --limit maxValidConfigurations=8');
    expect(suggest('--limit', 'maxValidConfigurations=8').code).toBe(0);
  });

  test('builds a pairwise suite from scratch and writes it as a matrix', () => {
    const scratch = exampleDir('os-cpu-protocol', ['model.json']);
    const generated = join(scratch, 'generated.json');
    const result = runCli(
      'suggest',
      '--model',
      join(scratch, 'model.json'),
      '--out',
      join(scratch, 'suggestions.json'),
      '--matrix-out',
      generated,
      '--max-new-cases',
      '20',
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Baseline: 0/12 (0.00%)');
    expect(result.stdout).toContain(`Matrix with 4 added cases written to ${generated}`);
    const matrix = JSON.parse(readFileSync(generated, 'utf8')) as { cases: { id: string }[] };
    expect(matrix.cases.map((c) => c.id)).toEqual([
      'suggested-001',
      'suggested-002',
      'suggested-003',
      'suggested-004',
    ]);
    // The generated matrix is a valid input and covers every pair with four tests.
    const analysed = runCli(
      'analyze',
      '--model',
      join(scratch, 'model.json'),
      '--cases',
      generated,
    );
    expect(analysed.stdout).toContain('declared  12/12 (100.00%)');
  });

  test('appends new cases to the existing ones without reusing an id', () => {
    writeFileSync(
      cases,
      JSON.stringify({
        schemaVersion: 1,
        modelId: 'golden',
        cases: [
          { id: 'suggested-001', values: { A: 0, B: 0, C: 0 } },
          { id: 'all-one', values: { A: 1, B: 1, C: 1 } },
        ],
      }),
    );
    const combined = join(dir, 'combined.json');
    expect(suggest('--matrix-out', combined).code).toBe(0);
    const matrix = JSON.parse(readFileSync(combined, 'utf8')) as { cases: { id: string }[] };
    expect(matrix.cases.map((c) => c.id)).toEqual([
      'suggested-001',
      'all-one',
      'suggested-002',
      'suggested-003',
      'suggested-004',
    ]);
  });

  test('keeps the two outputs apart and requires --cases with --run', () => {
    expect(suggest('--matrix-out', out).stderr).toContain('must be different files');
    expect(suggest('--matrix-out', cases, '--force').stderr).toContain('OUTPUT_IS_INPUT');
    const noCases = runCli(
      'suggest',
      '--model',
      model,
      '--out',
      out,
      '--basis',
      'observed',
      '--run',
      'r.json',
    );
    expect(noCases.code).toBe(2);
    expect(noCases.stderr).toContain('--run needs --cases');
  });

  test('requires --out', () => {
    const result = runCli('suggest', '--model', model, '--cases', cases);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Missing --out');
  });

  test('never writes over an input', () => {
    const before = readFileSync(model, 'utf8');
    const result = runCli('suggest', '--model', model, '--cases', cases, '--out', model, '--force');
    expect(result.code).toBe(2);
    expect(readFileSync(model, 'utf8')).toBe(before);
  });

  test('shows help and exits 0', () => {
    expect(runCli('suggest', '--help')).toMatchObject({ code: 0 });
  });
});
