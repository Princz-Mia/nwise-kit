import { readdirSync, readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, test, vi } from 'vitest';
import { prepareInputs } from '../../../src/coverage/inputs.js';
import { parseJson } from '../../../src/model/json.js';
import { renderGeneration, renderSuggestions } from '../../../src/reports/terminal.js';
import {
  createSuggestionsFile,
  formatSuggestions,
  readSuggestionsFile,
} from '../../../src/suggestions/file.js';
import { suggestCases, suggestForInputs } from '../../../src/suggestions/greedy.js';
import { golden, goldenRows } from '../../fixtures/models.js';
import { failIndentedJson } from '../../support/json.js';

function read(path: string): unknown {
  return parseJson(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'));
}

const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true });
const schema = ajv.compile(read('schemas/suggestions.schema.json') as object);

describe('suggestions file', () => {
  test('adds the contract version, producer and kind to the result', () => {
    const result = suggestCases({ model: golden, cases: goldenRows('000', '111') });
    const file = createSuggestionsFile(result, '1.2.3');
    expect(file).toMatchObject({ schemaVersion: 1, toolVersion: '1.2.3', kind: 'suggestions' });
    expect(file.recommendations).toEqual(result.recommendations);
    expect(formatSuggestions(file).endsWith('}\n')).toBe(true);
  });

  test('reports a file too long for one text as an error with a hint', () => {
    const result = suggestCases({ model: golden, cases: goldenRows('000', '111') });
    const file = createSuggestionsFile(result, '1.2.3');
    failIndentedJson();
    let thrown: unknown;
    try {
      formatSuggestions(file);
    } catch (error) {
      thrown = error;
    }
    vi.restoreAllMocks();
    expect(thrown).toMatchObject({
      code: 'ANALYSIS_INCOMPLETE',
      message: 'The suggestions file is too large to write as one JSON file',
      diagnostics: [
        {
          code: 'OUTPUT_TOO_LARGE',
          hint: 'No limit changes this (the ceiling is about 512 MB of text). Lower the strength or shorten names.',
        },
      ],
    });
  });

  test('writes no time or work limit and no work budget as null, which the schema accepts', () => {
    const result = suggestCases({
      model: golden,
      cases: goldenRows('000', '111'),
      limits: { analysisTimeMs: null, suggestionWork: null },
    });
    expect(result.work.budget).toBeNull();
    const written = JSON.parse(formatSuggestions(createSuggestionsFile(result, '1.2.3'))) as {
      work: { used: number; budget: unknown };
      limits: Record<string, unknown>;
    };
    expect(written.work).toEqual({ used: 23, budget: null });
    expect(written.limits).toMatchObject({ analysisTimeMs: null, suggestionWork: null });
    expect(schema(written)).toBe(true);
    expect(schema({ ...written, work: { used: 23, budget: 0 } })).toBe(false);
    expect(schema({ ...written, limits: { ...written.limits, maxParameters: null } })).toBe(false);
  });

  test('records a search that stopped at the time limit, and says so in the summaries', () => {
    let time = 0;
    const inputs = prepareInputs(golden, goldenRows('000', '111'), { analysisTimeMs: 3 });
    const result = suggestForInputs(inputs, {}, { now: () => time++ });
    expect(result.stopReason).toBe('time-limit');
    const file = createSuggestionsFile(result, '1.2.3');
    const written: unknown = JSON.parse(formatSuggestions(file));
    expect(schema(written)).toBe(true);
    expect(readSuggestionsFile(written, file.matrixHash)).toEqual(file);
    expect(renderSuggestions(result)).toContain(
      'Stopped because the analysisTimeMs limit passed before the target.',
    );
    expect(renderGeneration(result, 2)).toContain(
      'Target not reached: the analysisTimeMs limit passed before the target. Still missing: 1',
    );
  });

  test.each(
    readdirSync(new URL('../../../examples/', import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readdirSync(new URL(`../../../examples/${entry.name}/`, import.meta.url))
          .filter((name) => name.startsWith('cases'))
          .map((name) => [entry.name, name]),
      ),
  )('is schema-valid for %s/%s, including partial results', (dir, name) => {
    const model = read(`examples/${dir}/model.json`);
    const cases = (read(`examples/${dir}/${name}`) as { cases: unknown }).cases;
    for (const maxNewCases of [1, 20]) {
      const file = createSuggestionsFile(suggestCases({ model, cases, maxNewCases }), '0.0.0');
      expect(schema(JSON.parse(formatSuggestions(file)))).toBe(true);
    }
  });
});
