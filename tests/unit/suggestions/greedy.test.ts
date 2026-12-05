import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { analyzeMatrix } from '../../../src/coverage/analyze.js';
import {
  CONFIGURATIONS_PER_CHUNK,
  ConfigurationStore,
} from '../../../src/coverage/configurations.js';
import { CoverageSet } from '../../../src/coverage/coverage.js';
import { prepareInputs } from '../../../src/coverage/inputs.js';
import type { Group, Universe } from '../../../src/coverage/universe.js';
import { buildUniverse } from '../../../src/coverage/universe.js';
import { NwiseKitError } from '../../../src/errors.js';
import { DEFAULT_LIMITS } from '../../../src/model/limits.js';
import { validateModel } from '../../../src/model/validate-model.js';
import { Clock } from '../../../src/run.js';
import type { SuggestCasesOptions } from '../../../src/suggestions/greedy.js';
import {
  flattenGroups,
  requireExactKeys,
  suggestCases,
  suggestForInputs,
  supplement,
} from '../../../src/suggestions/greedy.js';
import { checkout, golden, goldenRows, switchRows, switches } from '../../fixtures/models.js';
import type { Assignment } from '../../reference/brute-force.js';
import { holds } from '../../reference/brute-force.js';
import { naiveGreedy } from '../../reference/naive-greedy.js';
import { asInput, scenarioArb } from '../../support/arbitraries.js';

/** A clock without a time limit. */
const idle = new Clock(null);

const base = { model: golden, cases: goldenRows('000', '111') };

function configs(result: ReturnType<typeof suggestCases>): string[] {
  return result.recommendations.map((r) => r.indices.join(''));
}

function rejection(options: SuggestCasesOptions): NwiseKitError {
  try {
    suggestCases(options);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected suggestCases to throw');
}

/** A store that answers every read through `answer` instead of from kept ranks. */
class AnsweringStore extends ConfigurationStore {
  constructor(private readonly answer: (i: number, out: Int32Array) => void) {
    super([], 0);
  }

  override read(i: number, out: Int32Array): void {
    this.answer(i, out);
  }
}

/** The universe of the reference model at `strength`, with its configurations kept. */
function goldenUniverse(strength: 2 | 3): Universe {
  return buildUniverse(validateModel({ ...golden, strength }), DEFAULT_LIMITS, {
    keepConfigurations: true,
  });
}

describe('suggestCases on the reference model', () => {
  test('recommends 001, 010 and 110 with gains 2, 2 and 1 to reach 11 of 11', () => {
    const result = suggestCases({ ...base, targetCoverage: 100, maxNewCases: 3 });
    expect(configs(result)).toEqual(['001', '010', '110']);
    expect(result.recommendations.map((r) => r.gain)).toEqual([2, 2, 1]);
    expect(result.recommendations.map((r) => r.projected.covered)).toEqual([8, 10, 11]);
    expect(result.recommendations.every((r) => r.kind === 'add-case')).toBe(true);
    expect(result.recommendations[0]?.values).toEqual({ A: 0, B: 0, C: 1 });
    expect(result).toMatchObject({
      algorithm: 'greedy-v2',
      basis: 'declared',
      baseline: { covered: 6, total: 11 },
      projected: { covered: 11, total: 11, percentage: 100 },
      targetReached: true,
      suggestionComplete: true,
      stopReason: 'target-reached',
      remaining: [],
    });
  });

  test('builds an each-choice suite at strength one', () => {
    const result = suggestCases({ model: { ...golden, strength: 1 }, cases: [] });
    expect(configs(result)).toEqual(['000', '111']);
    expect(result.projected).toMatchObject({ covered: 6, total: 6 });
  });

  test('builds the exhaustive suite at full strength', () => {
    const result = suggestCases({ model: { ...golden, strength: 3 }, cases: [] });
    expect(configs(result)).toEqual(['000', '001', '010', '011', '110', '111']);
    expect(result.recommendations.every((r) => r.gain === 1)).toBe(true);
    expect(result.targetReached).toBe(true);
  });

  test('returns nothing when the matrix already meets the target', () => {
    const result = suggestCases({
      model: golden,
      cases: goldenRows('000', '001', '010', '011', '110', '111'),
    });
    expect(result.recommendations).toEqual([]);
    expect(result.targetReached).toBe(true);
    expect(result.stopReason).toBe('target-reached');
  });

  test('stops at the case budget with a partial, honestly labelled result', () => {
    const result = suggestCases({ ...base, targetCoverage: 100, maxNewCases: 1 });
    expect(configs(result)).toEqual(['001']);
    expect(result.projected).toMatchObject({ covered: 8, total: 11 });
    expect(result).toMatchObject({
      targetReached: false,
      suggestionComplete: false,
      stopReason: 'case-budget',
    });
    expect(result.remaining).toHaveLength(3);
  });

  test('stops at a lower target', () => {
    const result = suggestCases({ ...base, targetCoverage: '72.727' });
    expect(configs(result)).toEqual(['001']);
    expect(result.targetReached).toBe(true);
    expect(suggestCases({ ...base, targetCoverage: 0 }).recommendations).toEqual([]);
  });

  test('scores one candidate to start a suite, since every bound starts at the group count', () => {
    const result = suggestCases({ model: golden, cases: [], maxNewCases: 1 });
    expect(configs(result)).toEqual(['000']);
    expect(result.recommendations[0]?.gain).toBe(3);
    expect(result.work.used).toBe(3);
  });

  test('counts one unit of work for each open group of each candidate it scores', () => {
    // 18 for the first choice: six candidates against 3 pair groups. 3 for the
    // second, whose first score confirms its bound. 2 for the third: only one
    // group still misses a pair, and two candidates are scored against it.
    // Scanning every remaining candidate for each choice would cost 18 + 15 + 12.
    const result = suggestCases(base);
    expect(configs(result)).toEqual(['001', '010', '110']);
    expect(result.work.used).toBe(23);
  });

  test('never commits a choice the work budget could not confirm', () => {
    // The first choice scores all six candidates against the 3 pair groups,
    // 18 units, because none reaches its bound of 3. All three groups still
    // miss a pair afterwards, so the next score costs 3 more.
    const afterOne = suggestCases({ ...base, limits: { suggestionWork: 20 } });
    expect(configs(afterOne)).toEqual(['001']);
    expect(afterOne.stopReason).toBe('work-budget');
    expect(afterOne.work).toEqual({ used: 18, budget: 20 });
    expect(afterOne.targetReached).toBe(false);

    const none = suggestCases({ ...base, limits: { suggestionWork: 17 } });
    expect(none.recommendations).toEqual([]);
    expect(none.stopReason).toBe('work-budget');
    expect(none.projected).toEqual(none.baseline);
  });

  test('searches to the target, and records no budget, when work has no limit', () => {
    const unlimited = suggestCases({ ...base, limits: { suggestionWork: null } });
    expect(configs(unlimited)).toEqual(['001', '010', '110']);
    expect(unlimited.stopReason).toBe('target-reached');
    // The budget is the null that was asked for, not the infinity the search counts against.
    expect(unlimited.work).toEqual({ used: 23, budget: null });
    expect(unlimited.limits.suggestionWork).toBeNull();
  });

  test('stops at the time limit with the cases chosen so far', () => {
    // The clock moves 1 ms each time it is looked at: when the enumeration
    // starts and ends, and then before each choice.
    let time = 0;
    const timed = (analysisTimeMs: number) =>
      suggestForInputs(
        prepareInputs(base.model, base.cases, { analysisTimeMs }),
        {},
        { now: () => time++ },
      );
    const part = timed(3);
    expect(configs(part)).toEqual(['001', '010']);
    expect(part).toMatchObject({
      stopReason: 'time-limit',
      targetReached: false,
      suggestionComplete: false,
      projected: { covered: 10, total: 11 },
      work: { used: 21, budget: 20_000_000 },
    });
    expect(part.remaining).toHaveLength(1);

    // The target is looked at before the time, so a search that is done is done.
    time = 0;
    const whole = timed(4);
    expect(whole.stopReason).toBe('target-reached');
    expect(whole.work.used).toBe(23);
    // Time that is over at the first look of the search is a result without cases.
    time = 0;
    const none = timed(1);
    expect(none).toMatchObject({
      recommendations: [],
      stopReason: 'time-limit',
      targetReached: false,
      projected: none.baseline,
      work: { used: 0, budget: 20_000_000 },
    });
    expect(none.remaining).toHaveLength(5);
  });

  test('stops with an error, and no result, when the time passes during the enumeration', () => {
    let time = 0;
    const inputs = prepareInputs(base.model, base.cases, { analysisTimeMs: 50 });
    expect(() => suggestForInputs(inputs, {}, { now: () => (time += 100) })).toThrow(
      'The run did not finish within 50 ms (analysisTimeMs)',
    );
  });

  test('holds the measuring of the existing cases to the time limit', () => {
    // Ten switches at strength 3, and the first hundred configurations as cases.
    const names = Array.from({ length: 10 }, (_, p) => `p${String(p)}`);
    const model = {
      schemaVersion: 1,
      id: 'measured',
      strength: 3,
      parameters: Object.fromEntries(names.map((name) => [name, [0, 1]])),
    };
    const cases = Array.from({ length: 100 }, (_, row) => ({
      id: `row-${String(row)}`,
      values: Object.fromEntries(names.map((name, p) => [name, (row >> (9 - p)) & 1])),
    }));
    const inputs = prepareInputs(model, cases, { analysisTimeMs: 50 });
    let reads = 0;
    // The time stands still for a number of looks and has run out after them.
    const lateAfter = (looks: number) => ({ now: () => (++reads > looks ? 1e9 : 0) });
    const clock = new Clock(50, lateAfter(Infinity));
    buildUniverse(inputs.model, inputs.limits, { keepConfigurations: true, clock });
    const enumeration = reads;
    reads = 0;
    expect(() => suggestForInputs(inputs, {}, lateAfter(enumeration))).toThrow(
      'The run did not finish within 50 ms (analysisTimeMs)',
    );
    expect(reads).toBe(enumeration + 1);
  });

  test('refuses to search a universe that did not keep its configurations', () => {
    const universe = buildUniverse(validateModel(golden), DEFAULT_LIMITS);
    expect(() => supplement(universe, new CoverageSet(universe), 100_000, 1, 1000, idle)).toThrow(
      /Internal error/,
    );
  });

  test('refuses more candidates than its keys can order exactly, before making room for them', () => {
    // Nothing is covered, so 3 pair groups are open and a key could reach
    // 4 x 2^52. A heap of 2^52 keys could not be allocated at all.
    const universe = { ...goldenUniverse(2), validConfigurations: 2 ** 52 };
    let refusal: unknown;
    try {
      supplement(universe, new CoverageSet(universe), 100_000, 5, 1000, idle);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(NwiseKitError);
    expect(refusal).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message:
        'The search cannot order 4503599627370496 configurations over 3 parameter groups exactly',
      diagnostics: [{ code: 'SEARCH_TOO_LARGE' }],
    });
  });

  test('stops when a candidate gains more than the bound it was given', () => {
    // 001 is covered. The first read answers for candidate 000 with 001, which
    // gains nothing, so 000 waits with a bound of 0. Scored again once the
    // four other configurations are chosen, it gains its own triple.
    const universe = goldenUniverse(3);
    const kept = universe.configurations as ConfigurationStore;
    let reads = 0;
    const drifting = new AnsweringStore((i, out) => {
      kept.read(reads++ === 0 ? 1 : i, out);
    });
    const covered = new CoverageSet(universe);
    covered.add([0, 0, 1]);
    expect(() =>
      supplement({ ...universe, configurations: drifting }, covered, 100_000, 10, 1000, idle),
    ).toThrow('Internal error: a candidate gained more than its bound');
    expect(covered.metric()).toMatchObject({ covered: 5, total: 6 });
  });

  test('stops when a score is not a number', () => {
    // No parameter has a value 7, so the candidate falls outside the map of
    // missing interactions and its gain cannot be counted.
    const universe = goldenUniverse(2);
    const outside = new AnsweringStore((_i, out) => {
      out.fill(7);
    });
    expect(() =>
      supplement(
        { ...universe, configurations: outside },
        new CoverageSet(universe),
        100_000,
        5,
        1000,
        idle,
      ),
    ).toThrow('Internal error: a candidate gained more than its bound');
  });

  test('refuses coverage that counts another strength than the one it searches', () => {
    const universe = buildUniverse(validateModel(checkout), DEFAULT_LIMITS, {
      keepConfigurations: true,
    });
    const singles = new CoverageSet(universe, universe.levels[0]);
    expect(() => supplement(universe, singles, 100_000, 1, 1000, idle)).toThrow(
      'Internal error: the search and the coverage disagree about a gain',
    );
  });
});

describe('flattenGroups', () => {
  test('lays out positions, strides and cell offsets group after group', () => {
    const universe = buildUniverse(validateModel(checkout), DEFAULT_LIMITS);
    const tables = flattenGroups(universe.groups, 2);
    // The first three parameters in canonical order have 2 values and the last, role, has 3.
    expect(Array.from(tables.position)).toEqual([0, 1, 0, 2, 0, 3, 1, 2, 1, 3, 2, 3]);
    expect(Array.from(tables.stride)).toEqual([2, 1, 2, 1, 3, 1, 2, 1, 3, 1, 3, 1]);
    expect(Array.from(tables.firstCell)).toEqual([0, 4, 8, 14, 18, 24]);
    expect(tables.cells).toBe(30);
  });

  test('keeps strides and offsets exact past 2^31 and 2^32', () => {
    const wide: Group = { parameters: [0, 1], strides: [2 ** 31 + 1, 1], size: 3 * 2 ** 30 };
    const tables = flattenGroups([wide, wide, wide, wide], 2);
    expect(Array.from(tables.firstCell)).toEqual([0, 3 * 2 ** 30, 6 * 2 ** 30, 9 * 2 ** 30]);
    expect(tables.firstCell[1]).toBe(3_221_225_472);
    expect(tables.firstCell[2]).toBe(6_442_450_944);
    expect(tables.stride[4]).toBe(2_147_483_649);
    expect(tables.cells).toBe(12_884_901_888);
  });
});

describe('requireExactKeys', () => {
  const refusal = (count: number, ceiling: number): NwiseKitError => {
    try {
      requireExactKeys(count, ceiling);
    } catch (error) {
      if (error instanceof NwiseKitError) {
        return error;
      }
      throw error;
    }
    throw new Error('expected requireExactKeys to throw');
  };

  test('accepts keys up to the largest safe integer', () => {
    expect(() => {
      requireExactKeys(2 ** 36 - 1, 2 ** 17 - 1);
    }).not.toThrow();
    expect(() => {
      requireExactKeys(Number.MAX_SAFE_INTEGER, 0);
    }).not.toThrow();
  });

  test('refuses a search whose keys would pass the largest safe integer', () => {
    const error = refusal(2 ** 36, 2 ** 17 - 1);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.message).toBe(
      'The search cannot order 68719476736 configurations over 131071 parameter groups exactly',
    );
    expect(error.diagnostics[0]).toMatchObject({ code: 'SEARCH_TOO_LARGE', severity: 'error' });
    expect(error.diagnostics[0]?.hint).toBe('Lower maxValidConfigurations or maxParameterGroups.');
  });
});

describe('suggestCases over more configurations than one chunk holds', () => {
  const OFF = '0'.repeat(17);
  const ALL_BUT_LAST = `${'1'.repeat(16)}0`;
  const ALL = '1'.repeat(17);

  test('scores the candidates of the first chunk in order until one reaches its bound', () => {
    const result = suggestCases({ model: switches, cases: [], maxNewCases: 2 });
    expect(configs(result)).toEqual([OFF, ALL_BUT_LAST]);
    expect(result.recommendations.map((r) => r.gain)).toEqual([136, 136]);
    expect(result.baseline).toMatchObject({ covered: 0, total: 528 });
    expect(result.projected).toMatchObject({ covered: 272, total: 528 });
    expect(result.stopReason).toBe('case-budget');
    // One score starts the suite. After it a candidate gains every pair but
    // those of two switches it leaves off, so the first to gain all 136 is the
    // last of the first chunk, and the one after it is never scored.
    expect(result.work.used).toBe(136 + (CONFIGURATIONS_PER_CHUNK - 1) * 136);
    expect(result.work.used).toBe(8_912_896);
  });

  test('looks at the clock within one choice, and stops there once the time has passed', () => {
    const universe = buildUniverse(validateModel(switches), DEFAULT_LIMITS, {
      keepConfigurations: true,
    });
    // The time stands still before the first two choices and has passed at the next look.
    const times = [0, 0];
    let reads = 0;
    const clock = new Clock(1, { now: () => times[reads++] ?? 5 });
    const search = supplement(universe, new CoverageSet(universe), 100_000, 10, Infinity, clock);
    expect(search.stopReason).toBe('time-limit');
    expect(search.picks.map((pick) => pick.indices.join(''))).toEqual([OFF]);
    // One score of 136 groups made the first choice. The second scored 30
    // candidates before the work passed 4,096 units, where the clock is looked at.
    expect(search.work).toBe(31 * 136);
    expect(reads).toBe(3);
  });

  test('picks the one configuration in the second chunk when it gains the most', () => {
    // Ten rows with the last switch off cover every pair that does not have it on:
    // two switches differ in some binary digit of their positions.
    const digits = [0, 1, 2, 3].flatMap((digit) =>
      [0, 1].map(
        (flip) => `${Array.from({ length: 16 }, (_, p) => ((p >> digit) & 1) ^ flip).join('')}0`,
      ),
    );
    const cases = switchRows(OFF, ALL_BUT_LAST, ...digits);
    const result = suggestCases({ model: switches, cases });
    expect(result.baseline).toMatchObject({ covered: 512, total: 528 });
    expect(configs(result)).toEqual([ALL]);
    expect(result.recommendations.map((r) => r.gain)).toEqual([16]);
    expect(result.projected).toMatchObject({ covered: 528, total: 528 });
    expect(result.stopReason).toBe('target-reached');
    // Only the 16 groups of the last switch miss a pair. Every candidate of the
    // first chunk is scored against them and gains nothing.
    expect(result.work.used).toBe((CONFIGURATIONS_PER_CHUNK + 1) * 16);
    expect(result.work.used).toBe(1_048_592);
  });
});

describe('suggestCases arguments', () => {
  test('needs run evidence for a runtime basis', () => {
    expect(rejection({ ...base, basis: 'observed' }).diagnostics[0]?.code).toBe(
      'BASIS_NEEDS_EVIDENCE',
    );
  });

  test.each([0, -1, 1.5, Number.NaN])('rejects a case budget of %d', (maxNewCases) => {
    expect(rejection({ ...base, maxNewCases }).code).toBe('INVALID_ARGUMENTS');
  });

  test.each(['101', '99.9999', 'all'])('rejects a target of %j', (targetCoverage) => {
    expect(rejection({ ...base, targetCoverage }).code).toBe('INVALID_ARGUMENTS');
  });

  test('rejects invalid matrices like the analysis does', () => {
    const bad = [{ id: 'x', values: { A: 1, B: 0, C: 0 } }];
    expect(rejection({ model: golden, cases: bad }).code).toBe('INVALID_MATRIX');
  });
});

describe('suggestion properties', () => {
  // The default work budget is far more than any of these small models needs.
  const run = (
    model: Parameters<typeof asInput>[0],
    rows: Assignment[],
    maxNewCases: number,
    suggestionWork = DEFAULT_LIMITS.suggestionWork,
  ) =>
    suggestCases({
      model: asInput(model),
      cases: rows.map((values, i) => ({ id: `case-${String(i)}`, values })),
      maxNewCases,
      limits: { suggestionWork },
    });

  test('recommends only new, distinct, valid configurations with falling positive gains', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const result = run(model, rows, 50);
        const keys = result.recommendations.map((r) => r.indices.join(','));
        expect(new Set(keys).size).toBe(keys.length);
        for (const r of result.recommendations) {
          expect(model.constraints.every((c) => holds(c.rule, r.values))).toBe(true);
          expect(r.kind).toBe('add-case');
          expect(r.gain).toBeGreaterThan(0);
        }
        const gains = result.recommendations.map((r) => r.gain);
        expect(gains).toEqual([...gains].sort((a, b) => b - a));
        const total = gains.reduce((sum, g) => sum + g, 0);
        expect(result.projected.covered - result.baseline.covered).toBe(total);
      }),
    );
  });

  test('reaches full coverage when the budget allows, as an independent analysis confirms', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows, valid }) => {
        const result = run(model, rows, valid.length);
        expect(result.targetReached).toBe(true);
        const combined = [...rows, ...result.recommendations.map((r) => r.values as Assignment)];
        const analysis = analyzeMatrix({
          model: asInput(model),
          cases: combined.map((values, i) => ({ id: `row-${String(i)}`, values })),
        });
        expect(analysis.metrics.declared).toEqual(result.projected);
        expect(analysis.metrics.declared.covered).toBe(analysis.metrics.declared.total);
      }),
    );
  });

  test('picks the same configurations with the same gains as a naive reference', () => {
    fc.assert(
      fc.property(scenarioArb, fc.integer({ min: 1, max: 8 }), ({ model, rows }, budget) => {
        const expected = naiveGreedy(model, rows, budget);
        const actual = run(model, rows, budget).recommendations;
        expect(actual.map((r) => [r.values, r.gain])).toEqual(
          expected.map((pick) => [pick.values, pick.gain]),
        );
      }),
      { numRuns: 300 },
    );
  });

  test('stops within any work budget at a prefix of the unlimited result', () => {
    fc.assert(
      fc.property(scenarioArb, fc.nat(), fc.boolean(), ({ model, rows, valid }, cut, fromEnd) => {
        const whole = run(model, rows, valid.length);
        expect(whole.stopReason).toBe('target-reached');
        // A budget from 1 up to the work the whole search needs, however much
        // that is, counted from either end so that both ends are drawn often.
        const needed = Math.max(1, whole.work.used);
        const budget = fromEnd ? needed - (cut % needed) : 1 + (cut % needed);
        const part = run(model, rows, valid.length, budget);
        expect(part.work.used).toBeLessThanOrEqual(budget);
        expect(part.recommendations).toEqual(
          whole.recommendations.slice(0, part.recommendations.length),
        );
        if (part.stopReason === 'work-budget') {
          expect(part.targetReached).toBe(false);
        } else {
          expect(part.recommendations).toEqual(whole.recommendations);
        }
      }),
      { numRuns: 300 },
    );
  });

  test('stops at any time limit with nothing or with a prefix of the unlimited result', () => {
    fc.assert(
      fc.property(
        scenarioArb,
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 1, max: 7 }),
        ({ model, rows, valid }, analysisTimeMs, step) => {
          const whole = run(model, rows, valid.length);
          const cases = rows.map((values, i) => ({ id: `case-${String(i)}`, values }));
          const inputs = prepareInputs(asInput(model), cases, { analysisTimeMs });
          let time = 0;
          let part: ReturnType<typeof suggestCases>;
          try {
            part = suggestForInputs(
              inputs,
              { maxNewCases: valid.length },
              { now: () => (time += step) },
            );
          } catch (error) {
            // The enumeration or the measuring was stopped, so there is no result.
            expect(error).toMatchObject({ code: 'ANALYSIS_INCOMPLETE' });
            return;
          }
          const chosen = part.recommendations;
          expect(chosen).toEqual(whole.recommendations.slice(0, chosen.length));
          if (chosen.length > 0) {
            expect(chosen.map((r) => [r.values, r.gain])).toEqual(
              naiveGreedy(model, rows, chosen.length).map((pick) => [pick.values, pick.gain]),
            );
          }
          if (part.stopReason === 'time-limit') {
            expect(part.targetReached).toBe(false);
            expect(part.work.used).toBeLessThanOrEqual(whole.work.used);
          } else {
            // Looking at the clock changes neither the choices nor the work counted.
            expect(part.stopReason).toBe('target-reached');
            expect(chosen).toEqual(whole.recommendations);
            expect(part.work).toEqual(whole.work);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  test('repeats the unlimited result under any budget that covers its work', () => {
    fc.assert(
      fc.property(scenarioArb, fc.nat({ max: 50 }), ({ model, rows, valid }, spare) => {
        const { durationMs: _a, limits: _b, work, ...whole } = run(model, rows, valid.length);
        // A budget is at least 1, even when the rows already cover everything.
        const enough = Math.max(1, work.used) + spare;
        const again = run(model, rows, valid.length, enough);
        const { durationMs: _c, limits: _d, work: sameWork, ...same } = again;
        expect(same).toEqual(whole);
        expect(sameWork).toEqual({ used: work.used, budget: enough });
      }),
      { numRuns: 200 },
    );
  });

  test('gives identical recommendations for identical inputs', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const { durationMs: _a, ...first } = run(model, rows, 5);
        const { durationMs: _b, ...second } = run(model, rows, 5);
        expect(second).toEqual(first);
      }),
      { numRuns: 50 },
    );
  });
});
