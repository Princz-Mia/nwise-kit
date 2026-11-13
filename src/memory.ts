// Read through the module objects, so a test can replace the figures.
import os from 'node:os';
import v8 from 'node:v8';
import { NwiseKitError } from './errors.js';

/** The part of the machine's memory, or of its container's, that one run may ask for. */
const MEMORY_SHARE = 0.8;

/** The part of Node's heap limit that one estimate may reach. */
const HEAP_SHARE = 0.5;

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
  return failure(what, hint, '');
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

/**
 * Refuses a structure whose typed arrays would take more than most of the
 * machine's memory, or of the container's where one sets a limit. Such an
 * allocation often succeeds and then ends in swapping or in the process
 * being killed, so waiting for it to fail is not enough.
 */
export function requireMemory(bytes: number, what: string, hint: string): void {
  const total = Math.min(os.totalmem(), process.constrainedMemory() || Infinity);
  if (bytes > total * MEMORY_SHARE) {
    throw failure(
      what,
      hint,
      `: about ${mebibytes(bytes)} MiB are needed, more than four fifths of the ${mebibytes(total)} MiB this machine has`,
    );
  }
}

/**
 * Refuses objects estimated to take more than half of Node's heap limit. A
 * full heap ends the process with no error to catch, so the check comes
 * first. It uses the limit alone and not the heap in use, so the outcome
 * depends on the inputs and on how Node was started and on nothing else.
 *
 * Estimates that pass one by one can still fill the heap together.
 * `heldBytes` is the estimate of what the same operation already keeps and
 * will still keep beside the new objects; the two are refused as one.
 */
export function requireHeap(bytes: number, what: string, hint: string, heldBytes = 0): void {
  const limit = v8.getHeapStatistics().heap_size_limit;
  if (heldBytes + bytes > limit * HEAP_SHARE) {
    const beside = heldBytes > 0 ? ` beside the ${mebibytes(heldBytes)} MiB already held` : '';
    throw failure(
      what,
      `${hint} Node's heap can be raised with NODE_OPTIONS=--max-old-space-size=<MiB>.`,
      `: about ${mebibytes(bytes)} MiB of Node's heap are needed${beside}, more than half of its limit of ${mebibytes(limit)} MiB`,
    );
  }
}

/**
 * What Node sets aside, unless told otherwise, for values that were only
 * just made. It is part of the heap limit, and values that stay cannot use it.
 */
const YOUNG_HEAP_BYTES = 192 * 2 ** 20;

/**
 * About how many bytes of Node's heap are for values that stay, which is
 * what `--max-old-space-size` sets: the limit less the part for new values,
 * and a quarter of the limit where that would leave less.
 */
export function lastingHeap(): number {
  const limit = v8.getHeapStatistics().heap_size_limit;
  return Math.max(limit - YOUNG_HEAP_BYTES, limit / 4);
}

/**
 * Builds one output with `make`. One text can hold about 512 MB; a longer
 * one is reported as an error that says so instead of a RangeError.
 * `problem` says what is too large and `advice` how to make it smaller.
 */
export function asOneText(problem: string, advice: string, make: () => string): string {
  try {
    return make();
  } catch (error) {
    if (!isAllocationFailure(error)) {
      throw error;
    }
    throw new NwiseKitError('ANALYSIS_INCOMPLETE', problem, [
      {
        code: 'OUTPUT_TOO_LARGE',
        severity: 'error',
        message: problem,
        hint: `No limit changes this (the ceiling is about 512 MB of text). ${advice}`,
      },
    ]);
  }
}

/**
 * Serialises a value as indented JSON with a trailing newline, or reports
 * that it is too long for one text. `what` names the output.
 */
export function toJsonText(value: unknown, what: string, advice: string): string {
  return asOneText(
    `${what} is too large to write as one JSON file`,
    advice,
    () => `${JSON.stringify(value, null, 2)}\n`,
  );
}

function mebibytes(bytes: number): string {
  return String(Math.ceil(bytes / 2 ** 20));
}

function failure(what: string, hint: string, detail: string): NwiseKitError {
  const message = `Not enough memory for ${what}`;
  return new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
    {
      code: 'OUT_OF_MEMORY',
      severity: 'error',
      message: `${message}${detail}; no partial result is reported`,
      hint,
    },
  ]);
}
