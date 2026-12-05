import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../src/errors.js';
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
          hint: 'Reduce the model, or raise analysisTimeMs; null means no time limit.',
          limit: { name: 'analysisTimeMs' },
        },
      ],
    });
  });

  test('reads the real clock unless it is given another', () => {
    const clock = new Clock(60_000);
    expect(clock.expired()).toBe(false);
    expect(clock.expired()).toBe(false);
  });
});
