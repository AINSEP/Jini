import { setImmediate } from "node:timers/promises";
import { findColumn, frameOf, type Frame } from "./frame.js";
import type { ColumnInfo, LoadedTable } from "./loaded-table.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

/** Numbers with more distinct values than this are split into ten ranges. */
const maxExactNumbers = 10;
const maxTextLevels = 50;
const maxLevelsShown = 10;
const maxColumnsShown = 30;

export interface LevelSignal { value: string; rows: number; average: number; lift?: number }
export interface ColumnSignal { column: string; heldOut: number | null; correlation?: number; levels: LevelSignal[] }
export interface Signals {
  table: string; target: string; positive?: string; measure: "auc" | "r2"; rowCount: number; average: number;
  columns: ColumnSignal[]; skipped: { column: string; reason: string }[];
}

interface Outcome { binary: boolean; values: number[]; rows: number[]; positive?: string }

const round = (value: number) => Number(value.toPrecision(4));
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function positiveValue(required: { cells: Cell[]; distinct: Cell[]; positive?: string | undefined }): Result<Cell> {
  const { distinct, positive, cells } = required;
  if (positive !== undefined) {
    const found = distinct.find(value => String(value) === positive);
    return found === undefined ? fail({ code: "bad_target", message: "\"positive\" must be one of the target values: " + distinct.join(", ").slice(0, 200) + "." }) : { ok: true, value: found };
  }
  const [first, second] = distinct as [Cell, Cell];
  if (typeof first === "number" && typeof second === "number") return { ok: true, value: Math.max(first, second) };
  const firstCount = cells.filter(cell => cell === first).length;
  return { ok: true, value: firstCount * 2 < cells.filter(cell => cell !== null).length ? first : second };
}

function outcomeOf(required: { frame: Frame; column: ColumnInfo; positive?: string | undefined }): Result<Outcome> {
  const cells = required.frame.data[required.column.id]!;
  const rows = cells.flatMap((cell, index) => (cell === null ? [] : [index]));
  const distinct = [...new Set(rows.map(index => cells[index]!))];
  if (rows.length < 4 || distinct.length < 2) return fail({ code: "bad_target", message: "Target \"" + required.column.name + "\" needs at least 4 filled rows and 2 different values." });
  if (distinct.length === 2) {
    const positive = positiveValue({ cells, distinct, positive: required.positive });
    if (!positive.ok) return positive;
    return { ok: true, value: { binary: true, rows, positive: String(positive.value), values: rows.map(index => Number(cells[index] === positive.value)) } };
  }
  if (required.column.type !== "number") return fail({ code: "bad_target", message: "Target \"" + required.column.name + "\" must have two values or be a number column." });
  return { ok: true, value: { binary: false, rows, values: rows.map(index => cells[index] as number) } };
}

function numberRanges(required: { cells: Cell[] }): (cell: Cell) => string {
  const sorted = required.cells.filter((cell): cell is number => typeof cell === "number").sort((a, b) => a - b);
  const edges = [...new Set(Array.from({ length: 9 }, (_, index) => sorted[Math.floor((sorted.length * (index + 1)) / 10)]!))];
  return cell => {
    if (cell === null) return "(blank)";
    const above = edges.findIndex(edge => (cell as number) < edge);
    if (above === 0) return "below " + edges[0];
    return above < 0 ? edges[edges.length - 1] + " and up" : edges[above - 1] + " to under " + edges[above];
  };
}

/** The group each row falls in, or why the column can't be grouped. */
function levelsOf(required: { column: ColumnInfo; cells: Cell[] }): { levels: string[] } | { reason: string } {
  const { column, cells } = required;
  const distinct = new Set(cells.filter(cell => cell !== null)).size;
  if (distinct < 2) return { reason: "only one value" };
  if (column.type !== "number" && distinct > maxTextLevels) return { reason: "more than " + maxTextLevels + " different values" };
  const level = column.type === "number" && distinct > maxExactNumbers
    ? numberRanges({ cells })
    : (cell: Cell) => (cell === null ? "(blank)" : String(cell).slice(0, 80));
  return { levels: cells.map(level) };
}

function totals(required: { levels: string[]; values: number[] }) {
  const found = new Map<string, { rows: number; sum: number }>();
  required.levels.forEach((level, index) => {
    const entry = found.get(level) ?? { rows: 0, sum: 0 };
    found.set(level, { rows: entry.rows + 1, sum: entry.sum + required.values[index]! });
  });
  return found;
}

/** Area under the ROC curve from average ranks, so tied scores count half. */
function auc(required: { scores: number[]; values: number[] }): number | null {
  const order = required.scores.map((score, index) => ({ score, value: required.values[index]! })).sort((a, b) => a.score - b.score);
  let rankSum = 0;
  for (let start = 0, end = 0; start < order.length; start = end) {
    while (end < order.length && order[end]!.score === order[start]!.score) end++;
    for (let index = start; index < end; index++) rankSum += order[index]!.value * ((start + end + 1) / 2);
  }
  const positives = required.values.reduce((sum, value) => sum + value, 0);
  const negatives = order.length - positives;
  return positives && negatives ? round((rankSum - (positives * (positives + 1)) / 2) / (positives * negatives)) : null;
}

function r2(required: { scores: number[]; values: number[]; baseline: number }): number | null {
  const { scores, values, baseline } = required;
  const total = values.reduce((sum, value) => sum + (value - baseline) ** 2, 0);
  return total ? round(1 - values.reduce((sum, value, index) => sum + (value - scores[index]!) ** 2, 0) / total) : null;
}

/** A fixed hash (the 32-bit murmur finalizer), so the split ignores row order and repeats. */
function inTraining(index: number) {
  let hash = Math.imul(index ^ (index >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) & 1) === 0;
}

/** Whether a half can fit or score: not empty, and holding both values of a two-value target. */
function usable(required: { values: number[]; binary: boolean }) {
  return required.values.length > 0 && (!required.binary || new Set(required.values).size === 2);
}

/** Fit each group's average on half the rows, then score the rows left out. */
function heldOut(required: { levels: string[]; values: number[]; binary: boolean }): number | null {
  const { levels, values, binary } = required;
  const train = { levels: levels.filter((_, index) => inTraining(index)), values: values.filter((_, index) => inTraining(index)) };
  const test = values.filter((_, index) => !inTraining(index));
  if (!usable({ values: train.values, binary }) || !usable({ values: test, binary })) return null;
  const fitted = totals(train);
  const baseline = mean(train.values);
  const scores = levels.filter((_, index) => !inTraining(index)).map(level => {
    const entry = fitted.get(level);
    return entry ? entry.sum / entry.rows : baseline;
  });
  return binary ? auc({ scores, values: test }) : r2({ scores, values: test, baseline });
}

function pearson(required: { cells: Cell[]; values: number[] }): number | undefined {
  const pairs = required.cells.flatMap((cell, index) => (typeof cell === "number" ? [[cell, required.values[index]!] as const] : []));
  if (pairs.length < 2) return undefined;
  const meanX = mean(pairs.map(([x]) => x));
  const meanY = mean(pairs.map(([, y]) => y));
  let both = 0; let squareX = 0; let squareY = 0;
  for (const [x, y] of pairs) {
    both += (x - meanX) * (y - meanY); squareX += (x - meanX) ** 2; squareY += (y - meanY) ** 2;
  }
  return squareX && squareY ? round(both / Math.sqrt(squareX * squareY)) : undefined;
}

function columnSignal(required: { column: ColumnInfo; cells: Cell[]; levels: string[]; outcome: Outcome; average: number }): ColumnSignal {
  const { column, cells, levels, outcome, average } = required;
  const shown = [...totals({ levels, values: outcome.values })]
    .map(([value, { rows, sum }]) => ({ value, rows, average: round(sum / rows), ...(average ? { lift: round(sum / rows / average) } : {}) }))
    .sort((a, b) => b.average - a.average).slice(0, maxLevelsShown);
  const correlation = column.type === "number" ? pearson({ cells, values: outcome.values }) : undefined;
  return { column: column.name, heldOut: heldOut({ levels, values: outcome.values, binary: outcome.binary }), ...(correlation === undefined ? {} : { correlation }), levels: shown };
}

/** Rank every other column by how well it alone predicts the target on rows it was not fitted on.
 * @complexity O(columns x rows log rows); other tool calls run between columns.
 */
export async function rankColumns(required: { loaded: LoadedTable; target: string; positive?: string | undefined; signal: AbortSignal }): Promise<Result<Signals>> {
  const frame = frameOf({ loaded: required.loaded });
  const target = findColumn({ frame, name: required.target });
  if (!target.ok) return target;
  const outcome = outcomeOf({ frame, column: target.value, positive: required.positive });
  if (!outcome.ok) return outcome;
  const { rows, values, binary, positive } = outcome.value;
  const average = mean(values);
  const columns: ColumnSignal[] = [];
  const skipped: Signals["skipped"] = [];
  for (const column of frame.columns) {
    if (column === target.value) continue;
    await setImmediate();
    required.signal.throwIfAborted();
    const cells = rows.map(index => frame.data[column.id]![index] ?? null);
    const grouped = levelsOf({ column, cells });
    if ("reason" in grouped) skipped.push({ column: column.name, reason: grouped.reason });
    else columns.push(columnSignal({ column, cells, levels: grouped.levels, outcome: outcome.value, average }));
  }
  columns.sort((a, b) => (b.heldOut ?? -Infinity) - (a.heldOut ?? -Infinity));
  return { ok: true, value: {
    table: required.loaded.name, target: target.value.name, ...(positive === undefined ? {} : { positive }),
    measure: binary ? "auc" : "r2", rowCount: rows.length, average: round(average),
    columns: columns.slice(0, maxColumnsShown), skipped: skipped.slice(0, maxColumnsShown),
  } };
}
