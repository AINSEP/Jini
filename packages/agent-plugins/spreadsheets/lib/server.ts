import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createDuckDbAnalysis } from "./duckdb.js";
import { createSqliteAnalysis } from "./sqlite.js";
import { createSpreadsheetEngine } from "./engine.js";
import { spreadsheetStdio } from "./stdio.js";
import { invoke, tools } from "./tools.js";

declare const SPREADSHEET_VERSION: string;

// The connector keeps its existing SQL adapter unless the host explicitly selects DuckDB.
const sqlAnalysis = process.env.SPREADSHEET_SQL_ENGINE === 'duckdb' ? createDuckDbAnalysis() : createSqliteAnalysis();
const engine = createSpreadsheetEngine({ sqlAnalysis });
const server = new Server({ name: "spreadsheets", version: SPREADSHEET_VERSION }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  const result = await invoke(engine, params.name, params.arguments ?? {}, params._meta?.["jini.ai/chatAttachment"], signal);
  const value = result.ok ? result.value : { error: { code: result.code, message: result.message } };
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: !result.ok };
});

server.connect(spreadsheetStdio()).catch(error => {
  console.error("Spreadsheets MCP startup failed:", error);
  process.exitCode = 1;
});
