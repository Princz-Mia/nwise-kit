import { describe, expect, test } from 'vitest';
import { EXIT, exitCodeFor, renderError } from '../../../src/cli/exit.js';
import { outOfMemory } from '../../../src/memory.js';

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
