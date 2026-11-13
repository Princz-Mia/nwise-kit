import { NwiseKitError } from './errors.js';

/**
 * How much work passes between looks at the wall clock. One unit is a
 * constraint check of an assignment, an update of one parameter group or
 * a look at one group for a candidate of a search.
 */
export const CLOCK_INTERVAL = 4096;

/** What the package itself may set for one run, apart from the limits. */
export interface RunOptions {
  /** Millisecond clock; replaceable so tests can exercise the time limit. */
  readonly now?: () => number;
}

/**
 * The time limit of one operation, shared by all of its steps. The time
 * runs from the first look at the clock, so an operation that is refused
 * before any work never reads it. Without a limit it is not read at all.
 */
export class Clock {
  /** Whether there is a time limit. A loop counts its work only when there is. */
  readonly active: boolean;
  private readonly now: () => number;
  private started: number | undefined;

  constructor(
    private readonly limitMs: number | null,
    options: RunOptions = {},
  ) {
    this.active = limitMs !== null;
    this.now = options.now ?? (() => performance.now());
  }

  /** Whether the time limit has passed. */
  expired(): boolean {
    if (this.limitMs === null) {
      return false;
    }
    const time = this.now();
    this.started ??= time;
    return time - this.started > this.limitMs;
  }

  /** Stops the operation, with an error and no partial result, once the time limit has passed. */
  check(): void {
    if (this.limitMs !== null && this.expired()) {
      const message = `The run did not finish within ${String(this.limitMs)} ms (analysisTimeMs)`;
      throw new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
        {
          code: 'ANALYSIS_TIME_EXCEEDED',
          severity: 'error',
          message: `${message}; no partial result is reported`,
          hint: 'Reduce the model, or raise analysisTimeMs; null means no time limit.',
          limit: { name: 'analysisTimeMs' },
        },
      ]);
    }
  }
}
