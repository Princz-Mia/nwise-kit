import { NwiseKitError } from '../errors.js';
import type { Diagnostic } from '../errors.js';

/** Resource bounds applied to every analysis. Exceeding one never yields an approximate result. */
export interface Limits {
  readonly maxParameters: number;
  readonly maxConstraintDepth: number;
  readonly maxConstraintNodes: number;
  readonly maxRawConfigurations: number;
  readonly maxValidConfigurations: number;
  /** Parameter sets across the strengths from 1 to the model strength. */
  readonly maxParameterGroups: number;
  /** Value combinations of those sets, valid or not, held in memory. */
  readonly maxInteractionCells: number;
  readonly maxInteractions: number;
  readonly analysisTimeMs: number;
  /** Candidate-interaction membership checks allowed while generating suggestions. */
  readonly suggestionWork: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxParameters: 20,
  maxConstraintDepth: 32,
  maxConstraintNodes: 10_000,
  maxRawConfigurations: 1_000_000,
  maxValidConfigurations: 100_000,
  maxParameterGroups: 131_072,
  maxInteractionCells: 67_108_864,
  maxInteractions: 500_000,
  analysisTimeMs: 30_000,
  suggestionWork: 20_000_000,
});

/** Every limit by name, in the order they are shown and written. */
export const LIMIT_NAMES: readonly (keyof Limits)[] = Object.freeze(
  Object.keys(DEFAULT_LIMITS) as (keyof Limits)[],
);

/** One line on what each limit bounds, for help texts and documentation. */
export const LIMIT_HELP: Readonly<Record<keyof Limits, string>> = Object.freeze({
  maxParameters: 'Parameters in the model',
  maxConstraintDepth: 'Nesting of one constraint',
  maxConstraintNodes: 'Expressions in all constraints together',
  maxRawConfigurations: 'Value combinations before constraints; decides the time',
  maxValidConfigurations: 'Value combinations the constraints allow; decides the memory',
  maxParameterGroups: 'Parameter sets of sizes 1 to the strength',
  maxInteractionCells: 'Value combinations of those sets, valid or not',
  maxInteractions: 'Valid interactions at the model strength; decides the report size',
  analysisTimeMs: 'Milliseconds to enumerate the model',
  suggestionWork: 'Checks made while choosing cases',
});

/** Applies overrides to the defaults; each limit must be a positive safe integer. */
export function resolveLimits(overrides: Partial<Limits> = {}): Limits {
  const diagnostics: Diagnostic[] = [];
  const resolved: Record<string, number> = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(overrides)) {
    const value: unknown = (overrides as Record<string, unknown>)[key];
    if (!LIMIT_NAMES.includes(key as keyof Limits)) {
      diagnostics.push({
        code: 'UNKNOWN_LIMIT',
        severity: 'error',
        message: `Unknown limit "${key}"`,
        hint: `Known limits: ${LIMIT_NAMES.join(', ')}.`,
      });
    } else if (value === undefined) {
      continue;
    } else if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      diagnostics.push({
        code: 'INVALID_LIMIT',
        severity: 'error',
        message: `Limit "${key}" must be a positive integer`,
      });
    } else {
      resolved[key] = value;
    }
  }
  if (diagnostics.length > 0) {
    throw new NwiseKitError('INVALID_LIMITS', 'Invalid resource limits', diagnostics);
  }
  return resolved as unknown as Limits;
}
