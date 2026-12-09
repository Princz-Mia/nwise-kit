import fc from 'fast-check';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CoverageSet } from '../../../src/coverage/coverage.js';
import { prepareCases, prepareModel } from '../../../src/coverage/inputs.js';
import { measure } from '../../../src/coverage/measure.js';
import type { Universe } from '../../../src/coverage/universe.js';
import { buildUniverse } from '../../../src/coverage/universe.js';
import { NwiseKitError } from '../../../src/errors.js';
import { Clock } from '../../../src/run.js';
import { golden } from '../../fixtures/models.js';
import { asInput, scenarioArb } from '../../support/arbitraries.js';

function universeOf(input: unknown): Universe {
  const { model, limits } = prepareModel(input);
  return buildUniverse(model, limits);
}

/** A clock without a time limit. */
const idle = new Clock(null);

/** Ten switches at strength 3: 10 single, 45 pair and 120 triple groups. */
const tenSwitches = {
  schemaVersion: 1,
  id: 'ten-switches',
  strength: 3,
  parameters: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${String(i)}`, [0, 1]])),
};

/** The first hundred configurations of ten switches, as domain indices. */
const hundredRows = Array.from({ length: 100 }, (_, row) =>
  Array.from({ length: 10 }, (_, p) => (row >> (9 - p)) & 1),
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('measure', () => {
  test('gives 5,000 copies of a row the measurement of one', () => {
    const universe = universeOf(golden);
    const one = measure(universe, [[0, 0, 0]], idle);
    expect(one.metric).toEqual({ covered: 3, total: 11, percentage: 300 / 11 });
    expect(measure(universe, Array.from({ length: 5000 }, () => [0, 0, 0]), idle)).toEqual(one);
  });

  test('marks each distinct configuration once per strength, however many rows repeat it', () => {
    const universe = universeOf(golden);
    const add = vi.spyOn(CoverageSet.prototype, 'add');
    const rows = Array.from({ length: 5000 }, (_, i) => (i % 2 === 0 ? [0, 0, 0] : [1, 1, 1]));
    expect(measure(universe, rows, idle).metric.covered).toBe(6);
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
    expect(measure(universe, rows, idle).metric).toEqual({
      covered: 4,
      total: 144,
      percentage: 400 / 144,
    });
    expect(measure(universe, [...rows, ...rows], idle).metric.covered).toBe(4);
  });

  test('looks at the clock once for every 4,096 group updates of a strength', () => {
    const universe = universeOf(tenSwitches);
    let reads = 0;
    const counting = new Clock(1e9, { now: () => reads++ });
    expect(measure(universe, hundredRows, counting).metric.covered).toBeGreaterThan(0);
    // 1,000 updates of single values: no look. 4,500 of pairs: one. 12,000 of triples: two.
    expect(reads).toBe(3);
  });

  test('stops with an incomplete analysis when the time limit passes while it measures', () => {
    const universe = universeOf(tenSwitches);
    let time = 0;
    const slow = new Clock(50, { now: () => (time += 100) });
    let error: unknown;
    try {
      measure(universe, hundredRows, slow);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(NwiseKitError);
    expect(error).toMatchObject({
      code: 'ANALYSIS_INCOMPLETE',
      diagnostics: [{ code: 'ANALYSIS_TIME_EXCEEDED', limit: { name: 'analysisTimeMs' } }],
    });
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
          expect(measure(universe, mixed, idle)).toEqual(measure(universe, rows, idle));
        },
      ),
    );
  });
});
