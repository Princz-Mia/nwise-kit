import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bin = join(root, 'dist', 'cli', 'index.js');

const NAMES = Array.from({ length: 16 }, (_, i) => `p${String(i).padStart(2, '0')}`);

/** Sixteen three-valued parameters: 43,046,721 configurations, more than any run here waits for. */
const large = {
  schemaVersion: 1,
  id: 'large',
  strength: 2,
  parameters: Object.fromEntries(NAMES.map((name) => [name, [0, 1, 2]])),
};
const RAISED = ['maxRawConfigurations', 'maxValidConfigurations'].flatMap((name) => [
  '--limit',
  `${name}=43046721`,
]);

/** A fresh directory with the large model and a matrix of one case for it. */
function largeFiles(): { dir: string; model: string; cases: string } {
  const dir = mkdtempSync(join(tmpdir(), 'nwise-kit-long-'));
  const model = join(dir, 'model.json');
  const cases = join(dir, 'cases.json');
  const row = { id: 'zeros', values: Object.fromEntries(NAMES.map((name) => [name, 0])) };
  writeFileSync(model, JSON.stringify(large));
  writeFileSync(cases, JSON.stringify({ schemaVersion: 1, modelId: 'large', cases: [row] }));
  return { dir, model, cases };
}

interface Ended {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** What came first on standard error; nothing after it is read. */
  readonly firstOutput: string;
  /** Milliseconds from that first output to the end of the process. */
  readonly afterFirstOutput: number;
}

/**
 * Runs the built CLI with its output piped. The reading end of standard
 * error is closed after the first output, as when a reader such as "head"
 * has seen enough. The run is interrupted after `interruptAfterMs`, if given.
 */
function runPiped(args: readonly string[], interruptAfterMs?: number): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let firstOutput = '';
    let firstOutputAt = Infinity;
    child.stderr.once('data', (chunk: Buffer) => {
      firstOutput = chunk.toString('utf8');
      firstOutputAt = performance.now();
      child.stderr.destroy();
    });
    child.stdout.resume();
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      resolve({ code, signal, firstOutput, afterFirstOutput: performance.now() - firstOutputAt });
    });
    if (interruptAfterMs !== undefined) {
      setTimeout(() => child.kill('SIGINT'), interruptAfterMs);
    }
  });
}

describe('a long run of the built nwise-kit binary', () => {
  // Takes twelve seconds: where standard error is not a terminal the first line comes after ten.
  test('says how far it is while it runs, and keeps its exit code once nobody reads', async () => {
    const { model, cases } = largeFiles();
    const time = ['--limit', 'analysisTimeMs=12000'];
    const ended = await runPiped([
      'analyze',
      '--model',
      model,
      '--cases',
      cases,
      ...RAISED,
      ...time,
    ]);
    expect(ended.firstOutput).toMatch(
      /^nwise-kit: 10 s, enumerating \d+% of 43046721 configurations, \d+ valid\n$/,
    );
    // The line arrived about two seconds before the time limit ended the run, not along with its end.
    expect(ended.afterFirstOutput).toBeGreaterThan(500);
    // The error of the time limit had no reader left; the exit code is still the one it has.
    expect(ended.code).toBe(3);
  }, 60_000);

  // On Windows a child process cannot be sent Ctrl+C from here: kill() ends it whatever it does.
  test.skipIf(process.platform === 'win32')(
    'ends at once when it is interrupted, and leaves no file behind',
    async () => {
      const { dir, model } = largeFiles();
      const out = join(dir, 'out.json');
      // Should the interrupt not end the run, the time limit does, and the test fails on the signal.
      const time = ['--limit', 'analysisTimeMs=20000'];
      const ended = await runPiped(
        ['generate', '--model', model, '--out', out, ...RAISED, ...time],
        500,
      );
      expect(ended.signal).toBe('SIGINT');
      expect(ended.code).toBeNull();
      expect(readdirSync(dir).sort()).toEqual(['cases.json', 'model.json']);
    },
    60_000,
  );
});
