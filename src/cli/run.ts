import { neutralize } from '../reports/terminal.js';
import { analyzeCommand } from './analyze.js';
import { invalidArguments } from './args.js';
import { checkCommand } from './check.js';
import { generateCommand } from './generate.js';
import { reportCommand } from './report.js';
import { suggestCommand } from './suggest.js';
import { EXIT, exitCodeFor, renderError } from './exit.js';
import type { CliIo } from './io.js';
import { limitsHelp } from './limits.js';

type Command = (argv: readonly string[], io: CliIo) => number;

const COMMANDS: Readonly<Record<string, Command>> = {
  analyze: analyzeCommand,
  check: checkCommand,
  suggest: suggestCommand,
  generate: generateCommand,
  report: reportCommand,
};

export const USAGE = `Usage: nwise-kit <command> [options]

Combinatorial coverage for the tests you already have.

Commands:
  analyze   Measure the coverage of an existing test matrix
  check     Check a report's coverage against a threshold
  suggest   Recommend configurations that close coverage gaps
  generate  Write a matrix of test cases that covers the model
  report    Write an offline HTML page for a report

Run "nwise-kit <command> --help" for a command's options.

Options:
  --help      Show this help
  --version   Show the version

Exit codes:
  0  Success; any requested gate passed
  1  A coverage gate, a required suggestion target or a generation target was not met
  2  Invalid arguments or input, an unavailable metric or an unsatisfiable model
  3  Incomplete analysis, a model over a resource limit, an I/O failure or an internal error

Limits (name, default, what it bounds):
${limitsHelp()}
By default a run has no limit on its time, nor a search on its work: it
takes as long as it needs. Press Ctrl+C to stop a run at once; it then
writes no file. A long run says on standard error how far it is, unless
--no-progress is given.
Set a limit on any command with --limit <name>=<value>, once per limit.
A run that stops at a limit names it and, where it can, the value that
is enough.
`;

/** Runs the CLI and returns its exit code. Never throws. */
export function run(argv: readonly string[], io: CliIo): number {
  const [first, ...rest] = argv;
  try {
    if (first === undefined) {
      io.stderr(USAGE);
      return EXIT.invalid;
    }
    if (first === '--help' || first === '-h') {
      io.stdout(USAGE);
      return EXIT.ok;
    }
    if (first === '--version' || first === '-v') {
      io.stdout(`${io.toolVersion}\n`);
      return EXIT.ok;
    }
    const command = Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
    if (command === undefined) {
      throw invalidArguments(
        `Unknown command "${neutralize(first)}"`,
        `Available commands: ${Object.keys(COMMANDS).join(', ')}.`,
      );
    }
    return command(rest, io);
  } catch (error) {
    io.stderr(renderError(error));
    return exitCodeFor(error);
  }
}
