import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../src/errors.js';
import type { Progress, Step } from '../../src/run.js';
import { Clock } from '../../src/run.js';

describe('Clock', () => {
  test('never reads the time when there is no limit', () => {
    let reads = 0;
    const clock = new Clock(null, { now: () => reads++ });
    expect(clock.active).toBe(false);
    expect(clock.expired()).toBe(false);
    expect(() => {
      clock.check();
    }).not.toThrow();
    expect(reads).toBe(0);
  });

  test('starts the time at the first look, not when it is made', () => {
    const times = [1000, 1050, 1051];
    let reads = 0;
    const clock = new Clock(50, { now: () => times[reads++] ?? 0 });
    expect(clock.active).toBe(true);
    expect(reads).toBe(0);
    expect(clock.expired()).toBe(false);
    // Exactly the limit has passed, which is still within it.
    expect(clock.expired()).toBe(false);
    expect(clock.expired()).toBe(true);
    expect(reads).toBe(3);
  });

  test('stops with an incomplete analysis that names the limit once the time has passed', () => {
    let time = 0;
    const clock = new Clock(50, { now: () => (time += 100) });
    clock.check();
    let error: unknown;
    try {
      clock.check();
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(NwiseKitError);
    expect(error).toMatchObject({
      code: 'ANALYSIS_INCOMPLETE',
      message: 'The run did not finish within 50 ms (analysisTimeMs)',
      diagnostics: [
        {
          code: 'ANALYSIS_TIME_EXCEEDED',
          severity: 'error',
          message:
            'The run did not finish within 50 ms (analysisTimeMs); no partial result is reported',
          hint: 'Reduce the model, or raise analysisTimeMs or switch it off.',
          limit: { name: 'analysisTimeMs' },
        },
      ],
    });
  });

  test('is looked at without a limit once the run is followed, and then never expires', () => {
    let time = 0;
    const clock = new Clock(null, { now: () => (time += 1e9), onProgress: () => undefined });
    expect(clock.active).toBe(true);
    expect(clock.expired()).toBe(false);
    expect(() => {
      clock.check();
    }).not.toThrow();
    expect(time).toBe(2e9);
  });

  test('reports at most every 250 ms, by the time of the latest look and no look of its own', () => {
    const times = [1000, 1249, 1250, 1499, 1500, 9000];
    let reads = 0;
    const seen: Progress[] = [];
    const clock = new Clock(null, {
      now: () => times[reads++] ?? 0,
      onProgress: (progress) => seen.push(progress),
    });
    const step = (rows: number): Step => ({ phase: 'coverage', strength: 2, rows, total: 6 });
    // Before any look no time has passed, so there is nothing to report yet.
    clock.report(step(0));
    for (let rows = 1; rows <= 6; rows++) {
      clock.check();
      clock.report(step(rows));
      // A second report at the same look is too soon after the first.
      clock.report(step(rows));
    }
    expect(reads).toBe(6);
    expect(seen).toEqual([
      { phase: 'coverage', strength: 2, rows: 3, total: 6, elapsedMs: 250 },
      { phase: 'coverage', strength: 2, rows: 5, total: 6, elapsedMs: 500 },
      { phase: 'coverage', strength: 2, rows: 6, total: 6, elapsedMs: 8000 },
    ]);
  });

  test('reads the real clock unless it is given another', () => {
    const clock = new Clock(60_000);
    expect(clock.expired()).toBe(false);
    expect(clock.expired()).toBe(false);
  });
});
