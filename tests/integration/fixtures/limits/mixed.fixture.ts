import { createMatrixSuite } from '../../../../src/vitest/index.js';

/** Over the default limit on parameters, and not a valid model at any limit: it has a key no model has. */
const names = Array.from({ length: 66 }, (_, i) => `p${String(i).padStart(2, '0')}`);

const suite = createMatrixSuite({
  model: {
    schemaVersion: 1,
    id: 'mixed',
    strength: 2,
    extra: true,
    parameters: Object.fromEntries(names.map((name) => [name, [0]])),
  },
  cases: [{ id: 'zeros', values: Object.fromEntries(names.map((name) => [name, 0])) }],
});

suite.test('zeros', ({ cover }) => {
  cover();
});
