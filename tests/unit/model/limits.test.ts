import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import type { Limits } from '../../../src/model/limits.js';
import {
  DEFAULT_LIMITS,
  LIMIT_HELP,
  LIMIT_NAMES,
  NULLABLE_LIMITS,
  resolveLimits,
} from '../../../src/model/limits.js';

/** The diagnostics of the refusal, as code and message. */
function problems(overrides: unknown): [string, string][] {
  try {
    resolveLimits(overrides as Partial<Limits>);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      expect(error.code).toBe('INVALID_LIMITS');
      return error.diagnostics.map((d) => [d.code, d.message]);
    }
    throw error;
  }
  throw new Error('expected resolveLimits to throw');
}

const sized = LIMIT_NAMES.filter((name) => !NULLABLE_LIMITS.includes(name));

describe('the limits', () => {
  test('name every bound once, with the two that may be switched off last', () => {
    expect(LIMIT_NAMES).toEqual([
      'maxParameters',
      'maxConstraintDepth',
      'maxConstraintNodes',
      'maxRawConfigurations',
      'maxValidConfigurations',
      'maxParameterGroups',
      'maxInteractionCells',
      'maxInteractions',
      'analysisTimeMs',
      'suggestionWork',
    ]);
    expect(LIMIT_NAMES).toEqual(Object.keys(DEFAULT_LIMITS));
    expect(NULLABLE_LIMITS).toEqual(['analysisTimeMs', 'suggestionWork']);
  });

  test('bound the sizes by default, and neither the time of a run nor the work of a search', () => {
    expect(DEFAULT_LIMITS).toEqual({
      maxParameters: 64,
      maxConstraintDepth: 32,
      maxConstraintNodes: 10_000,
      maxRawConfigurations: 1_000_000_000,
      maxValidConfigurations: 20_000_000,
      maxParameterGroups: 2 ** 17,
      maxInteractionCells: 2 ** 26,
      maxInteractions: 500_000,
      analysisTimeMs: null,
      suggestionWork: null,
    });
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });

  test('have one line of help each', () => {
    expect(Object.keys(LIMIT_HELP)).toEqual(LIMIT_NAMES);
    for (const name of LIMIT_NAMES) {
      expect(LIMIT_HELP[name]).toMatch(/^[A-Z][^\n]{10,70}[^.\s]$/);
    }
  });
});

describe('resolveLimits', () => {
  test('applies overrides on top of the defaults', () => {
    expect(resolveLimits()).toEqual(DEFAULT_LIMITS);
    expect(resolveLimits({ maxParameters: 5 })).toEqual({ ...DEFAULT_LIMITS, maxParameters: 5 });
    // A key set to undefined, as plain JavaScript may pass it, keeps the default.
    expect(resolveLimits({ maxParameters: undefined } as never)).toEqual(DEFAULT_LIMITS);
  });

  test('accepts a number or null, for no limit, on time and work', () => {
    const limited = resolveLimits({ analysisTimeMs: 30_000, suggestionWork: 1 });
    expect(limited).toEqual({ ...DEFAULT_LIMITS, analysisTimeMs: 30_000, suggestionWork: 1 });
    const unlimited = resolveLimits({ ...limited, analysisTimeMs: null, suggestionWork: null });
    expect(unlimited).toEqual(DEFAULT_LIMITS);
    expect(Object.keys(unlimited)).toEqual(LIMIT_NAMES);
  });

  test.each(sized)('rejects null for %s', (name) => {
    expect(problems({ [name]: null })).toEqual([
      [
        'INVALID_LIMIT',
        `Limit "${name}" must be a positive integer; only analysisTimeMs and suggestionWork may be null`,
      ],
    ]);
  });

  test.each([0, -1, 1.5, 2 ** 53, Number.NaN, Infinity, '5', true])(
    'rejects %j as a limit',
    (value) => {
      expect(problems({ maxParameters: value })).toEqual([
        ['INVALID_LIMIT', 'Limit "maxParameters" must be a positive integer'],
      ]);
      expect(problems({ analysisTimeMs: value })).toEqual([
        ['INVALID_LIMIT', 'Limit "analysisTimeMs" must be a positive integer or null'],
      ]);
    },
  );

  test('accepts a constraint depth of 500 and nothing deeper', () => {
    expect(resolveLimits({ maxConstraintDepth: 500 }).maxConstraintDepth).toBe(500);
    expect(problems({ maxConstraintDepth: 501 })).toEqual([
      [
        'INVALID_LIMIT',
        'Limit "maxConstraintDepth" may be at most 500; deeper expressions overflow the call stack',
      ],
    ]);
  });

  test('rejects an unknown limit and lists the known ones', () => {
    try {
      resolveLimits({ bogus: 1 } as never);
      expect.unreachable('an unknown limit was accepted');
    } catch (error) {
      expect((error as NwiseKitError).diagnostics).toEqual([
        {
          code: 'UNKNOWN_LIMIT',
          severity: 'error',
          message: 'Unknown limit "bogus"',
          hint: `Known limits: ${LIMIT_NAMES.join(', ')}.`,
        },
      ]);
    }
  });

  test.each([
    [null, 'null'],
    [5, 'a number'],
    ['maxParameters', 'a string'],
    [true, 'a boolean'],
    [[], 'an array'],
    [[{ maxParameters: 5 }], 'an array'],
  ])('refuses %j as the limits instead of reading it as no limits', (overrides, was) => {
    try {
      resolveLimits(overrides as never);
      expect.unreachable('limits that are not an object were accepted');
    } catch (error) {
      expect(error).toBeInstanceOf(NwiseKitError);
      expect((error as NwiseKitError).code).toBe('INVALID_LIMITS');
      expect((error as NwiseKitError).diagnostics).toEqual([
        {
          code: 'INVALID_TYPE',
          severity: 'error',
          message: `Limits must be an object, not ${was}`,
          hint: 'Pass an object such as { analysisTimeMs: 60000 }, or leave the limits out for the defaults.',
        },
      ]);
    }
  });

  test('reports every bad limit at once', () => {
    expect(
      problems({ maxInteractions: null, maxConstraintDepth: 0, bogus: 1 }).map(([code]) => code),
    ).toEqual(['INVALID_LIMIT', 'INVALID_LIMIT', 'UNKNOWN_LIMIT']);
  });
});
