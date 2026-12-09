import { randomBytes } from 'node:crypto';
import {
  existsSync,
  linkSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { ErrorCode } from '../errors.js';
import { NwiseKitError } from '../errors.js';
import { lastingHeap } from '../memory.js';
import { parseJsonWithin } from '../model/json.js';

/** A file could not be read or written. Maps to exit code 3. */
export class FileError extends Error {
  override readonly name = 'FileError';
}

/**
 * How many times what a file takes, its text and the values parsed from it
 * together, Node's heap for values that stay has to hold. The rest is for
 * what a command builds from the file: its rows are validated, copied into
 * a report and written out again. Measured with Node 24 on Windows, a
 * command needed up to 2.8 times what its file took.
 */
const HEAP_PER_FILE = 3;

/**
 * Why a file that takes about `needed` bytes of Node's heap is not read.
 * `counted` says what the figure stands for.
 */
function noRoom(needed: number, counted: string): string {
  const mebibytes = (bytes: number): string => String(Math.ceil(bytes / 2 ** 20));
  return `${counted} about ${mebibytes(needed)} MiB of Node's heap, more than the third of ${mebibytes(lastingHeap())} MiB that a file may take; NODE_OPTIONS=--max-old-space-size=${mebibytes(needed * HEAP_PER_FILE)} or more makes room`;
}

/**
 * Reads and strictly parses a JSON file; parse errors name the file. A
 * full heap ends the process with no error to catch, so a file that would
 * fill it is refused first: unread when its text alone is too much, and
 * otherwise as soon as the values parsed from it are counted as too much.
 * The count is an estimate, and so is the share left for the command.
 */
export function readJsonFile(path: string): unknown {
  const room = lastingHeap() / HEAP_PER_FILE;
  let text: string;
  let textBytes: number;
  try {
    const size = statSync(path).size;
    if (size > room) {
      throw new Error(noRoom(size, 'its text alone takes'));
    }
    text = readFileSync(path, 'utf8');
    // Plain ASCII takes a byte a character; any other text is counted at two.
    textBytes = text.length === size ? size : 2 * text.length;
    if (textBytes > room) {
      throw new Error(noRoom(textBytes, 'its text alone takes'));
    }
  } catch (error) {
    throw new FileError(`Cannot read ${path}: ${reason(error)}`);
  }
  try {
    return parseJsonWithin(text, {
      bytes: room - textBytes,
      // The parser stops where the count passes the budget, so the rest of the file is projected.
      exceeded: (counted, position) => {
        const read = Math.max(position, 1) / text.length;
        const percent = String(Math.max(1, Math.floor(read * 100)));
        const needed = textBytes + counted / read;
        return new FileError(
          `Cannot read ${path}: ${noRoom(needed, `going by its first ${percent}%, it is counted as taking`)}`,
        );
      },
    });
  } catch (error) {
    if (error instanceof NwiseKitError) {
      throw new NwiseKitError(error.code, `${path}: ${error.message}`, error.diagnostics);
    }
    throw error;
  }
}

/**
 * Prefixes input errors raised by `step` with the file they came from.
 * Errors with a code in `elsewhere` are about another file and pass as they are.
 */
export function inFile<T>(path: string, step: () => T, elsewhere: readonly ErrorCode[] = []): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof NwiseKitError && !elsewhere.includes(error.code)) {
      throw new NwiseKitError(error.code, `${path}: ${error.message}`, error.diagnostics);
    }
    throw error;
  }
}

/** A comparable identity for a path, following links and ignoring case where the platform does. */
function identity(path: string): string {
  let full = resolve(path);
  try {
    full = realpathSync.native(full);
  } catch {
    // A path that does not exist yet is compared as written.
  }
  return process.platform === 'win32' || process.platform === 'darwin' ? full.toLowerCase() : full;
}

/** Whether two paths name the same file. */
export function samePath(a: string, b: string): boolean {
  return identity(a) === identity(b);
}

/**
 * Checks an output path before any work is done: it must not be one of
 * the inputs, even with --force, and it must not exist unless --force
 * is given.
 */
export function checkOutputPath(target: string, inputs: readonly string[], force: boolean): void {
  const id = identity(target);
  if (inputs.some((input) => identity(input) === id)) {
    throw new NwiseKitError('INVALID_ARGUMENTS', `Refusing to write over the input ${target}`, [
      {
        code: 'OUTPUT_IS_INPUT',
        severity: 'error',
        message: `${target} is also an input file`,
        hint: 'Choose a different output path; inputs are never overwritten.',
      },
    ]);
  }
  if (existsSync(target)) {
    if (statSync(target).isDirectory()) {
      throw new NwiseKitError('INVALID_ARGUMENTS', `${target} is a directory`);
    }
    if (!force) {
      throw new NwiseKitError('INVALID_ARGUMENTS', `${target} already exists`, [
        {
          code: 'OUTPUT_EXISTS',
          severity: 'error',
          message: `${target} already exists and was left untouched`,
          hint: 'Pass --force to replace it, or choose another path.',
        },
      ]);
    }
  }
}

/**
 * Writes a file atomically: the content goes to a temporary file next to
 * the target, which then takes the target's place in one step. Without
 * `force`, an existing target is never replaced, even if it appears
 * after `checkOutputPath`.
 */
export function writeOutputFile(target: string, content: string, force: boolean): void {
  const temporary = join(
    dirname(resolve(target)),
    `.${basename(target)}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`,
  );
  try {
    writeFileSync(temporary, content, { flag: 'wx' });
    if (force) {
      renameSync(temporary, target);
      return;
    }
    try {
      // Creating a hard link fails if the target exists, so nothing is replaced.
      linkSync(temporary, target);
    } catch (error) {
      if (codeOf(error) === 'EEXIST') {
        throw new NwiseKitError('INVALID_ARGUMENTS', `${target} already exists`);
      }
      // Some file systems have no hard links; fall back to check-then-rename.
      if (existsSync(target)) {
        throw new NwiseKitError('INVALID_ARGUMENTS', `${target} already exists`);
      }
      renameSync(temporary, target);
    }
  } catch (error) {
    if (error instanceof NwiseKitError) {
      throw error;
    }
    throw new FileError(`Cannot write ${target}: ${reason(error)}`);
  } finally {
    if (existsSync(temporary)) {
      unlinkSync(temporary);
    }
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function reason(error: unknown): string {
  const code = codeOf(error);
  if (code === 'ENOENT') {
    return 'no such file or directory';
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return 'permission denied';
  }
  if (code === 'ERR_STRING_TOO_LONG' || code === 'ERR_FS_FILE_TOO_LARGE') {
    return 'the file is larger than Node can read as one text (about 512 MB)';
  }
  return error instanceof Error ? error.message : String(error);
}
