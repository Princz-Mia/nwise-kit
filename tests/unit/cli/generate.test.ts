import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { failIndentedJson } from '../../support/json.js';
import { exampleDir, runCli } from './helpers.js';

let dir: string;
let model: string;
let out: string;

beforeEach(() => {
  dir = exampleDir('os-cpu-protocol', ['model.json']);
  model = join(dir, 'model.json');
  out = join(dir, 'generated.json');
});

function generate(...extra: string[]) {
  return runCli('generate', '--model', model, '--out', out, ...extra);
}

function writtenIds(path = out): string[] {
  const matrix = JSON.parse(readFileSync(path, 'utf8')) as { cases: { id: string }[] };
  return matrix.cases.map((c) => c.id);
}

/** Rewrites the copied model with another strength. */
function setStrength(strength: number): void {
  const input = JSON.parse(readFileSync(model, 'utf8')) as Record<string, unknown>;
  writeFileSync(model, JSON.stringify({ ...input, strength }));
}

describe('nwise-kit generate', () => {
  test('writes a pairwise suite that an analysis confirms', () => {
    const result = generate();
    expect(result.code).toBe(0);
    // A matrix that reaches its target is followed by no advice.
    expect(result.stdout).toBe(
      'Model os-cpu-protocol, strength 2, target 100%\n' +
        'Cases: 0 existing, 4 added\n' +
        'Coverage: 0/12 (0.00%) before, 12/12 (100.00%) with the added cases\n' +
        `\nMatrix written to ${out}\n`,
    );
    expect(writtenIds()).toEqual([
      'suggested-001',
      'suggested-002',
      'suggested-003',
      'suggested-004',
    ]);
    const analysed = runCli('analyze', '--model', model, '--cases', out);
    expect(analysed.stdout).toContain('declared  12/12 (100.00%)');
  });

  test.each([
    [1, 2, '6/6'],
    [2, 4, '12/12'],
    [3, 8, '8/8'],
  ])('at strength %i writes %i cases', (strength, cases, coverage) => {
    setStrength(strength);
    expect(generate().code).toBe(0);
    expect(writtenIds()).toHaveLength(cases);
    const analysed = runCli('analyze', '--model', model, '--cases', out);
    expect(analysed.stdout).toContain(`declared  ${coverage} (100.00%)`);
  });

  test('searches 117,649 configurations with no option, and not under a limit of 100,000', () => {
    const names = Array.from({ length: 6 }, (_, i) => `p${String(i)}`);
    const parameters = Object.fromEntries(names.map((name) => [name, [0, 1, 2, 3, 4, 5, 6]]));
    writeFileSync(model, JSON.stringify({ schemaVersion: 1, id: 'six', strength: 2, parameters }));
    const result = generate();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      'Cases: 0 existing, 63 added\n' +
        'Coverage: 0/735 (0.00%) before, 735/735 (100.00%) with the added cases\n',
    );
    const limited = generate('--force', '--limit', 'maxValidConfigurations=100000');
    expect(limited.code).toBe(3);
    expect(limited.stderr).toContain(
      'The model has 117649 valid configurations, which a search keeps at 16 bytes each (about 2 MiB); the limit is 100000\n',
    );
  });

  test('adds as many cases as the target needs, without a default cap', () => {
    const checkout = exampleDir('checkout', ['model.json']);
    const checkoutModel = join(checkout, 'model.json');
    const input = JSON.parse(readFileSync(checkoutModel, 'utf8')) as Record<string, unknown>;
    writeFileSync(checkoutModel, JSON.stringify({ ...input, strength: 4 }));
    const target = join(checkout, 'all.json');
    const result = runCli('generate', '--model', checkoutModel, '--out', target);
    expect(result.code).toBe(0);
    // 24 configurations, of which the four with a guest on the premium plan are invalid.
    expect(writtenIds(target)).toHaveLength(20);
  });

  test('keeps existing cases and adds only what they miss', () => {
    const golden = exampleDir('golden', ['model.json', 'cases.json']);
    const combined = join(golden, 'combined.json');
    const result = runCli(
      'generate',
      '--model',
      join(golden, 'model.json'),
      '--cases',
      join(golden, 'cases.json'),
      '--out',
      combined,
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Cases: 2 existing, 3 added');
    expect(result.stdout).toContain('Coverage: 6/11 (54.55%) before, 11/11 (100.00%)');
    expect(writtenIds(combined).slice(2)).toEqual([
      'suggested-001',
      'suggested-002',
      'suggested-003',
    ]);
  });

  test('writes a partial matrix and exits 1 when the case budget ends first', () => {
    const result = generate('--max-new-cases', '2');
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      'Target not reached: --max-new-cases was reached before the target. Still missing: 6\n' +
        `\nMatrix written to ${out}\n` +
        'To add more: nwise-kit generate --model <model> --cases <this file> --out <a new file>\n',
    );
    expect(writtenIds()).toHaveLength(2);
    // The run that goes on needs the limits of this one, so they are repeated.
    const limits = ['--limit', 'maxParameters=3', '--limit=suggestionWork=none'];
    const raised = generate('--max-new-cases', '2', '--force', ...limits);
    expect(raised.stdout.split('\n').at(-2)).toBe(
      'To add more: nwise-kit generate --model <model> --cases <this file> --out <a new file> --limit maxParameters=3 --limit suggestionWork=none',
    );
  });

  test('stops at the time limit with the cases chosen so far, and goes on from them', () => {
    const whole = join(dir, 'whole.json');
    expect(runCli('generate', '--model', model, '--out', whole).code).toBe(0);
    // A clock that is a millisecond further each time it is looked at.
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time++);
    const stopped = generate('--limit', 'analysisTimeMs=3');
    vi.restoreAllMocks();
    expect(stopped).toEqual({
      code: 1,
      stderr: '',
      stdout:
        'Model os-cpu-protocol, strength 2, target 100%\n' +
        'Cases: 0 existing, 2 added\n' +
        'Coverage: 0/12 (0.00%) before, 6/12 (50.00%) with the added cases\n' +
        'Target not reached: the analysisTimeMs limit passed before the target. Still missing: 6\n' +
        `\nMatrix written to ${out}\n` +
        'Raise with: --limit analysisTimeMs=<n|none>\n',
    });
    const rest = join(dir, 'rest.json');
    const more = runCli('generate', '--model', model, '--cases', out, '--out', rest);
    expect(more.code).toBe(0);
    expect(more.stdout).toContain('Cases: 2 existing, 2 added');
    // The two runs together wrote what the run that was not stopped wrote.
    expect(readFileSync(rest, 'utf8')).toBe(readFileSync(whole, 'utf8'));
    // With every interaction covered there is nothing to add, and the matrix says so.
    const again = runCli('generate', '--model', model, '--cases', rest, '--out', out, '--force');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain(`\nNo case was added. Matrix written to ${out}\n`);
    expect(again.stdout).not.toContain('To add more');
  });

  test('says to raise the limit, not to go on, when a limit stops the search after a case', () => {
    const work = ['--limit', 'suggestionWork=3'];
    const stopped = generate(...work);
    expect(stopped.code).toBe(1);
    expect(stopped.stdout).toContain('Cases: 0 existing, 1 added');
    expect(stopped.stdout.split('\n').slice(-3)).toEqual([
      `Matrix written to ${out}`,
      'Raise with: --limit suggestionWork=<n|none>',
      '',
    ]);
    // Under the same limit a run that starts from the case cannot pay for its first choice.
    const more = runCli('generate', '--model', model, '--cases', out, ...work, '--out', out + '2');
    expect(more.code).toBe(1);
    expect(more.stdout).toContain('Cases: 1 existing, 0 added');
  });

  test('says to raise the limit, not to go on, when a limit stops the search before any case', () => {
    const result = generate('--limit', 'suggestionWork=1');
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      'Target not reached: the suggestionWork limit ran out before the target. Still missing: 12\n' +
        `\nNo case was added. Matrix written to ${out}\n` +
        'Raise with: --limit suggestionWork=<n|none>\n',
    );
    expect(result.stdout).not.toContain('To add more');
    expect(writtenIds()).toEqual([]);
    expect(generate('--force', '--limit', 'suggestionWork=none').code).toBe(0);
  });

  test('names the model file and the option to paste when the model is over a limit', () => {
    expect(generate('--limit', 'maxValidConfigurations=4')).toEqual({
      code: 3,
      stdout: '',
      stderr:
        `nwise-kit: LIMIT_EXCEEDED: ${model}: The model is larger than the limits allow\n` +
        '  error VALID_CONFIGURATIONS_EXCEEDED: The model has 8 valid configurations, which a search keeps at 16 bytes each (about 1 MiB); the limit is 4\n' +
        '    hint: Raise maxValidConfigurations to at least 8, or remove parameters or values.\n' +
        'Raise with: --limit maxValidConfigurations=8\n',
    });
    expect(readdirSync(dir)).toEqual(['model.json']);
    expect(generate('--limit', 'maxValidConfigurations=8').code).toBe(0);
  });

  test('stops at a lower target', () => {
    const result = generate('--target', '50');
    expect(result.code).toBe(0);
    expect(writtenIds()).toHaveLength(2);
    // The target is met, so the pairs still missing call for no advice.
    expect(result.stdout.split('\n').slice(-3)).toEqual(['', `Matrix written to ${out}`, '']);
  });

  test.each([
    [['--max-new-cases', '0'], 'Invalid --max-new-cases "0"'],
    [['--target', '101'], 'INVALID_ARGUMENTS'],
    [['--basis', 'observed'], "Unknown option '--basis'"],
  ])('rejects %j', (extra, message) => {
    const result = generate(...extra);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
  });

  test('requires --model and --out', () => {
    expect(runCli('generate', '--out', out).stderr).toContain('Missing --model');
    const result = runCli('generate', '--model', model);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Missing --out');
  });

  test('refuses to replace an existing file without --force, and never an input', () => {
    expect(generate().code).toBe(0);
    expect(generate().code).toBe(2);
    expect(generate('--force').code).toBe(0);
    const before = readFileSync(model, 'utf8');
    const overInput = runCli('generate', '--model', model, '--out', model, '--force');
    expect(overInput.code).toBe(2);
    expect(overInput.stderr).toContain('OUTPUT_IS_INPUT');
    expect(readFileSync(model, 'utf8')).toBe(before);
  });

  test('exits 3 and writes nothing when the matrix is too long for one text', () => {
    failIndentedJson();
    const result = generate();
    vi.restoreAllMocks();
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(
      'nwise-kit: ANALYSIS_INCOMPLETE: The matrix is too large to write as one JSON file\n' +
        '  error OUTPUT_TOO_LARGE: The matrix is too large to write as one JSON file\n' +
        '    hint: No limit changes this (the ceiling is about 512 MB of text). Ask for fewer new cases or shorten names.\n',
    );
    expect(readdirSync(dir)).toEqual(['model.json']);
  });

  test('shows help and exits 0', () => {
    const result = runCli('generate', '--help');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: nwise-kit generate');
  });
});
