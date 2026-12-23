import type { FunctionSpec } from './catalog.js';

/** Data-only expression tree: no script, property access, calls, or ambient variables. */
export type NumericExpression = number | { readonly input: string } | {
  readonly op: 'add' | 'subtract' | 'multiply' | 'divide' | 'power' | 'round';
  readonly left: NumericExpression;
  readonly right: NumericExpression;
};

function finite({ value }: { value: unknown }, _options = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Formula requires finite numbers');
  return value;
}

function arithmetic({ op, left, right }: { op: unknown; left: number; right: number }, _options = {}): number {
  switch (op) {
    case 'add': return left + right;
    case 'subtract': return left - right;
    case 'multiply': return left * right;
    case 'power': return left ** right;
    case 'round': return roundDecimal(left, right);
    case 'divide':
      if (right === 0) throw new Error('Formula division by zero');
      return left / right;
    default: throw new Error('Unsupported formula operation');
  }
}

function roundDecimal(value: number, digits: number): number {
  if (!Number.isInteger(digits) || digits < 0 || digits > 20) throw new Error('Formula rounding requires 0 to 20 decimal places');
  // Use decimal rounding for ties such as 1.005, which binary toFixed rounds down.
  return Number(new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: digits }).format(value));
}

function expressionRecord({ node }: { node: unknown }, _options = {}): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error('Invalid formula expression');
  return node as Record<string, unknown>;
}

function inputValue({ expression, inputs }: { expression: Record<string, unknown>; inputs: Record<string, unknown> }, _options = {}): number {
  const name = expression.input;
  if (Object.keys(expression).length !== 1 || typeof name !== 'string') throw new Error('Invalid formula input');
  if (['__proto__', 'prototype', 'constructor', 'expression'].includes(name) || !Object.hasOwn(inputs, name)) {
    throw new Error('Unknown formula input');
  }
  return finite({ value: inputs[name] });
}

function evaluateNode({ node, inputs, depth, budget }: {
  node: unknown; inputs: Record<string, unknown>; depth: number; budget: { remaining: number };
}, _options = {}): number {
  // Both bounds matter: shallow binary trees can still have exponentially many nodes.
  if (depth > 32 || --budget.remaining < 0) throw new Error('Formula exceeds evaluation limit');
  if (typeof node === 'number') return finite({ value: node });
  const expression = expressionRecord({ node });
  if ('input' in expression) return inputValue({ expression, inputs });
  if (Object.keys(expression).length !== 3 || !Object.keys(expression).every(key => ['op', 'left', 'right'].includes(key))) {
    throw new Error('Invalid formula expression');
  }
  const left = evaluateNode({ node: expression.left, inputs, depth: depth + 1, budget });
  const right = evaluateNode({ node: expression.right, inputs, depth: depth + 1, budget });
  return finite({ value: arithmetic({ op: expression.op, left, right }) });
}

/** Inputs have already been resolved through the active A2UI catalog's data bindings. */
export function evaluateNumericFormula({ expression, inputs }: {
  expression: unknown; inputs: Record<string, unknown>;
}, _options = {}): number {
  return evaluateNode({ node: expression, inputs, depth: 0, budget: { remaining: 256 } });
}

/** Namespaced extension to the basic catalog; runs only in the local renderer. */
export const numericFormulaFunction: FunctionSpec = {
  returnType: 'number', callableFrom: 'rendererOnly',
  missingBindings: 'null',
  impl: ({ expression, ...inputs }) => evaluateNumericFormula({ expression, inputs }),
};

/** Format a resolved numeric value without changing its underlying data binding. */
export const numericCurrencyFunction: FunctionSpec = {
  returnType: 'string', callableFrom: 'rendererOnly', missingBindings: 'null',
  impl: ({ value, currency, locale }) => {
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new Error('Currency requires a three-letter code');
    if (typeof locale !== 'string' || locale.length === 0 || locale.length > 128) throw new Error('Currency requires a locale');
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(finite({ value }));
  },
};
