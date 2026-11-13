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
}

/** Runs the built CLI with its output piped, and interrupts it after `interruptAfterMs`. */
function runPiped(args: readonly string[], interruptAfterMs: number): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.resume();
    child.stdout.resume();
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      resolve({ code, signal });
    });
    setTimeout(() => child.kill('SIGINT'), interruptAfterMs);
  });
}

describe('a long run of the built nwise-kit binary', () => {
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
