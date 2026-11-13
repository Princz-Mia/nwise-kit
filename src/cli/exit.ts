import type { Diagnostic, ErrorCode } from '../errors.js';
import { NwiseKitError } from '../errors.js';
import { isAllocationFailure } from '../memory.js';
import { NULLABLE_LIMITS } from '../model/limits.js';
import { neutralize, renderDiagnostic, renderNote } from '../reports/terminal.js';
import { FileError } from './files.js';
import { NO_LIMIT } from './limits.js';

/** Documented exit codes. */
export const EXIT = {
  /** The operation succeeded and any requested gate passed. */
  ok: 0,
  /** A coverage gate or a required suggestion target was not met. */
  unmet: 1,
  /** Invalid arguments, model, matrix or report, an unavailable metric or an unsatisfiable model. */
  invalid: 2,
  /** Incomplete analysis, a model over a resource limit, an I/O failure or an internal error. */
  incomplete: 3,
} as const;

const INVALID_INPUT: readonly ErrorCode[] = [
  'INVALID_JSON',
  'INVALID_MODEL',
  'INVALID_MATRIX',
  'INVALID_LIMITS',
  'INVALID_REPORT',
  'INVALID_EVIDENCE',
  'INVALID_ARGUMENTS',
  'UNSUPPORTED_SCHEMA_VERSION',
  'UNSATISFIABLE_MODEL',
  'METRIC_UNAVAILABLE',
];

export function exitCodeFor(error: unknown): number {
  if (error instanceof NwiseKitError && INVALID_INPUT.includes(error.code)) {
    return EXIT.invalid;
  }
  return EXIT.incomplete;
}

/** An error and its diagnostics for standard error, without a stack trace. */
export function renderError(error: unknown): string {
  if (error instanceof NwiseKitError) {
    // What comes with an error without being one says more about it: a note.
    const details = error.diagnostics
      .map((d) => (d.severity === 'error' ? renderDiagnostic(d) : renderNote(d)))
      .join('');
    const raise = raiseOptions(error.diagnostics);
    return `nwise-kit: ${error.code}: ${neutralize(error.message)}\n${details}${raise}`;
  }
  if (error instanceof FileError) {
    return `nwise-kit: ${neutralize(error.message)}\n`;
  }
  // The allocations the engine expects to fail report it themselves; this is for any other.
  if (isAllocationFailure(error)) {
    return `nwise-kit: out of memory: ${neutralize(error.message)}. Lower the limits you raised or reduce the model.\n`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `nwise-kit: internal error: ${neutralize(message)}\n`;
}

/**
 * The line of options that raise the limits an error stopped at, or
 * nothing when it names none. Each limit gets the largest value its
 * diagnostics give as enough, and a placeholder when none of them knows
 * one. Only the `limit` field counts: a diagnostic without it, such as a
 * note of what a report records, offers no value to raise to.
 */
function raiseOptions(diagnostics: readonly Diagnostic[]): string {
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
  const options = [...enough].map(([name, needed]) => {
    const unknown = NULLABLE_LIMITS.some((key) => key === name) ? `<n|${NO_LIMIT}>` : '<n>';
    return `--limit ${name}=${needed === undefined ? unknown : String(needed)}`;
  });
  return options.length === 0 ? '' : `Raise with: ${options.join(' ')}\n`;
}
