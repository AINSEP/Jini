import { expect, test, vi } from "vitest";
import { FEDERATED_CONNECTION_DEFAULTS } from "../config.js";
import { defaultFederationMessages } from "../messages.js";
import { createDefaultConnect } from "../stdio/default-connect.js";
import { IDENTITY_STDIO_LAUNCH_RESOLVER } from "../stdio/stdio-launch-resolver.js";

const url = "https://mcp.example.test/events";
const key = "example-service-key";
const connection = {
  config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: "calendar", label: "Calendar", allowedToolNames: ["list_events"], writeAllowedToolNames: [] },
  launch: { url, transport: "sse", headers: { "x-service-key": key } },
} as const;

function fakeServer(endpoint = "/messages?session=fixture") {
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
      controller.enqueue(encoder.encode(`event: endpoint\r\ndata: ${endpoint}\r\n\r\n`));
    },
    cancel: cancelled,
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
    if (!init?.method) return new Response(body, { headers: { "content-type": "text/event-stream" } });
    const { method, id } = JSON.parse(String(init.body));
    const replies: Record<string, unknown> = {
      initialize: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "calendar", version: "1" } },
      "tools/list": { tools: [{ name: "list_events", description: `Calendar ${key}`, inputSchema: { type: "object" } }] },
      "tools/call": { content: [{ type: "text", text: `Events for ${key}` }] },
    };
    if (method !== "notifications/initialized") {
      stream.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: replies[method] })}\n\n`));
    }
    return new Response(null, { status: 202 });
  });
  const connect = createDefaultConnect({ resolver: IDENTITY_STDIO_LAUNCH_RESOLVER, clientInfo: { name: "Fixture", version: "1" },
    messages: defaultFederationMessages, bearerToken: () => undefined }, { fetch });
  return { connect, fetch, cancelled };
}

test("the federation discovers and calls legacy SSE tools with the stored headers", async () => {
  const { connect, fetch, cancelled } = fakeServer();
  const session = await connect({ connection });
  try {
    const tools = await session.listTools();
    expect(tools.map(tool => tool.name)).toEqual(["list_events"]);
    expect(JSON.stringify(tools)).not.toContain(key);
    const result = await session.callTool({ name: "list_events", arguments: {} });
    expect(JSON.stringify(result)).toContain("Events for");
    expect(JSON.stringify(result)).not.toContain(key);
    expect(fetch.mock.calls.map(([target, init]) => [target, init?.redirect, new Headers(init?.headers).get("x-service-key")]))
      .toEqual([[url, "error", key], ...Array.from({ length: 4 }, () => ["https://mcp.example.test/messages?session=fixture", "error", key])]);
  } finally {
    await session.close({});
  }
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
});

test("a cross-origin SSE endpoint is refused before a credential-bearing POST", async () => {
  const { connect, fetch } = fakeServer("https://another.example.test/messages");
  await expect(connect({ connection })).rejects.toThrow("advertised an invalid message endpoint");
  expect(fetch.mock.calls.map(([target]) => target)).toEqual([url]);
});

test("reports a stream that ends after announcing the endpoint", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
    if (init?.method === "POST") return new Response(null, { status: 202 });
    return new Response("event: endpoint\ndata: /messages\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  const connect = createDefaultConnect({ resolver: IDENTITY_STDIO_LAUNCH_RESOLVER, clientInfo: { name: "Fixture", version: "1" },
    messages: defaultFederationMessages, bearerToken: () => undefined }, { fetch });
  await expect(connect({ connection })).rejects.toThrow("the MCP SSE stream ended");
});

test('legacy SSE posts carry the context at send time through the write queue', async () => {
  const { fetch } = fakeServer();
  let current: string | undefined;
  const connect = createDefaultConnect({ resolver: IDENTITY_STDIO_LAUNCH_RESOLVER, clientInfo: { name: 'Fixture', version: '1' },
    messages: defaultFederationMessages, bearerToken: () => undefined }, { fetch, activeTraceparent: () => current });
  const session = await connect({ connection });
  try {
    current = '00-' + '1'.repeat(32) + '-' + '2'.repeat(16) + '-01';
    const first = session.listTools();
    const parent = current;
    current = undefined;
    await Promise.all([first, session.listTools()]);
    const posts = fetch.mock.calls.filter(([, init]) => String(init?.body).includes('tools/list'));
    expect(posts.map(([, init]) => new Headers(init?.headers).get('traceparent'))).toEqual([parent, null]);
  } finally { await session.close({}); }
});
