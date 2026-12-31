/** @file Turns a request's query string into the query a reader takes. Unnamed keys are ignored. */
import { readQuery } from '@jini-ai/core/contracts/server';
import { RouteRefusal } from './respond.js';

/** Returns the accepted value, or throws with what the text should have been. */
type Parse = (required: { texts: readonly string[]; name: string }) => unknown;

function invalid(message: string): never {
  throw new RouteRefusal({ status: 400, code: 'observability_invalid_query', message });
}

const single: (required: { texts: readonly string[]; name: string }) => string = ({ texts, name }) => {
  if (texts.length > 1) invalid(`'${name}' was given more than once`);
  const [text] = texts;
  return text!.length <= 256 ? text! : invalid(`'${name}' must be at most 256 characters`);
};

function numberFrom({ min, what }: { min: number; what: string }): Parse {
  return required => {
    const value = Number(single(required));
    return Number.isSafeInteger(value) && value >= min ? value : invalid(`'${required.name}' must be ${what}`);
  };
}

/** Repeated keys and comma-separated values both work. */
const list: (required: { texts: readonly string[]; name: string }) => readonly string[] = ({ texts, name }) => {
  const values = texts.flatMap(text => text.split(',')).filter(value => value !== '');
  return values.length <= 50 ? values : invalid(`'${name}' takes at most 50 values`);
};

function choice(allowed: readonly string[]): Parse {
  return required => {
    const text = single(required);
    return allowed.includes(text) ? text : invalid(`'${required.name}' must be one of ${allowed.join(', ')}`);
  };
}

function choices(allowed: readonly string[]): Parse {
  return required => {
    const values = list(required);
    return values.every(value => allowed.includes(value)) ? values : invalid(`'${required.name}' takes only ${allowed.join(', ')}`);
  };
}

const epoch = numberFrom({ min: 0, what: 'a time in epoch milliseconds' });
const positive = numberFrom({ min: 1, what: 'a whole number of 1 or more' });

const PARSERS = {
  since: epoch,
  until: epoch,
  limit: positive,
  minCount: positive,
  includeFailedCalls: required => choice(['true', 'false'])(required) === 'true',
  activeFailures: required => choice(['true', 'false'])(required) === 'true',
  bucketMs: positive,
  stuckAfterMs: positive,
  appVersion: single,
  releaseKind: choice(['version', 'commit']),
  baseline: single,
  candidate: single,
  arch: single, computerFamily: single,
  agentId: single,
  model: single,
  outcome: choice(['succeeded', 'failed', 'cancelled']),
  kind: single,
  name: single,
  nameContains: single,
  traceId: single,
  testRunId: single,
  launchId: single,
  groupId: single,
  errorId: single,
  kinds: list,
  roles: list,
  origins: list,
  excludeOrigins: list,
  states: choices(['queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted']),
  sort: choice(['count', 'failed', 'p50', 'p90', 'p95', 'p99', 'max', 'total', 'lastSeen']),
} satisfies Record<string, Parse>;

export type QueryKey = keyof typeof PARSERS;

function textsOf(value: unknown, name: string): readonly string[] {
  const values = value === undefined ? [] : [value].flat();
  // A bracketed key such as `since[a]` arrives as an object.
  if (!values.every(entry => typeof entry === 'string')) invalid(`'${name}' must be a plain value`);
  return (values as string[]).filter(text => text !== '');
}

/**
 * @returns Only the keys the route names that the request gave.
 * @throws {RouteRefusal} A value is not usable, or a required key is missing.
 */
export function queryOf<T>(
  { request, keys }: { request: Request; keys: readonly QueryKey[] },
  { required = [] }: { required?: readonly QueryKey[] | undefined } = {},
): T {
  const raw = readQuery({ request });
  const query: [string, unknown][] = [];
  for (const name of keys) {
    const texts = textsOf(Object.prototype.hasOwnProperty.call(raw, name) ? raw[name] : undefined, name);
    if (texts.length > 0) query.push([name, PARSERS[name]({ texts, name })]);
    else if (required.includes(name)) invalid(`'${name}' is required`);
  }
  return Object.fromEntries(query) as T;
}
