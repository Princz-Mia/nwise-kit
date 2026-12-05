import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { parseOptions } from '../../../src/cli/args.js';
import { parseLimits } from '../../../src/cli/limits.js';
import { DEFAULT_LIMITS, LIMIT_NAMES, NULLABLE_LIMITS } from '../../../src/model/limits.js';
import { exampleDir, runCli } from './helpers.js';

const FORM =
  'Write it as <name>=<value>, such as --limit maxValidConfigurations=50000000; repeat --limit for several.';
const KNOWN = `Known limits: ${LIMIT_NAMES.join(', ')}.`;
const NO_ARGUMENTS = 'This command does not take positional arguments';

describe('parseLimits', () => {
  test('reads each limit by name, and none as no limit', () => {
    const { limit } = parseOptions(
      ['--limit', 'maxParameters=64', '--limit=analysisTimeMs=none', '--force'],
      { limit: 'list', force: 'boolean' },
    );
    expect(limit).toEqual(['maxParameters=64', 'analysisTimeMs=none']);
    expect(parseLimits(limit)).toEqual({ maxParameters: 64, analysisTimeMs: null });
    expect(parseLimits(['suggestionWork=none', 'maxInteractions=9007199254740991'])).toEqual({
      suggestionWork: null,
      maxInteractions: Number.MAX_SAFE_INTEGER,
    });
    // No option leaves every default in place.
    expect(parseLimits(undefined)).toEqual({});
  });

  test('still refuses any other option that is given twice', () => {
    const twice = ['--model', 'a.json', '--limit', 'maxParameters=2', '--model', 'b.json'];
    expect(() => parseOptions(twice, { model: 'string', limit: 'list' })).toThrow(
      'Option --model is given more than once',
    );
  });
});

describe('nwise-kit --limit', () => {
  test.each([
    [['--limit', 'maxParameters'], 'Invalid --limit "maxParameters"', FORM],
    [['--limit', 'maxParameters='], 'Invalid --limit "maxParameters="', FORM],
    [['--limit', '=5'], 'Invalid --limit "=5"', FORM],
    [['--limit', 'maxFoo=5'], 'Unknown limit "maxFoo"', KNOWN],
    [
      ['--limit', 'max-parameters=5'],
      'Unknown limit "max-parameters"',
      'Did you mean maxParameters?',
    ],
    [
      ['--limit', 'analysistimems=5'],
      'Unknown limit "analysistimems"',
      'Did you mean analysisTimeMs?',
    ],
    [
      ['--limit', 'maxParameters=5', '--limit', 'maxParameters=6'],
      'Limit maxParameters is given more than once',
      undefined,
    ],
    [
      ['--limit', 'maxRawConfigurations=1e9'],
      'Invalid value "1e9" for limit maxRawConfigurations',
      'Use a positive whole number.',
    ],
    [
      ['--limit', 'suggestionWork=0'],
      'Invalid value "0" for limit suggestionWork',
      'Use a positive whole number, or none for no limit.',
    ],
    [
      ['--limit', 'maxParameters=9007199254740992'],
      'Invalid value "9007199254740992" for limit maxParameters',
      'Use a whole number of at most 9007199254740991.',
    ],
    [
      ['--limit', 'analysisTimeMs=99999999999999999999'],
      'Invalid value "99999999999999999999" for limit analysisTimeMs',
      'Use a whole number of at most 9007199254740991, or none for no limit.',
    ],
    [
      ['--limit', 'maxParameters=007'],
      'Invalid value "007" for limit maxParameters',
      'Use a positive whole number.',
    ],
    [
      ['--limit', 'maxParameters=30,maxInteractions=5'],
      'Invalid value "30,maxInteractions=5" for limit maxParameters',
      'Give one limit per --limit; repeat the option for several.',
    ],
    [
      ['--limit', 'maxInteractions=none'],
      'Limit maxInteractions cannot be none',
      'Only analysisTimeMs and suggestionWork can be switched off; give maxInteractions a positive whole number.',
    ],
    [
      ['--limit', 'maxConstraintDepth=501'],
      'Limit "maxConstraintDepth" may be at most 500; deeper expressions overflow the call stack',
      undefined,
    ],
    // Other ways of writing a limit get the one that works as a hint.
    [['--limit', '--force'], 'Option --limit needs a value', FORM],
    [['--limit'], 'Option --limit needs a value', FORM],
    [['--limit', 'maxParameters', '30'], `Unexpected argument '30'. ${NO_ARGUMENTS}`, FORM],
    [
      ['--max-valid-configurations', '5'],
      "Unknown option '--max-valid-configurations'",
      'Use --limit maxValidConfigurations=<n>.',
    ],
    [['--maxParameters=30'], "Unknown option '--maxParameters'", 'Use --limit maxParameters=<n>.'],
    [
      ['--timeout', '60'],
      "Unknown option '--timeout'",
      'Use --limit analysisTimeMs=<milliseconds>.',
    ],
    [
      ['--time-limit=60'],
      "Unknown option '--time-limit'",
      'Use --limit analysisTimeMs=<milliseconds>.',
    ],
    [['--limit=maxParameters', '30'], `Unexpected argument '30'. ${NO_ARGUMENTS}`, FORM],
    [['--bogus'], "Unknown option '--bogus'", undefined],
    [['extra'], `Unexpected argument 'extra'. ${NO_ARGUMENTS}`, undefined],
    // A hint is for the argument that is refused, not for another one further on.
    [['-t', '5', '--timeout', '5'], "Unknown option '-t'", undefined],
    [['--bogus', '--max-parameters', '5'], "Unknown option '--bogus'", undefined],
    [
      ['extra', '--limit', 'maxParameters', '30'],
      `Unexpected argument 'extra'. ${NO_ARGUMENTS}`,
      undefined,
    ],
    [
      ['--limit', 'maxParameters=5', 'extra'],
      `Unexpected argument 'extra'. ${NO_ARGUMENTS}`,
      undefined,
    ],
    [
      ['--limit', 'maxParameters', '--force', 'extra'],
      `Unexpected argument 'extra'. ${NO_ARGUMENTS}`,
      undefined,
    ],
  ])('rejects %j before any file is read', (args, message, hint) => {
    const result = runCli('analyze', '--model', 'absent.json', '--cases', 'absent.json', ...args);
    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr:
        `nwise-kit: INVALID_ARGUMENTS: ${message}\n  error INVALID_ARGUMENTS: ${message}\n` +
        (hint === undefined ? '' : `    hint: ${hint}\n`),
    });
  });

  test('lists every limit once in the help, with its default, and names the option in each command', () => {
    const { stdout } = runCli('--help');
    for (const name of LIMIT_NAMES) {
      const lines = stdout.split('\n').filter((line) => line.includes(name));
      expect(lines, name).toHaveLength(1);
      expect(lines[0]).toMatch(
        new RegExp(`^  ${name} +${String(DEFAULT_LIMITS[name] ?? 'none')}  +[A-Z]`),
      );
      expect(lines[0]?.includes('none for no')).toBe(NULLABLE_LIMITS.includes(name));
      expect(lines[0]).not.toContain('null');
    }
    for (const command of ['analyze', 'check', 'suggest', 'generate', 'report']) {
      expect(runCli(command, '--help').stdout).toMatch(
        /^ {2}--limit <name>=<value> +Set a resource limit; "nwise-kit --help" lists them$/m,
      );
    }
  });

  test.each(['analyze', 'check', 'suggest', 'generate', 'report'])(
    'starts the description of every option of %s in the same column',
    (command) => {
      const options = runCli(command, '--help')
        .stdout.split('\n')
        .filter((line) => line.startsWith('  --'));
      expect(options.length).toBeGreaterThan(1);
      // An option, the name of its value if it takes one, and the gap up to the description.
      const start = /^ {2}--\S+(?: <\S+>)? {2,}(?=\S)/;
      const columns = options.map((line) => start.exec(line)?.[0].length ?? line);
      expect(new Set(columns)).toEqual(new Set([columns[0]]));
      expect(columns[0]).toBeTypeOf('number');
    },
  );
});

describe('a model that needs a limit raised', () => {
  let dir: string;
  let model: string;
  let cases: string;
  const raised = ['--limit', 'maxParameters=65'];

  beforeEach(() => {
    dir = exampleDir('golden', ['model.json', 'cases.json']);
    model = join(dir, 'model.json');
    cases = join(dir, 'cases.json');
    const parameters = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`p${String(i)}`, [0]]),
    );
    writeFileSync(model, JSON.stringify({ schemaVersion: 1, id: 'wide', strength: 2, parameters }));
    writeFileSync(cases, JSON.stringify({ schemaVersion: 1, modelId: 'wide', cases: [] }));
  });

  test('runs through every command once the option is given', () => {
    const report = join(dir, 'report.json');
    const analyze = ['analyze', '--model', model, '--cases', cases, '--json', report];
    expect(runCli(...analyze).code).toBe(3);
    expect(runCli(...analyze, ...raised).code).toBe(0);
    const recorded = JSON.parse(readFileSync(report, 'utf8')) as { limits: unknown };
    expect(recorded.limits).toEqual({ ...DEFAULT_LIMITS, maxParameters: 65 });

    const check = ['check', '--input', report, '--metric', 'declared', '--min-coverage', '0'];
    expect(runCli(...check).code).toBe(3);
    expect(runCli(...check, ...raised).code).toBe(0);
    const page = ['report', '--input', report, '--html', join(dir, 'report.html')];
    expect(runCli(...page).code).toBe(3);
    expect(runCli(...page, ...raised).code).toBe(0);

    const generate = ['generate', '--model', model, '--out', join(dir, 'generated.json')];
    expect(runCli(...generate).code).toBe(3);
    expect(runCli(...generate, ...raised).stdout).toContain('Cases: 0 existing, 1 added');
    const suggest = ['suggest', '--model', model, '--out', join(dir, 'suggestions.json')];
    expect(runCli(...suggest).code).toBe(3);
    expect(runCli(...suggest, ...raised).code).toBe(0);
  });

  test('is held to a limit that the option lowers', () => {
    const lowered = runCli(
      ...['analyze', '--model', model, '--cases', cases],
      ...raised,
      '--limit',
      'maxParameterGroups=5',
    );
    expect(lowered.code).toBe(3);
    expect(lowered.stderr).toContain('PARAMETER_GROUPS_EXCEEDED');
  });
});
