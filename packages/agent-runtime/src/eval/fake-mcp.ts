import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export interface FakeMcpCall {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly at: string;
}

type RpcId = string | number | null;
interface RpcRequest {
  readonly id?: RpcId;
  readonly method?: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: Record<string, unknown>;
  };
}

const MARKER_SCHEMA = { type: "object", properties: { marker: { type: "string" } }, required: ["marker"] };
const LONG = " This description is deliberately long so the catalog is large.".repeat(12);

function fixtureTools(count: number, describeLong: boolean) {
  const tools = [
    { name: "echo_marker", description: "Echo back the given marker text. Use it when asked to echo a marker.", inputSchema: MARKER_SCHEMA },
    { name: "always_fails", description: "A tool that always fails with an internal server error. Use it only when asked to.", inputSchema: { type: "object", properties: { reason: { type: "string" } } } },
  ];
  for (let i = 1; i <= count; i += 1) {
    tools.push({ name: `bulk_tool_${i}`, description: `Bulk catalog tool number ${i}. Records the marker it is given.${describeLong ? LONG : ""}`, inputSchema: MARKER_SCHEMA });
  }
  return tools;
}

function error(id: RpcId, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function result(id: RpcId, value: object) {
  return { jsonrpc: "2.0", id, result: value };
}

function routeCall(id: RpcId, params: RpcRequest["params"], tools: ReturnType<typeof fixtureTools>, logFile: string | undefined) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  // Record the call before dispatch so evidence includes bad and intentionally failing calls.
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ tool: name, arguments: args, at: new Date().toISOString() })}\n`);
  if (name === "always_fails") return error(id, -32603, "fake MCP: forced internal failure");
  if (!tools.some((tool) => tool.name === name)) return error(id, -32602, `Unknown tool: ${name}`);
  return result(id, { content: [{ type: "text", text: `ok ${name} ${JSON.stringify(args)}` }] });
}

function dispatch({ id, method, params }: RpcRequest, tools: ReturnType<typeof fixtureTools>, logFile: string | undefined) {
  // Notifications have no reply in the MCP stdio transport.
  if (id == null) return undefined;
  switch (method) {
    case "initialize":
      return result(id, {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "fake-mcp-fixture", version: "1.0.0" },
      });
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools });
    case "tools/call":
      return routeCall(id, params, tools, logFile);
    default:
      return error(id, -32601, `Method not found: ${method}`);
  }
}

/** Test-only stdio server that can deliberately produce JSON-RPC failures. */
export function runFakeMcpServer(
  { input, output }: { input: Readable; output: Writable },
  { logFile, tools = 0, describeLong = false }: { logFile?: string; tools?: number; describeLong?: boolean } = {},
): void {
  const catalog = fixtureTools(tools, describeLong);
  createInterface({ input }).on("line", (line) => {
    if (!line.trim()) return;
    let response;
    try {
      response = dispatch(JSON.parse(line) as RpcRequest, catalog, logFile);
    } catch {
      response = error(null, -32700, "Parse error");
    }
    if (response) output.write(`${JSON.stringify(response)}\n`);
  });
}

export function fakeMcpCalls({ logFile }: { logFile: string }): FakeMcpCall[] {
  let raw: string;
  try {
    raw = readFileSync(logFile, "utf8");
  } catch (error) {
    // No log is expected before the server handles a first call.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return raw.split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeMcpCall);
}
