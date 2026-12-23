import { sql, type SqlBool } from "kysely";

const COLUMNS = ["body_json", "body_html", "seo_ext_json"] as const;

/** Two of the columns are `jsonb` on Postgres, which has no `like` or `lower`; the cast is valid on
 * both databases. Postgres renders `jsonb` as normalised text, not the text that was stored: it adds
 * spaces between tokens (never inside a string), decodes `\u` escapes and writes `\/` as `/`. A
 * reference hidden that way is then literal and the key and path patterns below find it, so the
 * result stays a superset; the two backslash patterns still serve text columns. */
function asText({ column }: { column: string }) {
  return sql<string>`cast(${sql.ref(column)} as text)`;
}

/** `!` is the escape character because stored text is full of literal backslashes. */
function like({ column, pattern }: { column: string; pattern: string }) {
  return sql<SqlBool>`${asText({ column })} like ${pattern} escape '!'`;
}

/** A stored row can name a key without holding it literally: a percent-encoded media URL, a JSON
 * unicode escape or an HTML entity. Such rows are always returned so the caller's decoder sees them. */
function columnPredicates({ column, keys }: { column: string; keys: readonly string[] }) {
  const has = (pattern: string) => like({ column, pattern });
  return [
    ...keys.map(key => has(`%${key.replace(/[!%_]/g, "!$&")}%`)),
    has("%/m/%!%%"), has("%/media/%!%%"), has("%\\u%"), has("%\\/%"),
    sql<SqlBool>`(${has("%&#%")} and (lower(${asText({ column })}) like '%data-%' or ${has("%{{media:%")} or ${has("%/m/%")} or ${has("%/media/%")}))`,
  ];
}

/** A superset of the rows whose stored text references one of `keys`. It may include rows that do
 * not; it must never omit one that does. */
export function mentionPredicates({ keys }: { keys: readonly string[] }) {
  return COLUMNS.flatMap(column => columnPredicates({ column, keys }));
}
