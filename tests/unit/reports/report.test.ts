import { readdirSync, readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, test, vi } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import { DEFAULT_LIMITS } from '../../../src/model/limits.js';
import { parseJson } from '../../../src/model/json.js';
import { createStaticReport, formatReport } from '../../../src/reports/report.js';
import { golden, goldenRows } from '../../fixtures/models.js';
import { failIndentedJson } from '../../support/json.js';

function read(path: string): unknown {
  return parseJson(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'));
}

const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true });
ajv.addSchema(read('schemas/model.schema.json') as object);
ajv.addSchema(read('schemas/matrix.schema.json') as object);
const reportSchema = ajv.compile(read('schemas/report.schema.json') as object);

const matrix = { schemaVersion: 1, modelId: 'golden', cases: goldenRows('111', '000') };

describe('createStaticReport', () => {
  const report = createStaticReport({ model: golden, matrix, toolVersion: '1.2.3' });

  test('records the contract version, producer and kind', () => {
    expect(report).toMatchObject({
      schemaVersion: 1,
      toolVersion: '1.2.3',
      kind: 'static',
      strength: 2,
      analysisComplete: true,
      runtimeComplete: null,
      runId: null,
      filters: null,
    });
  });

  test('embeds the normalised model and the matrix rows in input order', () => {
    expect(report.model).toEqual(golden);
    expect(report.matrix).toEqual(matrix);
  });

  test('carries exact counts, the profile and missing interactions with indices', () => {
    expect(report.metrics).toEqual({
      declared: { covered: 6, total: 11, percentage: 600 / 11 },
      observed: null,
      passed: null,
    });
    expect(report.profile.map((p) => p.declared.covered)).toEqual([6, 6]);
    expect(report.missing.declared[0]).toEqual({
      parameters: ['A', 'B'],
      indices: [0, 1],
      values: [0, 1],
    });
    expect(report.missing.observed).toBeNull();
    expect(report.limits).toEqual(DEFAULT_LIMITS);
  });

  test('matches the report schema', () => {
    expect(reportSchema(JSON.parse(formatReport(report)))).toBe(true);
  });

  test('writes no time or work limit as null, which the schema accepts and nothing else', () => {
    const unlimited = createStaticReport({
      model: golden,
      matrix,
      limits: { analysisTimeMs: null, suggestionWork: null },
      toolVersion: '1.2.3',
    });
    const text = formatReport(unlimited);
    const written = JSON.parse(text) as { limits: Record<string, unknown> };
    expect(written.limits).toMatchObject({ analysisTimeMs: null, suggestionWork: null });
    expect(reportSchema(written)).toBe(true);
    for (const limits of [
      { ...written.limits, maxInteractions: null },
      { ...written.limits, analysisTimeMs: 0 },
      { ...written.limits, suggestionWork: 1.5 },
      { ...written.limits, maxParameterGroups: undefined },
      { ...written.limits, maxInteractionCells: undefined },
    ]) {
      expect(reportSchema(JSON.parse(JSON.stringify({ ...written, limits })))).toBe(false);
    }
  });

  test.each(
    readdirSync(new URL('../../../examples/', import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readdirSync(new URL(`../../../examples/${entry.name}/`, import.meta.url))
          .filter((name) => name.startsWith('cases'))
          .map((name) => [entry.name, name]),
      ),
  )('produces a schema-valid report for %s/%s', (dir, file) => {
    const built = createStaticReport({
      model: read(`examples/${dir}/model.json`),
      matrix: read(`examples/${dir}/${file}`),
      toolVersion: '0.0.0',
    });
    expect(reportSchema(JSON.parse(formatReport(built)))).toBe(true);
  });

  test('rejects a matrix written for another model', () => {
    expect(() =>
      createStaticReport({
        model: golden,
        matrix: { ...matrix, modelId: 'other' },
        toolVersion: '1.2.3',
      }),
    ).toThrow(NwiseKitError);
  });

  test('formats as indented JSON ending in a newline', () => {
    const text = formatReport(report);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "schemaVersion": 1,');
  });

  test('reports a report too long for one text as an error with a hint', () => {
    failIndentedJson();
    let thrown: unknown;
    try {
      formatReport(report);
    } catch (error) {
      thrown = error;
    }
    vi.restoreAllMocks();
    expect(thrown).toBeInstanceOf(NwiseKitError);
    expect(thrown).toMatchObject({
      code: 'ANALYSIS_INCOMPLETE',
      message: 'The report is too large to write as one JSON file',
      diagnostics: [
        {
          code: 'OUTPUT_TOO_LARGE',
          hint: 'No limit changes this (the ceiling is about 512 MB of text). Add cases, lower the strength or shorten names.',
        },
      ],
    });
  });
});
