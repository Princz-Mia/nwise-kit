import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { analyzeMatrix } from '../../../src/coverage/analyze.js';
import type { StaticAnalysis } from '../../../src/coverage/analyze.js';
import { buildUniverse } from '../../../src/coverage/universe.js';
import type { Diagnostic } from '../../../src/errors.js';
import { NwiseKitError } from '../../../src/errors.js';
import type { Limits } from '../../../src/model/limits.js';
import { DEFAULT_LIMITS } from '../../../src/model/limits.js';
import type { Model } from '../../../src/model/types.js';
import { validateModel } from '../../../src/model/validate-model.js';
import type { Assignment, ReferenceModel } from '../../reference/brute-force.js';
import { referenceCoverage, validAssignments } from '../../reference/brute-force.js';
import { asInput, modelArb, scenarioArb } from '../../support/arbitraries.js';

function analyze(model: ReferenceModel, rows: Assignment[]): StaticAnalysis {
  return analyzeMatrix({
    model: asInput(model),
    cases: rows.map((values, i) => ({ id: `case-${String(i)}`, values })),
  });
}

function missingKeys(analysis: StaticAnalysis): Set<string> {
  return new Set(
    analysis.missing.declared.map((m) => JSON.stringify(m.parameters.map((p, i) => [p, m.values[i]]))),
  );
}

describe('exact coverage against the brute-force reference', () => {
  test('agrees on totals, covered counts, groups and missing interactions', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const expected = referenceCoverage(model, rows);
        const actual = analyze(model, rows);
        expect(actual.metrics.declared.total).toBe(expected.total);
        expect(actual.metrics.declared.covered).toBe(expected.covered);
        expect(actual.universe.validConfigurations).toBe(expected.valid.length);
        expect(missingKeys(actual)).toEqual(expected.missing);
        for (const group of actual.groups) {
          const counts = expected.groups.get(JSON.stringify(group.parameters));
          expect([group.declared.covered, group.declared.total]).toEqual([counts?.covered, counts?.total]);
        }
      }),
      { numRuns: 300 },
    );
  });

  test('agrees on the coverage profile at every strength', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const actual = analyze(model, rows).profile;
        expect(actual.map((p) => p.strength)).toEqual(
          Array.from({ length: model.strength }, (_, i) => i + 1),
        );
        for (const level of actual) {
          const expected = referenceCoverage({ ...model, strength: level.strength }, rows);
          expect([level.declared.covered, level.declared.total]).toEqual([
            expected.covered,
            expected.total,
          ]);
        }
      }),
      { numRuns: 200 },
    );
  });

  test('reports an unsatisfiable model exactly when the reference finds no valid configuration', () => {
    fc.assert(
      fc.property(modelArb, (model) => {
        const satisfiable = validAssignments(model).length > 0;
        let code: string | undefined;
        try {
          analyze(model, []);
        } catch (error) {
          if (!(error instanceof NwiseKitError)) {
            throw error;
          }
          code = error.code;
        }
        expect(code).toBe(satisfiable ? undefined : 'UNSATISFIABLE_MODEL');
      }),
      { numRuns: 300 },
    );
  });
});

describe('coverage properties', () => {
  test('group totals add up to the overall counts', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const { groups, metrics } = analyze(model, rows);
        expect(groups.reduce((sum, g) => sum + g.declared.total, 0)).toBe(metrics.declared.total);
        expect(groups.reduce((sum, g) => sum + g.declared.covered, 0)).toBe(metrics.declared.covered);
      }),
    );
  });

  test('adding a valid row never lowers coverage', () => {
    fc.assert(
      fc.property(
        scenarioArb.chain((s) => fc.record({ s: fc.constant(s), extra: fc.constantFrom(...s.valid) })),
        ({ s, extra }) => {
          const before = analyze(s.model, s.rows).metrics.declared.covered;
          const after = analyze(s.model, [...s.rows, extra]).metrics.declared.covered;
          expect(after).toBeGreaterThanOrEqual(before);
        },
      ),
    );
  });

  test('row order and duplicates do not change any count', () => {
    fc.assert(
      fc.property(
        scenarioArb.chain((s) =>
          fc.record({
            s: fc.constant(s),
            reordered: fc.shuffledSubarray(s.rows, { minLength: s.rows.length, maxLength: s.rows.length }),
          }),
        ),
        ({ s, reordered }) => {
          const base = analyze(s.model, s.rows);
          const other = analyze(s.model, [...reordered, ...s.rows.slice(0, 2)]);
          expect(other.metrics).toEqual(base.metrics);
          expect(other.groups).toEqual(base.groups);
          expect(other.missing).toEqual(base.missing);
        },
      ),
    );
  });

  test('the complete valid set covers 100%', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, valid }) => {
        const { metrics, missing } = analyze(model, valid);
        expect(metrics.declared.covered).toBe(metrics.declared.total);
        expect(metrics.declared.percentage).toBe(100);
        expect(missing.declared).toEqual([]);
      }),
    );
  });

  test('gives identical results for identical inputs', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model, rows }) => {
        const { durationMs: _a, ...first } = analyze(model, rows);
        const { durationMs: _b, ...second } = analyze(model, rows);
        expect(second).toEqual(first);
      }),
      { numRuns: 50 },
    );
  });
});

/** The diagnostics of a model refused as over the limits; none when it is analysed. */
function refusal(
  model: Model,
  limits: Partial<Limits>,
  keepConfigurations = false,
): readonly Diagnostic[] {
  try {
    buildUniverse(model, { ...DEFAULT_LIMITS, ...limits }, { keepConfigurations });
  } catch (error) {
    if (error instanceof NwiseKitError && error.code === 'LIMIT_EXCEEDED') {
      return error.diagnostics;
    }
    throw error;
  }
  return [];
}

/** The limits each diagnostic of a refusal names, with the values they need. */
function refusedOn(model: Model, limits: Partial<Limits>, keepConfigurations = false): unknown[] {
  return refusal(model, limits, keepConfigurations).map((d) => d.limit);
}

describe('what a model is counted to need before it is enumerated', () => {
  test('is what the analysis then builds: raw configurations, groups and value combinations', () => {
    fc.assert(
      fc.property(scenarioArb, ({ model }) => {
        const prepared = validateModel(asInput(model));
        const universe = buildUniverse(prepared, DEFAULT_LIMITS);
        const groups = universe.levels.flatMap((level) => level.groups);
        const needs = {
          maxRawConfigurations: universe.rawConfigurations,
          maxParameterGroups: groups.length,
          maxInteractionCells: groups.reduce((sum, group) => sum + group.size, 0),
        };
        expect(refusedOn(prepared, needs)).toEqual([]);
        const oneLess = Object.fromEntries(
          Object.entries(needs).map(([name, needed]) => [name, needed - 1]),
        );
        expect(refusedOn(prepared, oneLess)).toEqual(
          Object.entries(needs).map(([name, needed]) => ({ name, needed })),
        );
      }),
    );
  });

  test('is exact for groups and value combinations up to the largest safe integer', () => {
    const shape = fc
      .integer({ min: 1, max: 70 })
      .chain((n) =>
        fc.tuple(fc.constant(n), fc.integer({ min: 1, max: n }), fc.integer({ min: 1, max: 3 })),
      );
    fc.assert(
      fc.property(shape, ([n, strength, values]) => {
        const parameters = Object.fromEntries(
          Array.from({ length: n }, (_, i) => [
            `p${String(i)}`,
            Array.from({ length: values }, (_, v) => v),
          ]),
        );
        const prepared = validateModel(
          { schemaVersion: 1, id: 'wide', strength, parameters },
          { ...DEFAULT_LIMITS, maxParameters: n },
        );
        // Sets of each size by the binomial rule, each with `values` to the size combinations.
        let sets = 1n;
        let groups = 0n;
        let cells = 0n;
        for (let size = 1; size <= strength; size++) {
          sets = (sets * BigInt(n - size + 1)) / BigInt(size);
          groups += sets;
          cells += sets * BigInt(values) ** BigInt(size);
        }
        const exact = (count: bigint): boolean => count <= BigInt(Number.MAX_SAFE_INTEGER);
        const allExact = exact(BigInt(values) ** BigInt(n)) && exact(groups) && exact(cells);
        // A count that is not exact is beyond any limit, and then only such counts are listed.
        const expected = (name: string, count: bigint): unknown[] => {
          if (!exact(count)) {
            return [undefined];
          }
          return allExact ? [{ name, needed: Number(count) }] : [];
        };
        const refused = refusal(prepared, { maxParameterGroups: 0, maxInteractionCells: 0 });
        const named = (code: string): unknown[] =>
          refused.filter((d) => d.code === code).map((d) => d.limit);
        expect(named('PARAMETER_GROUPS_EXCEEDED')).toEqual(expected('maxParameterGroups', groups));
        expect(named('INTERACTION_CELLS_EXCEEDED')).toEqual(expected('maxInteractionCells', cells));
      }),
    );
  });

  test('includes every interaction and configuration of a model without constraints', () => {
    fc.assert(
      fc.property(modelArb, (model) => {
        const prepared = validateModel(asInput({ ...model, constraints: [] }));
        const universe = buildUniverse(prepared, DEFAULT_LIMITS);
        expect(universe.validConfigurations).toBe(universe.rawConfigurations);
        const needs = {
          maxInteractions: universe.interactions,
          maxValidConfigurations: universe.validConfigurations,
        };
        expect(refusedOn(prepared, needs, true)).toEqual([]);
        const oneLess = {
          maxInteractions: needs.maxInteractions - 1,
          maxValidConfigurations: needs.maxValidConfigurations - 1,
        };
        expect(refusedOn(prepared, oneLess, true)).toEqual([
          { name: 'maxInteractions', needed: universe.interactions },
          { name: 'maxValidConfigurations', needed: universe.validConfigurations },
        ]);
        // Measuring coverage keeps no configurations, so their limit does not apply.
        expect(refusedOn(prepared, { maxValidConfigurations: oneLess.maxValidConfigurations })).toEqual(
          [],
        );
      }),
    );
  });
});
