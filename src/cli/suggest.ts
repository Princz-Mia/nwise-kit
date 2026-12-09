import { parseThreshold } from '../coverage/threshold.js';
import type { Limits } from '../model/limits.js';
import { neutralize, renderDiagnostic, renderSuggestions, unitOf } from '../reports/terminal.js';
import { createSuggestionsFile, formatSuggestions } from '../suggestions/file.js';
import type { Basis } from '../suggestions/greedy.js';
import { suggestForInputs } from '../suggestions/greedy.js';
import { readReportWith } from '../reports/read-report.js';
import type { RunOptions } from '../run.js';
import { invalidArguments, parseOptions, parsePositiveInteger, requireOption } from './args.js';
import { EXIT } from './exit.js';
import { checkOutputPath, inFile, readJsonFile, samePath, writeOutputFile } from './files.js';
import { loadInputs } from './inputs.js';
import type { CliIo } from './io.js';
import { parseLimits } from './limits.js';
import { writeCombinedMatrix } from './matrix.js';
import { withProgress } from './progress.js';

export const SUGGEST_HELP = `Usage: nwise-kit suggest --model <file> --out <file> [--cases <file>] [options]

Recommends configurations to add to the matrix so it covers more valid
interactions. Without --cases it builds a suite from scratch. Existing
files and tests are never changed; add the recommended cases, with their
assertions, yourself. To get only the matrix, use "nwise-kit generate".

Options:
  --model <file>          Model JSON file
  --cases <file>          Matrix JSON file with the existing test cases
  --out <file>            Where to write the suggestions JSON
  --matrix-out <file>     Also write a matrix: the existing cases plus the
                          recommended new ones, with ids suggested-001, ...
  --target <percent>      Coverage to reach, 0 to 100 (default: 100)
  --max-new-cases <n>     Most recommendations to return (default: 10)
  --basis <name>          Coverage to start from: declared (default), observed
                          or passed. observed and passed need --run.
  --run <file>            Runtime report from a test run of this matrix
  --require-target        Exit 1 if the target is not reached
  --limit <name>=<value>  Set a resource limit; "nwise-kit --help" lists them
  --no-progress           Do not show progress on standard error
  --force                 Replace an existing --out file (never an input file)
  --help                  Show this help
`;

export function suggestCommand(argv: readonly string[], io: CliIo): number {
  const options = parseOptions(argv, {
    model: 'string',
    cases: 'string',
    out: 'string',
    'matrix-out': 'string',
    target: 'string',
    'max-new-cases': 'string',
    basis: 'string',
    run: 'string',
    'require-target': 'boolean',
    limit: 'list',
    'no-progress': 'boolean',
    force: 'boolean',
    help: 'boolean',
  });
  if (options.help === true) {
    io.stdout(SUGGEST_HELP);
    return EXIT.ok;
  }
  const modelPath = requireOption(options.model, 'model', 'suggest');
  const casesPath = options.cases;
  const out = requireOption(options.out, 'out', 'suggest');
  const target = options.target ?? '100';
  parseThreshold(target);
  const maxNewCases = parsePositiveInteger(options['max-new-cases'] ?? '10', 'max-new-cases');
  const basis = checkBasis(options.basis ?? 'declared', options.run);
  if (casesPath === undefined && options.run !== undefined) {
    throw invalidArguments('--run needs --cases: a test run belongs to an existing matrix');
  }
  const limits = parseLimits(options.limit);
  const force = options.force === true;
  const inputPaths = [modelPath, casesPath, options.run].filter((path) => path !== undefined);
  checkOutputPath(out, inputPaths, force);
  const matrixOut = options['matrix-out'];
  if (matrixOut !== undefined) {
    if (samePath(matrixOut, out)) {
      throw invalidArguments('--matrix-out and --out must be different files');
    }
    checkOutputPath(matrixOut, inputPaths, force);
  }

  // Without --cases the search starts from an empty matrix and builds a suite from scratch.
  const inputs = loadInputs(modelPath, casesPath, limits);
  const shown = { enabled: options['no-progress'] !== true, unit: unitOf(inputs.model.strength) };
  const result = withProgress(io, shown, (run) => {
    const evidence = options.run === undefined ? undefined : runEvidence(options.run, limits, run);
    const search = {
      targetCoverage: target,
      maxNewCases,
      basis,
      ...(evidence === undefined ? {} : { evidence }),
    };
    // A model the search cannot handle is the model's doing; a run that does not fit is not.
    return inFile(modelPath, () => suggestForInputs(inputs, search, run), [
      'INVALID_EVIDENCE',
      'RUNTIME_INCOMPLETE',
    ]);
  });

  io.stdout(renderSuggestions(result));
  for (const diagnostic of result.diagnostics) {
    io.stderr(renderDiagnostic(diagnostic));
  }
  writeOutputFile(out, formatSuggestions(createSuggestionsFile(result, io.toolVersion)), force);
  io.stdout(`\nSuggestions written to ${neutralize(out)}\n`);
  if (matrixOut !== undefined) {
    const added = writeCombinedMatrix(matrixOut, inputs, result.recommendations, force);
    io.stdout(
      `Matrix with ${String(added)} added case${added === 1 ? '' : 's'} written to ${neutralize(matrixOut)}\n`,
    );
  }
  return options['require-target'] === true && !result.targetReached ? EXIT.unmet : EXIT.ok;
}

function checkBasis(basis: string, run: string | undefined): Basis {
  if (basis === 'declared') {
    if (run !== undefined) {
      throw invalidArguments('--run is only used with --basis observed or passed');
    }
    return basis;
  }
  if (basis !== 'observed' && basis !== 'passed') {
    throw invalidArguments(
      `Unknown basis "${neutralize(basis)}"`,
      'Use declared, observed or passed.',
    );
  }
  if (run === undefined) {
    throw invalidArguments(`--basis ${basis} requires --run with a runtime report`);
  }
  return basis;
}

/** The evidence of a runtime report, after checking every count in it under the limits of the command. */
function runEvidence(path: string, limits: Partial<Limits>, run: RunOptions): unknown {
  const stored = readJsonFile(path);
  const report = inFile(path, () => readReportWith(stored, { limits }, run));
  if (report.kind !== 'runtime') {
    throw invalidArguments(
      `${neutralize(path)} is a static report`,
      'Pass a runtime report written by NwiseKitReporter during a test run.',
    );
  }
  return report.evidence;
}
