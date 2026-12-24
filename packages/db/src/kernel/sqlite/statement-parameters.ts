/**
 * @file Refuses a call that leaves a statement parameter unbound, as better-sqlite3 does.
 * `node:sqlite` binds SQL NULL instead and exposes no parameter list, so the list is read from the
 * statement's SQL, once per prepared statement.
 */

/** Parameters in SQLite's numbering, from 1 at index 0. `undefined` is a plain `?` or a skipped number. */
export type StatementParameters = ReadonlyArray<string | undefined>;

// Strings, quoted names, comments and words (which may hold `$`) are matched only to step over them.
// The one capture is a parameter.
const TOKEN = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|(\?\d*|[:@$#](?:[\w$\u0080-\uffff]|::)+(?:\([^\s)]*\))?)/g;

export function statementParameters(sql: string): StatementParameters {
  const parameters: Array<string | undefined> = [];
  const named = new Set<string>();
  for (const [, token] of sql.matchAll(TOKEN)) {
    if (token === undefined) continue;
    if (token === "?") parameters.push(undefined);
    else if (token.startsWith("?")) parameters[Number(token.slice(1)) - 1] ??= token;
    else if (!named.has(token)) {
      named.add(token);
      parameters.push(token);
    }
  }
  return parameters;
}

/** A statement was run without one of its values. The message never holds a value. */
export class SqliteMissingParameterError extends RangeError {
  readonly code = "NODE_SQLITE_MISSING_PARAMETER";
  /** The name without its prefix, or the 1-based position of a `?` or `?N`. */
  readonly parameter: string | number;

  constructor(parameter: string | number, message: string) {
    super(message);
    this.name = "SqliteMissingParameterError";
    this.parameter = parameter;
  }
}

// `node:sqlite` reads names from an object's own enumerable keys, written with or without the prefix.
function hasName(values: object | undefined, name: string): boolean {
  return values !== undefined && [name, name.slice(1)].some((key) => Object.prototype.propertyIsEnumerable.call(values, key));
}

/** Whether the parameter can take a positional value: a plain `?`, a `?N` or a skipped number. */
const isPositional = (name: string | undefined): boolean => name === undefined || name.startsWith("?");

function namedValues([first]: readonly unknown[]): object | undefined {
  return typeof first === "object" && first !== null && !ArrayBuffer.isView(first) ? first : undefined;
}

function missingParameter(name: string | undefined, position: number, count: number): SqliteMissingParameterError {
  if (name === undefined || isPositional(name)) {
    return new SqliteMissingParameterError(position,
      `Too few parameter values were provided: parameter ${position} of ${count} has no value`);
  }
  return new SqliteMissingParameterError(name.slice(1), `Missing named parameter "${name.slice(1)}"`);
}

/**
 * Check `values` as `node:sqlite` will read them: an optional leading object of named values, then
 * positional values for the `?` and `?N` parameters in order. Newer Node versions give a `?N` the
 * next positional value even when the object also has its key; one with no positional value left
 * needs the key.
 *
 * @throws {SqliteMissingParameterError} for the first parameter left without a value.
 */
export function assertParametersBound(parameters: StatementParameters, values: readonly unknown[]): void {
  const named = namedValues(values);
  let positionalLeft = values.length - (named === undefined ? 0 : 1);
  for (const [index, name] of parameters.entries()) {
    if (positionalLeft > 0 && isPositional(name)) positionalLeft -= 1;
    else if (name === undefined || !hasName(named, name)) throw missingParameter(name, index + 1, parameters.length);
  }
}
