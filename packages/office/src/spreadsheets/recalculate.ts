import { mapCellReferences, type RefPoint } from './references.js';
import type { SheetCell, SheetDocument, Worksheet } from './ports.js';

/**
 * @file Recalculates after an edit and keeps the saved result of every formula the edit did not reach.
 * The engine works out the whole workbook each time. It answers #NAME? for a function or name it does not
 * know, and can differ from the file in the last digit, so its answer to an untouched formula is no news.
 */

type Calculate = (document: SheetDocument) => Promise<SheetDocument>;
type Area = { sheet: string; top: number; bottom: number; left: number; right: number };
type Place = { sheet: string; row: number; column: number };
type Recalculated = Place & { formula: string; result: SheetCell['value']; saved: SheetCell['value'] };

/** What the engine answers for a function or a defined name it does not know. */
const unknownName = '#NAME?';
/** Their result can change without any cell they name changing. */
const volatile = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|OFFSET|INDIRECT|CELL|INFO)\s*\(/iu;
const constants: ReadonlySet<string> = new Set(['TRUE', 'FALSE']);

const keyOf = ({ row, column }: Pick<SheetCell, 'row' | 'column'>) => `${row}:${column}`;
/** Worksheet names are unique without regard to case, and a formula can spell one either way. */
const placeKey = ({ sheet, row, column }: Place) => `${sheet.toLowerCase()}\n${row}:${column}`;

const sameContent = (first: SheetCell, second: SheetCell) => first.value === second.value && (first.formula ?? '') === (second.formula ?? '');

function editedCells(before: readonly Worksheet[], after: readonly Worksheet[]): Place[] {
  return after.flatMap(sheet => {
    const previous = before.find(({ name }) => name === sheet.name);
    const remaining = new Map(previous?.cells.map(cell => [keyOf(cell), cell]));
    const written = sheet.cells.filter(cell => {
      const old = remaining.get(keyOf(cell));
      remaining.delete(keyOf(cell));
      return !old || !sameContent(old, cell);
    });
    // What is left was removed.
    return [...written, ...remaining.values()].map(({ row, column }) => ({ sheet: sheet.name, row, column }));
  });
}

function areaOf(sheet: string, points: readonly RefPoint[]): Area {
  const [first, last = first] = points as [RefPoint, RefPoint?];
  const span = (from: number | undefined, to: number | undefined) =>
    from === undefined || to === undefined ? [0, Number.POSITIVE_INFINITY] as const : [Math.min(from, to), Math.max(from, to)] as const;
  const [top, bottom] = span(first.row, last.row);
  const [left, right] = span(first.column, last.column);
  return { sheet: sheet.toLowerCase(), top, bottom, left, right };
}

/** Whether a word is left that is not a function call, which makes it a defined name. */
function namesValue(text: string) {
  return [...text.matchAll(/[\p{L}_\\][\p{L}\p{N}_.]*/gu)].some(({ 0: word, index }) =>
    !constants.has(word.toUpperCase()) && !text.slice(index + word.length).trimStart().startsWith('('));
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
  // A bracket is a table or another workbook.
  if (/[[\]]/u.test(rest) || namesValue(rest)) complete = false;
  return { areas, complete };
}

const covers = ({ top, bottom, left, right }: Area, { row, column }: Place) => row >= top && row <= bottom && column >= left && column <= right;

/** Finds the waiting formulas that read a cell. Most references name one cell, so those are looked up and only ranges are scanned. */
function dependents(waiting: ReadonlyMap<Recalculated, readonly Area[]>) {
  const single = new Map<string, Recalculated[]>();
  const ranges = new Map<string, { area: Area; reader: Recalculated }[]>();
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const values = map.get(key);
    if (values) values.push(value);
    else map.set(key, [value]);
  };
  for (const [reader, areas] of waiting) {
    for (const area of areas) {
      if (area.top === area.bottom && area.left === area.right) add(single, placeKey({ sheet: area.sheet, row: area.top, column: area.left }), reader);
      else add(ranges, area.sheet, { area, reader });
    }
  }
  return (place: Place) => [...single.get(placeKey(place)) ?? [],
    ...(ranges.get(place.sheet.toLowerCase()) ?? []).filter(({ area }) => covers(area, place)).map(({ reader }) => reader)];
}

/** A formula with no saved result, or with an error for one, has nothing to keep. */
function worthKeeping(value: SheetCell['value']) {
  return value !== null && !(typeof value === 'string' && /^#[A-Z\d/]+[!?]?$/u.test(value));
}

/** The formulas whose result the engine changed. */
function changedResults(edited: SheetDocument, calculated: SheetDocument) {
  return calculated.worksheets.flatMap(({ name: sheet, cells }, index) => {
    const saved = new Map(edited.worksheets[index]?.cells.map(cell => [keyOf(cell), cell.value]));
    return cells.flatMap(({ row, column, formula, value: result }): Recalculated[] => {
      const value = saved.get(keyOf({ row, column })) ?? null;
      return !formula || value === result ? [] : [{ sheet, row, column, formula, result, saved: value }];
    });
  });
}

/** Takes every formula that reads a reached cell, directly or through another formula, off the waiting list. */
function removeReaders(reached: Place[], waiting: Map<Recalculated, readonly Area[]>) {
  const readersOf = dependents(waiting);
  // The list grows while it is walked: a formula the edit reached is a change to the ones that read it.
  for (const place of reached) {
    for (const reader of readersOf(place)) if (waiting.delete(reader)) reached.push(reader);
  }
}

/** Follows the edit from cell to cell and returns the formulas it did not reach. */
function unreached(results: readonly Recalculated[], edits: readonly Place[], sheets: ReadonlySet<string>) {
  const edited = new Set(edits.map(placeKey));
  const waiting = new Map<Recalculated, readonly Area[]>();
  const reached: Place[] = [...edits];
  for (const entry of results) {
    const { areas, complete } = precedents(entry.formula, entry.sheet, sheets);
    // Without a full list of what it reads, the engine's answer is better unless it has none.
    const answered = !complete && entry.result !== unknownName;
    if ([answered, !worthKeeping(entry.saved), edited.has(placeKey(entry))].some(Boolean)) reached.push(entry);
    else waiting.set(entry, areas);
  }
  removeReaders(reached, waiting);
  return [...waiting.keys()];
}

/** `before` is the worksheets as they were; leave it out to take every result the engine can work out. */
export async function recalculate({ before, edited, calculate }: {
  before?: readonly Worksheet[] | undefined; edited: SheetDocument; calculate: Calculate;
}): Promise<SheetDocument> {
  const calculated = await calculate(edited);
  const results = changedResults(edited, calculated);
  const candidates = before ? results : results.filter(({ result }) => result === unknownName);
  if (!candidates.length) return calculated;
  const sheets = new Set(edited.worksheets.map(({ name }) => name.toLowerCase()));
  const kept = new Map(unreached(candidates, before ? editedCells(before, edited.worksheets) : [], sheets)
    .map(entry => [placeKey(entry), entry.saved]));
  return { ...calculated, worksheets: calculated.worksheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    const saved = kept.get(placeKey({ sheet: sheet.name, ...cell }));
    return saved === undefined ? cell : { ...cell, value: saved };
  }) })) };
}
