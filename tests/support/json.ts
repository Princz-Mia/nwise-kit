import { vi } from 'vitest';

/**
 * Makes writing indented JSON fail the way V8 does when the text would pass
 * the longest string, for the values `tooLong` picks. Every other call is
 * left alone. Undo with `vi.restoreAllMocks()`.
 */
export function failIndentedJson(tooLong: (value: unknown) => boolean = () => true): void {
  failJson((value, indent) => indent !== undefined && tooLong(value));
}

/** The same for the data an HTML page embeds, which is written without indentation. */
export function failPageData(): void {
  failJson(
    (value, indent) =>
      indent === undefined && typeof value === 'object' && value !== null && 'limit' in value,
  );
}

function failJson(tooLong: (value: unknown, indent: unknown) => boolean): void {
  const real = JSON.stringify.bind(JSON) as (...args: unknown[]) => string;
  vi.spyOn(JSON, 'stringify').mockImplementation((...args: unknown[]) => {
    if (tooLong(args[0], args[2])) {
      throw new RangeError('Invalid string length');
    }
    return real(...args);
  });
}

/** A deep copy with the keys of every object in the opposite order. */
export function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reversedKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, member]) => [key, reversedKeys(member)]),
    );
  }
  return value;
}
