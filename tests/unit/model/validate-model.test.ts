import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { NwiseKitError } from '../../../src/errors.js';
import { DEEPEST_CONSTRAINT, DEFAULT_LIMITS, resolveLimits } from '../../../src/model/limits.js';
import { parseJson } from '../../../src/model/json.js';
import { validateModel } from '../../../src/model/validate-model.js';
import { asInput, modelArb } from '../../support/arbitraries.js';

const checkout = {
  schemaVersion: 1,
  id: 'checkout-access',
  strength: 2,
  parameters: {
    role: ['guest', 'member', 'admin'],
    plan: ['free', 'premium'],
    newCheckout: [false, true],
    region: ['EU', 'US'],
  },
  constraints: [
    {
      id: 'guest-has-free-plan',
      rule: { implies: [{ eq: ['role', 'guest'] }, { eq: ['plan', 'free'] }] },
    },
  ],
};

function withChanges(changes: Record<string, unknown>): Record<string, unknown> {
  return { ...checkout, ...changes };
}

/** `count` two-valued parameters named p0, p1 and so on. */
function many(count: number): Record<string, number[]> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${String(i)}`, [0, 1]]));
}

/** `leaf` under as many "not" as make an expression `depth` levels deep. */
function nested(depth: number, leaf: unknown): unknown {
  let rule = leaf;
  for (let level = 1; level < depth; level++) {
    rule = { not: rule };
  }
  return rule;
}

function rejection(input: unknown, limits = DEFAULT_LIMITS): NwiseKitError {
  try {
    validateModel(input, limits);
  } catch (error) {
    if (error instanceof NwiseKitError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected validateModel to throw');
}

function issues(input: unknown, limits = DEFAULT_LIMITS): [string, string | undefined][] {
  return rejection(input, limits).diagnostics.map((d) => [d.code, d.path]);
}

describe('validateModel', () => {
  test('returns parameters in UTF-16 code unit order with declared domain order', () => {
    const model = validateModel(checkout);
    expect(model.parameters.map((p) => p.name)).toEqual(['newCheckout', 'plan', 'region', 'role']);
    expect(model.parameters[3]?.values).toEqual(['guest', 'member', 'admin']);
    expect(model.parameterIndex.get('role')).toBe(3);
    expect(model.constraints).toEqual(checkout.constraints);
  });

  test('sorts names by code unit, not by locale', () => {
    const model = validateModel(
      withChanges({ parameters: { b: [1], B: [1], a: [1], é: [1] }, constraints: [] }),
    );
    expect(model.parameters.map((p) => p.name)).toEqual(['B', 'a', 'b', 'é']);
  });

  test('treats missing constraints as an empty list', () => {
    const { constraints: _omitted, ...rest } = checkout;
    expect(validateModel(rest).constraints).toEqual([]);
  });

  test('normalises -0 in domains and constraints', () => {
    const model = validateModel(
      parseJson(
        '{"schemaVersion":1,"id":"m","strength":2,"parameters":{"a":[-0,1],"b":[1]},' +
          '"constraints":[{"id":"c","rule":{"eq":["a",-0]}}]}',
      ),
    );
    expect(Object.is(model.parameters[0]?.values[0], 0)).toBe(true);
    expect(model.constraints[0]?.rule).toEqual({ eq: ['a', 0] });
  });

  test('rejects an unsupported schema version on its own', () => {
    const error = rejection(withChanges({ schemaVersion: 2 }));
    expect(error.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });

  test('rejects unknown and missing keys', () => {
    const { id: _id, ...noId } = checkout;
    expect(issues({ ...noId, strenght: 2 })).toEqual([
      ['UNKNOWN_KEY', '/strenght'],
      ['MISSING_KEY', ''],
    ]);
  });

  test.each([
    [{ a: [], b: [1] }, 'EMPTY_DOMAIN', '/parameters/a'],
    [{ a: [1, 2, 1], b: [1] }, 'DUPLICATE_VALUE', '/parameters/a/2'],
    [{ a: [0, -0], b: [1] }, 'DUPLICATE_VALUE', '/parameters/a/1'],
    [{ a: [1, '1'], b: [1] }, 'MIXED_DOMAIN_TYPES', '/parameters/a/1'],
    [{ a: [null], b: [1] }, 'INVALID_VALUE', '/parameters/a/0'],
    [{ a: [[1]], b: [1] }, 'INVALID_VALUE', '/parameters/a/0'],
    [{ a: [{}], b: [1] }, 'INVALID_VALUE', '/parameters/a/0'],
    [{ a: [Infinity], b: [1] }, 'INVALID_VALUE', '/parameters/a/0'],
    [{ a: [2 ** 53], b: [1] }, 'UNSAFE_INTEGER', '/parameters/a/0'],
    [{ a: ['\uD800'], b: [1] }, 'INVALID_VALUE', '/parameters/a/0'],
    [{ a: 'x', b: [1] }, 'INVALID_TYPE', '/parameters/a'],
    [{ '': [1], b: [1] }, 'INVALID_IDENTIFIER', '/parameters/'],
  ])('rejects domain %j', (parameters, code, path) => {
    expect(issues(withChanges({ parameters, constraints: [] }))).toEqual([[code, path]]);
  });

  test('accepts non-integer numbers and booleans', () => {
    const model = validateModel(
      withChanges({ parameters: { a: [0.1, 0.2], b: [true, false] }, constraints: [] }),
    );
    expect(model.parameters[0]?.values).toEqual([0.1, 0.2]);
  });

  test.each([
    [0, 'UNSUPPORTED_STRENGTH'],
    [-2, 'UNSUPPORTED_STRENGTH'],
    [2.5, 'UNSUPPORTED_STRENGTH'],
    ['2', 'UNSUPPORTED_STRENGTH'],
    [5, 'STRENGTH_EXCEEDS_PARAMETERS'],
  ])('rejects strength %j', (strength, code) => {
    expect(issues(withChanges({ strength }))).toEqual([[code, '/strength']]);
  });

  test('accepts every strength from 1 to the number of parameters', () => {
    for (const strength of [1, 2, 3, 4]) {
      expect(validateModel(withChanges({ strength })).strength).toBe(strength);
    }
  });

  test('rejects a strength above the parameter count', () => {
    expect(
      issues(withChanges({ strength: 3, parameters: { a: [1], b: [1] }, constraints: [] })),
    ).toEqual([['STRENGTH_EXCEEDS_PARAMETERS', '/strength']]);
  });

  test('refuses more parameters than the limit allows as over a limit, not as invalid', () => {
    const parameters = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`p${String(i)}`, [0, 1]]),
    );
    const error = rejection(withChanges({ parameters, constraints: [] }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.message).toBe('The model is larger than the limits allow');
    expect(error.diagnostics).toEqual([
      {
        code: 'TOO_MANY_PARAMETERS',
        severity: 'error',
        message: 'The model has 65 parameters; the limit is 64',
        path: '/parameters',
        hint: 'Raise maxParameters to at least 65, or remove parameters.',
        limit: { name: 'maxParameters', needed: 65 },
      },
    ]);
    expect(
      validateModel(
        withChanges({ parameters, constraints: [] }),
        resolveLimits({ maxParameters: 65 }),
      ).parameters,
    ).toHaveLength(65);
  });

  test('stays invalid when a model over a limit has another error as well', () => {
    const limits = resolveLimits({ maxParameters: 3 });
    const error = rejection(withChanges({ strength: 0 }), limits);
    expect(error.code).toBe('INVALID_MODEL');
    expect(error.message).toBe('The model has 2 errors');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      ['TOO_MANY_PARAMETERS', '/parameters', { name: 'maxParameters', needed: 4 }],
      ['UNSUPPORTED_STRENGTH', '/strength', undefined],
    ]);
  });

  test.each([
    [{ parameters: { ...many(65), p65: [] } }, 'EMPTY_DOMAIN', '/parameters/p65'],
    [{ parameters: many(65), strength: 70 }, 'STRENGTH_EXCEEDS_PARAMETERS', '/strength'],
    [
      { parameters: many(65), constraints: [{ id: 'c', rule: { eq: ['nope', 0] } }] },
      'UNKNOWN_PARAMETER',
      '/constraints/0/rule/eq/0',
    ],
  ])('checks the whole of a model with too many parameters: %#', (changes, code, path) => {
    const error = rejection(withChanges({ constraints: [], ...changes }));
    expect(error.code).toBe('INVALID_MODEL');
    expect(error.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['TOO_MANY_PARAMETERS', '/parameters'],
      [code, path],
    ]);
  });

  test('lists every limit a model passes in one error once the rest of it is sound', () => {
    const model = withChanges({
      parameters: many(65),
      constraints: [
        { id: 'deep', rule: nested(40, { eq: ['p0', 0] }) },
        { id: 'wide', rule: { or: Array.from({ length: 9 }, () => ({ eq: ['p1', 1] })) } },
      ],
    });
    const limits = resolveLimits({ maxConstraintNodes: 49 });
    const error = rejection(model, limits);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['TOO_MANY_PARAMETERS', { name: 'maxParameters', needed: 65 }],
      ['CONSTRAINT_TOO_DEEP', { name: 'maxConstraintDepth', needed: 40 }],
      ['TOO_MANY_CONSTRAINT_NODES', { name: 'maxConstraintNodes', needed: 50 }],
    ]);
    const needed = { maxParameters: 65, maxConstraintDepth: 40, maxConstraintNodes: 50 };
    expect(validateModel(model, resolveLimits(needed)).constraints).toHaveLength(2);
    for (const name of ['maxParameters', 'maxConstraintDepth', 'maxConstraintNodes'] as const) {
      const short = rejection(model, resolveLimits({ ...needed, [name]: needed[name] - 1 }));
      expect(short.diagnostics.map((d) => d.limit)).toEqual([{ name, needed: needed[name] }]);
    }
  });

  test.each([
    [{ eq: ['tier', 'gold'] }, 'UNKNOWN_PARAMETER', '/constraints/0/rule/eq/0'],
    [{ eq: ['role', 'owner'] }, 'VALUE_NOT_IN_DOMAIN', '/constraints/0/rule/eq/1'],
    [{ eq: ['newCheckout', 'true'] }, 'VALUE_NOT_IN_DOMAIN', '/constraints/0/rule/eq/1'],
    [{ eq: ['role'] }, 'INVALID_ARITY', '/constraints/0/rule/eq'],
    [{ eq: [1, 'guest'] }, 'INVALID_TYPE', '/constraints/0/rule/eq/0'],
    [{ and: [{ eq: ['role', 'guest'] }] }, 'INVALID_ARITY', '/constraints/0/rule/and'],
    [{ or: [] }, 'INVALID_ARITY', '/constraints/0/rule/or'],
    [{ implies: [{ eq: ['role', 'guest'] }] }, 'INVALID_ARITY', '/constraints/0/rule/implies'],
    [{ not: { xor: [] } }, 'INVALID_EXPRESSION', '/constraints/0/rule/not'],
    [
      { eq: ['role', 'guest'], not: { eq: ['role', 'guest'] } },
      'INVALID_EXPRESSION',
      '/constraints/0/rule',
    ],
    [{}, 'INVALID_EXPRESSION', '/constraints/0/rule'],
    ['role=guest', 'INVALID_EXPRESSION', '/constraints/0/rule'],
  ])('rejects rule %j', (rule, code, path) => {
    expect(issues(withChanges({ constraints: [{ id: 'c', rule }] }))).toEqual([[code, path]]);
  });

  test('reports every invalid operand, not only the first', () => {
    const rule = { or: [{ eq: ['tier', 1] }, { eq: ['role', 'owner'] }] };
    expect(issues(withChanges({ constraints: [{ id: 'c', rule }] }))).toEqual([
      ['UNKNOWN_PARAMETER', '/constraints/0/rule/or/0/eq/0'],
      ['VALUE_NOT_IN_DOMAIN', '/constraints/0/rule/or/1/eq/1'],
    ]);
  });

  test('rejects duplicate constraint ids and unknown constraint keys', () => {
    const rule = { eq: ['role', 'guest'] };
    expect(
      issues(
        withChanges({
          constraints: [
            { id: 'c', rule },
            { id: 'c', rule, note: 'x' },
          ],
        }),
      ),
    ).toEqual([
      ['UNKNOWN_KEY', '/constraints/1/note'],
      ['DUPLICATE_CONSTRAINT_ID', '/constraints/1/id'],
    ]);
  });

  test('refuses a constraint nested deeper than the limit, with the depth that is enough', () => {
    const guest = { eq: ['role', 'guest'] };
    const deepest = withChanges({ constraints: [{ id: 'c', rule: nested(32, guest) }] });
    expect(() => validateModel(deepest)).not.toThrow();
    const tooDeep = withChanges({ constraints: [{ id: 'c', rule: nested(34, guest) }] });
    const error = rejection(tooDeep);
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics).toEqual([
      {
        code: 'CONSTRAINT_TOO_DEEP',
        severity: 'error',
        message: 'The constraint is nested 34 levels deep; the limit is 32',
        // The first expression past the limit, 32 levels in.
        path: `/constraints/0/rule${'/not'.repeat(32)}`,
        hint: 'Raise maxConstraintDepth to at least 34. Nested "and" or "or" expressions can be flattened: each takes any number of operands.',
        limit: { name: 'maxConstraintDepth', needed: 34 },
      },
    ]);
    const closer = rejection(tooDeep, resolveLimits({ maxConstraintDepth: 33 }));
    expect(closer.diagnostics.map((d) => [d.message, d.limit])).toEqual([
      [
        'The constraint is nested 34 levels deep; the limit is 33',
        { name: 'maxConstraintDepth', needed: 34 },
      ],
    ]);
    expect(() => validateModel(tooDeep, resolveLimits({ maxConstraintDepth: 34 }))).not.toThrow();
  });

  test('reports a constraint that is too deep once, at its deepest, and each one for itself', () => {
    const guest = { eq: ['role', 'guest'] };
    // Operands sit one level below the "or", so these reach 36, 40 and 38 levels.
    const fan = { or: [nested(35, guest), nested(39, guest), nested(37, guest)] };
    const constraints = [
      { id: 'fan', rule: fan },
      { id: 'flat', rule: guest },
      { id: 'chain', rule: nested(33, guest) },
    ];
    const error = rejection(withChanges({ constraints }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics.map((d) => [d.code, d.path, d.limit])).toEqual([
      [
        'CONSTRAINT_TOO_DEEP',
        `/constraints/0/rule/or/0${'/not'.repeat(31)}`,
        { name: 'maxConstraintDepth', needed: 40 },
      ],
      [
        'CONSTRAINT_TOO_DEEP',
        `/constraints/2/rule${'/not'.repeat(32)}`,
        { name: 'maxConstraintDepth', needed: 33 },
      ],
    ]);
    expect(() =>
      validateModel(withChanges({ constraints }), resolveLimits({ maxConstraintDepth: 40 })),
    ).not.toThrow();
  });

  test('finds a fault that lies deeper than the limit on nesting', () => {
    const rule = nested(40, { eq: ['nope', 'guest'] });
    const error = rejection(withChanges({ constraints: [{ id: 'c', rule }] }));
    expect(error.code).toBe('INVALID_MODEL');
    expect(error.diagnostics.map((d) => [d.code, d.limit])).toEqual([
      ['UNKNOWN_PARAMETER', undefined],
      ['CONSTRAINT_TOO_DEEP', { name: 'maxConstraintDepth', needed: 40 }],
    ]);
  });

  test.each([DEFAULT_LIMITS.maxConstraintDepth, DEEPEST_CONSTRAINT])(
    'calls a constraint nested deeper than any limit allows invalid, at the limit %i',
    (maxConstraintDepth) => {
      const guest = { eq: ['role', 'guest'] };
      const limits = resolveLimits({ maxConstraintDepth });
      const deepest = withChanges({
        constraints: [{ id: 'c', rule: nested(DEEPEST_CONSTRAINT, guest) }],
      });
      expect(rejection(deepest, resolveLimits({ maxConstraintDepth: 499 })).code).toBe(
        'LIMIT_EXCEEDED',
      );
      expect(() =>
        validateModel(deepest, resolveLimits({ maxConstraintDepth: DEEPEST_CONSTRAINT })),
      ).not.toThrow();
      for (const depth of [DEEPEST_CONSTRAINT + 1, 600]) {
        const error = rejection(
          withChanges({ constraints: [{ id: 'c', rule: nested(depth, guest) }] }),
          limits,
        );
        expect(error.code).toBe('INVALID_MODEL');
        expect(error.diagnostics).toEqual([
          {
            code: 'CONSTRAINT_TOO_DEEP',
            severity: 'error',
            message: 'The constraint is nested more than 500 levels deep',
            path: `/constraints/0/rule${'/not'.repeat(maxConstraintDepth)}`,
            hint: 'No limit allows that: maxConstraintDepth may be at most 500. Nested "and" or "or" expressions can be flattened: each takes any number of operands.',
          },
        ]);
      }
    },
  );

  test('refuses more expressions than the limit, counted across constraints, with their number', () => {
    const rule = { and: [{ eq: ['role', 'guest'] }, { eq: ['plan', 'free'] }] };
    const constraints = [
      { id: 'a', rule },
      { id: 'b', rule },
    ];
    expect(() =>
      validateModel(withChanges({ constraints }), resolveLimits({ maxConstraintNodes: 6 })),
    ).not.toThrow();
    const error = rejection(withChanges({ constraints }), resolveLimits({ maxConstraintNodes: 5 }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.diagnostics).toEqual([
      {
        code: 'TOO_MANY_CONSTRAINT_NODES',
        severity: 'error',
        message: 'The constraints contain 6 expressions in total; the limit is 5',
        path: '/constraints/1/rule/and/1',
        hint: 'Raise maxConstraintNodes to at least 6, or simplify the constraints.',
        limit: { name: 'maxConstraintNodes', needed: 6 },
      },
    ]);
    // Far past the limit the count is still the whole of it: an "or" and its 19,999 operands.
    const wide = { or: Array.from({ length: 19_999 }, () => ({ eq: ['role', 'guest'] })) };
    const broad = withChanges({ constraints: [{ id: 'wide', rule: wide }] });
    expect(rejection(broad).diagnostics.map((d) => [d.path, d.limit])).toEqual([
      ['/constraints/0/rule/or/9999', { name: 'maxConstraintNodes', needed: 20_000 }],
    ]);
    expect(() => validateModel(broad, resolveLimits({ maxConstraintNodes: 20_000 }))).not.toThrow();
  });

  test('gives no number of expressions when a constraint is too deep to count them all', () => {
    const guest = { eq: ['role', 'guest'] };
    const rule = { and: [guest, nested(DEEPEST_CONSTRAINT + 1, guest)] };
    const error = rejection(
      withChanges({ constraints: [{ id: 'c', rule }] }),
      resolveLimits({ maxConstraintNodes: 100 }),
    );
    expect(error.code).toBe('INVALID_MODEL');
    expect(error.diagnostics.map((d) => [d.code, d.message, d.limit])).toEqual([
      ['CONSTRAINT_TOO_DEEP', 'The constraint is nested more than 500 levels deep', undefined],
      [
        'TOO_MANY_CONSTRAINT_NODES',
        'The constraints contain more than 100 expressions in total',
        { name: 'maxConstraintNodes' },
      ],
    ]);
  });

  test('names for each limit a generated model passes exactly the value that is enough', () => {
    const tight = { maxParameters: 1, maxConstraintDepth: 1, maxConstraintNodes: 1 };
    fc.assert(
      fc.property(modelArb, (model) => {
        const input = asInput(model);
        const needed: Record<string, number> = { ...tight };
        try {
          validateModel(input, resolveLimits(tight));
        } catch (error) {
          if (!(error instanceof NwiseKitError)) {
            throw error;
          }
          expect(error.code).toBe('LIMIT_EXCEEDED');
          for (const { limit } of error.diagnostics) {
            const name = limit?.name ?? '';
            needed[name] = Math.max(needed[name] ?? 0, limit?.needed ?? Number.NaN);
          }
        }
        expect(() => validateModel(input, resolveLimits(needed))).not.toThrow();
        for (const name of Object.keys(tight)) {
          if ((needed[name] ?? 0) > 1) {
            const less = { ...needed, [name]: (needed[name] ?? 0) - 1 };
            expect(rejection(input, resolveLimits(less)).code).toBe('LIMIT_EXCEEDED');
          }
        }
      }),
    );
  });

  test('ignores inherited properties', () => {
    const input = Object.create({ constraints: 'inherited' }) as Record<string, unknown>;
    Object.assign(input, { ...checkout, constraints: undefined });
    delete input['constraints'];
    expect(validateModel(input).constraints).toEqual([]);
  });
});
