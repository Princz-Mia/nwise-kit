/** Where the CLI writes, and what it reports as its version. */
export interface CliIo {
  /** Summaries and results. */
  readonly stdout: (text: string) => void;
  /** Diagnostics, errors and progress. */
  readonly stderr: (text: string) => void;
  readonly toolVersion: string;
  /** Whether standard error is a terminal, where a line can be drawn over. */
  readonly stderrIsTTY?: boolean;
  /** How many characters fit on one line of that terminal. */
  readonly stderrColumns?: number | undefined;
  /** Millisecond clock of a run; replaceable so tests can step it. */
  readonly now?: () => number;
}
