import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EXIT, exitCodeFor, renderError } from '../../../src/cli/exit.js';
import type { Diagnostic } from '../../../src/errors.js';
import { NwiseKitError } from '../../../src/errors.js';
import { outOfMemory } from '../../../src/memory.js';
import { exampleDir, runCli } from './helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('renderError', () => {
  test.each([
    'Array buffer allocation failed',
    'Invalid typed array length: 9007199254740992',
    'Invalid string length',
  ])('prints the allocation failure "%s" as out of memory', (message) => {
    const error = new RangeError(message);
    expect(renderError(error)).toBe(
      `nwise-kit: out of memory: ${message}. Lower the limits you raised or reduce the model.\n`,
    );
    expect(exitCodeFor(error)).toBe(EXIT.incomplete);
  });

  test('keeps an exhausted call stack and other defects as internal errors', () => {
    expect(renderError(new RangeError('Maximum call stack size exceeded'))).toBe(
      'nwise-kit: internal error: Maximum call stack size exceeded\n',
    );
    expect(renderError(new RangeError('Invalid array length'))).toBe(
      'nwise-kit: internal error: Invalid array length\n',
    );
    // The same words in an error of another kind are not an allocation failure.
    expect(renderError(new Error('Invalid string length'))).toBe(
      'nwise-kit: internal error: Invalid string length\n',
    );
  });

  test('prints an out-of-memory error from the engine with its hint', () => {
    const error = outOfMemory('the interaction tables', 'Lower the strength.');
    expect(renderError(error)).toBe(
      'nwise-kit: ANALYSIS_INCOMPLETE: Not enough memory for the interaction tables\n' +
        '  error OUT_OF_MEMORY: Not enough memory for the interaction tables; no partial result is reported\n' +
        '    hint: Lower the strength.\n',
    );
    expect(exitCodeFor(error)).toBe(EXIT.incomplete);
  });

  test('ends a limit error with the options that raise each limit it names', () => {
    const stop = (name?: string, needed?: number): Diagnostic => ({
      code: 'STOP',
      severity: 'error',
      message: 'm',
      ...(name === undefined
        ? {}
        : { limit: { name, ...(needed === undefined ? {} : { needed }) } }),
    });
    const lastLine = (...diagnostics: Diagnostic[]): string | undefined =>
      renderError(new NwiseKitError('LIMIT_EXCEEDED', 'Too large', diagnostics))
        .split('\n')
        .at(-2);
    // One option for each limit, in the order they come, with the largest value given for it.
    expect(
      lastLine(
        stop('maxConstraintDepth', 40),
        stop('maxRawConfigurations', Number.MAX_SAFE_INTEGER),
        stop(),
        stop('maxConstraintDepth', 48),
        stop('maxConstraintDepth', 36),
      ),
    ).toBe(
      'Raise with: --limit maxConstraintDepth=48 --limit maxRawConfigurations=9007199254740991',
    );
    // A limit whose need is not known gets a placeholder, which says when none is a value.
    expect(lastLine(stop('maxConstraintNodes'), stop('analysisTimeMs'))).toBe(
      'Raise with: --limit maxConstraintNodes=<n> --limit analysisTimeMs=<n|none>',
    );
    // A value that one diagnostic knows stays, whichever of them comes first.
    const twelve = 'Raise with: --limit maxInteractions=12';
    expect(lastLine(stop('maxInteractions'), stop('maxInteractions', 12))).toBe(twelve);
    expect(lastLine(stop('maxInteractions', 12), stop('maxInteractions'))).toBe(twelve);
    // A diagnostic that names no limit is one that no limit resolves.
    expect(lastLine(stop())).toBe('  error STOP: m');
  });

  test('prints what comes with an error without being one as a note, and takes no value from it', () => {
    const note: Diagnostic = { code: 'RECORDED', severity: 'warning', message: 'm', hint: 'h' };
    expect(renderError(new NwiseKitError('LIMIT_EXCEEDED', 'Too large', [note]))).toBe(
      'nwise-kit: LIMIT_EXCEEDED: Too large\n  note RECORDED: m\n    hint: h\n',
    );
  });
});

describe('nwise-kit on a machine too small for the model', () => {
  test('exits 3 with the reason and a hint instead of an internal error', () => {
    const dir = exampleDir('golden', ['model.json', 'cases.json']);
    vi.spyOn(os, 'totalmem').mockReturnValue(16);
    const model = join(dir, 'model.json');
    const result = runCli('analyze', '--model', model, '--cases', join(dir, 'cases.json'));
    expect(result.code).toBe(3);
    expect(result.stdout).toBe('');
    const lines = result.stderr.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      `nwise-kit: ANALYSIS_INCOMPLETE: ${model}: Not enough memory for the interaction tables`,
    );
    expect(lines[1]).toMatch(
      /^ {2}error OUT_OF_MEMORY: Not enough memory for the interaction tables: about .*; no partial result is reported$/,
    );
    expect(lines[2]).toBe('    hint: Lower the strength, or reduce parameters or domain values.');
  });

  test('refuses at once a search that the raised limits allow and the memory does not', () => {
    const dir = exampleDir('golden', ['model.json']);
    const model = join(dir, 'model.json');
    const names = Array.from({ length: 31 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const parameters = Object.fromEntries(names.map((name) => [name, [0, 1]]));
    writeFileSync(model, JSON.stringify({ schemaVersion: 1, id: 'wide', strength: 2, parameters }));
    const generate = (...limits: string[]) =>
      runCli('generate', '--model', model, '--out', join(dir, 'out.json'), ...limits);
    const raise = generate().stderr.split('\n').at(-2) ?? '';
    expect(raise).toBe(
      'Raise with: --limit maxRawConfigurations=2147483648 --limit maxValidConfigurations=2147483648',
    );
    vi.spyOn(os, 'totalmem').mockReturnValue(8 * 2 ** 30);
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(0);
    // The time limit only ends a run that did start; a refusal before it never looks at the clock.
    const result = generate(...raise.split(' ').slice(2), '--limit', 'analysisTimeMs=2000');
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(
      `nwise-kit: ANALYSIS_INCOMPLETE: ${model}: Not enough memory for the valid configurations\n` +
        '  error OUT_OF_MEMORY: Not enough memory for the valid configurations: about 32769 MiB are needed, more than four fifths of the 8192 MiB this machine has; no partial result is reported\n' +
        '    hint: Reduce the model or lower maxValidConfigurations.\n',
    );
  });
});
