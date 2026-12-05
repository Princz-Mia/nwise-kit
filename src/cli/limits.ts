import type { Limits } from '../model/limits.js';
import {
  DEFAULT_LIMITS,
  LIMIT_HELP,
  LIMIT_NAMES,
  limitProblem,
  NULLABLE_LIMITS,
} from '../model/limits.js';
import { neutralize } from '../reports/terminal.js';
import {
  invalidArguments,
  LIMIT_FORM,
  limitNamed,
  POSITIVE_INTEGER,
  positiveInteger,
} from './args.js';

/** How null, which switches a limit off, is written on the command line. */
export const NO_LIMIT = 'none';

/** Reads the values of the --limit options of a command into limits by name. */
export function parseLimits(entries: readonly string[] = []): Partial<Limits> {
  const limits = new Map<keyof Limits, number | null>();
  for (const entry of entries) {
    const cut = entry.indexOf('=');
    const name = entry.slice(0, Math.max(cut, 0));
    const text = entry.slice(cut + 1);
    if (name === '' || text === '') {
      throw invalidArguments(`Invalid --limit "${neutralize(entry)}"`, LIMIT_FORM);
    }
    const key = LIMIT_NAMES.find((known) => known === name);
    if (key === undefined) {
      const near = limitNamed(name);
      throw invalidArguments(
        `Unknown limit "${neutralize(name)}"`,
        near === undefined ? `Known limits: ${LIMIT_NAMES.join(', ')}.` : `Did you mean ${near}?`,
      );
    }
    if (limits.has(key)) {
      throw invalidArguments(`Limit ${key} is given more than once`);
    }
    limits.set(key, limitValue(key, text));
  }
  return Object.fromEntries(limits);
}

/** The value of one limit as written on the command line. */
function limitValue(key: keyof Limits, text: string): number | null {
  const nullable = NULLABLE_LIMITS.includes(key);
  if (text === NO_LIMIT && nullable) {
    return null;
  }
  if (text === NO_LIMIT) {
    throw invalidArguments(
      `Limit ${key} cannot be ${NO_LIMIT}`,
      `Only ${NULLABLE_LIMITS.join(' and ')} can be switched off; give ${key} a positive whole number.`,
    );
  }
  const value = positiveInteger(text);
  if (value === undefined) {
    throw invalidArguments(
      `Invalid value "${neutralize(text)}" for limit ${key}`,
      valueHint(text, nullable),
    );
  }
  const problem = limitProblem(key, value);
  if (problem !== null) {
    throw invalidArguments(problem);
  }
  return value;
}

/** What to write in place of `text`, which is not a value a limit can have. */
function valueHint(text: string, nullable: boolean): string {
  if (text.includes(',')) {
    return 'Give one limit per --limit; repeat the option for several.';
  }
  const off = nullable ? `, or ${NO_LIMIT} for no limit` : '';
  // Plain digits that are still refused write a number too large to be exact.
  return POSITIVE_INTEGER.test(text)
    ? `Use a whole number of at most ${String(Number.MAX_SAFE_INTEGER)}${off}.`
    : `Use a positive whole number${off}.`;
}

/** Every limit with its default and what it bounds, one per line, for the help. */
export function limitsHelp(): string {
  const defaults = LIMIT_NAMES.map((name) => String(DEFAULT_LIMITS[name] ?? NO_LIMIT));
  const names = Math.max(...LIMIT_NAMES.map((name) => name.length)) + 2;
  const values = Math.max(...defaults.map((value) => value.length)) + 2;
  return LIMIT_NAMES.map(
    (name, i) =>
      `  ${name.padEnd(names)}${(defaults[i] ?? '').padEnd(values)}${LIMIT_HELP[name].replace('null', NO_LIMIT)}\n`,
  ).join('');
}
