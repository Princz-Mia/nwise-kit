import os from 'node:os';
import v8 from 'node:v8';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { analyzeMatrix } from '../../src/coverage/analyze.js';
import { ConfigurationStore } from '../../src/coverage/configurations.js';
import { CoverageSet } from '../../src/coverage/coverage.js';
import type { Universe } from '../../src/coverage/universe.js';
import { buildUniverse } from '../../src/coverage/universe.js';
import { NwiseKitError } from '../../src/errors.js';
import { analyzeRun } from '../../src/evidence/analyze-run.js';
import {
  allocate,
  asOneText,
  lastingHeap,
  outOfMemory,
  requireHeap,
  requireMemory,
  toJsonText,
} from '../../src/memory.js';
import { matrixHash, modelHash } from '../../src/model/canonical.js';
import { validateCases } from '../../src/model/cases.js';
import { DEFAULT_LIMITS } from '../../src/model/limits.js';
import { validateModel } from '../../src/model/validate-model.js';
import { Clock } from '../../src/run.js';
import { suggestCases, supplement } from '../../src/suggestions/greedy.js';
import { golden, switchRows, switches } from '../fixtures/models.js';
import { testEntry } from './evidence/helpers.js';

/** A clock without a time limit. */
const idle = new Clock(null);

const MIB = 2 ** 20;
const HEAP_HINT = "Node's heap can be raised with NODE_OPTIONS=--max-old-space-size=<MiB>.";

function rejection(run: () => unknown): NwiseKitError {
  try {
    run();
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a NwiseKitError');
}

/** Makes the machine report `total` bytes of memory and `constrained` bytes for its container. */
function machineWith(total: number, constrained = 0): void {
  vi.spyOn(os, 'totalmem').mockReturnValue(total);
  vi.spyOn(process, 'constrainedMemory').mockReturnValue(constrained);
}

/** Makes Node report a heap limit of `limit` bytes with `used` of them in use. */
function heapWith(limit: number, used = 0): void {
  const real = v8.getHeapStatistics();
  vi.spyOn(v8, 'getHeapStatistics').mockReturnValue({
    ...real,
    heap_size_limit: limit,
    used_heap_size: used,
  });
}

function goldenUniverse(): Universe {
  return buildUniverse(validateModel(golden), DEFAULT_LIMITS, { keepConfigurations: true });
}

interface GridInputs {
  readonly model: unknown;
  readonly cases: { id: string; values: Record<string, number> }[];
}

/**
 * Two parameters of `size` values each at strength 2 and one row: three
 * parameter groups, and every pair but one is missing.
 */
function grid(size: number): GridInputs {
  const values = Array.from({ length: size }, (_, i) => i);
  return {
    model: {
      schemaVersion: 1,
      id: 'grid',
      strength: 2,
      parameters: { row: values, column: values },
      constraints: [],
    },
    cases: [{ id: 'corner', values: { row: 0, column: 0 } }],
  };
}

/** Evidence of a run of the grid's one test, which passed. */
function gridRun(inputs: GridInputs, changes: Record<string, unknown> = {}): unknown {
  const model = validateModel(inputs.model);
  return {
    schemaVersion: 1,
    runId: 'run-1',
    modelHash: modelHash(model),
    matrixHash: matrixHash(model, validateCases(inputs.cases, model)),
    filters: null,
    infrastructureErrors: [],
    tests: [testEntry('corner')],
    ...changes,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('allocate', () => {
  test('returns what was made', () => {
    expect(allocate('the table', 'Make it smaller.', () => new Uint8Array(3))).toHaveLength(3);
  });

  test('reports a typed array too long to exist as out of memory', () => {
    const error = rejection(() =>
      allocate('the table', 'Make it smaller.', () => new Uint8Array(2 ** 53)),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the table');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUT_OF_MEMORY',
        severity: 'error',
        message: 'Not enough memory for the table; no partial result is reported',
        hint: 'Make it smaller.',
      },
    ]);
    expect(error).toEqual(outOfMemory('the table', 'Make it smaller.'));
  });

  test.each(['Array buffer allocation failed', 'Invalid string length'])(
    'reports "%s" as out of memory',
    (message) => {
      const error = rejection(() =>
        allocate('the table', 'Make it smaller.', () => {
          throw new RangeError(message);
        }),
      );
      expect(error.diagnostics[0]?.code).toBe('OUT_OF_MEMORY');
    },
  );

  test('passes on an exhausted call stack, which is a RangeError too', () => {
    const dive = (depth: number): number => dive(depth + 1) + 1;
    let thrown: unknown;
    try {
      allocate('the table', 'Make it smaller.', () => dive(0));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RangeError);
    expect(thrown).not.toBeInstanceOf(NwiseKitError);
    expect((thrown as RangeError).message).toBe('Maximum call stack size exceeded');
  });

  test('passes on every other error unchanged', () => {
    const defect = new TypeError('not a function');
    const range = new RangeError('Invalid time value');
    for (const error of [defect, range]) {
      expect(() =>
        allocate('the table', 'Make it smaller.', () => {
          throw error;
        }),
      ).toThrow(error);
    }
  });
});

describe('requireMemory', () => {
  test('allows up to four fifths of the machine and refuses one byte more', () => {
    machineWith(1000 * MIB);
    expect(() => {
      requireMemory(800 * MIB, 'the tables', 'Make them smaller.');
    }).not.toThrow();
    const error = rejection(() => {
      requireMemory(800 * MIB + 1, 'the tables', 'Make them smaller.');
    });
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the tables');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUT_OF_MEMORY',
        severity: 'error',
        message:
          'Not enough memory for the tables: about 801 MiB are needed, more than four fifths of the 1000 MiB this machine has; no partial result is reported',
        hint: 'Make them smaller.',
      },
    ]);
  });

  test('counts the memory of a container when it is the smaller', () => {
    machineWith(1000 * MIB, 100 * MIB);
    expect(() => {
      requireMemory(80 * MIB, 'the tables', 'Make them smaller.');
    }).not.toThrow();
    expect(
      rejection(() => {
        requireMemory(80 * MIB + 1, 'the tables', 'Make them smaller.');
      }).diagnostics[0]?.message,
    ).toContain('more than four fifths of the 100 MiB this machine has');
  });

  test('ignores a container figure above the memory of the machine', () => {
    machineWith(1000 * MIB, 2 ** 63);
    expect(() => {
      requireMemory(800 * MIB, 'the tables', 'Make them smaller.');
    }).not.toThrow();
    expect(() => {
      requireMemory(800 * MIB + 1, 'the tables', 'Make them smaller.');
    }).toThrow(NwiseKitError);
  });
});

describe('requireHeap', () => {
  test('allows up to half of the heap limit and refuses one byte more', () => {
    heapWith(1000 * MIB);
    expect(() => {
      requireHeap(500 * MIB, 'the list', 'Make it shorter.');
    }).not.toThrow();
    const error = rejection(() => {
      requireHeap(500 * MIB + 1, 'the list', 'Make it shorter.');
    });
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUT_OF_MEMORY',
        severity: 'error',
        message:
          "Not enough memory for the list: about 501 MiB of Node's heap are needed, more than half of its limit of 1000 MiB; no partial result is reported",
        hint: `Make it shorter. ${HEAP_HINT}`,
      },
    ]);
  });

  test('gives the same answer however full the heap is', () => {
    heapWith(1000 * MIB, 999 * MIB);
    expect(() => {
      requireHeap(500 * MIB, 'the list', 'Make it shorter.');
    }).not.toThrow();
  });

  test('counts what is already held toward the same half', () => {
    heapWith(1000 * MIB);
    expect(() => {
      requireHeap(200 * MIB, 'the list', 'Make it shorter.', 300 * MIB);
    }).not.toThrow();
    const error = rejection(() => {
      requireHeap(200 * MIB + 1, 'the list', 'Make it shorter.', 300 * MIB);
    });
    expect(error.diagnostics).toEqual([
      {
        code: 'OUT_OF_MEMORY',
        severity: 'error',
        message:
          "Not enough memory for the list: about 201 MiB of Node's heap are needed beside the 300 MiB already held, more than half of its limit of 1000 MiB; no partial result is reported",
        hint: `Make it shorter. ${HEAP_HINT}`,
      },
    ]);
  });
});

describe('lastingHeap', () => {
  test('is the limit less the 192 MiB Node keeps for new values', () => {
    heapWith(4288 * MIB);
    expect(lastingHeap()).toBe(4096 * MIB);
    heapWith(256 * MIB);
    expect(lastingHeap()).toBe(64 * MIB);
  });

  test('is a quarter of a limit too small for that', () => {
    heapWith(255 * MIB);
    expect(lastingHeap()).toBe((255 * MIB) / 4);
    heapWith(112 * MIB);
    expect(lastingHeap()).toBe(28 * MIB);
  });
});

describe('asOneText', () => {
  test('returns the text that was made', () => {
    expect(asOneText('The page is too large', 'Make it smaller.', () => 'page')).toBe('page');
  });

  test('reports a text longer than a string can be, however it was made', () => {
    const error = rejection(() =>
      asOneText('The page is too large', 'Make it smaller.', () => 'x'.repeat(2 ** 30)),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('The page is too large');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUTPUT_TOO_LARGE',
        severity: 'error',
        message: 'The page is too large',
        hint: 'No limit changes this (the ceiling is about 512 MB of text). Make it smaller.',
      },
    ]);
  });

  test('passes on every other error unchanged', () => {
    const defect = new TypeError('not a function');
    expect(() =>
      asOneText('The page is too large', 'Make it smaller.', () => {
        throw defect;
      }),
    ).toThrow(defect);
  });
});

describe('toJsonText', () => {
  test('writes indented JSON ending in a newline', () => {
    expect(toJsonText({ a: [1, 'x'] }, 'The file', 'Make it smaller.')).toBe(
      '{\n  "a": [\n    1,\n    "x"\n  ]\n}\n',
    );
  });

  test('reports a text longer than a string can be, with what to do', () => {
    // One megabyte shared by 600 entries: little to hold, about 600 MB to write.
    const piece = 'x'.repeat(2 ** 20);
    const value = Array.from({ length: 600 }, () => piece);
    const error = rejection(() => toJsonText(value, 'The report', 'Shorten names.'));
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('The report is too large to write as one JSON file');
    expect(error.diagnostics).toEqual([
      {
        code: 'OUTPUT_TOO_LARGE',
        severity: 'error',
        message: 'The report is too large to write as one JSON file',
        hint: 'No limit changes this (the ceiling is about 512 MB of text). Shorten names.',
      },
    ]);
  });

  test('passes on every other error unchanged', () => {
    const loop: unknown[] = [];
    loop.push(loop);
    expect(() => toJsonText(loop, 'The file', 'Make it smaller.')).toThrow(TypeError);
    const dive = (depth: number): number => dive(depth + 1) + 1;
    const deep = { toJSON: () => dive(0) };
    expect(() => toJsonText(deep, 'The file', 'Make it smaller.')).toThrow(
      'Maximum call stack size exceeded',
    );
  });
});

describe('an analysis that does not fit in memory', () => {
  test('is refused before the interaction tables are made', () => {
    // 17 single groups of 2 cells and 136 pair groups of 4: 578 cells at 3 bytes each.
    machineWith(2048);
    const error = rejection(() => buildUniverse(validateModel(switches), DEFAULT_LIMITS));
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the interaction tables');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: 'Lower the strength, or reduce parameters or domain values.' },
    ]);
  });

  test('is refused at the configurations a search keeps, and only when they are kept', () => {
    // The tables take 1,734 bytes and each chunk of 65,536 configurations 1 MiB.
    const model = validateModel(switches);
    machineWith(MIB);
    expect(buildUniverse(model, DEFAULT_LIMITS).validConfigurations).toBe(65_537);
    const error = rejection(() =>
      suggestCases({ model: switches, cases: switchRows('0'.repeat(17)) }),
    );
    expect(error.message).toBe('Not enough memory for the valid configurations');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: 'Reduce the model or lower maxValidConfigurations.' },
    ]);
  });

  test('is refused at a later chunk once the kept configurations outgrow the machine', () => {
    // One chunk fits in four fifths of 2 MiB; the second, for the last configuration, does not.
    machineWith(2 * MIB);
    const error = rejection(() =>
      buildUniverse(validateModel(switches), DEFAULT_LIMITS, { keepConfigurations: true }),
    );
    expect(error.message).toBe('Not enough memory for the valid configurations');
    expect(error.diagnostics[0]?.message).toContain('about 3 MiB are needed');
  });

  test('is refused before any work when a model without constraints keeps too much', () => {
    // 131,072 configurations at 16 bytes are 2 MiB, and the tables 1,734 bytes more.
    const open = validateModel({ ...switches, constraints: [] });
    machineWith(1.5 * MIB);
    const now = vi.fn(() => 0);
    const search = new Clock(1000, { now });
    const error = rejection(() =>
      buildUniverse(open, DEFAULT_LIMITS, { keepConfigurations: true, clock: search }),
    );
    expect(error.message).toBe('Not enough memory for the valid configurations');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: 'Reduce the model or lower maxValidConfigurations.' },
    ]);
    // The whole need is named; the first chunk, where a run would stop, is about 2 MiB.
    expect(error.diagnostics[0]?.message).toContain('about 3 MiB are needed');
    expect(now).not.toHaveBeenCalled();
    // Measuring keeps none of them, so the same machine is enough for it.
    machineWith(4096);
    expect(buildUniverse(open, DEFAULT_LIMITS).validConfigurations).toBe(131_072);
  });

  test('counts the memory the rest of the run needs against every chunk', () => {
    machineWith(100);
    const store = new ConfigurationStore([2, 2], 4, 60);
    // 60 bytes and four configurations of 16 bytes pass four fifths of 100.
    const error = rejection(() => {
      store.add(0);
    });
    expect(error.diagnostics[0]?.code).toBe('OUT_OF_MEMORY');
    const alone = new ConfigurationStore([2, 2], 4);
    alone.add(0);
    expect(alone.length).toBe(1);
  });

  test('is refused before the parameter groups are built', () => {
    // Three single groups and three pair groups at about 1 KiB each.
    heapWith(8192);
    const error = rejection(() => buildUniverse(validateModel(golden), DEFAULT_LIMITS));
    expect(error.message).toBe('Not enough memory for the parameter groups');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: `Lower the strength or remove parameters. ${HEAP_HINT}` },
    ]);
  });

  test('counts every parameter group once the limit on them is raised', () => {
    // Full strength over 18 parameters has 2^18 - 1 groups, twice the default limit.
    const groups = 2 ** 18 - 1;
    const parameters = Object.fromEntries(
      Array.from({ length: 18 }, (_, i) => [`p${String(i)}`, [0]]),
    );
    const model = validateModel({ schemaVersion: 1, id: 'wide', strength: 18, parameters });
    const limits = { ...DEFAULT_LIMITS, maxParameterGroups: groups };
    // One byte short of twice what the groups take at about 1 KiB each.
    heapWith(2 * groups * 1024 - 1);
    const error = rejection(() => buildUniverse(model, limits));
    expect(error.diagnostics[0]?.message).toBe(
      "Not enough memory for the parameter groups: about 256 MiB of Node's heap are needed, more than half of its limit of 512 MiB; no partial result is reported",
    );
  });

  test('is refused before a list of missing interactions is built', () => {
    const universe = goldenUniverse();
    const covered = new CoverageSet(universe);
    expect(covered.missingCount).toBe(11);
    // Eleven interactions at about 400 bytes each.
    heapWith(8000);
    const error = rejection(() => covered.missing());
    expect(error.message).toBe('Not enough memory for the list of missing interactions');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: `Add cases or lower the strength. ${HEAP_HINT}` },
    ]);

    covered.add([0, 0, 0]);
    covered.add([1, 1, 1]);
    expect(covered.missingCount).toBe(5);
    expect(covered.missing()).toHaveLength(5);
    // Five interactions take 2,000 bytes: with 2,000 more held they fill half of 8,000.
    expect(covered.missing(2000)).toHaveLength(5);
    const beside = rejection(() => covered.missing(2001));
    expect(beside.message).toBe('Not enough memory for the list of missing interactions');
    expect(beside.diagnostics[0]?.message).toContain('beside the 1 MiB already held');
  });

  test('is refused by the same check when coverage is measured', () => {
    // Three parameter groups, and 15 of 16 pairs missing at about 400 bytes each.
    const inputs = grid(4);
    heapWith(16_384);
    expect(analyzeMatrix(inputs).missing.declared).toHaveLength(15);
    // The groups still fit in half of this limit; the list no longer does.
    heapWith(8192);
    expect(rejection(() => analyzeMatrix(inputs)).message).toBe(
      'Not enough memory for the list of missing interactions',
    );
  });

  test('counts the lists of a runtime analysis together', () => {
    // 3,599 pairs are missing from each list, at about 400 bytes each.
    const inputs = grid(60);
    const list = 3599 * 400;
    const run = (changes?: Record<string, unknown>) =>
      analyzeRun({ ...inputs, evidence: gridRun(inputs, changes) });

    // Half of the heap holds one list: enough for a static analysis, or for
    // a run too incomplete to have more than the declared list.
    heapWith(2 * list);
    expect(analyzeMatrix(inputs).missing.declared).toHaveLength(3599);
    const incomplete = run({ infrastructureErrors: ['a worker crashed'] });
    expect(incomplete.missing.declared).toHaveLength(3599);
    expect(incomplete.missing.observed).toBeNull();
    expect(incomplete.missing.passed).toBeNull();
    const second = rejection(() => run());
    expect(second.code).toBe('ANALYSIS_INCOMPLETE');
    expect(second.message).toBe('Not enough memory for the list of missing interactions');
    expect(second.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: `Add cases or lower the strength. ${HEAP_HINT}` },
    ]);
    expect(second.diagnostics[0]?.message).toContain(
      "about 2 MiB of Node's heap are needed beside the 2 MiB already held",
    );

    // Two lists fit, and the third is refused beside both.
    heapWith(4 * list);
    expect(rejection(() => run()).diagnostics[0]?.message).toContain(
      "about 2 MiB of Node's heap are needed beside the 3 MiB already held",
    );
    heapWith(6 * list - 1);
    expect(() => run()).toThrow(NwiseKitError);

    heapWith(6 * list);
    const complete = run();
    expect(complete.missing.declared).toHaveLength(3599);
    expect(complete.missing.observed).toHaveLength(3599);
    expect(complete.missing.passed).toHaveLength(3599);
  });

  test('is refused before a search that could choose more cases than fit', () => {
    const universe = goldenUniverse();
    // A case of three parameters takes about 440 + 3 x 24 = 512 bytes: four fill half of 4,096.
    heapWith(4096);
    const error = rejection(() =>
      supplement(universe, new CoverageSet(universe), 100_000, 5, 1000, idle),
    );
    expect(error.message).toBe('Not enough memory for the chosen cases');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: `Ask for fewer cases or lower the strength. ${HEAP_HINT}` },
    ]);
    expect(
      supplement(universe, new CoverageSet(universe), 100_000, 4, 1000, idle).picks,
    ).toHaveLength(4);
  });

  test('counts no more chosen cases than there are missing interactions', () => {
    const universe = goldenUniverse();
    // Eleven interactions are missing, so a budget of a million cases is eleven at most.
    heapWith(2 * 11 * 512);
    const search = supplement(universe, new CoverageSet(universe), 100_000, 1_000_000, 1000, idle);
    expect(search.stopReason).toBe('target-reached');
    heapWith(2 * 11 * 512 - 1);
    expect(
      rejection(() =>
        supplement(universe, new CoverageSet(universe), 100_000, 1_000_000, 1000, idle),
      ).message,
    ).toBe('Not enough memory for the chosen cases');
  });

  test('counts more for each chosen case of a model with more parameters', () => {
    // Seventeen parameters: about 440 + 17 x 24 = 848 bytes for a case.
    const wide = buildUniverse(validateModel(switches), DEFAULT_LIMITS, {
      keepConfigurations: true,
    });
    const narrow = goldenUniverse();
    // Ten cases of the wide model fill half of this heap. No work is allowed, so none is chosen.
    heapWith(2 * 10 * 848);
    expect(supplement(wide, new CoverageSet(wide), 100_000, 10, 0, idle).stopReason).toBe(
      'work-budget',
    );
    expect(
      rejection(() => supplement(wide, new CoverageSet(wide), 100_000, 11, 0, idle)).message,
    ).toBe('Not enough memory for the chosen cases');
    // The same heap has room for eleven cases of three parameters.
    expect(supplement(narrow, new CoverageSet(narrow), 100_000, 11, 0, idle).stopReason).toBe(
      'work-budget',
    );
  });

  test('counts the chosen cases beside the list of what is still missing', () => {
    // Two cases of two parameters at about 488 bytes each, and 13 of 16 pairs still missing.
    const inputs = { ...grid(4), maxNewCases: 2 };
    const held = 2 * 488 + 13 * 400;
    heapWith(2 * held);
    const result = suggestCases(inputs);
    expect(result.recommendations).toHaveLength(2);
    expect(result.remaining).toHaveLength(13);
    // The list alone would fit; with the cases it passes half of the heap.
    heapWith(2 * held - 1);
    const error = rejection(() => suggestCases(inputs));
    expect(error.message).toBe('Not enough memory for the list of missing interactions');
    expect(error.diagnostics[0]?.message).toContain('beside the 1 MiB already held');
  });

  test('is reported when the order of the candidates cannot be allocated', () => {
    // 2^50 keys of 8 bytes are more than any typed array may hold.
    const universe = { ...goldenUniverse(), validConfigurations: 2 ** 50 };
    const error = rejection(() =>
      supplement(universe, new CoverageSet(universe), 100_000, 5, 1000, idle),
    );
    expect(error.code).toBe('ANALYSIS_INCOMPLETE');
    expect(error.message).toBe('Not enough memory for the order of the candidates');
    expect(error.diagnostics).toMatchObject([
      { code: 'OUT_OF_MEMORY', hint: 'Reduce the model or lower maxValidConfigurations.' },
    ]);
  });
});
