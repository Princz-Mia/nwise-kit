import type { Clock } from '../run.js';
import { CLOCK_INTERVAL } from '../run.js';
import type { Interaction, Metric } from './coverage.js';
import { CoverageSet, HEAP_BYTES_PER_INTERACTION } from './coverage.js';
import type { Universe } from './universe.js';

/** Exact coverage of one set of configurations, at every level the analysis reports. */
export interface Measurement {
  /** At the model strength. */
  readonly metric: Metric;
  /** At each strength from 1 to the model strength. */
  readonly profile: readonly Metric[];
  /** Per parameter group at the model strength. */
  readonly groups: readonly Metric[];
  readonly missing: readonly Interaction[];
}

/**
 * Measures the coverage of `configurations`, within the time `clock`
 * allows. `kept` holds the measurements the caller keeps beside this one.
 * Their lists of missing interactions share Node's heap with the new list,
 * so the new list is refused unless all of them fit together.
 */
export function measure(
  universe: Universe,
  configurations: readonly (readonly number[])[],
  clock: Clock,
  kept: readonly Measurement[] = [],
): Measurement {
  const rows = distinct(configurations);
  const sets = universe.levels.map((level) => {
    const set = new CoverageSet(universe, level);
    addAll(set, rows, level.groups.length, clock);
    return set;
  });
  const top = sets.at(-1) as CoverageSet;
  const listed = kept.reduce((sum, measurement) => sum + measurement.missing.length, 0);
  return {
    metric: top.metric(),
    profile: sets.map((set) => set.metric()),
    groups: top.groupMetrics(),
    missing: top.missing(listed * HEAP_BYTES_PER_INTERACTION),
  };
}

/**
 * Marks the interactions of every row in `set`, which has `groups`
 * parameter groups. A row updates each group, so the clock is looked at
 * as often for the work done as while the model is enumerated.
 */
export function addAll(
  set: CoverageSet,
  rows: readonly ArrayLike<number>[],
  groups: number,
  clock: Clock,
): void {
  let work = 0;
  let done = 0;
  for (const row of rows) {
    set.add(row);
    done++;
    if (clock.active && (work += groups) >= CLOCK_INTERVAL) {
      work = 0;
      clock.check();
      clock.report({
        phase: 'coverage',
        strength: set.level.strength,
        rows: done,
        total: rows.length,
      });
    }
  }
}

/**
 * The configurations without repeats. A repeated row covers nothing new,
 * so the work is bounded by the valid configurations and not by the rows.
 */
function distinct(configurations: readonly (readonly number[])[]): (readonly number[])[] {
  const seen = new Set<string>();
  return configurations.filter((configuration) => {
    const key = configuration.join(',');
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
