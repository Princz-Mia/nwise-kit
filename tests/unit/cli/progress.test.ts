import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import type { CliIo } from '../../../src/cli/io.js';
import { createProgress } from '../../../src/cli/progress.js';
import { prepareInputs } from '../../../src/coverage/inputs.js';
import { matrixHash, modelHash } from '../../../src/model/canonical.js';
import { createRuntimeReport, formatReport } from '../../../src/reports/report.js';
import { neutralize } from '../../../src/reports/terminal.js';
import type { Step } from '../../../src/run.js';
import { evidence, testEntry } from '../evidence/helpers.js';
import type { Surroundings } from './helpers.js';
import { runCli, runCliOn } from './helpers.js';

const NAMES = Array.from({ length: 8 }, (_, i) => `p${String(i)}`);

/** Eight three-valued parameters: enough work for dozens of looks at the clock. */
const eight = {
  schemaVersion: 1,
  id: 'eight',
  strength: 2,
  parameters: Object.fromEntries(NAMES.map((name) => [name, [0, 1, 2]])),
};
const rows = [0, 1].map((value) => ({
  id: `all-${String(value)}`,
  values: Object.fromEntries(NAMES.map((name) => [name, value])),
}));
const matrix = { schemaVersion: 1, modelId: 'eight', cases: rows };

/** Returns the cursor to the start of the line; then removes what is left of the old line. */
const BACK = '\r';
const ERASE = '\u001b[K';
/** Around a line: the terminal cuts it at its edge, and wraps again what comes after. */
const NO_WRAP = '\u001b[?7l';
const WRAP = '\u001b[?7h';

let dir: string;
let model: string;
let cases: string;
let out: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nwise-kit-progress-'));
  model = join(dir, 'model.json');
  cases = join(dir, 'cases.json');
  out = join(dir, 'out.json');
  writeFileSync(model, JSON.stringify(eight));
  writeFileSync(cases, JSON.stringify(matrix));
});

/** The stepped clocks below pass any time limit long before a run ends. */
const NO_TIME_LIMIT = ['--limit', 'analysisTimeMs=none'];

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

/** Every command on the model, with what lets it run to its end by a clock that is stepped. */
function commands(): Record<string, string[]> {
  const report = join(dir, 'report.json');
  runCli('analyze', '--model', model, '--cases', cases, '--json', report);
  const search = ['--model', model, '--out', out, '--force', ...NO_TIME_LIMIT];
  const read = ['--input', report, ...NO_TIME_LIMIT];
  return {
    analyze: ['analyze', '--model', model, '--cases', cases, ...NO_TIME_LIMIT],
    check: ['check', ...read, '--metric', 'declared', '--min-coverage', '1'],
    report: ['report', ...read, '--html', join(dir, 'page.html'), '--force'],
    suggest: ['suggest', ...search],
    generate: ['generate', ...search],
  };
}

describe('progress on standard error', () => {
  test('is one line drawn over itself on a terminal, removed before the result', () => {
    const generate = ['generate', '--model', model, '--out', out, ...NO_TIME_LIMIT];
    const quiet = runCli(...generate, '--no-progress');
    const written = readFileSync(out, 'utf8');
    const terminal = { stderrIsTTY: true, now: stepping(1000) };
    const shown = runCliOn(terminal, ...generate, '--force');
    const lines = shown.writes.map(drawn);
    expect(lines.length).toBeGreaterThan(20);
    // Nothing is shown in the first second.
    expect(lines[0]).toMatch(/^nwise-kit: 1 s, enumerating 1% of 6561 configurations, \d+ valid$/);
    expect(lines.at(-2)).toMatch(/^nwise-kit: \d.*, \d+ cases chosen, \d+ of 252 pairs covered$/);
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(0, -1).every((line) => line.startsWith('nwise-kit: '))).toBe(true);
    // Progress changes neither the result nor what is printed of it.
    expect([shown.code, shown.stdout]).toEqual([quiet.code, quiet.stdout]);
    expect(readFileSync(out, 'utf8')).toBe(written);
  });

  test('is a plain line after ten seconds and every thirty from then on elsewhere', () => {
    const analyze = ['analyze', '--model', model, '--cases', cases, ...NO_TIME_LIMIT];
    const result = runCliOn({ now: stepping(1000) }, ...analyze);
    expect(result.code).toBe(0);
    expect(result.writes).toHaveLength(2);
    expect(result.writes[0]).toMatch(
      /^nwise-kit: 10 s, enumerating \d+% of 6561 configurations, \d+ valid\n$/,
    );
    expect(result.writes[1]).toMatch(
      /^nwise-kit: 40 s, enumerating \d+% of 6561 configurations, \d+ valid\n$/,
    );
    // A log keeps every character, so there is none that only a terminal understands.
    expect(neutralize(result.stderr.replaceAll('\n', ''))).toBe(result.stderr.replaceAll('\n', ''));
  });

  test.each(['analyze', 'check', 'report', 'suggest', 'generate'])(
    'is not shown by %s with --no-progress, however long the run takes',
    (command) => {
      const args = commands()[command] ?? [];
      for (const stderrIsTTY of [true, false]) {
        const on = (): Surroundings => ({ stderrIsTTY, now: stepping(60_000) });
        const quiet = runCliOn(on(), ...args, '--no-progress');
        const shown = runCliOn(on(), ...args);
        expect(quiet.stderr).toBe('');
        expect(shown.stderr).toContain('nwise-kit: 1 min 00 s, ');
        expect([shown.code, shown.stdout]).toEqual([quiet.code, quiet.stdout]);
      }
    },
  );

  test('is removed from the terminal before an error is printed', () => {
    const limit = ['--limit', 'analysisTimeMs=5000'];
    const terminal = { stderrIsTTY: true, now: stepping(1000) };
    const result = runCliOn(terminal, 'analyze', '--model', model, '--cases', cases, ...limit);
    expect(result.code).toBe(3);
    expect(result.writes.slice(0, -1).map(drawn).at(-1)).toBe('');
    expect(result.writes.at(-1)).toMatch(/^nwise-kit: ANALYSIS_INCOMPLETE: /);
    expect(result.writes).toHaveLength(7);
  });

  test.each([
    ['check', ['--metric', 'declared', '--min-coverage', '1']],
    ['report', ['--html', 'page.html']],
  ])('follows %s while it recomputes the report it reads', (command, rest) => {
    const report = join(dir, 'report.json');
    runCli('analyze', '--model', model, '--cases', cases, '--json', report);
    const args = rest.map((arg) => (arg === 'page.html' ? join(dir, arg) : arg));
    const read = [command, '--input', report, ...args, ...NO_TIME_LIMIT];
    const result = runCliOn({ now: stepping(1000) }, ...read);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/^nwise-kit: 10 s, enumerating \d+% of 6561 configurations, /);
  });

  test('times a command that reads a run and then searches as one', () => {
    const inputs = prepareInputs(eight, rows);
    const hashes = {
      modelHash: modelHash(inputs.model),
      matrixHash: matrixHash(inputs.model, inputs.cases),
    };
    const run = join(dir, 'run.json');
    const complete = evidence(
      rows.map((row) => testEntry(row.id)),
      hashes,
    );
    writeFileSync(
      run,
      formatReport(
        createRuntimeReport({ model: eight, matrix, evidence: complete, toolVersion: 'test' }),
      ),
    );
    const suggest = ['suggest', '--model', model, '--cases', cases, '--out', out];
    const terminal = { stderrIsTTY: true, now: stepping(100) };
    const result = runCliOn(terminal, ...suggest, '--basis', 'observed', '--run', run);
    expect(result.code).toBe(0);
    const lines = result.writes.map(drawn).slice(0, -1);
    const seconds = lines.map((line) => Number(/^nwise-kit: (\d+) s, /.exec(line)?.[1]));
    // The search is timed from its own start, yet the time shown goes on from the reading.
    expect(seconds.every((n, i) => n >= (seconds[i - 1] ?? 1))).toBe(true);
    // A line follows every third look at this clock, the first a second into the run.
    expect(seconds.at(-1)).toBeGreaterThanOrEqual(Math.floor(1 + 0.3 * (lines.length - 1)));
    const phases = lines.map((line) => (line.includes('enumerating') ? 'e' : 's')).join('');
    expect(phases).toMatch(/^e+s+$/);
    // A search says what its interactions are called at the strength of the model.
    const searching = lines.filter((line) => !line.includes('enumerating'));
    const text = /, \d+ cases? chosen, \d+ of 252 pairs covered$/;
    expect(searching.filter((line) => !text.test(line))).toEqual([]);
    // Both enumerations are shown: the second starts again from the first configurations.
    const percents = lines.map((line) => Number(/enumerating (\d+)%/.exec(line)?.[1] ?? 100));
    expect(percents.some((percent, i) => percent < (percents[i - 1] ?? 0))).toBe(true);
  });

  test.each(['analyze', 'check', 'suggest', 'generate', 'report'])(
    'can be turned off for %s, as its help says',
    (command) => {
      const help = runCli(command, '--help').stdout;
      expect(help).toContain('--no-progress ');
      expect(help).toContain('Do not show progress on standard error\n');
    },
  );
});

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
