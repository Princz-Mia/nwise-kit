#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { run } from './run.js';

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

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
