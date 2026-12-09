import type { CompiledConstraint } from '../constraints/compile.js';
import { compileConstraints, satisfiesAll } from '../constraints/compile.js';
import { NwiseKitError } from '../errors.js';
import type { Diagnostic } from '../errors.js';
import { allocate, requireHeap, requireMemory } from '../memory.js';
import type { Limits } from '../model/limits.js';
import { appendPointer } from '../model/pointer.js';
import type { Model } from '../model/types.js';
import { ConfigurationStore } from './configurations.js';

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
 * The limit on valid configurations applies only when they are kept.
 * Throws instead of returning a partial universe when a limit is hit or
 * the tables would not fit in memory.
 */
export function buildUniverse(
  model: Model,
  limits: Limits,
  options: UniverseOptions = {},
): Universe {
  const now = options.now ?? (() => performance.now());
  // Without a time limit the clock is not read at all.
  const timeLimit = limits.analysisTimeMs;
  const started = timeLimit === null ? 0 : now();
  const sizes = model.parameters.map((p) => p.values.length);
  const n = sizes.length;
  const strength = model.strength;

  const raw = sizes.reduce((product, size) => product * BigInt(size), 1n);
  if (raw > BigInt(limits.maxRawConfigurations)) {
    throw new NwiseKitError(
      'LIMIT_EXCEEDED',
      `The model has ${raw.toString()} raw configurations; the limit is ${String(limits.maxRawConfigurations)}`,
      [
        {
          code: 'RAW_CONFIGURATIONS_EXCEEDED',
          severity: 'error',
          message: 'The Cartesian product is too large to enumerate exactly',
          path: '/parameters',
          hint: 'Reduce parameters or domain values, or raise maxRawConfigurations.',
        },
      ],
    );
  }

  // The number of groups grows combinatorially with the strength, and every
  // valid configuration updates each of them.
  const expectedGroups = countGroups(n, strength, limits.maxParameterGroups);
  if (expectedGroups > limits.maxParameterGroups) {
    throw incomplete(
      'PARAMETER_GROUPS_EXCEEDED',
      `Strength ${String(strength)} over ${String(n)} parameters needs more than ${String(limits.maxParameterGroups)} parameter groups`,
      'Lower the strength or remove parameters, or raise maxParameterGroups.',
    );
  }
  requireHeap(
    expectedGroups * HEAP_BYTES_PER_GROUP,
    'the parameter groups',
    'Lower the strength or remove parameters.',
  );
  const levelGroups = Array.from({ length: strength }, (_, i) => buildGroups(sizes, i + 1));
  const groupCount = levelGroups.reduce((sum, groups) => sum + groups.length, 0);
  const cells = levelGroups.flat().reduce((sum, g) => sum + g.size, 0);
  // Each cell, valid or not, takes memory, so the tables cannot grow unnoticed.
  if (cells > limits.maxInteractionCells) {
    throw incomplete(
      'INTERACTION_CELLS_EXCEEDED',
      `The parameter groups have ${String(cells)} value combinations; the limit is ${String(limits.maxInteractionCells)}`,
      'Lower the strength, reduce parameters or domain values, or raise maxInteractionCells.',
    );
  }
  const tableBytes = cells * BYTES_PER_CELL;
  requireMemory(tableBytes, TABLES, TABLES_HINT);
  const valid = allocate(TABLES, TABLES_HINT, () =>
    levelGroups.map((groups) => groups.map((g) => new Uint8Array(g.size))),
  );
  const groupTotals = levelGroups.map((groups) => groups.map(() => 0));
  const interactions = levelGroups.map(() => 0);
  const top = strength - 1;
  const constraints: readonly CompiledConstraint[] = compileConstraints(model);

  let validCount = 0;
  const x = new Int32Array(n);
  let work = 0;
  const total = Number(raw);
  const keep = options.keepConfigurations === true;
  const store = keep ? new ConfigurationStore(sizes, total, tableBytes) : null;
  // Only kept configurations take memory, so only a search is held to their limit.
  const validLimit = keep ? limits.maxValidConfigurations : Infinity;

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
          `The model has more than ${String(validLimit)} valid configurations`,
        );
      }
      // The loop index is the rank of `x` in the canonical enumeration.
      store?.add(k);
      work += groupCount;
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
            if (l === top && (interactions[l] ?? 0) > limits.maxInteractions) {
              throw incomplete(
                'INTERACTIONS_EXCEEDED',
                `The model has more than ${String(limits.maxInteractions)} valid interactions`,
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

/**
 * How many parameter sets of 1 to `t` out of `n` parameters there are.
 * Counting stops once the result passes `cap`, so it stays exact.
 */
function countGroups(n: number, t: number, cap: number): number {
  let count = 0;
  let sets = 1;
  for (let size = 1; size <= t && count <= cap; size++) {
    sets = (sets * (n - size + 1)) / size;
    count += sets;
  }
  return count;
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
  );
}

function incomplete(
  code: string,
  message: string,
  hint = 'Reduce the model, or raise the corresponding limit if resources allow.',
): NwiseKitError {
  return new NwiseKitError('ANALYSIS_INCOMPLETE', message, [
    { code, severity: 'error', message: `${message}; no partial result is reported`, hint },
  ]);
}
