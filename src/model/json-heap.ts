/**
 * About how many bytes of Node's heap the values of a parsed JSON text
 * take on a 64-bit machine. The count is an estimate for the lists, small
 * objects, numbers and strings that reports and matrices are made of. It
 * leaves out what is kept once for each set of keys, which objects with
 * the same keys share, so a text of objects whose keys all differ takes
 * more than is counted.
 */

/** An object, with room for four members inside it. */
const OBJECT_BYTES = 56;
const MEMBERS_IN_OBJECT = 4;
/** A list, and the header of the slots a list or a larger object points to. */
const ARRAY_BYTES = 32;
const SLOTS_BYTES = 16;
const SLOT_BYTES = 8;
/** A number that is not a small integer. */
const NUMBER_BYTES = 16;
/** A string of up to twelve characters is copied; a longer one points into the text. */
const STRING_BYTES = 16;
const LONG_STRING_BYTES = 32;
const LONGEST_COPIED_STRING = 12;
/** What joining one more piece to a string costs once it has an escape. */
const JOIN_BYTES = 32;

/** A ceiling on the heap the parsed values may take, by this count. */
export interface HeapBudget {
  readonly bytes: number;
  /** Makes the error for a text whose values passed the ceiling: `counted` bytes by `position`. */
  readonly exceeded: (counted: number, position: number) => Error;
}

/** The running count for one text. It throws the budget's error once the count passes it. */
export class HeapCount {
  private bytes = 0;

  /** `position` says how far into the text the parser is, for the error. */
  constructor(
    private readonly budget: HeapBudget,
    private readonly position: () => number,
  ) {}

  /** Counts `bytes` more, and stops a text that has passed its budget. */
  add(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > this.budget.bytes) {
      throw this.budget.exceeded(this.bytes, this.position());
    }
  }

  /** Counts a new object. */
  object(): void {
    this.add(OBJECT_BYTES);
  }

  /**
   * Counts the member that brings an object to `members`. Four fit inside
   * the object; the others take slots outside it, three at a time after a
   * header.
   */
  member(members: number): void {
    if (members > MEMBERS_IN_OBJECT) {
      const first = members === MEMBERS_IN_OBJECT + 1;
      this.add(SLOT_BYTES + (first ? SLOTS_BYTES + 2 * SLOT_BYTES : 0));
    }
  }

  /** Counts a new list. */
  array(): void {
    this.add(ARRAY_BYTES);
  }

  /** Counts what a full list of `capacity` slots grows by, and returns the slots it then has. */
  grow(capacity: number): number {
    const grown = slotsFor(capacity);
    this.add(slotBytes(grown) - slotBytes(capacity));
    return grown;
  }

  /** Counts a number; a small integer is held in the slot that points to it. */
  number(value: number): void {
    if (!Object.is(value | 0, value)) {
      this.add(NUMBER_BYTES);
    }
  }
}

/** The bytes of `slots` slots and their header; nothing is kept for none. */
function slotBytes(slots: number): number {
  return slots === 0 ? 0 : SLOTS_BYTES + slots * SLOT_BYTES;
}

/** The slots of a list grown to hold index `full`: half as many again and sixteen more. */
function slotsFor(full: number): number {
  return full + 1 + Math.floor((full + 1) / 2) + 16;
}

/**
 * The bytes of one piece of a string: `length` characters starting with
 * the code unit `first`. A single character below 256 is shared by every
 * string and costs nothing; a copy is counted at two bytes a character.
 */
export function pieceBytes(length: number, first: number, joined: boolean): number {
  if (length === 0) {
    return 0;
  }
  const join = joined ? JOIN_BYTES : 0;
  if (length === 1 && first < 256) {
    return join;
  }
  return (
    join +
    (length > LONGEST_COPIED_STRING ? LONG_STRING_BYTES : STRING_BYTES + 8 * Math.ceil(length / 4))
  );
}
