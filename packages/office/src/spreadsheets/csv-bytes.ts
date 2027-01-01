import { stringify } from 'csv-stringify/browser/esm/sync';
import type { SheetValue } from './ports.js';

export function csvBytes({ rows, escape }: { rows: SheetValue[][]; escape: boolean }) {
  const safe = escape ? rows.map((row) => row.map((value) =>
    typeof value === 'string' && /^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/u.test(value) ? `'${value}` : value)) : rows;
  // A single column has no commas to distinguish cell text from another CSV dialect.
  const bytes = new TextEncoder().encode(stringify(safe, {
    quoted_match: /[;|\t]/u,
    cast: { boolean: (value) => String(value) },
  }));
  return bytes;
}
