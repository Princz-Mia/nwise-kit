import type { Interaction, Metric } from '../coverage/coverage.js';
import { CoverageSet } from '../coverage/coverage.js';
import type { Inputs } from '../coverage/inputs.js';
import { prepareInputs } from '../coverage/inputs.js';
import { addAll } from '../coverage/measure.js';
import { meetsThreshold, parseThreshold } from '../coverage/threshold.js';
import type { Group, Universe } from '../coverage/universe.js';
import { buildUniverse } from '../coverage/universe.js';
import type { Diagnostic } from '../errors.js';
import { NwiseKitError } from '../errors.js';
import { contribution } from '../evidence/lifecycle.js';
import { validateEvidence } from '../evidence/validate.js';
import { allocate, requireHeap } from '../memory.js';
import { matrixHash, modelHash } from '../model/canonical.js';
import type { TestCase } from '../model/cases.js';
import { caseValues } from '../model/cases.js';
import type { Limits } from '../model/limits.js';
import type { DomainValue, Strength } from '../model/types.js';
import { compareCodeUnits } from '../model/types.js';
import type { RunOptions } from '../run.js';
import { Clock, CLOCK_INTERVAL } from '../run.js';

/**
 * Identifies the selection rule and how work is counted. Changing either
 * changes the identifier, so results stay comparable across versions.
 * `greedy-v2` chooses what `greedy-v1` chose, but scores a candidate only
 * when its last known gain could still win, and only against the groups
 * that miss an interaction, so the same budget reaches further.
 */
export const ALGORITHM = 'greedy-v2';

export type Basis = 'declared' | 'observed' | 'passed';

/**
 * `add-case`: a configuration the matrix does not contain yet.
 * `rerun-existing`: a configuration the matrix already has, whose coverage
 * only counts once its test runs successfully.
 */
export type RecommendationKind = 'add-case' | 'rerun-existing';

/**
 * Why a search ended. At `time-limit` the recommendations are the first
 * ones of the search without that limit, and how many there are depends
 * on the speed of the machine.
 */
export type StopReason = 'target-reached' | 'case-budget' | 'work-budget' | 'time-limit';

/** About how much of Node's heap one chosen case takes in a result, whatever the model. */
const HEAP_BYTES_PER_CASE = 440;

/**
 * About how much more a chosen case takes for each parameter of the model:
 * a domain index and a value. A value that is a fraction takes about 16
 * bytes more, which the half of the heap left free absorbs.
 */
const HEAP_BYTES_PER_CASE_VALUE = 24;

const TABLES_HINT = 'Lower the strength, or reduce parameters or domain values.';

export interface Recommendation {
  readonly kind: RecommendationKind;
  readonly values: Readonly<Record<string, DomainValue>>;
  /** Domain index of each parameter, in canonical order. */
  readonly indices: readonly number[];
  /** Existing cases with the same configuration, sorted. */
  readonly matchedCaseIds: readonly string[];
  /**
   * For `rerun-existing` from a runtime basis: how each matched case ended
   * in the run. Rerunning is not assumed to succeed.
   */
  readonly previousOutcomes: readonly { readonly caseId: string; readonly outcome: string }[];
  /** Interactions this recommendation adds to the ones before it. */
  readonly gain: number;
  /** Coverage once this and every earlier recommendation are in place. */
  readonly projected: Metric;
}

export interface SuggestionResult {
  readonly algorithm: typeof ALGORITHM;
  readonly basis: Basis;
  /** The run whose evidence was the starting point, or null for the declared basis. */
  readonly runId: string | null;
  readonly modelId: string;
  readonly strength: Strength;
  readonly modelHash: string;
  readonly matrixHash: string;
  /** The target as given, such as "100". */
  readonly target: string;
  readonly maxNewCases: number;
  readonly baseline: Metric;
  readonly recommendations: readonly Recommendation[];
  /** Coverage with every recommendation in place; hypothetical until the tests exist and run. */
  readonly projected: Metric;
  readonly targetReached: boolean;
  /** Whether the requested target was reached, not merely whether the search ended. */
  readonly suggestionComplete: boolean;
  readonly stopReason: StopReason;
  /** Interactions still missing after the recommendations. */
  readonly remaining: readonly Interaction[];
  /** Candidate-interaction membership checks used, and the budget; null when there was none. */
  readonly work: { readonly used: number; readonly budget: number | null };
  readonly diagnostics: readonly Diagnostic[];
  readonly limits: Limits;
  readonly durationMs: number;
}

export interface SuggestCasesOptions {
  readonly model: unknown;
  readonly cases: unknown;
  /**
   * Coverage to start from: the declared matrix (default), or what a run
   * observed or passed. A runtime basis needs that run's evidence.
   */
  readonly basis?: Basis;
  /** Run evidence for the matrix, required with the observed and passed bases. */
  readonly evidence?: unknown;
  /** Percentage to reach, at most three decimals. Defaults to 100. */
  readonly targetCoverage?: number | string;
  /** Most recommendations to return. Defaults to 10. */
  readonly maxNewCases?: number;
  readonly limits?: Partial<Limits>;
}

/**
 * Recommends configurations to add to an existing matrix, greedily: each
 * step picks the valid configuration that covers the most interactions
 * still missing, breaking ties by canonical order of domain indices,
 * until the target, the case budget, the work budget or the time limit
 * is reached. The result is deterministic, except for where a time limit
 * cuts it off, but not guaranteed to be the smallest set. Nothing is
 * written and no test is run.
 */
export function suggestCases(options: SuggestCasesOptions): SuggestionResult {
  return suggestForInputs(prepareInputs(options.model, options.cases, options.limits), options);
}

/** The options of a search apart from the model, the cases and the limits. */
export type SearchOptions = Pick<
  SuggestCasesOptions,
  'basis' | 'evidence' | 'targetCoverage' | 'maxNewCases'
>;

/**
 * Recommends configurations for inputs that are already validated. One
 * time limit runs over all of it. Enumerating the model and measuring the
 * cases end with an error when it stops them. A search that it stops keeps
 * the cases chosen so far, and there are none when the time is over
 * before the first choice is made.
 */
export function suggestForInputs(
  { model, cases, limits }: Inputs,
  options: SearchOptions,
  runOptions: RunOptions = {},
): SuggestionResult {
  const started = performance.now();
  const basis = options.basis ?? 'declared';
  if (basis !== 'declared' && options.evidence === undefined) {
    throw new NwiseKitError('INVALID_ARGUMENTS', `The ${basis} basis needs runtime evidence`, [
      {
        code: 'BASIS_NEEDS_EVIDENCE',
        severity: 'error',
        message: `Suggestions from ${basis} coverage start from what a test run recorded`,
        hint: 'Pass the evidence of a complete run, or use the declared basis.',
      },
    ]);
  }
  const target = String(options.targetCoverage ?? 100);
  const targetThousandths = parseThreshold(target);
  const maxNewCases = options.maxNewCases ?? 10;
  if (!Number.isSafeInteger(maxNewCases) || maxNewCases < 1) {
    throw new NwiseKitError('INVALID_ARGUMENTS', 'The case budget must be a positive integer', [
      {
        code: 'INVALID_CASE_BUDGET',
        severity: 'error',
        message: `${String(maxNewCases)} is not a positive integer`,
      },
    ]);
  }

  const hashes = { modelHash: modelHash(model), matrixHash: matrixHash(model, cases) };
  const run =
    basis === 'declared' ? undefined : runtimeBasis(basis, options.evidence, hashes, cases);
  const clock = new Clock(limits.analysisTimeMs, runOptions);
  const universe = buildUniverse(model, limits, { keepConfigurations: true, clock });

  const covered = new CoverageSet(universe);
  const rows = (run?.counted ?? cases).map((testCase) => testCase.indices);
  addAll(covered, rows, universe.groups.length, clock);
  const baseline = covered.metric();
  const search = supplement(
    universe,
    covered,
    targetThousandths,
    maxNewCases,
    // No work limit is a budget no amount of work reaches.
    limits.suggestionWork ?? Infinity,
    clock,
  );
  const matches = casesByConfiguration(cases);

  return {
    algorithm: ALGORITHM,
    basis,
    runId: run?.runId ?? null,
    modelId: model.id,
    strength: model.strength,
    ...hashes,
    target,
    maxNewCases,
    baseline,
    recommendations: search.picks.map((pick) => {
      const matchedCaseIds = matches.get(pick.indices.join(',')) ?? [];
      return {
        kind: matchedCaseIds.length > 0 ? 'rerun-existing' : 'add-case',
        values: caseValues(model, pick.indices),
        indices: pick.indices,
        matchedCaseIds,
        previousOutcomes:
          run === undefined
            ? []
            : matchedCaseIds.map((caseId) => ({
                caseId,
                outcome: run.outcomes.get(caseId) ?? 'unregistered',
              })),
        gain: pick.gain,
        projected: pick.projected,
      };
    }),
    projected: covered.metric(),
    targetReached: search.stopReason === 'target-reached',
    suggestionComplete: search.stopReason === 'target-reached',
    stopReason: search.stopReason,
    // The list is kept beside the chosen cases, so the two must fit together.
    remaining: covered.missing(caseHeapBytes(search.picks.length, model.parameters.length)),
    work: { used: search.work, budget: limits.suggestionWork },
    diagnostics: universe.diagnostics,
    limits,
    durationMs: performance.now() - started,
  };
}

/**
 * About how much of Node's heap `cases` chosen cases take in a result. A
 * case holds an index and a value for every parameter, so a wide model
 * needs more for each.
 */
function caseHeapBytes(cases: number, parameters: number): number {
  return cases * (HEAP_BYTES_PER_CASE + parameters * HEAP_BYTES_PER_CASE_VALUE);
}

interface Selection {
  readonly indices: readonly number[];
  readonly gain: number;
  readonly projected: Metric;
}

interface Search {
  readonly picks: readonly Selection[];
  readonly stopReason: StopReason;
  readonly work: number;
}

/** The parameter groups of one strength as flat tables. */
export interface GroupTables {
  /** Parameter positions of every group, `t` for each. */
  readonly position: Int32Array;
  /** Mixed-radix weight of each of those parameters. */
  readonly stride: Float64Array;
  /** Where the cells of each group start in one map of all groups. */
  readonly firstCell: Float64Array;
  /** Cells of all groups together, valid or not. */
  readonly cells: number;
}

/**
 * Lays out groups of `t` parameters as flat tables. Strides and offsets
 * are doubles, so a cell position past 2^31 stays exact instead of
 * wrapping around.
 */
export function flattenGroups(groups: readonly Group[], t: number): GroupTables {
  const { position, stride, firstCell } = allocate('the search tables', TABLES_HINT, () => ({
    position: new Int32Array(groups.length * t),
    stride: new Float64Array(groups.length * t),
    firstCell: new Float64Array(groups.length),
  }));
  let cells = 0;
  groups.forEach((group, g) => {
    position.set(group.parameters, g * t);
    stride.set(group.strides, g * t);
    firstCell[g] = cells;
    cells += group.size;
  });
  return { position, stride, firstCell, cells };
}

/** The valid interactions still to cover, seen from one configuration at a time. */
interface MissingInteractions {
  /** How many groups still miss an interaction: the cost of a score and the most it returns. */
  readonly openCount: () => number;
  /** How many missing interactions the configuration in the buffer contains. */
  readonly gain: () => number;
  /** Marks the interactions of the configuration in the buffer as covered. */
  readonly cover: () => void;
}

/**
 * Maps the valid interactions that `covered` lacks, over all groups of the
 * model strength. A group is open while it misses an interaction; a
 * configuration gains nothing from the others, so only open groups are
 * looked at. The configuration is read from `x`, a buffer the caller
 * fills: the tables and the buffer are fixed for the whole search, which
 * keeps the scoring loop fast.
 */
function missingInteractions(
  universe: Universe,
  covered: CoverageSet,
  x: Int32Array,
): MissingInteractions {
  const groups = universe.groups;
  const t = universe.strength;
  const { position, stride, firstCell, cells } = flattenGroups(groups, t);
  const { missing, left, open } = allocate('the map of missing interactions', TABLES_HINT, () => ({
    /** 1 for each cell that is a valid interaction and not covered. */
    missing: new Uint8Array(cells),
    /** Missing interactions of each group. */
    left: new Float64Array(groups.length),
    /** The open groups in group order; the first `openCount` entries count. */
    open: new Int32Array(groups.length),
  }));
  let openCount = 0;
  groups.forEach((group, g) => {
    const valid = universe.valid[g] as Uint8Array;
    const first = firstCell[g] as number;
    let unmet = 0;
    for (let cell = 0; cell < group.size; cell++) {
      if (valid[cell] === 1 && !covered.has(g, cell)) {
        missing[first + cell] = 1;
        unmet++;
      }
    }
    left[g] = unmet;
    if (unmet > 0) {
      open[openCount++] = g;
    }
  });

  /** Where the configuration falls in the map for group `g`. */
  const cellAt = (g: number): number => {
    let cell = firstCell[g] as number;
    for (let k = g * t, end = k + t; k < end; k++) {
      cell += (x[position[k] as number] as number) * (stride[k] as number);
    }
    return cell;
  };
  const gain = (): number => {
    let sum = 0;
    for (let o = 0; o < openCount; o++) {
      sum += missing[cellAt(open[o] as number)] as number;
    }
    return sum;
  };
  const cover = (): void => {
    let kept = 0;
    for (let o = 0; o < openCount; o++) {
      const g = open[o] as number;
      const cell = cellAt(g);
      if (missing[cell] === 1) {
        missing[cell] = 0;
        left[g] = (left[g] as number) - 1;
      }
      // A group with nothing left is closed for the rest of the search.
      if ((left[g] as number) > 0) {
        open[kept++] = g;
      }
    }
    openCount = kept;
  };
  return { openCount: () => openCount, gain, cover };
}

/**
 * Refuses a search whose candidates cannot be ordered exactly. A candidate
 * waits under the key `(ceiling - bound) * count + index`, where `ceiling`
 * is the number of open groups at the start. Every key has to be a safe
 * integer for the order, and for the index and bound read back from it,
 * to be exact.
 */
export function requireExactKeys(count: number, ceiling: number): void {
  if ((ceiling + 1) * count > Number.MAX_SAFE_INTEGER) {
    throw new NwiseKitError(
      'LIMIT_EXCEEDED',
      `The search cannot order ${String(count)} configurations over ${String(ceiling)} parameter groups exactly`,
      [
        {
          code: 'SEARCH_TOO_LARGE',
          severity: 'error',
          message: `Configurations times parameter groups must stay below ${String(Number.MAX_SAFE_INTEGER)}`,
          hint: 'Lower maxValidConfigurations or maxParameterGroups.',
        },
      ],
    );
  }
}

/** The candidates not chosen yet, smallest key first. */
interface CandidateHeap {
  readonly size: () => number;
  /** The smallest key; the heap must not be empty. */
  readonly top: () => number;
  /** Puts `key` in place of the smallest key and restores the order. */
  readonly replaceTop: (key: number) => void;
  /** Removes the smallest key. */
  readonly pop: () => void;
}

/**
 * A binary heap of one key for each of `count` candidates. It starts with
 * the keys 0, 1, 2, ..., which already form a heap. Keys stay distinct,
 * because each ends in the index of its candidate.
 */
function candidateHeap(count: number): CandidateHeap {
  const keys = allocate(
    'the order of the candidates',
    'Reduce the model or lower maxValidConfigurations.',
    () => new Float64Array(count),
  );
  for (let i = 0; i < count; i++) {
    keys[i] = i;
  }
  let size = count;
  const replaceTop = (key: number): void => {
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= size) {
        break;
      }
      let least = keys[child] as number;
      if (child + 1 < size && (keys[child + 1] as number) < least) {
        child++;
        least = keys[child] as number;
      }
      if (least > key) {
        break;
      }
      keys[at] = least;
      at = child;
    }
    keys[at] = key;
  };
  const pop = (): void => {
    size--;
    if (size > 0) {
      replaceTop(keys[size] as number);
    }
  };
  return { size: () => size, top: () => keys[0] as number, replaceTop, pop };
}

/**
 * The greedy loop. Each step chooses the candidate that covers the most
 * missing interactions, the earliest in canonical order on ties.
 *
 * Covering more can only lower a candidate's gain, so the gain a candidate
 * had when it was last scored is an upper bound on its gain now. Candidates
 * wait in a heap ordered by that bound, largest first and earliest first
 * among equals, and only the one on top is scored again. Once the top
 * candidate's bound is its gain against the current coverage, no other
 * candidate can beat it or tie with it from an earlier position, so it is
 * exactly the candidate a scan of all of them would choose.
 *
 * Scoring a candidate looks only at the groups that still miss an
 * interaction and costs one unit of work for each. If the work budget
 * cannot pay for the next score the search stops, and nothing is chosen
 * from bounds alone. `covered` is updated in place.
 *
 * The time limit is looked at before each choice and, within one, as
 * often for the work done as while the model is enumerated. Once it has
 * passed the search stops with the choices made so far, which may be
 * none. Looking at the clock changes no choice and no work count.
 */
export function supplement(
  universe: Universe,
  covered: CoverageSet,
  targetThousandths: number,
  maxNewCases: number,
  workBudget: number,
  clock: Clock,
): Search {
  const count = universe.validConfigurations;
  const store = universe.configurations;
  if (store === null) {
    throw new Error('Internal error: the search needs a universe that kept its configurations');
  }
  const parameters = universe.model.parameters.length;
  // Every choice covers a missing interaction, so there are no more choices than those.
  requireHeap(
    caseHeapBytes(Math.min(maxNewCases, covered.missingCount), parameters),
    'the chosen cases',
    'Ask for fewer cases or lower the strength.',
  );
  // The candidate being scored, and then the one that was chosen.
  const x = new Int32Array(parameters);
  const missing = missingInteractions(universe, covered, x);
  // No candidate can gain more than one interaction per open group, so every
  // bound starts there, and a key orders by bound and then by position.
  const ceiling = missing.openCount();
  requireExactKeys(count, ceiling);
  const heap = candidateHeap(count);
  const picks: Selection[] = [];
  let work = 0;
  // The work at which the clock is looked at next within one choice.
  let nextLook = CLOCK_INTERVAL;

  for (;;) {
    if (meetsThreshold(covered.metric(), targetThousandths)) {
      return { picks, stopReason: 'target-reached', work };
    }
    if (picks.length >= maxNewCases) {
      return { picks, stopReason: 'case-budget', work };
    }
    if (clock.expired()) {
      return { picks, stopReason: 'time-limit', work };
    }
    // The smallest key among the candidates scored since the last choice. Their
    // bounds are exact, so when that key is on top it needs no second score.
    let exact = Infinity;
    let best = -1;
    let bestGain = 0;
    while (heap.size() > 0) {
      const key = heap.top();
      const i = key % count;
      const bound = ceiling - (key - i) / count;
      if (key === exact) {
        best = i;
        bestGain = bound;
        break;
      }
      const cost = missing.openCount();
      if (work + cost > workBudget) {
        return { picks, stopReason: 'work-budget', work };
      }
      work += cost;
      store.read(i, x);
      const gain = missing.gain();
      // Also catches a gain that is not a number, which no comparison accepts.
      if (!(gain <= bound)) {
        throw new Error('Internal error: a candidate gained more than its bound');
      }
      if (gain === bound) {
        best = i;
        bestGain = gain;
        break;
      }
      const lowered = (ceiling - gain) * count + i;
      heap.replaceTop(lowered);
      if (lowered < exact) {
        exact = lowered;
      }
      if (clock.active && work >= nextLook) {
        nextLook = work + CLOCK_INTERVAL;
        if (clock.expired()) {
          return { picks, stopReason: 'time-limit', work };
        }
        clock.report({
          phase: 'search',
          cases: picks.length,
          covered: covered.covered,
          total: universe.interactions,
          work,
        });
      }
    }
    if (bestGain === 0) {
      throw new Error(
        'Internal error: valid interactions remain but no candidate covers any of them',
      );
    }
    heap.pop();
    store.read(best, x);
    missing.cover();
    if (covered.add(x) !== bestGain) {
      throw new Error('Internal error: the search and the coverage disagree about a gain');
    }
    picks.push({ indices: Array.from(x), gain: bestGain, projected: covered.metric() });
  }
}

function casesByConfiguration(cases: readonly TestCase[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const testCase of cases) {
    const key = testCase.indices.join(',');
    const ids = map.get(key);
    if (ids === undefined) {
      map.set(key, [testCase.id]);
    } else {
      ids.push(testCase.id);
    }
  }
  for (const ids of map.values()) {
    ids.sort(compareCodeUnits);
  }
  return map;
}

interface RuntimeBasis {
  readonly runId: string;
  /** Cases that count toward the chosen basis. */
  readonly counted: readonly TestCase[];
  /** Final outcome of each registered case. */
  readonly outcomes: ReadonlyMap<string, string>;
}

/**
 * The cases a complete run observed or passed. An incomplete run is
 * refused: suggestions from partial evidence would look authoritative.
 */
function runtimeBasis(
  basis: 'observed' | 'passed',
  input: unknown,
  hashes: { readonly modelHash: string; readonly matrixHash: string },
  cases: readonly TestCase[],
): RuntimeBasis {
  const evidence = validateEvidence(input, { ...hashes, cases });
  const complete =
    evidence.infrastructureErrors.length === 0 &&
    evidence.tests.every((test) => test.outcome !== 'missing');
  if (!complete) {
    throw new NwiseKitError('RUNTIME_INCOMPLETE', `Run ${evidence.runId} is incomplete`, [
      {
        code: 'RUNTIME_INCOMPLETE',
        severity: 'error',
        message: 'Suggestions need the evidence of a complete run',
        hint: 'Fix the run and test again, or use the declared basis.',
      },
    ]);
  }
  const byId = new Map(cases.map((c) => [c.id, c]));
  const counted: TestCase[] = [];
  const outcomes = new Map<string, string>();
  for (const test of evidence.tests) {
    outcomes.set(test.caseId, test.outcome);
    const result = contribution(test);
    const testCase = byId.get(test.caseId);
    if (testCase !== undefined && (basis === 'observed' ? result.observed : result.passed)) {
      counted.push(testCase);
    }
  }
  return { runId: evidence.runId, counted, outcomes };
}
