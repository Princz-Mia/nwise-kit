import { describe, expect, test } from 'vitest';
import { CoverageSet } from '../../src/coverage/coverage.js';
import type { Universe } from '../../src/coverage/universe.js';
import { buildUniverse } from '../../src/coverage/universe.js';
import { NwiseKitError } from '../../src/errors.js';
import { allocate, outOfMemory } from '../../src/memory.js';
import { DEFAULT_LIMITS } from '../../src/model/limits.js';
import { validateModel } from '../../src/model/validate-model.js';
import { supplement } from '../../src/suggestions/greedy.js';
import { golden } from '../fixtures/models.js';

function rejection(run: () => unknown): NwiseKitError {
  try {
    run();
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a NwiseKitError');
}

function goldenUniverse(): Universe {
  return buildUniverse(validateModel(golden), DEFAULT_LIMITS, { keepConfigurations: true });
}

describe('allocate', () => {
  test('returns what was made', () => {
    expect(allocate('the table', 'Make it smaller.', () => new Uint8Array(3))).toHaveLength(3);
  });

  test('reports a typed array too long to exist as out of memory', () => {
    const error = rejection(() =>
      allocate('the table', 'Make it smaller.', () => new Uint8Array(2 ** 53)),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the table');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUT_OF_MEMORY',
        severity: 'error',
        message: 'Not enough memory for the table; no partial result is reported',
        hint: 'Make it smaller.',
      },
    ]);
    expect(error).toEqual(outOfMemory('the table', 'Make it smaller.'));
  });

  test.each(['Array buffer allocation failed', 'Invalid string length'])(
    'reports "%s" as out of memory',
    (message) => {
      const error = rejection(() =>
        allocate('the table', 'Make it smaller.', () => {
          throw new RangeError(message);
        }),
      );
      expect(error.diagnostics[0]?.code).toBe('OUT_OF_MEMORY');
    },
  );

  test('passes on an exhausted call stack, which is a RangeError too', () => {
    const dive = (depth: number): number => dive(depth + 1) + 1;
    let thrown: unknown;
    try {
      allocate('the table', 'Make it smaller.', () => dive(0));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RangeError);
    expect(thrown).not.toBeInstanceOf(NwiseKitError);
    expect((thrown as RangeError).message).toBe('Maximum call stack size exceeded');
  });

  test('passes on every other error unchanged', () => {
    const defect = new TypeError('not a function');
    const range = new RangeError('Invalid time value');
    for (const error of [defect, range]) {
      expect(() =>
        allocate('the table', 'Make it smaller.', () => {
          throw error;
        }),
      ).toThrow(error);
    }
  });
});

describe('an analysis that does not fit in memory', () => {
  test('is reported when the order of the candidates cannot be allocated', () => {
    // 2^50 keys of 8 bytes are more than any typed array may hold.
    const universe = { ...goldenUniverse(), validConfigurations: 2 ** 50 };
    const error = rejection(() =>
      supplement(universe, new CoverageSet(universe), 100_000, 5, 1000),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the order of the candidates');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: 'Reduce the model or lower maxValidConfigurations.' },
    ]);
  });
});
