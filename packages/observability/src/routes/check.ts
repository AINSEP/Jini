/** @file Small value checks for what a request carries. A check returns the accepted value or throws,
 * naming where the value was, so a refusal tells the caller what to change. */

export class InvalidValue extends Error {}

export type Check<T> = (value: unknown, at: string) => T;

export function refuse(at: string, expected: string): never {
  throw new InvalidValue(`'${at}' must be ${expected}`);
}

export function textUpTo(max: number): Check<string> {
  return (value, at) => (typeof value === 'string' && value.length <= max ? value : refuse(at, `text of at most ${max} characters`));
}

export const finite: Check<number> = (value, at) => (typeof value === 'number' && Number.isFinite(value) ? value : refuse(at, 'a number'));

export const flag: Check<boolean> = (value, at) => (typeof value === 'boolean' ? value : refuse(at, 'true or false'));

export function oneOf<T extends string>(allowed: readonly T[]): Check<T> {
  return (value, at) => allowed.find(candidate => candidate === value) ?? refuse(at, `one of ${allowed.join(', ')}`);
}

export function optional<T>(check: Check<T>): Check<T | undefined> {
  return (value, at) => (value === undefined ? undefined : check(value, at));
}

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, at) => (value === undefined || value === null ? null : check(value, at));
}

export const plainObject: Check<Record<string, unknown>> = (value, at) =>
  (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : refuse(at, 'an object'));

/** Keeps the named fields and drops every other one. A field whose check gives `undefined` is left out. */
export function fields<T>(shape: Record<keyof T & string, Check<unknown>>): Check<T> {
  return (value, at) => {
    const source = plainObject(value, at);
    const kept: [string, unknown][] = [];
    for (const [key, check] of Object.entries<Check<unknown>>(shape)) {
      const own = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
      const checked = check(own, `${at}.${key}`);
      if (checked !== undefined) kept.push([key, checked]);
    }
    return Object.fromEntries(kept) as T;
  };
}
