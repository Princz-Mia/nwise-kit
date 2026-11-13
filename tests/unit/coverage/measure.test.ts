import fc from 'fast-check';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CoverageSet } from '../../../src/coverage/coverage.js';
import { prepareCases, prepareModel } from '../../../src/coverage/inputs.js';
import { measure } from '../../../src/coverage/measure.js';
import type { Universe } from '../../../src/coverage/universe.js';
import { buildUniverse } from '../../../src/coverage/universe.js';
import { golden } from '../../fixtures/models.js';
import { asInput, scenarioArb } from '../../support/arbitraries.js';

function universeOf(input: unknown): Universe {
  const { model, limits } = prepareModel(input);
  return buildUniverse(model, limits);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('measure', () => {
  test('gives 5,000 copies of a row the measurement of one', () => {
    const universe = universeOf(golden);
    const one = measure(universe, [[0, 0, 0]]);
    expect(one.metric).toEqual({ covered: 3, total: 11, percentage: 300 / 11 });
    expect(measure(universe, Array.from({ length: 5000 }, () => [0, 0, 0]))).toEqual(one);
  });

  test('marks each distinct configuration once per strength, however many rows repeat it', () => {
    const universe = universeOf(golden);
    const add = vi.spyOn(CoverageSet.prototype, 'add');
    const rows = Array.from({ length: 5000 }, (_, i) => (i % 2 === 0 ? [0, 0, 0] : [1, 1, 1]));
    expect(measure(universe, rows).metric.covered).toBe(6);
    // Two distinct configurations at strengths 1 and 2.
    expect(add).toHaveBeenCalledTimes(4);
  });

  test('keeps rows apart whose indices read the same once run together', () => {
    // With twelve values a parameter has indices of two digits: 1,10 and 11,0, 1,11 and 11,1.
    const values = Array.from({ length: 12 }, (_, i) => i);
    const universe = universeOf({
      schemaVersion: 1,
      id: 'wide',
      strength: 2,
      parameters: { row: values, column: values },
      constraints: [],
    });
    const rows = [
      [1, 10],
      [11, 0],
      [1, 11],
      [11, 1],
    ];
    expect(measure(universe, rows).metric).toEqual({
      covered: 4,
      total: 144,
      percentage: 400 / 144,
    });
    expect(measure(universe, [...rows, ...rows]).metric.covered).toBe(4);
  });

  test('is not changed by repeated rows, wherever they stand', () => {
    fc.assert(
      fc.property(
        scenarioArb.chain((scenario) =>
          fc.record({
            scenario: fc.constant(scenario),
            repeats: fc.array(fc.nat(), { maxLength: 8 }),
            seed: fc.array(fc.nat(), { minLength: 14, maxLength: 14 }),
          }),
        ),
        ({ scenario, repeats, seed }) => {
          const { model, limits } = prepareModel(asInput(scenario.model));
          const cases = scenario.rows.map((values, i) => ({ id: `case-${String(i)}`, values }));
          const rows = prepareCases(model, cases).map((c) => c.indices);
          const repeated = rows.length === 0 ? [] : repeats.map((n) => rows[n % rows.length] ?? []);
          const mixed = [...rows, ...repeated]
            .map((row, i) => ({ row, key: seed[i] ?? 0 }))
            .sort((a, b) => a.key - b.key)
            .map(({ row }) => row);
          const universe = buildUniverse(model, limits);
          expect(measure(universe, mixed)).toEqual(measure(universe, rows));
        },
      ),
    );
  });
});
