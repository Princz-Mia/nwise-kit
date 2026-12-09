import { renderProgress } from '../reports/terminal.js';
import type { Progress, RunOptions } from '../run.js';
import type { CliIo } from './io.js';

/** How long a run stays silent on a terminal. Most runs end sooner and show nothing. */
const TERMINAL_QUIET_MS = 1000;

/** How long a run stays silent where its lines are kept, as in a log file. */
const LOG_QUIET_MS = 10_000;

/** The least time between two lines that are kept. */
const LOG_INTERVAL_MS = 30_000;

/** The width taken for a terminal that does not say how wide it is. */
const DEFAULT_COLUMNS = 80;

/** Clears the terminal line from the cursor on. */
const ERASE = '\u001b[K';

/**
 * Tell the terminal to cut a line at its edge, and to wrap lines again. A
 * line that wrapped could not be drawn over, and a window can be made
 * narrower during a run than it was at the start.
 */
const NO_WRAP = '\u001b[?7l';
const WRAP = '\u001b[?7h';

export interface ProgressOptions {
  /** False when the user asked for no progress. */
  readonly enabled: boolean;
  /** What a search calls the interactions it covers. Only a search needs it. */
  readonly unit?: string;
}

/** Shows how far a run is, on standard error. */
export interface ProgressReporter {
  /** What to start each operation of the run with. */
  readonly run: RunOptions;
  /** Removes what is on the terminal, so that what is printed next starts on an empty line. */
  finish(): void;
}

/**
 * Progress for one command. On a terminal it is one line, drawn over
 * itself and removed at the end. Anywhere else it is a plain line now and
 * then, without control characters, so that a log shows a long run is
 * alive without filling up. Progress is extra: a failure to write it is
 * ignored and never ends the run.
 */
export function createProgress(io: CliIo, options: ProgressOptions): ProgressReporter {
  if (!options.enabled) {
    return { run: io.now === undefined ? {} : { now: io.now }, finish: () => undefined };
  }
  const unit = options.unit ?? 'interactions';
  const write = (text: string): void => {
    try {
      io.stderr(text);
    } catch {
      // Nobody may be reading standard error any more; the run goes on.
    }
  };
  // A command can run more than one operation, and each counts its time
  // from its own start. The line shows one time for the command: from the
  // first look any of them takes at the clock to the latest look, which is
  // the one a report follows. Watching the looks adds none.
  const read = io.now ?? ((): number => performance.now());
  let first: number | undefined;
  let latest = 0;
  const now = (): number => {
    latest = read();
    first ??= latest;
    return latest;
  };
  const width = fitting(io.stderrColumns);
  let drawn = false;
  let nextLine = LOG_QUIET_MS;
  const onProgress = (progress: Progress): void => {
    const elapsedMs = latest - (first ?? latest);
    const text = renderProgress({ ...progress, elapsedMs }, unit);
    if (io.stderrIsTTY !== true) {
      if (elapsedMs >= nextLine) {
        nextLine = elapsedMs + LOG_INTERVAL_MS;
        write(`${text}\n`);
      }
    } else if (elapsedMs >= TERMINAL_QUIET_MS) {
      drawn = true;
      // The line is cut as well, for a terminal that wraps whatever it is told.
      write(`\r${NO_WRAP}${text.slice(0, width)}${ERASE}${WRAP}`);
    }
  };
  const finish = (): void => {
    if (drawn) {
      drawn = false;
      write(`\r${ERASE}`);
    }
  };
  return { run: { now, onProgress }, finish };
}

/**
 * How many characters of a line are drawn on a terminal of `columns`. The
 * last column stays empty. A terminal whose size was never set can give
 * no width or a width of 0, which is taken as unknown.
 */
function fitting(columns: number | undefined): number {
  const known = columns !== undefined && Number.isInteger(columns) && columns > 1;
  return (known ? columns : DEFAULT_COLUMNS) - 1;
}

/** Runs `work` with its progress shown, and tidies the terminal whether it returns or throws. */
export function withProgress<T>(
  io: CliIo,
  options: ProgressOptions,
  work: (run: RunOptions) => T,
): T {
  const progress = createProgress(io, options);
  try {
    return work(progress.run);
  } finally {
    progress.finish();
  }
}
