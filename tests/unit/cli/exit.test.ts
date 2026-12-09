import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EXIT, exitCodeFor, renderError } from '../../../src/cli/exit.js';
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
});
