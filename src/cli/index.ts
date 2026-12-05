#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { run } from './run.js';

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

// A reader that has gone away, as in "nwise-kit ... | head", is not an
// error of the run: what was still to be written is dropped, and the exit
// code stays the one of the command.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') {
      throw error;
    }
  });
}

// Never register a SIGINT listener here. A command runs to its end without
// returning to the event loop, so a listener would not get to run and
// Ctrl+C would stop nothing. Without one, Ctrl+C ends the process at once.
process.exitCode = run(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  toolVersion: manifest.version,
  stderrIsTTY: process.stderr.isTTY,
  stderrColumns: process.stderr.columns,
});
