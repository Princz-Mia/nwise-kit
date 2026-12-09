import { NwiseKitError } from './errors.js';

/**
 * How much work passes between looks at the wall clock. One unit is a
 * constraint check of an assignment, an update of one parameter group or
 * a look at one group for a candidate of a search.
 */
export const CLOCK_INTERVAL = 4096;

/** The least time between two reports of how far a run is. */
export const PROGRESS_INTERVAL_MS = 250;

/**
 * Where a run is at one look at the clock. While the model is enumerated:
 * the configurations visited out of all, and how many were valid. While
 * cases are measured: the rows done out of all in the pass under way. A
 * measurement makes one pass for each strength, so the rows start again
 * with each, and the step names the strength of its pass. In a search: the
 * cases chosen, the interactions covered out of all valid ones and the
 * work done.
 */
export type Step =
  | {
      readonly phase: 'enumeration';
      readonly visited: number;
      readonly total: number;
      readonly valid: number;
    }
  | {
      readonly phase: 'coverage';
      readonly strength: number;
      readonly rows: number;
      readonly total: number;
    }
  | {
      readonly phase: 'search';
      readonly cases: number;
      readonly covered: number;
      readonly total: number;
      readonly work: number;
    };

/** A step with the time since the operation first looked at the clock. */
export type Progress = Step & { readonly elapsedMs: number };

/** What the package itself may set for one run, apart from the limits. */
export interface RunOptions {
  /** Millisecond clock; replaceable so tests can exercise the time limit. */
  readonly now?: () => number;
  /** Told how far the run is, at most once every `PROGRESS_INTERVAL_MS`. */
  readonly onProgress?: (progress: Progress) => void;
}

/**
 * The time of one operation, shared by all of its steps: its limit, and
 * how long it has run for whoever follows its progress. The time runs
 * from the first look at the clock, so an operation that is refused
 * before any work never reads it. With neither a limit nor anyone
 * following, it is not read at all.
 */
export class Clock {
  /** Whether the clock is ever looked at. A loop counts its work only when it is. */
  readonly active: boolean;
  private readonly now: () => number;
  private readonly onProgress: ((progress: Progress) => void) | undefined;
  private started: number | undefined;
  /** The time the operation had run at the latest look. */
  private elapsed = 0;
  private nextReport = PROGRESS_INTERVAL_MS;

  constructor(
    private readonly limitMs: number | null,
    options: RunOptions = {},
  ) {
    this.onProgress = options.onProgress;
    this.active = limitMs !== null || this.onProgress !== undefined;
    this.now = options.now ?? (() => performance.now());
  }

  /** Looks at the clock, and says whether the time limit has passed. */
  expired(): boolean {
    if (!this.active) {
      return false;
    }
    const time = this.now();
    this.started ??= time;
    this.elapsed = time - this.started;
    return this.limitMs !== null && this.elapsed > this.limitMs;
  }

  /** Stops the operation, with an error and no partial result, once the time limit has passed. */
  check(): void {
    if (this.expired()) {
      const message = `The run did not finish within ${String(this.limitMs)} ms (analysisTimeMs)`;
      throw new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
        {
          code: 'ANALYSIS_TIME_EXCEEDED',
          severity: 'error',
          message: `${message}; no partial result is reported`,
          hint: 'Reduce the model, or raise analysisTimeMs or switch it off.',
          limit: { name: 'analysisTimeMs' },
        },
      ]);
    }
  }

  /**
   * Passes `step` on to whoever follows the run, unless the last report is
   * too recent. It goes by the time of the latest look and takes none of
   * its own, so following a run never changes how often the clock is read.
   */
  report(step: Step): void {
    if (this.onProgress !== undefined && this.elapsed >= this.nextReport) {
      this.nextReport = this.elapsed + PROGRESS_INTERVAL_MS;
      this.onProgress({ ...step, elapsedMs: this.elapsed });
    }
  }
}
