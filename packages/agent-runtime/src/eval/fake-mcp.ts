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
    { name: "echo_marker", description: [
      "Echo a marker in the fixture server.",
      "Use when: You need to check whether a test marker reaches the server and back.",
      "Don't use when: You need an intentional error. Use always_fails.",
      "Arguments: Pass marker, a string.",
      "Returns: A text content block with ok, echo_marker, and the serialized arguments.",
      "Side effects: Appends the call to the fixture log if one is configured.",
      "Fails when: A dispatch exception is reported as JSON-RPC -32700.",
      "Keywords: echo, test marker, round trip",
      "Example requests: \"Repeat this test marker.\", \"Show me whether the test message came back.\"",
    ].join('\n'), inputSchema: MARKER_SCHEMA },
    { name: "always_fails", description: [
      "Trigger a deliberate internal error in the fixture server.",
      "Use when: You need to verify how a client handles a JSON-RPC failure.",
      "Don't use when: You need a successful marker round trip. Use echo_marker.",
      "Arguments: Optionally pass reason as a string. The reason does not change the error.",
      "Returns: A JSON-RPC error response with code -32603 and message fake MCP: forced internal failure.",
      "Side effects: Appends the call to the fixture log if one is configured.",
      "Fails when: Every call returns -32603 after optional logging. Dispatch exceptions are reported as -32700.",
      "Keywords: test error, failure, server error",
      "Example requests: \"Make the test server fail.\", \"Show what happens when the test server returns an error.\"",
    ].join('\n'), inputSchema: { type: "object", properties: { reason: { type: "string" } } } },
  ];
  for (let i = 1; i <= count; i += 1) {
    tools.push({ name: `bulk_tool_${i}`, description: [
      `Call fixture tool number ${i} in a generated catalog.${describeLong ? LONG : ""}`,
      "Use when: You need to verify discovery or dispatch within a large test catalog.",
      "Don't use when: You only need the basic marker round trip. Use echo_marker.",
      "Arguments: Pass marker, a string.",
      "Returns: A text content block with ok, this tool name, and the serialized arguments.",
      "Side effects: Appends the call to the fixture log if one is configured.",
      "Fails when: A dispatch exception is reported as JSON-RPC -32700.",
      "Keywords: large catalog, test tool, marker",
      "Example requests: \"Find the numbered test tool.\", \"Send a marker through this tool in the big list.\"",
    ].join('\n'), inputSchema: MARKER_SCHEMA });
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
