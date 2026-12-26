// Keep event and matrix predicates symbolic so the same inputs are used before and after failure.
export type Expression = string | { operator: '&&' | '||'; left: Expression; right: Expression } | { not: Expression };

function logicalOperator(tokens: string[]): number {
  let depth = 0;
  let conjunction = -1;
  for (const [index, token] of tokens.entries()) {
    switch (token) {
      case '(': depth++; break;
      case ')': depth--; break;
      case '||': if (depth === 0) return index; break;
      case '&&': if (depth === 0) conjunction = index; break;
    }
  }
  return conjunction;
}

function parse(tokens: string[]): Expression {
  const index = logicalOperator(tokens);
  if (index !== -1) return binary(tokens, index, tokens[index] === '||' ? '||' : '&&');
  if (tokens[0] === '!') return { not: parse(tokens.slice(1)) };
  if (tokens[0] === '(' && tokens.at(-1) === ')') return parse(tokens.slice(1, -1));
  return tokens.join(' ').toLowerCase();
}

function binary(tokens: string[], index: number, operator: '&&' | '||'): Expression {
  return { operator, left: parse(tokens.slice(0, index)), right: parse(tokens.slice(index + 1)) };
}

export function condition(source = ''): Expression {
  const body = source.trim().replace(/^\${{\s*|\s*}}$/g, '');
  const tokens = body.match(/'(?:''|[^'])*'|&&|\|\||!=|==|[!()]|[^\s!&|()=']+/g) ?? [];
  const expression = parse(tokens);
  // GitHub adds success() unless an explicit status function occurs anywhere in the expression.
  const status = /^(?:success|failure|always|cancelled)$/i;
  if (tokens.some((token, index) => status.test(token) && tokens[index + 1] === '(' && tokens[index + 2] === ')')) {
    return expression;
  }
  return { operator: '&&', left: 'success ( )', right: expression };
}

export type Failure = { step?: string; need?: string; tolerated?: boolean; setup?: boolean };
export interface PriorStep {
  step: string;
  gate: Expression;
  /** A declared step of the release build chain. */
  chain?: boolean;
}
type Status = 'success' | 'failure' | 'skipped';
type State = { failure?: Failure | undefined; steps?: ReadonlyMap<string, Status> | undefined };

function stepStatus(step: string, property: string | undefined, state: State): Status {
  const status = state.steps?.get(step) ?? 'success';
  return status === 'failure' && property === 'conclusion' && state.failure?.tolerated ? 'success' : status;
}

function outcome(atom: string, state: State): boolean | undefined {
  const comparison = /^(?:steps\.([\w-]+)\.(outcome|conclusion)|needs\.([\w-]+)\.result) (==|!=) '(success|failure|skipped)'$/.exec(atom);
  if (!comparison) return undefined;
  const [, step, property, need, operator, expected] = comparison;
  const result = step ? stepStatus(step, property, state) : need === state.failure?.need?.toLowerCase() ? 'failure' : 'success';
  return (result === expected) === (operator === '==');
}

function evaluateAtom(atom: string, state: State, value: (atom: string) => boolean, job: boolean): boolean {
  if (/^(?:success|failure) \( \)$/.test(atom)) {
    const failure = state.failure;
    const failed = !!failure && !failure.tolerated && (job || !failure.need);
    return atom === 'failure ( )' ? failed : !failed;
  }
  if (/^(?:true|always \( \))?$/.test(atom)) return true;
  if (/^(?:false|cancelled \( \))$/.test(atom)) return false;
  return outcome(atom, state) ?? value(atom);
}

function evaluate(expression: Expression, state: State, value: (atom: string) => boolean, job = false): boolean {
  if (typeof expression === 'string') return evaluateAtom(expression, state, value, job);
  if ('not' in expression) return !evaluate(expression.not, state, value, job);
  const left = evaluate(expression.left, state, value, job);
  return expression.operator === '&&'
    ? left && evaluate(expression.right, state, value, job)
    : left || evaluate(expression.right, state, value, job);
}

type Simulation = { failure?: Failure | undefined; chainContinues?: boolean };

function simulate(prior: PriorStep[], value: (atom: string) => boolean, { failure, chainContinues }: Simulation = {}): State | undefined {
  const steps = new Map<string, Status>();
  const state: State = { steps, failure: failure?.need ? failure : undefined };
  for (const step of prior) {
    // A chain step may stop after an unrelated failure; what is checked on its output is judged as if it ran.
    const runs = evaluate(step.gate, step.chain && chainContinues ? { steps } : state, value);
    if (step.step !== failure?.step) {
      steps.set(step.step, runs ? 'success' : 'skipped');
      continue;
    }
    if (!runs) return undefined;
    state.failure = failure;
    steps.set(step.step, 'failure');
  }
  return state;
}

type Scenario = {
  expression: Expression;
  failure: Failure;
  mode: 'skips-check' | 'runs-release';
  job?: Expression;
  prior?: PriorStep[];
};

function skipsCheck({ expression, failure, prior = [] }: Scenario, value: (atom: string) => boolean): boolean {
  const before = simulate(prior, value) ?? {};
  if (!evaluate(expression, before, value)) return false;
  // Explicit setup prerequisites can block a check. Implicit job-wide success still cannot.
  const after = failure.setup ? { ...before, failure } : simulate(prior, value, { failure, chainContinues: true });
  return !!after && !evaluate(expression, after, value);
}

function runsRelease({ expression, failure, job = 'true', prior = [] }: Scenario, value: (atom: string) => boolean): boolean {
  const jobFailure = failure.need ? failure : undefined;
  if (!evaluate(job, { failure: jobFailure }, value, true)) return false;
  const after = simulate(prior, value, { failure });
  return !!after && evaluate(expression, after, value);
}

export function hasScenario(scenario: Scenario): boolean {
  const assignments = new Map<string, boolean>();
  const matches = scenario.mode === 'runs-release' ? runsRelease : skipsCheck;
  function search(): boolean {
    let unknown: string | undefined;
    const value = (atom: string): boolean => {
      if (!assignments.has(atom)) unknown ??= atom;
      return assignments.get(atom) ?? false;
    };
    const match = matches(scenario, value);
    if (unknown === undefined) return match;
    // Large opaque expressions are conservatively treated as requiring review.
    if (assignments.size === 10) return true;
    const atom = unknown;
    assignments.set(atom, false);
    const whenFalse = search();
    assignments.set(atom, true);
    const result = whenFalse || search();
    assignments.delete(atom);
    return result;
  }
  return search();
}
