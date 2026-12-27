/** The fixed labels a database query is recorded under. SQL text and values never leave this module. */
import type { DbQueryTrackingOutcome } from '../observability.js';

export type SqliteQueryLabel = Pick<DbQueryTrackingOutcome, 'operation' | 'table' | 'shape'>;

// One alternative per token kind, each written so it never backtracks: a scan is linear in the length.
// Groups: skipped space or comment, "quoted", `quoted`, [quoted], bare word, any other character.
// A string literal captures nothing, so text inside it is never read as a keyword or a table.
const SQL_TOKEN = /(\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|'[^']*(?:''[^']*)*'?|"([^"]*(?:""[^"]*)*)"?|`([^`]*(?:``[^`]*)*)`?|\[([^\]]*)\]?|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|([\s\S])/g;
const VERBS: ReadonlySet<string> = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE']);

interface SqlToken {
  /** A bare word in upper case; absent for quoted names, which are never keywords. */
  readonly keyword?: string | undefined;
  /** The identifier a bare word or a quoted name spells. */
  readonly name?: string | undefined;
  readonly symbol?: string | undefined;
  /** How many parentheses enclose the token. */
  readonly depth: number;
}
type SqlTokens = Generator<SqlToken, void, void>;

function* sqlTokens(source: string): SqlTokens {
  let depth = 0;
  for (const match of source.matchAll(SQL_TOKEN)) {
    const [, skipped, double, backtick, bracket, word, symbol] = match;
    if (skipped !== undefined) continue;
    if (symbol === ')') depth -= 1;
    yield { keyword: word?.toUpperCase(), name: word ?? double ?? backtick ?? bracket, symbol, depth };
    if (symbol === '(') depth += 1;
  }
}

function nextToken(tokens: SqlTokens): SqlToken | undefined {
  const next = tokens.next();
  return next.done ? undefined : next.value;
}

const verbOf = (token: SqlToken | undefined): string | undefined =>
  token?.keyword !== undefined && VERBS.has(token.keyword) ? token.keyword : undefined;

/** The statement's own verb: its first token, or for WITH the first verb outside every parenthesis,
 * which is the one after the CTE list. Reads with `next()` so the generator stays open. */
function mainVerb(tokens: SqlTokens): string | undefined {
  const first = nextToken(tokens);
  if (first?.keyword !== 'WITH') return verbOf(first);
  for (let token = nextToken(tokens); token; token = nextToken(tokens)) {
    const verb = token.depth === 0 ? verbOf(token) : undefined;
    if (verb) return verb;
  }
  return undefined;
}

/** `table` or `schema.table` starting at `first`. */
function qualifiedName(tokens: SqlTokens, first: SqlToken | undefined): string | undefined {
  if (first?.name === undefined) return undefined;
  return nextToken(tokens)?.symbol === '.' ? nextToken(tokens)?.name : first.name;
}

/** The name after `clause`, preferring the statement's own clause over one inside a subquery. */
function nameAfter(tokens: SqlTokens, clause: 'FROM' | 'INTO'): string | undefined {
  let nested: string | undefined;
  for (let token = nextToken(tokens); token; token = nextToken(tokens)) {
    if (token.keyword !== clause) continue;
    const name = qualifiedName(tokens, nextToken(tokens));
    if (token.depth === 0 && name !== undefined) return name;
    nested ??= name;
  }
  return nested;
}

function targetTable(tokens: SqlTokens, verb: string): string | undefined {
  if (verb !== 'UPDATE') return nameAfter(tokens, verb === 'SELECT' || verb === 'DELETE' ? 'FROM' : 'INTO');
  const first = nextToken(tokens);
  if (first?.keyword !== 'OR') return qualifiedName(tokens, first);
  nextToken(tokens); // the conflict action of `UPDATE OR <action>`
  return qualifiedName(tokens, nextToken(tokens));
}

/**
 * Labels one statement. `operation` is a fixed verb or `statement`; `table` is present only when the
 * statement's table is one the host listed, so no name from a caller's SQL can reach a record.
 * @complexity O(length of the SQL), one forward scan.
 */
export function sqliteQueryLabel({ source, tables }: { source: string; tables: readonly string[] }): SqliteQueryLabel {
  const tokens = sqlTokens(source);
  const verb = mainVerb(tokens);
  if (verb === undefined) return { operation: 'statement' };
  const operation = verb.toLowerCase();
  const table = tables.length > 0 ? targetTable(tokens, verb)?.toLowerCase() : undefined;
  return table !== undefined && tables.includes(table) ? { operation, table } : { operation };
}

// Keep token boundaries so differently structured statements do not merge when spaces are removed.
const SHAPE_TOKEN = /\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[xX]?'(?:[^']|'')*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\?\d*|[:@$][\w$]+|0[xX][\da-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?|[a-zA-Z_\u0080-\uffff][\w$\u0080-\uffff]*|[^\s]/g;
const SKIP_SHAPE = /^(?:\s|--|\/\*|;$)/;
const VALUE_TOKEN = /^(?:[xX]?'|\?|[:@$]\w|\d|\.\d|NULL$|TRUE$|FALSE$)/i;

function shapeToken(token: string): string {
  // Double-quoted strings can be accepted as values by SQLite. Treat quoted text conservatively.
  if (VALUE_TOKEN.test(token) || token.startsWith('"')) return '?';
  return token.toLowerCase();
}

/** Only the fingerprint goes to the timing port. Bind values are never inspected. */
export function sqliteStatementShape(source: string): string | undefined {
  // Bound the cost for statements with generated value lists.
  if (source.length > 16_384) return undefined;
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (const [token] of source.matchAll(SHAPE_TOKEN)) {
    // Comments and formatting do not change the query's shape.
    if (SKIP_SHAPE.test(token)) continue;
    for (const character of shapeToken(token) + '\0') {
      const code = character.codePointAt(0)!;
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x85ebca6b);
    }
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

export function sqliteObservedQueryLabel(input: Parameters<typeof sqliteQueryLabel>[0]): SqliteQueryLabel {
  const shape = sqliteStatementShape(input.source);
  return { ...sqliteQueryLabel(input), ...(shape === undefined ? {} : { shape }) };
}
