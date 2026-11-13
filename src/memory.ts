import { NwiseKitError } from './errors.js';

/**
 * What V8 says when a typed array, its buffer or a string cannot be made.
 * A stack overflow is a RangeError as well, so the class alone does not tell.
 */
const ALLOCATION_FAILURE =
  /Array buffer allocation failed|Invalid typed array length|Invalid string length/;

/** Whether an error is V8 refusing an allocation rather than a defect. */
export function isAllocationFailure(error: unknown): error is RangeError {
  return error instanceof RangeError && ALLOCATION_FAILURE.test(error.message);
}

/** The error for a structure that does not fit in memory. */
export function outOfMemory(what: string, hint: string): NwiseKitError {
  const message = `Not enough memory for ${what}`;
  return new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
    {
      code: 'OUT_OF_MEMORY',
      severity: 'error',
      message: `${message}; no partial result is reported`,
      hint,
    },
  ]);
}

/**
 * Runs one bare typed-array allocation and reports a refused one as an
 * out-of-memory error. Any other error passes through unchanged.
 */
export function allocate<T>(what: string, hint: string, make: () => T): T {
  try {
    return make();
  } catch (error) {
    throw isAllocationFailure(error) ? outOfMemory(what, hint) : error;
  }
}
