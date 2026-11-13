import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  CONFIGURATIONS_PER_CHUNK,
  ConfigurationStore,
} from '../../../src/coverage/configurations.js';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** The largest radix whose square is still a safe integer. */
const LARGEST_RADIX = 94_906_265;

/** Mixed-radix digits of a rank, the last parameter least significant, in exact arithmetic. */
function decode(rank: bigint, sizes: readonly number[]): number[] {
  const digits = sizes.map(() => 0);
  let rest = rank;
  for (let p = sizes.length - 1; p >= 0; p--) {
    const size = BigInt(sizes[p] ?? 1);
    digits[p] = Number(rest % size);
    rest /= size;
  }
  return digits;
}

function product(sizes: readonly number[]): bigint {
  return sizes.reduce((total, size) => total * BigInt(size), 1n);
}

function readAt(store: ConfigurationStore, i: number, parameters: number): number[] {
  const out = new Int32Array(parameters);
  store.read(i, out);
  return Array.from(out);
}

const sizeArb = fc.oneof(
  fc.integer({ min: 1, max: 4 }),
  fc.integer({ min: 1, max: 100_000 }),
  fc.integer({ min: LARGEST_RADIX - 3, max: LARGEST_RADIX }),
);

/** Domain sizes with a countable product, a few ranks below it and a number of earlier entries. */
const storeArb = fc
  .array(sizeArb, { minLength: 1, maxLength: 8 })
  .filter((sizes) => product(sizes) <= MAX_SAFE)
  .chain((sizes) => {
    const raw = product(sizes);
    const last = raw - 1n;
    const rankArb = fc.oneof(
      fc.bigInt({ min: 0n, max: last }),
      fc.bigInt({ min: last > 64n ? last - 64n : 0n, max: last }),
    );
    // Earlier entries put the ranks under test on either side of a chunk boundary.
    const room = raw >= BigInt(2 * CONFIGURATIONS_PER_CHUNK);
    return fc.record({
      sizes: fc.constant(sizes),
      // A store never holds more entries than there are raw configurations.
      ranks: fc.array(rankArb, { minLength: 1, maxLength: raw < 6n ? Number(raw) : 6 }),
      before: room
        ? fc.constantFrom(0, CONFIGURATIONS_PER_CHUNK - 3, CONFIGURATIONS_PER_CHUNK - 1)
        : fc.constant(0),
    });
  });

describe('ConfigurationStore', () => {
  test('reads back every configuration of a small model in canonical order', () => {
    const sizes = [2, 3, 2];
    const store = new ConfigurationStore(sizes, 12);
    for (let rank = 0; rank < 12; rank++) {
      store.add(rank);
    }
    expect(store.length).toBe(12);
    expect(Array.from({ length: 12 }, (_, i) => readAt(store, i, 3).join(''))).toEqual([
      '000',
      '001',
      '010',
      '011',
      '020',
      '021',
      '100',
      '101',
      '110',
      '111',
      '120',
      '121',
    ]);
  });

  test('keeps only the ranks it was given, in the order given', () => {
    const store = new ConfigurationStore([2, 2, 2], 8);
    for (const rank of [0, 1, 2, 3, 6, 7]) {
      store.add(rank);
    }
    expect(Array.from({ length: store.length }, (_, i) => readAt(store, i, 3).join(''))).toEqual([
      '000',
      '001',
      '010',
      '011',
      '110',
      '111',
    ]);
  });

  test('is empty until a configuration is added', () => {
    expect(new ConfigurationStore([3, 3], 9).length).toBe(0);
  });

  test('refuses more configurations than the model has', () => {
    const store = new ConfigurationStore([2, 2], 4);
    for (let rank = 0; rank < 4; rank++) {
      store.add(rank);
    }
    expect(() => {
      store.add(3);
    }).toThrow(/Internal error/);
    expect(store.length).toBe(4);
    expect(readAt(store, 3, 2)).toEqual([1, 1]);
  });

  test.each([1, 2, CONFIGURATIONS_PER_CHUNK, -1, Number.NaN])(
    'refuses to read entry %d of a store that holds one',
    (i) => {
      const store = new ConfigurationStore([300, 300], 90_000);
      store.add(5);
      const out = new Int32Array([7, 7]);
      expect(() => {
        store.read(i, out);
      }).toThrow(/Internal error/);
      expect(Array.from(out)).toEqual([7, 7]);
      expect(readAt(store, 0, 2)).toEqual([0, 5]);
    },
  );

  test('refuses to read from an empty store', () => {
    expect(() => {
      new ConfigurationStore([3, 3], 9).read(0, new Int32Array(2));
    }).toThrow(/Internal error/);
  });

  test('decodes the largest rank of the largest countable products exactly', () => {
    // 6361 * 69431 * 20394401 is 2^53 - 1, the largest raw count there can be.
    expect(product([6361, 69_431, 20_394_401])).toBe(MAX_SAFE);
    for (const sizes of [
      [6361, 69_431, 20_394_401],
      [LARGEST_RADIX, LARGEST_RADIX],
      [LARGEST_RADIX, LARGEST_RADIX + 1],
      Array.from({ length: 33 }, () => 3),
      Array.from({ length: 52 }, () => 2),
    ]) {
      const raw = product(sizes);
      expect(raw <= MAX_SAFE).toBe(true);
      const store = new ConfigurationStore(sizes, Number(raw));
      const ranks = [raw - 1n, raw - 2n, raw / 2n, 1n, 0n];
      for (const rank of ranks) {
        store.add(Number(rank));
      }
      ranks.forEach((rank, i) => {
        expect(readAt(store, i, sizes.length)).toEqual(decode(rank, sizes));
      });
    }
  });

  test('continues across chunk boundaries without losing or moving an entry', () => {
    const sizes = [7, 11, 13, 17, 19];
    const count = 2 * CONFIGURATIONS_PER_CHUNK + 5;
    const store = new ConfigurationStore(sizes, 7 * 11 * 13 * 17 * 19);
    for (let i = 0; i < count; i++) {
      store.add(2 * i + 1);
    }
    expect(store.length).toBe(count);
    for (let i = 0; i < count; i++) {
      if (readAt(store, i, 5).join(',') !== decode(BigInt(2 * i + 1), sizes).join(',')) {
        throw new Error(`entry ${String(i)} does not decode to its rank`);
      }
    }
  });

  test('agrees with an exact decode for any sizes, ranks and position in the store', () => {
    fc.assert(
      fc.property(storeArb, ({ sizes, ranks, before }) => {
        const store = new ConfigurationStore(sizes, Number(product(sizes)));
        for (let i = 0; i < before; i++) {
          store.add(0);
        }
        for (const rank of ranks) {
          store.add(Number(rank));
        }
        expect(store.length).toBe(before + ranks.length);
        ranks.forEach((rank, j) => {
          expect(readAt(store, before + j, sizes.length)).toEqual(decode(rank, sizes));
        });
        if (before > 0) {
          expect(readAt(store, before - 1, sizes.length)).toEqual(sizes.map(() => 0));
        }
      }),
      { numRuns: 300 },
    );
  });
});
