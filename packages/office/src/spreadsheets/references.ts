import { columnName } from './column-name.js';

/** One end of an A1 reference. A whole-row or whole-column reference leaves the other axis unset. */
export interface RefPoint { row?: number | undefined; column?: number | undefined; rowMark: string; columnMark: string }

// A quoted string, a reference with its optional sheet, or a word that only contains something like one.
const qualifier = String.raw`(?:'(?:[^']|'')+'|(?:\[[^\[\]\r\n]+\])?[\p{L}_][\p{L}\p{N}_.]*)!`;
const cell = String.raw`\$?[A-Z]{1,3}\$?[0-9]+`;
const column = String.raw`\$?[A-Z]{1,3}`;
const row = String.raw`\$?[0-9]+`;
const endQualifier = `(?:${qualifier})?`;
const cellRange = `${cell}(?::${endQualifier}${cell})?`;
const lineRange = `${column}:${endQualifier}${column}|${row}:${endQualifier}${row}`;
const token = new RegExp(String.raw`("(?:[^"]|"")*")|(${qualifier})?(${cellRange}|${lineRange})(?![\p{L}\p{N}_.(!])|'(?:[^']|'')+'|[\p{L}\p{N}_.$]+`, 'giu');
const point = `${cell}|${column}|${row}`;
const endpoints = new RegExp(`^(${point})(?::(${qualifier})?(${point}))?$`, 'iu');

export function parsePoint(text: string): RefPoint {
  const [, first, letters, second, digits] = /^(\$?)([A-Z]*)(\$?)([0-9]*)$/iu.exec(text)!;
  const column = letters ? [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1 : undefined;
  return { column, columnMark: letters ? first! : '', row: digits ? Number(digits) - 1 : undefined,
    rowMark: letters ? second! : first! || second! };
}

export function formatPoints(points: readonly RefPoint[]) {
  return points.map(({ row, column, rowMark, columnMark }) =>
    `${column === undefined ? '' : columnMark + columnName(column)}${row === undefined ? '' : `${rowMark}${row + 1}`}`).join(':');
}

function sheetOf(prefix: string | undefined) {
  const name = prefix?.slice(0, -1);
  return name?.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name;
}

/** The formula as it reads `rows` and `columns` away: references move unless pinned with $. Null when one would leave the sheet. */
export function offsetFormula(formula: string, rows: number, columns: number): string | null {
  let outside = false;
  const moved = mapCellReferences(formula, (_sheet, points) => points.map(point => {
    const row = point.row === undefined || point.rowMark ? point.row : point.row + rows;
    const column = point.column === undefined || point.columnMark ? point.column : point.column + columns;
    outside ||= (row ?? 0) < 0 || (column ?? 0) < 0;
    return { ...point, row, column };
  }));
  return outside ? null : moved;
}

type ReferenceMapper = (sheet: string | undefined, points: RefPoint[]) => RefPoint[] | '#REF!' | undefined;

function rewritePoints({ prefix, lastPrefix, addresses }: {
  prefix: string | undefined; lastPrefix?: string | undefined; addresses: string[];
}, map: ReferenceMapper) {
  const points = map(sheetOf(prefix), addresses.map(parsePoint));
  // A deleted reference replaces the entire token, including any worksheet qualifier.
  if (points === '#REF!') return points;
  if (!points) return undefined;
  const rewritten = lastPrefix
    ? `${formatPoints(points.slice(0, 1))}:${lastPrefix}${formatPoints(points.slice(1))}`
    : formatPoints(points);
  return `${prefix ?? ''}${rewritten}`;
}

function rewriteReference(prefix: string | undefined, reference: string, map: ReferenceMapper) {
  const [, first, lastPrefix, last] = endpoints.exec(reference)!;
  // Keep the two independent targets when their qualifiers name different sheets or workbooks.
  if (lastPrefix && sheetOf(prefix)?.toLowerCase() !== sheetOf(lastPrefix)?.toLowerCase()) {
    const start = rewritePoints({ prefix, addresses: [first!] }, map) ?? `${prefix ?? ''}${first}`;
    const end = rewritePoints({ prefix: lastPrefix, addresses: [last!] }, map) ?? `${lastPrefix}${last}`;
    return `${start}:${end}`;
  }
  const addresses = last === undefined ? [first!] : [first!, last];
  return rewritePoints({ prefix, lastPrefix, addresses }, map);
}

/** Rewrite each A1 reference in a formula. `map` returns undefined to leave a reference as it is. */
export function mapCellReferences(formula: string, map: ReferenceMapper) {
  return formula.replace(token, (match, _quoted: string | undefined, prefix: string | undefined, reference: string | undefined) =>
    reference === undefined ? match : rewriteReference(prefix, reference, map) ?? match);
}
