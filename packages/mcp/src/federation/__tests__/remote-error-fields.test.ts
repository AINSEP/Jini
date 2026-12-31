import { expect, test } from "vitest";
import { McpProtocolError, remoteError } from "../mcp-protocol.js";
import { connectMcpHttpSession } from "../adapter.http.js";
import { defaultFederationMessages } from "../messages.js";
import { ScriptedMcpHttpExchange } from "../testing/index.js";

const CANARY = "canary-secret-token-value";

test("a remote JSON-RPC error keeps its numeric code and scrubbed data beside the unchanged message", async () => {
  const exchange = new ScriptedMcpHttpExchange({ respond: ({ request }) => {
    if (request.message?.method === "notifications/initialized") return { status: 202, body: "" };
    if (request.message?.method === "initialize") return { body: { jsonrpc: "2.0", id: request.message.id, result: { protocolVersion: "2025-06-18", serverInfo: { name: "s", version: "1" }, capabilities: {} } } };
    return { body: { jsonrpc: "2.0", id: request.message?.id, error: { code: -32602, message: "bad input", data: { field: "name", echoed: CANARY } } } };
  } });
  const session = await connectMcpHttpSession({ messages: defaultFederationMessages, exchange, spec: { url: "https://mcp.example.test/mcp", headers: { Authorization: `Bearer ${CANARY}` } },
    clientInfo: { name: "c", version: "1" }, requestTimeoutMs: 1000, bearerToken: () => undefined });
  const error = await session.callTool({ name: "t", arguments: {} }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(McpProtocolError);
  expect(error).toMatchObject({ message: "mcp-federation: remote returned JSON-RPC error -32602: bad input", remoteCode: -32602, remoteData: { field: "name" } });
  expect(JSON.stringify((error as McpProtocolError).remoteData)).not.toContain(CANARY);
  await session.close({});
});

test("a missing or non-numeric remote code leaves the fields unset", () => {
  const error = remoteError({ error: { code: "x" as never }, secrets: [] });
  expect([error.remoteCode, error.remoteData, error.message]).toEqual([undefined, undefined, "mcp-federation: remote returned JSON-RPC error x: (no message)"]);
});
