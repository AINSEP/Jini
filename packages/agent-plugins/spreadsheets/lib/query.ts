import { joinStep } from "./join.js";
import { aggregateStep } from "./aggregate.js";
import { deriveStep } from "./derive.js";
import { filterStep } from "./filter.js";
import { frameRows, type Frame, type RowBudget } from "./frame.js";
import type { SheetTable } from "./ports.js";
import type { LoadedTable } from "./loaded-table.js";
import { limitStep, orderbyStep, pivotStep, selectStep } from "./shape.js";
import type { Result, Row } from "./types.js";
import { fail } from "./types.js";

const stepNames = ["filter", "derive", "aggregate", "orderby", "limit", "select", "pivot", "join"] as const;
const maxSteps = 12;
const previewBudget: RowBudget = {
  maxBytes: 48 * 1024,
  measure: (columns, row) => Buffer.byteLength(JSON.stringify(JSON.stringify(row ?? columns))) + 1,
};

export interface QueryOutput { columns: string[]; rows: Row[]; rowCount: number; truncated: boolean; nextOffset?: number }

const runners: Record<string, (required: { frame: Frame; value: unknown }) => Result<Frame>> = {
  filter: ({ frame, value }) => filterStep({ frame, conditions: value }),
  derive: ({ frame, value }) => deriveStep({ frame, items: value }),
  aggregate: ({ frame, value }) => aggregateStep({ frame, spec: value }),
  orderby: ({ frame, value }) => orderbyStep({ frame, keys: value }),
  limit: ({ frame, value }) => limitStep({ frame, count: value }),
  select: ({ frame, value }) => selectStep({ frame, names: value }),
  pivot: ({ frame, value }) => pivotStep({ frame, spec: value }),
};

function runStep(required: { frame: Frame; step: unknown; position: number; tables: ReadonlyMap<string, LoadedTable>; maxRows: number; maxColumns: number }): Result<Frame> {
  const step = required.step as Record<string, unknown> | null;
  const keys = step && typeof step === "object" && !Array.isArray(step) ? Object.keys(step) : [];
  if (keys.length !== 1 || !stepNames.includes(keys[0] as (typeof stepNames)[number]))
    return fail({ code: "bad_step", message: "Step " + (required.position + 1) + " must have exactly one key, one of: " + stepNames.join(", ") + "." });
  // Join is the only step that needs a second stored table and the expansion limits.
  if (keys[0] === "join") return joinStep({ ...required, spec: step!.join });
  return runners[keys[0]!]!({ frame: required.frame, value: step![keys[0]!] });
}

/** Run a recipe: an ordered list of single-key steps applied to a copy of the table. The stored table is never changed.
 * @complexity O(steps x rows), bounded by the load limits.
 * @example runQuery({ table, steps: [{ aggregate: { by: ["channel"], measures: [{ name: "spend", op: "sum", column: "cost" }] } }], resultRows: 200 })
 */
type RecipeInput = { table: SheetTable; steps: unknown; tables: ReadonlyMap<string, LoadedTable>; maxRows: number; maxColumns: number };

export function recipeFrame(required: RecipeInput): Result<Frame> {
  if (!Array.isArray(required.steps) || required.steps.length > maxSteps)
    return fail({ code: "bad_steps", message: "\"steps\" must be a list of up to " + maxSteps + " steps." });
  let frame: Frame = { ...required.table, nextId: required.table.columns.length };
  for (const [position, step] of required.steps.entries()) {
    const next = runStep({ ...required, frame, step, position });
    if (!next.ok) return { ok: false, code: next.code, message: "Step " + (position + 1) + ": " + next.message };
    // Derive, select and pivot may change width independently of the input width.
    if (next.value.columns.length > required.maxColumns) {
      return fail({ code: "too_many_columns", message: "Step " + (position + 1) + ": Result has too many columns." });
    }
    frame = next.value;
  }
  return { ok: true, value: frame };
}

export function runQuery(required: RecipeInput & { resultRows: number; offset?: number; budget?: RowBudget }): Result<QueryOutput> {
  const recipe = recipeFrame(required);
  if (!recipe.ok) return recipe;
  const frame = recipe.value;
  const columns = frame.columns.map(column => column.name);
  const budget = required.budget ?? previewBudget;
  if (budget.measure(columns) > (budget.maxBytes)) {
    return fail({ code: "output_too_large", message: "Result headers exceed the output byte limit. Select fewer columns." });
  }
  return queryPage(frame, required, columns, budget);
}

function queryPage(frame: Frame, input: { resultRows: number; offset?: number; budget?: RowBudget }, columns: string[], budget: RowBudget): Result<QueryOutput> {
  const offset = input.offset ?? 0;
  // Validate callers of the public engine as well as MCP schema users.
  if (!Number.isSafeInteger(offset) || offset < 0) return fail({ code: "bad_input", message: "Offset must be a nonnegative safe integer." });
  // A preview must advance even when a single row exceeds the normal page byte budget.
  const rows = frameRows({ frame, maxRows: input.resultRows, offset, budget });
  // A cursor cannot advance past a row too large to fit in a single MCP response.
  if (!input.budget && offset < frame.rowCount && rows.length === 0) {
    return fail({ code: "output_too_large", message: "A result row exceeds the query response limit. Select fewer columns or use spreadsheet_export." });
  }
  const nextOffset = offset + rows.length;
  const truncated = nextOffset < frame.rowCount;
  return { ok: true, value: { columns, rowCount: frame.rowCount, truncated, ...(truncated && rows.length ? { nextOffset } : {}), rows } };
}
