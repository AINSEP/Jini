import { table } from "arquero";
import { findColumn, frameOf, type Frame } from "./frame.js";
import { uniqueNames, type LoadedTable } from "./loaded-table.js";
import { fail, type Cell, type Result } from "./types.js";

function joinSize(left: Cell[], right: Cell[], outer: boolean): number {
  const counts = new Map<Cell, number>();
  for (const key of right) {
    // Blank keys do not match each other.
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return left.reduce<number>((sum, key) => sum + Math.max(outer ? 1 : 0, counts.get(key) ?? 0), 0);
}

export function joinStep(input: { frame: Frame; spec: unknown; tables: ReadonlyMap<string, LoadedTable>; maxRows: number; maxColumns: number }): Result<Frame> {
  const { frame, tables } = input;
  const spec = input.spec as { table?: string; left?: unknown; right?: unknown; kind?: unknown } | null;
  const target = tables.get(spec?.table ?? "");
  if (!target) return fail({ code: "no_table", message: "Join needs the name of a loaded right-hand table." });
  const kind = parseKind(spec?.kind);
  if (!kind.ok) return kind;
  return boundedJoin(input, target, spec!, kind.value);
}

function parseKind(kind: unknown): Result<boolean> {
  // Reject misspellings rather than changing the join's row membership.
  if (kind === undefined || kind === "inner") return { ok: true, value: false };
  if (kind === "left") return { ok: true, value: true };
  return fail({ code: "bad_join", message: "Join kind must be inner or left." });
}

function boundedJoin(input: { frame: Frame; maxRows: number; maxColumns: number }, target: LoadedTable, spec: { left?: unknown; right?: unknown }, outer: boolean): Result<Frame> {
  const { frame } = input;
  const right = frameOf({ loaded: target });
  const leftKey = findColumn({ frame, name: spec.left });
  const rightKey = findColumn({ frame: right, name: spec.right });
  if (!leftKey.ok) return leftKey;
  if (!rightKey.ok) return rightKey;
  const leftCells = frame.data[leftKey.value.id]!;
  const rightCells = right.data[rightKey.value.id]!;
  // Bound many-to-many expansion before Arquero allocates the result.
  if (joinSize(leftCells, rightCells, outer) > input.maxRows || frame.columns.length + right.columns.length > input.maxColumns) {
    return fail({ code: "join_too_large", message: "The join exceeds the table limits. Filter or select first." });
  }
  return { ok: true, value: joinFrames(frame, right, leftCells, rightCells, outer) };
}

function joinFrames(left: Frame, right: Frame, leftKeys: Cell[], rightKeys: Cell[], outer: boolean): Frame {
  const a = table({ key: leftKeys, leftRow: leftKeys.map((_, index) => index) });
  const b = table({ key: rightKeys, rightRow: rightKeys.map((_, index) => index) }).filter("d => d.key != null");
  const joined = outer ? a.join_left(b, ["key", "key"], [["leftRow"], ["rightRow"]]) : a.join(b, ["key", "key"], [["leftRow"], ["rightRow"]]);
  const names = uniqueNames({ header: [...left.columns, ...right.columns].map(column => column.name) });
  const data: Frame["data"] = {};
  const sides = [left, right].flatMap((frame, side) => {
    const indices = joined.array(side === 0 ? "leftRow" : "rightRow") as (number | undefined)[];
    return frame.columns.map(column => ({ column, cells: indices.map(index => index === undefined ? null : frame.data[column.id]![index] ?? null) }));
  });
  const columns = sides.map(({ column, cells }, index) => {
    const id = "c" + index;
    data[id] = cells;
    return { id, name: names[index]!, type: column.type };
  });
  return { columns, data, rowCount: joined.numRows(), nextId: columns.length };
}
