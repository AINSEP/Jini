import { Validator, type Schema } from "@cfworker/json-schema";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { createSpreadsheetEngine } from "./engine.js";
import { createExportDownload, fitsInlineResult } from "./export-chunks.js";
import { exportResult, exportSqlResult } from "./export.js";
import { fail } from "./types.js";

const table = { type: "string", description: "Loaded table name. Omit when exactly one table is loaded.", minLength: 1, maxLength: 60 };
const steps = {
  type: "array", maxItems: 12,
  description: "Up to 12 ordered steps. Each object has one key: filter, derive, aggregate, join, pivot, orderby, limit or select.",
  items: { type: "object", minProperties: 1, maxProperties: 1 },
};
const attachment = {
  type: "string", minLength: 12, maxLength: 256, pattern: "^attachment:",
  description: "Full ID of a chat attachment granted to the current run, including its attachment: prefix, for example attachment:<id>.",
};
const sheet = { type: "string", minLength: 1, maxLength: 31, description: "Exact XLS or XLSX worksheet name. Defaults to the first worksheet." };
const sql = { type: "string", minLength: 1, description: "One read-only SQL statement over the worksheet named sheet. Use the configured SQL engine's dialect." };
const fileName = { type: "string", minLength: 1, maxLength: 220, pattern: "^[^/\\\\\u0000-\u001F]+$", description: "Download filename. The format extension is appended if needed." };
const source = { table, jiniAttachmentId: attachment, sheet };
const newTable = { ...table, description: "Name for the loaded table. Defaults to the attachment filename without its extension." };
const offset = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "Zero-based result offset. Pass nextOffset from the previous page." };
const exportId = { type: "string", minLength: 36, maxLength: 36, description: "Opaque download ID returned for a chunked export." };
const format = { type: "string", enum: ["csv", "json"], description: "Download format, CSV or JSON." };

function schema(properties: Record<string, object>, required: string[], example: object): Tool["inputSchema"] {
  return { type: "object", properties, required, additionalProperties: false, examples: [example] };
}

function tool(input: {
  name: string; title: string; summary: string; use: string; near: string; arguments: string;
  returns: string; effect: string; fails: string; keywords: string[]; queries: string[];
  inputSchema: Tool["inputSchema"]; write?: boolean;
}): Tool {
  return {
    name: input.name, title: input.title,
    description: [
      input.summary, "Use when: " + input.use, "Don't use when: " + input.near,
      "Arguments: " + input.arguments, "Returns: " + input.returns,
      "Side effects: " + input.effect, "Fails when: " + input.fails,
    ].join("\n"),
    inputSchema: input.inputSchema,
    annotations: { readOnlyHint: !input.write, destructiveHint: Boolean(input.write), openWorldHint: false },
    _meta: { "jini.ai/search": { summary: input.summary, keywords: input.keywords, queries: input.queries } },
  };
}

export const tools = [
  tool({
    name: "spreadsheet_load", title: "Load a spreadsheet attachment",
    summary: "Open a chat attachment as a named table to analyze CSV, TSV, XLS, XLSX or JSON.",
    use: "The user attached a CSV, TSV, XLS, XLSX or JSON file to analyze.",
    near: "The table is already loaded. Use spreadsheet_describe to inspect it.",
    arguments: "Use the opaque ID shown with the chat upload. Excel files use the named or first worksheet. JSON uses an array of row objects.",
    returns: "The table name for subsequent calls, row count, and column names and types.",
    effect: "Creates or replaces one in-memory table for this plugin session.",
    fails: "Attachment failures include attachment_unavailable, bad_file, xls_unavailable, too_large (100 MiB), too_many_rows (1,000,000), too_many_columns (16,384) and too_many_tables (32).",
    keywords: ["upload", "attachment", "open", "import", "csv", "tsv", "xlsx", "excel", "json", "sheet", "analyze my csv"],
    queries: ["open the Excel file I attached", "analyze my csv", "import this JSON spreadsheet"],
    inputSchema: schema({ jiniAttachmentId: attachment, table: newTable, sheet }, ["jiniAttachmentId"], { jiniAttachmentId: "attachment:example", table: "sales" }),
    write: true,
  }),
  tool({
    name: "spreadsheet_tables", title: "List loaded spreadsheet tables", summary: "Find the names and sizes of loaded spreadsheet tables.",
    use: "You need to choose a loaded table, including the right-hand table for a join.",
    near: "You need columns or a sample. Use spreadsheet_describe.",
    arguments: "Call without arguments to list the current session's tables.",
    returns: "A tables array with each table's name and rowCount.",
    effect: "Reads table inventory.", fails: "Unexpected inputs produce bad_input. An empty session returns an empty list.",
    keywords: ["list", "tables", "inventory", "names", "datasets", "loaded", "sheets", "available"],
    queries: ["what tables are open", "list my loaded files", "which datasets can I join"],
    inputSchema: schema({}, [], {}),
  }),
  tool({
    name: "spreadsheet_describe", title: "Profile a loaded spreadsheet", summary: "Summarize a spreadsheet’s worksheets, column types, sample rows and statistics.",
    use: "You need the exact headers, data types, missing counts or value distribution before querying.",
    near: "You need calculated or filtered rows. Use spreadsheet_query.",
    arguments: "Use a loaded table name or an attachment ID and optional XLS or XLSX worksheet name.",
    returns: "Worksheet names when available, row count, up to five sample rows and a profile for each column.",
    effect: "Reads the selected table.", fails: "The table is missing (no_table) or ambiguous (which_table).",
    keywords: ["columns", "headers", "types", "sample", "summary", "summarize spreadsheet", "statistics", "profile", "blank", "average"],
    queries: ["what columns are in sales", "summarize spreadsheet", "how many cells are blank"],
    inputSchema: schema(source, [], { table: "sales" }),
  }),
  tool({
    name: "spreadsheet_query", title: "Analyze loaded spreadsheet rows", summary: "Group by columns, pivot results, or calculate conversion rate by month with a table query.",
    use: "You want totals by category, a computed percentage, or rows that match another table.",
    near: "You need a CSV or JSON download. Use spreadsheet_export.",
    arguments: "Use a loaded table or granted attachment. Pass recipe steps, or a single read-only SQL query over sheet using the configured SQL engine.",
    returns: "Ordered columns, rows and a truncated flag. Recipes return up to 200 rows and a total count; SQL pages return up to 100 rows. Pass nextOffset as offset to continue. Use a stable ordering for SQL.",
    effect: "Reads an in-memory view of the selected worksheet.", fails: "An invalid step or missing column reports its step number. Oversized joins return join_too_large.",
    keywords: ["filter", "derive", "calculate", "group by", "sum", "average", "join", "pivot", "conversion rate by month", "sort", "rollup", "top"],
    queries: ["group by channel and total sales", "pivot orders by month", "conversion rate by month"],
    inputSchema: {
      ...schema({ ...source, steps, sql, offset }, [], { table: "sales", steps: [{ orderby: [{ column: "Revenue", desc: true }] }] }),
      oneOf: [{ required: ["steps"] }, { required: ["sql"] }],
    },
  }),
  tool({
    name: "spreadsheet_signals", title: "Rank columns against a target", summary: "Rank which columns best predict a chosen target column.",
    use: "The user asks which fields predict, drive or correlate with an outcome, or what the strongest signals are.",
    near: "You need totals or averages for known fields. Use spreadsheet_query.",
    arguments: "target names the outcome column: two values, or a number. positive picks the value counted as a hit; it defaults to the larger number or the rarer text.",
    returns: "Columns ordered by heldOut (AUC for two values, 0.5 is chance; R2 for numbers, 0 is chance), with correlation and lift per value. Each column is scored alone, not as a combined model.",
    effect: "Reads the table and returns statistics without changing it.",
    fails: "An unknown target column, a target with one value, or a text target with more than two values.",
    keywords: ["predict", "correlation", "lift", "feature importance", "drivers", "signals", "auc", "target", "rank"],
    queries: ["which columns predict churn", "what are the most important signals", "what drives revenue"],
    inputSchema: schema({ ...source, target: { type: "string", minLength: 1, maxLength: 256, description: "Outcome column name." },
      positive: { type: "string", maxLength: 256, description: "Target value counted as a hit." } }, ["target"], { table: "customers", target: "churned" }),
  }),
  tool({
    name: "spreadsheet_export", title: "Export a spreadsheet result", summary: "Serialize a loaded table or query result to CSV or JSON.",
    use: "The user wants to save the result of their spreadsheet analysis.",
    near: "You need a small preview in chat. Use spreadsheet_query.",
    arguments: "Pass the preview recipe or SQL query, or omit both for the whole table. Pass fileName to name the download.",
    returns: "A filename, mediaType, text data and rowCount. For a large download, concatenate data from each call with the returned exportId and nextOffset as offset.",
    effect: "Reads the query result and returns downloadable file content.",
    fails: "An invalid recipe reports its step number. Recipes over 1,000,000 rows or results over 100 MiB return export_too_large. Replaced or expired chunked downloads return export_expired.",
    keywords: ["export", "download", "save", "file", "csv", "json", "serialize", "extract", "spreadsheet"],
    queries: ["download the filtered rows as CSV", "export the pivot results", "give me the table as JSON"],
    inputSchema: {
      ...schema({ ...source, steps, sql, format, fileName, exportId, offset }, [], { table: "sales", format: "csv" }),
      oneOf: [
        { required: ["format"], not: { anyOf: [{ required: ["steps", "sql"] }, { required: ["exportId"] }, { required: ["offset"] }] } },
        { required: ["exportId", "offset"], maxProperties: 2 },
      ],
    },
  }),
];

const validators = new Map(tools.map(item => [item.name, new Validator(item.inputSchema as Schema)]));

type Engine = ReturnType<typeof createSpreadsheetEngine>;
const downloads = new WeakMap<Engine, ReturnType<typeof createExportDownload>>();
function downloadFor(engine: Engine) {
  const active = downloads.get(engine);
  if (active) return active;
  const download = createExportDownload();
  downloads.set(engine, download);
  return download;
}

type Input = {
  table?: string; jiniAttachmentId?: string; sheet?: string; steps?: unknown; sql?: string; offset?: number;
  format?: "csv" | "json"; fileName?: string; exportId?: string; target?: string; positive?: string;
};

function attachmentInput(input: Input, raw: unknown, maxBytes: number) {
  const file = raw as { id?: unknown; name?: unknown; base64?: unknown } | undefined;
  // Attachment bytes are accepted only in the generic federation metadata on the matching call.
  if (!file || file.id !== input.jiniAttachmentId || typeof file.name !== "string" || typeof file.base64 !== "string") {
    return fail({ code: "attachment_unavailable", message: "Select a chat attachment granted to the current run." });
  }
  if (file.base64.length > Math.ceil(maxBytes / 3) * 4) return fail({ code: "too_large", message: `The attachment exceeds the ${maxBytes}-byte limit.` });
  const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9 _.-]/g, "_");
  const safeName = /^[A-Za-z0-9]/.test(stem) ? stem : "table_" + stem;
  return { ok: true as const, value: {
    name: input.table ?? safeName.slice(0, 60), bytes: Buffer.from(file.base64, "base64"), fileName: file.name, sheet: input.sheet,
  } };
}

async function selected(engine: Engine, input: Input, metadata: unknown) {
  if (input.jiniAttachmentId === undefined) {
    // Worksheet selection is tied to the attachment. A named table already has a selected worksheet.
    if (input.sheet !== undefined) return fail({ code: "bad_sheet", message: "Supply jiniAttachmentId to select an XLS or XLSX worksheet." });
    return { ok: true as const, value: { table: input.table } };
  }
  if (input.table !== undefined) return fail({ code: "bad_input", message: "Choose an attachment ID or a loaded table name." });
  const attachment = attachmentInput(input, metadata, engine.maxAttachmentBytes);
  if (!attachment.ok) return attachment;
  const opened = await engine.open(attachment.value);
  return opened.ok ? { ok: true as const, value: { source: opened.value } } : opened;
}

function argumentBytes(args: unknown) {
  // Recipe schemas permit nested objects. Cap their serialized size before traversing them.
  // Measure just the remaining fields for a SQL request.
  const { sql, ...otherArgs } = (args ?? {}) as Record<string, unknown>;
  const limitedArgs = typeof sql === "string" ? otherArgs : args;
  return Buffer.byteLength(JSON.stringify(limitedArgs) ?? "");
}

/** Name the argument that failed, so the caller can correct it. */
function problems(errors: { keyword: string; instanceLocation: string; error: string }[]) {
  return errors.filter(({ keyword }) => keyword !== "properties").slice(0, 3)
    .map(({ instanceLocation, error }) => (instanceLocation.slice(2) || "arguments") + ": " + error).join(" ");
}

export async function invoke(engine: Engine, name: string, args: unknown, attachmentMetadata: unknown, signal: AbortSignal) {
  const validator = validators.get(name);
  if (!validator) return fail({ code: "unknown_tool", message: "Unknown spreadsheet tool." });
  if (argumentBytes(args) > 256 * 1024) {
    return fail({ code: "too_large", message: "Spreadsheet arguments exceed 256 KiB." });
  }
  // Validate the declared input before dispatching even when the MCP client skips validation.
  const checked = validator.validate(args);
  if (!checked.valid) return fail({ code: "bad_input", message: "Provide arguments matching the tool schema. " + problems(checked.errors) });
  const input = args as Input;
  if (name === "spreadsheet_load") {
    const file = attachmentInput(input, attachmentMetadata, engine.maxAttachmentBytes);
    return file.ok ? engine.load(file.value) : file;
  }
  if (name === "spreadsheet_tables") return { ok: true as const, value: { tables: engine.tables() } };
  // Continuations read a previously authorized export snapshot in this connector only.
  if (input.exportId !== undefined) return downloadFor(engine).read(input.exportId, input.offset!);
  const selection = await selected(engine, input, attachmentMetadata);
  if (!selection.ok) return selection;
  return analyze(engine, name, input, selection.value, signal);
}

async function analyze(engine: Engine, name: string, input: Input, selection: Parameters<Engine["describe"]>[0], signal: AbortSignal) {
  if (name === "spreadsheet_describe") return engine.describe(selection);
  if (name === "spreadsheet_signals") return engine.signals({ ...selection, target: input.target!, positive: input.positive, signal });
  if (name === "spreadsheet_query") {
    const page = { ...selection, offset: input.offset ?? 0 };
    return input.sql === undefined
      ? engine.query({ ...page, steps: input.steps, signal })
      : engine.querySql({ ...page, sql: input.sql, limit: 100, signal });
  }
  const output = { ...selection, ...(input.fileName === undefined ? {} : { fileName: input.fileName }), format: input.format!, signal };
  const file = input.sql === undefined
    ? await exportResult(engine, { ...output, steps: input.steps })
    : await exportSqlResult(engine, { ...output, sql: input.sql });
  // Use bounded MCP messages for large downloads, including control characters escaped by JSON.
  return file.ok && !fitsInlineResult(file.value.data) ? downloadFor(engine).start(file.value) : file;
}
