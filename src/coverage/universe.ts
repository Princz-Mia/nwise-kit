import type { CompiledConstraint } from '../constraints/compile.js';
import { compileConstraints, satisfiesAll } from '../constraints/compile.js';
import { NwiseKitError } from '../errors.js';
import type { Diagnostic } from '../errors.js';
import { allocate, requireHeap, requireMemory } from '../memory.js';
import type { Limits } from '../model/limits.js';
import { limitsExceeded } from '../model/limits.js';
import { appendPointer } from '../model/pointer.js';
import type { Model } from '../model/types.js';
import { BYTES_PER_CONFIGURATION, ConfigurationStore } from './configurations.js';

/** About how much of Node's heap one parameter group takes with its tables. */
const HEAP_BYTES_PER_GROUP = 1024;

/**
 * Bytes one interaction cell takes at most: one here, one in the coverage
 * measured against it and one in the map a search keeps of what is missing.
 */
const BYTES_PER_CELL = 3;

const TABLES = 'the interaction tables';
const TABLES_HINT = 'Lower the strength, or reduce parameters or domain values.';

/**
 * How much work passes between looks at the wall clock. One unit is a
 * constraint check of an assignment or an update of one parameter group.
 */
const CLOCK_INTERVAL = 4096;

/** The largest count that is exact. A count past it is given as Infinity. */
const LARGEST_COUNT = Number.MAX_SAFE_INTEGER;

/** The limits that bound a size; they are numbers, never null. */
type SizeLimit = Exclude<keyof Limits, 'analysisTimeMs' | 'suggestionWork'>;

/** What a model asks of the limits, counted before any work is done. */
interface Demand {
  readonly raw: number;
  /** Parameter sets of the sizes from 1 to the strength. */
  readonly groups: number;
  /** Value combinations of all those sets, valid or not. */
  readonly cells: number;
  /**
   * Value combinations of the sets of the model strength: the most valid
   * interactions the model can have, and exactly how many it has without
   * constraints. Not counted, and Infinity, when the groups are uncountable.
   */
  readonly topCells: number;
}

/** A set of `t` parameters whose value combinations form interactions. */
export interface Group {
  /** Parameter positions in canonical order, ascending. */
  readonly parameters: readonly number[];
  /** Mixed-radix weight of each parameter; the first is most significant. */
  readonly strides: readonly number[];
  /** Number of value combinations, valid or not. */
  readonly size: number;
}

/** The valid interactions of one strength. */
export interface Level {
  readonly strength: number;
  readonly groups: readonly Group[];
  /** Per group, 1 for each cell that is a valid interaction. */
  readonly valid: readonly Uint8Array[];
  readonly groupTotals: readonly number[];
  readonly interactions: number;
}

/**
 * The exact set of valid configurations and interactions of a model. The
 * top-level fields describe the model strength; `levels` also holds every
 * lower strength down to single values, for the coverage profile.
 */
export interface Universe extends Level {
  readonly model: Model;
  readonly rawConfigurations: number;
  /**
   * Valid configurations in canonical enumeration order, or null unless
   * the universe was built with `keepConfigurations`.
   */
  readonly configurations: ConfigurationStore | null;
  readonly validConfigurations: number;
  /** Strengths 1 up to the model strength, in that order. */
  readonly levels: readonly Level[];
  /** Warnings such as domain values no valid configuration uses. */
  readonly diagnostics: readonly Diagnostic[];
}

export interface UniverseOptions {
  /** Millisecond clock; replaceable so tests can exercise the time limit. */
  readonly now?: () => number;
  /**
   * Keep every valid configuration, at 8 bytes each, for a search over
   * them. Measuring coverage does not need them, so the default is false.
   */
  readonly keepConfigurations?: boolean;
}

/**
 * Enumerates every complete assignment in canonical order, keeps those
 * that satisfy all constraints and derives every valid interaction of
 * each strength from 1 to the model strength. An interaction is valid
 * only if some valid configuration contains it, so feasibility is global.
 * The interaction limit applies to the model strength.
 *
 * A model over the limits is refused before any of that work, in one
 * error that names every limit it passes and the value each needs. The
 * limit on valid configurations applies only when they are kept. Throws
 * instead of returning a partial universe when a limit is reached part-way
 * or the tables would not fit in memory.
 */
export function buildUniverse(
  model: Model,
  limits: Limits,
  options: UniverseOptions = {},
): Universe {
  const sizes = model.parameters.map((p) => p.values.length);
  const strength = model.strength;
  const keep = options.keepConfigurations === true;

  // Counted from the domain sizes alone, so a model over the limits costs no work.
  const demand = countDemand(sizes, strength);
  const problems = limitProblems(model, demand, limits, keep);
  if (problems.length > 0) {
    throw limitsExceeded(problems);
  }
  // The number of groups grows combinatorially with the strength, and every
  // valid configuration updates each of them.
  requireHeap(
    demand.groups * HEAP_BYTES_PER_GROUP,
    'the parameter groups',
    'Lower the strength or remove parameters.',
  );
  // Each cell, valid or not, takes memory, so the tables cannot grow unnoticed.
  const tableBytes = demand.cells * BYTES_PER_CELL;
  requireMemory(tableBytes, TABLES, TABLES_HINT);

  const now = options.now ?? (() => performance.now());
  // Without a time limit the clock is not read at all.
  const timeLimit = limits.analysisTimeMs;
  const started = timeLimit === null ? 0 : now();
  const levelGroups = Array.from({ length: strength }, (_, i) => buildGroups(sizes, i + 1));
  const valid = allocate(TABLES, TABLES_HINT, () =>
    levelGroups.map((groups) => groups.map((g) => new Uint8Array(g.size))),
  );
  const groupTotals = levelGroups.map((groups) => groups.map(() => 0));
  const interactions = levelGroups.map(() => 0);
  const top = strength - 1;
  const constraints: readonly CompiledConstraint[] = compileConstraints(model);

  let validCount = 0;
  const x = new Int32Array(sizes.length);
  let work = 0;
  const total = demand.raw;
  const store = keep ? new ConfigurationStore(sizes, total, tableBytes) : null;
  // Only kept configurations take memory, so only a search is held to their limit.
  const validLimit = keep ? limits.maxValidConfigurations : Infinity;
  // No model has more valid interactions than its groups have value combinations.
  const interactionsFit = demand.topCells <= limits.maxInteractions;

  for (let k = 0; k < total; k++) {
    if (++work >= CLOCK_INTERVAL) {
      work = 0;
      if (timeLimit !== null && now() - started > timeLimit) {
        throw timeExceeded(timeLimit);
      }
    }
    if (satisfiesAll(constraints, x)) {
      if (++validCount > validLimit) {
        throw incomplete(
          'VALID_CONFIGURATIONS_EXCEEDED',
          `The model has more than ${String(validLimit)} valid configurations (of ${String(total)} raw)`,
          `Raise maxValidConfigurations; ${String(total)} is always enough. A search keeps each valid configuration at ${String(BYTES_PER_CONFIGURATION)} bytes.`,
          { name: 'maxValidConfigurations', needed: total },
        );
      }
      // The loop index is the rank of `x` in the canonical enumeration.
      store?.add(k);
      work += demand.groups;
      for (let l = 0; l < strength; l++) {
        const groups = levelGroups[l] as Group[];
        const levelValid = valid[l] as Uint8Array[];
        const totals = groupTotals[l] as number[];
        for (let g = 0; g < groups.length; g++) {
          const cell = cellOf(groups[g] as Group, x);
          const bits = levelValid[g] as Uint8Array;
          if (bits[cell] === 0) {
            bits[cell] = 1;
            totals[g] = (totals[g] ?? 0) + 1;
            interactions[l] = (interactions[l] ?? 0) + 1;
            if (!interactionsFit && l === top && (interactions[l] ?? 0) > limits.maxInteractions) {
              throw incomplete(
                'INTERACTIONS_EXCEEDED',
                `The model has more than ${String(limits.maxInteractions)} valid interactions`,
                `Raise maxInteractions; ${String(demand.topCells)} is always enough. A report lists every missing interaction.`,
                { name: 'maxInteractions', needed: demand.topCells },
              );
            }
          }
        }
      }
    }
    advance(x, sizes);
  }
  if (timeLimit !== null && now() - started > timeLimit) {
    throw timeExceeded(timeLimit);
  }

  if (validCount === 0) {
    throw new NwiseKitError('UNSATISFIABLE_MODEL', 'No configuration satisfies every constraint', [
      {
        code: 'UNSATISFIABLE_MODEL',
        severity: 'error',
        message: 'The constraints together exclude every configuration',
        path: '/constraints',
        hint: 'Relax or remove a constraint; coverage of an empty space is undefined.',
      },
    ]);
  }

  const levels: Level[] = levelGroups.map((groups, l) => ({
    strength: l + 1,
    groups,
    valid: valid[l] as Uint8Array[],
    groupTotals: groupTotals[l] as number[],
    interactions: interactions[l] ?? 0,
  }));
  const single = levels[0] as Level;
  return {
    ...(levels[top] as Level),
    model,
    rawConfigurations: total,
    configurations: store,
    validConfigurations: validCount,
    levels,
    // Single-parameter groups are in parameter order, so group p's cells are p's values.
    diagnostics: unreachableValues(model, single.valid),
  };
}

/** Counts what the model needs of each limit that bounds a size. */
function countDemand(sizes: readonly number[], strength: number): Demand {
  const raw = countRaw(sizes);
  const groups = countGroups(sizes.length, strength);
  if (groups === Infinity) {
    // Every set has at least one value combination, so those are uncountable too.
    return { raw, groups, cells: Infinity, topCells: Infinity };
  }
  const perSize = countCells(sizes, strength);
  return {
    raw,
    groups,
    cells: exact(perSize.reduce((sum, cells) => sum + cells, 0)),
    topCells: perSize[strength - 1] ?? 0,
  };
}

/** The product of the domain sizes. Multiplying stops once it is uncountable. */
function countRaw(sizes: readonly number[]): number {
  const ceiling = BigInt(LARGEST_COUNT);
  let raw = 1n;
  for (const size of sizes) {
    raw *= BigInt(size);
    if (raw > ceiling) {
      return Infinity;
    }
  }
  return Number(raw);
}

/**
 * How many parameter sets of 1 to `t` out of `n` parameters there are.
 * Counting stops once the sum is uncountable, so it never takes long.
 */
function countGroups(n: number, t: number): number {
  const ceiling = BigInt(LARGEST_COUNT);
  let count = 0n;
  let sets = 1n;
  for (let size = 1; size <= t; size++) {
    // The sets of this size, from those one smaller; the division leaves no rest.
    sets = (sets * BigInt(n - size + 1)) / BigInt(size);
    count += sets;
    if (count > ceiling) {
      return Infinity;
    }
  }
  return Number(count);
}

/**
 * The value combinations of all parameter sets of each size from 1 to `t`,
 * counted without building the sets: a new parameter adds, to the sets of
 * each size, every set one smaller with its domain multiplied in. Only
 * whole numbers are added and multiplied and no sum ever shrinks, so a
 * sum is exact unless it passes the largest safe integer.
 */
function countCells(sizes: readonly number[], t: number): number[] {
  // The one set of no parameters has one combination; larger sets start at none.
  const sums = [1, ...new Array<number>(t).fill(0)];
  for (const domain of sizes) {
    for (let size = t; size >= 1; size--) {
      sums[size] = (sums[size] ?? 0) + (sums[size - 1] ?? 0) * domain;
    }
  }
  return sums.slice(1).map(exact);
}

/** A count as it is, or Infinity once rounding may have changed it. */
function exact(count: number): number {
  return count <= LARGEST_COUNT ? count : Infinity;
}

/**
 * Every limit the model is known to pass before it is enumerated. Without
 * constraints every configuration and every value combination is valid, so
 * those two counts are known as well. Valid configurations count only for
 * a search, which keeps them.
 *
 * A count past the largest safe integer is beyond any limit. Raising the
 * other limits the model passes would then change nothing, so only such
 * counts are reported.
 */
function limitProblems(model: Model, demand: Demand, limits: Limits, keep: boolean): Diagnostic[] {
  const problems = countsOverLimits(model, demand, limits, keep);
  const beyondAnyLimit = problems.filter((problem) => problem.limit === undefined);
  return beyondAnyLimit.length > 0 ? beyondAnyLimit : problems;
}

/** One diagnostic for each count over its limit, in the order of the limits. */
function countsOverLimits(
  model: Model,
  demand: Demand,
  limits: Limits,
  keep: boolean,
): Diagnostic[] {
  const unconstrained = model.constraints.length === 0;
  const keptMiB = Math.ceil((demand.raw * BYTES_PER_CONFIGURATION) / 2 ** 20);
  return [
    ...rawProblem(demand.raw, limits),
    ...overLimit(limits, 'maxParameterGroups', {
      code: 'PARAMETER_GROUPS_EXCEEDED',
      count: demand.groups,
      says: (count) =>
        `Strength ${String(model.strength)} over ${String(model.parameters.length)} parameters needs ${count} parameter groups`,
      otherwise: 'lower the strength or remove parameters',
    }),
    ...overLimit(limits, 'maxInteractionCells', {
      code: 'INTERACTION_CELLS_EXCEEDED',
      count: demand.cells,
      says: (count) => `The parameter groups have ${count} value combinations`,
      otherwise: `lower the strength or reduce parameters or values; each combination takes about ${String(BYTES_PER_CELL)} bytes of memory`,
    }),
    ...(unconstrained && demand.groups !== Infinity
      ? overLimit(limits, 'maxInteractions', {
          code: 'INTERACTIONS_EXCEEDED',
          count: demand.topCells,
          says: (count) => `The model has ${count} valid interactions`,
          otherwise:
            'lower the strength or reduce parameters or values; a report lists every missing interaction',
        })
      : []),
    ...(unconstrained && keep && demand.raw !== Infinity
      ? overLimit(limits, 'maxValidConfigurations', {
          code: 'VALID_CONFIGURATIONS_EXCEEDED',
          count: demand.raw,
          says: (count) =>
            `The model has ${count} valid configurations, which a search keeps at ${String(BYTES_PER_CONFIGURATION)} bytes each (about ${String(keptMiB)} MiB)`,
          otherwise: 'remove parameters or values',
        })
      : []),
  ];
}

/** The raw configurations against their limit. Past the largest count no limit helps. */
function rawProblem(raw: number, limits: Limits): Diagnostic[] {
  if (raw === Infinity) {
    return [
      {
        code: 'RAW_CONFIGURATIONS_UNCOUNTABLE',
        severity: 'error',
        message: `The model has more than ${String(LARGEST_COUNT)} raw configurations`,
        path: '/parameters',
        hint: 'That is beyond exact enumeration at any limit; remove parameters or values.',
      },
    ];
  }
  return overLimit(limits, 'maxRawConfigurations', {
    code: 'RAW_CONFIGURATIONS_EXCEEDED',
    count: raw,
    says: (count) => `The model has ${count} raw configurations`,
    otherwise: 'remove parameters or values',
  }).map((problem) => ({ ...problem, path: '/parameters' }));
}

/** A count that may pass a limit, and how the diagnostic for it reads. */
interface Excess {
  readonly code: string;
  readonly count: number;
  /** The sentence that gives the count, built around the count as text. */
  readonly says: (count: string) => string;
  /** What helps other than raising the limit, as the end of a sentence. */
  readonly otherwise: string;
}

/**
 * The diagnostic for a count over its limit, or nothing when it fits. It
 * names the limit and the value that is enough, unless the count is past
 * the largest safe integer, which no limit can be.
 */
function overLimit(
  limits: Limits,
  name: SizeLimit,
  { code, count, says, otherwise }: Excess,
): Diagnostic[] {
  const limit = limits[name];
  if (count <= limit) {
    return [];
  }
  if (count === Infinity) {
    return [
      {
        code,
        severity: 'error',
        message: says(`more than ${String(LARGEST_COUNT)}`),
        hint: `No limit can be raised that far; ${otherwise}.`,
      },
    ];
  }
  return [
    {
      code,
      severity: 'error',
      message: `${says(String(count))}; the limit is ${String(limit)}`,
      hint: `Raise ${name} to at least ${String(count)}, or ${otherwise}.`,
      limit: { name, needed: count },
    },
  ];
}

/** All `t`-element parameter sets in lexicographic order of positions. */
function buildGroups(sizes: readonly number[], t: number): Group[] {
  const groups: Group[] = [];
  const pick: number[] = [];
  const visit = (start: number): void => {
    if (pick.length === t) {
      const strides = pick.map(() => 1);
      let size = 1;
      for (let i = t - 1; i >= 0; i--) {
        strides[i] = size;
        size *= sizes[pick[i] ?? 0] ?? 1;
      }
      groups.push({ parameters: [...pick], strides, size });
      return;
    }
    for (let p = start; p < sizes.length; p++) {
      pick.push(p);
      visit(p + 1);
      pick.pop();
    }
  };
  visit(0);
  return groups;
}

/** The cell of a group that a complete assignment falls into. */
export function cellOf(group: Group, x: ArrayLike<number>): number {
  let cell = 0;
  for (let i = 0; i < group.parameters.length; i++) {
    cell += (x[group.parameters[i] ?? 0] ?? 0) * (group.strides[i] ?? 0);
  }
  return cell;
}

/** Domain indices of each group parameter for a cell. */
export function decodeCell(group: Group, cell: number): number[] {
  let rest = cell;
  return group.strides.map((stride) => {
    const index = Math.floor(rest / stride);
    rest -= index * stride;
    return index;
  });
}

/** Moves to the next assignment; the last parameter changes fastest. */
function advance(x: Int32Array, sizes: readonly number[]): void {
  for (let i = sizes.length - 1; i >= 0; i--) {
    const next = (x[i] ?? 0) + 1;
    if (next < (sizes[i] ?? 0)) {
      x[i] = next;
      return;
    }
    x[i] = 0;
  }
}

function unreachableValues(model: Model, reachable: readonly Uint8Array[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  model.parameters.forEach((parameter, p) => {
    parameter.values.forEach((value, v) => {
      if (reachable[p]?.[v] === 0) {
        diagnostics.push({
          code: 'UNREACHABLE_VALUE',
          severity: 'warning',
          message: `No valid configuration has ${parameter.name}=${JSON.stringify(value)}`,
          path: appendPointer(appendPointer('/parameters', parameter.name), v),
          hint: 'The constraints exclude this value entirely; remove it or relax a constraint.',
        });
      }
    });
  });
  return diagnostics;
}

/** The error of an enumeration that ran past its time limit. */
function timeExceeded(limitMs: number): NwiseKitError {
  return incomplete(
    'ANALYSIS_TIME_EXCEEDED',
    `Enumeration did not finish within ${String(limitMs)} ms`,
    'Reduce the model, or raise analysisTimeMs; null means no time limit.',
    { name: 'analysisTimeMs' },
  );
}

/** The error of work that stopped part-way, with the limit that stopped it. */
function incomplete(
  code: string,
  message: string,
  hint: string,
  limit?: Diagnostic['limit'],
): NwiseKitError {
  return new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
    {
      code,
      severity: 'error',
      message: `${message}; no partial result is reported`,
      hint,
      ...(limit === undefined ? {} : { limit }),
    },
  ]);
}
