import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createConnection } from "node:net";
import { once } from "node:events";
import { expect, it } from "vitest";
import { startFakeModelServer, toolResultsIn } from "../fake-model.js";
import { fakeMcpCalls, runFakeMcpServer } from "../fake-mcp.js";

const call = { id: "call-1", name: "get_item", input: { item: 1 } };

it("serves named messages frames, keeps discovery out of the script and captures exhaustion", async () => {
  const protocol = "anthropic";
  const server = await startFakeModelServer({ protocol }, { turns: [{ text: "start", toolCalls: [call] }] });
  try {
    const models = await fetch(server.baseUrl + "/prefix/v1/models");
    expect(await models.json()).toEqual({ data: [], has_more: false });
    expect(server.remainingTurns()).toBe(1);
    const out = await fetch(server.baseUrl + "/prefix/v1/messages", { method: "POST" });
    expect(out.headers.get("content-type")).toBe("text/event-stream");
    const stream = await out.text();
    expect(stream.match(/^event: .*$/gm)).toEqual([
      "event: message_start", "event: content_block_start", "event: content_block_delta", "event: content_block_stop",
      "event: content_block_start", "event: content_block_delta", "event: content_block_stop",
      "event: message_delta", "event: message_stop",
    ]);
    expect(stream).toContain('"partial_json":"{\\"item\\":1}"');
    expect(stream).toContain('"stop_reason":"tool_use"');
    server.enqueue((request) => ({ text: toolResultsIn({ protocol, request }).map((result) => result.content).join("/") }));
    const follow = await fetch(server.baseUrl + "/v1/messages", {
      method: "POST",
      headers: { "x-fixture": "test" },
      body: JSON.stringify({ messages: [
        { content: "ignore" },
        { content: [{ type: "tool_result", tool_use_id: "call-1", content: [{ text: "ok" }, { n: 2 }], is_error: true }] },
        { content: [{ type: "tool_result", is_error: "true" }, { type: "text", text: "ignore" }] },
      ] }),
    });
    const followBody = await follow.text();
    expect(followBody).toContain('"text":"ok{\\"n\\":2}/"');
    expect(followBody).toContain('"stop_reason":"end_turn"');
    const [first, second] = server.generationRequests();
    if (!first || !second) throw new Error("expected both generation requests to be captured");
    expect(first.body).toBe(null);
    expect(second.headers["x-fixture"]).toBe("test");
    expect(toolResultsIn({ protocol, request: second })).toEqual([
      { toolUseId: "call-1", content: 'ok{"n":2}', isError: true },
      { toolUseId: "", content: "", isError: false },
    ]);
    const exhausted = await fetch(server.baseUrl + "/v1/messages", { method: "POST", body: "x".repeat(520) });
    expect(exhausted.status).toBe(500);
    expect(await exhausted.json()).toEqual({ type: "error", error: { type: "api_error", message: "fake model server: no scripted turn left for this request" } });
    expect(server.generationRequests().at(-1)?.body).toEqual({ __parseError: "x".repeat(500) });
    expect(server.allRequests()).toHaveLength(4);
  } finally {
    await server.close();
  }
});

it("emits a generate-content record, decodes function results and closes active connections", async () => {
  const protocol = "google";
  const server = await startFakeModelServer({ protocol });
  const port = Number(new URL(server.baseUrl).port);
  const socket = createConnection({ host: "127.0.0.1", port });
  const disconnected = once(socket, "close");
  try {
    await once(socket, "connect");
    socket.write("GET /slow HTTP/1.1\r\n");
    const models = await fetch(server.baseUrl + "/v1beta/models?limit=2");
    expect(await models.json()).toEqual({ models: [] });
    const missing = await fetch(server.baseUrl + "/missing");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: 500, message: "fake model server: unhandled GET /missing", status: "INTERNAL" } });
    server.enqueue({ text: "start", toolCalls: [call] });
    const generated = await fetch(server.baseUrl + "/v1beta/models/fake:streamGenerateContent?alt=sse", {
      method: "POST", body: JSON.stringify({ contents: [
        { parts: [{ text: "ignore" }, { functionResponse: { id: "1", response: { content: "fail", isError: true } } }] },
        { parts: [{ functionResponse: { response: { content: null, isError: 1 } } }] },
        {},
      ] }),
    });
    const raw = await generated.text();
    expect(raw.startsWith("data: ")).toBe(true);
    expect(JSON.parse(raw.slice(6))).toEqual({
      candidates: [{ content: { parts: [{ text: "start" }, { functionCall: { name: "get_item", id: "call-1", args: { item: 1 } } }], role: "model" }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    });
    const [request] = server.generationRequests();
    if (!request) throw new Error("expected the generation request to be captured");
    expect(toolResultsIn({ protocol, request })).toEqual([
      { toolUseId: "1", content: "fail", isError: true },
      { toolUseId: "", content: "null", isError: false },
    ]);
  } finally {
    await server.close();
    await disconnected;
  }
});

it("handles request-local fixture errors without losing subsequent turns", async () => {
  const server = await startFakeModelServer({ protocol: "google" }, { turns: [
    () => { throw new Error("broken script"); }, {},
  ] });
  try {
    const url = server.baseUrl + "/v1beta/models/unit:streamGenerateContent";
    const failed = await fetch(url, { method: "POST" });
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: {
      code: 500, message: "fake model server: scripted turn failed: Error: broken script", status: "INTERNAL",
    } });
    const success = await fetch(url, { method: "POST" });
    expect(JSON.parse((await success.text()).slice(6)).candidates[0].content.parts).toEqual([]);
  } finally {
    await server.close();
  }
});

it("speaks newline-delimited MCP with notifications, errors and a complete call log", async () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-mcp-"));
  const logFile = join(dir, "calls.jsonl");
  try {
    expect(fakeMcpCalls({ logFile })).toEqual([]);
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.on("data", (data: Buffer) => lines.push(data.toString()));
    const ended = once(input, "end");
    runFakeMcpServer({ input, output }, { logFile, tools: 300, describeLong: true });
    const requests = [
      { id: 0, method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { id: null, method: "ping" }, { method: "ping" },
      { id: 1, method: "ping" }, { id: 2, method: "tools/list" },
      { id: 3, method: "tools/call", params: { name: "echo_marker", arguments: { marker: "m" } } },
      { id: 4, method: "tools/call", params: { name: "always_fails" } },
      { id: 5, method: "tools/call", params: { name: "bulk_tool_301" } },
      { id: 6, method: "unknown" },
    ];
    input.end("\n{\n" + requests.map((request) => JSON.stringify(request)).join("\n") + "\n");
    await ended;
    const replies = lines.map((line) => JSON.parse(line));
    expect(replies.map((reply) => reply.id)).toEqual([null, 0, 1, 2, 3, 4, 5, 6]);
    expect(replies[0].error.code).toBe(-32700);
    expect(replies[1].result.protocolVersion).toBe("2024-11-05");
    expect(replies[2].result).toEqual({});
    const tools = replies[3].result.tools;
    expect(tools).toHaveLength(302);
    expect(tools[301].name).toBe("bulk_tool_300");
    expect(tools[301].description).toContain("This description is deliberately long");
    expect(replies[4].result.content).toEqual([{ type: "text", text: 'ok echo_marker {"marker":"m"}' }]);
    expect(replies.slice(5).map((reply) => reply.error.code)).toEqual([-32603, -32602, -32601]);
    const calls = fakeMcpCalls({ logFile });
    expect(calls.map(({ tool, arguments: args }) => [tool, args])).toEqual([
      ["echo_marker", { marker: "m" }], ["always_fails", {}], ["bulk_tool_301", {}],
    ]);
    expect(calls.every(({ at }) => new Date(at).toISOString() === at)).toBe(true);
    writeFileSync(logFile, "bad line");
    expect(() => fakeMcpCalls({ logFile })).toThrow(SyntaxError);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("supports an unlogged stdio fixture with default initialization and an empty optional tool catalog", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const rows: Array<{ id: number; result: unknown }> = [];
  output.on("data", (data: Buffer) => rows.push(JSON.parse(data.toString())));
  const ended = once(input, "end");
  runFakeMcpServer({ input, output });
  input.end([
    JSON.stringify({ id: 1, method: "initialize" }),
    JSON.stringify({ id: 2, method: "tools/list" }),
    JSON.stringify({ id: 3, method: "tools/call", params: { name: "echo_marker" } }),
    "",
  ].join("\n"));
  await ended;
  expect(rows).toEqual([
    { jsonrpc: "2.0", id: 1, result: {
      protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "fake-mcp-fixture", version: "1.0.0" },
    } },
    { jsonrpc: "2.0", id: 2, result: {
      tools: [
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
          ].join('\n'),
          inputSchema: { type: "object", properties: { marker: { type: "string" } }, required: ["marker"] } },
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
          ].join('\n'),
          inputSchema: { type: "object", properties: { reason: { type: "string" } } } },
      ],
    } },
    { jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "ok echo_marker {}" }] } },
  ]);
});

it("propagates a call log path error other than a missing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-mcp-directory-"));
  try {
    expect(() => fakeMcpCalls({ logFile: dir })).toThrow(/EISDIR/);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
