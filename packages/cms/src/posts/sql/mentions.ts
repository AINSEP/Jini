import { sql, type SqlBool } from "kysely";

const COLUMNS = ["body_json", "body_html", "seo_ext_json"] as const;

/** `!` is the escape character because stored text is full of literal backslashes. */
function like({ column, pattern }: { column: string; pattern: string }) {
  return sql<SqlBool>`${sql.ref(column)} like ${pattern} escape '!'`;
}

/** A stored row can name a key without holding it literally: a percent-encoded media URL, a JSON
 * unicode escape or an HTML entity. Such rows are always returned so the caller's decoder sees them. */
function columnPredicates({ column, keys }: { column: string; keys: readonly string[] }) {
  const has = (pattern: string) => like({ column, pattern });
  return [
    ...keys.map(key => has(`%${key.replace(/[!%_]/g, "!$&")}%`)),
    has("%/m/%!%%"), has("%/media/%!%%"), has("%\\u%"), has("%\\/%"),
    sql<SqlBool>`(${has("%&#%")} and (lower(${sql.ref(column)}) like '%data-%' or ${has("%{{media:%")} or ${has("%/m/%")} or ${has("%/media/%")}))`,
  ];
}

/** A superset of the rows whose stored text references one of `keys`. It may include rows that do
 * not; it must never omit one that does. */
export function mentionPredicates({ keys }: { keys: readonly string[] }) {
  return COLUMNS.flatMap(column => columnPredicates({ column, keys }));
}
