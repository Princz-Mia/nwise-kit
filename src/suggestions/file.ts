import { parseThreshold } from '../coverage/threshold.js';
import { NwiseKitError } from '../errors.js';
import { toJsonText } from '../memory.js';
import { checkObject, Issues, isRecord } from '../model/shape.js';
import type { CaseInput, MatrixInput } from '../model/cases.js';
import type { Recommendation, SuggestionResult } from './greedy.js';
import { ALGORITHM } from './greedy.js';

export const SUGGESTIONS_SCHEMA_VERSION = 1;

/** A suggestions file: the search result with its contract version and producer. */
export type SuggestionsFile = {
  readonly schemaVersion: typeof SUGGESTIONS_SCHEMA_VERSION;
  readonly toolVersion: string;
  readonly kind: 'suggestions';
} & SuggestionResult;

export function createSuggestionsFile(
  result: SuggestionResult,
  toolVersion: string,
): SuggestionsFile {
  return {
    schemaVersion: SUGGESTIONS_SCHEMA_VERSION,
    toolVersion,
    kind: 'suggestions',
    ...result,
  };
}

/**
 * Serialises a suggestions file as indented JSON with a trailing newline.
 * A file too long for one text is an error, not a file cut short.
 */
export function formatSuggestions(file: SuggestionsFile): string {
  return toJsonText(file, 'The suggestions file', 'Lower the strength or shorten names.');
}

const FILE_KEYS = [
  'schemaVersion',
  'toolVersion',
  'kind',
  'algorithm',
  'basis',
  'runId',
  'modelId',
  'strength',
  'modelHash',
  'matrixHash',
  'target',
  'maxNewCases',
  'baseline',
  'recommendations',
  'projected',
  'targetReached',
  'suggestionComplete',
  'stopReason',
  'remaining',
  'work',
  'diagnostics',
  'limits',
  'durationMs',
] as const;

function isCount(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function isMetric(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const { covered, total, percentage } = value;
  return (
    isCount(covered, 0) &&
    isCount(total, 1) &&
    covered <= total &&
    typeof percentage === 'number' &&
    Number.isFinite(percentage)
  );
}

function isDomainValue(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isRecommendation(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value['kind'] === 'add-case' || value['kind'] === 'rerun-existing') &&
    isRecord(value['values']) &&
    Object.values(value['values']).every(isDomainValue) &&
    Array.isArray(value['matchedCaseIds']) &&
    value['matchedCaseIds'].every((id: unknown) => typeof id === 'string') &&
    isCount(value['gain'], 1) &&
    isMetric(value['projected'])
  );
}

const BASES: readonly unknown[] = ['declared', 'observed', 'passed'];
const STOP_REASONS: readonly unknown[] = [
  'target-reached',
  'case-budget',
  'work-budget',
  'time-limit',
];

function isTarget(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    parseThreshold(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads a suggestions file for display. Every field that is shown is
 * checked, and the file must belong to the expected matrix and come from
 * this version of the search. Recommendations are projections, so nothing
 * is recomputed.
 */
export function readSuggestionsFile(input: unknown, matrixHash: string): SuggestionsFile {
  const issues = new Issues();
  if (checkObject(issues, input, '', 'The suggestions file', FILE_KEYS)) {
    if (input['schemaVersion'] !== SUGGESTIONS_SCHEMA_VERSION || input['kind'] !== 'suggestions') {
      issues.error(
        'UNSUPPORTED_SCHEMA_VERSION',
        '/schemaVersion',
        'Expected a suggestions file with schemaVersion 1',
      );
    }
    if (input['matrixHash'] !== matrixHash) {
      issues.error(
        'MATRIX_HASH_MISMATCH',
        '/matrixHash',
        'The suggestions were made for a different matrix',
      );
    }
    const invalid = (path: string, message: string): void => {
      issues.error('INVALID_TYPE', path, message);
    };
    // Work figures and budget stops mean something else under another search.
    if (input['algorithm'] !== ALGORITHM) {
      invalid(
        '/algorithm',
        'The suggestions were made by a different version of the search; regenerate them',
      );
    }
    if (!BASES.includes(input['basis'])) {
      invalid('/basis', 'basis must be declared, observed or passed');
    }
    if (!STOP_REASONS.includes(input['stopReason'])) {
      invalid(
        '/stopReason',
        'stopReason must be target-reached, case-budget, work-budget or time-limit',
      );
    }
    if (!isTarget(input['target'])) {
      invalid('/target', 'target must be a percentage such as "100" or "99.5"');
    }
    if (typeof input['targetReached'] !== 'boolean') {
      invalid('/targetReached', 'targetReached must be true or false');
    }
    const recommendations = input['recommendations'];
    if (!Array.isArray(recommendations)) {
      invalid('/recommendations', 'recommendations must be an array');
    } else {
      recommendations.forEach((recommendation: unknown, i) => {
        if (!isRecommendation(recommendation)) {
          invalid(`/recommendations/${String(i)}`, 'This recommendation is malformed');
        }
      });
    }
    if (!isMetric(input['baseline'])) {
      invalid('/baseline', 'baseline must be a coverage metric');
    }
    if (!isMetric(input['projected'])) {
      invalid('/projected', 'projected must be a coverage metric');
    }
  }
  if (issues.count > 0) {
    throw new NwiseKitError('INVALID_REPORT', 'Invalid suggestions file', issues.diagnostics);
  }
  return input as SuggestionsFile;
}

/**
 * The existing cases followed by every `add-case` recommendation, as a
 * matrix ready to save. New rows get ids `suggested-001`, `suggested-002`
 * and so on, skipping ids already in use. `rerun-existing`
 * recommendations are already in the matrix and add nothing.
 */
export function matrixWithSuggestions(
  modelId: string,
  cases: readonly CaseInput[],
  recommendations: readonly Recommendation[],
): MatrixInput {
  const taken = new Set(cases.map((c) => c.id));
  const added: CaseInput[] = [];
  let counter = 0;
  for (const recommendation of recommendations) {
    if (recommendation.kind !== 'add-case') {
      continue;
    }
    let id: string;
    do {
      counter++;
      id = `suggested-${String(counter).padStart(3, '0')}`;
    } while (taken.has(id));
    taken.add(id);
    added.push({ id, values: recommendation.values });
  }
  return { schemaVersion: 1, modelId, cases: [...cases, ...added] };
}
