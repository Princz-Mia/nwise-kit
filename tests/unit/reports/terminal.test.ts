import { describe, expect, test } from 'vitest';
import { createStaticReport } from '../../../src/reports/report.js';
import {
  formatElapsed,
  formatGatePercentage,
  neutralize,
  renderDiagnostic,
  renderProgress,
  renderSummary,
  renderVerdict,
} from '../../../src/reports/terminal.js';
import { golden, goldenRows } from '../../fixtures/models.js';

const report = createStaticReport({
  model: golden,
  matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000', '111') },
  toolVersion: '1.2.3',
});

describe('neutralize', () => {
  test('escapes terminal control and bidi characters', () => {
    expect(neutralize('a\u001b[31mb\nc\u0007\u009b\u202ed')).toBe(
      'a\\u{1b}[31mb\\u{a}c\\u{7}\\u{9b}\\u{202e}d',
    );
  });

  test('leaves ordinary text, accents and emoji alone', () => {
    expect(neutralize('Zoë </script> 😀')).toBe('Zoë </script> 😀');
  });
});

describe('renderSummary', () => {
  const text = renderSummary(report);

  test('shows identity, integrity, counts and unavailable metrics as N/A', () => {
    expect(text).toContain('Model golden, strength 2');
    expect(text).toContain(`Matrix: 2 cases, hash ${report.matrixHash.slice(0, 12)}`);
    expect(text).toContain('Analysis: complete; 6 of 8 configurations valid, 11 valid pairs');
    expect(text).toContain('  declared  6/11 (54.55%)');
    expect(text).toContain('  observed  N/A');
    expect(text).toContain('  passed    N/A');
    expect(text).toContain('By strength: 1-way 6/6 (100.00%), 2-way 6/11 (54.55%)');
  });

  test('lists missing interactions and says when the list is cut short', () => {
    expect(text).toContain('Missing pairs (5):\n  A=0, B=1\n  A=0, C=1\n');
    const short = renderSummary(report, 2);
    expect(short).toContain('  ... and 3 more; write a JSON report to see all');
    expect(short).not.toContain('B=0, C=1');
  });

  test('says when nothing is missing', () => {
    const full = createStaticReport({
      model: golden,
      matrix: {
        schemaVersion: 1,
        modelId: 'golden',
        cases: goldenRows('000', '001', '010', '011', '110', '111'),
      },
      toolVersion: '1.2.3',
    });
    expect(renderSummary(full)).toContain('No valid pairs are missing.');
  });

  test('calls strength-one interactions values', () => {
    const eachChoice = createStaticReport({
      model: { ...golden, strength: 1 },
      matrix: { schemaVersion: 1, modelId: 'golden', cases: goldenRows('000') },
      toolVersion: '1.2.3',
    });
    const output = renderSummary(eachChoice);
    expect(output).toContain('6 valid values');
    expect(output).toContain('By strength: 1-way 3/6 (50.00%)');
  });

  test('names interactions above three-way by their strength', () => {
    const parameters = Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [n, [0, 1]]));
    const fourWay = createStaticReport({
      model: { schemaVersion: 1, id: 'four', strength: 4, parameters },
      matrix: { schemaVersion: 1, modelId: 'four', cases: [] },
      toolVersion: '1.2.3',
    });
    const output = renderSummary(fourWay);
    expect(output).toContain('16 valid 4-way interactions');
    expect(output).toContain('Missing 4-way interactions (16):');
    expect(output).toContain('4-way 0/16 (0.00%)');
  });

  test('prints hostile values as data', () => {
    const model = {
      schemaVersion: 1,
      id: 'm\u001b[2J',
      strength: 2,
      parameters: { 'p\u202e': ['\u001b]0;x\u0007', 'ok'], q: [true, false] },
    };
    const hostile = createStaticReport({
      model,
      matrix: { schemaVersion: 1, modelId: model.id, cases: [] },
      toolVersion: '1.2.3',
    });
    const output = renderSummary(hostile);
    const unsafe = ['\u001b', '\u0007', '\u202e'];
    expect(Array.from(output).filter((ch) => unsafe.includes(ch))).toEqual([]);
    expect(output).toContain('Model m\\u{1b}[2J');
    expect(output).toContain('p\\u{202e}=\\u{1b}]0;x\\u{7}');
  });
});

describe('renderDiagnostic', () => {
  test('shows severity, code, path, message and hint', () => {
    expect(
      renderDiagnostic({
        code: 'EMPTY_DOMAIN',
        severity: 'error',
        message: 'A domain needs at least one value',
        path: '/parameters/A',
        hint: 'Add a value.',
      }),
    ).toBe(
      '  error EMPTY_DOMAIN: /parameters/A: A domain needs at least one value\n    hint: Add a value.\n',
    );
  });
});

describe('renderVerdict', () => {
  test('truncates rather than rounds, so a failure never prints as the threshold', () => {
    expect(formatGatePercentage(94_999, 100_000)).toBe('94.999%');
    expect(formatGatePercentage(6, 11)).toBe('54.545%');
    expect(formatGatePercentage(11, 11)).toBe('100.000%');
    expect(
      renderVerdict({
        passed: false,
        metric: 'declared',
        covered: 94_999,
        total: 100_000,
        percentage: 94.999,
        threshold: '95',
        thresholdThousandths: 95_000,
      }),
    ).toBe('FAIL: declared coverage 94999/100000 (94.999%) is below the 95% threshold\n');
  });
});

describe('renderProgress', () => {
  test('gives the time in the two largest units that fit', () => {
    expect(formatElapsed(0)).toBe('0 s');
    expect(formatElapsed(12_999)).toBe('12 s');
    expect(formatElapsed(59_999)).toBe('59 s');
    expect(formatElapsed(185_000)).toBe('3 min 05 s');
    expect(formatElapsed(3_599_999)).toBe('59 min 59 s');
    expect(formatElapsed(3_720_000)).toBe('1 h 02 min');
    expect(formatElapsed(90_000_000)).toBe('25 h 00 min');
  });

  test('says how much of the model is enumerated, in whole percent that never run ahead', () => {
    const step = {
      phase: 'enumeration',
      total: 43_046_721,
      valid: 16_384,
      elapsedMs: 12_000,
    } as const;
    expect(renderProgress({ ...step, visited: 18_600_000 }, 'pairs')).toBe(
      'nwise-kit: 12 s, enumerating 43% of 43046721 configurations, 16384 valid',
    );
    expect(renderProgress({ ...step, visited: 43_046_720 }, 'pairs')).toBe(
      'nwise-kit: 12 s, enumerating 99% of 43046721 configurations, 16384 valid',
    );
  });

  test('says how many rows are measured, and at which strength', () => {
    const step = { phase: 'coverage', rows: 1200, total: 20_000, elapsedMs: 14_000 } as const;
    expect(renderProgress({ ...step, strength: 1 }, 'triples')).toBe(
      'nwise-kit: 14 s, measuring 1-way coverage, 1200 of 20000 rows',
    );
    expect(renderProgress({ ...step, strength: 3 }, 'triples')).toBe(
      'nwise-kit: 14 s, measuring 3-way coverage, 1200 of 20000 rows',
    );
  });

  test('says how many cases a search has chosen and what they cover, in the unit given', () => {
    const step = { phase: 'search', covered: 301, total: 312, work: 5, elapsedMs: 21_000 } as const;
    expect(renderProgress({ ...step, cases: 14 }, 'pairs')).toBe(
      'nwise-kit: 21 s, 14 cases chosen, 301 of 312 pairs covered',
    );
    expect(renderProgress({ ...step, cases: 1 }, 'triples')).toBe(
      'nwise-kit: 21 s, 1 case chosen, 301 of 312 triples covered',
    );
  });
});
