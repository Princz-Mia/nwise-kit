import { allocate, requireMemory } from '../memory.js';

/** Configurations per chunk: 512 KiB of ranks. */
export const CONFIGURATIONS_PER_CHUNK = 1 << 16;

/** Bytes a kept configuration takes: its rank here and the key a search orders it by. */
export const BYTES_PER_CONFIGURATION = 16;

const WHAT = 'the valid configurations';
const HINT = 'Reduce the model or lower maxValidConfigurations.';

/**
 * Refuses `count` kept configurations that would not fit in the machine's
 * memory beside the `fixedBytes` the same run needs whatever it keeps.
 */
export function requireRoom(count: number, fixedBytes: number): void {
  requireMemory(fixedBytes + count * BYTES_PER_CONFIGURATION, WHAT, HINT);
}

/**
 * Valid configurations in canonical order. Each is kept as its rank, its
 * position in the enumeration of the whole Cartesian product (the last
 * parameter changes fastest). A rank is below the raw configuration count,
 * a safe integer, so a Float64Array holds it exactly: 8 bytes per
 * configuration whatever the number of parameters. Chunks are never copied
 * or resized, so at most one chunk is partly unused. A chunk that would not
 * fit in memory is refused with an error instead of being asked for.
 */
export class ConfigurationStore {
  private readonly chunks: Float64Array[] = [];
  private readonly chunkLength: number;
  private current = new Float64Array(0);
  private used = 0;
  private count = 0;

  /**
   * `sizes` holds the domain size of each parameter in canonical order;
   * `rawConfigurations`, their product, is the most entries the store takes.
   * `fixedBytes` is the memory the same run needs whatever the store holds;
   * it counts toward the total each new chunk is checked against.
   */
  constructor(
    private readonly sizes: readonly number[],
    private readonly rawConfigurations: number,
    private readonly fixedBytes = 0,
  ) {
    // A model with fewer raw configurations than a chunk gets one exact chunk.
    this.chunkLength = Math.min(CONFIGURATIONS_PER_CHUNK, rawConfigurations);
  }

  /** How many configurations have been added. */
  get length(): number {
    return this.count;
  }

  /** Appends the configuration with this rank; ranks arrive in ascending order. */
  add(rank: number): void {
    // A short chunk is sized for every raw configuration, so one more has no slot.
    if (this.count >= this.rawConfigurations) {
      throw new Error('Internal error: more configurations were kept than the model has');
    }
    if (this.used === this.current.length) {
      requireRoom(this.count + this.chunkLength, this.fixedBytes);
      this.current = allocate(WHAT, HINT, () => new Float64Array(this.chunkLength));
      this.chunks.push(this.current);
      this.used = 0;
    }
    this.current[this.used++] = rank;
    this.count++;
  }

  /** Writes the domain index of each parameter of configuration `i` into `out`. */
  read(i: number, out: Int32Array): void {
    // An unwritten slot would decode as configuration zero; NaN fails this test too.
    if (!(i >= 0 && i < this.count)) {
      throw new Error(`Internal error: there is no kept configuration ${String(i)}`);
    }
    const chunk = this.chunks[Math.floor(i / CONFIGURATIONS_PER_CHUNK)] as Float64Array;
    let rest = chunk[i % CONFIGURATIONS_PER_CHUNK] as number;
    for (let p = this.sizes.length - 1; p >= 0; p--) {
      const size = this.sizes[p] as number;
      const quotient = Math.floor(rest / size);
      out[p] = rest - quotient * size;
      rest = quotient;
    }
  }
}
