import { mapCellReferences, type RefPoint } from './references.js';
import type { SheetCell, SheetDocument, Worksheet } from './ports.js';

/**
 * @file Recalculates after an edit and keeps the saved result of every formula the edit did not reach.
 * The engine works out the whole workbook each time. It answers #NAME? for a function or name it does not
 * know, and can differ from the file in the last digit, so its answer to an untouched formula is no news.
 */

type Calculate = (document: SheetDocument) => Promise<SheetDocument>;
type Area = { sheet: string; top: number; bottom: number; left: number; right: number };
type Changes = Map<string, Map<string, Pick<SheetCell, 'row' | 'column'>>>;
type Recalculated = { sheet: string; cell: SheetCell; saved: SheetCell['value'] };

/** What the engine answers for a function or a defined name it does not know. */
const unknownName = '#NAME?';
/** Their result can change without any cell they name changing. */
const volatile = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|OFFSET|INDIRECT|CELL|INFO)\s*\(/iu;
const constants: ReadonlySet<string> = new Set(['TRUE', 'FALSE']);

const keyOf = ({ row, column }: Pick<SheetCell, 'row' | 'column'>) => `${row}:${column}`;

function mark(changes: Changes, sheet: string, cell: Pick<SheetCell, 'row' | 'column'>) {
  const name = sheet.toLowerCase();
  const cells = changes.get(name) ?? new Map<string, Pick<SheetCell, 'row' | 'column'>>();
  changes.set(name, cells.set(keyOf(cell), cell));
}

function editedCells(before: readonly Worksheet[], after: readonly Worksheet[]): Changes {
  const changes: Changes = new Map();
  for (const sheet of after) {
    const previous = before.find(({ name }) => name === sheet.name);
    const remaining = new Map(previous?.cells.map(cell => [keyOf(cell), cell]));
    for (const cell of sheet.cells) {
      const old = remaining.get(keyOf(cell));
      remaining.delete(keyOf(cell));
      if (!old || old.value !== cell.value || (old.formula || undefined) !== (cell.formula || undefined)) mark(changes, sheet.name, cell);
    }
    // What is left was removed.
    for (const cell of remaining.values()) mark(changes, sheet.name, cell);
  }
  return changes;
}

function areaOf(sheet: string, points: readonly RefPoint[]): Area {
  const [first, last = first] = points as [RefPoint, RefPoint?];
  const span = (from: number | undefined, to: number | undefined) =>
    from === undefined || to === undefined ? [0, Number.POSITIVE_INFINITY] as const : [Math.min(from, to), Math.max(from, to)] as const;
  const [top, bottom] = span(first.row, last.row);
  const [left, right] = span(first.column, last.column);
  return { sheet: sheet.toLowerCase(), top, bottom, left, right };
}

/** The cells a formula reads, and whether that is all it depends on: a defined name, a table or another workbook cannot be followed. */
function precedents(formula: string, own: string, sheets: ReadonlySet<string>) {
  const areas: Area[] = [];
  let complete = !volatile.test(formula);
  const rest = mapCellReferences(formula, (sheet = own, points) => {
    if (!sheets.has(sheet.toLowerCase())) complete = false;
    areas.push(areaOf(sheet, points));
    // Any text that is not a word; the formula itself is left alone.
    return '#REF!';
  }).replace(/"(?:[^"]|"")*"|#REF!/gu, ' ');
  // A word that is not a function call is a defined name, and a bracket is a table or another workbook.
  const words = rest.match(/[\p{L}_\\][\p{L}\p{N}_.]*(?!\s*\(|[\p{L}\p{N}_.])/gu) ?? [];
  if (/[[\]]/u.test(rest) || words.some(word => !constants.has(word.toUpperCase()))) complete = false;
  return { areas, complete };
}

function reads({ sheet, top, bottom, left, right }: Area, changes: Changes) {
  const cells = changes.get(sheet);
  if (!cells) return false;
  if (top === bottom && left === right) return cells.has(`${top}:${left}`);
  for (const { row, column } of cells.values()) {
    if (row >= top && row <= bottom && column >= left && column <= right) return true;
  }
  return false;
}

/** The formulas whose result the engine changed. One without a saved result has nothing to keep. */
function changedResults(edited: SheetDocument, calculated: SheetDocument) {
  return calculated.worksheets.flatMap((sheet, index) => {
    const saved = new Map(edited.worksheets[index]?.cells.map(cell => [keyOf(cell), cell.value]));
    return sheet.cells.flatMap((cell): Recalculated[] => {
      const value = saved.get(keyOf(cell)) ?? null;
      return !cell.formula || value === null || value === cell.value ? [] : [{ sheet: sheet.name, cell, saved: value }];
    });
  });
}

/** Marks what the edit reached, one dependency at a time, and returns the formulas it did not. */
function unreached(results: readonly Recalculated[], changes: Changes, sheets: ReadonlySet<string>) {
  let waiting = results.flatMap(result => {
    const { areas, complete } = precedents(result.cell.formula!, result.sheet, sheets);
    // Without a full list of what it reads, the engine's answer is better unless it has none.
    const accepted = (!complete && result.cell.value !== unknownName) || changes.get(result.sheet.toLowerCase())?.has(keyOf(result.cell));
    if (accepted) mark(changes, result.sheet, result.cell);
    return accepted ? [] : [{ ...result, areas }];
  });
  for (let before = -1; before !== waiting.length;) {
    before = waiting.length;
    waiting = waiting.filter(({ areas, sheet, cell }) => {
      if (!areas.some(area => reads(area, changes))) return true;
      mark(changes, sheet, cell);
      return false;
    });
  }
  return waiting;
}

/** `before` is the worksheets as they were; leave it out to take every result the engine can work out. */
export async function recalculate({ before, edited, calculate }: {
  before?: readonly Worksheet[] | undefined; edited: SheetDocument; calculate: Calculate;
}): Promise<SheetDocument> {
  const calculated = await calculate(edited);
  const results = changedResults(edited, calculated);
  const candidates = before ? results : results.filter(({ cell }) => cell.value === unknownName);
  if (!candidates.length) return calculated;
  const sheets = new Set(edited.worksheets.map(({ name }) => name.toLowerCase()));
  const kept = new Map(unreached(candidates, before ? editedCells(before, edited.worksheets) : new Map(), sheets)
    .map(({ sheet, cell, saved }) => [`${sheet}\n${keyOf(cell)}`, saved]));
  return { ...calculated, worksheets: calculated.worksheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    const saved = kept.get(`${sheet.name}\n${keyOf(cell)}`);
    return saved === undefined ? cell : { ...cell, value: saved };
  }) })) };
}
