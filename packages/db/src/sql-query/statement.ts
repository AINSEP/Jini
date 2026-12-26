// This scanner checks only statement form and SQLite's unconsumed tail.
// Table, column and function access is decided by the SQLite authorizer.
const whitespace = /[ \t\n\r\f\uFEFF]/;
const word = /[A-Za-z0-9_$\u0080-\uFFFF]+/y;
const forms: ReadonlySet<string> = new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "VALUES", "REPLACE"]);

function through(sql: string, start: number, delimiter: string): number {
  const end = sql.indexOf(delimiter, start);
  return end === -1 ? sql.length : end + delimiter.length;
}

function quotedEnd(sql: string, start: number, quote: string): number {
  if (quote === "[") return through(sql, start + 1, "]");
  let end = through(sql, start + 1, quote);
  while (sql[end] === quote) end = through(sql, end + 1, quote);
  return end;
}

function triviaEnd(sql: string, start: number): number {
  let index = start;
  while (index < sql.length) {
    if (whitespace.test(sql.charAt(index))) index++;
    else if (sql.startsWith("--", index)) index = through(sql, index + 2, "\n");
    else if (sql.startsWith("/*", index)) index = through(sql, index + 2, "*/");
    else return index;
  }
  return index;
}

export function* sqlTokens(sql: string): IterableIterator<string> {
  let index = triviaEnd(sql, 0);
  while (index < sql.length) {
    const first = sql.charAt(index);
    word.lastIndex = index;
    const match = word.exec(sql);
    const end = "'\"`[".includes(first) ? quotedEnd(sql, index, first) : index + (match?.[0].length ?? 1);
    yield sql.slice(index, end);
    index = triviaEnd(sql, end);
  }
}

/** SQLite's WITH prefix can contain nested statements before the top-level verb. */
export function statementForm(sql: string): string | undefined {
  const tokens = sqlTokens(sql);
  let head = tokens.next().value;
  while (head === ";") head = tokens.next().value;
  if (head?.toUpperCase() !== "WITH") return head?.toUpperCase();
  let depth = 0;
  for (const token of tokens) {
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (depth === 0 && forms.has(token.toUpperCase())) return token.toUpperCase();
  }
}

export function requireSingleStatement(sql: string, source: string, { allowTrailingComments = true } = {}): void {
  // sourceSQL is the exact range consumed by sqlite3_prepare_v2, which otherwise
  // silently ignores any input after the first statement.
  const tail = sql.slice(source.length);
  const hasExtra = allowTrailingComments ? [...sqlTokens(tail)].some(token => token !== ";") : /[^ \t\n\r\f]/.test(tail);
  if (!sql.startsWith(source) || hasExtra) {
    throw new Error("SQL refused because it contains text after the first statement. Supply one statement.");
  }
}

export function validateSqlInput(sql: string, maxBytes: number): void {
  if (typeof sql !== "string" || !sql.trim()) throw new Error("Supply a SQL statement.");
  if (sql.includes("\0")) throw new Error("SQL refused because it contains a NUL byte.");
  if (Buffer.byteLength(sql) > maxBytes) throw new Error(`SQL refused because it exceeds ${maxBytes} UTF-8 bytes.`);
}
