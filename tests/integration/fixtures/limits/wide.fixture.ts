import { createMatrixSuite } from '../../../../src/vitest/index.js';

/** Twenty-two parameters, two more than the default limit allows. */
const names = Array.from({ length: 22 }, (_, i) => `p${String(i).padStart(2, '0')}`);
const values = (value: number): Record<string, number> =>
  Object.fromEntries(names.map((name) => [name, name === 'p00' ? value : 0]));

const suite = createMatrixSuite({
  model: {
    schemaVersion: 1,
    id: 'wide',
    strength: 2,
    parameters: Object.fromEntries(names.map((name) => [name, name === 'p00' ? [0, 1] : [0]])),
  },
  cases: [
    { id: 'off', values: values(0) },
    { id: 'on', values: values(1) },
  ],
});

suite.test('off', ({ cover }) => {
  cover();
});
suite.test('on', ({ cover }) => {
  cover();
});
