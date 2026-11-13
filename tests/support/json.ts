import { vi } from 'vitest';

/**
 * Makes writing indented JSON fail the way V8 does when the text would pass
 * the longest string, for the values `tooLong` picks. Every other call is
 * left alone. Undo with `vi.restoreAllMocks()`.
 */
export function failIndentedJson(tooLong: (value: unknown) => boolean = () => true): void {
  const real = JSON.stringify.bind(JSON) as (...args: unknown[]) => string;
  vi.spyOn(JSON, 'stringify').mockImplementation((...args: unknown[]) => {
    if (args[2] !== undefined && tooLong(args[0])) {
      throw new RangeError('Invalid string length');
    }
    return real(...args);
  });
}
