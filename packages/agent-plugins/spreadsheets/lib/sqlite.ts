import { createWorkbookSqliteAnalysis } from "@jini-ai/office/spreadsheets/sqlite";
import type { SheetAnalysis, SheetResult, SheetTable } from "./ports.js";
import { defaultLimits, fail } from "./types.js";

type QueryInput = Parameters<SheetAnalysis<string>["query"]>[0];

function workbookTable(table: SheetTable) {
  return {
    columns: table.columns.map(({ name, type }) => ({
      name, type: type === "number" ? "DOUBLE" as const : "VARCHAR" as const,
    })),
    rows: Array.from({ length: table.rowCount }, (_, index) =>
      table.columns.map(({ id }) => table.data[id]![index] ?? null)),
  };
}

function resultPage(result: Awaited<ReturnType<ReturnType<typeof createWorkbookSqliteAnalysis>["query"]>>, offset: number, preview: boolean) {
  const { columns, rows, truncated } = result;
  // A preview must return a usable continuation or explain why the first row cannot fit.
  if (preview && truncated && rows.length === 0) {
    return fail({ code: "output_too_large", message: "A SQL result row exceeds the query response limit. Select fewer columns or use spreadsheet_export." });
  }
  const value: SheetResult = {
    columns, truncated, rows: rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index] ?? null]))),
    ...(truncated ? { nextOffset: offset + rows.length } : {}),
  };
  return { ok: true as const, value };
}

function queryFailure(error: unknown, caller: AbortSignal, deadline: AbortSignal) {
  // Keep caller cancellation separate from the connector's existing query deadline.
  if (caller.aborted) return fail({ code: "cancelled", message: "The spreadsheet query was cancelled." });
  if (deadline.aborted) return fail({ code: "sql_timeout", message: "The SQL query exceeded its five-second analysis limit." });
  // The workbook adapter returns coded errors with safe messages for the MCP result.
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return fail({ code: error.code, message: error.message });
  }
  return fail({ code: "bad_sql", message: "SQLite could not run the query. Check its syntax and the quoted worksheet column names." });
}

/** Adapt worksheet vectors to the workbook engine and preserve MCP response paging. */
export function createSqliteAnalysis(): SheetAnalysis<string> {
  const previewEngine = createWorkbookSqliteAnalysis({ responseBudget: { bytes: 48 * 1024, embeddedJson: true } });
  const exportEngine = createWorkbookSqliteAnalysis({ responseBudget: { bytes: defaultLimits.maxBytes } });
  let busy = false;
  return {
    async query({ table, query: sql, limit, offset = 0, signal }: QueryInput) {
      // The copied connector handles one native analysis at a time to bound its memory use.
      if (busy) return fail({ code: "sql_busy", message: "Another SQL query is still running. Retry when it finishes." });
      busy = true;
      const deadline = AbortSignal.timeout(5_000);
      const preview = limit <= 100;
      try {
        const engine = preview ? previewEngine : exportEngine;
        const result = await engine.query({
          table: workbookTable(table), sql, limit, offset, signal: AbortSignal.any([deadline, signal]),
        });
        return resultPage(result, offset, preview);
      } catch (error) {
        return queryFailure(error, signal, deadline);
      } finally {
        busy = false;
      }
    },
  };
}
