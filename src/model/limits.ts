import { NwiseKitError } from '../errors.js';
import type { Diagnostic } from '../errors.js';
import { describe, isRecord } from './shape.js';

/**
 * Resource bounds applied to every analysis. Exceeding one never yields an
 * approximate result. By default the sizes are bounded and time and work
 * are not.
 */
export interface Limits {
  readonly maxParameters: number;
  readonly maxConstraintDepth: number;
  readonly maxConstraintNodes: number;
  readonly maxRawConfigurations: number;
  /** Applies only to a search, which keeps the valid configurations in memory. */
  readonly maxValidConfigurations: number;
  /** Parameter sets across the strengths from 1 to the model strength. */
  readonly maxParameterGroups: number;
  /** Value combinations of those sets, valid or not, held in memory. */
  readonly maxInteractionCells: number;
  readonly maxInteractions: number;
  /**
   * Milliseconds allowed for a whole run: enumerating the model, measuring
   * coverage and searching for cases. null means no time limit.
   */
  readonly analysisTimeMs: number | null;
  /** Candidate-interaction membership checks allowed while generating suggestions; null means no limit. */
  readonly suggestionWork: number | null;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxParameters: 64,
  maxConstraintDepth: 32,
  maxConstraintNodes: 10_000,
  maxRawConfigurations: 1_000_000_000,
  maxValidConfigurations: 20_000_000,
  maxParameterGroups: 131_072,
  maxInteractionCells: 67_108_864,
  maxInteractions: 500_000,
  analysisTimeMs: null,
  suggestionWork: null,
});

/** Every limit by name, in the order they are shown and written. */
export const LIMIT_NAMES: readonly (keyof Limits)[] = Object.freeze(
  Object.keys(DEFAULT_LIMITS) as (keyof Limits)[],
);

/** The limits that may be null, which switches them off. */
export const NULLABLE_LIMITS: readonly (keyof Limits)[] = Object.freeze([
  'analysisTimeMs',
  'suggestionWork',
] as const);

/**
 * A constraint nested deeper than this can overflow the call stack while it
 * is checked. The JSON parser reads a report whose model is this deep.
 */
export const DEEPEST_CONSTRAINT = 500;

/** One line on what each limit bounds, for help texts and documentation. */
export const LIMIT_HELP: Readonly<Record<keyof Limits, string>> = Object.freeze({
  maxParameters: 'Parameters in the model',
  maxConstraintDepth: `Nesting of one constraint (at most ${String(DEEPEST_CONSTRAINT)})`,
  maxConstraintNodes: 'Expressions in all constraints together',
  maxRawConfigurations: 'Value combinations before constraints; decides the time',
  maxValidConfigurations: 'Valid configurations a search may keep; decides its memory',
  maxParameterGroups: 'Parameter sets of sizes 1 to the strength',
  maxInteractionCells: 'Value combinations of those sets, valid or not',
  maxInteractions: 'Valid interactions at the model strength; decides the report size',
  analysisTimeMs: 'Milliseconds for a whole run; null for no time limit',
  suggestionWork: 'Checks made while choosing cases; null for no limit',
});

/**
 * Applies overrides to the defaults. Each limit must be a positive safe
 * integer; the limits on time and work may also be null, for no limit.
 * The overrides themselves must be an object: anything else is refused
 * rather than read as no overrides.
 */
export function resolveLimits(overrides: Partial<Limits> = {}): Limits {
  if (!isRecord(overrides)) {
    throw new NwiseKitError('INVALID_LIMITS', 'Invalid resource limits', [
      {
        code: 'INVALID_TYPE',
        severity: 'error',
        message: `Limits must be an object, not ${describe(overrides)}`,
        hint: 'Pass an object such as { analysisTimeMs: 60000 }, or leave the limits out for the defaults.',
      },
    ]);
  }
  const diagnostics: Diagnostic[] = [];
  const resolved: Record<string, number | null> = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(overrides)) {
    const value: unknown = (overrides as Record<string, unknown>)[key];
    if (!LIMIT_NAMES.includes(key as keyof Limits)) {
      diagnostics.push({
        code: 'UNKNOWN_LIMIT',
        severity: 'error',
        message: `Unknown limit "${key}"`,
        hint: `Known limits: ${LIMIT_NAMES.join(', ')}.`,
      });
      continue;
    }
    if (value === undefined) {
      continue;
    }
    const problem = limitProblem(key as keyof Limits, value);
    if (problem === null) {
      resolved[key] = value as number | null;
    } else {
      diagnostics.push({ code: 'INVALID_LIMIT', severity: 'error', message: problem });
    }
  }
  if (diagnostics.length > 0) {
    throw new NwiseKitError('INVALID_LIMITS', 'Invalid resource limits', diagnostics);
  }
  return resolved as unknown as Limits;
}

/**
 * The error for a model that is well formed but larger than the limits
 * allow. Each diagnostic is one limit the model passes.
 */
export function limitsExceeded(diagnostics: readonly Diagnostic[]): NwiseKitError {
  return new NwiseKitError(
    'LIMIT_EXCEEDED',
    'The model is larger than the limits allow',
    diagnostics,
  );
}

/**
 * The limits an error stopped at, by name, each with the largest value
 * its diagnostics give as enough, or undefined when none of them knows
 * one. Only the `limit` field counts: a diagnostic without it, such as a
 * note of what a report records, offers no value to raise to.
 */
export function limitsToRaise(diagnostics: readonly Diagnostic[]): Map<string, number | undefined> {
  const enough = new Map<string, number | undefined>();
  for (const { limit } of diagnostics) {
    if (limit !== undefined) {
      const known = enough.get(limit.name);
      enough.set(
        limit.name,
        limit.needed === undefined ? known : Math.max(known ?? 0, limit.needed),
      );
    }
  }
  return enough;
}

/** What is wrong with `value` as the limit `key`, or null when it is acceptable. */
export function limitProblem(key: keyof Limits, value: unknown): string | null {
  const nullable = NULLABLE_LIMITS.includes(key);
  if (value === null) {
    return nullable
      ? null
      : `Limit "${key}" must be a positive integer; only ${NULLABLE_LIMITS.join(' and ')} may be null`;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return `Limit "${key}" must be a positive integer${nullable ? ' or null' : ''}`;
  }
  if (key === 'maxConstraintDepth' && value > DEEPEST_CONSTRAINT) {
    return `Limit "${key}" may be at most ${String(DEEPEST_CONSTRAINT)}; deeper expressions overflow the call stack`;
  }
  return null;
}
