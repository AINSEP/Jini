import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createSpreadsheetEngine } from "./engine.js";
import { invoke, tools } from "./tools.js";

const engine = createSpreadsheetEngine({});
const server = new Server({ name: "spreadsheets", version: "0.1.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const result = await invoke(engine, params.name, params.arguments ?? {}, params._meta?.["jini.ai/chatAttachment"]);
  const value = result.ok ? result.value : { error: { code: result.code, message: result.message } };
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: !result.ok };
});

server.connect(new StdioServerTransport()).catch(error => {
  console.error("Spreadsheets MCP startup failed:", error);
  process.exitCode = 1;
});
