import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import {
  createSuggestionsFile,
  formatSuggestions,
  readSuggestionsFile,
} from '../../../src/suggestions/file.js';
import { suggestCases } from '../../../src/suggestions/greedy.js';
import { golden, goldenRows } from '../../fixtures/models.js';

const file = createSuggestionsFile(
  suggestCases({ model: golden, cases: goldenRows('000', '111') }),
  '1.2.3',
);

function stored(): Record<string, unknown> {
  return JSON.parse(formatSuggestions(file)) as Record<string, unknown>;
}

function paths(input: unknown, hash = file.matrixHash): (string | undefined)[] {
  try {
    readSuggestionsFile(input, hash);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error.diagnostics.map((d) => d.path);
    }
    throw error;
  }
  return [];
}

describe('readSuggestionsFile', () => {
  test('accepts a file written by the tool', () => {
    expect(readSuggestionsFile(stored(), file.matrixHash)).toEqual(file);
  });

  test('reads back a file made without a time or work limit', () => {
    const unlimited = createSuggestionsFile(
      suggestCases({
        model: golden,
        cases: goldenRows('000', '111'),
        limits: { analysisTimeMs: null, suggestionWork: null },
      }),
      '1.2.3',
    );
    const text = formatSuggestions(unlimited);
    expect(text).toContain('"budget": null');
    expect(readSuggestionsFile(JSON.parse(text), unlimited.matrixHash)).toEqual(unlimited);
  });

  test('rejects a file for another matrix', () => {
    expect(paths(stored(), '0'.repeat(64))).toEqual(['/matrixHash']);
  });

  test('refuses a file made by another version of the search', () => {
    expect(file.algorithm).toBe('greedy-v2');
    try {
      readSuggestionsFile({ ...stored(), algorithm: 'greedy-v1' }, file.matrixHash);
      expect.unreachable('a greedy-v1 file was read');
    } catch (error) {
      expect(error).toBeInstanceOf(NwiseKitError);
      expect((error as NwiseKitError).code).toBe('INVALID_REPORT');
      expect((error as NwiseKitError).diagnostics).toEqual([
        {
          code: 'INVALID_TYPE',
          severity: 'error',
          path: '/algorithm',
          message:
            'The suggestions were made by a different version of the search; regenerate them',
        },
      ]);
    }
  });

  test.each<[string, unknown, string]>([
    ['algorithm', 2, '/algorithm'],
    ['basis', 'lines', '/basis'],
    ['stopReason', { replace: 1 }, '/stopReason'],
    ['target', 100, '/target'],
    ['target', '<b>100</b>', '/target'],
    ['targetReached', 'yes', '/targetReached'],
    ['recommendations', {}, '/recommendations'],
    ['baseline', { covered: 12, total: 11, percentage: 100 }, '/baseline'],
    ['projected', null, '/projected'],
  ])('rejects a bad %s', (key, value, path) => {
    expect(paths({ ...stored(), [key]: value })).toEqual([path]);
  });

  test.each<[string, unknown]>([
    ['kind', 'delete-everything'],
    ['values', { A: { nested: true } }],
    ['matchedCaseIds', [1]],
    ['gain', 0],
    ['projected', { covered: 1 }],
  ])('rejects a recommendation with a bad %s', (key, value) => {
    const edited = stored() as { recommendations: Record<string, unknown>[] };
    edited.recommendations[1] = { ...edited.recommendations[1], [key]: value };
    expect(paths(edited)).toEqual(['/recommendations/1']);
  });

  test('rejects unknown keys and other kinds of file', () => {
    expect(paths({ ...stored(), extra: 1 })).toEqual(['/extra']);
    expect(paths({ ...stored(), kind: 'report' })).toEqual(['/schemaVersion']);
  });
});
