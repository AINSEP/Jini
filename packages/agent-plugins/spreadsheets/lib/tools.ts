import { Validator, type Schema } from "@cfworker/json-schema";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { createSpreadsheetEngine } from "./engine.js";
import { exportResult } from "./export.js";
import { fail } from "./types.js";

const table = { type: "string", description: "Loaded table name. Omit when exactly one table is loaded.", minLength: 1, maxLength: 60 };
const steps = {
  type: "array", maxItems: 12,
  description: "Up to 12 ordered steps. Each object has one key: filter, derive, aggregate, join, pivot, orderby, limit or select.",
  items: { type: "object", minProperties: 1, maxProperties: 1 },
};
const attachment = {
  type: "string", minLength: 12, maxLength: 256, pattern: "^attachment:",
  description: "Opaque ID of a chat attachment granted to the current run.",
};
const newTable = { ...table, description: "Name for the loaded table. Defaults to the attachment filename without its extension." };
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
    summary: "Open a chat attachment as a named spreadsheet table.",
    use: "The user attached a CSV, TSV, XLSX or JSON file to analyze.",
    near: "The table is already loaded. Use spreadsheet_describe to inspect it.",
    arguments: "Use the opaque ID shown with the chat upload. XLSX uses the first worksheet. JSON uses an array of row objects.",
    returns: "The table name for subsequent calls, row count, and column names and types.",
    effect: "Creates or replaces one in-memory table for this plugin session.",
    fails: "The attachment is unavailable to the run, malformed, unsupported, oversized, or the table limit is reached.",
    keywords: ["upload", "attachment", "open", "import", "csv", "tsv", "xlsx", "excel", "json", "sheet", "analyze my csv"],
    queries: ["open the Excel file I attached", "analyze my csv", "import this JSON spreadsheet"],
    inputSchema: schema({ jiniAttachmentId: attachment, table: newTable }, ["jiniAttachmentId"], { jiniAttachmentId: "attachment:example", table: "sales" }),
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
    name: "spreadsheet_describe", title: "Profile a loaded spreadsheet", summary: "Inspect spreadsheet columns, types, sample rows and statistics.",
    use: "You need the exact headers, data types, missing counts or value distribution before querying.",
    near: "You need calculated or filtered rows. Use spreadsheet_query.",
    arguments: "Get the table name from spreadsheet_load or spreadsheet_tables.",
    returns: "Row count, five sample rows and a profile for each column.",
    effect: "Reads the selected table.", fails: "The table is missing (no_table) or ambiguous (which_table).",
    keywords: ["columns", "headers", "types", "sample", "summary", "summarize spreadsheet", "statistics", "profile", "blank", "average"],
    queries: ["what columns are in sales", "summarize spreadsheet", "how many cells are blank"],
    inputSchema: schema({ table }, [], { table: "sales" }),
  }),
  tool({
    name: "spreadsheet_query", title: "Analyze loaded spreadsheet rows", summary: "Filter, calculate, group, join, pivot or sort loaded spreadsheet rows.",
    use: "You want totals by category, a computed percentage, or rows that match another table.",
    near: "You need a CSV or JSON download. Use spreadsheet_export.",
    arguments: "Use headers from spreadsheet_describe and the recipe shapes in the plugin README. Derive takes JSON expressions.",
    returns: "Ordered columns, up to 200 rows, rowCount and a truncated flag.",
    effect: "Runs a recipe against an in-memory view.", fails: "An invalid step or missing column reports its step number. Oversized joins return join_too_large.",
    keywords: ["filter", "derive", "calculate", "group by", "sum", "average", "join", "pivot", "conversion rate by month", "sort", "rollup", "top"],
    queries: ["group by channel and total sales", "pivot orders by month", "conversion rate by month"],
    inputSchema: schema({ table, steps }, ["steps"], { table: "sales", steps: [{ orderby: [{ column: "Revenue", desc: true }] }] }),
  }),
  tool({
    name: "spreadsheet_export", title: "Export a spreadsheet result", summary: "Serialize a loaded table or query result to CSV or JSON.",
    use: "The user wants to save the result of their spreadsheet analysis.",
    near: "You need a small preview in chat. Use spreadsheet_query.",
    arguments: "Pass the same recipe used for the preview, or omit steps for the whole table.",
    returns: "A filename, mediaType, text data and rowCount.",
    effect: "Reads the recipe result and returns file content.",
    fails: "An invalid recipe reports its step number. Results over 5,000 rows or 512 KiB return export_too_large.",
    keywords: ["export", "download", "save", "file", "csv", "json", "serialize", "extract", "spreadsheet"],
    queries: ["download the filtered rows as CSV", "export the pivot results", "give me the table as JSON"],
    inputSchema: schema({ table, steps, format }, ["format"], { table: "sales", format: "csv" }),
  }),
];

const validators = new Map(tools.map(item => [item.name, new Validator(item.inputSchema as Schema)]));

type Engine = ReturnType<typeof createSpreadsheetEngine>;
type Input = { table?: string; jiniAttachmentId?: string; steps?: unknown; format?: "csv" | "json" };

function load(engine: Engine, input: Input, raw: unknown) {
  const file = raw as { id?: unknown; name?: unknown; base64?: unknown } | undefined;
  // Attachment bytes are accepted only in the generic federation metadata on the matching call.
  if (!file || file.id !== input.jiniAttachmentId || typeof file.name !== "string" || typeof file.base64 !== "string") {
    return fail({ code: "attachment_unavailable", message: "Select a chat attachment granted to the current run." });
  }
  if (file.base64.length > Math.ceil(4 * 1024 * 1024 / 3) * 4) return fail({ code: "too_large", message: "The attachment exceeds 4 MiB." });
  const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9 _.-]/g, "_");
  const safeName = /^[A-Za-z0-9]/.test(stem) ? stem : "table_" + stem;
  return engine.load({ name: input.table ?? safeName.slice(0, 60), bytes: Buffer.from(file.base64, "base64"), fileName: file.name });
}

export function invoke(engine: Engine, name: string, args: unknown, attachmentMetadata: unknown) {
  const validator = validators.get(name);
  if (!validator) return fail({ code: "unknown_tool", message: "Unknown spreadsheet tool." });
  // Recipe schemas permit nested objects. Cap their serialized size before traversing them.
  if (Buffer.byteLength(JSON.stringify(args) ?? "") > 256 * 1024) {
    return fail({ code: "too_large", message: "Spreadsheet arguments exceed 256 KiB." });
  }
  // Validate the declared input before dispatching even when the MCP client skips validation.
  if (!validator.validate(args).valid) return fail({ code: "bad_input", message: "Provide arguments matching the tool schema." });
  const input = args as Input;
  switch (name) {
    case "spreadsheet_load": return load(engine, input, attachmentMetadata);
    case "spreadsheet_tables": return { ok: true as const, value: { tables: engine.tables() } };
    case "spreadsheet_describe": return engine.describe(input);
    case "spreadsheet_query": return engine.query(input as Parameters<Engine["query"]>[0]);
    default: return exportResult(engine, { ...input, format: input.format! });
  }
}
