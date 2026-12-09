import { describe, expect, test } from 'vitest';
import { analyzeInputs, analyzeMatrix } from '../../../src/coverage/analyze.js';
import { prepareInputs } from '../../../src/coverage/inputs.js';
import { buildUniverse } from '../../../src/coverage/universe.js';
import { NwiseKitError } from '../../../src/errors.js';
import { DEFAULT_LIMITS } from '../../../src/model/limits.js';
import type { Model } from '../../../src/model/types.js';
import { suggestCases } from '../../../src/suggestions/greedy.js';
import { golden, goldenRows } from '../../fixtures/models.js';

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

function pairs(missing: readonly { parameters: readonly string[]; values: readonly unknown[] }[]) {
  return missing.map((m) => m.parameters.map((p, i) => `${p}${String(m.values[i])}`).join('–'));
}

describe('analyzeMatrix on the golden model', () => {
  test('covers 6 of 11 pairs with rows 000 and 111, missing exactly five', () => {
    const analysis = analyzeMatrix({ model: golden, cases: goldenRows('000', '111') });
    expect(analysis.metrics.declared).toEqual({ covered: 6, total: 11, percentage: 600 / 11 });
    expect(analysis.metrics.declared.percentage.toFixed(2)).toBe('54.55');
    expect(pairs(analysis.missing.declared)).toEqual(['A0–B1', 'A0–C1', 'A1–C0', 'B0–C1', 'B1–C0']);
    expect(analysis.universe).toEqual({
      rawConfigurations: 8,
      validConfigurations: 6,
      interactions: 11,
    });
  });

  test('reports exact counts per parameter group', () => {
    const analysis = analyzeMatrix({ model: golden, cases: goldenRows('000', '111') });
    expect(analysis.groups.map((g) => [g.parameters.join('–'), g.declared.covered, g.declared.total])).toEqual([
      ['A–B', 2, 3],
      ['A–C', 2, 4],
      ['B–C', 2, 4],
    ]);
  });

  test('covers 2 of 6 triples at strength three', () => {
    const analysis = analyzeMatrix({
      model: { ...golden, strength: 3 },
      cases: goldenRows('000', '111'),
    });
    expect(analysis.metrics.declared).toMatchObject({ covered: 2, total: 6 });
    expect(analysis.groups).toHaveLength(1);
  });

  test('gives zero declared coverage for an empty matrix and leaves runtime metrics null', () => {
    const analysis = analyzeMatrix({ model: golden, cases: [] });
    expect(analysis.metrics).toEqual({
      declared: { covered: 0, total: 11, percentage: 0 },
      observed: null,
      passed: null,
    });
    expect(analysis.missing.declared).toHaveLength(11);
  });

  test('ignores row order and counts repeated configurations once, with a diagnostic', () => {
    const base = analyzeMatrix({ model: golden, cases: goldenRows('000', '111') });
    const shuffled = analyzeMatrix({
      model: golden,
      cases: [...goldenRows('111', '000'), { id: 'again', values: { A: 0, B: 0, C: 0 } }],
    });
    expect(shuffled.metrics).toEqual(base.metrics);
    expect(shuffled.groups).toEqual(base.groups);
    expect(shuffled.missing).toEqual(base.missing);
    expect(shuffled.diagnostics).toEqual([
      expect.objectContaining({
        code: 'REDUNDANT_CONFIGURATION',
        severity: 'warning',
        caseIds: ['again', 'row-1-000'],
      }),
    ]);
  });

  test('reaches 100% with every valid configuration', () => {
    const analysis = analyzeMatrix({
      model: golden,
      cases: goldenRows('000', '001', '010', '011', '110', '111'),
    });
    expect(analysis.metrics.declared).toEqual({ covered: 11, total: 11, percentage: 100 });
    expect(analysis.missing.declared).toEqual([]);
  });

  test('identifies the inputs by hash', () => {
    const analysis = analyzeMatrix({ model: golden, cases: goldenRows('000') });
    expect(analysis.modelHash).toMatch(/^[0-9a-f]{64}$/);
    expect(analysis.matrixHash).toMatch(/^[0-9a-f]{64}$/);
    expect(analysis.matrixHash).not.toBe(analysis.modelHash);
  });
});

describe('analyzeMatrix strength profile', () => {
  const profile = (analysis: ReturnType<typeof analyzeMatrix>) =>
    analysis.profile.map((p) => [p.strength, p.declared.covered, p.declared.total]);

  test('shows each value covered while pairs are still missing', () => {
    const analysis = analyzeMatrix({ model: golden, cases: goldenRows('000', '111') });
    expect(profile(analysis)).toEqual([
      [1, 6, 6],
      [2, 6, 11],
    ]);
    expect(analysis.profile.at(-1)?.declared).toEqual(analysis.metrics.declared);
    expect(analysis.profile.every((p) => p.observed === null && p.passed === null)).toBe(true);
  });

  test('runs from single values up to three-way interactions at strength three', () => {
    const analysis = analyzeMatrix({
      model: { ...golden, strength: 3 },
      cases: goldenRows('000', '111'),
    });
    expect(profile(analysis)).toEqual([
      [1, 6, 6],
      [2, 6, 11],
      [3, 2, 6],
    ]);
  });

  test('measures single values at strength one', () => {
    const analysis = analyzeMatrix({ model: { ...golden, strength: 1 }, cases: goldenRows('000') });
    expect(profile(analysis)).toEqual([[1, 3, 6]]);
    expect(analysis.groups.map((g) => g.parameters)).toEqual([['A'], ['B'], ['C']]);
    expect(pairs(analysis.missing.declared)).toEqual(['A1', 'B1', 'C1']);
  });

  test('measures every strength up to the number of parameters', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const parameters = Object.fromEntries(names.map((n) => [n, [0, 1]]));
    const model = { schemaVersion: 1, id: 'eight', strength: 8, parameters };
    const row = { id: 'zeros', values: Object.fromEntries(names.map((n) => [n, 0])) };
    const analysis = analyzeMatrix({ model, cases: [row] });
    // C(8, k) parameter groups with 2^k value combinations each; one row covers one per group.
    expect(profile(analysis)).toEqual([
      [1, 8, 16],
      [2, 28, 112],
      [3, 56, 448],
      [4, 70, 1120],
      [5, 56, 1792],
      [6, 28, 1792],
      [7, 8, 1024],
      [8, 1, 256],
    ]);
    expect(analysis.groups).toHaveLength(1);
    expect(analysis.missing.declared).toHaveLength(255);
  });

  test('is exhaustive at full strength: each valid configuration is one interaction', () => {
    const analysis = analyzeMatrix({
      model: { ...golden, strength: 3 },
      cases: goldenRows('000', '111'),
    });
    expect(analysis.universe.interactions).toBe(analysis.universe.validConfigurations);
    expect(analysis.metrics.declared).toMatchObject({ covered: 2, total: 6 });
  });

  test('finds a four-way gap that three-way coverage hides', () => {
    // Every row has an even number of ones, so all triples appear but half of the quadruples do not.
    const parameters = Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [n, [0, 1]]));
    const cases = Array.from({ length: 16 }, (_, i) => [i >> 3, (i >> 2) & 1, (i >> 1) & 1, i & 1])
      .filter((bits) => bits.reduce((sum, bit) => sum + bit, 0) % 2 === 0)
      .map((bits, i) => ({
        id: `even-${String(i)}`,
        values: { a: bits[0] ?? 0, b: bits[1] ?? 0, c: bits[2] ?? 0, d: bits[3] ?? 0 },
      }));
    const analysis = analyzeMatrix({
      model: { schemaVersion: 1, id: 'parity', strength: 4, parameters },
      cases,
    });
    expect(profile(analysis)).toEqual([
      [1, 8, 8],
      [2, 24, 24],
      [3, 32, 32],
      [4, 8, 16],
    ]);
  });

  test('counts only valid single values', () => {
    const model = { ...golden, constraints: [{ id: 'no-c1', rule: { eq: ['C', 0] } }] };
    const analysis = analyzeMatrix({ model, cases: [] });
    expect(profile(analysis)[0]).toEqual([1, 0, 5]);
  });

  test('applies the interaction limit to the model strength only', () => {
    // Strength three has 6 valid triples but 11 valid pairs.
    const model = { ...golden, strength: 3 };
    const analysis = analyzeMatrix({ model, cases: [], limits: { maxInteractions: 6 } });
    expect(analysis.metrics.declared.total).toBe(6);
  });
});

describe('analyzeMatrix feasibility', () => {
  test('reports an unsatisfiable model instead of a percentage', () => {
    const model = {
      ...golden,
      constraints: [
        { id: 'a', rule: { eq: ['A', 1] } },
        { id: 'not-a', rule: { not: { eq: ['A', 1] } } },
      ],
    };
    const error = rejection(() => analyzeMatrix({ model, cases: [] }));
    expect(error.code).toBe('UNSATISFIABLE_MODEL');
  });

  test('excludes a pair ruled out only through a chain of constraints', () => {
    const model = {
      ...golden,
      constraints: [
        { id: 'a-b', rule: { implies: [{ eq: ['A', 1] }, { eq: ['B', 1] }] } },
        { id: 'b-c', rule: { implies: [{ eq: ['B', 1] }, { eq: ['C', 1] }] } },
      ],
    };
    const analysis = analyzeMatrix({ model, cases: [] });
    const ac = analysis.missing.declared.filter((m) => m.parameters.join() === 'A,C');
    expect(pairs(ac)).toEqual(['A0–C0', 'A0–C1', 'A1–C1']);
  });

  test('warns about domain values no valid configuration uses', () => {
    const model = { ...golden, constraints: [{ id: 'no-c1', rule: { eq: ['C', 0] } }] };
    const analysis = analyzeMatrix({ model, cases: [] });
    expect(analysis.diagnostics).toEqual([
      expect.objectContaining({ code: 'UNREACHABLE_VALUE', severity: 'warning', path: '/parameters/C/1' }),
    ]);
  });

  test('weights the overall percentage by group size, not by group average', () => {
    const model = {
      schemaVersion: 1,
      id: 'weighted',
      strength: 2,
      parameters: { A: [0, 1], B: [0, 1, 2, 3], C: [0] },
    };
    // Groups: A–B has 8 valid pairs, A–C 2, B–C 4. One row covers one pair of each.
    const analysis = analyzeMatrix({ model, cases: [{ id: 'r', values: { A: 0, B: 0, C: 0 } }] });
    expect(analysis.metrics.declared).toMatchObject({ covered: 3, total: 14 });
    const groupAverage = analysis.groups.reduce((sum, g) => sum + g.declared.percentage, 0) / 3;
    expect(analysis.metrics.declared.percentage).not.toBeCloseTo(groupAverage);
  });
});

/** A model of `count` parameters with `values` values each and no constraints. */
function uniform(count: number, values: number, strength: number) {
  const domain = Array.from({ length: values }, (_, v) => v);
  return {
    schemaVersion: 1,
    id: 'uniform',
    strength,
    parameters: Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`p${String(i).padStart(2, '0')}`, domain]),
    ),
  };
}

describe('analyzeMatrix limits', () => {
  const wide = {
    schemaVersion: 1,
    id: 'wide',
    strength: 2,
    parameters: Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`p${String(i)}`, [0, 1, 2, 3]]),
    ),
  };

  test('rejects a raw product over the limit before enumerating', () => {
    let clockReads = 0;
    const error = rejection(() =>
      analyzeInputs(prepareInputs(wide, [], { maxRawConfigurations: 1_000_000 }), {
        now: () => clockReads++,
      }),
    );
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.message).toBe('The model is larger than the limits allow');
    expect(error.diagnostics).toEqual([
      {
        code: 'RAW_CONFIGURATIONS_EXCEEDED',
        severity: 'error',
        message: 'The model has 1048576 raw configurations; the limit is 1000000',
        path: '/parameters',
        hint: 'Raise maxRawConfigurations to at least 1048576, or remove parameters or values.',
        limit: { name: 'maxRawConfigurations', needed: 1_048_576 },
      },
    ]);
    expect(clockReads).toBe(0);
  });

  test('lists every limit a model passes in one error, with the value each needs', () => {
    // 13 parameters of 3 values: 3^13 configurations, 13 + 78 groups and 78 x 9 pairs.
    const error = rejection(() =>
      analyzeMatrix({
        model: uniform(13, 3, 2),
        cases: [],
        limits: { maxRawConfigurations: 1_000_000, maxParameterGroups: 90, maxInteractions: 701 },
      }),
    );
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['RAW_CONFIGURATIONS_EXCEEDED', { name: 'maxRawConfigurations', needed: 1_594_323 }],
      ['PARAMETER_GROUPS_EXCEEDED', { name: 'maxParameterGroups', needed: 91 }],
      ['INTERACTIONS_EXCEEDED', { name: 'maxInteractions', needed: 702 }],
    ]);
    expect(error.diagnostics[2]).toMatchObject({
      message: 'The model has 702 valid interactions; the limit is 701',
      hint: 'Raise maxInteractions to at least 702, or lower the strength or reduce parameters or values; a report lists every missing interaction.',
    });
  });

  test('refuses a model without constraints at once when it has too many interactions', () => {
    // 924 sets of six parameters with 3^6 value combinations each, all of them valid.
    let clockReads = 0;
    const inputs = prepareInputs(uniform(12, 3, 6), [], { analysisTimeMs: 1 });
    const error = rejection(() => analyzeInputs(inputs, { now: () => clockReads++ }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['INTERACTIONS_EXCEEDED', { name: 'maxInteractions', needed: 673_596 }],
    ]);
    expect(clockReads).toBe(0);
    // All 2,509 sets of one to six parameters have 912,717 value combinations.
    const cells = rejection(() =>
      analyzeInputs(
        prepareInputs(uniform(12, 3, 6), [], {
          maxInteractions: 673_596,
          maxInteractionCells: 912_716,
        }),
      ),
    );
    expect(cells.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['INTERACTION_CELLS_EXCEEDED', { name: 'maxInteractionCells', needed: 912_717 }],
    ]);
  });

  test('says that no limit helps once the raw configurations cannot be counted exactly', () => {
    const error = rejection(() =>
      analyzeMatrix({ model: uniform(60, 2, 2), cases: [], limits: { maxParameters: 60 } }),
    );
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics).toEqual([
      {
        code: 'RAW_CONFIGURATIONS_UNCOUNTABLE',
        severity: 'error',
        message: 'The model has more than 9007199254740991 raw configurations',
        path: '/parameters',
        hint: 'That is beyond exact enumeration at any limit; remove parameters or values.',
      },
    ]);
    // A search is told the same and no more: valid configurations are not counted past that.
    const search = rejection(() =>
      suggestCases({ model: uniform(60, 2, 2), cases: [], limits: { maxParameters: 60 } }),
    );
    expect(search.diagnostics.map((d) => d.code)).toEqual(['RAW_CONFIGURATIONS_UNCOUNTABLE']);
  });

  test('counts raw configurations exactly up to the largest safe integer', () => {
    /** The diagnostics for a model without constraints whose domains have these sizes. */
    const refusedOn = (...sizes: number[]): unknown[] => {
      const model = {
        strength: 1,
        constraints: [],
        parameters: sizes.map((length) => ({ values: { length } })),
      } as unknown as Model;
      return rejection(() => buildUniverse(model, DEFAULT_LIMITS)).diagnostics.map((d) => [
        d.code,
        d.limit,
      ]);
    };
    // 6361 x 69431 x 20394401 is 2^53 - 1, the last product that is exact.
    expect(refusedOn(6361, 69_431, 20_394_401)).toEqual([
      [
        'RAW_CONFIGURATIONS_EXCEEDED',
        { name: 'maxRawConfigurations', needed: Number.MAX_SAFE_INTEGER },
      ],
      ['INTERACTIONS_EXCEEDED', { name: 'maxInteractions', needed: 20_470_193 }],
    ]);
    expect(refusedOn(2 ** 26, 2 ** 27)).toEqual([['RAW_CONFIGURATIONS_UNCOUNTABLE', undefined]]);
  });

  test('leaves out the limits that could be raised when a count is beyond any limit', () => {
    // 1000^20 configurations cannot be run, so the 190,020,000 value combinations do not matter.
    const raw = rejection(() => analyzeMatrix({ model: uniform(20, 1000, 2), cases: [] }));
    expect(raw.code).toBe('LIMIT_EXCEEDED');
    expect(raw.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['RAW_CONFIGURATIONS_UNCOUNTABLE', undefined],
    ]);
    // The sets of each size have a countable number of combinations; all 4^27 - 1 together do not.
    const cells = rejection(() =>
      analyzeMatrix({ model: uniform(27, 3, 27), cases: [], limits: { maxParameters: 27 } }),
    );
    expect(cells.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['INTERACTION_CELLS_EXCEEDED', undefined],
    ]);
    expect(cells.diagnostics[0]?.message).toBe(
      'The parameter groups have more than 9007199254740991 value combinations',
    );
  });

  test('counts groups exactly up to the largest safe integer', () => {
    // Every set of one or more of 53 parameters: 2^53 - 1 of them, one combination each.
    const most = rejection(() =>
      analyzeMatrix({ model: uniform(53, 1, 53), cases: [], limits: { maxParameters: 53 } }),
    );
    expect(most.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      [
        'PARAMETER_GROUPS_EXCEEDED',
        { name: 'maxParameterGroups', needed: Number.MAX_SAFE_INTEGER },
      ],
      [
        'INTERACTION_CELLS_EXCEEDED',
        { name: 'maxInteractionCells', needed: Number.MAX_SAFE_INTEGER },
      ],
    ]);
    const more = rejection(() =>
      analyzeMatrix({ model: uniform(54, 1, 54), cases: [], limits: { maxParameters: 54 } }),
    );
    expect(more.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['PARAMETER_GROUPS_EXCEEDED', undefined],
      ['INTERACTION_CELLS_EXCEEDED', undefined],
    ]);
  });

  test('names no limit to raise for groups or value combinations past exact counting', () => {
    // Half of the 2^60 parameter sets; each has one value combination.
    const groups = rejection(() =>
      analyzeMatrix({ model: uniform(60, 1, 30), cases: [], limits: { maxParameters: 60 } }),
    );
    expect(groups.diagnostics).toEqual([
      {
        code: 'PARAMETER_GROUPS_EXCEEDED',
        severity: 'error',
        message:
          'Strength 30 over 60 parameters needs more than 9007199254740991 parameter groups',
        hint: 'No limit can be raised that far; lower the strength or remove parameters.',
      },
      {
        code: 'INTERACTION_CELLS_EXCEEDED',
        severity: 'error',
        message: 'The parameter groups have more than 9007199254740991 value combinations',
        hint: 'No limit can be raised that far; lower the strength or reduce parameters or values; each combination takes about 3 bytes of memory.',
      },
    ]);
    // Four parameters of 10,000 values: 15 groups, and 10^16 combinations of all four.
    const cells = rejection(() => analyzeMatrix({ model: uniform(4, 10_000, 4), cases: [] }));
    expect(cells.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['RAW_CONFIGURATIONS_UNCOUNTABLE', undefined],
      ['INTERACTION_CELLS_EXCEEDED', undefined],
      ['INTERACTIONS_EXCEEDED', undefined],
    ]);
    expect(cells.diagnostics[2]?.message).toBe(
      'The model has more than 9007199254740991 valid interactions',
    );
  });

  test('accepts a model exactly at each limit and rejects one past it', () => {
    // The golden model has 8 raw configurations, 6 valid ones and 11 valid pairs.
    const atLimits = { maxRawConfigurations: 8, maxValidConfigurations: 6, maxInteractions: 11 };
    expect(analyzeMatrix({ model: golden, cases: [], limits: atLimits }).universe).toEqual({
      rawConfigurations: 8,
      validConfigurations: 6,
      interactions: 11,
    });
    const overRaw = rejection(() =>
      analyzeMatrix({ model: golden, cases: [], limits: { maxRawConfigurations: 7 } }),
    );
    expect(overRaw.code).toBe('LIMIT_EXCEEDED');
    expect(overRaw.diagnostics[0]?.limit).toEqual({ name: 'maxRawConfigurations', needed: 8 });
  });

  test('holds only a search, which keeps the valid configurations, to the limit on them', () => {
    const limits = { maxValidConfigurations: 5 };
    expect(
      analyzeMatrix({ model: golden, cases: [], limits }).universe.validConfigurations,
    ).toBe(6);
    const error = rejection(() => suggestCases({ model: golden, cases: [], limits }));
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('The model has more than 5 valid configurations (of 8 raw)');
    expect(error.diagnostics).toEqual([
      {
        code: 'VALID_CONFIGURATIONS_EXCEEDED',
        severity: 'error',
        message:
          'The model has more than 5 valid configurations (of 8 raw); no partial result is reported',
        hint: 'Raise maxValidConfigurations; 8 is always enough. A search keeps each valid configuration at 16 bytes.',
        limit: { name: 'maxValidConfigurations', needed: 8 },
      },
    ]);
    expect(
      suggestCases({ model: golden, cases: [], limits: { maxValidConfigurations: 6 } }).projected,
    ).toMatchObject({ covered: 11, total: 11 });
  });

  test('refuses a search up front when a model without constraints has too many configurations', () => {
    // Without constraints all 3^12 configurations are valid, which needs no enumeration to know.
    const limits = { maxValidConfigurations: 100_000 };
    const error = rejection(() => suggestCases({ model: uniform(12, 3, 2), cases: [], limits }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics).toEqual([
      {
        code: 'VALID_CONFIGURATIONS_EXCEEDED',
        severity: 'error',
        message:
          'The model has 531441 valid configurations, which a search keeps at 16 bytes each (about 9 MiB); the limit is 100000',
        hint: 'Raise maxValidConfigurations to at least 531441, or remove parameters or values.',
        limit: { name: 'maxValidConfigurations', needed: 531_441 },
      },
    ]);
    expect(analyzeMatrix({ model: uniform(12, 3, 2), cases: [], limits }).universe).toEqual({
      rawConfigurations: 531_441,
      validConfigurations: 531_441,
      interactions: 594,
    });
  });

  test('stops with an incomplete analysis when interactions exceed the limit', () => {
    const error = rejection(() =>
      analyzeMatrix({ model: golden, cases: [], limits: { maxInteractions: 10 } }),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    // The constraint leaves 11 of the 12 value combinations of the three pairs valid.
    expect(error.diagnostics).toEqual([
      {
        code: 'INTERACTIONS_EXCEEDED',
        severity: 'error',
        message: 'The model has more than 10 valid interactions; no partial result is reported',
        hint: 'Raise maxInteractions; 12 is always enough. A report lists every missing interaction.',
        limit: { name: 'maxInteractions', needed: 12 },
      },
    ]);
    const free = rejection(() =>
      analyzeMatrix({
        model: { ...golden, constraints: [] },
        cases: [],
        limits: { maxInteractions: 11 },
      }),
    );
    expect(free.code).toBe('LIMIT_EXCEEDED');
    expect(free.diagnostics[0]?.limit).toEqual({ name: 'maxInteractions', needed: 12 });
  });

  test('refuses a strength that needs too many parameter groups', () => {
    const single = (count: number) => ({
      schemaVersion: 1,
      id: 'deep',
      strength: count,
      parameters: Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${String(i)}`, [0]])),
    });
    // Full strength over n parameters has 2^n - 1 groups; the default limit is 2^17.
    expect(analyzeMatrix({ model: single(17), cases: [] }).universe.interactions).toBe(1);
    const error = rejection(() => analyzeMatrix({ model: single(18), cases: [] }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics).toEqual([
      {
        code: 'PARAMETER_GROUPS_EXCEEDED',
        severity: 'error',
        message: 'Strength 18 over 18 parameters needs 262143 parameter groups; the limit is 131072',
        hint: 'Raise maxParameterGroups to at least 262143, or lower the strength or remove parameters.',
        limit: { name: 'maxParameterGroups', needed: 262_143 },
      },
    ]);
    const raised = { maxParameterGroups: 2 ** 18 - 1 };
    expect(
      analyzeMatrix({ model: single(18), cases: [], limits: raised }).universe.interactions,
    ).toBe(1);
  });

  test('accepts a model exactly at the limits on groups and cells and rejects one past them', () => {
    // The golden model has 3 single and 3 pair groups, of 3 x 2 and 3 x 4 value combinations.
    const atLimits = { maxParameterGroups: 6, maxInteractionCells: 18 };
    expect(
      analyzeMatrix({ model: golden, cases: [], limits: atLimits }).universe.interactions,
    ).toBe(11);
    const overGroups = rejection(() =>
      analyzeMatrix({ model: golden, cases: [], limits: { maxParameterGroups: 5 } }),
    );
    expect(overGroups.code).toBe('LIMIT_EXCEEDED');
    expect(overGroups.diagnostics[0]).toMatchObject({
      code: 'PARAMETER_GROUPS_EXCEEDED',
      message: 'Strength 2 over 3 parameters needs 6 parameter groups; the limit is 5',
      limit: { name: 'maxParameterGroups', needed: 6 },
    });
    const overCells = rejection(() =>
      analyzeMatrix({ model: golden, cases: [], limits: { maxInteractionCells: 17 } }),
    );
    expect(overCells.code).toBe('LIMIT_EXCEEDED');
    expect(overCells.diagnostics).toEqual([
      {
        code: 'INTERACTION_CELLS_EXCEEDED',
        severity: 'error',
        message: 'The parameter groups have 18 value combinations; the limit is 17',
        hint: 'Raise maxInteractionCells to at least 18, or lower the strength or reduce parameters or values; each combination takes about 3 bytes of memory.',
        limit: { name: 'maxInteractionCells', needed: 18 },
      },
    ]);
  });

  test('looks at the clock more often when each configuration updates many groups', () => {
    // 2^11 configurations of 2^11 - 1 groups each: far more work than 2^11 pairwise rows.
    const parameters = Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [`p${String(i).padStart(2, '0')}`, [0, 1]]),
    );
    const reads = (strength: number): number => {
      let count = 0;
      const model = { schemaVersion: 1, id: 'clock', strength, parameters };
      analyzeInputs(prepareInputs(model, [], { analysisTimeMs: 1e9 }), {
        now: () => {
          count++;
          return 0;
        },
      });
      return count;
    };
    expect(reads(2)).toBeLessThan(40);
    expect(reads(11)).toBeGreaterThan(1000);
  });

  test('holds the measuring of the cases to the same time limit as the enumeration', () => {
    // Ten switches at strength 3, and the first hundred configurations as cases.
    const parameters = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`p${String(i)}`, [0, 1]]),
    );
    const model = { schemaVersion: 1, id: 'measured', strength: 3, parameters };
    const cases = Array.from({ length: 100 }, (_, row) => ({
      id: `row-${String(row)}`,
      values: Object.fromEntries(
        Array.from({ length: 10 }, (_, p) => [`p${String(p)}`, (row >> (9 - p)) & 1]),
      ),
    }));
    let reads = 0;
    // The time stands still for a number of looks and has run out after them.
    const lateAfter = (looks: number) => (): number => (++reads > looks ? 1e9 : 0);
    analyzeInputs(prepareInputs(model, [], { analysisTimeMs: 50 }), { now: lateAfter(Infinity) });
    const enumeration = reads;
    reads = 0;
    const error = rejection(() =>
      analyzeInputs(prepareInputs(model, cases, { analysisTimeMs: 50 }), {
        now: lateAfter(enumeration),
      }),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.diagnostics[0]?.code).toBe('ANALYSIS_TIME_EXCEEDED');
    expect(reads).toBe(enumeration + 1);
  });

  test('stops with an incomplete analysis when the time limit passes', () => {
    let t = 0;
    const error = rejection(() =>
      analyzeInputs(
        prepareInputs({ ...wide, parameters: { ...wide.parameters, p9: [0] } }, [], {
          analysisTimeMs: 50,
        }),
        { now: () => (t += 100) },
      ),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.diagnostics[0]?.code).toBe('ANALYSIS_TIME_EXCEEDED');
    expect(error.message).toBe('The run did not finish within 50 ms (analysisTimeMs)');
    expect(error.diagnostics[0]?.hint).toBe(
      'Reduce the model, or raise analysisTimeMs or switch it off.',
    );
    expect(error.diagnostics[0]?.limit).toEqual({ name: 'analysisTimeMs' });
  });

  test('runs to the end, without reading the clock, with no time limit, as by default', () => {
    // Ten three-valued parameters: enough work for many looks at a clock that has run out.
    const parameters = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`p${String(i)}`, [0, 1, 2]]),
    );
    const model = { schemaVersion: 1, id: 'ten', strength: 2, parameters };
    let reads = 0;
    const late = (): number => {
      reads++;
      return reads * 1e9;
    };
    const timed = prepareInputs(model, [], { analysisTimeMs: 30_000 });
    expect(rejection(() => analyzeInputs(timed, { now: late })).diagnostics[0]?.code).toBe(
      'ANALYSIS_TIME_EXCEEDED',
    );
    expect(reads).toBe(2);
    reads = 0;
    const analysis = analyzeInputs(prepareInputs(model, []), { now: late });
    expect(analysis.universe).toEqual({
      rawConfigurations: 59_049,
      validConfigurations: 59_049,
      interactions: 405,
    });
    expect(analysis.limits.analysisTimeMs).toBeNull();
    expect(reads).toBe(0);
  });

  test('rejects invalid rows before analysing', () => {
    const error = rejection(() =>
      analyzeMatrix({ model: golden, cases: [{ id: 'bad', values: { A: 1, B: 0, C: 0 } }] }),
    );
    expect(error.code).toBe('INVALID_MATRIX');
    expect(error.diagnostics[0]?.code).toBe('CONSTRAINT_VIOLATION');
  });
});
