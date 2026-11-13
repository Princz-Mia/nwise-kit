import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CliIo } from '../../../src/cli/io.js';
import { run } from '../../../src/cli/run.js';

export interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function runCli(...argv: string[]): CliResult {
  const { code, stdout, stderr } = runCliOn({}, ...argv);
  return { code, stdout, stderr };
}

/** Where a test lets the CLI run: on a terminal or not, and by which clock. */
export type Surroundings = Pick<CliIo, 'stderrIsTTY' | 'stderrColumns' | 'now'>;

/** Runs the CLI in `surroundings`; `writes` are its writes to standard error, one by one. */
export function runCliOn(
  surroundings: Surroundings,
  ...argv: string[]
): CliResult & { readonly writes: readonly string[] } {
  let stdout = '';
  const writes: string[] = [];
  const code = run(argv, {
    stdout: (text) => (stdout += text),
    stderr: (text) => writes.push(text),
    toolVersion: '9.9.9-test',
    ...surroundings,
  });
  return { code, stdout, stderr: writes.join(''), writes };
}

/** A fresh directory holding a copy of one example's files. */
export function exampleDir(example: string, files: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'nwise-kit-cli-'));
  for (const file of files) {
    copyFileSync(
      fileURLToPath(new URL(`../../../examples/${example}/${file}`, import.meta.url)),
      join(dir, file),
    );
  }
  return dir;
}
