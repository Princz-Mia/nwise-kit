import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { parseJson, parseJsonWithin } from '../../../src/model/json.js';

/** The error of a text that passed its budget, with what the parser reported. */
class Full extends Error {
  constructor(
    readonly counted: number,
    readonly position: number,
  ) {
    super('full');
  }
}

function within(text: string, bytes: number): unknown {
  return parseJsonWithin(text, { bytes, exceeded: (counted, at) => new Full(counted, at) });
}

/** The most the parser counts while it reads a text: the smallest budget it parses within. */
function counted(text: string): number {
  let low = 0;
  let high = 2 ** 30;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    try {
      within(text, middle);
      high = middle;
    } catch (error) {
      if (!(error instanceof Full)) {
        throw error;
      }
      low = middle + 1;
    }
  }
  return low;
}

/** An object of `count` members named k0, k1 and so on. */
function members(count: number): string {
  return `{${Array.from({ length: count }, (_, i) => `"k${String(i)}":1`).join(',')}}`;
}

const LIST_OF_ONE = 32 + 16 + 17 * 8;

describe('parseJsonWithin', () => {
  test('parses what parseJson parses when the budget is large enough', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const text = JSON.stringify(value, null, 1);
        expect(within(text, Number.POSITIVE_INFINITY)).toStrictEqual(parseJson(text));
        expect(within(text, counted(text))).toStrictEqual(parseJson(text));
      }),
    );
  });

  test('stops with the error of the budget one byte below what a text takes', () => {
    const text = '[{}, {}, {}]';
    expect(counted(text)).toBe(LIST_OF_ONE + 3 * 56);
    let thrown: unknown;
    try {
      within(text, LIST_OF_ONE + 3 * 56 - 1);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Full);
    // The third object passed the budget, as the parser stood behind its opening brace.
    expect(thrown).toMatchObject({ counted: LIST_OF_ONE + 3 * 56, position: 10 });
  });

  test('reports a syntax error as such when the budget is not passed first', () => {
    expect(() => within('[{}, {}, ]', 10_000)).toThrow(/Unexpected character "]"/);
    expect(() => within('{"a": 1, "a": 2}', 10_000)).toThrow(/Duplicate key "a"/);
  });

  test.each([
    ['null', 0],
    ['true', 0],
    ['7', 0],
    ['-2147483648', 0],
    ['1e3', 0],
    // A number that is not a small integer is a value of its own.
    ['2147483648', 16],
    ['1.5', 16],
    ['-0', 16],
    ['""', 0],
    // One character below 256 is shared; a short string is copied at two bytes a character.
    ['"a"', 0],
    ['"€"', 24],
    ['"abcd"', 24],
    ['"abcde"', 32],
    ['"abcdefghijkl"', 40],
    // A longer string points into the text.
    ['"abcdefghijklm"', 32],
    [`"${'x'.repeat(100_000)}"`, 32],
    // Each piece after the first is joined on.
    ['"\\n"', 0],
    ['"\\u20ac"', 24],
    ['"ab\\ncd"', 24 + 32 + 24 + 32],
    ['"abcdefghijklmnop\\u20acabcdefghijklmnop"', 32 + 24 + 32 + 32 + 32],
    ['[]', 32],
    ['[1]', LIST_OF_ONE],
    [`[${'1,'.repeat(16)}1]`, LIST_OF_ONE],
    // A full list grows by half its slots and sixteen more.
    [`[${'1,'.repeat(17)}1]`, 32 + 16 + 43 * 8],
    ['[[1.5], "abcd"]', LIST_OF_ONE + LIST_OF_ONE + 16 + 24],
    ['{}', 56],
  ])('counts %s as %i bytes', (text, bytes) => {
    expect(counted(text)).toBe(bytes);
  });

  test('counts far more for a text of many small values than the text is long', () => {
    const objects = `[${'{},'.repeat(9999)}{}]`;
    expect(counted(objects)).toBeGreaterThan(20 * objects.length);
    const lists = `[${'[1],'.repeat(9999)}[1]]`;
    expect(counted(lists)).toBeGreaterThan(35 * lists.length);
    const nested = `${'['.repeat(500)}${']'.repeat(500)}`;
    expect(counted(nested)).toBe(499 * LIST_OF_ONE + 32);
  });

  test('counts four members inside an object and slots outside it for the others', () => {
    expect(counted('{"a":1}')).toBe(56);
    expect(counted(members(4))).toBe(56);
    // The fifth member opens three slots after a header; the sixth takes one of them.
    expect(counted(members(5))).toBe(56 + 40);
    expect(counted(members(6))).toBe(56 + 48);
    expect(counted(members(100))).toBe(56 + 40 + 95 * 8);
    expect(counted(`[${members(6)},${members(6)}]`)).toBe(LIST_OF_ONE + 2 * (56 + 48));
  });

  test('counts the values of members, and nothing for their keys', () => {
    expect(counted('{"a":1.5,"b":"abcd","c":[]}')).toBe(56 + 16 + 24 + 32);
    expect(counted(`{"${'k'.repeat(1000)}":1}`)).toBe(56);
  });
});
