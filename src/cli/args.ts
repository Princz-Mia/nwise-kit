import { parseArgs } from 'node:util';
import { NwiseKitError } from '../errors.js';
import type { Limits } from '../model/limits.js';
import { LIMIT_NAMES } from '../model/limits.js';
import { neutralize } from '../reports/terminal.js';

/** An option with a value, a flag, or an option that may be given several times. */
export type OptionTypes = Readonly<Record<string, 'string' | 'boolean' | 'list'>>;

export type OptionValues<T extends OptionTypes> = {
  readonly [K in keyof T]?: T[K] extends 'string'
    ? string
    : T[K] extends 'list'
      ? readonly string[]
      : boolean;
};

/** How a limit is written on the command line, for hints. */
export const LIMIT_FORM =
  'Write it as <name>=<value>, such as --limit maxValidConfigurations=50000000; repeat --limit for several.';

/** The arguments of a command as the parser reads them one by one. */
type Tokens = NonNullable<ReturnType<typeof parseArgs>['tokens']>;

/** Options other tools have for a time limit. */
const TIME_OPTIONS: readonly string[] = ['timeout', 'time-limit'];

/**
 * Parses a command's options. Unknown options, positional arguments,
 * missing option values and repeated options are rejected rather than
 * guessed at. Only a list option may be given more than once.
 */
export function parseOptions<T extends OptionTypes>(
  argv: readonly string[],
  types: T,
): OptionValues<T> {
  const options = Object.fromEntries(
    Object.entries(types).map(([name, type]) => [
      name,
      type === 'list' ? { type: 'string' as const, multiple: true } : { type },
    ]),
  );
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      options,
      strict: true,
      allowPositionals: false,
      tokens: true,
    });
  } catch (error) {
    // Read once more without refusing anything, to see which argument was refused.
    const { tokens } = parseArgs({ args: [...argv], options, strict: false, tokens: true });
    throw unparsed(error, tokens, types);
  }
  const seen = new Set<string>();
  for (const token of parsed.tokens ?? []) {
    if (token.kind === 'option' && types[token.name] !== 'list') {
      if (seen.has(token.name)) {
        throw invalidArguments(`Option --${token.name} is given more than once`);
      }
      seen.add(token.name);
    }
  }
  return parsed.values as OptionValues<T>;
}

/**
 * The error for arguments that do not parse. The parser refuses the first
 * argument that is wrong, so `tokens`, which holds them all, is searched
 * for that one. Where it looks like an attempt to set a limit, the hint
 * says how one is written.
 */
function unparsed(error: unknown, tokens: Tokens, types: OptionTypes): NwiseKitError {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && message.includes("'--limit")) {
    return invalidArguments('Option --limit needs a value', LIMIT_FORM);
  }
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const unknown = tokens
      .flatMap((token) => (token.kind === 'option' ? [token.name] : []))
      .find((name) => !Object.hasOwn(types, name));
    return invalidArguments(message, limitInstead(unknown ?? ''));
  }
  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
    // "--limit name value" leaves the value over as an argument of its own.
    const before = tokens[tokens.findIndex((token) => token.kind === 'positional') - 1];
    const split =
      before?.kind === 'option' && before.name === 'limit' && before.value?.includes('=') === false;
    return invalidArguments(message, split ? LIMIT_FORM : undefined);
  }
  return invalidArguments(message);
}

/** How to set the limit that the unknown option `name` seems to be meant for, if it is one. */
function limitInstead(name: string): string | undefined {
  if (TIME_OPTIONS.includes(name)) {
    return 'Use --limit analysisTimeMs=<milliseconds>.';
  }
  const limit = limitNamed(name);
  return limit === undefined ? undefined : `Use --limit ${limit}=<n>.`;
}

/** The limit that `text` names once case, "-" and "_" are ignored, if there is one. */
export function limitNamed(text: string): keyof Limits | undefined {
  const plain = text.replace(/[-_]/g, '').toLowerCase();
  return LIMIT_NAMES.find((name) => name.toLowerCase() === plain);
}

/** Returns a required string option or explains that it is missing. */
export function requireOption(value: string | undefined, name: string, command: string): string {
  if (value === undefined || value === '') {
    throw invalidArguments(`Missing --${name}`, `Run "nwise-kit ${command} --help" for usage.`);
  }
  return value;
}

/** A positive whole number in plain digits, of any size. */
export const POSITIVE_INTEGER = /^[1-9]\d*$/;

/** The positive whole number that `text` writes out in plain digits, if it does. */
export function positiveInteger(text: string): number | undefined {
  const value = Number(text);
  return POSITIVE_INTEGER.test(text) && Number.isSafeInteger(value) ? value : undefined;
}

/** Parses the value of an option that must be a positive whole number. */
export function parsePositiveInteger(text: string, name: string): number {
  const value = positiveInteger(text);
  if (value === undefined) {
    throw invalidArguments(
      `Invalid --${name} "${neutralize(text)}"`,
      'Use a positive whole number.',
    );
  }
  return value;
}

export function invalidArguments(message: string, hint?: string): NwiseKitError {
  return new NwiseKitError('INVALID_ARGUMENTS', message, [
    {
      code: 'INVALID_ARGUMENTS',
      severity: 'error',
      message,
      ...(hint === undefined ? {} : { hint }),
    },
  ]);
}
