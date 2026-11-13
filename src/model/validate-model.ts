import { NwiseKitError } from '../errors.js';
import type { Limits } from './limits.js';
import { DEEPEST_CONSTRAINT, DEFAULT_LIMITS, limitsExceeded } from './limits.js';
import { appendPointer } from './pointer.js';
import {
  checkDomainValue,
  checkIdentifier,
  checkObject,
  describe,
  Issues,
  isRecord,
} from './shape.js';
import type { Constraint, DomainValue, Expression, Model, Parameter, Strength } from './types.js';
import { compareCodeUnits, MIN_STRENGTH } from './types.js';

const OPERATORS = ['eq', 'not', 'and', 'or', 'implies'] as const;
type Operator = (typeof OPERATORS)[number];

type ModelLimits = Pick<Limits, 'maxParameters' | 'maxConstraintDepth' | 'maxConstraintNodes'>;

/**
 * Validates a model as written in JSON and returns it in canonical form.
 * Every problem found is reported in one `INVALID_MODEL` error. A model
 * whose only problems are limits it passes is not invalid: it is refused
 * with `LIMIT_EXCEEDED`, which raising those limits resolves. A limit
 * does not end the checking, so such a model is known to be well formed
 * and each limit is reported with the value it needs.
 */
export function validateModel(input: unknown, limits: ModelLimits = DEFAULT_LIMITS): Model {
  const issues = new Issues();
  if (
    !checkObject(
      issues,
      input,
      '',
      'The model',
      ['schemaVersion', 'id', 'strength', 'parameters'],
      ['constraints'],
    )
  ) {
    throw invalid(issues);
  }
  if (Object.hasOwn(input, 'schemaVersion') && input['schemaVersion'] !== 1) {
    throw new NwiseKitError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported model schemaVersion ${JSON.stringify(input['schemaVersion'])}`,
      [
        {
          code: 'UNSUPPORTED_SCHEMA_VERSION',
          severity: 'error',
          message: 'This version of nwise-kit reads model schemaVersion 1',
          path: '/schemaVersion',
        },
      ],
    );
  }

  // Missing keys are already reported; only present values are checked further.
  const id = input['id'];
  const validId = Object.hasOwn(input, 'id') && checkIdentifier(issues, id, '/id', 'The model id');
  const parameters = Object.hasOwn(input, 'parameters')
    ? checkParameters(issues, input['parameters'], limits)
    : undefined;
  const strength = Object.hasOwn(input, 'strength')
    ? checkStrength(issues, input['strength'], parameters?.length)
    : undefined;
  const constraints =
    parameters === undefined
      ? undefined
      : new ConstraintChecker(issues, parameters, limits).check(
          Object.hasOwn(input, 'constraints') ? input['constraints'] : [],
        );

  if (
    issues.count > 0 ||
    !validId ||
    parameters === undefined ||
    constraints === undefined ||
    strength === undefined
  ) {
    throw invalid(issues);
  }
  return {
    schemaVersion: 1,
    id,
    strength,
    parameters,
    parameterIndex: new Map(parameters.map((p, i) => [p.name, i])),
    constraints,
  };
}

/** The error for the problems found: over the limits when that is all that is wrong. */
function invalid(issues: Issues): NwiseKitError {
  const n = issues.count;
  if (n > 0 && issues.diagnostics.every((d) => d.limit !== undefined)) {
    return limitsExceeded(issues.diagnostics);
  }
  return new NwiseKitError(
    'INVALID_MODEL',
    `The model has ${n} error${n === 1 ? '' : 's'}`,
    issues.diagnostics,
  );
}

function checkStrength(
  issues: Issues,
  value: unknown,
  parameterCount: number | undefined,
): Strength | undefined {
  if (!isStrength(value)) {
    issues.error(
      'UNSUPPORTED_STRENGTH',
      '/strength',
      `Strength must be a whole number of at least ${String(MIN_STRENGTH)}, not ${shown(value)}`,
      'Use 1 for every single value, 2 for pairwise or 3 for three-way coverage, up to the number of parameters.',
    );
    return undefined;
  }
  if (parameterCount !== undefined && value > parameterCount) {
    issues.error(
      'STRENGTH_EXCEEDS_PARAMETERS',
      '/strength',
      `Strength ${value} needs at least ${value} parameters; the model has ${parameterCount}`,
      `Use a strength from ${String(MIN_STRENGTH)} to ${parameterCount}.`,
    );
    return undefined;
  }
  return value;
}

function checkParameters(
  issues: Issues,
  value: unknown,
  limits: ModelLimits,
): Parameter[] | undefined {
  if (!isRecord(value)) {
    issues.error(
      'INVALID_TYPE',
      '/parameters',
      `Parameters must be an object, not ${describe(value)}`,
    );
    return undefined;
  }
  const names = Object.keys(value).sort(compareCodeUnits);
  if (names.length > limits.maxParameters) {
    issues.overLimit(
      'TOO_MANY_PARAMETERS',
      '/parameters',
      `The model has ${names.length} parameters; the limit is ${limits.maxParameters}`,
      `Raise maxParameters to at least ${names.length}, or remove parameters.`,
      { name: 'maxParameters', needed: names.length },
    );
  }
  // Every parameter is still checked: the model may be malformed as well.
  const before = issues.count;
  const parameters: Parameter[] = [];
  for (const name of names) {
    const path = appendPointer('/parameters', name);
    if (checkIdentifier(issues, name, path, 'A parameter name')) {
      const domain = checkDomain(issues, value[name], path);
      if (domain !== undefined) {
        parameters.push({
          name,
          values: domain,
          valueIndex: new Map(domain.map((v, i) => [v, i])),
        });
      }
    }
  }
  return issues.count === before ? parameters : undefined;
}

function checkDomain(issues: Issues, value: unknown, path: string): DomainValue[] | undefined {
  if (!Array.isArray(value)) {
    issues.error('INVALID_TYPE', path, `A domain must be an array, not ${describe(value)}`);
    return undefined;
  }
  if (value.length === 0) {
    issues.error('EMPTY_DOMAIN', path, 'A domain needs at least one value');
    return undefined;
  }
  const before = issues.count;
  const domain: DomainValue[] = [];
  const seen = new Set<DomainValue>();
  let firstType: string | undefined;
  value.forEach((raw: unknown, i) => {
    const itemPath = appendPointer(path, i);
    const item = checkDomainValue(issues, raw, itemPath);
    if (item === undefined) {
      return;
    }
    firstType ??= typeof item;
    if (typeof item !== firstType) {
      issues.error(
        'MIXED_DOMAIN_TYPES',
        itemPath,
        `Domain mixes ${firstType} and ${typeof item} values`,
        'Use one type per domain, such as strings throughout.',
      );
    } else if (seen.has(item)) {
      issues.error(
        'DUPLICATE_VALUE',
        itemPath,
        `Value ${JSON.stringify(item)} appears more than once`,
      );
    }
    seen.add(item);
    domain.push(item);
  });
  return issues.count === before ? domain : undefined;
}

class ConstraintChecker {
  /** The expressions counted so far, across all constraints. */
  private nodes = 0;
  /** The first expression past the limit on their number. */
  private nodesPath: string | undefined;
  /** How deep the constraint being checked is nested, as far as it is followed. */
  private deepest = 0;
  /** The first expression of that constraint past the limit on nesting. */
  private deepPath: string | undefined;
  /** Whether a constraint was too deep to follow, which leaves expressions uncounted. */
  private cut = false;
  private readonly byName: ReadonlyMap<string, Parameter>;

  constructor(
    private readonly issues: Issues,
    parameters: readonly Parameter[],
    private readonly limits: ModelLimits,
  ) {
    this.byName = new Map(parameters.map((p) => [p.name, p]));
  }

  check(value: unknown): Constraint[] | undefined {
    if (!Array.isArray(value)) {
      this.issues.error(
        'INVALID_TYPE',
        '/constraints',
        `Constraints must be an array, not ${describe(value)}`,
      );
      return undefined;
    }
    const before = this.issues.count;
    const ids = new Set<string>();
    const constraints: Constraint[] = [];
    value.forEach((item: unknown, i) => {
      const path = appendPointer('/constraints', i);
      if (!checkObject(this.issues, item, path, 'A constraint', ['id', 'rule'])) {
        return;
      }
      const id = item['id'];
      if (
        Object.hasOwn(item, 'id') &&
        checkIdentifier(this.issues, id, `${path}/id`, 'A constraint id')
      ) {
        if (ids.has(id)) {
          this.issues.error(
            'DUPLICATE_CONSTRAINT_ID',
            `${path}/id`,
            `Constraint id "${id}" is used more than once`,
          );
        }
        ids.add(id);
      }
      this.deepest = 0;
      this.deepPath = undefined;
      const rule = Object.hasOwn(item, 'rule')
        ? this.expression(item['rule'], `${path}/rule`, 1)
        : undefined;
      this.reportDepth();
      if (rule !== undefined && typeof id === 'string') {
        constraints.push({ id, rule });
      }
    });
    this.reportNodes();
    return this.issues.count === before ? constraints : undefined;
  }

  /**
   * Checks one expression and those inside it. Passing a limit is noted
   * and the checking goes on, so that each limit is reported with what it
   * needs and any other fault further in is still found. Only nesting
   * deeper than any limit allows is not followed: it could overflow the
   * call stack.
   */
  private expression(value: unknown, path: string, depth: number): Expression | undefined {
    this.deepest = Math.max(this.deepest, depth);
    if (depth > this.limits.maxConstraintDepth) {
      this.deepPath ??= path;
    }
    if (depth > DEEPEST_CONSTRAINT) {
      return undefined;
    }
    if (++this.nodes > this.limits.maxConstraintNodes) {
      this.nodesPath ??= path;
    }
    if (!isRecord(value)) {
      this.issues.error(
        'INVALID_EXPRESSION',
        path,
        `An expression must be an object, not ${describe(value)}`,
      );
      return undefined;
    }
    const keys = Object.keys(value);
    const operator = keys[0];
    if (keys.length !== 1 || operator === undefined || !isOperator(operator)) {
      this.issues.error(
        'INVALID_EXPRESSION',
        path,
        `An expression must have exactly one operator; found ${keys.length === 0 ? 'none' : keys.map((k) => `"${k}"`).join(', ')}`,
        `Operators: ${OPERATORS.join(', ')}.`,
      );
      return undefined;
    }
    const operand = value[operator];
    const operandPath = appendPointer(path, operator);
    switch (operator) {
      case 'eq':
        return this.equality(operand, operandPath);
      case 'not': {
        const inner = this.expression(operand, operandPath, depth + 1);
        return inner === undefined ? undefined : { not: inner };
      }
      case 'and':
      case 'or': {
        const items = this.operands(operand, operandPath, operator, depth, 2, Infinity);
        if (items === undefined) {
          return undefined;
        }
        return operator === 'and' ? { and: items } : { or: items };
      }
      case 'implies': {
        const items = this.operands(operand, operandPath, operator, depth, 2, 2);
        const [antecedent, consequent] = items ?? [];
        return antecedent === undefined || consequent === undefined
          ? undefined
          : { implies: [antecedent, consequent] };
      }
    }
  }

  /**
   * Reports, once, the constraint just checked when it is nested past the
   * limit, with the depth that is enough. Nesting deeper than any limit
   * allows is a fault of the model instead, whatever the limit is now.
   */
  private reportDepth(): void {
    if (this.deepPath === undefined) {
      return;
    }
    const flatten =
      'Nested "and" or "or" expressions can be flattened: each takes any number of operands.';
    if (this.deepest > DEEPEST_CONSTRAINT) {
      this.cut = true;
      this.issues.error(
        'CONSTRAINT_TOO_DEEP',
        this.deepPath,
        `The constraint is nested more than ${DEEPEST_CONSTRAINT} levels deep`,
        `No limit allows that: maxConstraintDepth may be at most ${DEEPEST_CONSTRAINT}. ${flatten}`,
      );
      return;
    }
    this.issues.overLimit(
      'CONSTRAINT_TOO_DEEP',
      this.deepPath,
      `The constraint is nested ${this.deepest} levels deep; the limit is ${this.limits.maxConstraintDepth}`,
      `Raise maxConstraintDepth to at least ${this.deepest}. ${flatten}`,
      { name: 'maxConstraintDepth', needed: this.deepest },
    );
  }

  /**
   * Reports, once, that the constraints together have more expressions
   * than the limit, with their number. The number is not known when a
   * constraint was too deep to follow to its end.
   */
  private reportNodes(): void {
    if (this.nodesPath === undefined) {
      return;
    }
    const limit = this.limits.maxConstraintNodes;
    if (this.cut) {
      this.issues.overLimit(
        'TOO_MANY_CONSTRAINT_NODES',
        this.nodesPath,
        `The constraints contain more than ${limit} expressions in total`,
        'Raise maxConstraintNodes, or simplify the constraints.',
        { name: 'maxConstraintNodes' },
      );
      return;
    }
    this.issues.overLimit(
      'TOO_MANY_CONSTRAINT_NODES',
      this.nodesPath,
      `The constraints contain ${this.nodes} expressions in total; the limit is ${limit}`,
      `Raise maxConstraintNodes to at least ${this.nodes}, or simplify the constraints.`,
      { name: 'maxConstraintNodes', needed: this.nodes },
    );
  }

  private operands(
    value: unknown,
    path: string,
    operator: Operator,
    depth: number,
    min: number,
    max: number,
  ): Expression[] | undefined {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      const expected = min === max ? `exactly ${min}` : `at least ${min}`;
      this.issues.error(
        'INVALID_ARITY',
        path,
        `"${operator}" takes an array of ${expected} expressions`,
      );
      return undefined;
    }
    const items = value.map((item: unknown, i) =>
      this.expression(item, appendPointer(path, i), depth + 1),
    );
    return items.every((item) => item !== undefined) ? items : undefined;
  }

  private equality(value: unknown, path: string): Expression | undefined {
    if (!Array.isArray(value) || value.length !== 2) {
      this.issues.error(
        'INVALID_ARITY',
        path,
        '"eq" takes an array of a parameter name and a value',
      );
      return undefined;
    }
    const [name, raw] = value as [unknown, unknown];
    if (typeof name !== 'string') {
      this.issues.error(
        'INVALID_TYPE',
        `${path}/0`,
        `A parameter name must be a string, not ${describe(name)}`,
      );
      return undefined;
    }
    const parameter = this.byName.get(name);
    if (parameter === undefined) {
      this.issues.error('UNKNOWN_PARAMETER', `${path}/0`, `Unknown parameter "${name}"`);
      return undefined;
    }
    const constant = checkDomainValue(this.issues, raw, `${path}/1`);
    if (constant === undefined) {
      return undefined;
    }
    if (!parameter.valueIndex.has(constant)) {
      this.issues.error(
        'VALUE_NOT_IN_DOMAIN',
        `${path}/1`,
        `${JSON.stringify(constant)} is not in the domain of "${name}"`,
        `Domain: ${JSON.stringify(parameter.values)}. Comparison is type-strict.`,
      );
      return undefined;
    }
    return { eq: [name, constant] };
  }
}

function isOperator(key: string): key is Operator {
  return (OPERATORS as readonly string[]).includes(key);
}

function shown(value: unknown): string {
  return typeof value === 'number' || typeof value === 'string'
    ? JSON.stringify(value)
    : describe(value);
}

function isStrength(value: unknown): value is Strength {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_STRENGTH;
}
