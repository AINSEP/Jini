import { stringify } from 'csv-stringify/browser/esm/sync';
import type { SheetValue } from './ports.js';

export function csvBytes({ rows, escape }: { rows: SheetValue[][]; escape: boolean }) {
  const safe = escape ? rows.map((row) => row.map((value) =>
    typeof value === 'string' && /^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/u.test(value) ? `'${value}` : value)) : rows;
  const bytes = new TextEncoder().encode(stringify(safe, { cast: { boolean: (value) => String(value) } }));
  return bytes;
}
