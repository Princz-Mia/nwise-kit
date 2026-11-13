import { describe, expect, test } from 'vitest';
import type { CliIo } from '../../../src/cli/io.js';
import { createProgress } from '../../../src/cli/progress.js';
import { neutralize } from '../../../src/reports/terminal.js';
import type { Step } from '../../../src/run.js';

/** Returns the cursor to the start of the line; then removes what is left of the old line. */
const BACK = '\r';
const ERASE = '\u001b[K';
/** Around a line: the terminal cuts it at its edge, and wraps again what comes after. */
const NO_WRAP = '\u001b[?7l';
const WRAP = '\u001b[?7h';

/** A clock that is `stepMs` further each time it is looked at. */
function stepping(stepMs: number): () => number {
  let time = 0;
  return () => (time += stepMs);
}

/** The text of a line drawn on a terminal, which must be nothing but that line; '' where it is removed. */
function drawn(write: string): string {
  if (write === `${BACK}${ERASE}`) {
    return '';
  }
  const [before, after] = [`${BACK}${NO_WRAP}`, `${ERASE}${WRAP}`];
  expect(write.startsWith(before) && write.endsWith(after)).toBe(true);
  const text = write.slice(before.length, -after.length);
  // No other character moves the cursor or starts another line.
  expect(neutralize(text)).toBe(text);
  expect(text).not.toBe('');
  return text;
}

describe('createProgress', () => {
  const step = { phase: 'search', cases: 2, covered: 30, total: 40, work: 9 } as const;

  function io(stderr: (text: string) => void, rest: Partial<CliIo> = {}): CliIo {
    return { stdout: () => undefined, stderr, toolVersion: 'test', ...rest };
  }

  /**
   * The seconds shown by the lines written while the clock is looked at at
   * each time given. A look with a second number is followed by a report,
   * and the number is the time the operation under way has counted.
   */
  function secondsShown(
    stderrIsTTY: boolean,
    looks: readonly (readonly [number, number?])[],
  ): (string | undefined)[] {
    const writes: string[] = [];
    let look = 0;
    const now = (): number => looks[look++]?.[0] ?? 0;
    const terminal = io((chunk) => writes.push(chunk), { stderrIsTTY, now });
    const progress = createProgress(terminal, { enabled: true });
    for (const [, elapsedMs] of looks) {
      progress.run.now?.();
      if (elapsedMs !== undefined) {
        progress.run.onProgress?.({ ...step, elapsedMs });
      }
    }
    return writes.map((write) => /nwise-kit: (\d+) s, /.exec(write)?.[1]);
  }

  /** What a terminal of `rest` is sent for one report at the second look at its clock, and at the end. */
  function written(rest: Partial<CliIo>, report: Step = step, unit = 'pairs'): string[] {
    const writes: string[] = [];
    const now = stepping(2000);
    const terminal = io((chunk) => writes.push(chunk), { stderrIsTTY: true, now, ...rest });
    const progress = createProgress(terminal, { enabled: true, unit });
    progress.run.now?.();
    progress.run.now?.();
    progress.run.onProgress?.({ ...report, elapsedMs: 0 });
    progress.finish();
    // Once the line is removed there is nothing left to remove.
    progress.finish();
    return writes;
  }

  test('waits a second on a terminal, and ten elsewhere with thirty between lines', () => {
    const from = (start: number, times: readonly number[]): [number, number?][] => [
      [start],
      ...times.map((time): [number, number] => [start + time, time]),
    ];
    expect(secondsShown(true, from(500, [250, 999, 1000, 1250]))).toEqual(['1', '1']);
    const kept = from(0, [9999, 10_000, 39_999, 40_000, 55_000]);
    expect(secondsShown(false, kept)).toEqual(['10', '40']);
  });

  test('shows the time since the first look of a command, across its operations', () => {
    // A second operation starts its own time where the first ended, wherever that was.
    const second = [[1400], [2900, 1500], [3200, 1800]] as const;
    const late = secondsShown(true, [[100], [1100, 1000], [1400, 1300], ...second]);
    expect(late).toEqual(['1', '1', '2', '3']);
    const early = secondsShown(true, [[0], [3000, 3000], [5000, 5000], [5000], [5250, 250]]);
    expect(early).toEqual(['3', '5', '5']);
    const kept = [[0], [12_000, 12_000], [20_000], [41_999, 21_999], [42_000, 22_000]] as const;
    expect(secondsShown(false, kept)).toEqual(['12', '42']);
  });

  test('cuts a line to the width of the terminal, taken as 80 characters when unknown', () => {
    const unit = 'interactions of a strength with a long name';
    const text = `nwise-kit: 2 s, 2 cases chosen, 30 of 40 ${unit} covered`;
    expect(text.length).toBeGreaterThan(80);
    for (const [stderrColumns, shown] of [
      [20, text.slice(0, 19)],
      [undefined, text.slice(0, 79)],
      // A terminal whose size was never set says 0.
      [0, text.slice(0, 79)],
      [1, text.slice(0, 79)],
      [Number.NaN, text.slice(0, 79)],
      [200, text],
    ] as const) {
      expect(written({ stderrColumns }, step, unit)).toEqual([
        `\r\u001b[?7l${shown}\u001b[K\u001b[?7h`,
        '\r\u001b[K',
      ]);
    }
  });

  test('keeps the time and whole numbers when a long line is cut to 80 characters', () => {
    const enumeration = { phase: 'enumeration', total: 129_140_163, valid: 60_000_000 } as const;
    const search = { phase: 'search', covered: 53_000, total: 53_760, work: 9 } as const;
    const lines = [
      written({ now: stepping(65_000) }, { ...enumeration, visited: 60_000_000 }),
      written({ now: stepping(3_725_000) }, { ...search, cases: 512 }, '4-way interactions'),
    ].map((writes) => drawn(writes[0] ?? ''));
    expect(lines).toEqual([
      'nwise-kit: 1 min 05 s, enumerating 46% of 129140163 configurations, 60000000 va',
      'nwise-kit: 1 h 02 min, 512 cases chosen, 53000 of 53760 4-way interactions cove',
    ]);
  });

  test('goes on when standard error cannot be written to', () => {
    let refused = 0;
    const refuse = (): never => {
      refused++;
      throw new Error('EPIPE');
    };
    for (const stderrIsTTY of [true, false]) {
      const terminal = io(refuse, { stderrIsTTY, now: stepping(60_000) });
      const progress = createProgress(terminal, { enabled: true });
      expect(() => {
        progress.run.now?.();
        progress.run.now?.();
        progress.run.onProgress?.({ ...step, elapsedMs: 0 });
        progress.finish();
      }).not.toThrow();
    }
    // The line and its removal on a terminal, and one line elsewhere.
    expect(refused).toBe(3);
  });

  test('passes the clock on and nothing else when progress is off', () => {
    const now = (): number => 0;
    const silent = (): void => undefined;
    const off = createProgress(io(silent, { now }), { enabled: false });
    expect(off.run).toEqual({ now });
    expect(createProgress(io(silent), { enabled: false }).run).toEqual({});
    expect(() => {
      off.finish();
    }).not.toThrow();
  });
});
