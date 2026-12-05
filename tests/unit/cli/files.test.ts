import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import v8 from 'node:v8';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  checkOutputPath,
  FileError,
  readJsonFile,
  writeOutputFile,
} from '../../../src/cli/files.js';
import { NwiseKitError } from '../../../src/errors.js';

let dir: string;

// The real module, with reading and sizing functions that a test can replace.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    readFileSync: vi.fn(real['readFileSync'] as typeof readFileSync),
    statSync: vi.fn(real['statSync'] as typeof statSync),
  };
});

const MIB = 2 ** 20;

/**
 * Makes Node report a heap in which one file may take `bytes`: a third of
 * what is for values that stay, which is a quarter of a limit as small as
 * these. Good for up to 21 MiB.
 */
function roomFor(bytes: number): void {
  const real = v8.getHeapStatistics();
  vi.spyOn(v8, 'getHeapStatistics').mockReturnValue({ ...real, heap_size_limit: 12 * bytes });
}

function refusal(path: string): string {
  try {
    readJsonFile(path);
  } catch (error) {
    expect(error).toBeInstanceOf(FileError);
    return (error as FileError).message;
  }
  throw new Error('expected readJsonFile to throw');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nwise-kit-files-'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readJsonFile', () => {
  test('parses strictly and names the file on a syntax error', () => {
    const path = join(dir, 'model.json');
    writeFileSync(path, '{"a": 1, "a": 2}');
    expect(() => readJsonFile(path)).toThrow(NwiseKitError);
    expect(() => readJsonFile(path)).toThrow(/model\.json: Duplicate key "a"/);
  });

  test('reports a missing file as a file error', () => {
    expect(() => readJsonFile(join(dir, 'absent.json'))).toThrow(FileError);
    expect(() => readJsonFile(join(dir, 'absent.json'))).toThrow(
      /absent\.json: no such file or directory$/,
    );
  });

  test('refuses, unread, a file whose text alone is more than a file may take', () => {
    const path = join(dir, 'report.json');
    writeFileSync(path, `"${'x'.repeat(MIB - 2)}"`);
    roomFor(MIB - 1);
    vi.mocked(readFileSync).mockClear();
    expect(refusal(path)).toBe(
      `Cannot read ${path}: its text alone takes about 1 MiB of Node's heap, more than the third of 3 MiB that a file may take; NODE_OPTIONS=--max-old-space-size=3 or more makes room`,
    );
    expect(readFileSync).not.toHaveBeenCalled();
  });

  test('reads a file of one long string in little more than its size', () => {
    // The string points into the text, so the two take a mebibyte and 32 bytes.
    const path = join(dir, 'report.json');
    writeFileSync(path, `"${'x'.repeat(MIB - 2)}"`);
    roomFor(MIB + 32);
    expect(readJsonFile(path)).toHaveLength(MIB - 2);
    roomFor(MIB + 31);
    expect(refusal(path)).toContain('going by its first 99%, it is counted as taking about 2 MiB');
  });

  test('stops reading a file of many small values that would fill the heap', () => {
    // A quarter mebibyte of text: 87,381 empty objects of 56 bytes in a list of 114,467 slots.
    const path = join(dir, 'report.json');
    writeFileSync(path, `[${'{},'.repeat((MIB / 4 - 4) / 3)}{}]`);
    const values = 32 + 16 + 114_467 * 8 + 87_381 * 56;
    roomFor(MIB / 4 + values);
    expect(readJsonFile(path)).toHaveLength(87_381);

    roomFor(MIB / 4 + values - 1);
    expect(refusal(path)).toBe(
      `Cannot read ${path}: going by its first 99%, it is counted as taking about 6 MiB of Node's heap, more than the third of 18 MiB that a file may take; NODE_OPTIONS=--max-old-space-size=18 or more makes room`,
    );
    // Five times the size of the file is far from enough for it.
    roomFor((5 * MIB) / 4);
    vi.mocked(readFileSync).mockClear();
    expect(refusal(path)).toBe(
      `Cannot read ${path}: going by its first 17%, it is counted as taking about 6 MiB of Node's heap, more than the third of 4 MiB that a file may take; NODE_OPTIONS=--max-old-space-size=18 or more makes room`,
    );
    expect(readFileSync).toHaveBeenCalledTimes(1);
  });

  test('counts text that is not plain ASCII at two bytes a character', () => {
    // 1,000 characters in 2,000 bytes of UTF-8, and the two quotes.
    const path = join(dir, 'report.json');
    writeFileSync(path, `"${'\u00e9'.repeat(1000)}"`);
    roomFor(2 * 1002 + 32);
    expect(readJsonFile(path)).toHaveLength(1000);
    roomFor(2 * 1002 - 1);
    expect(refusal(path)).toContain('its text alone takes about 1 MiB');
    expect(readFileSync).toHaveBeenCalledWith(path, 'utf8');
  });

  test('uses the limit less what Node keeps for new values when the heap is larger', () => {
    // 492 MiB less 192 leave 300, a third of which is a hundred.
    const path = join(dir, 'report.json');
    writeFileSync(path, '[1.5]');
    const real = v8.getHeapStatistics();
    vi.spyOn(v8, 'getHeapStatistics').mockReturnValue({ ...real, heap_size_limit: 492 * MIB });
    vi.mocked(statSync).mockReturnValueOnce({ size: 100 * MIB + 1 } as ReturnType<typeof statSync>);
    expect(refusal(path)).toBe(
      `Cannot read ${path}: its text alone takes about 101 MiB of Node's heap, more than the third of 300 MiB that a file may take; NODE_OPTIONS=--max-old-space-size=301 or more makes room`,
    );
    expect(readJsonFile(path)).toEqual([1.5]);
  });

  test.each(['ERR_STRING_TOO_LONG', 'ERR_FS_FILE_TOO_LARGE'])(
    'says so when a file is longer than one text can be (%s)',
    (code) => {
      const path = join(dir, 'report.json');
      writeFileSync(path, '{}');
      vi.mocked(readFileSync).mockImplementationOnce(() => {
        throw Object.assign(new Error('Cannot create a string longer than 0x1fffffe8 characters'), {
          code,
        });
      });
      expect(refusal(path)).toBe(
        `Cannot read ${path}: the file is larger than Node can read as one text (about 512 MB)`,
      );
      expect(readJsonFile(path)).toEqual({});
    },
  );
});

describe('checkOutputPath', () => {
  test('refuses an output that is also an input, even with force', () => {
    const input = join(dir, 'model.json');
    writeFileSync(input, '{}');
    expect(() => {
      checkOutputPath(join(dir, '.', 'model.json'), [input], true);
    }).toThrow(/Refusing to write over the input/);
  });

  test('refuses an existing output without force and allows it with force', () => {
    const output = join(dir, 'report.json');
    writeFileSync(output, 'keep');
    expect(() => {
      checkOutputPath(output, [], false);
    }).toThrow(/already exists/);
    expect(() => {
      checkOutputPath(output, [], true);
    }).not.toThrow();
  });

  test('refuses a directory', () => {
    mkdirSync(join(dir, 'out'));
    expect(() => {
      checkOutputPath(join(dir, 'out'), [], true);
    }).toThrow(/is a directory/);
  });
});

describe('writeOutputFile', () => {
  test('writes a new file and leaves no temporary files behind', () => {
    const output = join(dir, 'report.json');
    writeOutputFile(output, 'new', false);
    expect(readFileSync(output, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['report.json']);
  });

  test('never replaces an existing file without force', () => {
    const output = join(dir, 'report.json');
    writeFileSync(output, 'keep');
    expect(() => {
      writeOutputFile(output, 'new', false);
    }).toThrow(/already exists/);
    expect(readFileSync(output, 'utf8')).toBe('keep');
    expect(readdirSync(dir)).toEqual(['report.json']);
  });

  test('replaces an existing file with force', () => {
    const output = join(dir, 'report.json');
    writeFileSync(output, 'old');
    writeOutputFile(output, 'new', true);
    expect(readFileSync(output, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['report.json']);
  });

  test('reports an unwritable location as a file error', () => {
    expect(() => {
      writeOutputFile(join(dir, 'missing-dir', 'report.json'), 'x', false);
    }).toThrow(FileError);
  });
});
