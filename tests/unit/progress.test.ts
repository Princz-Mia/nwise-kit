import { describe, expect, test } from 'vitest';
import { analyzeInputs } from '../../src/coverage/analyze.js';
import { prepareInputs } from '../../src/coverage/inputs.js';
import type { Limits } from '../../src/model/limits.js';
import type { Progress, RunOptions } from '../../src/run.js';
import type { SuggestionResult } from '../../src/suggestions/greedy.js';
import { suggestForInputs } from '../../src/suggestions/greedy.js';
import { golden, goldenRows } from '../fixtures/models.js';

const NAMES = Array.from({ length: 8 }, (_, i) => `p${String(i)}`);

/** Eight three-valued parameters: 6,561 configurations, all valid, and 252 pairs. */
const eight = {
  schemaVersion: 1,
  id: 'eight',
  strength: 2,
  parameters: Object.fromEntries(NAMES.map((name) => [name, [0, 1, 2]])),
};

/** The first `count` configurations of `eight` in canonical order, as cases. */
function firstRows(count: number): { id: string; values: Record<string, number> }[] {
  return Array.from({ length: count }, (_, row) => ({
    id: `row-${String(row)}`,
    values: Object.fromEntries(NAMES.map((name, p) => [name, Math.floor(row / 3 ** (7 - p)) % 3])),
  }));
}

/** What a run reports, and how often it looks at a clock that is `stepMs` further each time. */
function follow(
  stepMs: number,
  work: (run: RunOptions) => unknown,
  followed = true,
): { events: Progress[]; reads: number } {
  const events: Progress[] = [];
  let reads = 0;
  work({
    now: () => ++reads * stepMs,
    ...(followed ? { onProgress: (progress: Progress) => events.push(progress) } : {}),
  });
  return { events, reads };
}

function phase<P extends Progress['phase']>(
  events: readonly Progress[],
  name: P,
): Extract<Progress, { phase: P }>[] {
  return events.filter((event): event is Extract<Progress, { phase: P }> => event.phase === name);
}

/** Whether no number is smaller than the one before it. */
function neverFalls(numbers: readonly number[]): boolean {
  return numbers.every((n, i) => i === 0 || n >= (numbers[i - 1] ?? 0));
}

const noTimeLimit: Partial<Limits> = { analysisTimeMs: null };

describe('progress of a run', () => {
  test('says how far the enumeration is, further each time', () => {
    const inputs = prepareInputs(eight, [], noTimeLimit);
    const { events } = follow(100, (run) => analyzeInputs(inputs, run));
    const steps = phase(events, 'enumeration');
    expect(steps.length).toBeGreaterThan(5);
    expect(steps.length).toBe(events.length);
    steps.forEach((step, i) => {
      expect(step.total).toBe(6561);
      expect(step.visited).toBeGreaterThan(steps[i - 1]?.visited ?? 0);
      expect(step.visited).toBeLessThan(step.total);
      // The model has no constraints, so every configuration visited was valid.
      expect(step.valid).toBe(step.visited);
      // The engine spaces its reports; whoever follows need not.
      expect(step.elapsedMs).toBeGreaterThanOrEqual((steps[i - 1]?.elapsedMs ?? 0) + 250);
    });
  });

  test('says how many rows of a pass are measured', () => {
    const inputs = prepareInputs(eight, firstRows(2000), noTimeLimit);
    const { events } = follow(100, (run) => analyzeInputs(inputs, run));
    const steps = phase(events, 'coverage');
    expect(steps.length).toBeGreaterThan(2);
    // The measuring comes after the enumeration and is timed with it.
    expect(events.slice(-steps.length)).toEqual(steps);
    expect(neverFalls(events.map((event) => event.elapsedMs))).toBe(true);
    expect(steps.every((step) => step.total === 2000 && step.rows <= 2000)).toBe(true);
    // The rows are gone through once for each strength, and each pass says which it is.
    const passes = [1, 2].map((strength) =>
      steps.filter((step) => step.strength === strength).map((step) => step.rows),
    );
    expect(passes.flat()).toEqual(steps.map((step) => step.rows));
    // A look comes after 4096 updates of a group: 512 rows of 8 values, 147 rows of 28 pairs.
    const rowsPerLook = [512, 147];
    passes.forEach((pass, p) => {
      expect(pass.length).toBeGreaterThan(p * 2);
      pass.forEach((rows, i) => {
        expect(rows % (rowsPerLook[p] ?? 1)).toBe(0);
        expect(rows).toBeGreaterThan(pass[i - 1] ?? 0);
      });
    });
  });

  test('says how far a search is, and never less than before', () => {
    const inputs = prepareInputs(eight, [], noTimeLimit);
    let result: SuggestionResult | undefined;
    const { events } = follow(100, (run) => {
      result = suggestForInputs(inputs, { maxNewCases: 50 }, run);
    });
    const steps = phase(events, 'search');
    expect(steps.length).toBeGreaterThan(5);
    expect(neverFalls(steps.map((step) => step.cases))).toBe(true);
    expect(neverFalls(steps.map((step) => step.work))).toBe(true);
    expect(steps.at(-1)?.cases).toBeGreaterThan(1);
    // What is covered is what the cases chosen by then cover, as the result gives it.
    const coveredAfter = [0, ...(result?.recommendations ?? []).map((r) => r.projected.covered)];
    expect(coveredAfter.at(-1)).toBe(252);
    for (const step of steps) {
      expect(step.total).toBe(252);
      expect(step.covered).toBe(coveredAfter[step.cases]);
    }
  });

  test('looks at the clock no more often when the run is followed', () => {
    const limits = { analysisTimeMs: 1e9 };
    const analysis = prepareInputs(eight, firstRows(2000), limits);
    const search = prepareInputs(eight, [], limits);
    for (const work of [
      (run: RunOptions) => analyzeInputs(analysis, run),
      (run: RunOptions) => suggestForInputs(search, { maxNewCases: 50 }, run),
    ]) {
      const followed = follow(100, work);
      expect(followed.events.length).toBeGreaterThan(5);
      expect(followed.reads).toBe(follow(100, work, false).reads);
    }
  });

  test('changes no result, and stops no run that has no time limit', () => {
    const inputs = prepareInputs(eight, firstRows(3), noTimeLimit);
    const options = { maxNewCases: 50 };
    const plain = suggestForInputs(inputs, options);
    let followed: unknown;
    // A clock an hour further at each look would have passed any limit there was.
    const { events } = follow(3_600_000, (run) => {
      followed = suggestForInputs(inputs, options, run);
    });
    expect(events.length).toBeGreaterThan(5);
    expect(followed).toEqual({ ...plain, durationMs: expect.any(Number) as number });
  });

  test('reports nothing for a run of less work than one look at the clock', () => {
    const inputs = prepareInputs(golden, goldenRows('000', '111'), noTimeLimit);
    // The few looks such a run takes are each a minute apart, yet none is at a report.
    const analysis = follow(60_000, (run) => analyzeInputs(inputs, run));
    const search = follow(60_000, (run) => suggestForInputs(inputs, {}, run));
    expect(analysis.events).toEqual([]);
    expect(search.events).toEqual([]);
    expect(analysis.reads).toBeGreaterThan(0);
    expect(search.reads).toBeGreaterThan(0);
  });
});
